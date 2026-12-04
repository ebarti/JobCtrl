"""PostgreSQL adapter for Applications' private feedback/outcome store contract."""

from __future__ import annotations

from contextlib import contextmanager, nullcontext
import json

from jobctrl.app.errors import ConflictError

from .feedback_schema import ATTACHMENT_SCHEMA, CORRECTION_SCHEMA, SCHEMA


_EFFECTIVE = """ AND NOT EXISTS (
    SELECT 1 FROM application_feedback_corrections c
    WHERE c.tenant_id=o.tenant_id AND c.previous_outcome_id=o.outcome_id
)"""

_CORRECTABLE_ROOT = """ AND o.source='manual' AND o.created_by='user'
    AND o.suggestion_id IS NULL AND o.evidence_id IS NULL AND o.owned_intent_id IS NULL
    AND NOT EXISTS (
        SELECT 1 FROM application_feedback_receipts r WHERE r.tenant_id=o.tenant_id
        AND r.outcome_id=o.outcome_id AND r.operation='manual-outcome'
        AND r.request_id='offer-milestone:' || o.job_id
    ) AND NOT EXISTS (
        SELECT 1 FROM application_feedback_corrections c
        WHERE c.tenant_id=o.tenant_id AND c.replacement_outcome_id=o.outcome_id
    )"""


def _record(row):
    if row is None:
        return None
    return {key[:-5] if key.endswith("_json") else key:
            json.loads(value) if key.endswith("_json") and value is not None else value for key, value in dict(row).items()}


def _values(data, columns):
    return [json.dumps(data[column[:-5]], ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)
            if column.endswith("_json") and data[column[:-5]] is not None else data[column[:-5] if column.endswith("_json") else column]
            for column in columns]


