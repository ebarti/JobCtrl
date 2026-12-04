"""Privacy-safe, provider-neutral LLM failure envelopes.

The envelope deliberately carries only allowlisted provider metadata.  Provider
messages, SDK objects, prompts, responses, and exception text can contain user
data, so callers must never persist or export them directly.
"""

from __future__ import annotations
import json
import re
from dataclasses import dataclass


_MESSAGE_CODES = {
    "builder error": "builder_error",
    "invalid json": "invalid_json",
    "invalid structured output": "invalid_structured_output",
    "schema validation failed": "schema_validation_failed",
    "structured output validation failed": "schema_validation_failed",
}
_CODEX_RETRYABLE_CODES = frozenset({"server_overloaded", "internal_server_error", "rate_limit_exceeded"})
_CODEX_ERROR_INFO_CODES = {
    "contextWindowExceeded": "context_window_exceeded",
    "sessionBudgetExceeded": "session_budget_exceeded",
    "usageLimitExceeded": "usage_limit_exceeded",
    "rateLimitExceeded": "rate_limit_exceeded",
    "flexUnavailable": "flex_unavailable",
    "modelNotFound": "model_not_found",
    "policyCapacityUnavailable": "policy_capacity_unavailable",
    "bioPolicy": "bio_policy",
    "misalignmentPolicyViolation": "misalignment_policy_violation",
    "tooManyDenials": "too_many_denials",
    "serverOverloaded": "server_overloaded",
    "cyberPolicy": "cyber_policy",
    "internalServerError": "internal_server_error",
    "unauthorized": "unauthorized",
    "badRequest": "bad_request",
    "threadRollbackFailed": "thread_rollback_failed",
    "sandboxError": "sandbox_error",
    "other": "other",
}
_CODEX_ERROR_INFO_VARIANTS = {
    "httpconnectionfailedcodexerrorinfo": "http_connection_failed",
    "responsestreamconnectionfailedcodexerrorinfo": "response_stream_connection_failed",
    "responsestreamdisconnectedcodexerrorinfo": "response_stream_disconnected",
    "responsetoomanyfailedattemptscodexerrorinfo": "response_too_many_failed_attempts",
    "activeturnnotsteerablecodexerrorinfo": "active_turn_not_steerable",
}
_RETRYABLE_EXCEPTION_TYPES = frozenset({"TimeoutError", "ConnectionError", "OSError"})
_SAFE_TOKEN = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}")
_TRACE_ID = re.compile(r"[a-f0-9]{32}")
_SPAN_ID = re.compile(r"[a-f0-9]{16}")
# The pinned Codex app-server may wrap an upstream HTTP body in this wire
# format. No HTTP body, URL, free-form message or request metadata survives.
_CODEX_HTTP_ERROR = re.compile(r"unexpected status ([45][0-9]{2})(?: [A-Za-z -]{1,48})?:[ \t\r\n]*")
_UPSTREAM_ERROR_CODES = frozenset({
    "invalid_json_schema", "invalid_prompt", "context_length_exceeded", "rate_limit_exceeded",
    "insufficient_quota", "model_not_found", "server_error", "invalid_api_key", "unsupported_value",
})
_UPSTREAM_ERROR_TYPES = frozenset({"invalid_request_error", "rate_limit_error", "server_error", "authentication_error"})
_OUTPUT_SCHEMA_PARAMETERS = frozenset({
    "text.format", "text.format.schema", "response_format", "response_format.schema", "response_format.json_schema.schema",
})
_CODEX_STREAM_MESSAGES = {
    "stream disconnected before completion: idle timeout waiting for SSE": ("transport_loss", "sse_idle_timeout"),
    "stream disconnected before completion: stream closed before response.completed": ("transport_loss", "stream_closed"),
    "stream disconnected before completion: Incomplete response returned, reason: content_filter": ("response_incomplete", "content_filter"),
    "Incomplete response returned, reason: max_output_tokens": ("response_incomplete", "max_output_tokens"),
}
_CODEX_TRANSPORT_CODES = frozenset({"response_stream_disconnected", "response_stream_connection_failed", "http_connection_failed"})
_CODEX_DIAGNOSTIC_VALUES = {
    "turn_status": frozenset({"failed", "interrupted"}),
    "upstream_outcome": frozenset({"http_rejection", "http_error", "error_response", "transport_loss", "response_incomplete"}),
    "upstream_error_type": _UPSTREAM_ERROR_TYPES,
    "upstream_error_code": _UPSTREAM_ERROR_CODES | {code for _, code in _CODEX_STREAM_MESSAGES.values()},
    "validation_layer": frozenset({"output_schema_request", "output_schema_response"}),
}


