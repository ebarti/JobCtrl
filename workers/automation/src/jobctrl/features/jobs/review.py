"""Local review decisions bound to recorded job posting revisions."""

from __future__ import annotations

from jobctrl.app.errors import AppError, ConflictError, NotFoundError
from jobctrl.app.events import now


SCHEMA = """
CREATE TABLE jobs_reviews (
    job_id TEXT PRIMARY KEY,
    posting_revision INTEGER NOT NULL,
    version INTEGER NOT NULL CHECK (version > 0),
    decision TEXT NOT NULL CHECK (decision IN ('pending', 'saved', 'skipped')),
    decided_at TEXT NOT NULL,
    FOREIGN KEY(job_id, posting_revision) REFERENCES jobs_postings(job_id,revision) ON DELETE CASCADE
);
"""

_DECISIONS = ("pending", "saved", "skipped")


class JobReview:
    def __init__(self, database, events):
        self.database = database
        self.events = events

    def list(self, query):
        decision = query.get("decision", "pending")
        if decision not in _DECISIONS:
            raise AppError("invalid_job_review", "Choose pending, saved or skipped jobs.")
        try:
            offset = int(query.get("offset", "0"))
            limit = int(query.get("limit", "10"))
        except ValueError:
            raise AppError("invalid_job_review", "Enter a valid review page.") from None
        if not 0 <= offset <= 1_000_000 or not 1 <= limit <= 25:
            raise AppError("invalid_job_review", "Read between 1 and 25 jobs per review page.")
        with self.database.connect() as connection:
            rows = connection.execute(
                "SELECT j.job_id AS \"jobId\", j.revision AS \"currentPostingRevision\", "
                "j.state_revision AS \"jobStateRevision\", "
                "COALESCE(r.version, 0) AS \"reviewVersion\", r.decided_at AS \"decidedAt\", "
                "p.revision AS \"postingRevision\", p.source_id AS \"sourceId\", p.observed_at AS \"observedAt\", "
                "p.data_json::jsonb->>'title' AS title, p.data_json::jsonb->>'company' AS company, "
                "p.data_json::jsonb->>'location' AS location "
                "FROM jobs_jobs j LEFT JOIN jobs_reviews r ON r.job_id=j.job_id "
                "JOIN jobs_postings p ON p.job_id=j.job_id AND p.revision=CASE "
                "WHEN r.decision IN ('saved','skipped') THEN r.posting_revision ELSE j.revision END "
                "WHERE j.hidden_at IS NULL AND j.deleted_at IS NULL AND COALESCE(r.decision, 'pending')=? "
                "ORDER BY COALESCE(r.decided_at, j.created_at) DESC, j.job_id "
                "LIMIT ? OFFSET ?",
                (decision, limit + 1, offset),
            ).fetchall()
        return {"jobs": [dict(row) for row in rows[:limit]], "hasMore": len(rows) > limit}

    def decide(self, job_id, body):
        decision = body.get("decision")
        posting_revision = body.get("postingRevision")
        job_state_revision = body.get("jobStateRevision")
        review_version = body.get("reviewVersion")
        if (
            decision not in _DECISIONS
            or type(posting_revision) is not int or posting_revision < 1
            or type(job_state_revision) is not int or job_state_revision < 1
            or type(review_version) is not int or review_version < 0
        ):
            raise AppError("invalid_job_review", "Choose a decision for a loaded job and review version.")

        with self.database.transaction() as connection:
            job = connection.execute(
                "SELECT revision, state_revision FROM jobs_jobs "
                "WHERE job_id=? AND hidden_at IS NULL AND deleted_at IS NULL",
                (job_id,),
            ).fetchone()
            if job is None:
                raise NotFoundError("The job is no longer available for review.")
            if job["revision"] != posting_revision or job["state_revision"] != job_state_revision:
                raise ConflictError("The posting changed. Review the current posting before choosing.")
            existing = connection.execute(
                "SELECT version, decision, posting_revision, decided_at FROM jobs_reviews WHERE job_id=?",
                (job_id,),
            ).fetchone()
            if (existing["version"] if existing else 0) != review_version:
                raise ConflictError("The review decision changed. Refresh the collection before choosing.")
            if existing and existing["decision"] == decision and existing["posting_revision"] == posting_revision:
                return {"jobId": job_id, "decision": decision, "reviewVersion": review_version, "decidedAt": existing["decided_at"]}

            next_version = review_version + 1
            decided_at = now()
            connection.execute(
                "INSERT INTO jobs_reviews(job_id, posting_revision, version, decision, decided_at) VALUES (?,?,?,?,?) "
                "ON CONFLICT(job_id) DO UPDATE SET posting_revision=excluded.posting_revision, version=excluded.version, "
                "decision=excluded.decision, decided_at=excluded.decided_at",
                (job_id, posting_revision, next_version, decision, decided_at),
            )
            result = {"jobId": job_id, "decision": decision, "reviewVersion": next_version, "decidedAt": decided_at}
            self.events.append(connection, "JobReviewChanged", {**result, "postingRevision": posting_revision},
                               feature="jobs", aggregate_id=job_id)
            return result
