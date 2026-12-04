"""PostgreSQL aggregate adapter and committed invalidations for the Resumes owner."""

from __future__ import annotations

from contextlib import nullcontext
from datetime import datetime, timezone
import json
import os
from uuid import uuid4

from .domain import ResumeError, canonical


def now() -> str:
    return datetime.now(timezone.utc).isoformat()


def artifact_authority(artifact):
    return {key: artifact[key] for key in ("artifact_id", "path", "filename", "sha256", "size_bytes",
                                         "file_identity", "root_identity", "resume_id", "revision_id") if key in artifact}


def state_artifacts(state):
    artifacts = [artifact for revision in state["revisions"] for artifact in revision["renders"]]
    artifacts.extend(row["pdf"] for row in state["acceptances"])
    artifacts.extend(artifact for locale in state["locales"] for artifact in locale["renders"])
    return {artifact["artifact_id"]: artifact for artifact in artifacts}


class PostgresResumeRepository:
    def __init__(self, runtime, *, refresh_available=True):
        self.runtime = runtime
        self.refresh_available = refresh_available

    def transaction(self):
        return self.runtime.database.transaction()

    def get(self, resume_id, *, connection=None):
        with nullcontext(connection) if connection is not None else self.runtime.database.connect() as conn:
            row = conn.execute("SELECT state_json FROM resumes_documents WHERE resume_id = ?", (resume_id,)).fetchone()
            if row is None:
                raise ResumeError("resume_not_found")
            return json.loads(row["state_json"])

    @staticmethod
    def has_job_document(job_id, connection):
        return connection.execute("SELECT 1 FROM resumes_documents WHERE job_id=? LIMIT 1", (job_id,)).fetchone() is not None

    def list(self, *, job_id=None, connection=None):
        with nullcontext(connection) if connection is not None else self.runtime.database.connect() as conn:
            if job_id is None:
                rows = conn.execute("SELECT state_json FROM resumes_documents ORDER BY updated_at, resume_id").fetchall()
            else:
                rows = conn.execute("SELECT state_json FROM resumes_documents WHERE job_id = ? ORDER BY updated_at, resume_id",
                                    (job_id,)).fetchall()
            return [json.loads(row["state_json"]) for row in rows]

    def list_for_jobs(self, job_ids, connection=None):
        if not job_ids:
            return []
        if len(job_ids) > 1000:
            raise ResumeError("resume_job_query_too_large")
        with nullcontext(connection) if connection is not None else self.runtime.database.connect() as conn:
            markers = ",".join("?" for _ in job_ids)
            return [json.loads(row["state_json"]) for row in conn.execute(
                f"SELECT state_json FROM resumes_documents WHERE job_id IN ({markers}) ORDER BY updated_at,resume_id", job_ids)]

    def record_composition_failure(self, *, job_id, profile_id, code, details, resume_id=None, expected_version=None):
        if resume_id is not None:
            def mutate(state, conn):
                state.setdefault("composition_attempts", []).append({"status": "failed", "failure_code": code,
                                                                     "details": details, "created_at": now()})
            return self.change(resume_id, expected_version, mutate, event="ResumeCompositionFailed")
        with self.runtime.database.transaction() as conn:
            self.runtime.events.append(conn, "ResumeCompositionFailed", {"jobId": job_id, "profileId": profile_id,
                                       "failureCode": code, "resource": (details or {}).get("resource")},
                                       feature="resumes", aggregate_id=job_id)
        return None

    def operation_result(self, operation, *, connection=None):
        if operation is None:
            return None
        with nullcontext(connection) if connection is not None else self.runtime.database.connect() as conn:
            row = conn.execute("SELECT input_hash,result_json FROM resumes_operation_receipts WHERE operation_id = ?",
                               (operation["operation_id"],)).fetchone()
            if row is None:
                return None
            if row["input_hash"] != operation["input_hash"]:
                raise ResumeError("resume_operation_input_conflict")
            return json.loads(row["result_json"])

    @staticmethod
    def _receipt(conn, operation, state):
        if operation is not None:
            conn.execute("INSERT INTO resumes_operation_receipts(operation_id,input_hash,result_json) VALUES(?,?,?)",
                         (operation["operation_id"], operation["input_hash"], canonical(state)))

    def retain_selection(self, operation, job_id, receipt, guard):
        # A reference to a paid call is not a second payment or document publication.
        value = {"job_id": job_id, "input_fingerprint": receipt["input_fingerprint"], "receipt_id": receipt["receipt_id"]}
        with self.runtime.database.transaction() as conn:
            guard(conn)
            conn.execute("INSERT INTO resumes_operation_receipts(operation_id,input_hash,result_json) VALUES(?,?,?) "
                         "ON CONFLICT(operation_id) DO NOTHING", (operation["operation_id"], operation["input_hash"], canonical(value)))
            if self.operation_result(operation, connection=conn) != value:
                raise ResumeError("resume_operation_input_conflict")

    def create(self, state, *, fence, event, operation=None):
        with self.runtime.database.transaction() as conn:
            previous = self.operation_result(operation, connection=conn)
            if previous is not None:
                return previous
            fence(conn)
            conn.execute("INSERT INTO resumes_documents(resume_id,job_id,version,state_json,updated_at) VALUES(?,?,?,?,?)",
                         (state["resume_id"], state["job_id"], state["version"], canonical(state), now()))
            self._register_files(conn, state)
            self._event(conn, state, event)
            self._receipt(conn, operation, state)
        return state

    def change(self, resume_id, expected_version, mutate, *, event, operation=None, revision_id=None):
        """Publish against the observed version, or an explicitly pinned current revision.

        A mutation may return False when its exact result is already settled.
        """
        if type(expected_version) is not int or expected_version < 1:
            raise ResumeError("expected_version_required")
        with self.runtime.database.transaction() as conn:
            previous = self.operation_result(operation, connection=conn)
            if previous is not None:
                return previous
            state = self.get(resume_id, connection=conn)
            version = state["version"]
            if revision_id is None and version != expected_version:
                raise ResumeError("resume_version_conflict")
            if revision_id is not None and (state["current_revision"] != revision_id or version < expected_version):
                raise ResumeError("resume_version_conflict")
            if mutate(state, conn) is False:
                return state
            state["version"] = version + 1
            state["updated_at"] = now()
            count = conn.execute(
                "UPDATE resumes_documents SET state_json = ?,version = ?,updated_at = ? WHERE resume_id = ? AND version = ?",
                (canonical(state), state["version"], state["updated_at"], resume_id, version),
            ).rowcount
            if count != 1:
                raise ResumeError("resume_version_conflict")
            self._register_files(conn, state)
            self._event(conn, state, event)
            self._receipt(conn, operation, state)
        return state

    def has_application_history_schema(self, conn):
        return conn.execute("SELECT EXISTS(SELECT 1 FROM app_feature_schemas WHERE name='applications')").fetchone()[0]

    def dependent_drafts(self, conn, profile_id, achievement_id, approval_id):
        # Existing selected bullets follow their approved wording. A new achievement, or a
        # changed candidate previously judged by the selector, can also affect tailored drafts.
        return list(conn.execute("""
            SELECT d.resume_id,d.job_id FROM resumes_documents d
            CROSS JOIN LATERAL jsonb_array_elements(d.state_json::jsonb->'revisions') AS rev
            WHERE d.state_json::jsonb->>'profile_id'=? AND rev->>'revision_id'=d.state_json::jsonb->>'current_revision'
            AND (resumes_selected_achievements(d.state_json::jsonb) @> ARRAY[?::text] AND (
                    resumes_selected_approvals(d.state_json::jsonb)->>(?::text) IS DISTINCT FROM ?
                    OR EXISTS (SELECT 1 FROM resumes_wording_refresh q WHERE q.resume_id=d.resume_id
                               AND q.status IN ('pending','rendering','conflict','failed')))
                 OR rev->>'mode'='tailored' AND NOT resumes_selected_achievements(d.state_json::jsonb) @> ARRAY[?::text]
                    AND (rev->'achievement_selection'->'reconsider_achievement_ids' @> jsonb_build_array(?::text)
                         OR NOT COALESCE(rev->'achievement_selection'->'omitted_achievement_ids', '[]'::jsonb)
                                @> jsonb_build_array(?::text)))
            ORDER BY d.resume_id""", (profile_id, achievement_id, achievement_id, approval_id, achievement_id, achievement_id, achievement_id)))

    def waiting_fit(self, conn, job_id):
        return list(conn.execute(
            "SELECT q.resume_id, q.desired_json FROM resumes_wording_refresh q JOIN resumes_documents d USING (resume_id) "
            "WHERE d.job_id=? AND (q.status='waiting_fit' OR (q.status='failed' AND q.failure_code='fit_not_current'))",
            (job_id,)))

    def refresh_request(self, resume_id, connection=None):
        if not self.refresh_available:
            return None
        with nullcontext(connection) if connection is not None else self.runtime.database.connect() as conn:
            row = conn.execute("SELECT * FROM resumes_wording_refresh WHERE resume_id=?", (resume_id,)).fetchone()
            if row:
                return {"token": row["token"], "desired": json.loads(row["desired_json"]), "status": row["status"],
                        "failure_code": row["failure_code"],
                        "achievement_ids": list(json.loads(row["conflicts_json"] or row["desired_json"]))}

    def queue_refresh(self, conn, resume_id, desired, token):
        conn.execute("INSERT INTO resumes_wording_refresh(resume_id,token,desired_json,status) VALUES(?,?,?,'pending') "
                     "ON CONFLICT(resume_id) DO UPDATE SET token=excluded.token,desired_json=excluded.desired_json,"
                     "status='pending',failure_code=NULL,conflicts_json=NULL", (resume_id, token, canonical(desired)))
        self.runtime.events.append(conn, "ResumeWordingRefreshQueued", {"resumeId": resume_id},
                                   feature="resumes", aggregate_id=resume_id)

    def settle_refresh(self, conn, resume_id, token, status, *, code=None, conflicts=None):
        updated = conn.execute("UPDATE resumes_wording_refresh SET status=?,failure_code=?,conflicts_json=? "
                               "WHERE resume_id=? AND token=?", (status, code,
                               canonical(conflicts) if conflicts else None, resume_id, token)).rowcount
        if updated:
            self.runtime.events.append(conn, "ResumeWordingRefreshChanged", {"resumeId": resume_id, "status": status},
                                       feature="resumes", aggregate_id=resume_id)
        return bool(updated)

    def fail_unsettled_refresh(self, conn, token, code):
        rows = list(conn.execute("SELECT resume_id FROM resumes_wording_refresh WHERE token=? "
                                 "AND status IN ('pending','rendering')", (token,)))
        for row in rows:
            self.settle_refresh(conn, row["resume_id"], token, "failed", code=code)

    def publish_wording_coverage(self, resume_id, revision_id, update, *, connection=None):
        """Record supplemental coverage without changing document or editor version."""
        with nullcontext(connection) if connection is not None else self.runtime.database.transaction() as conn:
            state = self.get(resume_id, connection=conn)
            if state["current_revision"] != revision_id:
                return False
            revision = next(row for row in state["revisions"] if row["revision_id"] == revision_id)
            if not update(revision, conn):
                return False
            conn.execute("UPDATE resumes_documents SET state_json=? WHERE resume_id=?",
                         (canonical(state), resume_id))
            self._event(conn, state, "ResumeWordingCoverageUpdated")
        return True

    def _event(self, conn, state, event):
        self.runtime.events.append(conn, event, {"resumeId": state["resume_id"], "jobId": state["job_id"],
                                               "version": state["version"]},
                                   feature="resumes", aggregate_id=state["resume_id"])

    def record_file_intent(self, artifact, binding):
        """Durable inode ownership before any PDF bytes are written."""
        with self.runtime.database.transaction() as conn:
            # First-draft publication writes the document and verified PDF together.
            # Its unpublished inode is still owned by the originating job on a crash.
            job_id = binding.get("initial_job_id")
            if job_id is None:
                job_id = self.get(binding["resume_id"], connection=conn)["job_id"]
            elif self.has_job_document(job_id, conn):
                raise ResumeError("resume_already_exists")
            authority = artifact_authority({**artifact, "resume_id": binding["resume_id"], "revision_id": binding["revision_id"]})
            conn.execute("INSERT INTO resumes_artifact_retirements "
                         "(artifact_id,job_id,artifact_json,status,reason,owner_pid,created_at,updated_at) "
                         "VALUES(?,?,?,'rendering','render_intent',?,?,?)",
                         (authority["artifact_id"], job_id, canonical(authority), os.getpid(), now(), now()))

    def _register_files(self, conn, state):
        for artifact in state_artifacts(state).values():
            previous = conn.execute("SELECT artifact_json,status FROM resumes_artifact_retirements WHERE artifact_id=?",
                                    (artifact["artifact_id"],)).fetchone()
            authority = canonical(artifact_authority(artifact))
            if previous is not None and previous["artifact_json"] != authority:
                raise ResumeError("resume_artifact_registration_conflict")
            if previous is not None and previous["status"] not in {"rendering", "registered"}:
                raise ResumeError("resume_artifact_retirement_conflict")
            conn.execute("INSERT INTO resumes_artifact_retirements "
                         "(artifact_id,job_id,artifact_json,status,reason,created_at,updated_at) "
                         "VALUES(?,?,?,'registered','registered_render',?,?) "
                         "ON CONFLICT(artifact_id) DO UPDATE SET status='registered',reason='registered_render',owner_pid=NULL,updated_at=excluded.updated_at",
                         (artifact["artifact_id"], state["job_id"], authority, now(), now()))

    def abandon_file_intent(self, artifact_id):
        with self.runtime.database.transaction() as conn:
            conn.execute("UPDATE resumes_artifact_retirements SET status='pending',reason='unpublished_render',"
                         "owner_pid=NULL,updated_at=? WHERE artifact_id=? AND status='rendering'", (now(), artifact_id))

    def orphan_job_ids(self):
        with self.runtime.database.connect() as conn:
            rows = conn.execute("SELECT artifact_id,job_id,owner_pid,status FROM resumes_artifact_retirements "
                                "WHERE status IN ('rendering','pending','retiring') ORDER BY created_at LIMIT 100").fetchall()
        jobs = []
        for row in rows:
            if row["status"] == "pending":
                jobs.append(row["job_id"])
                continue
            if type(row["owner_pid"]) is not int or row["owner_pid"] <= 0:
                continue
            try:
                os.kill(row["owner_pid"], 0)
            except ProcessLookupError:
                self.abandon_file_intent(row["artifact_id"])
                jobs.append(row["job_id"])
            except PermissionError:
                pass
        return list(dict.fromkeys(jobs))

    def templates(self, connection=None):
        with nullcontext(connection) if connection is not None else self.runtime.database.connect() as conn:
            return [json.loads(row["state_json"]) for row in conn.execute(
                "SELECT state_json FROM resumes_templates ORDER BY template_id").fetchall()]

    def template_preference(self, connection=None):
        with nullcontext(connection) if connection is not None else self.runtime.database.connect() as conn:
            row = conn.execute("SELECT state_json FROM resumes_template_preferences WHERE singleton = 1").fetchone()
            return json.loads(row["state_json"]) if row else None

    def set_template_preference(self, preference, *, expected_revision=None, expected_active_version_id=None):
        with self.runtime.database.transaction() as conn:
            if expected_active_version_id is not None:
                template = conn.execute("SELECT state_json FROM resumes_templates WHERE template_id = ?",
                                        (preference["template_id"],)).fetchone()
                active_id = json.loads(template["state_json"])["version_id"] if template else (
                    "built_in:modern-html:v1" if preference["template_id"] == "built_in:modern-html" else None)
                if active_id != expected_active_version_id:
                    raise ResumeError("resume_template_version_conflict")
            row = conn.execute("SELECT revision FROM resumes_template_preferences WHERE singleton = 1").fetchone()
            if expected_revision is not None and (row["revision"] if row else 0) != expected_revision:
                raise ResumeError("resume_template_version_conflict")
            revision = (row["revision"] if row else 0) + 1
            preference = {**preference, "preference_revision": revision}
            conn.execute("INSERT INTO resumes_template_preferences(singleton,revision,state_json) VALUES(1,?,?) "
                         "ON CONFLICT(singleton) DO UPDATE SET revision=excluded.revision,state_json=excluded.state_json",
                         (revision, canonical(preference)))
            self.runtime.events.append(conn, "ResumeTemplateUpdated", {"preferenceRevision": revision},
                                       feature="resumes", aggregate_id="default")
            return preference

    def delete_job_data(self, job_id, connection=None):
        with nullcontext(connection) if connection is not None else self.runtime.database.transaction() as conn:
            for state in self.list(job_id=job_id, connection=conn):
                for artifact in state_artifacts(state).values():
                    previous = conn.execute("SELECT artifact_json FROM resumes_artifact_retirements WHERE artifact_id=?",
                                            (artifact["artifact_id"],)).fetchone()
                    encoded = canonical(artifact_authority(artifact))
                    if previous is not None and previous["artifact_json"] != encoded:
                        raise ResumeError("resume_retirement_identity_conflict")
                    conn.execute("INSERT INTO resumes_artifact_retirements "
                                 "(artifact_id,job_id,artifact_json,status,reason,created_at,updated_at) VALUES(?,?,?,'pending','job_deleted',?,?) "
                                 "ON CONFLICT(artifact_id) DO UPDATE SET status='pending',reason='job_deleted',owner_pid=NULL,updated_at=excluded.updated_at",
                                 (artifact["artifact_id"], job_id, encoded, now(), now()))
            receipts = conn.execute("SELECT operation_id,result_json FROM resumes_operation_receipts")
            receipt_ids = [ident for ident, result in receipts if json.loads(result).get("job_id") == job_id]
            if receipt_ids:
                conn.execute("DELETE FROM resumes_operation_receipts WHERE operation_id=ANY(?::text[])", (receipt_ids,))
            for state in self.list(job_id=job_id, connection=conn):
                self._event(conn, state, "ResumeDeleted")
            conn.execute("DELETE FROM resumes_documents WHERE job_id = ?", (job_id,))
            conn.execute("DELETE FROM resumes_positioning_drafts WHERE job_id=?", (job_id,))

    def positioning_draft(self, draft_id, conn):
        row = conn.execute("SELECT state_json FROM resumes_positioning_drafts WHERE draft_id=?", (draft_id,)).fetchone()
        return json.loads(row["state_json"]) if row else None

    def positioning_history(self, job_id, conn):
        return [json.loads(row["state_json"]) for row in conn.execute(
            "SELECT state_json FROM resumes_positioning_drafts WHERE job_id=? ORDER BY created_at DESC,draft_id",
            (job_id,))]

    def save_positioning(self, state, conn):
        draft_id, job_id = state["draft_id"], state["selection"]["job_id"]
        conn.execute("INSERT INTO resumes_positioning_drafts(draft_id,job_id,state_json,created_at) VALUES(?,?,?,?) "
                     "ON CONFLICT(draft_id) DO UPDATE SET state_json=excluded.state_json",
                     (draft_id, job_id, canonical(state), state["created_at"]))
        self.runtime.events.append(conn, "ResumePositioningUpdated", {"jobId": job_id, "draftId": draft_id,
                                   "status": state["status"]}, feature="resumes", aggregate_id=draft_id)

    def retirement_candidates(self, job_ids):
        if not job_ids:
            return []
        with self.runtime.database.connect() as conn:
            markers = ",".join("?" for _ in job_ids)
            return [dict(row) for row in conn.execute(
                f"SELECT artifact_id FROM resumes_artifact_retirements WHERE job_id IN ({markers}) AND status IN ('pending','retiring') "
                "ORDER BY created_at,artifact_id LIMIT 100", job_ids)]

    def claim_retirement(self, artifact_id):
        with self.runtime.database.transaction() as conn:
            row = conn.execute("SELECT * FROM resumes_artifact_retirements WHERE artifact_id=?", (artifact_id,)).fetchone()
            if row is None or row["status"] in {"complete", "registered", "rendering"}:
                return None
            # JSON authority is owned here. An exact registered reference is a
            # refusal even if a damaged journal was incorrectly labelled pending.
            for state in self.list(job_id=row["job_id"], connection=conn):
                if artifact_id in state_artifacts(state):
                    return None
            if row["status"] == "retiring" and row["owner_pid"]:
                try:
                    os.kill(row["owner_pid"], 0)
                    return None  # Liveness only refuses a peer; it never grants file authority.
                except PermissionError:
                    return None
                except ProcessLookupError:
                    pass
            claim_name = row["claim_name"] or f".retired-{artifact_id}-{uuid4().hex}.pdf"
            conn.execute("UPDATE resumes_artifact_retirements SET status='retiring',claim_name=?,owner_pid=?,"
                         "failure_code=NULL,updated_at=? WHERE artifact_id=?", (claim_name, os.getpid(), now(), artifact_id))
            return {"artifact": json.loads(row["artifact_json"]), "claim_name": claim_name,
                    "allow_partial": row["reason"] == "unpublished_render"}

    def finish_retirement(self, artifact_id, *, failure_code=None):
        with self.runtime.database.transaction() as conn:
            conn.execute("UPDATE resumes_artifact_retirements SET status=?,owner_pid=NULL,failure_code=?,updated_at=? "
                         "WHERE artifact_id=?", ("pending" if failure_code else "complete", failure_code, now(), artifact_id))
            self.runtime.events.append(conn, "ResumeArtifactRetirementUpdated", {"artifactId": artifact_id,
                                       "status": "pending" if failure_code else "complete", "failureCode": failure_code},
                                       feature="resumes", aggregate_id=artifact_id)

    def retirement_summary(self, job_ids):
        if not job_ids:
            return {"pending": 0, "complete": 0}
        with self.runtime.database.connect() as conn:
            markers = ",".join("?" for _ in job_ids)
            rows = conn.execute(f"SELECT status,count(*) AS n FROM resumes_artifact_retirements WHERE job_id IN ({markers}) "
                                "GROUP BY status", job_ids).fetchall()
            return {"pending": sum(row["n"] for row in rows if row["status"] not in {"complete", "registered"}),
                    "complete": sum(row["n"] for row in rows if row["status"] == "complete")}

    def save_template(self, template_id, expected_version, theme, layout, display_name):
        with self.runtime.database.transaction() as conn:
            row = conn.execute("SELECT version,state_json FROM resumes_templates WHERE template_id = ?", (template_id,)).fetchone()
            if (row is None and expected_version not in (None, 0)) or (
                row is not None and row["version"] != expected_version
            ):
                raise ResumeError("resume_template_version_conflict")
            version = (row["version"] if row else 0) + 1
            previous = json.loads(row["state_json"]) if row else None
            history = previous.get("versions", []) if previous else []
            version_id = f"{template_id}:v{version}"
            version_row = {"version_id": version_id, "version": version, "theme": theme, "layout": layout,
                           "display_name": display_name, "created_at": now()}
            state = {"template_id": template_id, "version": version, "theme": theme, "layout": layout,
                     "display_name": display_name, "updated_at": now(), "version_id": version_id,
                     "created_at": previous["created_at"] if previous else now(),
                     "versions": [*history, version_row]}
            conn.execute("INSERT INTO resumes_templates(template_id,version,state_json) VALUES(?,?,?) "
                         "ON CONFLICT(template_id) DO UPDATE SET version=excluded.version,state_json=excluded.state_json",
                         (template_id, version, canonical(state)))
            self.runtime.events.append(conn, "ResumeTemplateUpdated", {"templateId": template_id, "version": version},
                                       feature="resumes", aggregate_id=template_id)
            return state