def _known_message_code(value: object) -> str | None:
    if not isinstance(value, str):
        return None
    normalized = " ".join(value.lower().split())
    return _MESSAGE_CODES.get(normalized)


def _bounded_type_name(value: object) -> str:
    name = type(value).__name__
    if not re.fullmatch(r"[A-Za-z][A-Za-z0-9_]{0,63}", name):
        return "unknown_exception"
    return re.sub(r"(?<!^)(?=[A-Z])", "_", name).lower()


def _safe_http_status(value: object) -> int | None:
    if isinstance(value, int) and 100 <= value <= 599:
        return value
    return None


def _safe_token(value: object, *, fallback: str = "unknown") -> str:
    return value if isinstance(value, str) and _SAFE_TOKEN.fullmatch(value) else fallback


def _codex_error_info(error_info: object) -> tuple[str | None, int | None]:
    """Extract the only safe fields from SDK ``codex_error_info``.

    The SDK models this as an enum or one of a small set of tagged objects.  We
    retain the fixed tag and bounded HTTP status, never a serialized SDK object.
    """

    root = getattr(error_info, "root", error_info)
    enum_value = getattr(root, "value", root if isinstance(root, str) else None)
    if isinstance(enum_value, str) and enum_value in _CODEX_ERROR_INFO_CODES:
        return _CODEX_ERROR_INFO_CODES[enum_value], None

    variant = _CODEX_ERROR_INFO_VARIANTS.get(type(root).__name__.lower())
    if variant is None:
        return None, None
    for attribute in (
        "http_connection_failed",
        "response_stream_connection_failed",
        "response_stream_disconnected",
        "response_too_many_failed_attempts",
    ):
        detail = getattr(root, attribute, None)
        if detail is not None:
            return variant, _safe_http_status(getattr(detail, "http_status_code", None))
    return variant, None


def _codex_upstream(value: object) -> dict:
    if not isinstance(value, str) or len(value) > 16_384:
        return {}
    text = value.strip()
    stream = _CODEX_STREAM_MESSAGES.get(text)
    if stream is not None:
        return {"upstream_outcome": stream[0], "upstream_error_code": stream[1]}
    reply = _CODEX_HTTP_ERROR.match(text)
    status = int(reply[1]) if reply else None
    body = text[reply.end():] if reply else text
    details = {}
    if status is not None:
        details.update(http_status=status, upstream_outcome="http_rejection" if status < 500 else "http_error")
    embedded = reply is None and not body.startswith("{")
    if embedded:
        start = body.find("{")
        if start < 0:
            return details
        body = body[start:]
    if not body.startswith("{"):
        return details
    try:
        raw, end = json.JSONDecoder().raw_decode(body)
    except (ValueError, RecursionError):
        return details
    tail = body[end:].lstrip()
    if tail and not embedded and not (
        reply and tail.startswith((", url: ", ", cf-ray: ", ", request id: ", ", auth error: ", ", auth error code: "))
    ):
        return details
    error = raw.get("error") if isinstance(raw, dict) else None
    if not isinstance(error, dict):
        return details
    kind, code, param = (error.get(key) for key in ("type", "code", "param"))
    known_type = isinstance(kind, str) and kind in _UPSTREAM_ERROR_TYPES
    known_code = isinstance(code, str) and code in _UPSTREAM_ERROR_CODES
    # Some terminal SDK messages wrap the upstream object without a stable
    # prefix or status. Require both exact tags and keep HTTP status unknown.
    if embedded and not (known_type and known_code):
        return details
    if known_type:
        details["upstream_error_type"] = kind
    if known_code:
        details["upstream_error_code"] = code
    if (isinstance(param, str) and param in _OUTPUT_SCHEMA_PARAMETERS
            and (code == "invalid_json_schema" or kind == "invalid_request_error")):
        details["validation_layer"] = "output_schema_request"
    if details:
        details.setdefault("upstream_outcome", "error_response")
    return details


