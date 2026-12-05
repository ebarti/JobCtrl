"""Cross-job coordination for exact determinations in independently admitted Search jobs."""

import asyncio
from contextlib import asynccontextmanager, contextmanager
from contextvars import ContextVar
from dataclasses import dataclass

from .credentials import read_process_identity
from .errors import AppError
from .model_custody import current_owner, may_replace_settled


SHARED_REBIND_REQUIRED = object()


SCHEMA = """
CREATE TABLE app_shared_model_work (
 binding_key TEXT PRIMARY KEY, receipt_id TEXT NOT NULL REFERENCES app_model_calls(receipt_id), validation_error TEXT
);
CREATE INDEX app_shared_model_work_receipt ON app_shared_model_work(receipt_id);
"""


def owned_validation_refusal(connection, owner_keys, operation, failure_code):
    rows = connection.execute(
        "SELECT c.receipt_id,c.prompt_version,s.binding_key FROM app_model_operation_receipts m "
        "JOIN app_model_calls c ON c.receipt_id=m.receipt_id AND c.operation=m.operation "
        "AND c.input_fingerprint=m.input_fingerprint JOIN app_shared_model_work s ON s.receipt_id=c.receipt_id "
        "WHERE m.owner_key=ANY(?::text[]) AND m.operation=? AND c.status='succeeded' AND s.validation_error=? LIMIT 2",
        (list(owner_keys), operation, failure_code),
    ).fetchall()
    return rows[0] if len(rows) == 1 else None


@dataclass(frozen=True)
class RetiredFitQualification:
    receipt_id: str
    input_fingerprint: str
    keys: tuple[str, ...]
    restricted_achievements: bool = False
    restricted_citations: bool = False


_retired_fit = ContextVar("retired_fit_qualification", default=None)


@contextmanager
def retire_fit_qualification(binding: RetiredFitQualification):
    token = _retired_fit.set(binding)
    try:
        yield
    finally:
        _retired_fit.reset(token)


def assert_reassessment_scope(keys):
    binding = _retired_fit.get()
    if binding is not None and tuple(sorted(set(keys))) != binding.keys:
        raise AppError("fit_reassessment_changed", "The assessment no longer uses the reviewed unresolved qualification scope.", 409)


def current_fit_reassessment():
    return _retired_fit.get()


def fit_quote_refusal(receipt_id, *, rejected_count=None):
    details = {"receiptId": receipt_id} if receipt_id else {}
    if rejected_count is not None:
        details["rejectedCount"] = rejected_count
    return AppError("fit_non_verbatim_quote", "A Fit quote did not match its source. Retry Fit to assess the remaining requirements.",
                    422, details or None)


@asynccontextmanager
async def coordinate_work(database, keys, cancelled, *, require_model_owner=True):
    """Hold only the named dependencies. Writers and independent provider calls remain free."""
    keys = sorted(set(keys))
    if not keys or require_model_owner and current_owner() is None:
        yield False
        return
    while True:
        if cancelled():
            raise asyncio.CancelledError()
        connection = database.try_coordination_connection()
        if connection is not None:
            with connection:
                if all(connection.execute(
                    "SELECT pg_try_advisory_xact_lock(hashtextextended(?,0))", ("jobctrl.shared-work:" + key,)
                ).fetchone()[0] for key in keys):
                    yield True
                    return
        # Release the dedicated connection and any partial lock set before waiting.
        await asyncio.sleep(0.2)


