"""One paired Chrome capture for an owned, due LinkedIn posting retry."""

from __future__ import annotations

import json
import re
import time
from datetime import datetime, timezone
from urllib.parse import urlsplit
from uuid import NAMESPACE_URL, uuid4, uuid5

from jobctrl.app.errors import ConflictError
from jobctrl.features.discovery.domain import LINKEDIN_REQUEST_INTERVAL_SECONDS
from jobctrl.features.discovery.retry_turns import due_retry

SOURCE = "jobctrl:linkedin-posting-capture"
PROTOCOL = "posting-capture-v1"
PRESENCE_SECONDS = 75
CLAIM_SECONDS = 40
CAPTURE_SECONDS = 65
DISPATCH_SECONDS = 1


def close_chrome_capture_tasks(conn, run_id):
    conn.execute(
        "UPDATE extension_browser_tasks SET state='failed' WHERE run_id=? AND source_id=? AND state IN ('pending','leased','dispatched')",
        (run_id, SOURCE),
    )


class ChromeCapturePending(Exception):
    def __init__(self, wake_at):
        self.wake_at = wake_at


def linkedin_posting_id(url):
    if (not isinstance(url, str) or len(url) > 4096 or "\\" in url
            or any(ord(char) <= 32 or ord(char) == 127 for char in url)):
        return None
    try:
        parts = urlsplit(url)
        host = parts.hostname or ""
    except ValueError:
        return None
    if (parts.scheme != "https" or parts.netloc != host
            or re.fullmatch(r"(?:[a-z0-9-]+\.)*linkedin\.com", host) is None):
        return None
    match = re.fullmatch(r"/jobs/view/(?:[A-Za-z0-9_-]+-)?([0-9]{1,30})/?", parts.path)
    return match[1] if match else None


