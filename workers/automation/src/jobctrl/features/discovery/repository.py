"""Feature-owned search controls and fenced durable execution."""

from __future__ import annotations

from contextlib import nullcontext
import json
from datetime import datetime, timezone
from math import ceil
import os
import random
import time
from uuid import uuid4

from jobctrl.app.errors import AppError, ConflictError, NotFoundError
from jobctrl.features.discovery import requirements_budget
from jobctrl.features.discovery.chrome_capture import close_chrome_capture_tasks, navigation_turn
from jobctrl.features.discovery.coverage import posting_summary, run_coverage
from jobctrl.features.discovery.domain import (
    BOARD_RATE_LIMIT_CODE, DEFAULT_SETTINGS, LINKEDIN_MAX_ORDINARY_INTERVAL_SECONDS, LINKEDIN_REQUEST_INTERVAL_SECONDS,
    REQUIREMENTS_ROLE_POLICY, fingerprint, now, posting_receipt_key, public_board_failure, search_role_plan,
    search_units, valid_schedule_cron, validate_settings,
)
from jobctrl.features.discovery.posting_rules import blocked_by_posting_rules, evaluate_posting_rules, validate_posting_rules
from jobctrl.features.discovery.qualification import intake_role_posting, posting_role_evidence, role_binding
from jobctrl.features.discovery.retry_turns import due_retry, record_retry_turn
from jobctrl.network.http_client import DEFAULT_RETRY_AFTER_SECONDS


def _linkedin_backoff(base):
    ceiling = min(120, 2 * base)
    return random.uniform(ceiling / 2, ceiling)


