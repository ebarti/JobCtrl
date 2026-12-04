"""Registered DBOS workflows. External effects run only in feature-owned steps."""

from __future__ import annotations

from contextlib import nullcontext
from datetime import datetime
import time
from typing import TYPE_CHECKING

from dbos import DBOS

from jobctrl.app.worker_identity import (
    ACTION_WORKFLOW, ASSESSMENT_ACTION, ASSESSMENT_WORKFLOW, READY_WORKFLOW, SCHEDULE_WORKFLOW, SEARCH_WORKFLOW, STOP_TOPIC,
)

if TYPE_CHECKING:
    import asyncio
    from collections.abc import Callable
    from jobctrl.app.actions import Application
    from jobctrl.app.worker_activity import WorkerActivity


class WorkerBinding:
    """A worker process hosts exactly one workspace, selected before DBOS launch."""

    application: Application
    registration: str
    stopping: Callable[[], bool]
    activity: WorkerActivity
    supplemental_wording_slot: asyncio.Semaphore


binding = WorkerBinding()


@DBOS.workflow(name=READY_WORKFLOW)
def worker_ready():
    return binding.registration


@DBOS.step(name="jobctrl.execute.v1", preemptible=True)
async def action_step(run_id: str):
    # Already-enrolled assessments retain the original one-step workflow.
    is_legacy_assessment = binding.application.action_run(run_id)["action"] == ASSESSMENT_ACTION
    async with binding.activity.hold("assessment" if is_legacy_assessment else "action"):
        return await binding.application.execute_turn(run_id, DBOS.workflow_id, search=False, stopping=binding.stopping)


@DBOS.workflow(name=ACTION_WORKFLOW)
async def run_action(run_id: str):
    await action_step(run_id)
    return run_id


@DBOS.step(name="jobctrl.assessment.turn.v1", preemptible=True)
async def assessment_step(run_id: str):
    preparation = binding.application.services["preparation"]
    supplemental = preparation.is_supplemental_wording(run_id)
    wording_capacity = binding.supplemental_wording_slot if supplemental else nullcontext()
    async with wording_capacity:
        if supplemental:
            await preparation.wait_for_supplemental_wording(run_id, binding.stopping)
        async with binding.activity.hold("assessment"):
            return await binding.application.execute_turn(run_id, DBOS.workflow_id, search=False, assessment=True, stopping=binding.stopping)


@DBOS.workflow(name=ASSESSMENT_WORKFLOW)
async def run_assessment(run_id: str):
    while True:
        turn = await assessment_step(run_id)
        if turn["done"]:
            return run_id
        # A nonpositive sleep would skip its DBOS checkpoint, shifting step
        # identities if the deadline passed while the worker was offline.
        await DBOS.sleep_async(max(0.001, turn["wakeAt"] - time.time()))


@DBOS.step(name="jobctrl.search.turn.v1", preemptible=True)
async def search_step(run_id: str):
    return await binding.application.execute_turn(run_id, DBOS.workflow_id, search=True, stopping=binding.stopping,
                                                  source_activity=binding.activity.source, source_transport=binding.activity.source_transport,
                                                  model_activity=lambda: binding.activity.hold("assessment"))


@DBOS.workflow(name=SEARCH_WORKFLOW)
async def run_search(run_id: str):
    while True:
        turn = await search_step(run_id)
        if turn["done"]:
            return run_id
        wake_at = turn.get("wakeAt", 0.0)
        if wake_at or turn.get("waitSeconds", 0) > 0:
            # Replay the same interruptible receive even when overdue. For older
            # turns DBOS reuses its recorded timer, or rechecks the board immediately.
            await DBOS.recv_async(topic=STOP_TOPIC, timeout_seconds=max(0.0, wake_at - time.time()))


@DBOS.step(name="jobctrl.schedule.admit.v1")
def schedule_step(timestamp, context):
    from jobctrl.app.scheduling import admit_tick
    return admit_tick(binding.application, timestamp, context, DBOS.workflow_id)


@DBOS.workflow(name=SCHEDULE_WORKFLOW)
def scheduled_action(timestamp: datetime, context: dict):
    return schedule_step(timestamp, context)
