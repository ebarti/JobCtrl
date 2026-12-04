import { JobCtrlApiError } from "@jobctrl/api-client";
import type { ApplicationOutcome, ManualApplicationOutcomeRequest } from "@jobctrl/contracts";
import { hashBytes } from "./digest.js";
import type { DemoWorkspaceSnapshot } from "./workspace/contracts.js";
import type { DemoWorkspaceRepository } from "./workspace/DemoWorkspaceRepository.js";

type Pin = NonNullable<ManualApplicationOutcomeRequest["submittedAttachment"]>;

function renderFor(snapshot: DemoWorkspaceSnapshot, jobId: string, pin: Pin) {
  const resume = snapshot.state.features?.resumes?.[pin.resumeId];
  const revision = resume?.revisions.find((item) => item.revision_id === pin.revisionId);
  const render = revision?.renders.find((item) => item.artifact_id === pin.artifactId);
  if (resume?.job_id !== jobId || render?.format !== "pdf" || render.sha256 !== pin.sha256) {
    throw new JobCtrlApiError(409, "Conflict", "The selected PDF does not match this job and résumé revision.");
  }
  return render;
}

export function demoSubmittedAttachment(snapshot: DemoWorkspaceSnapshot, jobId: string, body: ManualApplicationOutcomeRequest): Pick<ApplicationOutcome, "submittedAttachment"> {
  if (body.kind !== "applied_confirmation") return {};
  if (!body.submittedAttachment) return { submittedAttachment: { status: "unknown" } };
  renderFor(snapshot, jobId, body.submittedAttachment);
  return { submittedAttachment: { status: "known", ...body.submittedAttachment } };
}

export async function verifyDemoSubmittedAttachment(workspace: DemoWorkspaceRepository, snapshot: DemoWorkspaceSnapshot, jobId: string, body: ManualApplicationOutcomeRequest) {
  if (!body.submittedAttachment) return;
  const render = renderFor(snapshot, jobId, body.submittedAttachment);
  const blob = typeof render.blob_id === "string" ? await workspace.blob(render.blob_id) : null;
  if (!blob || await hashBytes(await blob.arrayBuffer()) !== body.submittedAttachment.sha256) {
    throw new JobCtrlApiError(409, "Conflict", "The selected PDF bytes could not be verified.");
  }
}
