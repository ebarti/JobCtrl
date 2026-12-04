"""Source-bound structured model calls with one durable lane/spend authority."""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import os
import uuid
from dataclasses import dataclass, field, replace
from pathlib import Path

import httpx
from jsonschema import Draft202012Validator
from jsonschema.exceptions import SchemaError, ValidationError

from jobctrl.app import model_run_usage
from jobctrl.app.codex_subscription import ESTIMATED_LIMIT, JOBCTRL_LIMIT, SHARED_LIMIT, CodexSubscription, Observation, auth_generation, verify_admission
from jobctrl.app.database import Database
from jobctrl.app.errors import AppError, NotFoundError
from jobctrl.app.events import now
from jobctrl.app.model_capacity import ModelCapacityBusy, ScoringAdmission, admit_model_call, check_model_admission_cancelled
from jobctrl.app.model_custody import SCHEMA as CUSTODY_SCHEMA, assert_retryable_owners, current_owner
from jobctrl.app.model_shared_work import (
    SCHEMA as SHARED_WORK_SCHEMA, SHARED_REBIND_REQUIRED, RetiredFitQualification, active_shared_receipt, coordinate_work, share_receipt,
)
from jobctrl.app.provider_support.errors import ProviderCallError
from jobctrl.app.settings import CODEX_REASONING_EFFORTS, PROVIDER_CONFIGURATION_KEYS, Settings
from jobctrl.app.synthetic import synthetic_boundary


TERMINAL_TURN_SCHEMA = """
CREATE TABLE app_model_terminal_turns (
 receipt_id TEXT PRIMARY KEY REFERENCES app_model_calls(receipt_id),
 authority TEXT NOT NULL,
 turn_status TEXT NOT NULL CHECK (turn_status IN ('failed','interrupted'))
);
"""
_DEFAULT_LANE_CAPACITY = 1
_UNCAPPED_LANES = frozenset({"requirements", "scoring"})


def _lane_capacity(settings: dict, lane: str) -> int | None:
    return settings["laneConcurrency"].get(lane, None if lane in _UNCAPPED_LANES else _DEFAULT_LANE_CAPACITY)


def _provider_failure(error: BaseException) -> ProviderCallError | None:
    pending = [error]
    while pending:
        candidate = pending.pop()
        if isinstance(candidate, ProviderCallError):
            return candidate
        if isinstance(candidate, BaseExceptionGroup):
            pending.extend(reversed(candidate.exceptions))
    return None


@dataclass(frozen=True)
class ModelResult:
    value: dict
    provenance: dict


@dataclass(frozen=True)
class ModelExecution:
    """One immutable non-secret execution selection, shared by lookup and call."""

    provider: str
    model: str
    reasoning_effort: str | None
    _provider_configuration: tuple[tuple[str, str], ...] = field(repr=False)

    def identity(self) -> dict:
        return {"reasoning_effort": self.reasoning_effort,
                "provider_configuration_sha256": hashlib.sha256(
                    _canonical(dict(self._provider_configuration)).encode()).hexdigest()}

    def configuration(self) -> dict:
        # Return a fresh container so a downstream adapter cannot mutate the
        # frozen selection. Credentials are resolved only at its native boundary.
        return {"providerConfiguration": dict(self._provider_configuration),
                "codexReasoningEfforts": {self.model: self.reasoning_effort}
                if self.provider == "codex" else {}}


def _canonical(value) -> str:
    return json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def _alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True