class PostgresFeedbackRepository:
    def __init__(self, runtime):
        self.database, self.events = runtime.database, runtime.events
        self.database.initialize_feature("application_feedback", SCHEMA)
        self.database.initialize_feature("application_feedback_corrections_v1", CORRECTION_SCHEMA)
        self.database.initialize_feature("application_submitted_attachments_v1", ATTACHMENT_SCHEMA)

    @contextmanager
    def read(self, connection=None):
        if connection is not None:
            yield connection
            return
        with self.database.connect() as conn:
            yield conn

    def transaction(self, connection=None):
        return nullcontext(connection) if connection is not None else self.database.transaction()

    def outcome_anchors(self, tenant_id, kinds, connection=None):
        with self.read(connection) as conn:
            return [dict(row) for row in conn.execute(
                "SELECT job_id,occurred_at anchor_at,kind,source,created_by FROM application_feedback_outcomes o "
                "WHERE tenant_id=? AND kind IN (" + ",".join("?" for _ in kinds) + ")" + _EFFECTIVE + " ORDER BY recorded_at,outcome_id",
                (tenant_id, *sorted(kinds)))]

    def known_message(self, message_id, tenant_id, connection=None):
        with self.read(connection) as conn:
            return conn.execute("SELECT 1 FROM application_feedback_evidence WHERE tenant_id=? AND provider='gmail' AND provider_message_id=?",
                                (tenant_id, message_id)).fetchone() is not None

    def store_message(self, evidence, suggestion, connection):
        columns = ("tenant_id", "evidence_id", "job_id", "provider", "provider_message_id", "provider_thread_id", "headers_json", "message_text",
                   "received_at", "linked_at", "body_sha256", "link_confidence", "link_receipt_id", "link_provenance_json", "link_value_json",
                   "link_sources_json", "posting_revision", "posting_hash", "anchor_at")
        connection.execute("INSERT INTO application_feedback_evidence VALUES(" + ",".join("?" for _ in columns) + ")", _values(evidence, columns))
        columns = ("tenant_id", "suggestion_id", "job_id", "evidence_id", "suggested_kind", "confidence", "rationale", "outcome_receipt_id",
                   "outcome_provenance_json", "outcome_value_json", "outcome_sources_json", "status", "version", "created_at", "decided_at",
                   "decision", "decision_reason", "decided_outcome_id", "decision_request_json", "decision_hash", "decision_fact_hash")
        connection.execute("INSERT INTO application_feedback_suggestions VALUES(" + ",".join("?" for _ in columns) + ")", _values(suggestion, columns))

    def outcome(self, outcome_id, tenant_id, connection=None):
        with self.read(connection) as conn:
            return _record(conn.execute("SELECT * FROM application_feedback_outcomes WHERE tenant_id=? AND outcome_id=?", (tenant_id, outcome_id)).fetchone())

    def outcomes(self, tenant_id, job_id=None, *, connection=None, include_replaced=False):
        with self.read(connection) as conn:
            return [_record(row) for row in conn.execute("SELECT o.* FROM application_feedback_outcomes o WHERE tenant_id=?" +
                (" AND job_id=?" if job_id is not None else "") + ("" if include_replaced else _EFFECTIVE) +
                " ORDER BY occurred_at DESC,recorded_at DESC,outcome_id",
                (tenant_id, job_id) if job_id is not None else (tenant_id,))]

    def effective_outcome_times(self, tenant_id, job_ids, *, connection=None):
        if not job_ids:
            return []
        with self.read(connection) as conn:
            return [dict(row) for row in conn.execute(
                "SELECT job_id,outcome_id,kind,occurred_at FROM application_feedback_outcomes o "
                "WHERE tenant_id=? AND job_id IN (" + ",".join("?" for _ in job_ids) + ")" + _EFFECTIVE,
                (tenant_id, *job_ids),
            )]

    def correctable_outcomes(self, job_id, tenant_id, connection):
        return [row[0] for row in connection.execute(
            "SELECT o.outcome_id FROM application_feedback_outcomes o WHERE tenant_id=? AND job_id=?" +
            _CORRECTABLE_ROOT + " ORDER BY o.outcome_id", (tenant_id, job_id))]

    def correctable_outcome(self, outcome_id, job_id, tenant_id, connection):
        return _record(connection.execute(
            "SELECT o.* FROM application_feedback_outcomes o WHERE tenant_id=? AND job_id=? AND outcome_id=?" +
            _CORRECTABLE_ROOT, (tenant_id, job_id, outcome_id)).fetchone())

    def corrections(self, tenant_id, job_id, connection):
        return [_record(row) for row in connection.execute(
            "SELECT * FROM application_feedback_corrections WHERE tenant_id=?" +
            (" AND job_id=?" if job_id is not None else "") + " ORDER BY original_outcome_id,revision",
            (tenant_id, job_id) if job_id is not None else (tenant_id,))]

    def correction_head(self, tenant_id, job_id, outcome_id, connection):
        return _record(connection.execute(
            "SELECT * FROM application_feedback_corrections WHERE tenant_id=? AND job_id=? AND original_outcome_id=? "
            "ORDER BY revision DESC LIMIT 1", (tenant_id, job_id, outcome_id)).fetchone())

    def correction_receipt(self, tenant_id, request_id, connection):
        return _record(connection.execute(
            "SELECT * FROM application_feedback_corrections WHERE tenant_id=? AND request_id=?",
            (tenant_id, request_id)).fetchone())

    def store_correction(self, value, connection):
        columns = ("tenant_id", "job_id", "correction_id", "original_outcome_id", "revision",
                   "prior_correction_id", "previous_outcome_id", "replacement_outcome_id", "action",
                   "actor", "reason", "recorded_at", "request_id", "request_hash")
        connection.execute("INSERT INTO application_feedback_corrections VALUES(" + ",".join("?" for _ in columns) + ")",
                           _values(value, columns))

    def suggestions(self, tenant_id, job_id=None, *, connection=None):
        with self.read(connection) as conn:
            return [_record(row) for row in conn.execute("SELECT * FROM application_feedback_suggestions WHERE tenant_id=?" +
                (" AND job_id=?" if job_id is not None else "") + " ORDER BY created_at DESC,suggestion_id",
                (tenant_id, job_id) if job_id is not None else (tenant_id,))]

    def suggestion(self, suggestion_id, tenant_id, connection=None):
        with self.read(connection) as conn:
            return _record(conn.execute("SELECT * FROM application_feedback_suggestions WHERE tenant_id=? AND suggestion_id=?", (tenant_id, suggestion_id)).fetchone())

    def evidence(self, evidence_id, tenant_id, connection=None):
        with self.read(connection) as conn:
            return _record(conn.execute("SELECT * FROM application_feedback_evidence WHERE tenant_id=? AND evidence_id=?", (tenant_id, evidence_id)).fetchone())

    def evidence_for_job(self, job_id, tenant_id, connection=None, *, limit=None):
        with self.read(connection) as conn:
            return [_record(row) for row in conn.execute(
                "SELECT * FROM application_feedback_evidence WHERE tenant_id=? AND job_id=? ORDER BY received_at DESC,evidence_id"
                + (" LIMIT ?" if limit is not None else ""),
                (tenant_id, job_id, limit) if limit is not None else (tenant_id, job_id),
            )]

    def suggestion_for_evidence(self, evidence_id, tenant_id, connection):
        return _record(connection.execute(
            "SELECT * FROM application_feedback_suggestions WHERE tenant_id=? AND evidence_id=?",
            (tenant_id, evidence_id),
        ).fetchone())

    def delete_job_data(self, job_id, tenant_id, connection=None):
        with self.transaction(connection) as conn:
            for table in ("application_feedback_corrections", "application_feedback_receipts", "application_feedback_outcomes",
                          "application_feedback_suggestions", "application_feedback_evidence"):
                conn.execute("DELETE FROM " + table + " WHERE tenant_id=? AND job_id=?", (tenant_id, job_id))

    def store_outcome(self, value, connection):
        columns = ("tenant_id", "outcome_id", "job_id", "kind", "source", "note", "occurred_at", "recorded_at", "suggestion_id",
                   "evidence_id", "interview_prep_generation", "created_by", "owned_intent_id", "submitted_attachment_json")
        connection.execute("INSERT INTO application_feedback_outcomes (" + ",".join(columns) + ") VALUES(" + ",".join("?" for _ in columns) + ")", _values(value, columns))

    def action_receipt(self, operation, job_id, request_id, tenant_id, connection=None):
        with self.read(connection) as conn:
            return _record(conn.execute("SELECT * FROM application_feedback_receipts WHERE tenant_id=? AND operation=? AND job_id=? AND request_id=?",
                                       (tenant_id, operation, job_id, request_id)).fetchone())

    def store_receipt(self, value, connection):
        columns = ("tenant_id", "operation", "job_id", "request_id", "request_hash", "outcome_id", "fact_hash", "created_at")
        connection.execute("INSERT INTO application_feedback_receipts VALUES(?,?,?,?,?,?,?,?)", _values(value, columns))

    def confirmed_outcomes(self, tenant_id, job_id=None, *, connection=None):
        with self.read(connection) as conn:
            return [_record(row) for row in conn.execute("SELECT o.* FROM application_feedback_outcomes o WHERE tenant_id=? AND kind='applied_confirmation'" +
                (" AND job_id=?" if job_id is not None else "") + _EFFECTIVE + " ORDER BY occurred_at,outcome_id",
                (tenant_id, job_id) if job_id is not None else (tenant_id,))]

    def decide_suggestion(self, suggestion_id, tenant_id, expected_version, changes, connection):
        columns = ("status", "decided_at", "decision", "decision_reason", "decided_outcome_id", "decision_request_json", "decision_hash")
        changed = connection.execute("UPDATE application_feedback_suggestions SET version=version+1," + ",".join(column + "=?" for column in columns) +
            " WHERE tenant_id=? AND suggestion_id=? AND status='pending' AND version=?", (*_values(changes, columns), tenant_id, suggestion_id, expected_version)).rowcount
        if changed != 1:
            raise ConflictError("The outcome suggestion changed before its decision was saved.")
        return self.suggestion(suggestion_id, tenant_id, connection)

    def store_decision_fingerprint(self, suggestion_id, tenant_id, fingerprint, connection):
        connection.execute("UPDATE application_feedback_suggestions SET decision_fact_hash=? WHERE tenant_id=? AND suggestion_id=?", (fingerprint, tenant_id, suggestion_id))

    def first_offer(self, job_id, tenant_id, connection=None):
        with self.read(connection) as conn:
            return _record(conn.execute("SELECT o.* FROM application_feedback_outcomes o WHERE tenant_id=? AND job_id=? AND kind='offer'" +
                                       _EFFECTIVE + " ORDER BY occurred_at,outcome_id LIMIT 1",
                                       (tenant_id, job_id)).fetchone())

    def suggestion_counts(self, tenant_id, connection=None):
        with self.read(connection) as conn:
            return {row[0]: row[1] for row in conn.execute(
                "SELECT status,COUNT(*) FROM application_feedback_suggestions "
                "WHERE tenant_id=? AND status!='pending' GROUP BY status", (tenant_id,),
            )}

    def append_event(self, connection, event_type, payload, job_id):
        self.events.append(connection, event_type, payload, feature="applications", aggregate_id=job_id)