@dataclass
class ProviderFailureEnvelope:
    """Bounded metadata that can safely cross audit and telemetry boundaries."""

    provider: str
    model: str
    operation: str
    category: str
    error_type: str
    code: str
    retryable: bool
    message_code: str | None = None
    additional_detail_code: str | None = None
    additional_details_present: bool = False
    codex_error_code: str | None = None
    http_status: int | None = None
    trace_id: str | None = None
    span_id: str | None = None
    post_terminal_failure: bool = False
    turn_status: str | None = None
    upstream_outcome: str | None = None
    upstream_error_type: str | None = None
    upstream_error_code: str | None = None
    validation_layer: str | None = None
    matched_terminal_turn: bool = False

    def __post_init__(self) -> None:
        # Provider/model values are configuration-derived but still cross an
        # audit boundary. Reject paths, URLs, exception text, and other
        # arbitrary strings rather than merely truncating them.
        self.provider = _safe_token(self.provider)
        self.model = _safe_token(self.model)
        self.operation = _safe_token(self.operation)
        self.category = _safe_token(self.category)
        self.error_type = _safe_token(self.error_type)
        self.code = _safe_token(self.code)
        self.message_code = _safe_token(self.message_code) if self.message_code is not None else None
        self.additional_detail_code = (
            _safe_token(self.additional_detail_code) if self.additional_detail_code is not None else None
        )
        self.codex_error_code = _safe_token(self.codex_error_code) if self.codex_error_code is not None else None
        self.http_status = _safe_http_status(self.http_status)

    def attach_trace(self, *, trace_id: str | None, span_id: str | None) -> None:
        if trace_id and _TRACE_ID.fullmatch(trace_id):
            self.trace_id = trace_id
        if span_id and _SPAN_ID.fullmatch(span_id):
            self.span_id = span_id

    def to_dict(self) -> dict[str, object]:
        result: dict[str, object] = {
            "provider": self.provider,
            "model": self.model,
            "operation": self.operation,
            "category": self.category,
            "error_type": self.error_type,
            "code": self.code,
            "retryable": self.retryable,
            "additional_details_present": self.additional_details_present,
        }
        for key, value in (
            ("message_code", self.message_code),
            ("additional_detail_code", self.additional_detail_code),
            ("codex_error_code", self.codex_error_code),
            ("http_status", self.http_status),
            ("trace_id", self.trace_id),
            ("span_id", self.span_id),
        ):
            if value is not None:
                result[key] = value
        result.update(self.codex_diagnostics())
        if self.post_terminal_failure:
            result["post_terminal_failure"] = True
        return result

    def codex_diagnostics(self) -> dict[str, str]:
        return {key: value for key, allowed in _CODEX_DIAGNOSTIC_VALUES.items()
                if isinstance(value := getattr(self, key), str) and value in allowed}

    def telemetry_attributes(self) -> dict[str, str | bool | int]:
        attributes: dict[str, str | bool | int] = {
            "jobctrl.llm.failure.provider": self.provider,
            "jobctrl.llm.failure.model": self.model,
            "jobctrl.llm.failure.operation": self.operation,
            "jobctrl.llm.failure.category": self.category,
            "jobctrl.llm.failure.type": self.error_type,
            "jobctrl.llm.failure.code": self.code,
            "jobctrl.llm.failure.retryable": self.retryable,
            "jobctrl.llm.failure.additional_details_present": self.additional_details_present,
        }
        if self.message_code is not None:
            attributes["jobctrl.llm.failure.message_code"] = self.message_code
        if self.additional_detail_code is not None:
            attributes["jobctrl.llm.failure.additional_detail_code"] = self.additional_detail_code
        if self.codex_error_code is not None:
            attributes["jobctrl.llm.failure.provider_code"] = self.codex_error_code
        if self.http_status is not None:
            attributes["jobctrl.llm.failure.http_status"] = self.http_status
        attributes.update({f"jobctrl.llm.failure.{key}": value for key, value in self.codex_diagnostics().items()})
        if self.post_terminal_failure:
            attributes["jobctrl.llm.failure.post_terminal_failure"] = True
        return attributes


