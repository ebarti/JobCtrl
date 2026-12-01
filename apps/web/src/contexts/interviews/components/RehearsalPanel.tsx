import { useForm } from "@tanstack/react-form";
import { useState } from "react";
import { z } from "zod";
import { usePorts } from "../../../shared/providers/PortsProvider.js";
import { Button } from "../../../shared/ui/button.js";
import { Textarea } from "../../../shared/ui/textarea.js";
import { Modes, Rehearsal, Sessions, usePracticeRead, usePracticeWrite, type SessionRead } from "../round-practice.js";
import type { SavedRound } from "../rounds.js";
import { PracticeSelect } from "./PracticeSelect.js";
import { ReviewPanel } from "./ReviewPanel.js";

const modes = [
  { value: "questions_only", label: "Questions only" }, { value: "feedback_on_cue", label: "Feedback on cue" },
  { value: "pressure", label: "Pressure practice" },
];
const sessionPath = (id: string) => `/rehearsals/${encodeURIComponent(id)}`;

export function RehearsalPanel({ round, selectedSession, onChoose }: { round: SavedRound; selectedSession: string; onChoose: (id: string) => void }) {
  const list = usePracticeRead(round, "/rehearsals", Sessions);
  const { requestIdentity } = usePorts();
  const [creating, setCreating] = useState(false);
  const [newId, setNewId] = useState(() => requestIdentity.create());
  const [mode, setMode] = useState("questions_only");
  const [first, setFirst] = useState(round.items[0]?.itemId ?? "");
  const selected = selectedSession || list.data?.sessions[0]?.sessionId || "";
  const saved = usePracticeRead(round, sessionPath(selected), Rehearsal, Boolean(selected));
  const start = usePracticeWrite(round, Rehearsal);
  const showSetup = creating || (Boolean(list.data) && !selected);
  return <section aria-label="Round rehearsal" className="grid gap-3">
    {list.error || saved.error ? <div role="alert">Rehearsal could not be refreshed. <Button variant="ghost" onClick={() => void (list.error ? list.refetch() : saved.refetch())}>Retry rehearsal</Button></div> : null}
    {showSetup ? <>
      <PracticeSelect label="Practice mode" value={mode} options={modes} onChange={setMode} />
      <PracticeSelect label="Start at question" value={first} onChange={setFirst} options={round.items.map((row) => ({ value: row.itemId, label: `${row.label} · ${row.prompt}` }))} />
      <Button type="button" className="justify-self-start" disabled={start.isPending} onClick={() => start.mutate({ method: "PUT", suffix: sessionPath(newId), body: { mode, startItemId: first } },
        { onSuccess: () => { onChoose(newId); setCreating(false); setNewId(requestIdentity.create()); } })}>Start rehearsal</Button>
      {creating ? <Button variant="ghost" onClick={() => setCreating(false)}>Back to saved rehearsal</Button> : null}
      {start.error ? <p role="alert">{start.error.message}</p> : null}
    </> : selected ? <>
      <div className="flex flex-wrap items-end gap-3">
        <PracticeSelect label="Saved rehearsal" value={selected} onChange={onChoose} options={(list.data?.sessions ?? []).map((row) => ({
          value: row.sessionId, label: `${row.status} · ${row.mode.replaceAll("_", " ")} · ${new Date(row.updatedAt).toLocaleString()}`,
        }))} />
        <Button type="button" variant="outline" onClick={() => setCreating(true)}>New rehearsal</Button>
      </div>
      {saved.data ? <SessionPanel key={selected} round={round} read={saved.data} /> : null}
    </> : <p role="status">Loading rehearsal…</p>}
  </section>;
}

