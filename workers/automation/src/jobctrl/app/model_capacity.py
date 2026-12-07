"""Opt-in admission waiting for an already owned, cancellable action."""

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


@dataclass(frozen=True)
class _CapacityWait:
    cancelled: Callable[[], bool]
    on_wait: Callable[[str], None] | None
    lane: str | None
    refresh_inputs: bool = False


_waiting: ContextVar[_CapacityWait | None] = ContextVar("model_capacity_wait", default=None)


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
    if policy.refresh_inputs:
        try:
            return await admit()
        except ModelCapacityBusy as busy:
            raise _RetryWithFreshInputs(busy) from None
    return await _wait_for_capacity(policy, admit, ModelCapacityBusy)


async def retry_with_fresh_model_inputs(lane: str, operation: Callable[[], Awaitable[_Admission]],
                                        cancelled: Callable[[], bool], *, on_wait: Callable[[str], None]) -> _Admission:
    """Re-read the owning state after a pre-admission refusal in the selected lane."""
    policy = _CapacityWait(cancelled, on_wait, lane, refresh_inputs=True)
    token = _waiting.set(policy)
    try:
        return await _wait_for_capacity(policy, operation, _RetryWithFreshInputs)
    finally:
        _waiting.reset(token)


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