class DiscoveryRepository:
    def __init__(self, database, events, settings, *, boards):
        self.database, self.events, self.settings = database, events, settings
        self.boards = boards

    def read_settings(self, connection=None):
        if connection is None:
            with self.database.connect() as conn:
                return self.read_settings(conn)
        row = connection.execute("SELECT revision,data_json FROM discovery_settings WHERE singleton=1").fetchone()
        settings = {**DEFAULT_SETTINGS, **(json.loads(row[1]) if row else {})}
        settings["maxParallelFamilies"] = 1
        policy = self.settings.snapshot(connection) if self.settings is not None else None
        if policy is not None:
            settings.update(
                minFitScore=policy["minFitScore"],
                autoApply=policy["applyAutomationEnabled"],
                applyApprovalRequired=True,
            )
        return {
            "ok": True,
            "revision": row[0] if row else 0,
            "settings": settings,
            **({"scheduleIssue": "invalid_cron"} if not valid_schedule_cron(settings["scheduleCron"]) else {}),
            "policyRevision": policy["revision"] if policy is not None else None,
            "effectiveSettings": {
                k: {
                    "value": v,
                    "source": "persisted"
                    if row or policy is not None and k in {"minFitScore", "autoApply", "applyApprovalRequired"}
                    else "default",
                    "editable": k not in {"applyApprovalRequired", "resultsPerSite", "maxParallelFamilies"},
                    "locked": k in {"applyApprovalRequired", "resultsPerSite", "maxParallelFamilies"},
                    "activation": "inactive" if k in {"resultsPerSite", "maxParallelFamilies"} else "next_source_family"
                    if k.startswith("crawl") or k == "useBrowserHeaders"
                    else "next_run",
                }
                for k, v in settings.items()
            },
            "effective": {
                k: {
                    "value": v,
                    "source": "persisted"
                    if row or policy is not None and k in {"minFitScore", "autoApply", "applyApprovalRequired"}
                    else "default",
                    "editable": k not in {"applyApprovalRequired", "resultsPerSite", "maxParallelFamilies"},
                    "locked": k in {"applyApprovalRequired", "resultsPerSite", "maxParallelFamilies"},
                    "activation": "inactive" if k in {"resultsPerSite", "maxParallelFamilies"} else "next_source_family"
                    if k.startswith("crawl") or k == "useBrowserHeaders"
                    else "next_run",
                }
                for k, v in settings.items()
            },
        }

    def review_posting_rules(self, changes, *, jobs, accept=False):
        expected = changes.get("expectedRevision")
        required = {"expectedRevision", "policy"} | ({"previewFingerprint"} if accept else set())
        allowed = required if accept else required | {"offset"}
        offset = changes.get("offset", 0)
        if (not required <= set(changes) <= allowed or type(expected) is not int or expected < 0
                or type(offset) is not int or offset < 0):
            raise AppError("invalid_posting_rules", "Supply the Discovery revision and the proposed rule policy.")
        try:
            policy = validate_posting_rules(changes["policy"])
        except ValueError:
            raise AppError("invalid_posting_rules", "Rules need unique, nonempty literal values up to 250 characters.") from None
        with self.database.transaction() if accept else self.database.connect() as conn:
            saved = self.read_settings(conn)
            if saved["revision"] != expected:
                raise ConflictError("Discovery settings changed. Preview the rules again.")
            current = saved["settings"]["postingRulePolicy"]
            matches, changed = [], 0
            samples = jobs.list_job_snapshots(include_inactive=True, include_hidden=True, connection=conn)
            scanned = len(samples)
            for posting in samples:
                before = evaluate_posting_rules(current, posting)
                after = evaluate_posting_rules(policy, posting)
                was_filtered = blocked_by_posting_rules(before)
                would_filter = blocked_by_posting_rules(after)
                if would_filter != was_filtered:
                    changed += 1
                if after["matchedRules"] or would_filter or was_filtered:
                    matches.append({
                        "jobId": posting["job_id"], "postingRevision": posting["revision"],
                        "title": posting["title"], "employer": posting["company"],
                        "wasFiltered": was_filtered, "wouldFilter": would_filter, **after,
                    })
            matches.sort(key=lambda row: (row["wasFiltered"] == row["wouldFilter"], row["jobId"]))
            reviewed = fingerprint([expected, policy, scanned, matches])
            if accept:
                if changes["previewFingerprint"] != reviewed:
                    raise ConflictError("The preview changed. Preview the rules again.")
                return self.save_settings({"expectedRevision": expected, "postingRulePolicy": policy}, connection=conn)
            return {"ok": True, "revision": expected, "fingerprint": reviewed, "scanned": scanned,
                    "changed": changed, "matching": len(matches), "offset": offset, "jobs": matches[offset:offset + 50]}

    def save_settings(self, changes, *, connection=None):
        with nullcontext(connection) if connection is not None else self.database.transaction() as conn:
            previous = self.read_settings(conn)
            expected = changes.get("expectedRevision", changes.get("revision"))
            if previous["revision"] > 0 and expected is None:
                raise AppError("expected_revision_required", "Supply the saved Discovery settings revision.", 428)
            if expected is not None and expected != previous["revision"]:
                raise ConflictError()
            if ("scheduleCron" in changes or changes.get("schedulingEnabled") is True) and not valid_schedule_cron(
                changes.get("scheduleCron", previous["settings"]["scheduleCron"])
            ):
                raise AppError("invalid_discovery_schedule", "Enter a valid five-field cron expression for the UTC new-job schedule.")
            if changes.get("applyApprovalRequired") is False:
                raise AppError(
                    "exact_application_approval_required", "Exact application approval cannot be disabled.", 409
                )
            if self.settings is not None:
                policy = self.settings.snapshot(conn)
                patch = {
                    target: changes[source]
                    for source, target in (("minFitScore", "minFitScore"), ("autoApply", "applyAutomationEnabled"))
                    if source in changes and changes[source] != policy[target]
                }
                if patch:
                    expected_policy = changes.get("expectedPolicyRevision")
                    if expected_policy is None:
                        raise AppError(
                            "expected_policy_revision_required", "Supply the saved application policy revision.", 428
                        )
                    self.settings.update(patch, expected_revision=expected_policy, connection=conn)
            try:
                settings = validate_settings(
                    {
                        **previous["settings"],
                        **{
                            k: v
                            for k, v in changes.items()
                            if k in DEFAULT_SETTINGS or k in {"countryIndeed", "confirmedTargets"}
                        },
                    }
                )
            except (ValueError, TypeError):
                raise AppError("invalid_discovery_settings", "The Discovery settings are invalid.") from None
            settings["maxParallelFamilies"] = 1
            revision = previous["revision"] + 1
            owned = {
                k: v for k, v in settings.items() if k not in {"minFitScore", "autoApply", "applyApprovalRequired"}
            }
            conn.execute(
                "INSERT INTO discovery_settings VALUES(1,?,?) ON CONFLICT(singleton) DO UPDATE SET revision=excluded.revision,data_json=excluded.data_json",
                (revision, json.dumps(owned, ensure_ascii=False)),
            )
            self.events.append(
                conn, "DiscoverySettingsUpdated", {"revision": revision}, feature="discovery", aggregate_id="settings"
            )
            result = self.read_settings(conn)
        return result

    def sources(self):
        with self.database.connect() as conn:
            result = []
            for row in conn.execute("SELECT * FROM discovery_sources ORDER BY state,source_id"):
                board = row["source_id"].removeprefix("jobstreaming:")
                if row["source_id"] != "jobstreaming:" + board or board not in self.boards:
                    continue
                source = {
                    **self._board_definition(board),
                    "sourceId": row["source_id"],
                    "state": row["state"],
                    "revision": row["revision"],
                    "updatedAt": row["updated_at"],
                }
                runs = conn.execute(
                    "SELECT * FROM discovery_source_runs WHERE source_id=? ORDER BY updated_at DESC LIMIT 100",
                    (row["source_id"],),
                ).fetchall()
                source["quality"] = {
                    "runCount": len(runs),
                    "failedRunCount": sum(r["status"] == "failed" for r in runs),
                    "observedJobs": sum(r["observed_jobs"] for r in runs),
                    "newJobs": sum(r["new_jobs"] for r in runs),
                    "lastRunId": runs[0]["run_id"] if runs else None,
                    "lastErrorClass": runs[0]["error_code"] if runs else None,
                    "recommendedState": row["state"],
                }
                failures = 0
                for source_run in runs:
                    if source_run["status"] != "failed":
                        break
                    failures += 1
                source.update(
                    {
                        "recommendedState": "normal" if row["state"] == "active" else row["state"],
                        "lastRunId": runs[0]["run_id"] if runs else None,
                        "lastRunCompletedAt": runs[0]["updated_at"] if runs else None,
                        "lastErrorClass": runs[0]["error_code"] if runs else None,
                        "consecutiveFailures": failures,
                        "observedJobs": sum(r["observed_jobs"] for r in runs),
                        "newJobs": sum(r["new_jobs"] for r in runs),
                        "duplicateRate": None,
                        "activeVerificationRate": None,
                        "fullDescriptionSuccessRate": None,
                        "applyUrlSuccessRate": None,
                        "qualityTrend": "unknown",
                    }
                )
                source["politeness"] = {
                    "robotsDisallowedCount": 0,
                    "rateLimitedCount": sum(
                        r["error_code"] in {BOARD_RATE_LIMIT_CODE, "rate_limited", "source_acquisition_deferred"} for r in runs
                    ),
                    "budgetExhaustedCount": sum(r["error_code"] == "source_budget_exhausted" for r in runs),
                    "lastBlockedReason": None,
                    "lastBlockedAt": None,
                }
                result.append(source)
        return {"ok": True, "sources": result}

    @staticmethod
    def _board_definition(board):
        return {
            "sourceId": "jobstreaming:" + board,
            "kind": "broad_board",
            "displayName": board,
            "owner": "system",
            "priority": "lead_generator",
            "policyId": "broad_board_lead_generator",
            "adapterConfig": {"board": board},
        }

    def source(self, source_id, *, connection=None):
        board = source_id.removeprefix("jobstreaming:")
        if source_id != "jobstreaming:" + board or board not in self.boards:
            raise NotFoundError("The JobStreaming board does not exist.")
        with nullcontext(connection) if connection is not None else self.database.connect() as conn:
            row = conn.execute("SELECT state,revision FROM discovery_sources WHERE source_id=?", (source_id,)).fetchone()
        if row is None:
            raise NotFoundError("The JobStreaming board does not exist.")
        return {**self._board_definition(board), "state": row["state"], "revision": row["revision"]}

    def set_board_state(self, source_id, state, expected):
        if not isinstance(state, str) or state not in {"active", "experimental", "disabled", "quarantined"}:
            raise AppError("invalid_source_state", "Choose a valid board state.")
        with self.database.transaction() as conn:
            source = self.source(source_id, connection=conn)
            if type(expected) is not int or source["revision"] != expected:
                raise ConflictError()
            revision = expected + 1
            conn.execute("UPDATE discovery_sources SET revision=?,state=?,updated_at=? WHERE source_id=?",
                         (revision, state, now(), source_id))
            self.events.append(conn, "DiscoverySourceUpdated", {"sourceId": source_id, "revision": revision},
                               feature="discovery", aggregate_id=source_id)
            return {"ok": True, "source": {**source, "state": state, "revision": revision}}

    def seed_boards(self):
        with self.database.transaction() as conn:
            for board in self.boards:
                source = self._board_definition(board)
                conn.execute("INSERT INTO discovery_sources VALUES(?,1,'active',?,?) ON CONFLICT(source_id) DO NOTHING",
                             (source["sourceId"], json.dumps(source), now()))

    def captures(self):
        with self.database.connect() as conn:
            return {
                "ok": True,
                "items": [
                    {
                        **json.loads(r["data_json"]),
                        "itemId": r["item_id"],
                        "lifecycleId": r["lifecycle_id"],
                        "generation": r["generation"],
                        "status": "pending" if r["state"] == "prepared" else r["state"],
                    }
                    for r in conn.execute(
                        "SELECT * FROM discovery_captures WHERE state IN ('pending','prepared') ORDER BY updated_at DESC"
                    )
                ],
            }

    def capture_item(self, item_id):
        with self.database.connect() as conn:
            row = conn.execute("SELECT * FROM discovery_captures WHERE item_id=?", (item_id,)).fetchone()
        if not row:
            raise NotFoundError("The capture request does not exist.")
        return {
            **json.loads(row["data_json"]),
            "itemId": row["item_id"],
            "lifecycleId": row["lifecycle_id"],
            "generation": row["generation"],
            "status": row["state"],
        }

    def assert_capture_import_current(self, connection, item_id, generation, lifecycle_id, owner_token):
        row = connection.execute(
            "SELECT lifecycle_id,generation,state,data_json FROM discovery_captures WHERE item_id=?", (item_id,)
        ).fetchone()
        if (
            not row
            or row["lifecycle_id"] != lifecycle_id
            or row["generation"] != generation
            or row["state"] not in {"pending", "prepared"}
            or json.loads(row["data_json"]).get("importOwner", {}).get("token") != owner_token
        ):
            raise ConflictError("This capture request changed during extraction.")

    def transition_capture(self, item_id, action, *, lifecycle_id=None, job_id=None):
        states = {"prepare": "prepared", "import": "imported", "dismiss": "dismissed", "supersede": "pending"}
        with self.database.transaction() as conn:
            row = conn.execute("SELECT * FROM discovery_captures WHERE item_id=?", (item_id,)).fetchone()
            if not row:
                raise NotFoundError()
            if lifecycle_id is not None and lifecycle_id != row["lifecycle_id"]:
                raise ConflictError("This capture request has been superseded.")
            if row["state"] not in {"pending", "prepared"} and action != "supersede":
                raise ConflictError("This capture has already been resolved.")
            data = json.loads(row["data_json"])
            if action in {"prepare", "supersede"}:
                for key in (
                    "submittedInputHash",
                    "captureProvenance",
                    "importOwner",
                    "jobId",
                    "importedAt",
                    "dismissedAt",
                ):
                    data.pop(key, None)
            if job_id:
                data["jobId"] = job_id
                data["importedAt"] = now()
            if action == "dismiss":
                data["dismissedAt"] = now()
            lifecycle = fingerprint(str(uuid4())) if action in {"prepare", "supersede"} else row["lifecycle_id"]
            generation = row["generation"] + int(action in {"prepare", "supersede"})
            conn.execute(
                "UPDATE discovery_captures SET lifecycle_id=?,generation=?,state=?,data_json=?,updated_at=? WHERE item_id=?",
                (lifecycle, generation, states[action], json.dumps(data), now(), item_id),
            )
            self.events.append(
                conn,
                "DiscoveryCaptureUpdated",
                {"itemId": item_id, "status": states[action]},
                feature="discovery",
                aggregate_id=item_id,
            )
        return {"ok": True, **self.capture_item(item_id)}

    def claim_capture_import(self, item_id, generation, lifecycle_id, input_hash, provenance):
        with self.database.transaction() as conn:
            row = conn.execute("SELECT * FROM discovery_captures WHERE item_id=?", (item_id,)).fetchone()
            if (
                not row
                or row["generation"] != generation
                or row["lifecycle_id"] != lifecycle_id
                or row["state"] not in {"pending", "prepared"}
            ):
                raise AppError(
                    "manual_capture_state_changed",
                    "The capture lifetime changed.",
                    409,
                    {"reason": "manual_capture_state_changed"},
                )
            data = json.loads(row["data_json"])
            if data.get("submittedInputHash") and data["submittedInputHash"] != input_hash:
                raise AppError(
                    "capture_replay_mismatch",
                    "Prepare a new capture lifetime before changing previously submitted content.",
                    409,
                    {"reason": "capture_replay_mismatch"},
                )
            owner = data.get("importOwner")
            if owner and owner.get("expiresAt", 0) > time.time():
                alive = True
                try:
                    os.kill(owner["pid"], 0)
                except ProcessLookupError:
                    alive = False
                except (PermissionError, KeyError, TypeError):
                    pass
                if alive:
                    raise AppError(
                        "manual_capture_in_progress",
                        "The submitted capture is still being processed.",
                        409,
                        {"reason": "manual_capture_in_progress"},
                    )
            token = str(uuid4())
            data.update(
                submittedInputHash=input_hash,
                captureProvenance=provenance,
                importOwner={"token": token, "pid": os.getpid(), "expiresAt": time.time() + 600},
            )
            conn.execute(
                "UPDATE discovery_captures SET data_json=?,updated_at=? WHERE item_id=?",
                (json.dumps(data), now(), item_id),
            )
        return token

    def release_capture_import(self, item_id, token):
        with self.database.transaction() as conn:
            row = conn.execute("SELECT data_json FROM discovery_captures WHERE item_id=?", (item_id,)).fetchone()
            if row:
                data = json.loads(row[0])
                if data.get("importOwner", {}).get("token") == token:
                    data.pop("importOwner", None)
                    conn.execute(
                        "UPDATE discovery_captures SET data_json=? WHERE item_id=?", (json.dumps(data), item_id)
                    )

    def complete_capture_import(
        self, item_id, generation, lifecycle_id, input_hash, provenance, job_id, token=None, connection=None
    ):
        from contextlib import nullcontext

        with nullcontext(connection) if connection is not None else self.database.transaction() as conn:
            row = conn.execute("SELECT * FROM discovery_captures WHERE item_id=?", (item_id,)).fetchone()
            if not row or row["generation"] != generation or row["lifecycle_id"] != lifecycle_id:
                raise AppError(
                    "manual_capture_state_changed",
                    "The capture lifetime changed after acceptance.",
                    409,
                    {"reason": "manual_capture_state_changed"},
                )
            data = json.loads(row["data_json"])
            if (
                data.get("submittedInputHash") != input_hash
                or token is not None
                and data.get("importOwner", {}).get("token") != token
            ):
                raise AppError(
                    "capture_replay_mismatch",
                    "The accepted capture does not match submitted input.",
                    409,
                    {"reason": "capture_replay_mismatch"},
                )
            data.update(jobId=job_id, importedAt=data.get("importedAt") or now(), captureProvenance=provenance)
            data.pop("importOwner", None)
            conn.execute(
                "UPDATE discovery_captures SET state='imported',data_json=?,updated_at=? WHERE item_id=?",
                (json.dumps(data), now(), item_id),
            )
            self.events.append(
                conn,
                "DiscoveryCaptureUpdated",
                {"itemId": item_id, "status": "imported", "jobId": job_id},
                feature="discovery",
                aggregate_id=item_id,
            )
            result = {
                **data,
                "itemId": item_id,
                "lifecycleId": lifecycle_id,
                "generation": generation,
                "status": "imported",
            }
        return {"ok": True, **result}

    def continuation_request(self, payload, connection=None):
        """Freeze unfinished LinkedIn units and the unspent portion of the original budget."""
        if connection is None:
            with self.database.connect() as conn:
                return self.continuation_request(payload, conn)
        parent = payload.get("resumeFromRunId")
        if set(payload) != {"resumeFromRunId"} or not isinstance(parent, str) or not 0 < len(parent) <= 120:
            raise AppError("invalid_discovery_resume", "Choose one previous search to continue with its saved criteria.")
        row = connection.execute("SELECT * FROM discovery_runs WHERE run_id=?", (parent,)).fetchone()
        if not row or row["status"] not in {"failed", "partial"}:
            raise AppError("discovery_resume_unavailable", "Only a finished search paused by LinkedIn can be continued.", 409)
        prior = json.loads(row["request_json"])
        source = connection.execute(
            "SELECT error_code FROM discovery_source_runs WHERE run_id=? AND source_id='jobstreaming:linkedin'", (parent,)
        ).fetchone()
        if not source or source["error_code"] not in {BOARD_RATE_LIMIT_CODE, "rate_limited"}:
            raise AppError("discovery_resume_unavailable", "This search has no paused LinkedIn source.", 409)
        self._require_no_continuation(connection, parent)
        if self.source("jobstreaming:linkedin", connection=connection)["state"] not in {"active", "experimental"}:
            raise AppError("discovery_resume_unavailable", "Enable the LinkedIn source before continuing this search.", 409)
        wait = self.cooldown("linkedin", connection)
        if wait is not None and wait > 0:
            seconds = ceil(wait)
            raise AppError("discovery_retry_too_early", f"LinkedIn asked JobCtrl to wait. Try again in {seconds} seconds.",
                           409, {"retryAfterSeconds": seconds})
        remaining = prior["settings"]["newJobLimit"] - row["new_jobs"]
        if remaining <= 0:
            raise AppError("discovery_resume_unavailable", "This search already reached its new-job limit.", 409)
        states = {r["unit_id"]: r for r in connection.execute(
            "SELECT unit_id,status,result_json FROM discovery_units WHERE run_id=?", (parent,)
        )}
        inherited = prior.get("resumeUnits")
        checkpoints = {}
        for unit in search_units(prior["settings"], isolate_boards=prior.get("boardUnitsVersion") == 1,
                                 source_fetch_policy=prior.get("sourceFetchPolicy")):
            key = unit["unit_id"]
            if unit["sites"] != ["linkedin"] or inherited is not None and key not in inherited:
                continue
            state = states.get(key)
            if state is None:
                checkpoints[key] = (inherited or {}).get(key)
                continue
            failure = json.loads(state["result_json"] or "{}").get("failure", {})
            if state["status"] in {"deferred", "waiting_for_query_turn", "running", "waiting_for_source", "page_received"} or (
                state["status"] == "failed" and failure.get("code") in {BOARD_RATE_LIMIT_CODE, "rate_limited"}
            ):
                checkpoints[key] = parent
        if not checkpoints:
            raise AppError("discovery_resume_unavailable", "This search has no resumable LinkedIn positions.", 409)
        return {**prior, "settings": {**prior["settings"], "newJobLimit": remaining},
                "command_hash": fingerprint(payload), "resumeFromRunId": parent, "resumeUnits": checkpoints}

    @staticmethod
    def _require_no_continuation(connection, parent):
        if connection.execute(
            "SELECT 1 FROM discovery_operations WHERE operation_id=?", ("linkedin-continuation:" + parent,)
        ).fetchone():
            raise AppError("discovery_resume_unavailable", "This search was already continued. Open the latest result.", 409)

    def claim_run(self, run_id, request):
        request_hash, token, clock = fingerprint(request), str(uuid4()), time.time()
        with self.database.transaction() as conn:
            row = conn.execute("SELECT * FROM discovery_runs WHERE run_id=?", (run_id,)).fetchone()
            if row and row["request_hash"] != request_hash:
                raise ConflictError("The saved Discovery run has different inputs.")
            if row and row["cancel_requested"]:
                raise AppError("action_cancelled", "Discovery was cancelled.", 409)
            if row and row["result_json"] and row["status"] in {"completed", "partial", "failed"}:
                return {"completed": True, "result": json.loads(row["result_json"])}
            # A retried durable activity takes a new epoch. Every admission and
            # cursor write checks that epoch, fencing an uncooperative old read.
            if row:
                conn.execute(
                    "UPDATE discovery_runs SET status='running',owner_token=?,epoch=epoch+1,lease_until=?,updated_at=?,failure_code=NULL WHERE run_id=?",
                    (token, clock + 120, now(), run_id),
                )
                epoch = row["epoch"] + 1
            else:
                if parent := request.get("resumeFromRunId"):
                    self._require_no_continuation(conn, parent)
                    conn.execute("INSERT INTO discovery_operations VALUES(?,'linkedin_continuation',?,?,?)",
                                 ("linkedin-continuation:" + parent, request_hash, json.dumps(run_id), now()))
                conn.execute(
                    "INSERT INTO discovery_runs(run_id,status,request_hash,request_json,owner_token,epoch,lease_until,created_at,updated_at) VALUES(?,'running',?,?,?,1,?,?,?)",
                    (run_id, request_hash, json.dumps(request), token, clock + 120, now(), now()),
                )
                epoch = 1
                if parent := request.get("resumeFromRunId"):
                    self._copy_continuation(conn, run_id, request["resumeUnits"])
            self.events.append(
                conn,
                "DiscoveryRunUpdated",
                {"runId": run_id, "status": "running"},
                feature="discovery",
                aggregate_id=run_id,
            )
        return {"completed": False, "run_id": run_id, "token": token, "epoch": epoch}

    @staticmethod
    def _copy_continuation(conn, run_id, coordinates):
        from jobctrl.features.discovery.adapters.checkpoints import insert_checkpoint, read_checkpoint

        for unit_id, source in coordinates.items():
            if source is None:
                continue
            saved = read_checkpoint(conn, source, unit_id)
            if saved is None:
                raise AppError("discovery_resume_checkpoint_missing", "The saved board position is unavailable.", 409)
            insert_checkpoint(conn, run_id, unit_id, saved.model_copy(update={"revision": 0}))
            prior = conn.execute("SELECT data_json,result_json FROM discovery_units WHERE run_id=? AND unit_id=?", (source,unit_id)).fetchone()
            details = json.loads(prior["result_json"] or "{}") if prior else {}
            if prior and details.get("sourceTerminations"):
                restored = {k: details[k] for k in ("sourceTerminations","termination") if k in details}
                conn.execute("INSERT INTO discovery_units VALUES(?,?,'page_received',?,?,?)",
                             (run_id,unit_id,prior["data_json"],json.dumps(restored),now()))
            # A received listing can still await a detail fetch or role decision.
            for row in conn.execute("SELECT * FROM discovery_postings WHERE run_id=? AND unit_id=? AND status='pending' ORDER BY received_order",
                                    (source, unit_id)):
                key = posting_receipt_key(run_id, unit_id, row["site"], row["job_key"])
                conn.execute("INSERT INTO discovery_postings(run_id,unit_id,receipt_key,site,job_key,status,listing_json,detail_json) "
                             "VALUES(?,?,?,?,?,'pending',?,?)",
                             (run_id, unit_id, key, row["site"], row["job_key"], row["listing_json"], row["detail_json"]))

    def guard_run(self, conn, lease):
        row = conn.execute("SELECT * FROM discovery_runs WHERE run_id=?", (lease["run_id"],)).fetchone()
        if (
            row is None
            or row["owner_token"] != lease["token"]
            or row["epoch"] != lease["epoch"]
            or row["lease_until"] <= time.time()
        ):
            raise ConflictError("This Discovery execution no longer owns the run.")
        if row["cancel_requested"] or row["status"] != "running":
            raise AppError("action_cancelled", "Discovery was cancelled.", 409)
        return dict(row)

    def heartbeat(self, lease):
        with self.database.transaction() as conn:
            self.guard_run(conn, lease)
            conn.execute(
                "UPDATE discovery_runs SET lease_until=?,updated_at=? WHERE run_id=?",
                (time.time() + 120, now(), lease["run_id"]),
            )

    def cancel(self, run_id):
        with self.database.transaction() as conn:
            row = conn.execute("SELECT status FROM discovery_runs WHERE run_id=?", (run_id,)).fetchone()
            if not row:
                raise NotFoundError()
            conn.execute(
                "UPDATE discovery_runs SET cancel_requested=1,status=CASE WHEN status='running' THEN 'cancelled' ELSE status END,updated_at=? WHERE run_id=?",
                (now(), run_id),
            )
            close_chrome_capture_tasks(conn, run_id)
            self.events.append(
                conn,
                "DiscoveryRunUpdated",
                {"runId": run_id, "status": "cancelled"},
                feature="discovery",
                aggregate_id=run_id,
            )
        return {"ok": True, "runId": run_id, "status": "cancelled"}

    def finalize_action(self, run_id, status, error_code, connection):
        close_chrome_capture_tasks(connection, run_id)
        changed = connection.execute(
            "UPDATE discovery_runs SET status=?,cancel_requested=?,owner_token=NULL,lease_until=0,failure_code=?,updated_at=? "
            "WHERE run_id=? AND status='running'", (status, int(status == "cancelled"), error_code, now(), run_id)).rowcount
        if changed:
            connection.execute("UPDATE discovery_source_runs SET status=?,updated_at=? WHERE run_id=? AND status='running'",
                               (status, now(), run_id))
            self.events.append(connection, "DiscoveryRunUpdated", {"runId": run_id, "status": status},
                               feature="discovery", aggregate_id=run_id)

    def run_summary(self, run_id, connection=None):
        with nullcontext(connection) if connection is not None else self.database.connect() as conn:
            row = conn.execute("SELECT * FROM discovery_runs WHERE run_id=?", (run_id,)).fetchone()
            return {"runId": run_id, "newJobs": row["new_jobs"], "observedJobs": row["observed_jobs"],
                    "createdAt": row["created_at"], "updatedAt": row["updated_at"], "failureCode": row["failure_code"],
                    **({"resumeFromRunId": parent} if (parent := json.loads(row["request_json"]).get("resumeFromRunId")) else {})}

    def runs(self):
        with self.database.connect() as conn:
            rows = conn.execute("""
                SELECT recent.*, recent.request_json::jsonb->>'resumeFromRunId' AS parent,
                       link.result_json::jsonb#>>'{}' AS child
                FROM (SELECT * FROM discovery_runs ORDER BY created_at DESC,run_id LIMIT 100) recent
                LEFT JOIN discovery_operations link ON link.operation_id='linkedin-continuation:' || recent.run_id
                ORDER BY recent.created_at DESC,recent.run_id
            """).fetchall()
            ids = [row["run_id"] for row in rows]
            clock = time.time()
            board_waits = {
                row["board"]: {
                    "board": row["board"], "retryAtEpochSeconds": row["retry_at"],
                    "retryAfterSeconds": ceil(row["retry_at"] - clock),
                    "retryDelaySource": "provider" if row["retry_advertised"] else "estimated",
                }
                for row in conn.execute(
                    "SELECT board,retry_at,retry_advertised FROM discovery_provider_cooldowns WHERE retry_at>? ORDER BY board", (clock,)
                )
            }
            waits = {}
            for row in conn.execute("""
                SELECT DISTINCT u.run_id,board.value AS board FROM discovery_units u
                CROSS JOIN LATERAL jsonb_array_elements_text(u.data_json::jsonb->'sites') board
                WHERE u.run_id=ANY(?) AND board.value=ANY(?) AND (
                  u.status='waiting_for_source' OR
                  (u.status='failed' AND u.result_json::jsonb#>>'{failure,code}' IN ('discovery_provider_rate_limited','rate_limited'))
                ) ORDER BY u.run_id,board.value
            """, (ids, list(board_waits))):
                waits.setdefault(row["run_id"], []).append(board_waits[row["board"]])
            coverage = run_coverage(conn, rows)
            return {
                "ok": True,
                "activeCooldowns": list(board_waits.values()),
                "runs": [
                    {
                        "runId": r["run_id"],
                        "status": r["status"],
                        "newJobs": r["new_jobs"],
                        "observedJobs": r["observed_jobs"],
                        "cooldowns": waits.get(r["run_id"], []),
                        **coverage[r["run_id"]],
                        **({"resumeFromRunId": r["parent"]} if r["parent"] else {}),
                        **({"continuedByRunId": r["child"]} if r["child"] else {}),
                        "failureCode": r["failure_code"],
                        "failures": [public_board_failure(failure) for failure in
                                     (json.loads(r["result_json"]) if r["result_json"] else {}).get("failures", [])],
                        "createdAt": r["created_at"],
                        "updatedAt": r["updated_at"],
                    }
                    for r in rows
                ],
            }

    def progress_summary(self, *, limit=100):
        with self.database.connect() as conn:
            result = []
            for run in conn.execute(
                "SELECT * FROM discovery_runs ORDER BY created_at DESC LIMIT ?", (max(1, min(100, limit)),)
            ):
                units = [
                    {
                        "unitId": unit["unit_id"],
                        "status": unit["status"],
                        "updatedAt": unit["updated_at"],
                        "sourceFamily": json.loads(unit["data_json"]).get("source_family", "unknown"),
                        "sourceId": json.loads(unit["data_json"]).get("source_id"),
                        "termination": (json.loads(unit["result_json"]) if unit["result_json"] else {}).get("termination"),
                    }
                    for unit in conn.execute(
                        "SELECT * FROM discovery_units WHERE run_id=? ORDER BY updated_at,unit_id", (run["run_id"],)
                    )
                ]
                sources = [
                    {
                        "sourceId": source["source_id"],
                        "status": source["status"],
                        "newJobs": source["new_jobs"],
                        "observedJobs": source["observed_jobs"],
                        "failureCode": source["error_code"],
                        "updatedAt": source["updated_at"],
                    }
                    for source in conn.execute(
                        "SELECT * FROM discovery_source_runs WHERE run_id=? ORDER BY source_id", (run["run_id"],)
                    )
                ]
                result.append(
                    {
                        "runId": run["run_id"],
                        "status": run["status"],
                        "executionEpoch": run["epoch"],
                        "newJobs": run["new_jobs"],
                        "observedJobs": run["observed_jobs"],
                        "createdAt": run["created_at"],
                        "updatedAt": run["updated_at"],
                        "failureCode": run["failure_code"],
                        "units": units,
                        "sources": sources,
                        "knownUnitCount": len(units),
                        "completedUnitCount": sum(unit["status"] == "completed" for unit in units),
                        "totalCompleteness": "recorded_units_only",
                    }
                )
        return {
            "runs": result,
            "observedAt": now(),
            "authority": "committed_discovery_records",
            "caveats": [
                "Unit totals include only units recorded by execution; unstarted source fan-out may add units.",
                "Recorded status and timestamps are not independent worker-liveness proof.",
            ],
        }

    def settle(self, lease, status, result=None, failure_code=None, *, connection=None):
        with nullcontext(connection) if connection is not None else self.database.transaction() as conn:
            row = conn.execute("SELECT * FROM discovery_runs WHERE run_id=?", (lease["run_id"],)).fetchone()
            if row is None or row["owner_token"] != lease["token"] or row["epoch"] != lease["epoch"]:
                raise ConflictError("The Discovery run has another owner.")
            if row["cancel_requested"]:
                status = "cancelled"
            if result is not None:
                result = {**result, "status": status, "ok": status == "completed" and result.get("ok", True)}
            conn.execute(
                "UPDATE discovery_runs SET status=?,owner_token=NULL,lease_until=0,result_json=?,failure_code=?,updated_at=? WHERE run_id=?",
                (status, json.dumps(result) if result else None, failure_code, now(), lease["run_id"]),
            )
            conn.execute(
                "UPDATE discovery_source_runs SET status=?,updated_at=? WHERE run_id=? AND status='running'",
                ("completed" if status in {"completed", "partial"} else status, now(), lease["run_id"]),
            )
            close_chrome_capture_tasks(conn, lease["run_id"])
            self.events.append(
                conn,
                "DiscoveryRunUpdated",
                {"runId": lease["run_id"], "status": status},
                feature="discovery",
                aggregate_id=lease["run_id"],
            )
        return status

    def finish_acquisition(self, lease, limit, *, expected_full):
        """Seal the final cursor, receipts, capacity and action result together.

        Reaching the shared admission limit ends unfinished acquisition, but
        does not establish provider completion. Preserve failed source state.
        """
        with self.database.transaction() as conn:
            run = self.guard_run(conn, lease)
            if json.loads(run["request_json"]).get("roleAdmissionPolicy") == REQUIREMENTS_ROLE_POLICY:
                if requirements_budget.pending(conn, lease["run_id"]):
                    return {"waitForRequirements": True}
                if expected_full and run["new_jobs"] < limit:
                    return {"refill": True}
            if run["new_jobs"] >= limit:
                conn.execute("UPDATE discovery_postings SET status='beyond_limit' WHERE run_id=? AND status='pending'", (lease["run_id"],))
                failed_sources = {
                    row[0] for row in conn.execute(
                        "SELECT source_id FROM discovery_source_runs WHERE run_id=? AND status='failed'", (lease["run_id"],)
                    )
                }
                for row in conn.execute(
                    "SELECT unit_id,status,data_json FROM discovery_units WHERE run_id=? AND status IN ('running','waiting_for_query_turn','waiting_for_source','page_received')", (lease["run_id"],)
                ).fetchall():
                    data = json.loads(row["data_json"])
                    sources = {data["source_id"]} if data.get("source_id") else {"jobstreaming:" + board for board in data.get("sites", [])}
                    if row["status"] == "running" and sources.intersection(failed_sources):
                        continue
                    conn.execute(
                        "UPDATE discovery_units SET status='budget_exhausted',result_json=(COALESCE(result_json,'{}')::jsonb || jsonb_build_object('termination','budget_exhaustion'))::text,updated_at=? WHERE run_id=? AND unit_id=?",
                        (now(), lease["run_id"], row["unit_id"]),
                    )
                conn.execute(
                    "UPDATE discovery_source_runs SET status='budget_exhausted',updated_at=? WHERE run_id=? AND status='running'",
                    (now(), lease["run_id"]),
                )
            fulfilled = conn.execute(
                "SELECT COUNT(*) FROM discovery_units WHERE run_id=? AND status IN ('completed','budget_exhausted')",
                (lease["run_id"],),
            ).fetchone()[0]
            run_id = lease["run_id"]
            failures = [json.loads(row[0]) for row in conn.execute(
                """SELECT result_json::jsonb->>'failure' FROM discovery_units
                   WHERE run_id=? AND result_json::jsonb->>'failure' IS NOT NULL""", (run_id,),
            )]
            represented = {"jobstreaming:" + site for failure in failures for site in failure.get("boards", [])}
            failures.extend(
                {"sourceId": row["source_id"], "code": row["error_code"] or "discovery_source_failed"}
                for row in conn.execute(
                    "SELECT source_id,error_code FROM discovery_source_runs WHERE run_id=? AND status='failed' ORDER BY source_id",
                    (run_id,),
                ) if row["source_id"] not in represented
            )
            status = "failed" if failures and not fulfilled else "partial" if failures else "completed"
            result = {**self.run_summary(run_id, conn), **self.run_job_ids(run_id, conn), "ok": not failures,
                      "status": status, "failures": failures, "postings": self.posting_counts(run_id, conn)}
            settled = self.settle(lease, status, result, failure_code="source_family_failed" if failures else None, connection=conn)
            return {"settled": settled, "result": result}

    def budget_remaining(self, lease, limit):
        with self.database.connect() as conn:
            run = self.guard_run(conn, lease)
            return max(0, int(limit) - run["new_jobs"])

    def requirements_budget_state(self, lease, limit):
        with self.database.connect() as conn:
            run = self.guard_run(conn, lease)
            remaining = max(0, int(limit) - run["new_jobs"])
            return remaining, not remaining and requirements_budget.pending(conn, lease["run_id"])

    def board_new_jobs_by_query(self, lease):
        """Recover each query's share from the same commits that spent the run budget."""
        with self.database.connect() as conn:
            self.guard_run(conn, lease)
            return dict(conn.execute(
                """SELECT u.data_json::jsonb->>'query', COUNT(*)
                   FROM discovery_intake_receipts r JOIN discovery_units u
                     ON u.run_id=r.run_id AND u.unit_id=r.unit_id
                   WHERE r.run_id=? AND r.outcome='accepted' AND (r.data_json::jsonb->>'isNew')::boolean
                     AND u.data_json::jsonb->>'source_family'='broad_boards'
                   GROUP BY u.data_json::jsonb->>'query'""", (lease["run_id"],)
            ))

    def linkedin_postings_by_query(self, lease):
        """Recover received work across all location variants of each LinkedIn query."""
        with self.database.connect() as conn:
            self.guard_run(conn, lease)
            return dict(conn.execute(
                """SELECT u.data_json::jsonb->>'query', COUNT(*)
                   FROM discovery_postings p JOIN discovery_units u USING (run_id,unit_id)
                   WHERE p.run_id=? AND p.site='linkedin'
                   GROUP BY u.data_json::jsonb->>'query'""", (lease["run_id"],)
            ))

    def run_request(self, run_id, connection=None):
        with nullcontext(connection) if connection is not None else self.database.connect() as conn:
            row = conn.execute("SELECT request_json FROM discovery_runs WHERE run_id=?", (run_id,)).fetchone()
            return json.loads(row[0]) if row else None

    def run_outcome(self, run_id):
        with self.database.connect() as conn:
            row = conn.execute("SELECT result_json FROM discovery_runs WHERE run_id=?", (run_id,)).fetchone()
            return json.loads(row[0]) if row and row[0] else None

    def unit(self, run_id, unit_id):
        with self.database.connect() as conn:
            row = conn.execute(
                "SELECT * FROM discovery_units WHERE run_id=? AND unit_id=?", (run_id, unit_id)
            ).fetchone()
            return (
                {
                    "status": row["status"],
                    "data": json.loads(row["data_json"]),
                    "result": json.loads(row["result_json"]) if row["result_json"] else None,
                }
                if row
                else None
            )

    def save_unit(self, lease, unit, *, status, cursor=None, result=None, connection=None):
        with nullcontext(connection) if connection is not None else self.database.transaction() as conn:
            run = self.guard_run(conn, lease)
            if status == "budget_exhausted" and json.loads(run["request_json"]).get("roleAdmissionPolicy") == REQUIREMENTS_ROLE_POLICY:
                # The adapter stopped fetching at the provisional limit. Only
                # finalization can seal the cursor once all verdicts have settled.
                status = "page_received"
                result = {k: v for k, v in (result or {}).items() if k != "termination" or v != "budget_exhaustion"}
            data = {**unit, "cursor": cursor}
            conn.execute(
                "INSERT INTO discovery_units VALUES(?,?,?,?,?,?) ON CONFLICT(run_id,unit_id) DO UPDATE SET status=excluded.status,data_json=excluded.data_json,result_json=excluded.result_json,updated_at=excluded.updated_at",
                (
                    lease["run_id"],
                    unit["unit_id"],
                    status,
                    json.dumps(data),
                    json.dumps(result) if result else None,
                    now(),
                ),
            )

    def cooldown(self, board, connection=None):
        return max(0.0, self.cooldown_deadline(board, connection) - time.time())

    def cooldown_deadline(self, board, connection=None):
        with nullcontext(connection) if connection is not None else self.database.connect() as conn:
            row = conn.execute("SELECT retry_at FROM discovery_provider_cooldowns WHERE board=?", (board,)).fetchone()
            return row[0] if row else 0.0

    @staticmethod
    def _linkedin_interval(conn):
        row = conn.execute("SELECT result_json FROM discovery_operations WHERE operation_id='request-spacing:linkedin'").fetchone()
        return json.loads(row[0]) if row else LINKEDIN_REQUEST_INTERVAL_SECONDS

    def _observe_linkedin_interval(self, conn, status):
        previous = self._linkedin_interval(conn)
        if status == 429:
            seconds = min(LINKEDIN_MAX_ORDINARY_INTERVAL_SECONDS, previous + LINKEDIN_REQUEST_INTERVAL_SECONDS)
        else:
            seconds = max(LINKEDIN_REQUEST_INTERVAL_SECONDS, previous - 1)
        if seconds != previous:
            conn.execute(
                "INSERT INTO discovery_operations VALUES('request-spacing:linkedin','board_spacing','linkedin',?,?) "
                "ON CONFLICT(operation_id) DO UPDATE SET result_json=excluded.result_json",
                (json.dumps(seconds), now()),
            )
        return seconds

    def reserve_board_request(self, lease, board, interval, *, unit_id=None, phase=None, receipt_key=None,
                              connection=None, reserve=True, chrome_dispatch=False):
        """Enforce source pacing across page turns, other runs and worker replacement."""
        with nullcontext(connection) if connection is not None else self.database.transaction() as conn:
            if lease is not None:
                self.guard_run(conn, lease)
            row = conn.execute("SELECT retry_at,next_request_at FROM discovery_provider_cooldowns WHERE board=?", (board,)).fetchone()
            clock = time.time()
            ordinary_at = 0.0
            if row:
                if row["retry_at"] > clock:
                    return {"cooldown": row["retry_at"] - clock, "cooldownUntil": row["retry_at"], "pace": 0}
                if row["next_request_at"] > clock:
                    return {"cooldown": 0, "pace": row["next_request_at"] - clock}
                if board == "linkedin":
                    ordinary_at = self._linkedin_ordinary_at(conn, row["next_request_at"])
            if board == "linkedin" and not chrome_dispatch and navigation_turn(conn, clock, ordinary_at)[1]:
                return {"cooldown": 0, "pace": 2}
            if ordinary_at > clock:
                # Only the recorded interrupted native request can use the minimum spacing.
                state = (self._linkedin_retry_state(conn, lease["run_id"], self._board_responses(conn, lease["run_id"], board))
                         if lease is not None and unit_id else {})
                if not due_retry(state, unit_id, phase, receipt_key, clock):
                    return {"cooldown": 0, "pace": ordinary_at - clock}
            if reserve:
                conn.execute("INSERT INTO discovery_provider_cooldowns(board,next_request_at) VALUES(?,?) "
                             "ON CONFLICT(board) DO UPDATE SET next_request_at=excluded.next_request_at", (board, clock + interval))
        return {"cooldown": 0, "pace": 0}

    def _linkedin_ordinary_at(self, conn, next_request_at):
        return next_request_at + self._linkedin_interval(conn) - LINKEDIN_REQUEST_INTERVAL_SECONDS

    def chrome_navigation_turn(self, conn, clock):
        row = conn.execute("SELECT retry_at,next_request_at FROM discovery_provider_cooldowns WHERE board='linkedin'").fetchone()
        available_at = max(row["retry_at"], self._linkedin_ordinary_at(conn, row["next_request_at"])) if row else 0
        return navigation_turn(conn, clock, available_at)

    def _board_responses(self, conn, run_id, board):
        row = conn.execute("SELECT result_json FROM discovery_operations WHERE operation_id=?",
                           (f"board-responses:{run_id}:{board}",)).fetchone()
        return json.loads(row[0]) if row else {"listing": 0, "detail": 0, "other": 0}

    def _save_board_responses(self, conn, run, board, observations):
        operation = f"board-responses:{run['run_id']}:{board}"
        conn.execute("INSERT INTO discovery_operations VALUES(?,'board_responses',?,?,?) ON CONFLICT(operation_id) "
                     "DO UPDATE SET result_json=excluded.result_json", (operation, run["request_hash"], json.dumps(observations), now()))

    def _linkedin_retry_state(self, conn, run_id, observations):
        if "retryTurns" in observations:
            state = observations["retryTurns"]
            pending = state.get("pending", [])
            receipts = [item["receiptKey"] for item in pending if item.get("receiptKey")]
            if receipts:
                # Another query can have supplied the same detail already. Its
                # committed reuse or terminal intake discharges the retry.
                remaining = {row[0] for row in conn.execute(
                    "SELECT receipt_key FROM discovery_postings WHERE run_id=? AND receipt_key=ANY(?) "
                    "AND status='pending' AND detail_json IS NULL", (run_id, receipts))}
                return {**state, "pending": [item for item in pending if not item.get("receiptKey") or item["receiptKey"] in remaining]}
            return state
        if not any(observations.values()):
            return {}
        # Pre-upgrade workers saved the unit and response counters in the 429
        # event. Recover it only if there has been no further LinkedIn response.
        row = conn.execute("""SELECT payload_json FROM app_events WHERE aggregate_id=?
                              AND event_type='DiscoverySourceRateLimited' AND payload_json::jsonb->>'board'='linkedin'
                              ORDER BY event_id DESC LIMIT 1""", (run_id,)).fetchone()
        prior = json.loads(row[0]) if row else {}
        if prior.get("retryAtEpochSeconds") and prior.get("responses") == observations:
            return {"pending": [{key: prior[key] for key in ("unitId", "phase", "retryAtEpochSeconds")}]}
        return {}

    def linkedin_retry_state(self, run_id):
        with self.database.connect() as conn:
            return self._linkedin_retry_state(conn, run_id, self._board_responses(conn, run_id, "linkedin"))

    def finish_retry_peer_turn(self, lease, yielded):
        # A peer can complete from cached listings without making a board
        # request. Only its committed turn releases this one-time courtesy.
        with self.database.transaction() as conn:
            self.guard_run(conn, lease)
            operation = f"board-responses:{lease['run_id']}:linkedin"
            conn.execute("""UPDATE discovery_operations SET result_json=(result_json::jsonb #- '{retryTurns,yieldToPeerOf}')::text
                            WHERE operation_id=? AND result_json::jsonb#>>'{retryTurns,yieldToPeerOf}'=?""", (operation, yielded))

    def commit_linkedin_retry_progress(self, conn, lease, unit_id, phase, progress, *, receipt_key=None, **facts):
        """Release a retry in the same transaction as its page acknowledgement or detail write."""
        operation = f"board-responses:{lease['run_id']}:linkedin"
        row = conn.execute("""SELECT result_json FROM discovery_operations WHERE operation_id=?
                              AND jsonb_array_length(result_json::jsonb#>'{retryTurns,pending}')>0""", (operation,)).fetchone()
        if not row:
            return
        observations = json.loads(row[0])
        state = observations["retryTurns"]
        completed = [item for item in state["pending"] if item["unitId"] == unit_id and item["phase"] in (phase, "acquisition")
                     and (not item.get("receiptKey") or item["receiptKey"] == receipt_key)]
        if not completed:
            return
        state["pending"] = [item for item in state["pending"] if item not in completed]
        if not any(item["unitId"] == state.get("yieldToPeerOf") for item in state["pending"]):
            state.pop("yieldToPeerOf", None)
        conn.execute("UPDATE discovery_operations SET result_json=? WHERE operation_id=?", (json.dumps(observations), operation))
        for item in completed:
            self.events.append(conn, "DiscoverySourceRetryProgressCommitted", {**item, "board": "linkedin", "phase": phase,
                "leaseEpoch": lease["epoch"], "progress": progress, **facts},
                feature="discovery", aggregate_id=lease["run_id"], stage="board_search")

    def _observe_board_response(self, conn, run, observations, board, phase, status, received, delay, interval, requested, owner,
                                *, previous_turn=None):
        if interval:
            conn.execute("UPDATE discovery_provider_cooldowns SET next_request_at=GREATEST(next_request_at,?) WHERE board=?",
                         (received.timestamp() + interval, board))
        observations[phase] = observations.get(phase, 0) + 1
        timing = {}
        if board == "linkedin":
            if status == 429 or 200 <= status < 300:
                timing["ordinaryRequestIntervalSeconds"] = self._observe_linkedin_interval(conn, status)
            if requested is not None:
                requested_at = requested.isoformat(timespec="milliseconds")
                previous = observations.get("lastRequest")
                timing["requestedAt"] = requested_at
                # A late response to an earlier dispatch cannot replace the latest sample.
                if not previous or previous["requestedAt"] <= requested_at:
                    if status == 429 and previous:
                        delta = datetime.fromisoformat(requested_at) - datetime.fromisoformat(previous["requestedAt"])
                        timing.update(previousRunBoardRequest=previous, requestStartIntervalMs=round(delta.total_seconds() * 1000))
                    observations["lastRequest"] = {"requestedAt": requested_at, "phase": phase, "httpStatus": status}
        if status == 429:
            started = datetime.fromisoformat(run["created_at"])
            counts = {key: observations[key] for key in ("listing", "detail", "other", "assessment", "saved_posting") if key in observations}
            return self._record_rate_limit(conn, run, {
                "board": board, "phase": phase, "httpStatus": status, **owner, **timing, "responses": counts,
                "elapsedMs": max(0, round((received - started).total_seconds() * 1000)),
                "receivedAt": received.isoformat(timespec="milliseconds"), "retryAfterSeconds": delay,
            }, received.timestamp(), previous_turn=previous_turn)

    def chrome_posting_rate_limit(self, conn, run_id, request, task_id, clock):
        """Renew the shared cooldown in the same transaction as the browser receipt."""
        owner = {"captureTransport": "paired_chrome", "taskId": task_id}
        if assessment := request.get("assessment"):
            run_id = assessment["search_id"]
            job_id, revision = assessment["job_id"], assessment["posting_revision"]
            run = self._acquired_posting_receipt(conn, run_id, job_id, revision, "jobstreaming:linkedin")
            owner.update(jobId=job_id, postingRevision=revision)
            if run:
                owner["receiptKey"] = run["receipt_key"]
            else:
                run = conn.execute("SELECT run_id,input_hash AS request_hash,created_at FROM app_action_runs WHERE run_id=?",
                                   (run_id,)).fetchone()
            phase = "assessment"
        else:
            run = conn.execute("SELECT run_id,request_hash,created_at FROM discovery_runs WHERE run_id=?", (run_id,)).fetchone()
            unit_id, receipt_key = request["unitId"], request["receiptKey"]
            owner.update(unitId=unit_id, receiptKey=receipt_key)
            phase = "detail"
        if run is None:
            raise ConflictError("The Chrome rate limit no longer belongs to this search.")
        observations = self._board_responses(conn, run_id, "linkedin")
        retry_state = self._linkedin_retry_state(conn, run_id, observations)
        if phase == "detail":
            previous = due_retry(retry_state, unit_id, phase, receipt_key, clock)
            if not previous or previous.get("limitedAtEpochSeconds") != request["limitedAt"]:
                raise ConflictError("The Chrome rate limit no longer matches the pending detail retry.")
        else:
            previous = {"retryAttempt": 1}
        # Chrome attests to the main document status only. The server knows
        # when this report arrived, but has no dispatch time or Retry-After.
        received = datetime.fromtimestamp(clock, tz=timezone.utc)
        throttle = self._observe_board_response(conn, run, observations, "linkedin", phase, 429, received, None,
                                                LINKEDIN_REQUEST_INTERVAL_SECONDS, None, owner, previous_turn=previous)
        if phase == "detail":
            observations["retryTurns"], _ = record_retry_turn(
                retry_state, unit_id, phase, receipt_key, clock, {**throttle, "chromeCaptureRateLimited": True},
            )
        elif "retryTurns" not in observations:
            observations["retryTurns"] = retry_state
        self._save_board_responses(conn, run, "linkedin", observations)
        return throttle["retryAtEpochSeconds"]

    def assessment_response(self, run_id, job_id, revision, response, delay, *, retry_owner=None):
        with self.database.transaction() as conn:
            run = self._acquired_posting_receipt(conn, run_id, job_id, revision, "jobstreaming:linkedin")
            if run is None and retry_owner is None:
                return
            owner = {"jobId": job_id, "postingRevision": revision}
            if run is None:
                # The retry pins a newer saved posting. Its response still
                # affects the board, but the old intake receipt cannot cite it.
                retry_id, created_at = retry_owner
                run = {"run_id": retry_id, "created_at": created_at, "request_hash": fingerprint(retry_owner)}
            else:
                owner["receiptKey"] = run["receipt_key"]
            observations = self._board_responses(conn, run["run_id"], "linkedin")
            if "receiptKey" in owner and "retryTurns" not in observations:
                observations["retryTurns"] = self._linkedin_retry_state(conn, run_id, observations)
            throttle = self._observe_board_response(conn, run, observations, "linkedin", "assessment", response.status,
                response.received, delay, LINKEDIN_REQUEST_INTERVAL_SECONDS, response.requested, owner)
            self._save_board_responses(conn, run, "linkedin", observations)
            return throttle["retryAtEpochSeconds"] if throttle else None

    def saved_posting_host_wait(self, conn, deadline, count):
        clock = time.time()
        measured = deadline is not None and deadline > clock
        requested = deadline if measured else clock + _linkedin_backoff(4 * 2 ** min(8, count))
        effective = conn.execute(
            "INSERT INTO discovery_provider_cooldowns AS c(board,retry_at) VALUES('linkedin',?) "
            "ON CONFLICT(board) DO UPDATE SET retry_at=GREATEST(c.retry_at,c.next_request_at,excluded.retry_at), "
            "retry_advertised=CASE WHEN c.retry_at >= GREATEST(c.next_request_at,excluded.retry_at) "
            "THEN c.retry_advertised ELSE 0 END RETURNING retry_at", (requested,),
        ).fetchone()[0]
        return {"retryAtEpochSeconds": effective, "hostRetryAtEpochSeconds": deadline,
                "retryDelaySource": "local_host" if measured else "estimated"}

    def saved_posting_response(self, conn, run, posting, response, delay, count):
        observations = self._board_responses(conn, run["run_id"], "linkedin")
        throttle = self._observe_board_response(conn, run, observations, "linkedin", "saved_posting", response.status,
            response.received, delay, LINKEDIN_REQUEST_INTERVAL_SECONDS, response.requested,
            {"jobId": posting["job_id"], "postingRevision": posting["posting_revision"]},
            previous_turn={"retryAttempt": count} if count else None)
        self._save_board_responses(conn, run, "linkedin", observations)
        return throttle

    def provider_response(self, lease, board, unit_id, phase, status, received, delay, interval, requested, receipt_key):
        """Commit source pacing and cumulative response counts before the SDK consumes the response."""
        with self.database.transaction() as conn:
            run = self.guard_run(conn, lease)
            observations = self._board_responses(conn, lease["run_id"], board)
            state = self._linkedin_retry_state(conn, lease["run_id"], observations) if board == "linkedin" else None
            requested_at = requested.timestamp()
            previous = due_retry(state, unit_id, phase, receipt_key, requested_at) if state is not None else None
            owner = {"unitId": unit_id, "leaseEpoch": lease["epoch"], **({"receiptKey": receipt_key} if receipt_key else {})}
            throttle = self._observe_board_response(conn, run, observations, board, phase, status, received, delay, interval,
                                                    requested, owner, previous_turn=previous)
            if state is not None:
                # The transport has headers here. The SDK still needs to read and
                # parse the body before it can commit the detail or page position.
                state, previous = record_retry_turn(state, unit_id, phase, receipt_key, requested_at, throttle,
                                                    awaiting_progress=200 <= status < 300 and phase in ("listing", "detail"))
                if previous:
                    limited_at = previous.get("limitedAtEpochSeconds")
                    elapsed = {} if limited_at is None else {"retryDispatchWaitSeconds": round(requested_at - limited_at, 3)}
                    self.events.append(conn, "DiscoverySourceRetryResponse", {**previous,
                        "board": board, "phase": phase, "httpStatus": status, "leaseEpoch": lease["epoch"], **elapsed,
                        "requestedAt": requested.isoformat(timespec="milliseconds"), "receivedAt": received.isoformat(timespec="milliseconds")},
                        feature="discovery", aggregate_id=lease["run_id"], stage="board_search")
                observations["retryTurns"] = state
            self._save_board_responses(conn, run, board, observations)

    def record_rate_limit_response(self, lease, observation):
        with self.database.transaction() as conn:
            run = self.guard_run(conn, lease)
            received_at = time.time()
            board = observation["board"]
            if board != "linkedin":
                return self._record_rate_limit(conn, run, observation, received_at)["retryAtEpochSeconds"]
            # The SDK can report a typed refusal without raw HTTP evidence.
            # Keep the interrupted unit without inferring an HTTP status or dispatch time.
            observations = self._board_responses(conn, run["run_id"], board)
            state = self._linkedin_retry_state(conn, run["run_id"], observations)
            unit_id = observation["unitId"]
            phase = observation["phase"]
            previous = due_retry(state, unit_id, phase, None, received_at)
            throttle = self._record_rate_limit(conn, run, observation, received_at, previous_turn=previous)
            observations["retryTurns"], _ = record_retry_turn(state, unit_id, phase, None, received_at, throttle)
            self._save_board_responses(conn, run, board, observations)
            return throttle["retryAtEpochSeconds"]

    def _record_rate_limit(self, conn, run, observation, received_at, *, previous_turn=None):
        board = observation["board"]
        if board == "linkedin":
            # The shared deadline fences every request to the board. Backoff
            # grows only for repeated refusals of the same interrupted work.
            count = previous_turn.get("retryAttempt", 1) + 1 if previous_turn else 1
        else:
            row = conn.execute("SELECT consecutive_limits FROM discovery_provider_cooldowns WHERE board=?", (board,)).fetchone()
            count = (row[0] if row else 0) + 1
        advertised = float(observation.get("retryAfterSeconds") or 0)
        base = 4 * 2 ** min(8, count - 1)
        if advertised > 0:
            wait = advertised
        elif board == "linkedin":
            wait = _linkedin_backoff(base)
        else:
            wait = min(900, base)
        # An unadvertised posting-page throttle also carries the browser's
        # conservative host fallback. Persist the later deadline for both guards.
        browser_floor = DEFAULT_RETRY_AFTER_SECONDS if observation["phase"] in {"assessment", "saved_posting"} and not advertised else 0
        retry_at = received_at + max(1, wait, browser_floor)
        chosen = conn.execute(
            "INSERT INTO discovery_provider_cooldowns AS c(board,retry_at,consecutive_limits,retry_advertised) VALUES(?,?,?,?) "
            "ON CONFLICT(board) DO UPDATE SET retry_at=GREATEST(c.retry_at,c.next_request_at,excluded.retry_at), "
            "consecutive_limits=excluded.consecutive_limits, retry_advertised=CASE "
            "WHEN c.retry_at >= GREATEST(c.next_request_at,excluded.retry_at) THEN c.retry_advertised "
            "WHEN excluded.retry_at >= c.next_request_at THEN excluded.retry_advertised ELSE 0 END "
            "RETURNING retry_at,retry_advertised",
            (board, retry_at, count if board != "linkedin" else 0, int(advertised > 0 and "httpStatus" in observation)),
        ).fetchone()
        throttle = {"retryAtEpochSeconds": chosen["retry_at"], "retryAttempt": count, "limitedAtEpochSeconds": received_at,
                    "retryDelaySource": "provider" if chosen["retry_advertised"] else "estimated"}
        self.events.append(conn, "DiscoverySourceRateLimited", {**observation, **throttle}, feature="discovery",
                           aggregate_id=run["run_id"], level="warn", stage="enrich" if observation["phase"] in {"assessment", "saved_posting"} else "board_search")
        return throttle

    def defer_transient(self, lease, unit, recorded, board, delay, *, advertised):
        with self.database.transaction() as conn:
            self.save_unit(lease, unit, status="waiting_for_source", result=recorded, connection=conn)
            conn.execute("INSERT INTO discovery_provider_cooldowns AS c(board,retry_at,retry_advertised) VALUES(?,?,?) "
                         "ON CONFLICT(board) DO UPDATE SET retry_at=GREATEST(c.retry_at,excluded.retry_at), "
                         "retry_advertised=CASE WHEN excluded.retry_at > c.retry_at THEN excluded.retry_advertised ELSE c.retry_advertised END",
                         (board, time.time() + delay, int(advertised)))

    def source_recovered(self, lease, board):
        with self.database.transaction() as conn:
            self.guard_run(conn, lease)
            conn.execute("UPDATE discovery_provider_cooldowns SET consecutive_limits=0,retry_advertised=0 "
                         "WHERE board=? AND retry_at<=?", (board,time.time()))

    def unit_states(self, run_id):
        with self.database.connect() as conn:
            return {r["unit_id"]: {"status": r["status"], "result": json.loads(r["result_json"] or "{}"),
                                   "updatedAt": r["updated_at"], "data": json.loads(r["data_json"])}
                    for r in conn.execute("SELECT * FROM discovery_units WHERE run_id=?", (run_id,))}

    def record_listing(self, lease, unit, key, site, job_key, listing, acknowledge):
        with self.database.transaction() as conn:
            self.guard_run(conn, lease)
            conn.execute("INSERT INTO discovery_postings(run_id,unit_id,receipt_key,site,job_key,listing_json,status) "
                         "VALUES(?,?,?,?,?,?,'pending') ON CONFLICT(receipt_key) DO NOTHING",
                         (lease["run_id"],unit["unit_id"],key,site,job_key,json.dumps(listing)))
            acknowledge(conn)

    def pending_postings(self, lease, unit):
        with self.database.connect() as conn:
            self.guard_run(conn, lease)
            rows = conn.execute("SELECT receipt_key,listing_json,detail_json FROM discovery_postings "
                                "WHERE run_id=? AND unit_id=? AND status='pending' ORDER BY received_order",
                                (lease["run_id"],unit["unit_id"])).fetchall()
        return [(r["receipt_key"],json.loads(r["listing_json"]),json.loads(r["detail_json"]) if r["detail_json"] else None)
                for r in rows]

    def reusable_linkedin_detail(self, lease, job_key):
        with self.database.connect() as conn:
            self.guard_run(conn, lease)
            rows = conn.execute(
                "SELECT receipt_key,detail_json FROM discovery_postings "
                "WHERE run_id=? AND site='linkedin' AND job_key=? AND detail_json IS NOT NULL "
                "ORDER BY received_order",
                (lease["run_id"], job_key),
            )
            for row in rows:
                detail = json.loads(row["detail_json"])
                description = detail.get("description")
                if description and description.strip():
                    return {**detail, "reusedFromReceiptKey": detail.get("reusedFromReceiptKey", row["receipt_key"])}
        return None

    def save_posting_detail(self, lease, key, detail):
        with self.database.transaction() as conn:
            self.guard_run(conn, lease)
            saved = conn.execute("UPDATE discovery_postings SET detail_json=? WHERE run_id=? AND receipt_key=? AND status='pending' "
                                 "RETURNING unit_id,site", (json.dumps(detail),lease["run_id"],key)).fetchone()
            if saved and saved["site"] == "linkedin":
                reused = detail.get("reusedFromReceiptKey")
                self.commit_linkedin_retry_progress(conn, lease, saved["unit_id"], "detail", "detail_reused" if reused else "detail_saved",
                    receipt_key=key, hasDescription=bool((detail.get("description") or "").strip()),
                    **({"sourceReceiptKey": reused} if reused else {}))

    def posting_counts(self, run_id, connection=None):
        with nullcontext(connection) if connection is not None else self.database.connect() as conn:
            items = dict(conn.execute("SELECT status,COUNT(*) FROM discovery_postings WHERE run_id=? GROUP BY status", (run_id,)))
        return posting_summary(items)

    def record_board_failure(self, lease, unit, error, *, board=None):
        """Persist the safe unit and source outcome together, before SDK acknowledgement."""
        with self.database.transaction() as conn:
            self.guard_run(conn, lease)
            row = conn.execute("SELECT status,result_json FROM discovery_units WHERE run_id=? AND unit_id=?",
                               (lease["run_id"], unit["unit_id"])).fetchone()
            result = json.loads(row["result_json"]) if row and row["result_json"] else {}
            if row and row["status"] == "failed" and "failure" in result:
                return result["failure"]
            boards = [board] if board else unit["sites"]
            diagnostic = error.details if error.code in {BOARD_RATE_LIMIT_CODE, "discovery_provider_authentication_configuration"} else None
            failure = {"sourceFamily": "broad_boards", "unitId": unit["unit_id"], "boards": boards,
                       "code": error.code, "message": error.message, **(diagnostic or {})}
            self.save_unit(lease, unit, status="failed", result={**result, "failure": failure}, connection=conn)
            for site in boards:
                self.source_result(lease, "jobstreaming:" + site, "failed", error_code=error.code, connection=conn)
            if diagnostic:
                self.events.append(conn, "DiscoveryRunUpdated", {"runId": lease["run_id"], "status": "running", "sourceFailure": failure},
                                   feature="discovery", aggregate_id=lease["run_id"], level="warn", stage="board_search")
            return failure

    def settled_intake(self, lease, key, limit, cancelled, connection=None):
        """Check the committed receipt and capacity before potentially paid qualification."""
        with nullcontext(connection) if connection is not None else self.database.connect() as conn:
            run = self.guard_run(conn, lease)
            if cancelled():
                raise AppError("action_cancelled", "Discovery was cancelled.", 409)
            previous = conn.execute("SELECT job_id,outcome FROM discovery_intake_receipts WHERE receipt_key=?", (key,)).fetchone()
            at_limit = limit is not None and run["new_jobs"] >= limit
            if previous:
                return {"job_id": previous["job_id"], "outcome": previous["outcome"], "replayed": True,
                        "budget_reached": at_limit, "created": False}
            if at_limit:
                return {"job_id": None, "outcome": "budget_exhausted", "replayed": False, "budget_reached": True, "created": False}
            return None

    def guard_title_batch(self, lease, limit, cancelled, connection=None):
        with nullcontext(connection) if connection is not None else self.database.connect() as conn:
            run = self.guard_run(conn, lease)
            if cancelled():
                raise AppError("action_cancelled", "Discovery was cancelled.", 409)
            if limit is not None and run["new_jobs"] >= limit:
                raise ConflictError("Discovery reached its new-job limit before the title batch could start.")

    def role_call(self, owner, connection=None):
        with nullcontext(connection) if connection is not None else self.database.connect() as conn:
            row = conn.execute("SELECT input_fingerprint,result_json FROM discovery_operations WHERE operation_id=? AND kind='role_target_call'",
                               (owner,)).fetchone()
            return {"input_fingerprint": row["input_fingerprint"], "receipt_id": json.loads(row["result_json"])} if row else None

    def bind_role_call(self, owner, expected, receipt_id, connection):
        connection.execute("INSERT INTO discovery_operations VALUES(?,'role_target_call',?,?,?)",
                           (owner, expected, json.dumps(receipt_id), now()))

    def observed_role_evidence(self, run_id, receipt_id, connection=None):
        with nullcontext(connection) if connection is not None else self.database.connect() as conn:
            row = conn.execute(
                "SELECT data_json::jsonb#>>'{roleTargetMatch,postingEvidenceFingerprint}' FROM discovery_intake_receipts "
                "WHERE run_id=? AND data_json::jsonb#>>'{roleTargetMatch,provenance,receipt_id}'=? LIMIT 1",
                (run_id, receipt_id),
            ).fetchone()
            return row[0] if row else None

    def retain_role_call(self, owner, expected, receipt_id, guard):
        with self.database.transaction() as conn:
            guard(conn)
            prior = self.role_call(owner, conn)
            if prior is not None:
                return prior
            self.bind_role_call(owner, expected, receipt_id, conn)
            return {"input_fingerprint": expected, "receipt_id": receipt_id}

    def waiting_for_role_capacity(self, lease, unit_id, reason):
        with self.database.transaction() as conn:
            self.guard_run(conn, lease)
            self.events.append(conn, "DiscoveryRoleTargetWaiting", {"runId": lease["run_id"], "unitId": unit_id, "reason": reason},
                               feature="discovery", aggregate_id=lease["run_id"], stage="role_target")

    def role_review(self, binding, *, decision=None, guard=None, connection=None):
        """Retain post-search judgments separately from the original intake outcome."""
        if connection is None:
            with self.database.transaction() if decision is not None else self.database.connect() as conn:
                return self.role_review(binding, decision=decision, guard=guard, connection=conn)
        identity = fingerprint(binding)
        operation = "role-target-review:" + identity
        if guard is not None:
            guard(connection)
        previous = connection.execute(
            "SELECT result_json FROM discovery_operations WHERE operation_id=? AND kind='role_target_review' AND input_fingerprint=?",
            (operation, identity),
        ).fetchone()
        if previous:
            return json.loads(previous["result_json"])["decision"]
        if decision is not None:
            connection.execute("INSERT INTO discovery_operations VALUES(?,'role_target_review',?,?,?)",
                               (operation, identity, json.dumps({"binding": binding, "decision": decision}), now()))
        return decision

    def accept_posting(self, lease, unit, posting, *, jobs, receipt_key, excluded=False, limit=None, cancelled=None,
                       role_target_decision=None, title_decision=None, role_target_unavailable=None, posting_rule_decision=None,
                       qualification_source=None, existing_only=False, handoff=None, verified_opening=None, missing_detail=None,
                       known_at_limit=False, source_guard=None, requirements_role_pending=False):
        with self.database.transaction() as conn:
            run = self.guard_run(conn, lease)
            if cancelled and cancelled():
                raise AppError("action_cancelled", "Discovery was cancelled.", 409)
            previous = conn.execute(
                "SELECT * FROM discovery_intake_receipts WHERE receipt_key=?", (receipt_key,)
            ).fetchone()
            if previous:
                return {"job_id": previous["job_id"], "outcome": previous["outcome"], "replayed": True, "budget_reached": limit is not None and run["new_jobs"] >= limit, "created": False}
            if limit is not None and run["new_jobs"] >= limit and not (existing_only or known_at_limit):
                return {"job_id": None, "outcome": "budget_exhausted", "replayed": False, "budget_reached": True, "created": False}
            if source_guard is not None:
                source_guard(conn)
            elif qualification_source is not None and not qualification_source["deleted"]:
                jobs.assert_posting_current(qualification_source["job_id"], qualification_source["revision"],
                                            qualification_source["source_hash"], connection=conn)
            outcome, saved = "filtered" if excluded else "accepted", None
            capture_created = created = False
            if not excluded and title_decision and (title_decision["verdict"] != "match"
                    and not (title_decision["verdict"] == "ambiguous" and role_target_decision and role_target_decision["verdict"] == "match")):
                raise AppError("discovery_title_admission_invalid", "The listing has no accepted title or role decision.", 409)
            if not excluded and (role_target_unavailable or role_target_decision and role_target_decision["verdict"] != "match"):
                raise AppError("discovery_role_admission_invalid", "The posting has no accepted role decision.", 409)
            if not excluded:
                saved = jobs.ingest(
                    {**posting, "run_id": lease["run_id"]},
                    receipt_key=receipt_key,
                    connection=conn,
                    guard=lambda current_conn: self.guard_run(current_conn, lease),
                    existing_only=existing_only, verified_opening=verified_opening,
                )
                if saved is None:
                    return None
                if saved.get("deleted"):
                    outcome = "operator_deleted"
                capture_created = outcome == "accepted" and saved.get("capture_created") is True
                if known_at_limit and capture_created:
                    raise ConflictError("The previously observed posting changed identity during admission.")
                # A verified alias can create a new source row for an existing
                # opening. This search charges only the canonical opening.
                new_policy = json.loads(run["request_json"]).get("roleAdmissionPolicy") == REQUIREMENTS_ROLE_POLICY
                created = capture_created and (not new_policy or saved["vacancy_id"] == saved["job_id"])
                conn.execute(
                    "UPDATE discovery_runs SET new_jobs=new_jobs+?,observed_jobs=observed_jobs+1,updated_at=? WHERE run_id=?",
                    (int(created), now(), lease["run_id"]),
                )
                conn.execute(
                    "INSERT INTO discovery_source_runs VALUES(?,?,'running',?,?,NULL,?) ON CONFLICT(run_id,source_id) DO UPDATE SET new_jobs=discovery_source_runs.new_jobs+excluded.new_jobs,observed_jobs=discovery_source_runs.observed_jobs+1,updated_at=excluded.updated_at",
                    (
                        lease["run_id"],
                        posting["source_id"],
                        int(created),
                        1,
                        now(),
                    ),
                )
            assessed = saved
            if saved and not saved["deleted"] and saved["vacancy_id"] != saved["job_id"]:
                assessed = jobs.get_posting_snapshot(saved["vacancy_id"], connection=conn)
            evidence = {}
            if capture_created and not created:
                evidence["captureCreated"] = True
            if assessed and assessed["job_id"] != saved["job_id"]:
                evidence.update(assessedJobId=assessed["job_id"], assessedRevision=assessed["revision"])
            if assessed and assessed.get("vacancy_source_conflict"):
                evidence["assessmentHeld"] = "vacancy_source_conflict"
            will_handoff = outcome == "accepted" and handoff is not None and not assessed.get("vacancy_source_conflict")
            role_key = None
            previous_role = None
            if will_handoff and requirements_role_pending:
                request = json.loads(run["request_json"])
                if request.get("roleAdmissionPolicy") != REQUIREMENTS_ROLE_POLICY:
                    raise ConflictError("This search has no frozen Requirements role policy.")
                role_key = requirements_budget.operation_id(lease["run_id"], assessed["job_id"], assessed["revision"])
                plan = search_role_plan(request)
                previous_role = requirements_budget.enroll(conn, role_key, assessed["source_hash"], posting["source_id"], plan["planId"])
                evidence["requirementsRoleOperation"] = role_key
            if missing_detail:
                evidence["detailUnavailable"] = missing_detail
            if posting_rule_decision:
                evidence["postingRuleDecision"] = posting_rule_decision
            if title_decision:
                evidence["titleScreen"] = title_decision
                if (assessed and not assessed.get("deleted") and not assessed.get("vacancy_source_conflict")
                        and assessed["title"] == posting["title"]):
                    title_binding = role_binding(lease["run_id"], assessed, title_decision["targetPlanId"], title_decision["policy"])
                    card = {"item_id": title_decision["itemId"], "title": posting["title"]}
                    self.role_review(title_binding, decision={"card": card, "screening": title_decision}, connection=conn)
            if scope := posting["provenance"].get("providerSearchScope"):
                evidence["providerSearchScope"] = scope
            if role_target_unavailable:
                evidence["roleTargetUnavailable"] = role_target_unavailable
            if role_target_decision:
                evidence["roleTargetMatch"] = role_target_decision
                policy = role_target_decision["policy"]
                offered = posting_role_evidence(intake_role_posting(posting, qualification_source, title_decision), policy)
                if role_target_decision["postingEvidenceFingerprint"] != fingerprint(offered):
                    raise ConflictError("The role check belongs to different posting evidence.")
                if excluded:
                    evidence["roleTargetPosting"] = offered
                elif assessed and not assessed.get("deleted") and not assessed.get("vacancy_source_conflict"):
                    accepted = assessed
                    if (qualification_source and qualification_source["job_id"] == assessed["job_id"]
                            and qualification_source["revision"] == assessed["revision"]
                            and qualification_source["source_hash"] == assessed["source_hash"]):
                        accepted = qualification_source
                    if offered == posting_role_evidence(accepted, policy):
                        self.role_review(role_binding(lease["run_id"], assessed, role_target_decision["targetPlanId"], policy),
                                         decision=role_target_decision, connection=conn)
                    elif accepted is qualification_source:
                        # The observed title can differ from the saved job whose complete description was used.
                        # Retain this observation without publishing its verdict against the saved revision.
                        evidence["roleTargetPosting"] = offered
                    else:
                        raise ConflictError("The posting changed during qualification. Retry Discovery against the current revision.")
            conn.execute(
                "INSERT INTO discovery_intake_receipts VALUES(?,?,?,?,?,?,?)",
                (
                    receipt_key,
                    lease["run_id"],
                    unit["unit_id"],
                    saved["job_id"] if saved else None,
                    outcome,
                    json.dumps(
                        {
                            "sourceId": posting.get("source_id"),
                            "sourceNativeId": posting.get("source_native_id"),
                            "isNew": created,
                            "postingRevision": saved["revision"] if saved else None,
                            "provenance": posting.get("provenance") if excluded else None,
                            **evidence,
                        }
                    ),
                    now(),
                ),
            )
            state = "saved" if created else "duplicate" if outcome == "accepted" else "excluded" if excluded else outcome
            conn.execute("UPDATE discovery_postings SET status=? WHERE run_id=? AND receipt_key=?", (state, lease["run_id"], receipt_key))
            if posting["source_id"] == "jobstreaming:linkedin":
                self.commit_linkedin_retry_progress(conn, lease, unit["unit_id"], "detail", "intake_settled",
                                                    receipt_key=receipt_key, postingStatus=state)
            if will_handoff and previous_role is None:
                if assessed["content_state"] not in {"accepted_detail", "provider_detail"} or not assessed["full_description"].strip():
                    raise ConflictError("The accepted posting has no complete description. Retry Discovery to obtain it.")
                subscribed = handoff(lease["run_id"], saved, conn)
                if role_key and not subscribed:
                    requirements_budget.finish(conn, lease["run_id"], assessed["job_id"], assessed["revision"],
                                               assessed["source_hash"], "skipped", "assessment_not_admitted")
            elif previous_role and previous_role["status"] == "mismatch":
                requirements_budget.exclude_observations(conn, lease["run_id"], role_key)
            if role_key:
                outcome = conn.execute("SELECT outcome FROM discovery_intake_receipts WHERE receipt_key=?", (receipt_key,)).fetchone()[0]
                created = created and outcome == "accepted"
            budget_reached = limit is not None and conn.execute(
                "SELECT new_jobs FROM discovery_runs WHERE run_id=?", (lease["run_id"],)
            ).fetchone()[0] >= limit
        return {"job_id": saved["job_id"] if saved else None, "outcome": outcome, "replayed": False, "budget_reached": budget_reached, "created": created}

    def run_job_ids(self, run_id, connection=None):
        with nullcontext(connection) if connection is not None else self.database.connect() as conn:
            rows = conn.execute(
                "SELECT job_id,data_json FROM discovery_intake_receipts WHERE run_id=? AND job_id IS NOT NULL "
                "AND outcome<>'off_target' ORDER BY created_at,receipt_key",
                (run_id,),
            ).fetchall()
            role_counts = conn.execute(
                """SELECT decision,COUNT(*) AS observations FROM (
                      SELECT COALESCE(o.result_json::jsonb#>>'{decision,verdict}',data_json::jsonb#>>'{roleTargetMatch,verdict}',
                                      data_json::jsonb#>>'{roleTargetUnavailable,reason}',
                                      data_json::jsonb#>>'{titleScreen,verdict}') AS decision
                      FROM discovery_intake_receipts i LEFT JOIN discovery_operations o
                        ON o.operation_id=i.data_json::jsonb->>'requirementsRoleOperation' WHERE i.run_id=?
                   ) decisions WHERE decision IS NOT NULL GROUP BY decision""",
                (run_id,),
            ).fetchall()
            detail_issues = dict(conn.execute(
                """SELECT data_json::jsonb->>'detailUnavailable',COUNT(*) FROM discovery_intake_receipts
                   WHERE run_id=? AND data_json::jsonb->>'detailUnavailable' IS NOT NULL GROUP BY 1""",
                (run_id,),
            ))
        return {
            **({"detailUnavailable": detail_issues} if detail_issues else {}),
            "jobIds": list(dict.fromkeys(row["job_id"] for row in rows)),
            "newJobIds": list(
                dict.fromkeys(row["job_id"] for row in rows if json.loads(row["data_json"]).get("isNew"))
            ),
            **({"roleTargetObservations": {row["decision"]: row["observations"] for row in role_counts}} if role_counts else {}),
        }

    def observed_source(self, run_id, job_id, connection=None):
        with nullcontext(connection) if connection is not None else self.database.connect() as conn:
            observed = conn.execute(
                """SELECT data_json::jsonb->>'sourceId' FROM discovery_intake_receipts WHERE run_id=?
                   AND (job_id=? OR data_json::jsonb->>'assessedJobId'=?)
                   ORDER BY (job_id=?) DESC,created_at,receipt_key LIMIT 1""", (run_id, job_id, job_id, job_id)
            ).fetchone()
            return observed[0] if observed else None

    def requirements_role_verdict(self, run_id, job_id, revision, connection=None):
        with nullcontext(connection) if connection is not None else self.database.connect() as conn:
            _, state = requirements_budget.operation(conn, requirements_budget.operation_id(run_id, job_id, revision))
            return state.get("decision") if state else None

    def enroll_requirements_role_retry(self, run_id, job_id, revision, source_hash, prior_revision, prior_hash, connection):
        requirements_budget.enroll_retry(connection, run_id, job_id, revision, source_hash, prior_revision, prior_hash)

    def record_requirements_role_verdict(self, run_id, job_id, revision, source_hash, decision, connection):
        return requirements_budget.record(connection, run_id, job_id, revision, source_hash, decision)

    def finalize_requirements_role(self, run_id, job_id, revision, source_hash, status, code, connection):
        requirements_budget.finish(connection, run_id, job_id, revision, source_hash, status, code)

    @staticmethod
    def _acquired_posting_receipt(conn, run_id, job_id, revision, source_id):
        return conn.execute(
            """SELECT r.run_id,r.created_at,r.request_hash,i.receipt_key
               FROM discovery_intake_receipts i JOIN discovery_runs r USING(run_id)
               WHERE i.run_id=? AND i.job_id=? AND i.outcome='accepted'
               AND (i.data_json::jsonb->>'isNew')::boolean
               AND (i.data_json::jsonb->>'postingRevision')::integer=?
               AND i.data_json::jsonb->>'sourceId'=? LIMIT 1""",
            (run_id, job_id, revision, source_id),
        ).fetchone()

    def acquired_posting_revision(self, run_id, job_id, revision, source_id):
        with self.database.connect() as conn:
            return self._acquired_posting_receipt(conn, run_id, job_id, revision, source_id) is not None

    def source_result(self, lease, source_id, status, *, new_jobs=0, observed_jobs=0, error_code=None, connection=None):
        with nullcontext(connection) if connection is not None else self.database.transaction() as conn:
            self.guard_run(conn, lease)
            conn.execute(
                "INSERT INTO discovery_source_runs VALUES(?,?,?,?,?,?,?) ON CONFLICT(run_id,source_id) DO UPDATE SET status=excluded.status,new_jobs=discovery_source_runs.new_jobs+excluded.new_jobs,observed_jobs=discovery_source_runs.observed_jobs+excluded.observed_jobs,error_code=excluded.error_code,updated_at=excluded.updated_at",
                (lease["run_id"], source_id, status, new_jobs, observed_jobs, error_code, now()),
            )

    def feedback(self, data):
        ident = str(uuid4())
        with self.database.transaction() as conn:
            conn.execute(
                "INSERT INTO discovery_feedback VALUES(?,?,?,?,?,?)",
                (
                    ident,
                    data.get("jobKey") or data.get("job_id"),
                    data.get("kind", "note"),
                    json.dumps(data, ensure_ascii=False),
                    now(),
                ),
            )
            self.events.append(
                conn,
                "DiscoveryFeedbackUpdated",
                {"feedbackId": ident, "jobId": data.get("jobKey")},
                feature="discovery",
                aggregate_id=ident,
            )
        return {"ok": True, "feedbackId": ident, **data, "recordedAt": now()}

    def feedback_sources(self, *, limit=100):
        with self.database.connect() as conn:
            rows = conn.execute(
                "SELECT feedback_id,data_json FROM discovery_feedback ORDER BY created_at DESC LIMIT ?",
                (min(100, max(1, limit)),),
            ).fetchall()
            return [{"source_id": row["feedback_id"], "text": row["data_json"]} for row in rows]

    def latest_target_plan(self):
        with self.database.connect() as conn:
            row = conn.execute(
                "SELECT data_json FROM discovery_target_plans ORDER BY created_at DESC LIMIT 1"
            ).fetchone()
            return json.loads(row[0]) if row else None

    def target_plan_operation(self, operation_id):
        with self.database.connect() as conn:
            row = conn.execute(
                "SELECT data_json FROM discovery_target_plans WHERE data_json::jsonb->>'operationId'=?",
                (operation_id,),
            ).fetchone()
            return json.loads(row[0]) if row else None

    def save_target_plan(self, accepted, assert_profile_current):
        with self.database.transaction() as conn:
            assert_profile_current(conn)
            conn.execute(
                "INSERT INTO discovery_target_plans VALUES(?,?,?,?,?) ON CONFLICT(plan_id) DO NOTHING",
                (
                    accepted["planId"],
                    accepted["profileRevision"],
                    accepted["profileFingerprint"],
                    now(),
                    json.dumps(accepted, ensure_ascii=False),
                ),
            )
            saved = json.loads(
                conn.execute(
                    "SELECT data_json FROM discovery_target_plans WHERE plan_id=?", (accepted["planId"],)
                ).fetchone()[0]
            )
            if saved.get("operationFingerprint") != accepted.get("operationFingerprint"):
                raise ConflictError("The saved target-plan operation belongs to different input.")
            self.events.append(
                conn,
                "DiscoveryTargetsUpdated",
                {"planId": saved["planId"], "profileRevision": saved["profileRevision"]},
                feature="discovery",
                aggregate_id="targets",
            )
        return saved

    def feedback_proposals(self, *, connection=None, suggestion_ids=None):
        with nullcontext(connection) if connection is not None else self.database.connect() as conn:
            return {
                "ok": True,
                "suggestions": [
                    {**json.loads(row["data_json"]), "suggestionId": row["suggestion_id"], "status": row["state"]}
                    for row in conn.execute("SELECT * FROM discovery_feedback_proposals ORDER BY created_at DESC")
                ],
            }

    def feedback_operation(self, operation_id, input_fingerprint, *, connection=None):
        with nullcontext(connection) if connection is not None else self.database.connect() as conn:
            row = conn.execute("SELECT * FROM discovery_operations WHERE operation_id=?", (operation_id,)).fetchone()
            if not row:
                return None
            if row["kind"] != "feedback_refresh" or row["input_fingerprint"] != input_fingerprint:
                raise ConflictError("This feedback refresh belongs to different input.")
            ids = set(json.loads(row["result_json"])["suggestionIds"])
            result = self.feedback_proposals(connection=conn)
            result["suggestions"] = [
                suggestion for suggestion in result["suggestions"] if suggestion["suggestionId"] in ids
            ]
            return result

    def save_feedback_proposals(self, proposals, *, operation_id=None, input_fingerprint=None):
        with self.database.transaction() as conn:
            if operation_id:
                replay = self.feedback_operation(operation_id, input_fingerprint, connection=conn)
                if replay:
                    return replay
            ids = []
            for proposal in proposals:
                ident = fingerprint({k: proposal[k] for k in ("ruleKind", "titlePattern")})
                conn.execute(
                    "INSERT INTO discovery_feedback_proposals VALUES(?,'pending',?,?,NULL) ON CONFLICT(suggestion_id) DO NOTHING",
                    (ident, json.dumps(proposal, ensure_ascii=False), now()),
                )
                ids.append(ident)
            if operation_id:
                conn.execute(
                    "INSERT INTO discovery_operations VALUES(?,'feedback_refresh',?,?,?)",
                    (operation_id, input_fingerprint, json.dumps({"suggestionIds": ids}), now()),
                )
            self.events.append(
                conn,
                "DiscoveryFeedbackUpdated",
                {"suggestionsChanged": True},
                feature="discovery",
                aggregate_id="feedback",
            )
            result = self.feedback_proposals(connection=conn)
            result["suggestions"] = [
                suggestion for suggestion in result["suggestions"] if suggestion["suggestionId"] in ids
            ]
        return result

    def decide_feedback(self, ident, decision, *, reason=None):
        if decision not in {"approve", "decline", "reject"}:
            raise AppError("invalid_feedback_decision", "Choose approve or decline.")
        state = "approved" if decision == "approve" else "declined"
        with self.database.transaction() as conn:
            row = conn.execute("SELECT * FROM discovery_feedback_proposals WHERE suggestion_id=?", (ident,)).fetchone()
            if not row:
                raise NotFoundError()
            if row["state"] not in {"pending", state}:
                raise ConflictError()
            data = {**json.loads(row["data_json"]), "decisionReason": reason}
            if state == "approved" and data.get("ruleKind") == "exact_title_exclusion":
                settings = self.read_settings(conn)
                exclusions = settings["settings"]["exactTitleExclusions"]
                if data["titlePattern"] not in exclusions:
                    self.save_settings(
                        {
                            "expectedRevision": settings["revision"],
                            "exactTitleExclusions": [*exclusions, data["titlePattern"]],
                        },
                        connection=conn,
                    )
                data["appliedFilter"] = {"kind": "exact_title_exclusion", "literal": data["titlePattern"]}
            conn.execute(
                "UPDATE discovery_feedback_proposals SET state=?,data_json=?,decided_at=? WHERE suggestion_id=?",
                (state, json.dumps(data), now(), ident),
            )
            self.events.append(
                conn,
                "DiscoveryFeedbackUpdated",
                {"suggestionId": ident, "status": state},
                feature="discovery",
                aggregate_id=ident,
            )
        return {"ok": True, "suggestion": {**data, "suggestionId": ident, "status": state}}
