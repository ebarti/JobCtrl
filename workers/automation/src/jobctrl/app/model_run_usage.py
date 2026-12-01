"""Ownership and calibration for approximate Codex weekly usage in action runs."""

from __future__ import annotations

import json
from contextlib import contextmanager
from contextvars import ContextVar
from datetime import datetime
from statistics import median

from jobctrl.app.codex_subscription import ESTIMATED_LIMIT, WEEK_MINUTES, Observation, _iso
from jobctrl.app.errors import AppError

SCHEMA = """
CREATE TABLE app_model_run_usage (
 receipt_id TEXT PRIMARY KEY REFERENCES app_model_calls(receipt_id),
 run_id TEXT NOT NULL REFERENCES app_action_runs(run_id),
 before_json TEXT, after_json TEXT, estimated_credits_micros BIGINT
);
CREATE INDEX app_model_run_usage_by_run ON app_model_run_usage(run_id);
"""
_run_id = ContextVar("model_usage_run_id", default=None)


@contextmanager
def model_usage_run(run_id):
    token = _run_id.set(run_id)
    try:
        yield
    finally:
        _run_id.reset(token)


def own_call(connection, receipt_id):
    run_id = _run_id.get()
    if run_id is not None:
        connection.execute("INSERT INTO app_model_run_usage(receipt_id,run_id) VALUES(?,?)", (receipt_id, run_id))


def current_run():
    return _run_id.get()


def sample(connection, receipt_id, before, after=None, micros=None):
    if before is None:
        return
    connection.execute(
        "UPDATE app_model_run_usage SET before_json=?,after_json=?,estimated_credits_micros=? WHERE receipt_id=?",
        (before.record(), after.record() if after is not None else None, micros, receipt_id),
    )


def _comparable(before, after):
    return (
        before.billing == after.billing == "chatgpt_subscription"
        and before.generation is not None and before.generation == after.generation
        and before.reset is not None and before.reset == after.reset
        and before.bucket == after.bucket == "codex"
        and before.window_minutes == after.window_minutes == 10080
        and before.used is not None and after.used is not None
        and before.observed <= after.started < before.reset
        and before.ordinary_usage_allowed is not False and after.ordinary_usage_allowed is not False
    )


def _calibration(connection, generation, reset, run_id):
    candidates = connection.execute(
        "SELECT u.receipt_id,u.before_json,u.after_json,u.estimated_credits_micros FROM app_model_run_usage u "
        "JOIN app_model_calls m USING(receipt_id) WHERE u.after_json IS NOT NULL AND m.status='succeeded' "
        "AND u.run_id IS DISTINCT FROM ? AND u.estimated_credits_micros>0 AND CAST(u.before_json AS JSONB)->>'generation'=? "
        "AND CAST(CAST(u.before_json AS JSONB)->>'reset' AS BIGINT)=? "
        "ORDER BY m.completed_at DESC LIMIT 50", (run_id, generation, reset),
    ).fetchall()
    qualified = []
    for row in candidates:
        before, after = (Observation(**json.loads(row[name])) for name in ("before_json", "after_json"))
        if not _comparable(before, after) or after.used < before.used or after.used >= 100:
            continue
        overlap = connection.execute(
            "SELECT 1 FROM app_model_calls WHERE provider='codex' AND receipt_id<>? "
            "AND provider_started IS DISTINCT FROM 0 AND CAST(created_at AS TIMESTAMPTZ) <= to_timestamp(?) "
            "AND (completed_at IS NULL OR CAST(completed_at AS TIMESTAMPTZ) >= to_timestamp(?)) LIMIT 1",
            (row["receipt_id"], after.observed, before.started),
        ).fetchone()
        if overlap is None:
            qualified.append((before, after, row["estimated_credits_micros"]))
    rates = []
    anchor = None
    previous = None
    credits = 0
    for before, after, micros in sorted(qualified, key=lambda pair: pair[0].started):
        if previous is not None and before.started <= previous.observed:
            continue
        if previous is not None and anchor is not None:
            unseen = connection.execute(
                "SELECT 1 FROM app_model_calls WHERE provider='codex' AND provider_started IS DISTINCT FROM 0 "
                "AND CAST(created_at AS TIMESTAMPTZ) > to_timestamp(?) AND CAST(created_at AS TIMESTAMPTZ) < to_timestamp(?) LIMIT 1",
                (previous.observed, before.started),
            ).fetchone()
            if unseen is not None or previous.used != before.used:
                anchor = None
        if anchor is None:
            anchor, credits = before, 0
        credits += micros
        previous = after
        # Include zero-movement calls and span multiple display increments.
        # Selecting only calls that cross one integer tick biases the rate.
        if after.used - anchor.used >= 2:
            rates.append((after.used - anchor.used) / credits)
            anchor = None
    return rates


