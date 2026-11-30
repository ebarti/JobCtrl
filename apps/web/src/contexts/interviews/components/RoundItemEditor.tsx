import type { InterviewCatalog } from "@jobctrl/contracts";
import { Input } from "../../../shared/ui/input.js";
import { Textarea } from "../../../shared/ui/textarea.js";
import { PracticeSelect } from "./PracticeSelect.js";
import type { ItemDraft } from "../rounds.js";

export function RoundItemEditor({ item, catalog, choices, onChange, onEvidence }: {
  item: ItemDraft; catalog: InterviewCatalog; choices: readonly { evidenceId: string; excerpt: string }[];
  onChange: (patch: Partial<ItemDraft>) => void; onEvidence: (ids: string[]) => void;
}) {
  const supplied = item.origin !== "practice_set" && item.origin !== "catalog";
  return <fieldset className="grid gap-3"><legend data-typography="component-title">Question details</legend>
    <label>Source number or label<Input value={item.label} onChange={(e) => onChange({ label: e.target.value })} /></label>
    <label>Question wording<Textarea value={item.prompt} onChange={(e) => onChange({
      prompt: e.target.value, origin: supplied ? item.origin : "authored", practiceSource: null, cardId: null, evidenceIds: [],
    })} /></label>
    <PracticeSelect label="Question direction" value={item.direction}
      options={[{ value: "to_candidate", label: "For the candidate" }, { value: "candidate_to_panel", label: "To ask the panel" }]}
      onChange={(direction) => onChange({ direction: direction as ItemDraft["direction"], ...(supplied ? {} : { origin: "authored", practiceSource: null }) })} />
    {supplied ? <PracticeSelect label="Question source" value={item.origin} options={[
      { value: "authored", label: "Practice question" }, { value: "recruiter", label: "Employer or recruiter" },
      { value: "recollection", label: "My recollection" }, { value: "transcript", label: "Supplied transcript" },
    ]} onChange={(value) => onChange({ origin: value as ItemDraft["origin"] })} /> : <p className="muted">Source · {item.practiceSource ? `${item.practiceSource.setId} ${item.practiceSource.sourceKey} · ${item.practiceSource.edition}` : `Catalog card ${item.cardId}`}</p>}
    <label>Follow-ups, one per line<Textarea defaultValue={item.probes.join("\n")} onBlur={(e) => {
      const probes = e.target.value.split("\n").filter((line) => line.trim());
      if (probes.join("\n") !== item.probes.join("\n")) onChange({ probes, ...(item.origin === "practice_set" ? { origin: "authored", practiceSource: null } : {}) });
    }} /></label>
    <PracticeSelect label="Linked preparation card" value={item.cardId ?? ""} options={[
      { value: "", label: "No linked card" }, ...catalog.questions.map((card) => ({ value: card.id, label: `${card.id} · ${card.title}` })),
    ]} onChange={(value) => onChange({ cardId: value || null, ...(item.origin === "catalog" ? { origin: "authored" } : {}) })} />
    <label>Answer cue<Textarea value={item.cue} onChange={(e) => onChange({ cue: e.target.value })} /></label>
    <label>Situation title<Input value={item.situation} onChange={(e) => onChange({ situation: e.target.value })} /></label>
    <details><summary>Selected achievement evidence ({item.evidenceIds.length})</summary>
      {choices.map((choice) => <label className="flex items-baseline gap-2" key={choice.evidenceId}>
        <input type="checkbox" checked={item.evidenceIds.includes(choice.evidenceId)}
          disabled={!item.evidenceIds.includes(choice.evidenceId) && item.evidenceIds.length >= 8}
          onChange={(e) => onEvidence(e.target.checked ? [...item.evidenceIds, choice.evidenceId] : item.evidenceIds.filter((id) => id !== choice.evidenceId))} />{choice.excerpt}</label>)}
      {!choices.length ? <p>No confirmed achievements available for selection.</p> : null}
      {item.evidenceIds.some((id) => !choices.some((choice) => choice.evidenceId === id)) ? <button type="button" onClick={() => onEvidence([])}>Clear historical evidence selection</button> : null}
    </details>
  </fieldset>;
}
