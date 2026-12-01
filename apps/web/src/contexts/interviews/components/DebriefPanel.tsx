import { useForm } from "@tanstack/react-form";
import { useState } from "react";
import { Button } from "../../../shared/ui/button.js";
import { Input } from "../../../shared/ui/input.js";
import { Textarea } from "../../../shared/ui/textarea.js";
import { usePorts } from "../../../shared/providers/PortsProvider.js";
import { useTenantId } from "../../../shared/providers/TenantProvider.js";
import { Debrief, DebriefDraft, usePracticeRead, usePracticeWrite, type DebriefDraftValue, type DebriefTurn, type SavedDebrief } from "../round-practice.js";
import type { SavedRound } from "../rounds.js";
import { useDebriefEditors, type DebriefEdit } from "../stores/debrief-drafts.js";
import { PracticeSelect } from "./PracticeSelect.js";
import { ReviewPanel } from "./ReviewPanel.js";

const empty = (): DebriefDraftValue => ({ turns: [], sourceNote: "", feedbackClaim: "", panelReading: "", candidateReading: "",
  panelTurnIds: [], candidateTurnIds: [], unresolved: "", nextChange: "", preparationGeneration: null });
const typeOptions = [{ value: "transcript", label: "Transcript" }, { value: "recollection", label: "Recollection" },
  { value: "panel_feedback", label: "Panel feedback" }, { value: "notes", label: "Notes" }];
const turnLabel = (turn: DebriefTurn) => [turn.time, turn.speaker, turn.source.replaceAll("_", " "), turn.uncertain ? "uncertain" : ""].filter(Boolean).join(" · ");

export function DebriefPanel({ round }: { round: SavedRound }) {
  const [version, setVersion] = useState<number>();
  const read = usePracticeRead(round, version ? `/debrief/${version}` : "/debrief", Debrief);
  const tenant = useTenantId();
  const key = JSON.stringify([tenant, round.jobId, round.roundId, round.revision]);
  const editor = useDebriefEditors((state) => state.drafts[key]);
  const put = useDebriefEditors((state) => state.put);
  const saved = read.data?.debrief;
  const isLatest = !saved || saved.version === read.data?.versions[0];
  return <section className="grid gap-3" aria-label="Post-interview debrief">
    <h3 data-typography="component-title">Post-interview debrief</h3>
    {read.error ? <p role="alert">{read.error.message} <Button variant="ghost" onClick={() => void read.refetch()}>Retry debrief</Button></p> : null}
    {editor ? <DebriefEditor round={round} initial={editor} draftKey={key} onClose={() => put(key)} onSaved={() => { put(key); setVersion(undefined); }} /> : <>
      {saved ? <PracticeSelect label="Debrief revision" value={String(saved.version)} onChange={(value) => setVersion(Number(value))}
        options={(read.data?.versions ?? []).map((v) => ({ value: String(v), label: `Revision ${v}` }))} />
        : <p>Save the speaker turns, feedback and competing interpretations from this round.</p>}
      {isLatest && read.data ? <Button type="button" className="justify-self-start" onClick={() => put(key, { expectedVersion: saved?.version ?? 0,
        value: saved ? DebriefDraft.parse(saved) : empty() })}>{saved ? "Edit debrief" : "Create debrief"}</Button> : null}
      {saved ? <DebriefRead round={round} doc={saved} latest={isLatest} /> : null}
    </>}
  </section>;
}