def run_usage(connection, run_id):
    rows = connection.execute(
        "SELECT m.status,m.provider,m.provider_started,m.input_tokens,m.output_tokens,m.completed_at,"
        "u.before_json,u.after_json,COALESCE(u.estimated_credits_micros,s.estimated_credits_micros) estimated_credits_micros "
        "FROM app_model_run_usage u JOIN app_model_calls m USING(receipt_id) "
        "LEFT JOIN app_codex_subscription_calls s USING(receipt_id) WHERE u.run_id=? ORDER BY m.created_at",
        (run_id,),
    ).fetchall()
    rows = [row for row in rows if row["provider_started"] != 0]
    if not rows:
        return None
    def total(name):
        return sum(row[name] for row in rows) if all(row[name] is not None for row in rows) else None

    estimate = None
    codex = [row for row in rows if row["provider"] == "codex"]
    if codex and all(row["status"] == "succeeded" and row["before_json"] and
                     row["estimated_credits_micros"] is not None for row in codex):
        observations = [Observation(**json.loads(row["before_json"])) for row in codex]
        windows = {(obs.generation, obs.reset) for obs in observations if obs.billing == "chatgpt_subscription"
                   and obs.generation is not None and obs.reset is not None and obs.used is not None}
        if len(windows) == 1 and all(
            (obs.generation, obs.reset) in windows and datetime.fromisoformat(row["completed_at"]).timestamp() < obs.reset
            and (row["after_json"] is None or _comparable(obs, Observation(**json.loads(row["after_json"]))))
            for obs, row in zip(observations, codex, strict=True)
        ):
            generation, reset = windows.pop()
            rates = _calibration(connection, generation, reset, run_id)
            credits = sum(row["estimated_credits_micros"] for row in codex)
            if len(rates) >= 2 and 0 < credits * max(rates) <= 100:
                estimate = {"estimatedPercent": credits * median(rates), "sampleMinPercent": credits * min(rates),
                            "sampleMaxPercent": credits * max(rates), "sampleCount": len(rates),
                            "resetsAt": observations[0].status({})["sharedAccount"]["resetsAt"],
                            "source": "codex_account_calibrated_estimate"}
    return {"inputTokens": total("input_tokens"), "outputTokens": total("output_tokens"), "codexWeeklyEstimate": estimate,
            "codexSubscriptionObserved": any(row["before_json"] is not None for row in codex)}


def estimated_weekly_policy(connection, settings, observation, *, exclude_receipt=None):
    limit = settings.get(ESTIMATED_LIMIT)
    result = {"limitPercent": limit, "status": "disabled", "usedPercent": None,
              "source": None, "reason": None, "resetsAt": None, "sampleCount": 0}
    if limit is None or observation is not None and observation.billing == "api_key":
        return result
    result.update(status="unavailable", reason="weekly_window_unavailable")
    if (observation is None or observation.billing != "chatgpt_subscription" or observation.generation is None
            or observation.reset is None or observation.used is None or observation.ordinary_usage_allowed is False):
        return result
    result["resetsAt"] = _iso(observation.reset)
    rows = connection.execute(
        "SELECT m.status,m.created_at,m.completed_at,s.observation_json,"
        "COALESCE(s.estimated_credits_micros,u.estimated_credits_micros) AS micros "
        "FROM app_model_calls m LEFT JOIN app_codex_subscription_calls s USING(receipt_id) "
        "LEFT JOIN app_model_run_usage u USING(receipt_id) "
        "WHERE m.provider='codex' AND m.provider_started IS DISTINCT FROM 0 "
        "AND m.receipt_id IS DISTINCT FROM ? "
        "AND CAST(m.created_at AS TIMESTAMPTZ) < to_timestamp(?) "
        "AND (m.completed_at IS NULL OR CAST(m.completed_at AS TIMESTAMPTZ) >= to_timestamp(?))",
        (exclude_receipt, observation.reset, observation.reset - WEEK_MINUTES * 60),
    ).fetchall()
    credits = 0
    for row in rows:
        binding = Observation(**json.loads(row["observation_json"])) if row["observation_json"] else None
        if binding is not None and (binding.billing == "api_key" or (
            binding.billing == "chatgpt_subscription" and binding.generation is not None
            and binding.generation != observation.generation
        )):
            continue
        if (binding is None or binding.billing != "chatgpt_subscription" or binding.generation != observation.generation
                or binding.reset != observation.reset or row["status"] not in {"succeeded", "failed"}
                or row["completed_at"] is None or datetime.fromisoformat(row["completed_at"]).timestamp() >= observation.reset
                or row["micros"] is None):
            return {**result, "reason": "attribution_unavailable"}
        credits += row["micros"]
    # Use the high end of observed conversion samples to stop earlier. The
    # spread comes from shared readings and cannot bound future usage.
    rates = _calibration(connection, observation.generation, observation.reset, None)
    if len(rates) < 2:
        return {**result, "reason": "calibration_unavailable", "sampleCount": len(rates)}
    used = credits * max(rates)
    return {**result, "status": "limit_reached" if used >= limit else "available", "reason": None,
            "source": "codex_account_calibrated_estimate", "usedPercent": used, "sampleCount": len(rates)}


def verify_estimated_weekly_policy(connection, settings, observation, *, exclude_receipt=None):
    if settings.get(ESTIMATED_LIMIT) is None:
        return
    policy = estimated_weekly_policy(connection, settings, observation, exclude_receipt=exclude_receipt)
    status = policy["status"]
    if status == "unavailable":
        raise AppError("codex_estimated_jobctrl_weekly_usage_unavailable",
                       "The estimated JobCtrl weekly budget is paused because usage cannot be estimated.",
                       409, {"setting": ESTIMATED_LIMIT, "reason": policy["reason"]})
    if status == "limit_reached":
        raise AppError("codex_estimated_jobctrl_weekly_limit_reached",
                       "Estimated JobCtrl usage reached the weekly budget.", 409, {"setting": ESTIMATED_LIMIT})