class ModelGateway:
    def __init__(self, workspace: Path, database: Database, settings: Settings):
        self.workspace = workspace
        self.database = database
        self.settings = settings
        self._scoring_admission = ScoringAdmission()
        database.initialize_feature("model_operation_receipts_v1", CUSTODY_SCHEMA)
        database.initialize_feature("shared_model_work_v1", SHARED_WORK_SCHEMA)
        database.initialize_feature("model_terminal_turns_v1", TERMINAL_TURN_SCHEMA)
        self.synthetic = synthetic_boundary(workspace, os.environ.get("JOBCTRL_E2E_PROVIDER_URL"))
        self.codex_subscription = CodexSubscription(workspace, database, settings, self.synthetic)
        database.initialize_feature("model_run_usage_v1", model_run_usage.SCHEMA)

    def coordinate_work(self, keys, cancelled, *, require_model_owner=True):
        return coordinate_work(self.database, keys, cancelled, require_model_owner=require_model_owner)

    def share_receipt(self, keys):
        return share_receipt(self.database, keys)

    def receipts_for_action(self, run_id: str, operation: str) -> frozenset[str]:
        with self.database.connect() as connection:
            rows = connection.execute(
                "SELECT receipt_id FROM app_model_run_usage JOIN app_model_calls USING(receipt_id) "
                "WHERE run_id=? AND operation=? AND status='succeeded'", (run_id, operation),
            )
            return frozenset(row[0] for row in rows)

    def owned_receipt_binding(self, operation: str) -> dict | None:
        owner = current_owner()
        if owner is None:
            return None
        with self.database.connect() as connection:
            row = connection.execute(
                "SELECT receipt_id,input_fingerprint FROM app_model_operation_receipts WHERE owner_key=? AND operation=?",
                (owner, operation),
            ).fetchone()
            return dict(row) if row is not None else None

    @staticmethod
    def retired_fit_qualification(run_id, owner, connection) -> RetiredFitQualification | None:
        rows = connection.execute(
            "SELECT c.receipt_id,c.input_fingerprint,s.binding_key FROM app_model_operation_receipts m "
            "JOIN app_model_calls c ON c.receipt_id=m.receipt_id AND c.operation=m.operation "
            "AND c.input_fingerprint=m.input_fingerprint JOIN app_model_run_usage u ON u.receipt_id=c.receipt_id "
            "JOIN app_shared_model_work s ON s.receipt_id=c.receipt_id "
            "WHERE u.run_id=? AND m.owner_key=? AND m.operation='fit.qualification-batch' AND c.provider='codex' "
            "AND c.status='uncertain' AND c.error_code='model_provider_failed' AND c.completed_at IS NOT NULL "
            "AND c.provider_started=1 AND c.result_json IS NULL AND c.cost_usd IS NULL "
            "AND c.input_tokens IS NULL AND c.output_tokens IS NULL ORDER BY s.binding_key",
            (run_id, owner),
        ).fetchall()
        if not rows or any(not row["binding_key"].startswith("fit:default:") for row in rows):
            return None
        return RetiredFitQualification(rows[0]["receipt_id"], rows[0]["input_fingerprint"],
                                       tuple(row["binding_key"] for row in rows))

    def has_fit_qualification_for_run(self, run_id, owner, connection):
        return connection.execute(
            "SELECT 1 FROM app_model_operation_receipts m JOIN app_model_run_usage u ON u.receipt_id=m.receipt_id "
            "WHERE u.run_id=? AND m.owner_key=? AND m.operation='fit.qualification-batch'", (run_id, owner),
        ).fetchone() is not None

    def has_child_owner_receipt(self, owner_key: str) -> bool:
        with self.database.connect() as connection:
            return connection.execute(
                "SELECT 1 FROM app_model_operation_receipts WHERE starts_with(owner_key,?) LIMIT 1",
                (owner_key + ":",),
            ).fetchone() is not None

    def receipts_for_child_owners(self, owner_key: str, operation: str, *, require_settled=False) -> frozenset[str]:
        with self.database.connect() as connection:
            if require_settled:
                assert_retryable_owners([owner_key], connection)
            rows = connection.execute(
                "SELECT receipt_id FROM app_model_operation_receipts JOIN app_model_calls USING(receipt_id,operation) "
                "WHERE starts_with(owner_key,?) AND operation=? AND status='succeeded'", (owner_key + ":", operation),
            )
            return frozenset(row[0] for row in rows)

    @staticmethod
    def _selection(settings: dict, model: str | None = None) -> dict:
        provider = settings["defaultProvider"]
        if model and ":" in model:
            provider, model = model.split(":", 1)
        if provider not in {"codex", "claude", "google"}:
            raise AppError("model_unavailable", "The configured provider is unavailable.", 503)
        selected = model or settings["providerModels"].get(provider)
        if not isinstance(selected, str) or not selected.strip():
            raise AppError("model_unavailable", "Select a model for this provider.", 503)
        return {"provider": provider, "model": selected}

    def selection(self, model: str | None = None) -> dict:
        return self._selection(self.settings.snapshot(), model)

    def freeze_execution(self, model: str | None = None, *, selection: dict | None = None) -> ModelExecution:
        """Resolve model and effective saved effort/configuration exactly once.

        Cache owners pass the returned descriptor to both fingerprint and
        determine. Accounting, admission and credentials deliberately stay live.
        """
        settings = self.settings.snapshot()
        selected = selection or self._selection(settings, model)
        provider, selected_model = selected["provider"], selected["model"]
        if provider not in {"codex", "claude", "google"} or not isinstance(selected_model, str) or not selected_model.strip():
            raise AppError("model_unavailable", "Choose a supported provider and model.")
        effort = settings.get("codexReasoningEfforts", {}).get(selected_model, "high") if provider == "codex" else None
        if provider == "codex" and effort not in CODEX_REASONING_EFFORTS:
            raise AppError("model_reasoning_effort_invalid", "Choose a supported Codex reasoning effort.")
        configuration = settings.get("providerConfiguration", {})
        return ModelExecution(provider, selected_model, effort,
                              tuple(sorted((key, value) for key, value in configuration.items()
                                           if key in PROVIDER_CONFIGURATION_KEYS)))

    def _execution(self, execution, *, model=None, selection=None) -> ModelExecution:
        frozen = execution if execution is not None else self.freeze_execution(model, selection=selection)
        if (not isinstance(frozen, ModelExecution)
                or model is not None and model not in {frozen.model, f"{frozen.provider}:{frozen.model}"}
                or selection is not None and (selection.get("provider"), selection.get("model")) != (frozen.provider, frozen.model)):
            raise AppError("model_execution_mismatch", "The frozen execution must match the selected provider and model.")
        return frozen

    def accounting_capability(self, model: str | None = None, *, selection: dict | None = None, settings: dict | None = None) -> dict:
        selected = selection or self.selection(model)
        quote = (settings if settings is not None else self.settings.snapshot()).get("modelPricingQuotes", {}).get(f"{selected['provider']}:{selected['model']}")
        billing = self.codex_subscription.status()["billingMode"] if selected["provider"] == "codex" else None
        source = None if billing == "chatgpt_subscription" else "provider_reported" if self.synthetic else "sdk_estimate" if selected["provider"] == "claude" else "configured_pricing_estimate" if quote is not None else None
        return {**selected, "available": source is not None,
                "costSource": source,
                "pricingQuote": quote, "billingMode": billing}

    def preflight_cost_accounting(self) -> None:
        """Check monetary capability before a feature begins work that requires the current model."""
        settings = self.settings.snapshot()
        selected = self._selection(settings)
        billing = self.codex_subscription.status()["billingMode"] if selected["provider"] == "codex" else None
        self._accounting_quote(settings, billing_mode=billing, **selected)

    def _accounting_quote(self, settings: dict, *, provider: str, model: str, require_accounting: bool = False,
                          billing_mode: str | None = None):
        if provider == "codex" and billing_mode == "chatgpt_subscription":
            if settings["dailyBudgetUsd"] or require_accounting:
                raise AppError(
                    "cost_accounting_unavailable",
                    "A dollar cap cannot be measured for Codex ChatGPT sign-in. Use API-key billing or explicitly disable the monetary cap.",
                    409, {"provider": provider, "model": model, "setting": "dailyBudgetUsd"},
                )
            return None
        quote = settings["modelPricingQuotes"].get(f"{provider}:{model}")
        if (settings["dailyBudgetUsd"] or require_accounting) and not self.synthetic and provider != "claude" and quote is None:
            raise AppError(
                "cost_accounting_unavailable",
                "This provider does not report monetary cost. Save an exact model pricing quote or explicitly disable the monetary cap before starting.",
                409, {"provider": provider, "model": model, "setting": "modelPricingQuotes"},
            )
        return quote

    def _payload(self, *, operation: str, instructions: str, sources, response_schema: dict,
                 context: dict | None, prompt_version: str, lane: str, execution: ModelExecution) -> dict:
        if (not isinstance(operation, str) or not operation or len(operation) > 160
                or not isinstance(instructions, str) or not instructions.strip()
                or not isinstance(sources, (list, dict)) or not sources
                or not isinstance(response_schema, dict) or not response_schema
                or not isinstance(lane, str) or not lane or len(lane) > 80
                or not isinstance(prompt_version, str) or not prompt_version):
            raise AppError("invalid_model_request", "A model call requires sources, instructions, schema and provenance.")
        try:
            Draft202012Validator.check_schema(response_schema)
        except SchemaError:
            raise AppError("invalid_model_schema", "The model output schema is invalid.") from None
        value = dict(operation=operation, instructions=instructions, sources=sources,
                     response_schema=response_schema, context=context or {}, prompt_version=prompt_version,
                     lane=lane, provider=execution.provider, model=execution.model, execution=execution.identity())
        return json.loads(_canonical(value))

    def fingerprint(self, *, operation: str, instructions: str, sources, response_schema: dict,
                    context: dict | None = None, prompt_version: str = "1", lane: str = "interactive",
                    model: str | None = None, selection: dict | None = None, execution: ModelExecution | None = None) -> str:
        value = self._payload(operation=operation, instructions=instructions, sources=sources,
                              response_schema=response_schema, context=context, prompt_version=prompt_version,
                              lane=lane, execution=self._execution(execution, model=model, selection=selection))
        return hashlib.sha256(_canonical(value).encode()).hexdigest()

    def matches_recorded_inputs(self, receipt, *, execution, **request):
        """Prove a legacy receipt belongs to these inputs after a model or effort change."""
        efforts = CODEX_REASONING_EFFORTS if receipt["provider"] == "codex" else (None,)
        for effort in efforts:
            original = replace(execution, provider=receipt["provider"], model=receipt["model"], reasoning_effort=effort)
            if self.fingerprint(**request, execution=original) == receipt["input_fingerprint"]:
                return True
        return False

    def receipt(self, receipt_id: str, connection=None) -> dict:
        if connection is None:
            with self.database.connect() as owned:
                return self.receipt(receipt_id, owned)
        row = connection.execute("SELECT * FROM app_model_calls WHERE receipt_id=?", (receipt_id,)).fetchone()
        if row is None:
            raise NotFoundError("The model receipt does not exist.")
        value = dict(row)
        if (value["provider"] == "codex" and value["status"] == "failed" and value["provider_started"] == 1
                and (not self.database.read_only or connection.execute(
                    "SELECT 1 FROM app_feature_schemas WHERE name='model_terminal_turns_v1'",
                ).fetchone())):
            terminal = connection.execute(
                "SELECT authority,turn_status FROM app_model_terminal_turns WHERE receipt_id=?", (receipt_id,),
            ).fetchone()
            if terminal:
                value["execution_outcome"] = dict(terminal)
        value["value"] = json.loads(value.pop("result_json")) if value["result_json"] else None
        pricing = json.loads(value.pop("pricing_json")) if value["pricing_json"] else None
        envelope = isinstance(pricing, dict) and ("configured_quote" in pricing or "cost_provenance" in pricing)
        value["pricing_quote"] = pricing.get("configured_quote") if envelope else pricing
        value["cost_provenance"] = pricing.get("cost_provenance") if envelope else None
        value["owner_alive"] = _alive(value.pop("owner_pid")) if value["status"] == "running" else False
        if value["status"] == "running" and not value["owner_alive"]:
            value["recorded_status"] = "running"
            value["status"] = "uncertain"
        return value

    def receipts_for(self, operation: str, input_fingerprint: str, connection=None) -> list[dict]:
        """Bounded immutable attempt history for a feature's exact source call."""
        if connection is None:
            with self.database.connect() as owned:
                return self.receipts_for(operation, input_fingerprint, owned)
        rows = connection.execute(
            "SELECT receipt_id FROM app_model_calls WHERE operation=? AND input_fingerprint=? "
            "ORDER BY created_at DESC,receipt_id DESC LIMIT 64", (operation, input_fingerprint),
        ).fetchall()
        return [self.receipt(row[0], connection) for row in rows]

    @staticmethod
    def receipt_ids_in_window(operation: str, opened: str, closed: str, connection) -> list[str]:
        """Distinguish no admission, a single admission, and ambiguous admissions."""
        rows = connection.execute(
            "SELECT receipt_id FROM app_model_calls WHERE operation=? AND created_at>=? AND created_at<=? "
            "ORDER BY created_at,receipt_id LIMIT 2", (operation, opened, closed),
        ).fetchall()
        return [row[0] for row in rows]

    def find_succeeded(self, input_fingerprint: str, connection=None) -> dict | None:
        """Exact receipt lookup only; feature owners still validate acceptance."""
        if connection is None:
            with self.database.connect() as owned:
                return self.find_succeeded(input_fingerprint, owned)
        row = connection.execute(
            "SELECT receipt_id FROM app_model_calls WHERE input_fingerprint=? AND status='succeeded' "
            "ORDER BY completed_at DESC,receipt_id LIMIT 1", (input_fingerprint,),
        ).fetchone()
        return self.receipt(row[0], connection) if row else None

    def spend(self) -> dict:
        day = now()[:10]
        with self.database.connect() as connection:
            settings = self.settings.snapshot(connection)
            budget = settings["dailyBudgetUsd"]
            unlimited = budget <= 0
            weekly_block = self.codex_subscription.spending_block(connection, settings)
            rows = connection.execute(
                "SELECT lane,COUNT(*) calls,COALESCE(SUM(CAST(input_tokens AS DOUBLE PRECISION)),0) input_tokens,"
                "COALESCE(SUM(CAST(output_tokens AS DOUBLE PRECISION)),0) output_tokens,SUM(cost_usd) cost_usd,"
                "SUM(CASE WHEN cost_source IN ('configured_pricing_estimate','sdk_estimate') THEN 1 ELSE 0 END) estimated_calls,"
                "SUM(CASE WHEN provider_started IS DISTINCT FROM 0 AND status='uncertain' THEN 1 ELSE 0 END) unresolved,"
                "SUM(CASE WHEN provider_started IS DISTINCT FROM 0 AND status NOT IN ('running','uncertain') "
                "AND cost_usd IS NULL THEN 1 ELSE 0 END) unavailable_cost,"
                "SUM(CASE WHEN provider_started IS DISTINCT FROM 0 AND status NOT IN ('running','uncertain') "
                "AND (input_tokens IS NULL OR output_tokens IS NULL) THEN 1 ELSE 0 END) unavailable_tokens "
                "FROM app_model_calls WHERE created_at>=? GROUP BY lane", (day,)
            ).fetchall()
            # A live reservation occupies its lane until it settles, across UTC days.
            running = connection.execute(
                "SELECT lane,owner_pid,COUNT(*) calls,COUNT(*) FILTER (WHERE created_at>=?) daily_calls FROM app_model_calls "
                "WHERE status='running' GROUP BY lane,owner_pid", (day,)
            ).fetchall()
        lanes = {row["lane"]: {**dict(row), "active": 0} for row in rows}
        owners = {pid: _alive(pid) for pid in {row["owner_pid"] for row in running}}
        active = 0
        for row in running:
            alive = owners[row["owner_pid"]]
            if alive:
                active += row["calls"]
            if row["daily_calls"]:
                lanes[row["lane"]]["active" if alive else "unresolved"] += row["daily_calls"]
        daily_active = sum(row["active"] for row in lanes.values())
        unresolved = sum(row["unresolved"] for row in lanes.values())
        missing_cost = sum(row["unavailable_cost"] for row in lanes.values())
        missing_tokens = sum(row["unavailable_tokens"] for row in lanes.values())

        def status(unavailable):
            return "unresolved" if unresolved else "pending" if daily_active else "unavailable" if unavailable else "complete"

        cost_status, token_status = status(missing_cost), status(missing_tokens)
        known_cost = sum(row["cost_usd"] or 0 for row in lanes.values())
        # Knowledge and admission are separate: unknown history is actionable
        # only for an enabled policy that requires that missing evidence.
        monetary_blocked = budget > 0 and (unresolved > 0 or missing_cost > 0)
        blocked_lanes = sorted(name for name, row in lanes.items()
                               if settings["laneTokenLimits"].get(name, 0) > 0
                               and (row["unresolved"] > 0 or row["unavailable_tokens"] > 0))
        return {"day": day, "lanes": list(lanes.values()), "unlimited": unlimited, "dailyBudgetUsd": budget,
                "codexWeeklyBlock": weekly_block,
                "accountingBlocked": monetary_blocked or bool(blocked_lanes),
                "monetaryAccountingBlocked": monetary_blocked, "tokenAccountingBlockedLanes": blocked_lanes,
                "costUsd": known_cost if cost_status == "complete" else None, "knownCostUsd": known_cost,
                "costStatus": cost_status, "tokenStatus": token_status,
                "activeCalls": active, "dailyActiveCalls": daily_active, "unresolvedCalls": unresolved,
                "unavailableCostCalls": missing_cost, "unavailableTokenCalls": missing_tokens,
                "accountingComplete": cost_status == "complete" and token_status == "complete",
                "costAuthority": "incomplete" if cost_status != "complete" else "includes_estimates"
                if any(row["estimated_calls"] for row in rows) else "reported"}

    def lane_status(self) -> dict:
        with self.database.connect() as connection:
            settings = self.settings.snapshot(connection)
            rows = connection.execute("SELECT lane,status,owner_pid FROM app_model_calls WHERE status IN ('running','uncertain')").fetchall()
        names = _UNCAPPED_LANES | settings["laneConcurrency"].keys() | {row["lane"] for row in rows}
        lanes = {}
        for name in names:
            capacity = _lane_capacity(settings, name)
            lanes[name] = {"lane": name, "active": 0, "unresolved": 0, "capacity": capacity,
                           "tokenSerialization": capacity is None and bool(settings["laneTokenLimits"].get(name))}
        for row in rows:
            field = "active" if row["status"] == "running" and _alive(row["owner_pid"]) else "unresolved"
            lanes[row["lane"]][field] += 1
        return {"observedAt": now(), "defaultCapacity": _DEFAULT_LANE_CAPACITY, "lanes": [lanes[key] for key in sorted(lanes)],
                "monetarySerialization": settings["dailyBudgetUsd"] > 0,
                "budgetBusy": settings["dailyBudgetUsd"] > 0 and any(item["active"] for item in lanes.values()),
                "scope": "recorded model calls and configured lane limits; provider readiness is separate"}

    @staticmethod
    def _needs_weekly_read(settings):
        return settings.get(SHARED_LIMIT) is not None or settings.get(ESTIMATED_LIMIT) is not None

    def _needs_codex_auth(self, settings, require_accounting=False):
        return (self._needs_weekly_read(settings) or settings.get(JOBCTRL_LIMIT) is not None
                or not self.synthetic and bool(settings["dailyBudgetUsd"] or require_accounting))

    def _owned_model_result(self, connection, *, owner, shared, payload, digest, admitting=False):
        if owner is not None:
            prior = connection.execute(
                "SELECT input_fingerprint,receipt_id FROM app_model_operation_receipts WHERE owner_key=? AND operation=?",
                (owner, payload["operation"])).fetchone()
            if shared:
                peer = shared.prior(connection, payload["operation"], digest,
                                    owned_receipt=prior["receipt_id"] if prior else None, admitting=admitting)
                if peer is SHARED_REBIND_REQUIRED:
                    return None
                if peer is not None and prior is not None and peer["receipt_id"] != prior["receipt_id"]:
                    raise AppError("model_shared_publication_pending", "The shared requirement is awaiting an earlier publication.",
                                   409, {"receiptId": peer["receipt_id"]})
                prior = prior or peer
            if prior:
                identity = {"receiptId": prior["receipt_id"]}
                if prior["input_fingerprint"] != digest:
                    raise AppError("model_operation_changed", "The inputs or selected model for this operation changed.", 409, identity)
                recorded = self.receipt(prior["receipt_id"], connection)
                if shared:
                    shared.bind(connection, prior["receipt_id"])
                if recorded["status"] == "succeeded":
                    return self._recorded_result(recorded)
                if recorded["status"] in {"running","uncertain"}:
                    raise AppError("model_operation_unsettled", "The provider outcome for this operation is unresolved.", 409, identity)
                raise AppError(recorded["error_code"] or "model_operation_failed", "The earlier provider call failed.", 409, identity)
        return None

    def _weekly_capacity_wait(self, connection, settings, lane, code, message):
        # A weekly refusal can occur before the ordinary lane check. Keep
        # scoring turns in order while the subscription settles.
        if lane == "scoring":
            owners = connection.execute(
                "SELECT owner_pid FROM app_model_calls WHERE lane='scoring' AND status='running'",
            ).fetchall()
            active = sum(_alive(row[0]) for row in owners)
            capacity = _lane_capacity(settings, lane)
            self._scoring_admission.retain_weekly_wait(active >= capacity if capacity is not None else active > 0)
        return ModelCapacityBusy(code, message, 429)

    def _check_subscription_reservation(self, payload, digest):
        with self.database.transaction() as connection:
            recorded = self._owned_model_result(
                connection, owner=current_owner(), shared=active_shared_receipt(), payload=payload, digest=digest,
            )
            if recorded is not None:
                return recorded
            settings = self.settings.snapshot(connection)
            if not settings["aiExecutionPolicy"]["enabled"]:
                raise AppError("ai_disabled", "AI execution is disabled in Settings.", 409)
            if not self._needs_weekly_read(settings):
                return None
            latest = self.codex_subscription.fresh(self.codex_subscription.snapshot(connection))
            if latest is None or latest.billing != "api_key":
                running = connection.execute(
                    "SELECT owner_pid FROM app_model_calls WHERE provider='codex' AND status='running'"
                ).fetchall()
                if any(_alive(row[0]) for row in running):
                    raise self._weekly_capacity_wait(connection, settings, payload["lane"],
                        "codex_weekly_reservation_busy", "A Codex call is still settling against the weekly allowance.")
            # A newer call must wait its turn before starting a quota probe
            # that could supersede the oldest waiting call's fresh observation.
            if payload["lane"] == "scoring" and self._scoring_admission.busy(False):
                raise ModelCapacityBusy("model_lane_busy", "The scoring lane has an earlier waiting call.", 429)
        return None

    async def _admit_with_subscription(self, payload, *, require_accounting, on_admitted):
        settings = self.settings.snapshot()
        observation = None
        if payload["provider"] == "codex" and (
            self._needs_codex_auth(settings, require_accounting)
            or not self.synthetic and f"codex:{payload['model']}" in settings["modelPricingQuotes"]
        ):
            recorded = self._check_subscription_reservation(payload, hashlib.sha256(_canonical(payload).encode()).hexdigest())
            if recorded is not None:
                return recorded
            observation = await self.codex_subscription.refresh(quota=self._needs_weekly_read(settings))
            check_model_admission_cancelled(payload["lane"])
        return self._admit(payload, require_accounting=require_accounting, on_admitted=on_admitted,
                           observation=observation, observed_settings=settings)

    def _admit(self, payload: dict, *, require_accounting: bool = False, on_admitted=None,
               observation: Observation | None = None, observed_settings: dict) -> tuple[str, Observation | None] | ModelResult:
        receipt_id = str(uuid.uuid4())
        with self.database.transaction() as connection:
            check_model_admission_cancelled(payload["lane"])
            owner = current_owner()
            shared = active_shared_receipt()
            digest = hashlib.sha256(_canonical(payload).encode()).hexdigest()
            recorded = self._owned_model_result(
                connection, owner=owner, shared=shared, payload=payload, digest=digest, admitting=True,
            )
            if recorded is not None:
                return recorded
            settings = self.settings.snapshot(connection)
            if not settings["aiExecutionPolicy"]["enabled"]:
                raise AppError("ai_disabled", "AI execution is disabled in Settings.", 409)
            running = connection.execute("SELECT receipt_id,owner_pid FROM app_model_calls WHERE status='running'").fetchall()
            for row in running:
                if not _alive(row["owner_pid"]):
                    connection.execute("UPDATE app_model_calls SET status='uncertain',error_code='process_interrupted' WHERE receipt_id=?", (row["receipt_id"],))
            if payload["provider"] == "codex":
                read_required = self._needs_codex_auth(settings, require_accounting)
                if self._needs_weekly_read(settings) and not self._needs_weekly_read(observed_settings):
                    raise self._weekly_capacity_wait(connection, settings, payload["lane"],
                        "codex_weekly_observation_changed", "The Codex weekly policy just changed.")
                observation = self.codex_subscription.fresh(observation)
                if observation and self._needs_weekly_read(settings):
                    latest = self.codex_subscription.snapshot(connection)
                    if latest.started > observation.started:
                        raise self._weekly_capacity_wait(connection, settings, payload["lane"],
                            "codex_weekly_observation_changed", "A newer Codex quota observation superseded this read.")
                verify_admission(settings, observation, read_required=read_required)
                if observation and self._needs_weekly_read(settings) and observation.billing == "chatgpt_subscription":
                    # The workspace transaction serializes all workers through
                    # the same durable model-call authority. A probe that
                    # overlaps an earlier call's settlement must be renewed.
                    active_codex = connection.execute(
                        "SELECT 1 FROM app_model_calls WHERE provider='codex' AND "
                        "(status='running' OR EXTRACT(EPOCH FROM CAST(completed_at AS TIMESTAMPTZ))>=?) LIMIT 1",
                        (observation.started,),
                    ).fetchone()
                    if active_codex:
                        raise self._weekly_capacity_wait(connection, settings, payload["lane"],
                            "codex_weekly_reservation_busy", "A Codex call is still settling against the weekly allowance.")
                model_run_usage.verify_estimated_weekly_policy(connection, settings, observation)
            day = now()[:10]
            lane = payload["lane"]
            budget = settings["dailyBudgetUsd"]
            limit = settings["laneTokenLimits"].get(lane, 0)
            quote = self._accounting_quote(
                settings, provider=payload["provider"], model=payload["model"], require_accounting=require_accounting,
                billing_mode=observation.billing if observation else None,
            )
            if payload["provider"] == "codex" and not self.synthetic and (observation is None or observation.billing != "api_key"):
                quote = None
            uncertain = connection.execute(
                "SELECT 1 FROM app_model_calls WHERE created_at>=? AND status!='running' AND "
                "provider_started IS DISTINCT FROM 0 AND "
                "((? > 0 AND (status='uncertain' OR cost_usd IS NULL)) OR "
                "(? > 0 AND lane=? AND (status='uncertain' OR input_tokens IS NULL OR output_tokens IS NULL))) LIMIT 1",
                (day, budget, limit, lane),
            ).fetchone()
            if uncertain and (budget or limit):
                raise AppError("spend_accounting_unresolved", "Model usage is unresolved; inspect the retained receipts before further calls.", 409)
            totals = connection.execute(
                "SELECT COALESCE(SUM(cost_usd),0),COALESCE(SUM(CASE WHEN lane=? THEN CAST(input_tokens AS DOUBLE PRECISION)+output_tokens ELSE 0 END),0) "
                "FROM app_model_calls WHERE created_at>=?", (lane, day)
            ).fetchone()
            if (budget and totals[0] >= budget) or (limit and totals[1] >= limit):
                raise AppError("spend_limit_reached", "The configured model spend or lane token limit has been reached.", 409)
            active = connection.execute("SELECT COUNT(*) FROM app_model_calls WHERE status='running' AND lane=?", (lane,)).fetchone()[0]
            capacity = _lane_capacity(settings, lane)
            # LinkedIn pages can admit independent title batches using worker capacity.
            # All Discovery calls still share an explicitly configured lane limit.
            if lane == "discovery" and payload["operation"] == "discovery.title_screen":
                capacity = settings["laneConcurrency"].get(lane)
            lane_busy = capacity is not None and active >= capacity
            token_busy = capacity is None and bool(limit and active)
            # A capped budget must settle a call before a peer can spend the
            # same allowance, even if they use different lanes or providers.
            budget_busy = bool(budget and connection.execute(
                "SELECT 1 FROM app_model_calls WHERE status='running' LIMIT 1",
            ).fetchone())
            scoring_wait = lane == "scoring" and self._scoring_admission.busy(
                lane_busy or token_busy or (budget_busy and active > 0),
            )
            if lane_busy:
                raise ModelCapacityBusy("model_lane_busy", "The model lane is at its configured capacity.", 429)
            if token_busy:
                raise ModelCapacityBusy("model_lane_busy", "A token-limited model call in this lane is still settling.", 429)
            if budget_busy:
                raise ModelCapacityBusy("model_budget_busy", "A budgeted model call is still settling.", 429)
            if scoring_wait:
                raise ModelCapacityBusy("model_lane_busy", "The scoring lane has an earlier waiting call.", 429)
            connection.execute(
                "INSERT INTO app_model_calls(receipt_id,operation,provider,model,lane,prompt_version,input_fingerprint,created_at,status,owner_pid,pricing_json) "
                "VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                (receipt_id, payload["operation"], payload["provider"], payload["model"], lane,
                 payload["prompt_version"], digest, now(), "running", os.getpid(),
                 _canonical(quote) if quote is not None else None),
            )
            model_run_usage.own_call(connection, receipt_id)
            if observation is not None:
                self.codex_subscription.record(connection, receipt_id, settings, observation)
                if observation.billing == "chatgpt_subscription" and model_run_usage.current_run() is not None:
                    model_run_usage.sample(connection, receipt_id, observation)
            if owner is not None:
                connection.execute("INSERT INTO app_model_operation_receipts VALUES(?,?,?,?)",
                                   (owner, payload["operation"], digest, receipt_id))
            if shared:
                shared.bind(connection, receipt_id)
            if on_admitted is not None:
                # The caller's durable phase must own this receipt before external execution can begin.
                on_admitted(connection, receipt_id)
        return receipt_id, observation

    async def _monitor_codex(self, initial: Observation | None, binding: str | None, receipt_id):
        last_revision = None
        next_probe = 0.0
        while True:
            await asyncio.sleep(1)
            settings = self.settings.snapshot()
            if not self._needs_weekly_read(settings) and settings.get(JOBCTRL_LIMIT) is None:
                last_revision = None
                continue
            policy = (settings.get(SHARED_LIMIT), settings.get(JOBCTRL_LIMIT), settings.get(ESTIMATED_LIMIT))
            if last_revision is None and initial is not None and initial.reset is not None:
                last_revision = policy
                next_probe = asyncio.get_running_loop().time() + (3 if self.synthetic else 15)
            if last_revision == policy and asyncio.get_running_loop().time() < next_probe:
                continue
            observation = await self.codex_subscription.refresh(quota=self._needs_weekly_read(settings))
            if observation.reason == "stale":
                observation = self.codex_subscription.snapshot()
            settings = self.settings.snapshot()
            if not self._needs_weekly_read(settings) and settings.get(JOBCTRL_LIMIT) is None:
                last_revision = None
                continue
            if (binding is not None and observation.generation != binding) or (
                initial is not None and observation.billing != initial.billing
            ):
                raise AppError("codex_shared_weekly_usage_unavailable", "The Codex account binding changed during the call.", 409,
                               {"setting": SHARED_LIMIT, "reason": observation.reason or "account_changed"})
            fresh = self.codex_subscription.fresh(observation)
            verify_admission(settings, fresh, read_required=True)
            if settings.get(ESTIMATED_LIMIT) is not None:
                with self.database.connect() as connection:
                    model_run_usage.verify_estimated_weekly_policy(connection, self.settings.snapshot(connection), fresh,
                                                                   exclude_receipt=receipt_id)
            if initial is not None and initial.reset is not None and observation.reset is not None and observation.reset != initial.reset:
                raise AppError("codex_shared_weekly_usage_unavailable", "The Codex weekly window changed during the call.", 409,
                               {"setting": SHARED_LIMIT, "reason": "weekly_window_unavailable"})
            if initial is None:
                initial = observation
                binding = observation.generation
            last_revision = policy
            next_probe = asyncio.get_running_loop().time() + (3 if self.synthetic else 15)

    async def _execute_with_subscription(self, payload, execution, receipt_id, observation):
        if payload["provider"] != "codex":
            return await self._external(payload, execution, receipt_id, observation)
        binding = observation.generation if observation is not None else (None if self.synthetic else auth_generation(self.workspace))
        provider = asyncio.create_task(self._external(payload, execution, receipt_id, observation))
        monitor = asyncio.create_task(self._monitor_codex(observation, binding, receipt_id))
        try:
            done, _ = await asyncio.wait((provider, monitor), return_when=asyncio.FIRST_COMPLETED)
            if provider not in done:
                monitor.result()
            return await provider
        except BaseException as error:
            provider.cancel()
            result, = await asyncio.gather(provider, return_exceptions=True)
            if isinstance(result, BaseException) and not isinstance(error, asyncio.CancelledError):
                error.usage = getattr(result, "usage", {})
                error.provider_started = getattr(result, "provider_started", None)
            raise
        finally:
            monitor.cancel()
            await asyncio.gather(monitor, return_exceptions=True)

    def _check_codex_dispatch(self, observation, receipt_id, connection=None):
        if connection is None:
            with self.database.connect() as owned:
                return self._check_codex_dispatch(observation, receipt_id, owned)
        settings = self.settings.snapshot(connection)
        latest = self.codex_subscription.snapshot(connection)
        read_required = self._needs_codex_auth(settings)
        if observation is not None:
            observed = self.codex_subscription.fresh(observation)
            if latest.started > observation.started:
                newer = self.codex_subscription.fresh(latest)
                if newer is not None and newer.billing == observation.billing and newer.generation == observation.generation:
                    verify_admission(settings, newer, read_required=read_required)
                    model_run_usage.verify_estimated_weekly_policy(connection, settings, newer, exclude_receipt=receipt_id)
                else:
                    raise AppError("codex_shared_weekly_usage_unavailable",
                                   "The Codex account binding could not be verified just before dispatch.", 409,
                                   {"setting": SHARED_LIMIT, "reason": latest.reason or "account_changed"})
            if observed is not None and observed.reason == "account_changed":
                raise AppError("codex_shared_weekly_usage_unavailable",
                               "The Codex account changed just before dispatch.", 409,
                               {"setting": SHARED_LIMIT, "reason": "account_changed"})
            observation = observed
        verify_admission(settings, observation, read_required=read_required)
        model_run_usage.verify_estimated_weekly_policy(connection, settings, observation, exclude_receipt=receipt_id)

    async def _external(self, payload: dict, execution: ModelExecution, receipt_id, observation):
        before_turn = (lambda: self._check_codex_dispatch(observation, receipt_id)) if payload["provider"] == "codex" else None
        if self.synthetic:
            if before_turn is not None:
                try:
                    before_turn()
                except AppError as error:
                    error.provider_started = False
                    raise
            url = os.environ.get("JOBCTRL_E2E_PROVIDER_URL")
            if not url:
                raise AppError("model_unavailable", "The controlled external model provider is not configured.", 503)
            synthetic_boundary(self.workspace, url)
            try:
                async with httpx.AsyncClient(trust_env=False, follow_redirects=False, timeout=120) as client:
                    async with client.stream("POST", url, json=payload, headers={"Authorization": f"Bearer {self.synthetic['token']}"}) as response:
                        response.raise_for_status()
                        chunks = bytearray()
                        async for chunk in response.aiter_bytes():
                            chunks.extend(chunk)
                            if len(chunks) > 2 * 1024 * 1024:
                                raise AppError("model_output_too_large", "The provider output exceeds its limit.", 502)
                        result = json.loads(chunks)
            except BaseException as error:
                error.provider_started = True
                raise
            return result["value"], result.get("usage", {})
        from jobctrl.app.model_providers import execute_provider

        measurement = observation
        if payload["provider"] == "codex" and (
            measurement is None and self.codex_subscription.can_sample_native()
        ):
            try:
                async with asyncio.timeout(4):
                    measurement = await self.codex_subscription.refresh()
                if measurement.billing == "chatgpt_subscription":
                    with self.database.transaction() as connection:
                        model_run_usage.sample(connection, receipt_id, measurement)
                        if measurement.used is not None:
                            self.codex_subscription.record(connection, receipt_id, self.settings.snapshot(connection), measurement)
            except Exception:
                measurement = None
        capture = measurement is not None and measurement.billing == "chatgpt_subscription" and measurement.used is not None
        result = await execute_provider(
            workspace=self.workspace, provider=payload["provider"], model=payload["model"],
            instructions=payload["instructions"], payload={"sources": payload["sources"], "context": payload["context"]},
            response_schema=payload["response_schema"], configuration=execution.configuration(),
            before_codex_turn=before_turn,
            record_codex_turn=(lambda thread, turn: self.codex_subscription.identify(receipt_id, thread, turn))
                if capture else None,
            record_codex_estimate=(lambda micros: self.codex_subscription.estimate(
                receipt_id, micros, generation=measurement.generation,
            )) if capture else None,
        )
        return result.value, dict(input_tokens=result.input_tokens, output_tokens=result.output_tokens,
                                 cost_usd=result.cost_usd, cost_source=result.cost_source,
                                 cost_provenance=getattr(result, "cost_provenance", None),
                                 quota_measurement=measurement)

    async def determine(self, *, operation: str, instructions: str, sources, response_schema: dict,
                        context: dict | None = None, prompt_version: str = "1", lane: str = "interactive",
                        model: str | None = None, require_accounting: bool = False,
                        execution: ModelExecution | None = None, on_admitted=None) -> ModelResult:
        if type(require_accounting) is not bool:
            raise AppError("invalid_model_request", "Accounting admission must be an explicit boolean.")
        execution = self._execution(execution, model=model)
        payload = self._payload(operation=operation, instructions=instructions, sources=sources,
                                response_schema=response_schema, context=context, prompt_version=prompt_version,
                                lane=lane, execution=execution)
        admission = await admit_model_call(
            lane, lambda: self._admit_with_subscription(payload, require_accounting=require_accounting, on_admitted=on_admitted)
        )
        if isinstance(admission, ModelResult):
            return admission
        receipt_id, observation = admission
        usage = {}
        try:
            value, usage = await self._execute_with_subscription(payload, execution, receipt_id, observation)
            if not isinstance(value, dict):
                raise AppError("model_schema_violation", "The provider did not return a JSON object.", 502)
            Draft202012Validator(payload["response_schema"]).validate(value)
            encoded = _canonical(value)
            if len(encoded.encode()) > 2 * 1024 * 1024:
                raise AppError("model_output_too_large", "The provider output exceeds its limit.", 502)
        except BaseException as error:
            if isinstance(getattr(error, "usage", None), dict):
                usage = error.usage
            provider_failure = _provider_failure(error)
            if isinstance(error, AppError):
                code = error.code
            elif provider_failure and provider_failure.envelope.codex_error_code == "context_window_exceeded":
                code = "context_window_exceeded"
            elif isinstance(error, (ValidationError, ValueError, KeyError, TypeError)):
                code = "model_schema_violation"
            elif isinstance(error, asyncio.CancelledError):
                code = "model_cancelled"
            else:
                code = "model_provider_failed"
            # Native execution and billing settle independently. An observed
            # textual error or partial usage cannot settle a lost Codex stream.
            started = getattr(error, "provider_started", None)
            policy_error = isinstance(error, AppError) and code.startswith(("codex_shared_weekly_", "codex_jobctrl_weekly_", "codex_estimated_jobctrl_weekly_"))
            protected_cancellation = payload["provider"] == "codex" and isinstance(error, asyncio.CancelledError)
            codex_failure = payload["provider"] == "codex" and provider_failure is not None
            terminal_status = (provider_failure.envelope.turn_status if codex_failure and started is True
                               and provider_failure.envelope.matched_terminal_turn else None)
            uncertain = started is not False and (policy_error or protected_cancellation
                                                    or terminal_status is None and (codex_failure or not usage))
            self._settle(receipt_id, "uncertain" if uncertain else "failed", usage, error_code=code,
                         provider_started=started, terminal_status=terminal_status if not uncertain else None)
            if provider_failure is not None:
                details = provider_failure.envelope
                logging.getLogger(__name__).warning(
                    "Model provider failure receipt=%s category=%s code=%s http_status=%s provider_started=%s "
                    "error_type=%s provider_code=%s diagnostics=%s",
                    receipt_id, details.category, details.code, details.http_status,
                    started if type(started) is bool else None, details.error_type, details.codex_error_code,
                    _canonical(details.codex_diagnostics()),
                )
            if isinstance(error, (asyncio.CancelledError, KeyboardInterrupt, SystemExit)):
                raise
            if policy_error or (isinstance(error, AppError) and code == "model_credentials_unavailable" and started is False):
                raise AppError(code, error.message, error.status_code,
                               {**(error.details or {}), "receiptId": receipt_id}) from None
            raise AppError(code, "The model determination was not accepted; previous accepted work is preserved.", 502,
                           {"receiptId": receipt_id}) from None
        self._settle(receipt_id, "succeeded", usage, result_json=encoded, provider_started=True)
        if payload["provider"] == "codex" and (model_run_usage.current_run() is not None or self.synthetic):
            try:
                await self._capture_usage_sample(receipt_id, observation, usage)
            except Exception:
                pass
        return self._recorded_result(self.receipt(receipt_id))

    async def _capture_usage_sample(self, receipt_id, observation, usage):
        before = observation if self.synthetic else usage.get("quota_measurement")
        if before is None or before.billing != "chatgpt_subscription" or before.used is None:
            return
        micros = usage.get("estimated_credits_micros") if self.synthetic else None
        if not self.synthetic:
            with self.database.connect() as connection:
                row = connection.execute(
                    "SELECT estimated_credits_micros FROM app_codex_subscription_calls WHERE receipt_id=?", (receipt_id,),
                ).fetchone()
                micros = row[0] if row else None
        if type(micros) is not int or not 0 <= micros <= 2**63 - 1:
            micros = None
        after = None
        if micros is not None:
            try:
                async with asyncio.timeout(4):
                    after = await self.codex_subscription.refresh()
            except Exception:
                pass
        with self.database.transaction() as connection:
            if self.synthetic and micros is not None:
                connection.execute(
                    "UPDATE app_codex_subscription_calls SET estimated_credits_micros=?,attribution_source=? "
                    "WHERE receipt_id=? AND estimated_credits_micros IS NULL",
                    (micros, "owned_synthetic_thread_estimate", receipt_id),
                )
            model_run_usage.sample(connection, receipt_id, before, after, micros)

    @staticmethod
    def _recorded_result(receipt):
        provenance = {key: receipt[key] for key in (
            "receipt_id", "provider", "model", "lane", "prompt_version", "input_fingerprint", "created_at",
        )}
        return ModelResult(receipt["value"], provenance)

    def _settle(self, receipt_id: str, status: str, usage: dict, *, result_json=None, error_code=None, provider_started=None,
                terminal_status=None):
        def amount(name):
            value = usage.get(name)
            if value is None:
                return None
            valid = type(value) is int if name != "cost_usd" else type(value) in {int, float}
            maximum = (2**63 - 1) if name != "cost_usd" else 1000000000
            return value if valid and 0 <= value <= maximum else None
        with self.database.transaction() as connection:
            cost_source = usage.get("cost_source")
            if cost_source not in {"provider_reported", "configured_pricing_estimate", "sdk_estimate"}:
                cost_source = "provider_reported" if self.synthetic and amount("cost_usd") is not None else None
            cost = amount("cost_usd")
            pricing = connection.execute("SELECT pricing_json FROM app_model_calls WHERE receipt_id=?", (receipt_id,)).fetchone()
            quote = json.loads(pricing[0]) if pricing and pricing[0] else None
            if quote and ("configured_quote" in quote or "cost_provenance" in quote):
                quote = quote.get("configured_quote")
            if cost is None and quote and amount("input_tokens") is not None and amount("output_tokens") is not None:
                cost = (amount("input_tokens") * quote["inputUsdPerMillion"]
                        + amount("output_tokens") * quote["outputUsdPerMillion"]) / 1000000
                cost_source = "configured_pricing_estimate"
            provenance = usage.get("cost_provenance")
            keys = {"sdk", "sdk_version", "cli", "cli_version", "pricing_source"}
            if (not isinstance(provenance, dict) or set(provenance) - keys
                    or any(value is not None and (not isinstance(value, str) or len(value) > 200) for value in provenance.values())):
                provenance = None
            pricing_record = {"configured_quote": quote, "cost_provenance": provenance}
            settled = connection.execute(
                "UPDATE app_model_calls SET status=?,completed_at=?,result_json=?,error_code=?,input_tokens=?,output_tokens=?,cost_usd=?,cost_source=?,provider_started=?,pricing_json=? "
                "WHERE receipt_id=? AND status='running'",
                (status, now(), result_json, error_code, amount("input_tokens"), amount("output_tokens"), cost,
                 cost_source, int(provider_started) if type(provider_started) is bool else None,
                 _canonical(pricing_record) if quote is not None or provenance is not None else None, receipt_id),
            ).rowcount
            if settled and terminal_status is not None:
                connection.execute("INSERT INTO app_model_terminal_turns VALUES (?,?,?)",
                                   (receipt_id, "codex_matched_turn_completed_v1", terminal_status))
