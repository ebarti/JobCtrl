"""One paired Chrome capture for an owned, due LinkedIn posting retry."""

from __future__ import annotations

import json
import time
from datetime import datetime, timezone
from uuid import NAMESPACE_URL, uuid4, uuid5

from jobctrl.app.errors import ConflictError
from jobctrl.network.linkedin import linkedin_posting_id
from jobctrl.features.discovery.domain import LINKEDIN_REQUEST_INTERVAL_SECONDS, fingerprint
from jobctrl.features.discovery.retry_turns import due_retry

SOURCE = "jobctrl:linkedin-posting-capture"
PROTOCOL = "posting-capture-v1"
OPEN_PAGE_PROTOCOL = "posting-capture-v2"
DIAGNOSTIC_PROTOCOL = "posting-capture-v3"
READER_HEARTBEAT = "posting-capture:reader"
NAVIGATION_DIAGNOSTIC_PREFIX = "posting-capture:task:"
PRESENCE_SECONDS = 75
CLAIM_SECONDS = 40
CAPTURE_SECONDS = 65
DISPATCH_SECONDS = 1


def close_chrome_capture_tasks(conn, run_id):
    conn.execute(
        "UPDATE extension_browser_tasks SET state='failed' WHERE run_id=? AND source_id=? AND state IN ('queued','pending','leased','dispatched')",
        (run_id, SOURCE),
    )


def paired_installation(conn, clock, *, open_page=False):
    return conn.execute(
        "SELECT installation_id FROM extension_installation WHERE id=1 AND version=ANY(?) AND last_seen>?",
        ([OPEN_PAGE_PROTOCOL] if open_page else [PROTOCOL, OPEN_PAGE_PROTOCOL], clock - PRESENCE_SECONDS),
    ).fetchone()


def active_capture(conn, installation_id, clock):
    return conn.execute(
        """SELECT state,request_json::jsonb->>'existingPage' AS existing_page
           FROM extension_browser_tasks WHERE source_id=? AND installation_id=?
           AND state IN ('leased','dispatched') AND lease_deadline>?""",
        (SOURCE, installation_id, clock),
    ).fetchone()


def navigation_turn(conn, clock, available_at):
    """Offer the first usable navigation turn before another source request starts."""
    installation = paired_installation(conn, clock)
    if not installation:
        return None, False
    installation_id = installation["installation_id"]
    active = active_capture(conn, installation_id, clock)
    if active and active["state"] == "leased" and active["existing_page"] != "true":
        return None, True
    task = conn.execute(
        """SELECT b.* FROM extension_browser_tasks b JOIN app_action_runs a ON a.run_id=b.run_id
           AND a.workflow_id=b.workflow_id AND a.status='running' AND a.cancellation_requested=0
           WHERE b.source_id=? AND b.installation_id=?
           AND (b.state='queued' OR (b.state='pending' AND b.deadline>?))
           AND b.request_json::jsonb->>'existingPage' IS DISTINCT FROM 'true'
           ORDER BY b.created_at,b.task_id LIMIT 1""",
        (SOURCE, installation_id, clock),
    ).fetchone()
    if not task:
        return None, False
    if active or available_at > clock:
        if task["state"] == "pending":
            conn.execute("UPDATE extension_browser_tasks SET state='queued',deadline=0 WHERE task_id=?", (task["task_id"],))
        return None, True
    if task["state"] == "queued":
        task = conn.execute(
            "UPDATE extension_browser_tasks SET state='pending',deadline=? WHERE task_id=? RETURNING *",
            (clock + CLAIM_SECONDS, task["task_id"]),
        ).fetchone()
    return task, True


class ChromeCapturePending(Exception):
    def __init__(self, wake_at):
        self.wake_at = wake_at


