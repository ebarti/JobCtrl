"""Opt-in admission waiting for an already owned, cancellable action."""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable, Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from typing import TypeVar

from .errors import AppError

_Admission = TypeVar("_Admission")


class ModelCapacityBusy(AppError):
    """Another call holds capacity. No provider receipt has been allocated."""


class _RetryWithFreshInputs(Exception):
    def __init__(self, busy: ModelCapacityBusy):
        self.code = busy.code
        super().__init__(busy.code)


class ScoringAdmission:
    """Keep waiting scoring calls in order within one worker's gateway."""

    def __init__(self):
        self._waiters: dict[_ScoringTurn, None] = {}

    def busy(self, lane_busy: bool) -> bool:
        turn = _scoring_turn.get()
        if turn is None:
            return lane_busy
        if lane_busy or (self._waiters and next(iter(self._waiters)) is not turn):
            self._defer(turn)
            return True
        return False

    def retain_weekly_wait(self, lane_busy: bool) -> None:
        turn = _scoring_turn.get()
        if turn is not None and (lane_busy or turn.queued_at is self):
            self._defer(turn)

    def _defer(self, turn: _ScoringTurn) -> None:
        self._waiters[turn] = None
        turn.queued_at = self
        turn.deferred_this_attempt = True


class _ScoringTurn:
    def __init__(self):
        self.queued_at: ScoringAdmission | None = None
        self.deferred_this_attempt = False

    def release(self) -> None:
        if self.queued_at is not None:
            self.queued_at._waiters.pop(self, None)
            self.queued_at = None

    async def attempt(self, admit: Callable[[], Awaitable[_Admission]]) -> _Admission:
        token = _scoring_turn.set(self)
        keep_turn = False
        self.deferred_this_attempt = False
        try:
            return await admit()
        except ModelCapacityBusy:
            keep_turn = self.deferred_this_attempt
            raise
        finally:
            if not keep_turn:
                self.release()
            _scoring_turn.reset(token)


@dataclass(frozen=True)
class _CapacityWait:
    cancelled: Callable[[], bool]
    on_wait: Callable[[str], None] | None
    lane: str | None
    fresh_input_turn: _ScoringTurn | None = None


_waiting: ContextVar[_CapacityWait | None] = ContextVar("model_capacity_wait", default=None)
_scoring_turn: ContextVar[_ScoringTurn | None] = ContextVar("scoring_admission_turn", default=None)


@contextmanager
def wait_for_model_capacity(cancelled: Callable[[], bool], *, on_wait: Callable[[str], None] | None = None,
                            lane: str | None = None) -> Iterator[None]:
    token = _waiting.set(_CapacityWait(cancelled, on_wait, lane))
    try:
        yield
    finally:
        _waiting.reset(token)


def check_model_admission_cancelled(lane: str) -> None:
    policy = _waiting.get()
    if policy is not None and policy.lane in {None, lane} and policy.cancelled():
        raise asyncio.CancelledError()


async def admit_model_call(lane: str, admit: Callable[[], Awaitable[_Admission]]) -> _Admission:
    policy = _waiting.get()
    if policy is None or policy.lane is not None and policy.lane != lane:
        return await admit()
    turn = policy.fresh_input_turn or _ScoringTurn()

    async def attempt():
        return await turn.attempt(admit) if lane == "scoring" else await admit()

    if policy.fresh_input_turn is not None:
        try:
            return await attempt()
        except ModelCapacityBusy as busy:
            raise _RetryWithFreshInputs(busy) from None
    try:
        return await _wait_for_capacity(policy, attempt, ModelCapacityBusy)
    finally:
        turn.release()


async def retry_with_fresh_model_inputs(lane: str, operation: Callable[[], Awaitable[_Admission]],
                                        cancelled: Callable[[], bool], *, on_wait: Callable[[str], None] | None) -> _Admission:
    """Re-read the owning state after a pre-admission refusal in the selected lane."""
    turn = _ScoringTurn()
    policy = _CapacityWait(cancelled, on_wait, lane, fresh_input_turn=turn)
    token = _waiting.set(policy)
    try:
        return await _wait_for_capacity(policy, operation, _RetryWithFreshInputs)
    finally:
        turn.release()
        _waiting.reset(token)


async def retry_model_admission_outside_coordination(
        lane: str, operation: Callable[[], Awaitable[_Admission]],
) -> _Admission:
    """Keep the admission turn, but unwind the caller's lock before sleeping."""
    policy = _waiting.get()
    if policy is None or policy.lane not in {None, lane} or policy.fresh_input_turn is not None:
        return await operation()
    return await retry_with_fresh_model_inputs(lane, operation, policy.cancelled, on_wait=policy.on_wait)


async def _wait_for_capacity(policy, attempt, capacity_error):
    last_reason = None
    while not policy.cancelled():
        try:
            return await attempt()
        except capacity_error as busy:
            if policy.on_wait is not None and last_reason != busy.code:
                policy.on_wait(busy.code)
            last_reason = busy.code
        await asyncio.sleep(1)
    raise asyncio.CancelledError()
