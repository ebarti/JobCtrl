"""Optional owner of one source-bound call per model operation in a durable stage."""

from contextlib import contextmanager, nullcontext
from contextvars import ContextVar

from jobctrl.app.errors import AppError

SCHEMA = """
CREATE TABLE app_model_operation_receipts (
 owner_key TEXT NOT NULL, operation TEXT NOT NULL, input_fingerprint TEXT NOT NULL,
 receipt_id TEXT NOT NULL UNIQUE REFERENCES app_model_calls(receipt_id), PRIMARY KEY(owner_key,operation)
);
"""

_owner = ContextVar("model_call_owner", default=None)
_settled_replacement = ContextVar("model_settled_replacement", default=False)


@contextmanager
def model_call_scope(owner_key: str, *, allow_settled_replacement=False):
    if not isinstance(owner_key, str) or not owner_key:
        raise ValueError("Model custody requires a durable operation identity.")
    token = _owner.set(owner_key)
    replacement = _settled_replacement.set(allow_settled_replacement)
    try:
        yield
    finally:
        _settled_replacement.reset(replacement)
        _owner.reset(token)


def model_child_scope(owner_key: str | None, child_key: str):
    return model_call_scope(f"{owner_key}:{child_key}") if owner_key is not None else nullcontext()


def current_owner():
    return _owner.get()


def may_replace_settled():
    return _settled_replacement.get()


def assert_retryable_owners(owners, connection):
    owners = list(owners)
    if owners and connection.execute(
        "SELECT 1 FROM app_model_operation_receipts m JOIN app_model_calls c ON c.receipt_id=m.receipt_id "
        "WHERE c.status IN ('running','uncertain') AND EXISTS (SELECT 1 FROM unnest(?::text[]) AS parent(key) "
        "WHERE m.owner_key=parent.key OR starts_with(m.owner_key,parent.key || ':')) LIMIT 1", (owners,),
    ).fetchone():
        raise AppError("model_operation_unsettled", "The earlier provider call has an unresolved charge. Inspect it before retrying.", 409)
