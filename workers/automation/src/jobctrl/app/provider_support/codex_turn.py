"""Application-owned Codex turn collection that retains safe failure fields."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
from typing import Any, Callable

from jobctrl.app.provider_support.errors import (
    codex_protocol_error,
    codex_turn_error,
)


@dataclass(frozen=True)
class CodexTurnOutcome:
    final_response: str
    input_tokens: int | None
    output_tokens: int | None


def _optional_int(value: object) -> int | None:
    if value is None or isinstance(value, bool) or not isinstance(value, (int, str)):
        return None
    try:
        count = int(value)
        return count if count >= 0 else None
    except (TypeError, ValueError):
        return None


def _usage_from(value: object) -> tuple[int | None, int | None]:
    total = getattr(value, "total", value)
    return _optional_int(getattr(total, "input_tokens", None)), _optional_int(
        getattr(total, "output_tokens", None)
    )


def _usage_details_from(value: object) -> tuple[int | None, int | None]:
    total = getattr(value, "total", value)
    def count(name):
        value = getattr(total, name, None)
        return value if type(value) is int and value >= 0 else None
    return count("cached_input_tokens"), count("reasoning_output_tokens")


def _record_observed_usage(value, record_usage, record_usage_details, *, counts=None, unresolved_reports=None):
    # Diagnostics must not prevent accounting, including on cancellation.
    errors = []
    for is_usage, callback, values in (
        (True, record_usage if value is not None else None, counts if counts is not None else _usage_from(value)),
        (False, record_usage_details, _usage_details_from(value)),
    ):
        if callback is not None:
            try:
                if is_usage and unresolved_reports is not None:
                    callback(*values, unresolved_usage=unresolved_reports)
                else:
                    callback(*values)
            except BaseException as exc:
                errors.append(exc)
    if errors:
        if len(errors) > 1:
            errors[0].add_note("Recording Codex usage details also failed.")
        raise errors[0]


def _status_value(turn: object) -> str:
    status = getattr(turn, "status", None)
    return str(getattr(status, "value", status) or "")


def _final_response(items: list[object]) -> str | None:
    fallback: str | None = None
    for item in reversed(items):
        value = getattr(item, "root", item)
        text = getattr(value, "text", None)
        if not isinstance(text, str) or not text:
            continue
        phase = getattr(value, "phase", None)
        phase_value = str(getattr(phase, "value", phase) or "")
        if phase_value == "final_answer":
            return text
        if not phase_value and fallback is None:
            fallback = text
    return fallback


def _outcome_from_result(
    *,
    result: object,
    model: str,
    operation: str,
    record_usage: Callable[[int | None, int | None], None] | None,
    record_usage_details: Callable[[int | None, int | None], None] | None,
) -> CodexTurnOutcome:
    usage = getattr(result, "usage", None)
    input_tokens, output_tokens = _usage_from(usage)
    _record_observed_usage(usage, record_usage, record_usage_details)
    status = _status_value(result)
    if status != "completed":
        raise codex_turn_error(model=model, operation=operation, error=getattr(result, "error", None), turn_status=status)
    final_response = getattr(result, "final_response", None)
    if not isinstance(final_response, str) or not final_response:
        raise codex_protocol_error(
            model=model,
            operation=operation,
            code="final_response_missing",
            retryable=True,
        )
    return CodexTurnOutcome(final_response, input_tokens, output_tokens)


async def run_codex_turn(
    thread: Any,
    prompt: str,
    *,
    model: str,
    operation: str,
    run_kwargs: dict[str, Any],
    record_usage: Callable[[int | None, int | None], None] | None = None,
    record_usage_details: Callable[[int | None, int | None], None] | None = None,
    before_turn: Callable[[], None] | None = None,
    record_turn: Callable[[str, str], None] | None = None,
    record_estimate: Callable[[int], None] | None = None,
) -> CodexTurnOutcome:
    """Collect a Codex turn without the SDK's lossy ``thread.run()`` wrapper.

    ``openai_codex`` raises a ``RuntimeError`` from ``thread.run()`` for a
    failed turn, which loses the structured ``TurnError`` object.  Consuming the
    public turn stream preserves that object while keeping provider internals
    outside persistence and telemetry.  The ``run`` fallback supports existing
    lightweight test doubles and older SDK shims.
    """

    if before_turn is not None:
        before_turn()
    turn_method = getattr(thread, "turn", None)
    if not callable(turn_method):
        result = await thread.run(prompt, **run_kwargs)
        return _outcome_from_result(
            result=result,
            model=model,
            operation=operation,
            record_usage=record_usage,
            record_usage_details=record_usage_details,
        )

    handle = await turn_method(prompt, **run_kwargs)
    stream = handle.stream()
    completed_turn: object | None = None
    reported_error: object | None = None
    items: list[object] = []
    usage: object | None = None
    latest_counts: tuple[int | None, int | None] | None = None
    last_observed: list[tuple[int | None, int | None] | None] = [None, None]
    stream_error: BaseException | None = None
    try:
        if record_turn is not None:
            record_turn(handle.thread_id, handle.id)
        async for event in stream:
            payload = getattr(event, "payload", None)
            event_turn_id = getattr(payload, "turn_id", None)
            if event_turn_id == getattr(handle, "id", None):
                item = getattr(payload, "item", None)
                if item is not None:
                    items.append(item)
                token_usage = getattr(payload, "token_usage", None)
                if token_usage is not None:
                    usage = token_usage
                    latest_counts = _usage_from(token_usage)
                    for index, value in enumerate(latest_counts):
                        if value is not None:
                            last_observed[index] = latest_counts
            method = getattr(event, "method", None)
            if getattr(payload, "thread_id", None) != handle.thread_id:
                continue
            if (method == "error" and event_turn_id == handle.id and getattr(payload, "will_retry", None) is False):
                reported_error = getattr(payload, "error", None)
            if method == "turn/completed":
                turn = getattr(payload, "turn", None)
                if getattr(turn, "id", None) == handle.id:
                    completed_turn = turn
    except BaseException as exc:
        stream_error = exc
        if isinstance(exc, asyncio.CancelledError) and before_turn is not None:
            try:
                async with asyncio.timeout(5):
                    await handle.interrupt()
            except (Exception, asyncio.CancelledError):
                pass

    close_error: BaseException | None = None
    try:
        await stream.aclose()
    except BaseException as exc:
        close_error = exc

    input_tokens, output_tokens = latest_counts if latest_counts is not None else _usage_from(usage)
    usage_error: BaseException | None = None
    if usage is not None:
        try:
            reports = None
            if input_tokens is None or output_tokens is None:
                snapshots = []
                for values in (*last_observed, (input_tokens, output_tokens)):
                    if values is not None and values not in snapshots:
                        snapshots.append(values)
                reports = [{"input_tokens": values[0], "output_tokens": values[1]} for values in snapshots]
            _record_observed_usage(usage, record_usage, record_usage_details,
                                   counts=(input_tokens, output_tokens), unresolved_reports=reports)
        except BaseException as exc:
            usage_error = exc

    if record_estimate is not None and (stream_error is not None or completed_turn is not None):
        from jobctrl.app.codex_subscription import thread_credit_estimate

        estimate = await thread_credit_estimate(handle._codex, handle.thread_id)
        if estimate is not None:
            record_estimate(estimate)

    if stream_error is not None:
        if close_error is not None:
            stream_error.add_note("The Codex turn stream also failed while closing.")
        if usage_error is not None:
            stream_error.add_note("Persisting observed Codex usage also failed.")
        raise stream_error
    if close_error is not None:
        if usage_error is not None:
            close_error.add_note("Persisting observed Codex usage also failed.")
        raise close_error
    if usage_error is not None:
        raise usage_error

    if completed_turn is None:
        raise codex_protocol_error(
            model=model,
            operation=operation,
            code="turn_completed_missing",
            retryable=True,
        )
    status = _status_value(completed_turn)
    if status != "completed":
        raise codex_turn_error(
            model=model,
            operation=operation,
            error=getattr(completed_turn, "error", None),
            turn_status=status,
            reported_error=reported_error,
            matched_terminal_turn=True,
        )
    final_response = _final_response(items)
    if not final_response:
        raise codex_protocol_error(
            model=model,
            operation=operation,
            code="final_response_missing",
            retryable=True,
        )
    return CodexTurnOutcome(final_response, input_tokens, output_tokens)


__all__ = ["CodexTurnOutcome", "run_codex_turn"]
