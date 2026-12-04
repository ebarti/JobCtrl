"""User-owned saved posting refresh and the persisted source wait it admits."""

import asyncio
import time
from uuid import uuid4

from jobctrl.app.errors import AppError
from jobctrl.app.events import now
from jobctrl.features.jobs.domain.postings import digest
from jobctrl.network.linkedin import linkedin_posting_id


SCHEMA = """
CREATE TABLE jobs_saved_refreshes (
 run_id TEXT PRIMARY KEY REFERENCES app_action_runs(run_id) ON DELETE CASCADE,
 job_id TEXT NOT NULL, posting_revision BIGINT NOT NULL, source_hash TEXT NOT NULL,
 receipt_key TEXT NOT NULL, board TEXT, retry_at DOUBLE PRECISION, wait_reason TEXT, throttle_count INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX jobs_saved_refreshes_job ON jobs_saved_refreshes(job_id);
"""
MAX_THROTTLES = 3


class SourceWait(Exception):
    def __init__(self, turn):
        self.turn = turn


def job_id_for(payload):
    return payload.get("job_id") or payload.get("jobId") or payload.get("jobKey")


class SavedPostingRefresh:
    def __init__(self, database, events, jobs):
        self.database, self.events, self.jobs = database, events, jobs
        self.discovery = None

    @staticmethod
    def scope(payload):
        job_id = job_id_for(payload)
        return job_id if isinstance(job_id, str) else ""

    def admit(self, run_id, payload, connection):
        job_id = self.scope(payload)
        if not job_id:
            raise AppError("job_id_required", "Select a saved job to refresh.")
        revision = payload.get("expectedRevision")
        receipt_key = payload.get("operationId") or run_id
        if revision is not None and (type(revision) is not int or revision < 1):
            raise AppError("invalid_posting_revision", "Supply a positive saved posting revision.")
        if not isinstance(receipt_key, str):
            raise AppError("invalid_refresh_operation", "Supply a valid saved posting operation ID.")
        # Already committed legacy operations must retain their replay contract.
        if revision is None and self.jobs.read_capture_receipt(receipt_key, connection=connection) is not None:
            return
        job = self.jobs.get_job(job_id, connection=connection) if revision is None else self.jobs.assert_posting_current(
            job_id, revision, connection=connection)
        board = "linkedin" if self.discovery is not None and linkedin_posting_id(job["url"]) else None
        connection.execute("INSERT INTO jobs_saved_refreshes(run_id,job_id,posting_revision,source_hash,receipt_key,board) VALUES(?,?,?,?,?,?)",
                           (run_id, job_id, job["revision"], job["source_hash"], receipt_key, board))

    def owns(self, run_id, connection):
        if self.database.read_only and not connection.execute("SELECT to_regclass('jobs_saved_refreshes')").fetchone()[0]:
            return False
        return connection.execute("SELECT 1 FROM jobs_saved_refreshes WHERE run_id=?", (run_id,)).fetchone() is not None

    def latest(self, job_id):
        with self.database.connect() as conn:
            self.jobs.get_job(job_id, connection=conn)
            row = conn.execute("""SELECT s.*,a.status,a.error_code FROM jobs_saved_refreshes s JOIN app_action_runs a USING(run_id)
                WHERE s.job_id=? ORDER BY a.created_at DESC LIMIT 1""", (job_id,)).fetchone()
            if row is None:
                return None
            retry_at, reason = row["retry_at"], row["wait_reason"]
            if row["board"] == "linkedin" and row["status"] == "running" and reason and self.discovery is not None:
                shared = self.discovery.saved_posting_deadline(conn)
                if shared > time.time() and shared >= (retry_at or 0):
                    retry_at, reason = shared, "source_cooldown"
        return {"runId": row["run_id"], "postingRevision": row["posting_revision"], "status": row["status"],
                "retryAtEpochSeconds": retry_at, "waitReason": reason, "errorCode": row["error_code"]}

    @staticmethod
    def finish(run_id, status, code, connection):
        connection.execute("UPDATE jobs_saved_refreshes SET retry_at=NULL,wait_reason=NULL WHERE run_id=?", (run_id,))

    def _active(self, connection, context, state):
        run = connection.execute("SELECT status,cancellation_requested FROM app_action_runs WHERE run_id=?",
                                 (context.run_id,)).fetchone()
        if not run or run["status"] != "running" or run["cancellation_requested"]:
            raise AppError("action_cancelled", "The saved posting refresh was stopped.", 409)
        return self.jobs.assert_posting_current(state["job_id"], state["posting_revision"], state["source_hash"], connection=connection)

    def _wait(self, conn, state, deadline, reason, *, throttle=False):
        conn.execute("UPDATE jobs_saved_refreshes SET retry_at=?,wait_reason=?,throttle_count=throttle_count+? WHERE run_id=?",
                     (deadline, reason, int(throttle), state["run_id"]))
        if state["retry_at"] != deadline or state["wait_reason"] != reason:
            self.events.append(conn, "JobPostingRefreshWaiting",
                {"runId": state["run_id"], "jobId": state["job_id"], "postingRevision": state["posting_revision"],
                 "retryAtEpochSeconds": deadline, "reason": reason}, feature="jobs", aggregate_id=state["run_id"], stage="posting_fetch")
        # Chunk very distant waits for the executor while enforcing the complete deadline.
        return {"done": False, "wakeAt": min(deadline, time.time() + 3600)}

    def _record_host_wait(self, conn, run_id, state, host, *, throttle_count=0):
        wait = self.discovery.saved_posting_host_wait(conn, host["retryAtEpochSeconds"], throttle_count)
        self.events.append(conn, "JobPostingHostCooldown", {**wait, "board": "linkedin", "runId": run_id,
            "jobId": state["job_id"], "postingRevision": state["posting_revision"]},
            feature="jobs", aggregate_id=run_id, stage="posting_fetch")
        return wait["retryAtEpochSeconds"]

    async def turn(self, context):
        discovery = self.discovery
        if context.cancelled():
            raise asyncio.CancelledError()
        with self.database.transaction() as conn:
            state = conn.execute("SELECT * FROM jobs_saved_refreshes WHERE run_id=?", (context.run_id,)).fetchone()
            if state is None:
                raise AppError("action_contract_changed", "The saved refresh has no posting binding.", 409)
            # A crash after Jobs committed its capture may leave the action unsettled.
            accepted = self.jobs.read_capture_receipt(state["receipt_key"], connection=conn)
            if accepted is None:
                job = self._active(conn, context, state)
                posting_id = linkedin_posting_id(job["url"]) if state["board"] else None
                if state["board"] and (discovery is None or not posting_id):
                    raise AppError("action_contract_changed", "The saved refresh no longer has its source pacing owner.", 409)
                if state["throttle_count"] >= MAX_THROTTLES:
                    raise AppError("posting_fetch_blocked", "The source repeatedly deferred this saved posting refresh.", 409)
                if posting_id:
                    clock = time.time()
                    if (state["retry_at"] or 0) > clock:
                        return self._wait(conn, state, state["retry_at"], state["wait_reason"])
                    slot = discovery.reserve_saved_posting(conn)
                    if slot["cooldown"]:
                        return self._wait(conn, state, slot["cooldownUntil"], "source_cooldown")
                    if slot["pace"]:
                        return self._wait(conn, state, time.time() + slot["pace"], "source_pacing")
            else:
                posting_id = None
            if state["wait_reason"]:
                conn.execute("UPDATE jobs_saved_refreshes SET retry_at=NULL,wait_reason=NULL WHERE run_id=?", (context.run_id,))
                self.events.append(conn, "JobPostingRefreshResumed", {"runId": context.run_id, "jobId": state["job_id"]},
                                   feature="jobs", aggregate_id=context.run_id, stage="posting_fetch")

        retry_turn = None

        def observe(response):
            nonlocal retry_turn
            if linkedin_posting_id(response.url) != posting_id:
                return None
            with self.database.transaction() as conn:
                run = conn.execute("SELECT run_id,created_at,input_hash AS request_hash FROM app_action_runs WHERE run_id=?", (context.run_id,)).fetchone()
                limited = discovery.observe_saved_posting(conn, run, state, response, state["throttle_count"])
                if limited is not None:
                    deadline = limited["retryAtEpochSeconds"]
                    retry_turn = self._wait(conn, state, deadline, "source_cooldown", throttle=True)
                    return deadline
            return None

        def guard(conn):
            self._active(conn, context, state)

        async def before_acquire():
            wait = None
            with self.database.transaction() as conn:
                self._active(conn, context, state)
                if posting_id and (deadline := discovery.saved_posting_deadline(conn)) > time.time():
                    wait = self._wait(conn, state, deadline, "source_cooldown")
            if wait is not None:
                raise SourceWait(wait)

        try:
            result = await self.jobs.refresh(state["job_id"], expected_revision=state["posting_revision"],
                expected_source_hash=state["source_hash"], receipt_key=state["receipt_key"], cancelled=context.cancelled,
                guard=guard, observe_navigation=observe if posting_id else None, before_acquire=before_acquire)
        except SourceWait as deferred:
            return deferred.turn
        except AppError as error:
            details = error.details or {}
            if posting_id and (host := details.get("hostCooldown")):
                with self.database.transaction() as conn:
                    deadline = self._record_host_wait(conn, context.run_id, state, host, throttle_count=state["throttle_count"])
                    return self._wait(conn, state, deadline, "source_cooldown")
            failure = details.get("captureFailure", {})
            if (retry_turn is not None and state["throttle_count"] + 1 < MAX_THROTTLES and error.code == "posting_fetch_blocked"
                    and failure.get("reason_code") == "rate_limited"):
                return retry_turn
            raise
        return {"done": True, "result": result}

    async def direct(self, job_id, *, expected_revision, receipt_key, cancelled=None):
        if receipt_key and self.jobs.read_capture_receipt(receipt_key) is not None:
            return await self.jobs.refresh(job_id, expected_revision=expected_revision, receipt_key=receipt_key, cancelled=cancelled)
        job = self.jobs.get_job(job_id)
        discovery = self.discovery
        posting_id = linkedin_posting_id(job["url"]) if discovery is not None else None
        if not posting_id:
            return await self.jobs.refresh(job_id, expected_revision=expected_revision, receipt_key=receipt_key, cancelled=cancelled)
        posting = {"job_id": job_id, "posting_revision": job["revision"]}
        run = {"run_id": str(uuid4()), "created_at": now(), "request_hash": digest(posting)}
        retry_at = None

        async def reserve():
            with self.database.transaction() as conn:
                slot = discovery.reserve_saved_posting(conn)
            if slot["cooldown"] or slot["pace"]:
                deadline = slot.get("cooldownUntil") or time.time() + slot["pace"]
                raise AppError("posting_check_deferred_source_rate_limited",
                    "The source has paused posting checks. Start a queued refresh or wait until the source is available.",
                    409, {"retryAtEpochSeconds": deadline})

        def observe(response):
            nonlocal retry_at
            if linkedin_posting_id(response.url) == posting_id:
                with self.database.transaction() as conn:
                    limited = discovery.observe_saved_posting(conn, run, posting, response, 0)
                    retry_at = limited["retryAtEpochSeconds"] if limited else None
            return retry_at

        try:
            return await self.jobs.refresh(job_id, expected_revision=expected_revision, receipt_key=receipt_key,
                expected_source_hash=job["source_hash"], cancelled=cancelled, before_acquire=reserve, observe_navigation=observe)
        except AppError as error:
            if host := (error.details or {}).get("hostCooldown"):
                with self.database.transaction() as conn:
                    retry_at = self._record_host_wait(conn, run["run_id"], posting, host)
            if retry_at is not None and error.code == "posting_fetch_blocked":
                raise AppError(error.code, error.message, error.status_code, {**(error.details or {}), "retryAtEpochSeconds": retry_at}) from None
            raise