class ProviderCallError(RuntimeError):
    """Application-owned error that never embeds a provider message in ``str``."""

    def __init__(self, envelope: ProviderFailureEnvelope) -> None:
        self.envelope = envelope
        self.code = envelope.code
        self.retryable = envelope.retryable
        super().__init__(envelope.code)
        self.args = (
            f"LLM provider call failed: {envelope.provider}/{envelope.operation} {envelope.category}:{envelope.code}",
        )

    def attach_trace(self, *, trace_id: str | None, span_id: str | None) -> None:
        self.envelope.attach_trace(trace_id=trace_id, span_id=span_id)


def codex_turn_error(*, model: str, operation: str, error: object | None, turn_status: str,
                     reported_error: object | None = None, matched_terminal_turn: bool = False) -> ProviderCallError:
    """Convert the exact terminal turn and its error notification to safe metadata."""

    codex_code, http_status = _codex_error_info(getattr(error, "codex_error_info", None))
    notice_code, notice_http_status = _codex_error_info(getattr(reported_error, "codex_error_info", None))
    if codex_code in {None, "other"}:
        if notice_code not in {None, "other"}:
            codex_code = notice_code
    elif notice_code not in {None, "other", codex_code}:
        # Discard a conflicting specific tag. A generic notice can add detail.
        reported_error = None
        notice_http_status = None
    message_code = (_known_message_code(getattr(error, "message", None))
                    or _known_message_code(getattr(reported_error, "message", None)))
    additional_details = getattr(error, "additional_details", None)
    notice_details = getattr(reported_error, "additional_details", None)
    additional_detail_code = _known_message_code(additional_details) or _known_message_code(notice_details)
    upstream = {}
    terminal_http_status = None
    for index, source in enumerate((error, reported_error)):
        for key in ("message", "additional_details"):
            details = _codex_upstream(getattr(source, key, None))
            if any(field in upstream and field in details and upstream[field] != details[field]
                   for field in ("http_status", "upstream_error_type", "upstream_error_code")):
                continue
            # Keep complementary fields from the same turn, with terminal
            # evidence ahead of its earlier notice when both supply a field.
            upstream = {**details, **upstream}
        if index == 0:
            terminal_http_status = upstream.get("http_status")
    upstream_http_status = upstream.pop("http_status", None)
    http_status = http_status or terminal_http_status or notice_http_status or upstream_http_status
    if http_status is not None and http_status >= 400:
        upstream["upstream_outcome"] = "http_rejection" if http_status < 500 else "http_error"
    elif codex_code in _CODEX_TRANSPORT_CODES:
        upstream.setdefault("upstream_outcome", "transport_loss")
    if "invalid_structured_output" in {message_code, additional_detail_code}:
        upstream.setdefault("validation_layer", "output_schema_response")
    code = message_code or additional_detail_code or upstream.get("upstream_error_code") or codex_code or "turn_failed"
    retryable = bool(
        http_status == 429 or (http_status is not None and http_status >= 500) or codex_code in _CODEX_RETRYABLE_CODES
    )
    return ProviderCallError(
        ProviderFailureEnvelope(
            provider="openai",
            model=model,
            operation=operation,
            category="provider_turn",
            error_type="codex_turn_error",
            code=code,
            retryable=retryable,
            message_code=message_code,
            additional_detail_code=additional_detail_code,
            additional_details_present=additional_details is not None or notice_details is not None,
            codex_error_code=codex_code,
            http_status=http_status,
            turn_status=turn_status,
            matched_terminal_turn=matched_terminal_turn and turn_status in {"failed", "interrupted"},
            **upstream,
        )
    )


