"""Admission evidence for the existing Codex ChatGPT sign-in."""

from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import os
import time
from dataclasses import dataclass, replace
from datetime import datetime, timezone
from pathlib import Path

import httpx

from jobctrl.app.errors import AppError
from jobctrl.app.synthetic import synthetic_boundary

SHARED_LIMIT = "codexSharedWeeklyMaxUsedPercent"
JOBCTRL_LIMIT = "codexJobCtrlWeeklyMaxUsedPercent"
ESTIMATED_LIMIT = "codexEstimatedJobCtrlWeeklyMaxUsedPercent"
WEEK_MINUTES = 10080
ADMISSION_AGE = 15
DISPLAY_AGE = 60
SCHEMA = """
CREATE TABLE app_codex_subscription_observation (
 id INTEGER PRIMARY KEY CHECK(id=1), observation_json TEXT NOT NULL, last_window_json TEXT
);
CREATE TABLE app_codex_subscription_calls (
 receipt_id TEXT PRIMARY KEY REFERENCES app_model_calls(receipt_id),
 settings_revision INTEGER NOT NULL, admitted_at DOUBLE PRECISION NOT NULL, observation_json TEXT NOT NULL,
 thread_id TEXT, turn_id TEXT, estimated_credits_micros BIGINT, attribution_source TEXT
);
"""


def _read_auth_binding(workspace: Path) -> tuple[str | None, str | None, str | None]:
    from jobctrl.app.providers import _auth_bytes, _auth_identity
    from jobctrl.app.provider_support.codex_workspace import reject_codex_path_redirection

    try:
        home = workspace / "codex_home"
        reject_codex_path_redirection(home)
        path = home / "auth.json"
        identity = _auth_identity(path)
        if identity is None:
            return None, None, None
        saved = json.loads(_auth_bytes(path))
        tokens = saved.get("tokens") or {}
        account = tokens.get("account_id") if isinstance(tokens, dict) else None
        token = tokens.get("id_token") if isinstance(tokens, dict) else None
        user = None
        if isinstance(token, str):
            parts = token.split(".")
            if len(parts) == 3:
                try:
                    claims = json.loads(base64.urlsafe_b64decode(parts[1] + "=" * (-len(parts[1]) % 4)))
                    auth = claims.get("https://api.openai.com/auth", {})
                    user = auth.get("chatgpt_user_id")
                except (ValueError, TypeError, AttributeError):
                    pass
        if _auth_identity(path) != identity:
            return None, None, None
        if isinstance(account, str) and account and isinstance(user, str) and user:
            # Namespace prevents correlation across workspaces. No token material
            # or raw account/subject identifier is written to application storage.
            binding = hashlib.sha256(json.dumps([str(workspace), "codex-account-v2", account, user]).encode()).hexdigest()
            return binding, account, user
        return hashlib.sha256(repr(identity).encode()).hexdigest(), account, None
    except (OSError, ValueError, AppError):
        return None, None, None


def _auth_binding(workspace: Path) -> tuple[str | None, str | None, str | None]:
    first = _read_auth_binding(workspace)
    # A provider refresh can atomically replace the file between two stats.
    return first if first[0] is not None else _read_auth_binding(workspace)


def auth_generation(workspace: Path) -> str | None:
    return _auth_binding(workspace)[0]


async def thread_credit_estimate(client, thread_id: str) -> int | None:
    from openai_codex.generated.v2_all import GetAccountTokenUsageResponse

    try:
        async with asyncio.timeout(2):
            response = await client._client.request("account/usage/read", {"threadId": thread_id},
                                                    response_model=GetAccountTokenUsageResponse)
    except Exception:
        return None
    usage = response.thread_usage
    return usage.estimated_usage_credits_micros if usage is not None and usage.thread_id == thread_id else None


def _iso(timestamp: float | None) -> str | None:
    return None if timestamp is None else datetime.fromtimestamp(timestamp, timezone.utc).isoformat().replace("+00:00", "Z")