@dataclass
class SharedReceipt:
    keys: tuple[str, ...]
    receipt_id: str | None = None
    validation_error: str | None = None
    partial_refusal_retained: bool = False

    def prior(self, connection, operation, digest, *, owned_receipt=None, admitting=False):
        retired = _retired_fit.get()
        fit = operation == "fit.qualification-batch"
        if fit and retired is None:
            # An identical request shares a known refusal unless explicitly
            # readmitted. A different request can reclaim refused keys or a
            # settled reply left by a terminal action before publication.
            replace_settled = may_replace_settled()
            exited_receipts = self._exited_synchronous_receipts(connection, operation, digest, owned_receipt) if replace_settled else []
            reclaimable = """WHERE s.binding_key=ANY(?::text[]) AND c.receipt_id=s.receipt_id AND c.operation=?
              AND s.receipt_id IS DISTINCT FROM ? AND (c.input_fingerprint<>? OR ?)
              AND (c.status='failed' OR (c.status='succeeded' AND (
                s.validation_error IS NOT NULL OR (c.input_fingerprint<>? AND (
                  EXISTS (SELECT 1 FROM app_model_run_usage u JOIN app_action_runs a ON a.run_id=u.run_id
                          WHERE u.receipt_id=c.receipt_id AND a.status IN ('succeeded','failed','cancelled'))
                  OR (c.receipt_id=ANY(?::text[]) AND NOT EXISTS (
                    SELECT 1 FROM app_model_run_usage u WHERE u.receipt_id=c.receipt_id
                  ))
                ))
              )))"""
            parameters = (list(self.keys), operation, owned_receipt, digest, replace_settled, digest, exited_receipts)
            if admitting:
                connection.execute("DELETE FROM app_shared_model_work s USING app_model_calls c " + reclaimable, parameters)
            elif connection.execute(
                "SELECT 1 FROM app_shared_model_work s CROSS JOIN app_model_calls c " + reclaimable + " LIMIT 1", parameters,
            ).fetchone():
                # The subscription probe cannot claim keys or replay a result
                # that depends on claiming them. The admission transaction can.
                return SHARED_REBIND_REQUIRED
        records = connection.execute(
            "SELECT DISTINCT c.receipt_id,c.operation,c.input_fingerprint,c.status,s.validation_error FROM app_shared_model_work s "
            "JOIN app_model_calls c ON c.receipt_id=s.receipt_id WHERE s.binding_key=ANY(?::text[]) "
            "ORDER BY c.receipt_id", (list(self.keys),),
        ).fetchall()
        if retired is not None and not (len(records) == 1 and records[0]["receipt_id"] == owned_receipt):
            assert_reassessment_scope(self.keys)
            if (operation != "fit.qualification-batch" or len(records) != 1
                    or records[0]["receipt_id"] != retired.receipt_id or records[0]["status"] != "uncertain"
                    or records[0]["input_fingerprint"] != retired.input_fingerprint
                    or records[0]["operation"] != operation or digest == retired.input_fingerprint):
                raise AppError("fit_reassessment_changed", "The reviewed unresolved qualification is no longer the sole owner.", 409)
            if admitting:
                # This CAS shares the new reservation and every budget gate's
                # transaction. The old receipt, owner and metering stay intact.
                changed = connection.execute(
                    "DELETE FROM app_shared_model_work WHERE receipt_id=? AND binding_key=ANY(?::text[])",
                    (retired.receipt_id, list(retired.keys)),
                ).rowcount
                if changed != len(retired.keys):
                    raise AppError("fit_reassessment_changed", "The reviewed unresolved qualification scope changed.", 409)
            return None
        if not records:
            return None
        row = records[0]
        compatible = len(records) == 1 and row["input_fingerprint"] == digest and row["operation"] == operation
        refused = row["status"] == "failed" or row["validation_error"] is not None
        if fit and len(records) == 1 and row["receipt_id"] == owned_receipt and row["status"] == "succeeded":
            if row["validation_error"] == "fit_non_verbatim_quote":
                raise fit_quote_refusal(owned_receipt)
        if compatible and (fit or not refused or not may_replace_settled()):
            return row
        if not fit and may_replace_settled() and all(item["status"] in {"succeeded", "failed"} for item in records):
            # A fresh, explicitly admitted owner may replace a known result
            # it cannot use. The original immutable receipt remains inspectable.
            connection.execute("DELETE FROM app_shared_model_work WHERE binding_key=ANY(?::text[])", (list(self.keys),))
            return None
        raise AppError("model_shared_publication_pending",
                       "A shared requirement is awaiting its original provider result or publication.", 409,
                       {"receiptId": row["receipt_id"]})

    def _exited_synchronous_receipts(self, connection, operation, digest, owned_receipt):
        # A synchronous assessment has no action run. Only a confirmed exit
        # of its local model owner can release an unvalidated, settled reply.
        rows = connection.execute(
            "SELECT DISTINCT c.receipt_id,c.owner_pid FROM app_shared_model_work s JOIN app_model_calls c ON c.receipt_id=s.receipt_id "
            "JOIN app_model_operation_receipts m ON m.receipt_id=c.receipt_id AND m.operation=c.operation "
            "AND m.input_fingerprint=c.input_fingerprint "
            "WHERE s.binding_key=ANY(?::text[]) AND c.operation=? AND s.receipt_id IS DISTINCT FROM ? "
            "AND c.status='succeeded' AND c.input_fingerprint<>? AND s.validation_error IS NULL "
            "AND starts_with(m.owner_key,'fit.qualification:') AND NOT EXISTS ("
            "SELECT 1 FROM app_action_runs a WHERE a.run_id=substr(m.owner_key,length('fit.qualification:')+1)) "
            "AND NOT EXISTS (SELECT 1 FROM app_model_run_usage u WHERE u.receipt_id=c.receipt_id)",
            (list(self.keys), operation, owned_receipt, digest),
        ).fetchall()
        return [row["receipt_id"] for row in rows if read_process_identity(row["owner_pid"])["state"] == "exited"]

    def bind(self, connection, receipt_id):
        connection.execute(
            "INSERT INTO app_shared_model_work(binding_key,receipt_id) "
            "SELECT unnest(?::text[]),? ON CONFLICT(binding_key) DO NOTHING", (list(self.keys), receipt_id),
        )
        self.receipt_id = receipt_id

    def used(self, receipt_id):
        self.receipt_id = receipt_id

    def reject(self, error_code):
        self.validation_error = error_code

    def finish_partial_qualification(self, connection, rejected: dict[str, str], receipt_id):
        # Use the same transaction as the validated siblings. A replacement
        # worker must never see accepted siblings and an undisposed batch.
        accepted = set(self.keys) - set(rejected)
        if self.receipt_id != receipt_id or not rejected or not rejected.keys() <= set(self.keys):
            raise AppError("fit_model_provenance_invalid", "The Fit qualification reservation does not match the batch.", 409)
        changed = connection.execute(
            "UPDATE app_shared_model_work s SET validation_error=rejected.code FROM app_model_calls c, "
            "unnest(?::text[], ?::text[]) AS rejected(binding_key,code) "
            "WHERE s.binding_key=rejected.binding_key AND s.receipt_id=? AND c.receipt_id=s.receipt_id "
            "AND c.operation='fit.qualification-batch' AND c.status='succeeded'",
            (list(rejected), list(rejected.values()), receipt_id),
        ).rowcount
        released = connection.execute(
            "DELETE FROM app_shared_model_work WHERE binding_key=ANY(?::text[]) AND receipt_id=?",
            (sorted(accepted), receipt_id),
        ).rowcount
        if changed != len(rejected) or released != len(accepted):
            raise AppError("fit_model_provenance_invalid", "The Fit qualification reservation changed before publication.", 409)

    def retain_partial_refusal(self):
        self.partial_refusal_retained = True


