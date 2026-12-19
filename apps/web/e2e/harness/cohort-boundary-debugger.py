"""Observe the owned worker at selected real cohort durability boundaries.

The debugger changes no application locals, decisions, returns or database
rows. Journeys can change a source before the real final currentness guard, or
restart the worker after a gateway receipt settles but before its checkpoint.
"""

import inspect
import json
import os
from pathlib import Path
import pdb
import signal
import sys
from time import sleep

import jobctrl
from jobctrl.app.preparation import PreparationService
from jobctrl.app.worker import main
from jobctrl.features.resumes.service import ResumesService

arm = Path(sys.argv[1])
paused = Path(sys.argv[2])
sys.argv = ["jobctrl.app.worker", *sys.argv[3:]]
root = Path(jobctrl.__file__).parent
guard_target = root / "app/preparation.py"
guard_matches = [index + 1 for index, line in enumerate(guard_target.read_text().splitlines())
                 if line.strip() == "return self.checkpoints.settle_search(context.run_id, failed,"]
if len(guard_matches) != 1:
    raise RuntimeError("The cohort final currentness guard is ambiguous")
receipt_target = root / "features/fit/cohort.py"
receipt_matches = [index + 1 for index, line in enumerate(receipt_target.read_text().splitlines())
                   if line.strip() == "self.service.store.complete_initial_cohort_call(self.operation_id, raw)"]
if len(receipt_matches) != 2:
    raise RuntimeError("The fresh cohort receipt checkpoint is ambiguous")
stage_boundaries = {}
for stage, boundary, marker in (
    ("compose", "compose-inputs-frozen", 'context.heartbeat({"jobId": job_id, "stage": stage})'),
    ("render", "render-inputs-frozen", 'context.heartbeat({"jobId": job_id, "stage": stage})'),
    ("compose", "compose-receipt", 'warning = (stage == "review"'),
    ("render", "render-receipt", 'warning = (stage == "review"'),
    ("requirements", "requirements-result", 'warning = (stage == "review"'),
    ("fit", "fit-result-saved", 'previous[stage] = self.checkpoints.step(context.run_id, job_id, stage)'),
):
    matches = [index + 1 for index, line in enumerate(guard_target.read_text().splitlines())
               if line.strip().startswith(marker)]
    if len(matches) != 1:
        raise RuntimeError("The per-job preparation checkpoint is ambiguous")
    stage_boundaries[(matches[0], stage)] = boundary
boundaries = {
    (str(guard_target), guard_matches[0]): "final-currentness-guard",
    (str(receipt_target), receipt_matches[-1]): "fit-receipt",
}
compose_target = root / "features/resumes/service.py"
compose_source, compose_start = inspect.getsourcelines(ResumesService.compose)
compose_matches = [index for index, line in enumerate(compose_source, compose_start)
                   if line.strip().startswith('return self.repository.create(state, event="ResumeComposed"')]
if len(compose_matches) != 1:
    raise RuntimeError("The early resume publication boundary is ambiguous")


render_code = ResumesService.render.__code__
render_lines = [index + 1 for index, line in enumerate(compose_target.read_text().splitlines())
                if 'event="ResumeRendered"' in line and "return self.repository.change(resume_id, expected_version, mutate" in line]
if len(render_lines) > 1:
    raise RuntimeError("The PDF publication boundary is ambiguous")

refresh_target = root / "features/resumes/wording_refresh.py"
refresh_code, refresh_line = None, None
if refresh_target.exists():
    from jobctrl.features.resumes.wording_refresh import WordingRefresh
    refresh_code = WordingRefresh.run.__code__
    refresh_line, = [index + 1 for index, line in enumerate(refresh_target.read_text().splitlines())
                     if line.strip().startswith("self.store.change(resume_id, state[")]


def pause_at(boundary, line, *, thread_only=False):
    arm.unlink()
    marker = paused.with_suffix(".next")
    marker.write_text(json.dumps({"pid": os.getpid(), "line": line, "boundary": boundary, "threadOnly": thread_only}))
    marker.replace(paused)
    if thread_only:
        # Release this checkpoint when the test removes the marker.
        while paused.exists():
            sleep(0.01)
    else:
        os.kill(os.getpid(), signal.SIGSTOP)


class CohortBoundary(pdb.Pdb):
    def user_line(self, frame):
        boundary = boundaries.get((frame.f_code.co_filename, frame.f_lineno))
        if boundary and arm.exists() and arm.read_text() == boundary:
            pause_at(boundary, frame.f_lineno)
        self.set_continue()


debugger = CohortBoundary(nosigint=True, readrc=False)
for target, line_number in boundaries:
    error = debugger.set_break(target, line_number)
    if error:
        raise RuntimeError(error)
def observe_stage(_code, line):
    if _code is render_code:
        if not render_lines or line != render_lines[0]:
            return
        boundary = "render-before-publication"
    elif _code is refresh_code:
        if line != refresh_line:
            return
        boundary = "wording-before-publication"
    elif _code is ResumesService.compose.__code__:
        if line != compose_matches[0]:
            return
        boundary = "compose-before-publication"
    else:
        boundary = stage_boundaries.get((line, sys._getframe(1).f_locals.get("stage")))
        if boundary is None:
            return
    if not arm.exists() or arm.read_text() != boundary:
        return
    pause_at(boundary, line, thread_only=boundary in {
        "compose-inputs-frozen", "compose-before-publication", "fit-result-saved",
        "wording-before-publication", "render-before-publication",
    })


# Per-job preparation runs on a DBOS execution thread, outside Pdb's trace.
monitor = sys.monitoring
tool = monitor.COVERAGE_ID
code = PreparationService._run_job.__code__
monitor.use_tool_id(tool, "jobctrl-preparation-checkpoint")
monitor.register_callback(tool, monitor.events.LINE, observe_stage)
monitor.set_local_events(tool, code, monitor.events.LINE)
monitor.set_local_events(tool, ResumesService.compose.__code__, monitor.events.LINE)
monitor.set_local_events(tool, render_code, monitor.events.LINE)
if refresh_code:
    monitor.set_local_events(tool, refresh_code, monitor.events.LINE)
try:
    debugger.runcall(main)
finally:
    monitor.set_local_events(tool, code, 0)
    monitor.set_local_events(tool, ResumesService.compose.__code__, 0)
    monitor.set_local_events(tool, render_code, 0)
    if refresh_code:
        monitor.set_local_events(tool, refresh_code, 0)
    monitor.free_tool_id(tool)