@dataclass(frozen=True)
class Observation:
    started: float
    observed: float
    billing: str = "unknown"
    generation: str | None = None
    used: int | None = None
    reset: int | None = None
    ordinary_usage_allowed: bool | None = None
    reason: str | None = None
    bucket: str | None = None
    window_minutes: int | None = None
    source: str | None = None

    def record(self):
        return json.dumps(vars(self), allow_nan=False)

    def current(self, generation: str | None, *, age: int, preserve_billing=False):
        now = time.time()
        # A provider reset time is never inferred from the local clock. An
        # expired observation only removes authority to admit new work.
        if self.generation is not None and self.generation != generation:
            return self.invalidate("account_changed")
        if now - self.observed > age or self.observed > now or (self.reset is not None and self.reset <= now):
            return self.invalidate("stale", preserve_billing=preserve_billing)
        return self

    def invalidate(self, reason, *, preserve_billing=False):
        return replace(self, billing=self.billing if preserve_billing else "unknown", used=None, reset=None,
                       bucket=None, window_minutes=None, source=None, reason=reason,
                       ordinary_usage_allowed=self.ordinary_usage_allowed if preserve_billing and reason != "stale" else None)

    def status(self, settings):
        shared_limit, jobctrl_limit = settings.get(SHARED_LIMIT), settings.get(JOBCTRL_LIMIT)
        shared_status = ("disabled" if shared_limit is None or self.billing == "api_key" else
                         "unavailable" if self.used is None else
                         "limit_reached" if self.used >= shared_limit else
                         "unavailable" if self.ordinary_usage_allowed is False else "available")
        return {
            "billingMode": self.billing,
            "sharedAccount": {"limitPercent": shared_limit, "status": shared_status,
                              "usedPercent": self.used, "bucket": self.bucket,
                              "windowMinutes": self.window_minutes,
                              "resetsAt": _iso(self.reset), "observedAt": _iso(self.observed) if self.observed else None,
                              "source": "provider_reported" if self.source is not None else None,
                              "ordinaryUsageAllowed": self.ordinary_usage_allowed,
                              "reason": "api_key" if self.billing == "api_key" else self.reason},
            "jobctrl": {"limitPercent": jobctrl_limit, "status": "disabled" if self.billing == "api_key" else "unavailable",
                        "usedPercent": None, "bucket": None, "windowMinutes": None, "resetsAt": None,
                        "observedAt": None, "source": None,
                        "reason": "api_key" if self.billing == "api_key" else "denominator_unavailable"},
        }


def _window(snapshot: object) -> tuple[int, int] | None:
    if not isinstance(snapshot, dict) or snapshot.get("limitId") not in {None, "codex"}:
        raise ValueError("unexpected limit identity")
    slots = [snapshot.get("primary"), snapshot.get("secondary")]
    weekly = [item for item in slots if isinstance(item, dict) and type(item.get("windowDurationMins")) is int
              and item["windowDurationMins"] == WEEK_MINUTES]
    if not weekly:
        return None
    if len(weekly) != 1:
        raise ValueError("ambiguous weekly slots")
    used, reset = weekly[0].get("usedPercent"), weekly[0].get("resetsAt")
    if type(used) is not int or not 0 <= used <= 100 or type(reset) is not int or not time.time() < reset <= time.time() + WEEK_MINUTES * 60:
        raise ValueError("invalid weekly quota")
    return used, reset


def _interpret(started: float, billing: str, generation: str | None, data: dict) -> Observation:
    observed = time.time()
    if billing != "chatgpt_subscription":
        return Observation(started, observed, billing, generation, reason="sign_in_required" if billing == "unknown" else None)
    ordinary = data.get("ordinaryUsageAllowed")
    ordinary = ordinary if type(ordinary) is bool else None
    try:
        legacy = data.get("rateLimits")
        by_id = data.get("rateLimitsByLimitId")
        if by_id is not None and not isinstance(by_id, dict):
            raise ValueError("invalid bucket inventory")
        # The multi-bucket view owns named limits. The documented legacy
        # projection can only stand in for Codex when the bucket is explicit.
        if by_id is not None:
            current = _window(by_id["codex"]) if "codex" in by_id else None
            if current is not None and isinstance(legacy, dict) and legacy.get("limitId") in {None, "codex"}:
                mirror = _window(legacy)
                if mirror is not None and mirror != current:
                    raise ValueError("conflicting codex mirrors")
        else:
            current = _window(legacy) if isinstance(legacy, dict) and legacy.get("limitId") == "codex" else None
        if current is not None:
            return Observation(started, observed, billing, generation, *current, ordinary,
                               "included_usage_unavailable" if ordinary is False else None,
                               "codex", WEEK_MINUTES, "codex_account_rate_limits_v0.171.0")
    except (TypeError, ValueError):
        pass
    return Observation(started, observed, billing, generation, ordinary_usage_allowed=ordinary, reason="weekly_window_unavailable")