function SessionPanel({ round, read }: { round: SavedRound; read: SessionRead }) {
  const { blobDownload } = usePorts();
  const command = usePracticeWrite(round, Rehearsal);
  const { session, current } = read;
  const suffix = sessionPath(session.sessionId);
  function send(action: string, fields: Record<string, unknown> = {}) {
    return command.mutateAsync({ method: "POST", suffix, body: { expectedVersion: session.version, action, ...fields } });
  }
  function handoff() {
    const lines = [round.title, `Workbook revision ${round.revision}`, `Mode: ${session.mode}; status: ${session.status}`,
      current ? `Open question ${current.label}: ${current.prompt}` : "All questions completed.",
      current ? `Next speaker: ${current.direction === "candidate_to_panel" ? "panel in role play" : "candidate"}` : "",
      session.draftAnswer ? `Paused draft: ${session.draftAnswer}` : "", "",
      ...read.turns.map((turn) => `${turn.at} · ${turn.action} · ${turn.question.label} · ${turn.question.prompt}${turn.text ? "\n" + turn.text : ""}`)];
    blobDownload.save(new Blob([lines.join("\n")], { type: "text/plain;charset=utf-8" }), `rehearsal-r${round.revision}.txt`);
  }
  return <div className="grid gap-3">
    {current ? <><p className="muted">Question {current.position + 1} of {current.total} · Source {current.label} · Workbook revision {round.revision}
      {current.probeIndex >= 0 ? ` · Follow-up ${current.probeIndex + 1}` : ""}{current.direction === "candidate_to_panel" ? " · To ask the panel" : ""}</p>
      <h3 data-typography="section-title">{current.prompt}</h3></> : <h3>Rehearsal complete</h3>}
    {session.status === "paused" ? <><p>Rehearsal paused.</p><Button type="button" className="justify-self-start" disabled={command.isPending} onClick={() => void send("resume").catch(() => {})}>Resume rehearsal</Button></> : null}
    {session.status === "active" && current ? <>
      <PracticeSelect label="Rehearsal mode" value={session.mode} options={modes} onChange={(value) => {
        if (!command.isPending && Modes.safeParse(value).success) void send("mode", { mode: value }).catch(() => {});
      }} />
      <AttemptForm key={`${current.itemId}:${current.probeIndex}:${session.openAnswerVersion ?? ""}`} read={read} busy={command.isPending} send={send} />
      {session.mode !== "questions_only" && session.openAnswerVersion ? <ReviewPanel round={round} kind="rehearsal"
        suffix={`${suffix}/answers/${session.openAnswerVersion}/reviews`} sourceLabels={{ question: "Question", answer: "Saved answer" }} /> : null}
    </> : null}
    {command.error ? <p role="alert">{command.error.message} Check the saved position before retrying.</p> : null}
    <details><summary>Practice history ({read.turns.length})</summary><ol className="grid gap-2">{read.turns.map((turn) => <li key={turn.version}>
      {turn.action} · {turn.question.label} · {turn.question.prompt}{turn.text ? <p className="whitespace-pre-wrap">{turn.text}</p> : null}
      {turn.action === "answer" && (session.mode !== "questions_only" || session.status === "completed") ? <SavedAttemptReviews round={round} suffix={`${suffix}/answers/${turn.version}/reviews`} /> : null}
    </li>)}</ol></details>
    <Button type="button" variant="outline" className="justify-self-start" onClick={handoff}>Download rehearsal handoff</Button>
  </div>;
}

function AttemptForm({ read, busy, send }: { read: SessionRead; busy: boolean; send: (action: string, fields?: Record<string, unknown>) => Promise<SessionRead> }) {
  const [error, setError] = useState("");
  const form = useForm({ defaultValues: { text: read.session.draftAnswer }, onSubmit: async ({ value }) => {
    const answer = z.string().min(1).max(16000).safeParse(value.text);
    if (!answer.success || !value.text.trim()) { setError("Enter your answer before saving."); return; }
    setError(""); await send("answer", { text: value.text }).catch(() => {});
  } });
  const q = read.current!;
  return <form className="grid gap-2" onSubmit={(event) => { event.preventDefault(); void form.handleSubmit(); }}>
    <form.Field name="text">{(field) => <label>Your practice answer<Textarea value={field.state.value} onChange={(event) => field.handleChange(event.target.value)} /></label>}</form.Field>
    {error ? <p role="alert">{error}</p> : null}
    <form.Subscribe selector={(state) => state.values.text}>{(text) => <div className="flex flex-wrap gap-2">
      <Button type="submit" disabled={busy || !text.trim()}>Save answer</Button>
      <Button type="button" variant="outline" disabled={busy || Boolean(text)} onClick={() => void send("next").catch(() => {})}>Next question</Button>
      {q.probeCount > 0 ? <Button type="button" variant="outline" disabled={busy || Boolean(text) || q.probeIndex + 1 >= q.probeCount}
        onClick={() => void send("probe").catch(() => {})}>{read.session.mode === "pressure" ? "Next pressure prompt" : "Ask the next follow-up"}</Button> : null}
      <Button type="button" variant="outline" disabled={busy} onClick={() => void send("pause", { text }).catch(() => {})}>Pause and save draft</Button>
      <Button type="button" variant="ghost" disabled={busy || Boolean(text)} onClick={() => void send("retry").catch(() => {})}>Retry this question</Button>
      <Button type="button" variant="ghost" disabled={busy || Boolean(text)} onClick={() => void send("skip").catch(() => {})}>Skip question</Button>
    </div>}</form.Subscribe>
  </form>;
}

function SavedAttemptReviews({ round, suffix }: { round: SavedRound; suffix: string }) {
  const [open, setOpen] = useState(false);
  return <details onToggle={(e) => setOpen(e.currentTarget.open)}><summary>Saved feedback for this attempt</summary>
    {open ? <ReviewPanel round={round} kind="rehearsal" allowRequest={false} suffix={suffix} sourceLabels={{ question: "Question", answer: "Saved answer" }} /> : null}
  </details>;
}
