import { useId } from "react";
import type { ManualApplicationOutcomeRequest } from "@jobctrl/contracts";
import { useResumes } from "./client.js";

type SubmittedFile = NonNullable<ManualApplicationOutcomeRequest["submittedAttachment"]>;

export function SubmittedPdfPicker({ jobId, selected, onSelect }: {
  jobId: string; selected: SubmittedFile | null; onSelect: (file: SubmittedFile | null) => void;
}) {
  const id = useId();
  const resumes = useResumes(jobId);
  const files = (resumes.data ?? []).flatMap((resume) => resume.job_id !== jobId ? [] : resume.revisions.flatMap((revision) =>
    revision.renders.flatMap((render) => render.format === "pdf" && render.artifact_id && render.sha256 ? [{
      pin: { resumeId: resume.resume_id, revisionId: revision.revision_id, artifactId: render.artifact_id, sha256: render.sha256 },
      label: `${revision.mode === "baseline_copy" ? "Baseline" : "Tailored"} · revision ${revision.number} · PDF ${render.sha256.slice(0, 12)}`,
    }] : [])));
  return <div><label htmlFor={id}>Submitted résumé</label>
    <select id={id} value={selected?.artifactId ?? ""} onChange={(event) => onSelect(files.find((file) => file.pin.artifactId === event.target.value)?.pin ?? null)}>
      <option value="">Attachment unknown</option>
      {selected && !files.some(({ pin }) => pin.artifactId === selected.artifactId) ? <option value={selected.artifactId}>Selected PDF · {selected.sha256.slice(0, 12)}</option> : null}
      {files.map(({ pin, label }) => <option key={pin.artifactId} value={pin.artifactId}>{label}</option>)}
    </select>
  {resumes.error ? <p role="alert">Saved PDFs could not be loaded.</p> : null}</div>;
}
