import { useState } from "react";
import { Button } from "../../../shared/ui/button.js";
import { usePorts } from "../../../shared/providers/PortsProvider.js";
import { useInterviewSelectionDraft } from "../hooks/useInterviewSelectionDraft.js";
import { useInterviewEvidenceChoices } from "../hooks/useInterviewQueries.js";
import type { SavedRound } from "../rounds.js";
import { PracticeSelect } from "./PracticeSelect.js";

export function RoundSheets({ round }: { round: SavedRound }) {
  const [view, setView] = useState("questions");
  const [chosen, setChosen] = useState<string[]>([]);
  const [notice, setNotice] = useState("");
  const { blobDownload } = usePorts();
  const selection = useInterviewSelectionDraft(round.jobId);
  const evidence = useInterviewEvidenceChoices(round.jobId);
  const groups = new Map<string, typeof round.items>();
  for (const item of round.items) {
    const name = view === "situations" ? item.situation || "Without a situation title"
      : view === "questions" ? "Questions in source order" : item.direction === "candidate_to_panel" ? "Questions to ask the panel" : "Questions for the candidate";
    const group = groups.get(name) ?? []; group.push(item); groups.set(name, group);
  }
  function download() {
    const lines = [round.title, `Revision ${round.revision}`, round.audience, round.language, round.criteria, round.briefSource];
    for (const [title, items] of groups) {
      lines.push("", title);
      for (const item of items) {
        lines.push(view === "situations" ? item.prompt : `${item.label}  ${item.prompt}`, item.cue);
        lines.push(...item.evidence.map((ref) => `• ${ref.excerpt}`));
        if (view === "questions") lines.push(...item.probes.map((probe) => `  Follow-up · ${probe}`));
      }
    }
    blobDownload.save(new Blob([lines.join("\n")], { type: "text/plain;charset=utf-8" }), `interview-round-r${round.revision}.txt`);
  }
  function prepare() {
    const items = round.items.filter((item) => chosen.includes(item.itemId));
    const ids = items.flatMap((item) => item.cardId ? [item.cardId] : []);
    if (new Set(ids).size !== ids.length) { setNotice("Choose one question per linked catalog card for this generation."); return; }
    if (items.some((item) => item.evidence.some((ref) => !evidence.choices.some((choice) => choice.evidenceId === ref.sourceId && choice.sourceRevision === ref.sourceRevision)))) {
      setNotice("An evidence selection belongs to an older profile. Review the evidence in preparation before generating.");
      return;
    }
    selection.update({ selectedQuestionIds: ids, evidenceSelections: Object.fromEntries(items.map((item) => [item.cardId!, item.evidenceIds])),
      evidenceProfileVersion: evidence.profileVersion, knownCriteria: round.criteria,
      selectionReason: `Workbook “${round.title}”, revision ${round.revision}` });
    setNotice(`${ids.length} linked cards selected. Review them in Prepare selected questions before generating.`);
  }
  return <section className="grid gap-3" aria-label="Saved workbook">
    <header><h3 data-typography="component-title">{round.title}</h3><p className="muted">{[round.audience, round.language,
      round.durationMinutes ? `${round.durationMinutes} min` : "", `Revision ${round.revision}`].filter(Boolean).join(" · ")}</p></header>
    {round.criteria ? <p><strong>Confirmed criteria</strong> {round.criteria}</p> : null}
    {round.briefSource ? <p><strong>Brief source</strong> {round.briefSource}</p> : null}
    <PracticeSelect label="Workbook view" value={view} onChange={setView} options={[
      { value: "questions", label: "Ordered questions" }, { value: "cues", label: "Answer cues" }, { value: "situations", label: "Situations and examples" },
    ]} />
    <Button type="button" size="sm" variant="outline" className="justify-self-start" onClick={download}>Download this sheet</Button>
    {[...groups].map(([name, items]) => <section key={name}><h4>{name}</h4>
      <ul className="grid gap-3">{items.map((item) => <li key={item.itemId}>
        <p>{view === "situations" ? null : <strong>{item.label} </strong>}{item.prompt}</p>
        {item.cue ? <p>{item.cue}</p> : null}
        {item.evidence.map((ref) => <p className="muted" key={ref.sourceId}>{ref.excerpt} · Profile v{ref.profileVersion}, source r{ref.sourceRevision}</p>)}
        {view === "questions" ? <><small>{item.direction === "candidate_to_panel" ? "To ask the panel" : "For the candidate"} · {item.origin.replaceAll("_", " ")}{item.practiceSource ? ` · ${item.practiceSource.setId} ${item.practiceSource.sourceKey} · ${item.practiceSource.edition}` : ""}{item.cardId ? ` · ${item.cardId}` : ""}</small>
          {item.probes.length ? <details><summary>Question follow-ups</summary><ol>{item.probes.map((probe, i) => <li key={i}>{probe}</li>)}</ol></details> : null}</> : null}
      </li>)}</ul></section>)}
    {round.items.some((item) => item.cardId) ? <details><summary>Use linked cards in preparation</summary>
      <fieldset className="grid gap-2"><legend>Select up to 16 linked questions</legend>{round.items.filter((item) => item.cardId).map((item) =>
        <label key={item.itemId}><input type="checkbox" checked={chosen.includes(item.itemId)} disabled={!chosen.includes(item.itemId) && chosen.length >= 16}
          onChange={(e) => setChosen(e.target.checked ? [...chosen, item.itemId] : chosen.filter((id) => id !== item.itemId))} /> {item.cardId} · {item.prompt}</label>)}</fieldset>
      <Button type="button" variant="outline" disabled={!chosen.length || evidence.isPending || Boolean(evidence.error)} onClick={prepare}>Use selected cards</Button>
      {notice ? <p role="status">{notice}</p> : null}
    </details> : null}
  </section>;
}
