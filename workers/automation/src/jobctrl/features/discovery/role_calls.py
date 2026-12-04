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
    def __init__(self, receipt):
        self.receipt = receipt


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


async def dispatch_role_call(model, store, owner, request, expected, validate, guard, *, legacy_recovery=False, version_inputs=False):
    def owned(connection=None):
        # The original key holds the first input, including receipts from older workers.
        # A changed intake uses its precise model-input fingerprint without replacing that receipt.
        prior = store.role_call(owner, connection)
        if prior is None or not version_inputs or prior["input_fingerprint"] == expected:
            return owner, prior
        revision_owner = owner + ":" + expected
        return revision_owner, store.role_call(revision_owner, connection)

    _, prior = owned()
    if prior is not None:
        return _retained(model, prior, expected)

    def reusable(connection=None, own_receipt=None):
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

    settled = reusable()
    if settled is not None:
        return settled
    if legacy_recovery:
        raise AppError("discovery_role_call_unowned",
                       "This older interrupted search cannot establish the earlier role check. Start a new search for remaining listings.", 409)

    def admitted(connection, receipt_id):
        # This callback and the model ledger's admission share one transaction.
        # Raising here rolls back the new ledger row before any provider I/O.
        guard(connection)
        receipt_owner, prior = owned(connection)
        if prior is not None:
            raise _RecordedCall(_retained(model, prior, expected, connection))
        settled = reusable(connection, receipt_id)
        if settled is not None:
            raise _RecordedCall(settled)
        store.bind_role_call(receipt_owner, expected, receipt_id, connection)

    try:
        result = await model.determine(**request, on_admitted=admitted)
    except _RecordedCall as previous:
        return previous.receipt
    return model.receipt(result.provenance["receipt_id"])