class ChromePostingCapture:
    diagnostic_protocol = DIAGNOSTIC_PROTOCOL

    def __init__(self, repository):
        self.repository = repository
        self.database = repository.database
        self.assessment_target = None
        self.defer_assessment = None

    def bind_assessment(self, target, defer):
        self.assessment_target = target
        self.defer_assessment = defer

    @staticmethod
    def close_run(conn, run_id):
        close_chrome_capture_tasks(conn, run_id)

    @staticmethod
    def _active_action(conn, run_id, action_kind="discovery.search"):
        return conn.execute(
            "SELECT workflow_id,temporal_run_id FROM app_action_runs WHERE run_id=? "
            "AND action=? AND status='running' AND cancellation_requested=0",
            (run_id, action_kind),
        ).fetchone()

    def _listing(self, conn, run_id, unit_id, receipt_key, clock, *, open_page=False):
        posting = conn.execute(
            """SELECT p.listing_json::jsonb#>>'{job,job_url}' AS url
               FROM discovery_postings p JOIN discovery_runs r USING(run_id)
               JOIN discovery_units u ON u.run_id=p.run_id AND u.unit_id=p.unit_id
               WHERE r.run_id=? AND p.unit_id=? AND p.receipt_key=? AND p.site='linkedin'
               AND r.status='running' AND r.cancel_requested=0
               AND u.status IN ('running','waiting_for_source','page_received','waiting_for_query_turn')
               AND p.status='pending' AND p.detail_json IS NULL""",
            (run_id, unit_id, receipt_key),
        ).fetchone()
        if not posting or not linkedin_posting_id(posting["url"]):
            return None
        observations = self.repository._board_responses(conn, run_id, "linkedin")
        state = self.repository._linkedin_retry_state(conn, run_id, observations)
        turn = due_retry(state, unit_id, "detail", receipt_key, float("inf") if open_page else clock)
        if (not turn or turn.get("phase") != "detail" or turn.get("receiptKey") != receipt_key
                or turn.get("chromeCaptureRateLimited") or "limitedAtEpochSeconds" not in turn):
            return None
        return {"unitId": unit_id, "receiptKey": receipt_key, "url": posting["url"], "limitedAt": turn["limitedAtEpochSeconds"],
                **({"existingPage": True} if open_page else {})}

    def detail(self, lease, unit_id, receipt_key):
        """Return the committed browser result or try the native detail path."""
        with self.database.transaction() as conn:
            clock = time.time()
            run_id = lease["run_id"]
            self.repository.guard_run(conn, lease)
            action = self._active_action(conn, run_id)
            if not action:
                return None
            request = self._listing(conn, run_id, unit_id, receipt_key, clock)
            if not request:
                return None
            result = self._task(conn, run_id, action, request, receipt_key, clock)
            if result and "description" in result:
                return {"description": result["description"],
                        "chromePostingCapture": {"taskId": result["taskId"], "url": result["capturedUrl"]}}
            return result

    def offer_open_detail(self, lease, unit_id, receipt_key):
        with self.database.transaction() as conn:
            clock = time.time()
            self.repository.guard_run(conn, lease)
            run_id = lease["run_id"]
            action = self._active_action(conn, run_id)
            request = self._listing(conn, run_id, unit_id, receipt_key, clock, open_page=True)
            if action and request:
                self._task(conn, run_id, action, request, receipt_key, clock)

    def open_detail_state(self, run_id):
        with self.database.connect() as conn:
            ready = conn.execute(
                """SELECT unit_id,receipt_key FROM discovery_postings WHERE run_id=? AND site='linkedin'
                   AND status='pending' AND detail_json::jsonb#>>'{chromePostingCapture,mode}'='existing_page'
                   ORDER BY received_order LIMIT 1""", (run_id,),
            ).fetchone()
            if ready:
                return (ready["unit_id"], ready["receipt_key"]), None
            clock = time.time()
            due = conn.execute(
                """SELECT MIN(CASE WHEN state='leased' THEN lease_deadline ELSE deadline END)
                   FROM extension_browser_tasks WHERE run_id=? AND source_id=?
                   AND request_json::jsonb->>'existingPage'='true' AND state IN ('pending','leased')
                   AND CASE WHEN state='leased' THEN lease_deadline ELSE deadline END>?""", (run_id, SOURCE, clock),
            ).fetchone()[0]
            return None, min(clock + 2, due) if due else None

    def _assessment(self, conn, run_id, payload, limited_at, clock, *, allow_running=False, open_page=False):
        if self.assessment_target is None:
            return None
        url = self.assessment_target(conn, run_id, payload, limited_at, clock, allow_running=allow_running, open_page=open_page)
        if not linkedin_posting_id(url):
            return None
        return {"assessment": payload, "limitedAt": limited_at, "url": url, **({"existingPage": True} if open_page else {})}

    def assessment(self, run_id, payload, limited_at, *, open_page=False, create=True):
        with self.database.transaction() as conn:
            clock = time.time()
            action = self._active_action(conn, run_id, "preparation.assess_discovered")
            if not action:
                return None
            request = self._assessment(conn, run_id, payload, limited_at, clock, allow_running=True, open_page=open_page)
            if not request:
                return None
            return self._task(conn, run_id, action, request, payload["job_id"], clock, create=create)

    def _task(self, conn, run_id, action, request, coordinate, clock, *, create=True):
        open_page = request.get("existingPage", False)
        suffix = ":existing-page" if open_page else ""
        task_id = str(uuid5(NAMESPACE_URL, f"{SOURCE}:{run_id}:{coordinate}:{request['limitedAt']}{suffix}"))
        row = conn.execute("SELECT * FROM extension_browser_tasks WHERE task_id=?", (task_id,)).fetchone()
        if row is None:
            if not create:
                return None
            installation = paired_installation(conn, clock, open_page=open_page)
            if not installation:
                return None
            deadline = clock + CLAIM_SECONDS if open_page else 0
            row = conn.execute(
                """INSERT INTO extension_browser_tasks
                   (task_id,run_id,workflow_id,temporal_run_id,source_id,request_json,state,created_at,deadline,timeout_ms,installation_id)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?) RETURNING *""",
                (task_id, run_id, action["workflow_id"], action["temporal_run_id"] or "", SOURCE, json.dumps(request),
                 "pending" if open_page else "queued", clock, deadline, CAPTURE_SECONDS * 1000, installation["installation_id"]),
            ).fetchone()
        if row["source_id"] != SOURCE or json.loads(row["request_json"]) != request:
            raise ConflictError("The Chrome capture no longer belongs to this posting receipt.")
        if row["state"] == "succeeded":
            return {**json.loads(row["result_json"]), "taskId": task_id,
                    **({"captureMode": "existing_page"} if open_page else {})}
        if row["state"] == "failed":
            return None
        if not open_page and row["state"] in {"queued", "pending"}:
            installation = paired_installation(conn, clock)
            if not installation or installation["installation_id"] != row["installation_id"]:
                conn.execute("UPDATE extension_browser_tasks SET state='failed' WHERE task_id=?", (task_id,))
                return None
            self.repository.chrome_navigation_turn(conn, clock)
            row = conn.execute("SELECT * FROM extension_browser_tasks WHERE task_id=?", (task_id,)).fetchone()
            if row["state"] == "queued":
                return {"wakeAt": clock + 2}
        deadline = row["lease_deadline"] if row["state"] in {"leased", "dispatched"} else row["deadline"]
        if deadline > clock:
            return {"wakeAt": min(deadline, clock + 2)}
        conn.execute("UPDATE extension_browser_tasks SET state='failed' WHERE task_id=?", (task_id,))
        return None

    def _current(self, conn, row, clock):
        request = json.loads(row["request_json"])
        assessment = request.get("assessment")
        kind = "preparation.assess_discovered" if assessment else "discovery.search"
        action = self._active_action(conn, row["run_id"], kind)
        if not action or action["workflow_id"] != row["workflow_id"]:
            return None
        if assessment:
            expected = self._assessment(conn, row["run_id"], assessment, request["limitedAt"], clock,
                                        open_page=request.get("existingPage", False))
        else:
            expected = self._listing(conn, row["run_id"], request["unitId"], request["receiptKey"], clock,
                                     open_page=request.get("existingPage", False))
        return request if expected == request else None

    def claim(self, installation_id, *, open_page=False, diagnostics=False):
        with self.database.transaction() as conn:
            clock = time.time()
            installed = conn.execute(
                """INSERT INTO extension_installation VALUES(1,?,?,?)
                   ON CONFLICT(id) DO UPDATE SET installation_id=excluded.installation_id,
                       version=excluded.version,last_seen=excluded.last_seen
                   WHERE extension_installation.installation_id=excluded.installation_id
                      OR extension_installation.version NOT IN (?,?)
                   RETURNING installation_id""",
                (installation_id, OPEN_PAGE_PROTOCOL if open_page else PROTOCOL, clock, PROTOCOL, OPEN_PAGE_PROTOCOL),
            ).fetchone()
            if installed is None:
                return None
            if diagnostics and open_page:
                # Bind the marker to this exact heartbeat. An older API can
                # update presence without claiming the newer reader build.
                conn.execute(
                    """INSERT INTO discovery_operations VALUES(?,'posting_capture_reader',?,?,?)
                       ON CONFLICT(operation_id) DO UPDATE SET input_fingerprint=excluded.input_fingerprint,
                           result_json=excluded.result_json,created_at=excluded.created_at""",
                    (READER_HEARTBEAT, fingerprint(installation_id), json.dumps({"protocol": DIAGNOSTIC_PROTOCOL, "lastSeen": clock}),
                     datetime.fromtimestamp(clock, tz=timezone.utc).isoformat()),
                )
            if active_capture(conn, installation_id, clock):
                return None
            while True:
                row, _ = self.repository.chrome_navigation_turn(conn, clock)
                if row is None and open_page:
                    row = conn.execute(
                        """SELECT * FROM extension_browser_tasks WHERE source_id=? AND installation_id=?
                           AND state='pending' AND deadline>? AND request_json::jsonb->>'existingPage'='true'
                           ORDER BY created_at,task_id LIMIT 1""",
                        (SOURCE, installation_id, clock),
                    ).fetchone()
                if row is None:
                    return None
                if request := self._current(conn, row, clock):
                    break
                conn.execute("UPDATE extension_browser_tasks SET state='failed' WHERE task_id=? AND state='pending'",
                             (row["task_id"],))
            if row["deadline"] <= time.time():
                return None
            lease_id = str(uuid4())
            expires = time.time() + CAPTURE_SECONDS
            conn.execute("UPDATE extension_browser_tasks SET state='leased',lease_id=?,lease_deadline=? WHERE task_id=?",
                         (lease_id, expires, row["task_id"]))
            return {"taskId": row["task_id"], "leaseId": lease_id, "url": request["url"],
                    "expiresAt": datetime.fromtimestamp(expires, tz=timezone.utc).isoformat(),
                    **({"mode": "existing_page"} if request.get("existingPage") else {})}

    @staticmethod
    def _lease(conn, installation_id, task_id, lease_id):
        installed = conn.execute(
            "SELECT installation_id FROM extension_installation WHERE id=1 AND version IN (?,?)", (PROTOCOL, OPEN_PAGE_PROTOCOL),
        ).fetchone()
        if not installed or installed["installation_id"] != installation_id:
            raise ConflictError("The paired Chrome installation changed.")
        row = conn.execute(
            "SELECT * FROM extension_browser_tasks WHERE task_id=? AND source_id=? AND installation_id=? AND lease_id=?",
            (task_id, SOURCE, installation_id, lease_id),
        ).fetchone()
        if not row:
            raise ConflictError("This Chrome capture lease is unknown.")
        return row

    def dispatch(self, installation_id, task_id, lease_id):
        with self.database.transaction() as conn:
            clock = time.time()
            row = self._lease(conn, installation_id, task_id, lease_id)
            request = self._current(conn, row, clock)
            if row["state"] != "leased" or row["lease_deadline"] <= clock or not request or request.get("existingPage"):
                raise ConflictError("The Chrome capture lease no longer authorizes navigation.")
            diagnostics = conn.execute(
                """SELECT 1 FROM discovery_operations o JOIN extension_installation e ON e.id=1
                   WHERE o.operation_id=? AND o.input_fingerprint=? AND e.installation_id=?
                   AND (o.result_json::jsonb->>'lastSeen')::double precision=e.last_seen""",
                (READER_HEARTBEAT, fingerprint(installation_id), installation_id),
            ).fetchone()
            # Hold the pacing slot through the last permitted start plus
            # the ordinary minimum interval between navigation starts.
            gate = self.repository.reserve_board_request(
                None, "linkedin", LINKEDIN_REQUEST_INTERVAL_SECONDS + DISPATCH_SECONDS, connection=conn, chrome_dispatch=True,
            )
            if gate["cooldown"] or gate["pace"]:
                raise ConflictError("LinkedIn is cooling down or waiting for the next request slot.")
            clock = time.time()
            if row["lease_deadline"] <= clock:
                raise ConflictError("The Chrome capture lease expired before navigation.")
            conn.execute("UPDATE extension_browser_tasks SET state='dispatched' WHERE task_id=?", (task_id,))
            if diagnostics:
                conn.execute("INSERT INTO discovery_operations VALUES(?,'posting_capture_diagnostics',?,?,?)",
                             (NAVIGATION_DIAGNOSTIC_PREFIX + task_id, fingerprint(lease_id), "{}",
                              datetime.fromtimestamp(clock, tz=timezone.utc).isoformat()))
            expires = min(row["lease_deadline"], clock + DISPATCH_SECONDS)
            return datetime.fromtimestamp(expires, tz=timezone.utc).isoformat()

    def complete(self, installation_id, task_id, lease_id, result, *, reason=None, stage=None, layout=None):
        with self.database.transaction() as conn:
            clock = time.time()
            row = self._lease(conn, installation_id, task_id, lease_id)
            task_request = json.loads(row["request_json"])
            open_page = task_request.get("existingPage", False)
            diagnostic_id = NAVIGATION_DIAGNOSTIC_PREFIX + task_id
            lease_fingerprint = fingerprint(lease_id)
            diagnostic = conn.execute(
                "SELECT result_json FROM discovery_operations WHERE operation_id=? AND input_fingerprint=?",
                (diagnostic_id, lease_fingerprint),
            ).fetchone()
            if layout is not None and not diagnostic:
                raise ConflictError("This lease does not authorize a navigation layout diagnostic.")
            recorded = result
            if result["outcome"] == "captured":
                if linkedin_posting_id(result["capturedUrl"]) != linkedin_posting_id(task_request["url"]):
                    raise ConflictError("Chrome returned a different LinkedIn posting.")
                if "assessment" in task_request and "postingText" not in result:
                    # The exact description can settle an acquisition retry. An assessment
                    # still needs verified surrounding context, so release this lease.
                    recorded = {"outcome": "unavailable", "reason": "posting_context_missing",
                                "reportFingerprint": fingerprint(result)}
            if row["state"] in {"succeeded", "failed"} and row["result_json"]:
                prior = json.loads(row["result_json"])
                prior.pop("receivedAt", None)
                if prior == recorded:
                    prior_diagnostic = json.loads(diagnostic[0]) if diagnostic else {}
                    # Either side of an upgrade can omit newer diagnostic fields. Replays never write them.
                    if not diagnostic or (prior_diagnostic.get("reason") == reason and
                                          (stage is None or prior_diagnostic.get("stage") in (None, stage)) and
                                          (layout is None or prior_diagnostic.get("layout") in (None, layout))):
                        return
            allowed = {"captured", "unavailable"} if open_page else {"unavailable"}
            if row["state"] != "dispatched" and not (row["state"] == "leased" and result["outcome"] in allowed):
                raise ConflictError("This lease does not authorize the reported outcome.")
            request = self._current(conn, row, clock)
            if request is None:
                raise ConflictError("The LinkedIn retry no longer owns this posting.")
            if recorded["outcome"] == "captured" and "assessment" in request:
                pane = result["postingText"]
                if pane == result["description"] or result["description"] not in pane:
                    raise ConflictError("Chrome did not return the exact posting details needed for this assessment.")
            state = "succeeded" if recorded["outcome"] == "captured" else "failed"
            changed = conn.execute(
                "UPDATE extension_browser_tasks SET state=?,result_json=? WHERE task_id=? AND state IN ('leased','dispatched') AND lease_deadline>?",
                (state, json.dumps({**recorded, "receivedAt": datetime.fromtimestamp(clock, tz=timezone.utc).isoformat()}),
                 task_id, time.time()),
            ).rowcount
            if not changed:
                raise ConflictError("This Chrome capture lease expired or was already completed.")
            if diagnostic and reason:
                metadata = {"reason": reason, **({"stage": stage} if stage else {}), **({"layout": layout} if layout else {})}
                conn.execute("UPDATE discovery_operations SET result_json=? WHERE operation_id=? AND input_fingerprint=?",
                             (json.dumps(metadata), diagnostic_id, lease_fingerprint))
            if open_page and result["outcome"] == "captured" and "assessment" not in request:
                detail = {"description": result["description"], "chromePostingCapture": {
                    "taskId": task_id, "url": result["capturedUrl"], "mode": "existing_page"}}
                wrote = conn.execute(
                    "UPDATE discovery_postings SET detail_json=? WHERE run_id=? AND unit_id=? AND receipt_key=? "
                    "AND status='pending' AND detail_json IS NULL",
                    (json.dumps(detail), row["run_id"], request["unitId"], request["receiptKey"]),
                ).rowcount
                if not wrote:
                    raise ConflictError("The matching saved posting already acquired its detail.")
                epoch = conn.execute("SELECT epoch FROM discovery_runs WHERE run_id=?", (row["run_id"],)).fetchone()[0]
                self.repository.commit_linkedin_retry_progress(conn, {"run_id": row["run_id"], "epoch": epoch}, request["unitId"],
                    "detail", "detail_saved", receipt_key=request["receiptKey"], hasDescription=True,
                    captureTransport="paired_chrome", captureMode="existing_page", taskId=task_id)
            if result["outcome"] == "rate_limited":
                cutoff = self.repository.chrome_posting_rate_limit(conn, row["run_id"], request, task_id, clock)
                if assessment := request.get("assessment"):
                    self.defer_assessment(conn, assessment, cutoff)
