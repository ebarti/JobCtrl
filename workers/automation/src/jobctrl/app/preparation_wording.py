"""Initial, explicitly requested drafts held for a historical approved-wording choice."""

import asyncio
import json
from hashlib import sha256

from jobctrl.app.errors import AppError
from jobctrl.features.resumes import ResumeError

ACTION = "preparation.resume_after_wording_choice"
SCHEMA = """
CREATE TABLE preparation_wording_waits (
 run_id TEXT NOT NULL REFERENCES preparation_runs(run_id) ON DELETE CASCADE,
 job_id TEXT NOT NULL REFERENCES jobs_jobs(job_id) ON DELETE CASCADE, profile_id TEXT NOT NULL,
 inputs_json TEXT NOT NULL, requirements_revision INTEGER NOT NULL,
 achievement_ids TEXT[] NOT NULL DEFAULT '{}', fact_version INTEGER, status TEXT NOT NULL,
 action_run_id TEXT UNIQUE, reason TEXT, resume_id TEXT, revision_id TEXT, artifact_id TEXT,
 PRIMARY KEY (run_id,job_id)
);
CREATE INDEX preparation_waiting_wording ON preparation_wording_waits USING gin (achievement_ids) WHERE status='waiting';
CREATE INDEX preparation_predecessor_wording ON preparation_wording_waits(status) WHERE status='inspect';
INSERT INTO preparation_wording_waits(run_id,job_id,profile_id,inputs_json,requirements_revision,status)
SELECT s.run_id,s.job_id,COALESCE(s.input_json::jsonb->>'profile_id','default'),s.input_json,
       (r.result_json::jsonb->>'revision')::integer,'inspect'
FROM preparation_steps s JOIN preparation_steps r ON r.run_id=s.run_id AND r.job_id=s.job_id AND r.stage='requirements'
JOIN jobs_jobs j ON j.job_id=s.job_id AND j.deleted_at IS NULL
WHERE s.stage='compose' AND s.status='failed' AND s.error_code='wording_choice_required'
AND r.result_json::jsonb->>'revision' IS NOT NULL AND s.input_json::jsonb->>'expected_profile_revision' IS NOT NULL
AND s.input_json::jsonb->>'resume_id' IS NULL AND s.input_json::jsonb->>'_fixed_fit_revision' IS NULL
AND s.input_json::jsonb#>>'{_draft_fit_binding,job_id}'=s.job_id
AND s.input_json::jsonb#>>'{_draft_fit_binding,posting_hash}' IS NOT NULL
AND NOT EXISTS (SELECT 1 FROM resumes_documents d WHERE d.job_id=s.job_id);
"""