class ChromePostingCapture:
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

    def _listing(self, conn, run_id, unit_id, receipt_key, clock):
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
        turn = due_retry(state, unit_id, "detail", receipt_key, clock)
        if (not turn or turn.get("phase") != "detail" or turn.get("receiptKey") != receipt_key
                or turn.get("chromeCaptureRateLimited") or "limitedAtEpochSeconds" not in turn):
            return None
        return {"unitId": unit_id, "receiptKey": receipt_key, "url": posting["url"], "limitedAt": turn["limitedAtEpochSeconds"]}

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

    def _assessment(self, conn, run_id, payload, limited_at, clock, *, allow_running=False):
        if self.assessment_target is None:
            return None
        url = self.assessment_target(conn, run_id, payload, limited_at, clock, allow_running=allow_running)
        if not linkedin_posting_id(url):
            return None
        return {"assessment": payload, "limitedAt": limited_at, "url": url}

    def assessment(self, run_id, payload, limited_at):
        with self.database.transaction() as conn:
            clock = time.time()
            action = self._active_action(conn, run_id, "preparation.assess_discovered")
            if not action:
                return None
            request = self._assessment(conn, run_id, payload, limited_at, clock, allow_running=True)
            if not request:
                return None
            return self._task(conn, run_id, action, request, payload["job_id"], clock)

    def _task(self, conn, run_id, action, request, coordinate, clock):
        task_id = str(uuid5(NAMESPACE_URL, f"{SOURCE}:{run_id}:{coordinate}:{request['limitedAt']}"))
        row = conn.execute("SELECT * FROM extension_browser_tasks WHERE task_id=?", (task_id,)).fetchone()
        if row is None:
            installation = conn.execute(
                "SELECT installation_id FROM extension_installation WHERE id=1 AND version=? AND last_seen>?",
                (PROTOCOL, clock - PRESENCE_SECONDS),
            ).fetchone()
            if not installation:
                return None
            deadline = clock + CLAIM_SECONDS
            conn.execute(
                """INSERT INTO extension_browser_tasks
                   (task_id,run_id,workflow_id,temporal_run_id,source_id,request_json,state,created_at,deadline,timeout_ms,installation_id)
                   VALUES(?,?,?,?,?,?,'pending',?,?,?,?) ON CONFLICT(task_id) DO NOTHING""",
                (task_id, run_id, action["workflow_id"], action["temporal_run_id"] or "", SOURCE, json.dumps(request),
                 clock, deadline, CAPTURE_SECONDS * 1000, installation["installation_id"]),
            )
            return {"wakeAt": min(deadline, clock + 2)}
        if row["source_id"] != SOURCE or json.loads(row["request_json"]) != request:
            raise ConflictError("The Chrome capture no longer belongs to this posting receipt.")
        if row["state"] == "succeeded":
            return {**json.loads(row["result_json"]), "taskId": task_id}
        if row["state"] == "failed":
            return None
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
            expected = self._assessment(conn, row["run_id"], assessment, request["limitedAt"], clock)
        else:
            expected = self._listing(conn, row["run_id"], request["unitId"], request["receiptKey"], clock)
        return request if expected == request else None

    def claim(self, installation_id):
        with self.database.transaction() as conn:
            clock = time.time()
            installed = conn.execute(
                """INSERT INTO extension_installation VALUES(1,?,?,?)
                   ON CONFLICT(id) DO UPDATE SET installation_id=excluded.installation_id,
                       version=excluded.version,last_seen=excluded.last_seen
                   WHERE extension_installation.installation_id=excluded.installation_id
                      OR extension_installation.version<>excluded.version
                   RETURNING installation_id""",
                (installation_id, PROTOCOL, clock),
            ).fetchone()
            if installed is None:
                return None
            if conn.execute(
                "SELECT 1 FROM extension_browser_tasks WHERE source_id=? AND installation_id=? "
                "AND state IN ('leased','dispatched') AND lease_deadline>?",
                (SOURCE, installation_id, clock),
            ).fetchone():
                return None
            row = conn.execute(
                "SELECT * FROM extension_browser_tasks WHERE source_id=? AND installation_id=? AND state='pending' AND deadline>? "
                "ORDER BY created_at,task_id LIMIT 1",
                (SOURCE, installation_id, clock),
            ).fetchone()
            if row is None:
                return None
            if not (request := self._current(conn, row, clock)):
                conn.execute("UPDATE extension_browser_tasks SET state='failed' WHERE task_id=? AND state='pending'",
                             (row["task_id"],))
                return None
            if row["deadline"] <= time.time():
                return None
            gate = self.repository.reserve_board_request(None, "linkedin", LINKEDIN_REQUEST_INTERVAL_SECONDS,
                                                         connection=conn, reserve=False)
            if gate["cooldown"] or gate["pace"]:
                return None
            lease_id = str(uuid4())
            expires = time.time() + CAPTURE_SECONDS
            conn.execute("UPDATE extension_browser_tasks SET state='leased',lease_id=?,lease_deadline=? WHERE task_id=?",
                         (lease_id, expires, row["task_id"]))
            return {"taskId": row["task_id"], "leaseId": lease_id, "url": request["url"],
                    "expiresAt": datetime.fromtimestamp(expires, tz=timezone.utc).isoformat()}

    @staticmethod
    def _lease(conn, installation_id, task_id, lease_id):
        installed = conn.execute(
            "SELECT installation_id FROM extension_installation WHERE id=1 AND version=?", (PROTOCOL,),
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
            if row["state"] != "leased" or row["lease_deadline"] <= clock or self._current(conn, row, clock) is None:
                raise ConflictError("The Chrome capture lease no longer authorizes navigation.")
            # Hold the pacing slot through the last permitted start plus
            # the ordinary minimum interval between navigation starts.
            gate = self.repository.reserve_board_request(
                None, "linkedin", LINKEDIN_REQUEST_INTERVAL_SECONDS + DISPATCH_SECONDS, connection=conn,
            )
            if gate["cooldown"] or gate["pace"]:
                raise ConflictError("LinkedIn is cooling down or waiting for the next request slot.")
            clock = time.time()
            if row["lease_deadline"] <= clock:
                raise ConflictError("The Chrome capture lease expired before navigation.")
            conn.execute("UPDATE extension_browser_tasks SET state='dispatched' WHERE task_id=?", (task_id,))
            expires = min(row["lease_deadline"], clock + DISPATCH_SECONDS)
            return datetime.fromtimestamp(expires, tz=timezone.utc).isoformat()

    def complete(self, installation_id, task_id, lease_id, result):
        with self.database.transaction() as conn:
            clock = time.time()
            row = self._lease(conn, installation_id, task_id, lease_id)
            if row["state"] in {"succeeded", "failed"} and row["result_json"]:
                prior = json.loads(row["result_json"])
                prior.pop("receivedAt", None)
                if prior == result:
                    return
            if row["state"] != "dispatched" and not (row["state"] == "leased" and result["outcome"] == "unavailable"):
                raise ConflictError("This lease has no authorized navigation for the reported outcome.")
            request = self._current(conn, row, clock)
            if request is None:
                raise ConflictError("The LinkedIn retry no longer owns this posting.")
            if result["outcome"] == "captured":
                if linkedin_posting_id(result["capturedUrl"]) != linkedin_posting_id(request["url"]):
                    raise ConflictError("Chrome returned a different LinkedIn posting.")
                if "assessment" in request:
                    pane = result.get("postingText") or ""
                    if not pane or pane == result["description"] or result["description"] not in pane:
                        raise ConflictError("Chrome did not return the exact posting details needed for this assessment.")
            state = "succeeded" if result["outcome"] == "captured" else "failed"
            changed = conn.execute(
                "UPDATE extension_browser_tasks SET state=?,result_json=? WHERE task_id=? AND state IN ('leased','dispatched') AND lease_deadline>?",
                (state, json.dumps({**result, "receivedAt": datetime.fromtimestamp(clock, tz=timezone.utc).isoformat()}),
                 task_id, time.time()),
            ).rowcount
            if not changed:
                raise ConflictError("This Chrome capture lease expired or was already completed.")
            if result["outcome"] == "rate_limited":
                cutoff = self.repository.chrome_posting_rate_limit(conn, row["run_id"], request, task_id, clock)
                if assessment := request.get("assessment"):
                    self.defer_assessment(conn, assessment, cutoff)
