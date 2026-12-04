"""Pause the owned worker at a model settlement or Fit assessment publication."""

import inspect
import json
import os
from pathlib import Path
import signal
import sys

from jobctrl.app.model import ModelGateway
from jobctrl.app.synthetic import synthetic_boundary
from jobctrl.app.worker import main
from jobctrl.features.fit.coverage import Coverage
from jobctrl.features.fit.service import FitService

arm = Path(sys.argv[1])
paused = Path(sys.argv[2])
sys.argv = ["jobctrl.app.worker", *sys.argv[3:]]
workspace = Path(sys.argv[sys.argv.index("--workspace") + 1]).resolve(strict=True)
if (synthetic_boundary(workspace) is None
        or arm.parent.resolve(strict=True) != workspace.parent
        or paused.parent.resolve(strict=True) != workspace.parent):
    raise RuntimeError("The model receipt debugger requires an owned synthetic workspace")
monitor = sys.monitoring
tool = monitor.DEBUGGER_ID


def observation_line(method, statement):
    source, first_line = inspect.getsourcelines(method)
    matches = [first_line + offset for offset, line in enumerate(source) if line.strip() == statement]
    if len(matches) != 1:
        raise RuntimeError(f"The observation line for {method.__qualname__} is ambiguous")
    return matches[0]


settled = ModelGateway.determine.__code__
assessed = FitService.assess_job.__code__
proposed = Coverage._request_wording.__code__
settled_line = observation_line(ModelGateway.determine, "return self._recorded_result(self.receipt(receipt_id))")
assessed_line = observation_line(FitService.assess_job, "qualifications = []")
proposed_line = observation_line(Coverage._request_wording, 'return {**proposal, "proposal_id": proposal_id, "achievement_id": achievement["achievement_id"],')


def pause_at_receipt(receipt_id):
    arm.unlink()
    paused.write_text(json.dumps({"pid": os.getpid(), "receiptId": receipt_id}))
    os.kill(os.getpid(), signal.SIGSTOP)


def observe(code, line):
    if ((code is settled and line != settled_line) or (code is assessed and line != assessed_line)
            or (code is proposed and line != proposed_line) or not arm.exists()):
        return
    target = arm.read_text()
    values = sys._getframe(1).f_locals
    if code is settled and values["operation"] == target:
        pause_at_receipt(values["receipt_id"])
    if code is assessed and target == "fit.assessments-published" and values.get("reassessment") and values["records"]:
        pause_at_receipt(values["records"][0]["determination_id"])
    if code is proposed and target == "fit.wording-proposal-published":
        pause_at_receipt(values["proposal_id"])


# Local LINE events observe the production method on DBOS's execution loop
# without tracing every import or skipping callbacks on other threads.
monitor.use_tool_id(tool, "jobctrl-model-receipt")
monitor.register_callback(tool, monitor.events.LINE, observe)
monitor.set_local_events(tool, settled, monitor.events.LINE)
monitor.set_local_events(tool, assessed, monitor.events.LINE)
monitor.set_local_events(tool, proposed, monitor.events.LINE)
try:
    main()
finally:
    monitor.set_local_events(tool, settled, 0)
    monitor.set_local_events(tool, assessed, 0)
    monitor.set_local_events(tool, proposed, 0)
    monitor.free_tool_id(tool)