def _update_account_window(observation: Observation, previous: dict | None) -> tuple[Observation, dict]:
    # Keep the active window in the original v1 shape. Only retain other
    # bindings while their provider window or an explicit denial still matters.
    windows = {}
    if previous:
        active = previous.copy()
        windows = active.pop("otherWindows", {})
        windows[active["generation"]] = active
    generation = observation.generation
    last = windows.pop(generation, {"generation": generation})
    others = {key: value for key, value in windows.items()
              if value.get("reset", 0) > observation.observed or value.get("includedDenied")}
    if observation.reset is not None:
        if (last.get("reset", 0) > observation.observed
                and (last["reset"] != observation.reset or observation.used < last["used"])):
            observation = observation.invalidate("weekly_window_unavailable", preserve_billing=True)
        else:
            last.update(reset=observation.reset, used=observation.used)
    # A missing or contradictory window cannot restore included usage.
    if observation.ordinary_usage_allowed is False:
        last["includedDenied"] = True
    elif observation.ordinary_usage_allowed is True and observation.reset is not None:
        last.pop("includedDenied", None)
    if last.get("includedDenied"):
        observation = replace(observation, ordinary_usage_allowed=False,
                              reason=observation.reason or "included_usage_unavailable")
    return observation, {**last, "otherWindows": others}


def verify_admission(settings, observation: Observation | None, *, read_required: bool) -> None:
    if observation is not None and observation.billing == "api_key":
        return
    if settings.get(JOBCTRL_LIMIT) is not None:
        raise AppError("codex_jobctrl_weekly_usage_unavailable",
                       "The exact JobCtrl share of the included weekly allowance is unavailable. Disable this limit to continue.",
                       409, {"setting": JOBCTRL_LIMIT, "reason": "denominator_unavailable"})
    shared_limit = settings.get(SHARED_LIMIT)
    if shared_limit is None:
        if read_required and settings.get(ESTIMATED_LIMIT) is None and (observation is None or observation.billing == "unknown"):
            raise AppError("cost_accounting_unavailable", "Verify the Codex billing mode before using a monetary cap.",
                           409, {"setting": "modelPricingQuotes", "provider": "codex"})
        return
    if observation is not None and observation.used is not None and observation.used >= shared_limit:
        raise AppError("codex_shared_weekly_limit_reached",
                       "The Codex account reached the shared weekly limit. Check again or disable this limit.", 409,
                       {"setting": SHARED_LIMIT, "reason": "limit_reached"})
    if observation is None or observation.used is None or observation.ordinary_usage_allowed is False:
        reason = (observation.reason if observation else None) or "provider_unavailable"
        raise AppError("codex_shared_weekly_usage_unavailable",
                       "The Codex weekly allowance cannot be verified. Check again or disable this limit.", 409,
                       {"setting": SHARED_LIMIT, "reason": reason})


