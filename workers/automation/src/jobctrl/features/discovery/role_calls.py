"""Receipt ownership for each paid role-target check, before external dispatch."""

import json

from jobctrl.app.errors import AppError
from jobctrl.features.discovery.domain import fingerprint, now

ROLE_CALL_CUSTODY = "atomic-role-receipt-v1"


def title_call_keys(owner, card, targets, policy):
    identity = [card["item_id"], card["title"], targets, policy]
    return ("title-item-owner:" + fingerprint([owner, identity]),
            "title-item-latest:" + fingerprint(identity))


def bind_title_call(store, keys, receipt_id, expected, batch, connection):
    # One immutable original request per receipt. Item owners allow recovery even when a
    # subsequent search's page groups the same jobs differently.
    store.role_review({"titleBatchReceipt": receipt_id}, decision=batch, connection=connection)
    for own_key, latest_key in keys:
        store.bind_role_call(own_key, expected, receipt_id, connection)
        connection.execute(
            "INSERT INTO discovery_operations VALUES(?,'role_target_call',?,?,?) "
            "ON CONFLICT(operation_id) DO UPDATE SET input_fingerprint=EXCLUDED.input_fingerprint,"
            "result_json=EXCLUDED.result_json,created_at=EXCLUDED.created_at",
            (latest_key, expected, json.dumps(receipt_id), now()),
        )


class _RecordedCall(Exception):
    def __init__(self, receipt, *, shared=False):
        self.receipt = receipt
        self.shared = shared


def _retained(model, prior, expected, connection=None):
    if prior["input_fingerprint"] != expected:
        raise AppError("discovery_role_input_changed", "The posting or model changed after this role check started.", 409)
    receipt = model.receipt(prior["receipt_id"], connection)
    if receipt["input_fingerprint"] != expected:
        raise AppError("discovery_role_receipt_invalid", "The role receipt belongs to different inputs.", 409)
    if receipt["status"] in {"running", "uncertain"}:
        raise AppError("discovery_role_call_unsettled", "The earlier role check has no confirmed provider outcome.", 409)
    if receipt["status"] != "succeeded":
        raise AppError(receipt.get("error_code") or "discovery_role_call_failed", "The recorded role check failed.", 502)
    return receipt


async def dispatch_role_call(model, store, owner, request, expected, validate, guard, *, legacy_recovery=False,
                             source_key=None, intake_run_id=None, posting_evidence=None):
    scoped_owner = owner + ":" + source_key if source_key else owner

    def owned(connection=None):
        prior = store.role_call(scoped_owner, connection)
        if prior is not None:
            # The source key proves the posting, targets and prompt. The paid fingerprint also
            # binds the original execution, which can differ from today's selected model.
            paid = prior["input_fingerprint"] if source_key else expected
            return _retained(model, prior, paid, connection), paid
        return None

    prior = owned()
    if prior is not None:
        return prior

    def reusable(connection=None, own_receipt=None):
        if source_key:
            legacy = store.role_call(owner, connection)
            if legacy is not None:
                if legacy["input_fingerprint"] == expected:
                    return _retained(model, legacy, expected, connection)
                receipt = model.receipt(legacy["receipt_id"], connection)
                if receipt["input_fingerprint"] != legacy["input_fingerprint"]:
                    raise AppError("discovery_role_receipt_invalid", "The role receipt belongs to different inputs.", 409)
                if model.matches_recorded_inputs(receipt, **request):
                    return _retained(model, legacy, legacy["input_fingerprint"], connection)
                if receipt["status"] in {"running", "uncertain"}:
                    raise AppError("discovery_role_call_unsettled", "The earlier role check has no confirmed provider outcome.", 409)
                seen = store.observed_role_evidence(intake_run_id, legacy["receipt_id"], connection)
                if seen is None or seen == posting_evidence:
                    raise AppError("discovery_role_legacy_evidence_unavailable",
                                   "The earlier role check cannot be verified against this posting. No new check was charged.", 409,
                                   {"receiptId": receipt["receipt_id"]})
        # Old frozen runs may have gateway receipts predating feature custody.
        # Exact successful authority can be reused. A lost remote outcome
        # cannot be redispatched through another query, source or worker.
        for receipt in model.receipts_for(request["operation"], expected, connection):
            if receipt["receipt_id"] == own_receipt:
                continue
            if receipt["status"] in {"running", "uncertain"}:
                raise AppError("discovery_role_call_unsettled", "An existing role check has no confirmed provider outcome.", 409)
            if receipt["status"] == "succeeded":
                try:
                    validate(receipt["value"])
                except AppError:
                    continue  # A new explicit operation can make its own assessment.
                return receipt
        return None

    def share(receipt):
        if source_key:
            # This search must remember the exact receipt it reused even after the
            # selected model changes, just as if it had dispatched the call itself.
            prior = store.retain_role_call(scoped_owner, receipt["input_fingerprint"], receipt["receipt_id"], guard)
            paid = prior["input_fingerprint"]
            return _retained(model, prior, paid), paid
        return receipt, expected

    settled = reusable()
    if settled is not None:
        return share(settled)
    if legacy_recovery:
        raise AppError("discovery_role_call_unowned",
                       "This older interrupted search cannot establish the earlier role check. Start a new search for remaining listings.", 409)

    def admitted(connection, receipt_id):
        # This callback and the model ledger's admission share one transaction.
        # Raising here rolls back the new ledger row before any provider I/O.
        guard(connection)
        prior = owned(connection)
        if prior is not None:
            raise _RecordedCall(prior)
        settled = reusable(connection, receipt_id)
        if settled is not None:
            raise _RecordedCall(settled, shared=True)
        store.bind_role_call(scoped_owner, expected, receipt_id, connection)

    try:
        result = await model.determine(**request, on_admitted=admitted)
    except _RecordedCall as previous:
        return share(previous.receipt) if previous.shared else previous.receipt
    return model.receipt(result.provenance["receipt_id"]), expected