function DebriefRead({ round, doc, latest }: { round: SavedRound; doc: SavedDebrief; latest: boolean }) {
  const turns = new Map(doc.turns.map((turn) => [turn.id, turn]));
  const sourceLabels = Object.fromEntries(doc.turns.map((turn) => ["turn:" + turn.id, turnLabel(turn)]));
  return <>
    {doc.sourceNote ? <p>Source · {doc.sourceNote}</p> : null}
    {doc.preparationGeneration ? <p>Preparation generation {doc.preparationGeneration}</p> : null}
    <ol aria-label="Saved speaker turns" className="grid gap-2">{doc.turns.map((turn) => <li key={turn.id}><strong>{turnLabel(turn)}</strong>
      {turn.itemId ? <small> · Workbook question {round.items.find((row) => row.itemId === turn.itemId)?.label}</small> : null}
      <p className="whitespace-pre-wrap">{turn.text}</p></li>)}</ol>
    {doc.feedbackClaim ? <p><strong>Feedback received</strong> {doc.feedbackClaim}</p> : null}
    {([["Panel reading", doc.panelReading, doc.panelTurnIds], ["Candidate reading", doc.candidateReading, doc.candidateTurnIds]] as const).map(([title, text, refs]) =>
      text ? <section key={title}><h4>{title}</h4><p>{text}</p>{refs.map((id) => <blockquote key={id}>{turnLabel(turns.get(id)!)} · “{turns.get(id)!.text}”</blockquote>)}</section> : null)}
    {doc.unresolved ? <p><strong>Still uncertain</strong> {doc.unresolved}</p> : null}
    {doc.nextChange ? <p><strong>Change for the next round</strong> {doc.nextChange}</p> : null}
    {doc.feedbackClaim ? <ReviewPanel round={round} kind="debrief" allowRequest={latest} suffix={`/debrief/${doc.version}/reviews`}
      sourceLabels={{ ...sourceLabels, feedback: "Feedback received" }} /> : null}
  </>;
}