class InitialWordingDrafts:
    def __init__(self, preparation, database, available):
        self.preparation = preparation
        self.database = database
        self.available = available

    def for_run(self, run_id):
        if not self.available:
            return []
        with self.database.connect() as conn:
            return [self._public(row) for row in conn.execute(
                "SELECT * FROM preparation_wording_waits WHERE run_id=? ORDER BY job_id", (run_id,))]

    @staticmethod
    def _public(row):
        return {"jobId": row["job_id"], "status": row["status"], "achievementIds": row["achievement_ids"],
                "reason": row["reason"], "actionRunId": row["action_run_id"], "resumeId": row["resume_id"],
                "revisionId": row["revision_id"], "artifactId": row["artifact_id"]}

    def current_binding(self, row, conn, current=None):
        """Join only the saved request and accepted authorities; never run assessment or authoring."""
        p = self.preparation
        source = p.run_reader(row["run_id"], connection=conn)
        if source["cancellationRequested"] or source["status"] == "cancelled":
            raise ResumeError("action_cancelled")
        if current is None:
            current = p.profile.resume_wording_status(row["profile_id"], connection=conn)
        if current["fact_version"] != row["fact_version"]:
            raise ResumeError("profile_revision_conflict")
        requirements = p.requirements.get_job_requirements(row["job_id"], connection=conn)
        if requirements["revision"] != row["requirements_revision"] or requirements.get("stale"):
            raise ResumeError("requirements_source_changed")
        inputs = json.loads(row["inputs_json"])
        return p.resumes.initial_draft_fit(row["job_id"], inputs["_draft_fit_binding"], connection=conn)

    def _set(self, row, conn, status, reason=None):
        conn.execute("UPDATE preparation_wording_waits SET status=?,reason=? WHERE run_id=? AND job_id=?",
                     (status, reason, row["run_id"], row["job_id"]))

    @staticmethod
    def _required_choices(row, current):
        # Older waits predate per-job selection and retain their original scope.
        required = json.loads(row["inputs_json"]).get("_choice_achievement_ids")
        if required is None or current is None:
            return current
        return {**current, **{key: [ident for ident in current[key] if ident in required]
                              for key in ("choice_ids", "missing_ids")}}

    def _schedule(self, row, current, conn):
        current = self._required_choices(row, current)
        if current["fact_version"] != row["fact_version"]:
            self._set(row, conn, "superseded", "profile_revision_conflict")
            return
        if current["choice_ids"]:
            conn.execute("UPDATE preparation_wording_waits SET achievement_ids=? WHERE run_id=? AND job_id=?",
                         (current["choice_ids"], row["run_id"], row["job_id"]))
            return
        if current["missing_ids"]:
            self._set(row, conn, "superseded", "wording_approval_required")
            return
        try:
            self.current_binding(row, conn, current)
        except (AppError, ResumeError) as error:
            self._set(row, conn, "cancelled" if error.code == "action_cancelled" else "superseded", error.code)
            return
        key = sha256(json.dumps([row["run_id"], row["job_id"], current["profile_revision"]]).encode()).hexdigest()
        receipt = self.preparation.action_admitter(
            ACTION, {"sourceRunId": row["run_id"], "jobId": row["job_id"]}, connection=conn,
            idempotency_key="wording-choice-draft:" + key)
        conn.execute("UPDATE preparation_wording_waits SET status='queued',action_run_id=?,reason=NULL WHERE run_id=? AND job_id=?",
                     (receipt["runId"], row["run_id"], row["job_id"]))

    def _register(self, row, conn):
        inputs = json.loads(row["inputs_json"])
        p = self.preparation.profile
        pinned = p.resume_wording_status(row["profile_id"], revision=inputs["expected_profile_revision"], connection=conn)
        pinned = self._required_choices(row, pinned)
        if not pinned or not pinned["choice_ids"] or pinned["missing_ids"]:
            self._set(row, conn, "superseded", "wording_choice_unverified")
            return []
        conn.execute("UPDATE preparation_wording_waits SET achievement_ids=?,fact_version=?,status='waiting' WHERE run_id=? AND job_id=?",
                     (pinned["choice_ids"], pinned["fact_version"], row["run_id"], row["job_id"]))
        self._schedule({**dict(row), "fact_version": pinned["fact_version"]},
                       p.resume_wording_status(row["profile_id"], connection=conn), conn)
        return pinned["choice_ids"]

    def adopt_predecessor_waits(self):
        # The schema upgrade selects only originally authorized, failed first compositions.
        with self.database.transaction() as conn:
            for row in conn.execute("SELECT * FROM preparation_wording_waits WHERE status='inspect'"):
                self._register(row, conn)

    def record(self, run_id, job_id, inputs, prior, *, achievement_ids=None):
        if not inputs or not inputs.get("_draft_fit_binding") or inputs.get("resume_id"):
            return False
        requirement = (prior.get("requirements") or {}).get("result") or {}
        if requirement.get("revision") is None:
            return False
        if achievement_ids is not None:
            inputs = {**inputs, "_choice_achievement_ids": list(achievement_ids)}
        with self.database.transaction() as conn:
            row = conn.execute("INSERT INTO preparation_wording_waits(run_id,job_id,profile_id,inputs_json,requirements_revision,status) "
                "VALUES(?,?,?,?,?,'inspect') ON CONFLICT DO NOTHING RETURNING *",
                (run_id, job_id, inputs.get("profile_id", "default"), json.dumps(inputs), requirement["revision"])).fetchone()
            if row:
                ids = self._register(row, conn)
                self.preparation.checkpoints.finish_step(run_id, job_id, "compose", "failed", error_code="wording_choice_required",
                    result={"wordingChoiceAchievementIds": ids}, connection=conn)
            return True

    def approved(self, profile_id, achievement_id, approval_id, *, connection):
        if not approval_id:
            return
        rows = connection.execute("SELECT * FROM preparation_wording_waits WHERE status='waiting' AND profile_id=? "
                                  "AND achievement_ids @> ARRAY[?]::text[]", (profile_id, achievement_id)).fetchall()
        if rows:
            current = self.preparation.profile.resume_wording_status(profile_id, connection=connection)
            for row in rows:
                self._schedule(row, current, connection)

    def _run(self, context, payload):
        p = self.preparation
        with self.database.transaction() as conn:
            row = conn.execute("SELECT * FROM preparation_wording_waits WHERE run_id=? AND job_id=? AND action_run_id=?",
                               (payload.get("sourceRunId"), payload.get("jobId"), context.run_id)).fetchone()
            if not row:
                raise AppError("wording_wait_not_owned", "This action has no pending wording choice request.", 409)
            if row["status"] != "queued":
                return self._public(row)
            current = self._required_choices(row, p.profile.resume_wording_status(row["profile_id"], connection=conn))
            binding = self.current_binding(row, conn, current)
            if current["choice_ids"]:
                self._set(row, conn, "waiting")
                self._schedule(row, current, conn)
                return {"status": "waiting", "achievementIds": current["choice_ids"]}
            if current["missing_ids"]:
                raise ResumeError("wording_approval_required")

        def published(resume, revision, artifact, conn):
            if context.cancelled() or p.run_reader(context.run_id, connection=conn)["cancellationRequested"]:
                raise ResumeError("action_cancelled")
            self.current_binding(row, conn, p.profile.resume_wording_status(row["profile_id"], connection=conn))
            saved = conn.execute("UPDATE preparation_wording_waits SET status='succeeded',resume_id=?,revision_id=?,artifact_id=? "
                                 "WHERE action_run_id=? AND status='queued' RETURNING job_id",
                                 (resume, revision, artifact, context.run_id)).fetchone()
            if not saved:
                raise ResumeError("wording_wait_not_owned")

        inputs = json.loads(row["inputs_json"])
        try:
            state = p.resumes.compose(job_id=row["job_id"], profile_id=row["profile_id"],
                                      expected_profile_revision=current["profile_revision"], mode=inputs["mode"],
                                      _draft_fit_binding=binding, operation_id=context.run_id, cancelled=context.cancelled, _initial_draft_guard=published)
        except ResumeError as error:
            if error.code == "profile_revision_conflict" and not context.cancelled():
                # A second approval can arrive while the PDF is rendered. Recheck the
                # same saved request with the newer choice before publishing anything.
                with self.database.transaction() as conn:
                    latest = p.profile.resume_wording_status(row["profile_id"], connection=conn)
                    if latest["profile_revision"] != current["profile_revision"]:
                        self._set(row, conn, "waiting")
                        self._schedule(row, latest, conn)
                        return {"status": "superseded", "reason": "profile_revision_conflict"}
            raise
        return {"status": "succeeded", "jobId": row["job_id"], "resumeId": state["resume_id"], "revisionId": state["current_revision"],
                "artifactId": state["revisions"][0]["renders"][0]["artifact_id"]}

    async def run(self, context, payload):
        try:
            return await asyncio.to_thread(self._run, context, payload)
        except ResumeError as error:
            raise AppError(error.code, "The original draft request can no longer publish with its saved inputs.", 409) from None

    def finalize(self, run_id, status, code, conn):
        if status != "succeeded":
            superseded = {"resume_already_exists", "fit_not_current", "application_submission_frozen", "requirements_source_changed",
                          "profile_revision_conflict", "vacancy_identity_changed", "posting_assessment_inadmissible",
                          "posting_revision_changed", "wording_approval_required"}
            disposition = "cancelled" if status == "cancelled" else "superseded" if code in superseded else "failed"
            conn.execute("UPDATE preparation_wording_waits SET status=?,reason=? WHERE action_run_id=? AND status='queued'",
                         (disposition, code, run_id))
