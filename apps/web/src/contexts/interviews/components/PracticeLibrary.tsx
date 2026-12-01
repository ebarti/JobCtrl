import { useState } from "react";
import { Button } from "../../../shared/ui/button.js";
import { MarkdownDocument } from "../../../shared/ui/MarkdownDocument.js";
import { PracticeSelect } from "./PracticeSelect.js";
import { usePracticePlaybook, usePracticeSet, usePracticeSets } from "../practice.js";

export function PracticeLibrary() {
  const [open, setOpen] = useState(false);
  return <details className="card full" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>Browse practice sets</summary>
    {open ? <PracticeSetBrowser /> : null}
  </details>;
}

function PracticeSetBrowser() {
  const index = usePracticeSets();
  const [selected, setSelected] = useState("");
  const detail = usePracticeSet(selected);
  return <section className="grid gap-3" aria-label="Practice sets">
    <PracticeSelect label="Practice set" value={selected} placeholder="Choose a set" onChange={setSelected}
      options={(index.data?.sets ?? []).map((set) => ({ value: set.id, label: `${set.title} (${set.count})` }))} />
    {index.isPending ? <p role="status">Loading practice sets…</p> : null}
    {index.error || detail.error ? <div role="alert">Practice sets could not be loaded. <Button type="button" variant="outline"
      onClick={() => void (index.error ? index.refetch() : detail.refetch())}>Retry practice sets</Button></div> : null}
    {selected && detail.isPending ? <p role="status">Loading questions…</p> : null}
    {detail.data ? <>
      <p className="muted">{detail.data.set.direction === "candidate_to_panel" ? "Questions to ask the panel" : "Questions for the candidate"} · {detail.data.set.origin.replaceAll("_", " ")} · Edition {detail.data.edition}</p>
      <p>{detail.data.set.instructions}</p>
      <ol className="grid gap-3" aria-label="Practice set questions">{detail.data.set.questions.map((item) => <li key={item.sourceKey}>
        <strong>{detail.data.set.id} {item.sourceKey}</strong> {item.prompt}
        {item.probes.length ? <details><summary>Follow-ups ({item.probes.length})</summary><ul>{item.probes.map((probe, i) => <li key={i}>{probe}</li>)}</ul></details> : null}
      </li>)}</ol>
    </> : null}
  </section>;
}

export function PracticePlaybook() {
  const [open, setOpen] = useState(false);
  return <details className="card full" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>Preparation playbook</summary>
    {open ? <PlaybookReader /> : null}
  </details>;
}

function PlaybookReader() {
  const { data, isPending, error, refetch } = usePracticePlaybook();
  const [selected, setSelected] = useState("");
  if (isPending) return <p role="status">Loading the playbook…</p>;
  if (error || !data) return <p role="alert">The playbook could not be loaded. <Button type="button" variant="outline" onClick={() => void refetch()}>Retry playbook</Button></p>;
  const section = data.sections.find((entry) => entry.title === selected) ?? data.sections[0]!;
  return <section className="mt-3 grid max-w-prose gap-3" aria-label="Preparation methods">
    <p>{data.introduction}</p>
    <PracticeSelect label="Playbook section" value={section.title} onChange={setSelected}
      options={data.sections.map(({ title }) => ({ value: title, label: title }))} />
    <MarkdownDocument text={section.body} />
  </section>;
}