def provider_exception_error(
    *,
    provider: str,
    model: str,
    operation: str,
    error: BaseException,
) -> ProviderCallError:
    """Classify an SDK-boundary exception without retaining its text."""

    type_name = _bounded_type_name(error)
    retryable = type(error).__name__ in _RETRYABLE_EXCEPTION_TYPES
    return ProviderCallError(
        ProviderFailureEnvelope(
            provider=provider,
            model=model,
            operation=operation,
            category="provider_transport" if retryable else "provider_exception",
            error_type=type_name,
            code="transport_error" if retryable else "sdk_exception",
            retryable=retryable,
        )
    )


def raise_on_claude_failure(messages: list, *, model: str, operation: str) -> None:
    """Reject a failed native or kit result after accounting and before parsing."""
    post_terminal_failure = getattr(messages, "post_terminal_failure", False) is True
    for message in messages:
        if type(message).__name__ != "ResultMessage":
            continue
        subtype = getattr(message, "subtype", None)
        known = {
            "error_during_execution": ("provider_turn", "provider_unavailable", True),
            "error_max_turns": ("provider_turn", "claude_max_turns", False),
            "error_max_structured_output_retries": ("provider_response", "schema_validation_failed", False),
            "error_max_budget_usd": ("budget", "budget_denied", False),
        }
        details = known.get(subtype) if isinstance(subtype, str) else None
        if details is None and not getattr(message, "is_error", False):
            continue
        # The pinned SDK defines this field only for an error-bearing
        # "success" subtype; do not turn budget/schema failures into outages.
        status = (
            _safe_http_status(getattr(message, "api_error_status", None))
            if subtype == "success" and getattr(message, "is_error", False) else None
        )
        category, code, retryable = details or (
            "provider_turn", "claude_result_failed", status == 429 or (status is not None and status >= 500),
        )
        raise ProviderCallError(ProviderFailureEnvelope(
            provider="claude", model=model, operation=operation, category=category,
            error_type="claude_result_error", code=code, retryable=retryable,
            additional_detail_code=subtype if details is not None else None, http_status=status,
            post_terminal_failure=post_terminal_failure,
        ))

    # The kit also rejects assistant errors and invalid structured responses.
    # Retain only the SDK's fixed error tags, never the kit's free-form text.
    for message in messages:
        if type(message).__name__ != "AssistantMessage":
            continue
        native_error = getattr(message, "error", None)
        if not native_error:
            continue
        known_assistant_errors = {
            "authentication_failed", "billing_error", "rate_limit", "invalid_request", "server_error", "unknown",
        }
        tag = native_error if isinstance(native_error, str) and native_error in known_assistant_errors else None
        status = 429 if tag == "rate_limit" else 503 if tag == "server_error" else None
        raise ProviderCallError(ProviderFailureEnvelope(
            provider="claude", model=model, operation=operation, category="provider_turn",
            error_type="claude_assistant_error", code="unauthorized" if tag == "authentication_failed" else "claude_assistant_failed",
            retryable=status is not None, additional_detail_code=tag, http_status=status,
            post_terminal_failure=post_terminal_failure,
        ))

    if getattr(messages, "kit_succeeded", True) is False:
        structured = getattr(messages, "kit_structured", False)
        raise ProviderCallError(ProviderFailureEnvelope(
            provider="claude", model=model, operation=operation,
            category="provider_response" if structured else "provider_turn", error_type="claude_kit_error",
            code="schema_validation_failed" if structured else "claude_result_failed", retryable=False,
            post_terminal_failure=post_terminal_failure,
        ))

    if post_terminal_failure:
        raise ProviderCallError(ProviderFailureEnvelope(
            provider="claude", model=model, operation=operation, category="provider_cleanup",
            error_type="claude_post_terminal_failure", code="claude_post_terminal_failure", retryable=True,
            post_terminal_failure=True,
        ))


def codex_protocol_error(*, model: str, operation: str, code: str, retryable: bool) -> ProviderCallError:
    """Create an allowlisted error for an incomplete or malformed SDK lifecycle."""

    return ProviderCallError(
        ProviderFailureEnvelope(
            provider="openai",
            model=model,
            operation=operation,
            category="provider_protocol",
            error_type="codex_turn_protocol",
            code=code,
            retryable=retryable,
        )
    )


__all__ = [
    "ProviderCallError",
    "ProviderFailureEnvelope",
    "codex_protocol_error",
    "codex_turn_error",
    "provider_exception_error",
]