function DebriefEditor({ round, initial, draftKey, onSaved, onClose }: { round: SavedRound; initial: DebriefEdit;
  draftKey: string; onSaved: () => void; onClose: () => void }) {
  const [baseline] = useState(initial);
  const put = useDebriefEditors((state) => state.put);
  const { requestIdentity } = usePorts();
  const save = usePracticeWrite(round, Debrief);
  const [active, setActive] = useState(initial.value.turns[0]?.id ?? "");
  const [paste, setPaste] = useState("");
  const [message, setMessage] = useState("");
  const form = useForm({ defaultValues: baseline.value,
    listeners: { onChange: ({ formApi }) => put(draftKey, { expectedVersion: baseline.expectedVersion, value: formApi.state.values }) },
    onSubmit: async ({ value }) => {
      const parsed = DebriefDraft.safeParse(value);
      if (!parsed.success) { setMessage("Add at least one speaker turn with text and a speaker. Use MM:SS or H:MM:SS for recorded times."); return; }
      if (Boolean(value.panelReading.trim()) !== Boolean(value.panelTurnIds.length)
          || Boolean(value.candidateReading.trim()) !== Boolean(value.candidateTurnIds.length)) {
        setMessage("Link each interpretation to its supporting turns."); return;
      }
      setMessage("");
      try { await save.mutateAsync({ method: "PUT", suffix: "/debrief", body: { ...parsed.data, expectedVersion: baseline.expectedVersion } }); onSaved(); }
      catch { /* Keep the editable source turns until the user reconciles the save. */ }
    } });
  function add(rows: DebriefTurn[]) {
    if (form.state.values.turns.length + rows.length > 350) { setMessage("A debrief can contain up to 350 turns."); return; }
    form.setFieldValue("turns", [...form.state.values.turns, ...rows]); setActive(rows[0]?.id ?? ""); setMessage("");
  }
  function importTurns() {
    const rows: DebriefTurn[] = [];
    for (const line of paste.split(/\r?\n/).filter((row) => row.trim())) {
      const [time, speaker, ...text] = line.split("|");
      if (!time?.trim() || !speaker?.trim() || !text.join("|").trim() || !/^(?:\d{1,3}:)?\d{1,3}:[0-5]\d$/.test(time.trim())) {
        setMessage("Use one time | speaker | text line per turn. No lines were added."); return;
      }
      rows.push({ id: requestIdentity.create(), time: time.trim(), speaker: speaker.trim(), text: text.join("|").trim(),
        source: "transcript", uncertain: false, itemId: null });
    }
    if (!rows.length) return;
    if (rows.length + form.state.values.turns.length <= 350) setPaste("");
    add(rows);
  }
  function updateTurn(turn: DebriefTurn, values: Partial<DebriefTurn>) {
    form.setFieldValue("turns", form.state.values.turns.map((row) => row.id === turn.id ? { ...row, ...values } : row));
  }
  return <form className="grid gap-3" aria-label="Debrief editor" onSubmit={(event) => { event.preventDefault(); void form.handleSubmit(); }}>
    <form.Field name="sourceNote">{(field) => <label>Source or transcript edition<Input value={field.state.value} onChange={(e) => field.handleChange(e.target.value)} /></label>}</form.Field>
    <label>Paste timestamped speaker turns<Textarea placeholder="08:12 | Interviewer | What did you decide?" value={paste} onChange={(e) => setPaste(e.target.value)} /></label>
    <div className="flex flex-wrap gap-2"><Button type="button" variant="outline" disabled={!paste.trim()} onClick={importTurns}>Import speaker turns</Button>
      <Button type="button" variant="outline" onClick={() => add([{ id: requestIdentity.create(), time: "", speaker: "", text: "", source: "notes", uncertain: false, itemId: null }])}>Add one turn</Button></div>
    <form.Subscribe selector={(state) => state.values.turns}>{(turns) => {
      const turn = turns.find((row) => row.id === active) ?? turns[0];
      if (!turn) return null;
      return <fieldset className="grid gap-2"><legend>Speaker turns</legend>
        <PracticeSelect label="Edit speaker turn" value={turn.id} onChange={setActive} options={turns.map((row, i) => ({ value: row.id, label: `${i + 1} · ${turnLabel(row)}` }))} />
        <PracticeSelect label="Turn source" value={turn.source} options={typeOptions} onChange={(value) => updateTurn(turn, { source: value as DebriefTurn["source"] })} />
        <label>Speaker<Input value={turn.speaker} onChange={(e) => updateTurn(turn, { speaker: e.target.value })} /></label>
        <label>Timestamp<Input value={turn.time} onChange={(e) => updateTurn(turn, { time: e.target.value })} /></label>
        <label>Speaker’s words or note<Textarea value={turn.text} onChange={(e) => updateTurn(turn, { text: e.target.value })} /></label>
        <label><input type="checkbox" checked={turn.uncertain} onChange={(e) => updateTurn(turn, { uncertain: e.target.checked })} /> Wording or speaker uncertain</label>
        <PracticeSelect label="Related workbook question" value={turn.itemId ?? ""} onChange={(value) => updateTurn(turn, { itemId: value || null })}
          options={[{ value: "", label: "No question selected" }, ...round.items.map((row) => ({ value: row.itemId, label: `${row.label} · ${row.prompt}` }))]} />
        <Button type="button" variant="ghost" className="justify-self-start" onClick={() => {
          form.setFieldValue("turns", turns.filter((row) => row.id !== turn.id));
          for (const key of ["panelTurnIds", "candidateTurnIds"] as const) form.setFieldValue(key, form.state.values[key].filter((id) => id !== turn.id));
        }}>Remove turn from revision</Button>
      </fieldset>;
    }}</form.Subscribe>
    {([["feedbackClaim", "Feedback received"], ["panelReading", "Panel reading"], ["candidateReading", "Candidate reading"],
      ["unresolved", "Still uncertain"], ["nextChange", "Change for the next round"]] as const).map(([name, label]) => <div key={name}>
      <form.Field name={name}>{(field) => <label>{label}<Textarea value={field.state.value} onChange={(e) => field.handleChange(e.target.value)} /></label>}</form.Field>
      {name === "panelReading" || name === "candidateReading" ? <form.Subscribe selector={(state) => state.values}>{(value) => {
        const field = name === "panelReading" ? "panelTurnIds" : "candidateTurnIds";
        return <fieldset><legend>Turns supporting the {label.toLowerCase()}</legend>{value.turns.map((turn, i) => <label key={turn.id} className="flex items-baseline gap-2">
          <input type="checkbox" checked={value[field].includes(turn.id)} onChange={(e) => form.setFieldValue(field, e.target.checked ?
            [...value[field], turn.id] : value[field].filter((id) => id !== turn.id))} />{i + 1} · {turnLabel(turn)}</label>)}</fieldset>;
      }}</form.Subscribe> : null}
    </div>)}
    <form.Field name="preparationGeneration">{(field) => <label>Linked accepted preparation generation (optional)<Input type="number" min={1} value={field.state.value ?? ""}
      onChange={(e) => field.handleChange(e.target.value ? Number(e.target.value) : null)} /></label>}</form.Field>
    {message || save.error ? <p role="alert">{message || save.error?.message}</p> : null}
    <div className="flex flex-wrap gap-2"><Button type="submit" disabled={save.isPending}>Save debrief revision</Button>
      <Button type="button" variant="ghost" disabled={save.isPending} onClick={onClose}>Discard debrief edits</Button></div>
  </form>;
}