class CodexSubscription:
    def __init__(self, workspace, database, settings, synthetic):
        self.workspace = workspace
        self.database = database
        self.settings = settings
        self.synthetic = synthetic
        database.initialize_feature("codex_subscription_v1", SCHEMA)

    async def _read(self, started, *, quota, reconcile):
        if self.synthetic:
            url = os.environ.get("JOBCTRL_E2E_PROVIDER_URL")
            if not url:
                raise ValueError("synthetic boundary unconfigured")
            authority = synthetic_boundary(self.workspace, url)
            async with httpx.AsyncClient(trust_env=False, follow_redirects=False, timeout=10) as client:
                async with client.stream("POST", url, json={"operation": "providers.codex.subscription_usage"},
                                         headers={"Authorization": f"Bearer {authority['token']}"}) as response:
                    response.raise_for_status()
                    body = bytearray()
                    async for chunk in response.aiter_bytes():
                        body.extend(chunk)
                        if len(body) > 65536:
                            raise ValueError("oversized synthetic quota response")
            metadata = json.loads(body)
            account = metadata.get("account") or {}
            identity = account.get("binding")
            if account.get("type") == "apiKey":
                return _interpret(started, "api_key", None, {})
            if account.get("type") == "chatgpt" and isinstance(identity, str) and 0 < len(identity) <= 160:
                generation = hashlib.sha256(identity.encode()).hexdigest()
                if metadata.get("accountId") not in {None, identity}:
                    return Observation(started, time.time(), reason="account_changed")
                return _interpret(started, "chatgpt_subscription", generation, metadata)
            return _interpret(started, "unknown", None, {})
        return await self._read_native(started, quota=quota, reconcile=reconcile)

    async def _read_native(self, started, *, quota, reconcile):
        from openai_codex.generated.v2_all import GetAccountRateLimitsResponse

        from jobctrl.app.credentials import CredentialService
        from jobctrl.app.model_providers import build_codex_factory
        generation, account_id, user_id = _auth_binding(self.workspace)
        if generation is None:
            return _interpret(started, "unknown", None, {})
        environment = await asyncio.to_thread(CredentialService(self.workspace).execution_environment, provider="codex")
        factory = await asyncio.to_thread(build_codex_factory, self.workspace, environment)
        async with factory() as client:
            metadata = await client.account(refresh_token=False)
            account = getattr(metadata.account, "root", metadata.account)
            kind = getattr(account, "type", None)
            billing = {"apiKey": "api_key", "chatgpt": "chatgpt_subscription"}.get(kind, "unknown")
            data = {}
            if kind == "chatgpt" and metadata.user_id is not None and user_id is not None and metadata.user_id != user_id:
                return Observation(started, time.time(), reason="account_changed")
            if kind == "chatgpt" and quota:
                try:
                    rates = await client._client.request(
                        "account/rateLimits/read", {"excludeResetCreditDetails": True},
                        response_model=GetAccountRateLimitsResponse,
                    )
                    data = rates.model_dump(by_alias=True)
                    if rates.account_id is not None and rates.account_id != account_id:
                        return Observation(started, time.time(), reason="account_changed")
                except Exception:
                    data = {}
            if reconcile and kind == "chatgpt" and generation == auth_generation(self.workspace):
                await self._reconcile_estimates(client, generation)
        if generation != auth_generation(self.workspace):
            return Observation(started, time.time(), reason="account_changed")
        return _interpret(started, billing, generation, data)

    def can_sample_native(self):
        if self.synthetic:
            return False
        binding, account, user = _auth_binding(self.workspace)
        return bool(binding and account and user)

    def _binding(self, observation):
        return observation.generation if self.synthetic else auth_generation(self.workspace)

    def snapshot(self, connection=None):
        if connection is None:
            with self.database.connect() as owned:
                return self.snapshot(owned)
        row = connection.execute("SELECT observation_json FROM app_codex_subscription_observation WHERE id=1").fetchone()
        return Observation(**json.loads(row[0])) if row else Observation(0, 0, reason="not_checked")

    def status(self, connection=None):
        if connection is None:
            with self.database.connect() as owned:
                return self.status(owned)
        settings = self.settings.snapshot(connection)
        latest = self.snapshot(connection)
        if latest.observed:
            latest = latest.current(self._binding(latest), age=DISPLAY_AGE, preserve_billing=True)
        from jobctrl.app.model_run_usage import estimated_weekly_policy

        return {**latest.status(settings), "jobctrlEstimate": estimated_weekly_policy(connection, settings, latest)}

    def spending_block(self, connection, settings):
        if (settings["defaultProvider"] != "codex"
                or all(settings.get(key) is None for key in (SHARED_LIMIT, JOBCTRL_LIMIT, ESTIMATED_LIMIT))):
            return None
        status = self.status(connection)
        if settings.get(JOBCTRL_LIMIT) is not None and status["jobctrl"]["status"] == "unavailable":
            return "jobctrl_usage_unavailable"
        shared = {"limit_reached": "shared_limit_reached", "unavailable": "shared_usage_unavailable"}.get(
            status["sharedAccount"]["status"]
        )
        return shared or {"limit_reached": "estimated_jobctrl_limit_reached", "unavailable": "estimated_jobctrl_usage_unavailable"}.get(
            status["jobctrlEstimate"]["status"]
        )

    async def refresh(self, *, quota=True, reconcile=False):
        started = time.time()
        try:
            async with asyncio.timeout(ADMISSION_AGE):
                observation = await self._read(started, quota=quota, reconcile=reconcile)
        except Exception:
            observation = Observation(started, time.time(), reason="provider_unavailable")
        # API-key/monetary capability reads must leave the last quota snapshot
        # alone when the workspace is signed in with ChatGPT.
        if quota or observation.billing != "chatgpt_subscription":
            observation = self._persist(observation)
        return observation

    def _persist(self, observation):
        with self.database.transaction() as connection:
            row = connection.execute(
                "SELECT observation_json,last_window_json FROM app_codex_subscription_observation WHERE id=1"
            ).fetchone()
            latest = Observation(**json.loads(row[0])) if row else None
            if latest is not None and latest.started > observation.started:
                return observation.invalidate("stale")
            last = json.loads(row[1]) if row and row[1] else None
            if observation.billing == "chatgpt_subscription":
                observation, last = _update_account_window(observation, last)
            connection.execute(
                "INSERT INTO app_codex_subscription_observation VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET "
                "observation_json=excluded.observation_json,last_window_json=excluded.last_window_json",
                (observation.record(), json.dumps(last) if last else None),
            )
        return observation

    def fresh(self, observation):
        return observation.current(self._binding(observation), age=ADMISSION_AGE) if observation is not None else None

    def record(self, connection, receipt_id, settings, observation):
        connection.execute(
            "INSERT INTO app_codex_subscription_calls(receipt_id,settings_revision,admitted_at,observation_json) VALUES(?,?,?,?)",
            (receipt_id, settings["revision"], time.time(), observation.record()),
        )

    def identify(self, receipt_id, thread_id, turn_id):
        # SDK identities are backend-only and restricted to the UUID wire shape.
        from uuid import UUID

        try:
            thread_id, turn_id = str(UUID(thread_id)), str(UUID(turn_id))
        except (AttributeError, TypeError, ValueError):
            return
        with self.database.transaction() as connection:
            connection.execute(
                "UPDATE app_codex_subscription_calls SET thread_id=?,turn_id=? "
                "WHERE receipt_id=? AND thread_id IS NULL AND turn_id IS NULL",
                (thread_id, turn_id, receipt_id),
            )

    async def _reconcile_estimates(self, client, generation):
        # A deliberate check may fill in delayed estimates for prior stopped
        # or completed calls. It never reruns a turn or assigns unresolved
        # usage to a new account. Bound concurrent requests per check.
        with self.database.connect() as connection:
            rows = connection.execute(
                "SELECT s.receipt_id,s.thread_id FROM app_codex_subscription_calls s "
                "JOIN app_model_calls m ON m.receipt_id=s.receipt_id "
                "WHERE s.estimated_credits_micros IS NULL AND s.thread_id IS NOT NULL AND m.status!='running' "
                "AND CAST(s.observation_json AS JSONB)->>'generation'=? ORDER BY s.admitted_at DESC LIMIT 4",
                (generation,),
            ).fetchall()
        results = await asyncio.gather(*(thread_credit_estimate(client, row["thread_id"]) for row in rows))
        if generation == auth_generation(self.workspace):
            for row, micros in zip(rows, results, strict=True):
                self.estimate(row["receipt_id"], micros, generation=generation)

    def estimate(self, receipt_id, micros, *, generation):
        if type(micros) is not int or not 0 <= micros <= 2**63 - 1 or generation != auth_generation(self.workspace):
            return
        with self.database.transaction() as connection:
            connection.execute(
                "UPDATE app_codex_subscription_calls SET estimated_credits_micros=?,attribution_source=? "
                "WHERE receipt_id=? AND thread_id IS NOT NULL AND estimated_credits_micros IS NULL",
                (micros, "codex_thread_estimate_v0.171.0", receipt_id),
            )
