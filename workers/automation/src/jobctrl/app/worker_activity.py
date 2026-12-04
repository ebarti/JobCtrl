"""Shared worker slots for DBOS steps and synchronous board transports."""

import asyncio
from collections import deque
from collections.abc import Callable
from concurrent.futures import Future
from contextlib import asynccontextmanager, contextmanager
from threading import Lock
from typing import Literal

Activity = Literal["source", "action", "assessment"]


class WorkerActivity:
    def __init__(self, slots: int):
        self._available = slots
        self._source_active = False
        self._lock = Lock()
        self._waiting: dict[Activity, deque[Future[None]]] = {
            "source": deque(), "action": deque(), "assessment": deque(),
        }

    def _grant(self):
        # Called with the lock held. Each group is FIFO and runnable source
        # requests and ordinary actions precede the backlog of assessments.
        for activity, queue in self._waiting.items():
            while queue and self._available:
                if activity == "source":
                    if self._source_active:
                        break
                    self._source_active = True
                self._available -= 1
                queue.popleft().set_result(None)

    @contextmanager
    def _ticket(self, activity: Activity):
        ticket: Future[None] = Future()
        with self._lock:
            self._waiting[activity].append(ticket)
            self._grant()
        try:
            yield ticket
        finally:
            with self._lock:
                if ticket.done():
                    # Includes cancellation after grant but before resumption.
                    self._available += 1
                    if activity == "source":
                        self._source_active = False
                else:
                    self._waiting[activity].remove(ticket)
                    ticket.cancel()
                self._grant()

    @asynccontextmanager
    async def hold(self, activity: Activity):
        with self._ticket(activity) as ticket:
            # Cancellation withdraws the ticket under the same lock as grant.
            await asyncio.shield(asyncio.wrap_future(ticket))
            yield

    def source(self):
        return self.hold("source")

    @contextmanager
    def source_transport(self, cancelled: Callable[[], bool]):
        """JobStreaming calls this on its transport thread for one HTTP request."""
        with self._ticket("source") as ticket:
            while not cancelled():
                try:
                    ticket.result(timeout=0.5)
                except TimeoutError:
                    continue
                yield True
                return
            yield False