_receipt = ContextVar("model_shared_receipt", default=None)


def active_shared_receipt():
    return _receipt.get()


def reject_shared_result(receipt_id, error_code):
    work = active_shared_receipt()
    if work is not None:
        work.used(receipt_id)
        work.reject(error_code)


@contextmanager
def share_receipt(database, keys):
    """Reserve before dispatch. Release a known result only after its domain boundary returns."""
    if current_owner() is None or not keys:
        yield None
        return
    work = SharedReceipt(tuple(sorted(set(keys))))
    token = _receipt.set(work)
    published = False
    try:
        yield work
        published = True
    finally:
        _receipt.reset(token)
        if work.receipt_id and not work.partial_refusal_retained and (published or work.validation_error):
            with database.transaction() as connection:
                if work.validation_error:
                    connection.execute(
                        "UPDATE app_shared_model_work s SET validation_error=? FROM app_model_calls c "
                        "WHERE s.binding_key=ANY(?::text[]) AND s.receipt_id=? AND c.receipt_id=s.receipt_id "
                        "AND c.status IN ('succeeded','failed')", (work.validation_error, list(work.keys), work.receipt_id),
                    )
                else:
                    connection.execute("DELETE FROM app_shared_model_work WHERE binding_key=ANY(?::text[]) AND receipt_id=?",
                                       (list(work.keys), work.receipt_id))
