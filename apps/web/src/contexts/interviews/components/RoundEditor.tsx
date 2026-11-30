import type { InterviewCatalog } from "@jobctrl/contracts";
import { useForm } from "@tanstack/react-form";
import { useState } from "react";
import { Button } from "../../../shared/ui/button.js";
import { FieldGroup } from "../../../shared/ui/field.js";
import { Input } from "../../../shared/ui/input.js";
import { Textarea } from "../../../shared/ui/textarea.js";
import { usePorts } from "../../../shared/providers/PortsProvider.js";
import { useInterviewEvidenceChoices } from "../hooks/useInterviewQueries.js";
import { usePracticeSet, usePracticeSets } from "../practice.js";
import { newItem, RoundDraftSchema, useSaveRound, type ItemDraft, type RoundDraft } from "../rounds.js";
import { useRoundEditors, type RoundEditorDraft } from "../stores/round-drafts.js";
import { PracticeSelect } from "./PracticeSelect.js";
import { RoundItemEditor } from "./RoundItemEditor.js";

export function RoundEditor({ job, draftKey, draft, catalog, onSaved, onClose }: {
  job: string; draftKey: string; draft: RoundEditorDraft; catalog: InterviewCatalog;
  onSaved: (id: string) => void; onClose: () => void;
}) {
  const [initial] = useState(draft);
  const { requestIdentity } = usePorts();
  const save = useSaveRound(job, draft.id);
  const evidence = useInterviewEvidenceChoices(job);
  const [active, setActive] = useState(draft.value.items[0]?.itemId ?? "");
  const [paste, setPaste] = useState("");
  const [setId, setSetId] = useState("");
  const [sourceKey, setSourceKey] = useState("");
  const [cardId, setCardId] = useState("");
  const [message, setMessage] = useState("");
  const sets = usePracticeSets();
  const selectedSet = usePracticeSet(setId);
  const put = useRoundEditors((state) => state.put);
  const form = useForm({
    defaultValues: initial.value,
    listeners: { onChange: ({ formApi }) => {
      const current = useRoundEditors.getState().drafts[draftKey];
      if (current) put(draftKey, { ...current, value: formApi.state.values });
    } },
    onSubmit: async ({ value }) => {
      const parsed = RoundDraftSchema.safeParse(value);
      if (!parsed.success) { setMessage(parsed.error.issues.map((issue) => `${issue.path.join(".")} · ${issue.message}`).join("\n")); return; }
      setMessage("");
      try {
        const result = await save.mutateAsync({ ...parsed.data, expectedRevision: draft.expectedRevision, evidenceProfileVersion: draft.evidenceVersion });
        onSaved(result.round.roundId);
      } catch { /* The editor and revision fence remain visible until the user resolves the write. */ }
    },
  });
  function append(items: ItemDraft[]) {
    const current = form.state.values.items;
    if (current.length + items.length > 250) { setMessage("A workbook can contain up to 250 questions."); return; }
    form.setFieldValue("items", [...current, ...items]); setActive(items[0]?.itemId ?? ""); setMessage("");
  }
  function appendLines() {
    const lines = paste.split(/\r?\n/).filter((line) => line.trim());
    if (!lines.length) return;
    const added = lines.map((line, i) => {
      const parts = /^(?:\s*)((?:Q\s*)?\d+[a-z]?[.)\-:]|[A-Z]+\d+[.)\-:])\s+(.+)$/i.exec(line);
      return { ...newItem(requestIdentity.create(), parts?.[1] ?? String(form.state.values.items.length + i + 1), parts?.[2] ?? line.trim()), origin: "recruiter" as const };
    });
    if (form.state.values.items.length + added.length <= 250) setPaste("");
    append(added);
  }
  function appendSet() {
    const data = selectedSet.data;
    if (!data || data.set.id !== setId) return;
    const rows = sourceKey ? data.set.questions.filter((row) => row.sourceKey === sourceKey) : data.set.questions;
    append(rows.map((row) => ({
      ...newItem(requestIdentity.create(), row.sourceKey, row.prompt), probes: row.probes, cardId: row.cardId,
      origin: "practice_set", direction: data.set.direction,
      practiceSource: { edition: data.edition, setId, sourceKey: row.sourceKey }, cue: row.cue ?? "",
    })));
  }
  function changeItem(items: ItemDraft[], itemId: string, patch: Partial<ItemDraft>) {
    form.setFieldValue("items", items.map((row) => row.itemId === itemId ? { ...row, ...patch } : row));
  }
  function move(items: ItemDraft[], position: number, distance: number) {
    const ordered = [...items];
    const [row] = ordered.splice(position, 1);
    if (row) { ordered.splice(position + distance, 0, row); form.setFieldValue("items", ordered); }
  }
  const textFields = [["title", "Round title"], ["audience", "Panel or audience"], ["language", "Interview language"],
    ["criteria", "Confirmed criteria"], ["briefSource", "Source and date of the brief"]] as const;
  return <form aria-label="Workbook editor" className="grid gap-4" onSubmit={(event) => { event.preventDefault(); void form.handleSubmit(); }}>
    <FieldGroup>{textFields.map(([name, label]) => <form.Field key={name} name={name}>{(field) =>
      <label>{label}<Input value={field.state.value} onChange={(e) => field.handleChange(e.target.value)} /></label>}</form.Field>)}
      <form.Field name="durationMinutes">{(field) => <label>Round duration in minutes<Input type="number" min={1} max={1440}
        value={field.state.value ?? ""} onChange={(e) => field.handleChange(e.target.value ? Number(e.target.value) : null)} /></label>}</form.Field>
    </FieldGroup>
    <fieldset className="grid gap-2"><legend data-typography="component-title">Add questions</legend>
      <label>Paste one question per line<Textarea value={paste} onChange={(e) => setPaste(e.target.value)} /></label>
      <Button type="button" variant="outline" disabled={!paste.trim()} onClick={appendLines}>Add pasted questions</Button>
      <PracticeSelect label="Workbook practice set" value={setId} onChange={(next) => { setSetId(next); setSourceKey(""); }}
        options={(sets.data?.sets ?? []).map((set) => ({ value: set.id, label: `${set.title} (${set.count})` }))} />
      {selectedSet.data ? <>
        <p className="muted">{selectedSet.data.set.instructions}</p>
        <PracticeSelect label="Questions to add from this set" value={sourceKey} onChange={setSourceKey}
          options={[{ value: "", label: "Entire set" }, ...selectedSet.data.set.questions.map((row) => ({ value: row.sourceKey, label: `${row.sourceKey} · ${row.prompt}` }))]} />
      </> : null}
      <Button type="button" variant="outline" disabled={!selectedSet.data} onClick={appendSet}>{sourceKey ? "Add selected practice question" : "Add practice set"}</Button>
      {sets.error || selectedSet.error ? <p role="alert">Practice set unavailable. <Button type="button" variant="ghost" onClick={() => void (sets.error ? sets.refetch() : selectedSet.refetch())}>Retry</Button></p> : null}
      <PracticeSelect label="Catalog question to add" value={cardId} onChange={setCardId}
        options={catalog.questions.map((card) => ({ value: card.id, label: `${card.id} · ${card.title}` }))} />
      <Button type="button" variant="outline" disabled={!cardId} onClick={() => {
        const card = catalog.questions.find((option) => option.id === cardId);
        if (card) append([{ ...newItem(requestIdentity.create(), card.id, card.title), origin: "catalog", cardId: card.id }]);
      }}>Add catalog question</Button>
    </fieldset>
    <form.Subscribe selector={(state) => state.values.items}>{(items) => {
      const item = items.find((row) => row.itemId === active) ?? items[0];
      if (!item) return null;
      const i = items.indexOf(item);
      return <section className="grid gap-3">
        <PracticeSelect label={`Edit question (${items.length})`} value={item.itemId} onChange={setActive}
          options={items.map((row) => ({ value: row.itemId, label: `${row.label} · ${row.prompt}` }))} />
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="outline" disabled={i === 0} onClick={() => move(items, i, -1)}>Move earlier</Button>
          <Button type="button" size="sm" variant="outline" disabled={i === items.length - 1} onClick={() => move(items, i, 1)}>Move later</Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => form.setFieldValue("items", items.filter((row) => row.itemId !== item.itemId))}>Remove from revision</Button>
        </div>
        <RoundItemEditor key={item.itemId} item={item} catalog={catalog} choices={evidence.choices}
          onChange={(patch) => changeItem(items, item.itemId, patch)} onEvidence={(ids) => {
            const current = useRoundEditors.getState().drafts[draftKey];
            if (current) put(draftKey, { ...current, evidenceVersion: evidence.profileVersion });
            changeItem(items, item.itemId, { evidenceIds: ids, rebindEvidence: true });
          }} />
        {evidence.error ? <p role="alert">Current achievement evidence could not be loaded. <Button type="button" variant="ghost" onClick={() => void evidence.refetch()}>Retry evidence</Button></p> : null}
      </section>;
    }}</form.Subscribe>
    {message ? <p role="alert" className="whitespace-pre-wrap">{message}</p> : null}
    {save.error ? <div role="alert"><p>{save.error.message}</p><p>Your draft is still open. Check the saved revision before retrying.</p>
      <Button type="button" variant="outline" onClick={() => {
        const value: RoundDraft = form.state.values;
        put(draftKey, { ...draft, id: requestIdentity.create(), expectedRevision: 0, value });
      }}>Keep my edits in a new workbook</Button></div> : null}
    <div className="flex flex-wrap gap-2"><Button type="submit" disabled={save.isPending}>Save workbook revision</Button>
      <Button type="button" variant="ghost" disabled={save.isPending} onClick={onClose}>Discard unsaved edits</Button></div>
  </form>;
}
