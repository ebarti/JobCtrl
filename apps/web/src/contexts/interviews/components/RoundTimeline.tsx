import { useForm } from "@tanstack/react-form";
import { useState } from "react";

import { usePorts } from "../../../shared/providers/PortsProvider.js";
import { Button } from "../../../shared/ui/button.js";
import { FieldGroup } from "../../../shared/ui/field.js";
import { Input } from "../../../shared/ui/input.js";
import { Textarea } from "../../../shared/ui/textarea.js";
import { useInterviewPrepHistoryQuery } from "../hooks/useInterviewQueries.js";
import { useRoundList } from "../rounds.js";
import {
  AskedDraftSchema, ScheduleDraftSchema, useInterviewerChoices, useScheduleWrites, useScheduledRound, useTimeline,
  type AskedDraft, type Schedule, type ScheduleDraft,
} from "../timeline.js";
import { PracticeSelect } from "./PracticeSelect.js";

const statuses = [
  { value: "scheduled", label: "Scheduled" },
  { value: "completed", label: "Completed" },
  { value: "cancelled", label: "Cancelled" },
];
const formats = [
  { value: "video", label: "Video" }, { value: "phone", label: "Phone" },
  { value: "in_person", label: "In person" }, { value: "other", label: "Other" },
];
const sources = [
  { value: "recollection", label: "My recollection" },
  { value: "notes", label: "Interview notes" },
  { value: "transcript", label: "Transcript excerpt" },
];
const directions = [
  { value: "to_candidate", label: "Asked by the panel" },
  { value: "candidate_to_panel", label: "Asked by me" },
];
const labelFor = (options: typeof statuses, value: string) => options.find((option) => option.value === value)?.label ?? value;
const panelName = (person: Schedule["interviewers"][number]) => person.displayName || "Unnamed contact";
const workbookKey = (reference: ScheduleDraft["workbook"]) => reference ? `${reference.roundId}:${reference.revision}` : "";
const emptyPlan = (): ScheduleDraft => ({
  title: "", startsLocal: "", timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
  format: "video", status: "scheduled", agenda: "", interviewers: [], workbook: null, preparationGeneration: null,
});
type Editor = { id: string; round?: Schedule };

export function RoundTimeline({ job }: { job: string }) {
  const { requestIdentity } = usePorts();
  const index = useTimeline(job);
  const [picked, setPicked] = useState("");
  const [edition, setEdition] = useState<number>();
  const [editor, setEditor] = useState<Editor>();
  const [occurrence, setOccurrence] = useState("");
  const selected = picked || index.data?.rounds.find((item) => item.status === "scheduled")?.roundId || index.data?.rounds[0]?.roundId || "";
  const detail = useScheduledRound(job, selected, edition);
  const data = detail.data;
  const round = data?.round;
  const current = Boolean(round && data?.revisions[0] === round.revision);
  function openRound(id: string) {
    setPicked(id);
    setEdition(undefined);
    setOccurrence("");
  }
  return <section className="card full grid min-w-0 gap-4 break-words p-4 sm:p-6" aria-label="Interview schedule">
    <h2 data-typography="section-title">Interview schedule</h2>
    {index.error || detail.error ? <div role="alert">Interview schedule could not be refreshed.{" "}
      <Button variant="outline" type="button" onClick={() => void (index.error ? index.refetch() : detail.refetch())}>Retry schedule</Button>
    </div> : null}
    {editor ? <ScheduleEditor key={editor.id} job={job} editor={editor}
      contactsAvailable={index.data?.contactsAvailable ?? false}
      onClose={() => setEditor(undefined)} onSaved={(id) => { setEditor(undefined); openRound(id); }} /> : <>
      {(index.data?.rounds.length ?? 0) > 0 ? <PracticeSelect label="Interview round" value={selected} onChange={openRound}
        options={(index.data?.rounds ?? []).map((item) => ({
          value: item.roundId, label: `${item.title} · ${labelFor(statuses, item.status)} · ${item.startsLocal.replace("T", " ")} ${item.timeZone}`,
        }))} /> : <p>{index.isPending ? "Loading interview rounds…" : "No interview rounds scheduled."}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="button" onClick={() => { setOccurrence(""); setEditor({ id: requestIdentity.create() }); }}>Schedule interview round</Button>
        {current && round ? <Button type="button" variant="outline"
          onClick={() => { setOccurrence(""); setEditor({ id: round.roundId, round }); }}>Edit round schedule</Button> : null}
      </div>
      {data && round ? <>
        <PracticeSelect label="Schedule revision" value={String(round.revision)}
          onChange={(value) => { setEdition(Number(value)); setOccurrence(""); }}
          options={data.revisions.map((value) => ({ value: String(value), label: `Revision ${value}` }))} />
        <ScheduleSummary round={round} />
        <section className="grid gap-3" aria-label="Questions actually asked">
          <h3 data-typography="component-title">Questions actually asked</h3>
          {data.questions.length ? <ol className="grid gap-3">{data.questions.map((question) => <li key={question.occurrenceId}>
            <p data-typography="strong-body">{question.question}</p>
            <p className="muted">{labelFor(directions, question.direction)}
              {question.interviewer ? ` · ${panelName(question.interviewer)}` : ""} · Schedule revision {question.scheduleRevision}</p>
            <details><summary>{labelFor(sources, question.sourceKind)}</summary>
              <p className="whitespace-pre-wrap">{question.sourceExcerpt}</p>
            </details>
          </li>)}</ol> : <p>No reviewed questions recorded.</p>}
          {current && round.status === "completed" ? occurrence
            ? <AskedEditor key={occurrence} job={job} round={round} occurrenceId={occurrence} onClose={() => setOccurrence("")} />
            : <Button type="button" variant="outline" onClick={() => setOccurrence(requestIdentity.create())}>Record an actual question</Button>
            : null}
        </section>
      </> : null}
    </>}
  </section>;
}

function ScheduleSummary({ round }: { round: Schedule }) {
  return <section className="grid gap-2" aria-label="Scheduled round details">
    <h3 data-typography="component-title">{round.title}</h3>
    <p><time dateTime={round.startsAt}>{round.startsLocal.replace("T", " ")} {round.timeZone}</time>{" "}
      · {labelFor(formats, round.format)} · {labelFor(statuses, round.status)}</p>
    {round.agenda ? <p className="whitespace-pre-wrap">{round.agenda}</p> : null}
    {round.interviewers.length ? <ul aria-label="Interviewers">{round.interviewers.map((person) =>
      <li key={person.contactId}>{panelName(person)}{person.role ? ` · ${person.role}` : ""}</li>)}</ul> : null}
    {round.workbook ? <p>Workbook {round.workbookTitle} · revision {round.workbook.revision}</p> : null}
    {round.preparationGeneration ? <p>Accepted preparation · generation {round.preparationGeneration}</p> : null}
  </section>;
}

function ScheduleEditor({ job, editor, contactsAvailable, onClose, onSaved }: {
  job: string; editor: Editor; contactsAvailable: boolean; onClose: () => void; onSaved: (id: string) => void;
}) {
  const { save } = useScheduleWrites(job, editor.id);
  const workbooks = useRoundList(job);
  const preparations = useInterviewPrepHistoryQuery(job);
  const [message, setMessage] = useState("");
  const initial = editor.round ? ScheduleDraftSchema.parse(editor.round) : emptyPlan();
  const workbookOptions = (workbooks.data?.rounds ?? []).map(({ roundId, revision, title }) => ({
    value: workbookKey({ roundId, revision }), label: `${title} · revision ${revision}`,
  }));
  const prepOptions = (preparations.data?.generations ?? [])
    .filter((record) => record.status === "accepted" || record.status === "superseded")
    .map((record) => ({ value: String(record.generation), label: `Generation ${record.generation} · ${record.status}` }));
  const savedWorkbook = initial.workbook;
  if (savedWorkbook && !workbookOptions.some((option) => option.value === workbookKey(savedWorkbook))) {
    workbookOptions.push({ value: workbookKey(savedWorkbook), label: `Previously linked workbook · revision ${savedWorkbook.revision}` });
  }
  if (initial.preparationGeneration && !prepOptions.some((option) => option.value === String(initial.preparationGeneration))) {
    prepOptions.push({ value: String(initial.preparationGeneration), label: `Previously linked generation ${initial.preparationGeneration}` });
  }
  const form = useForm({
    defaultValues: initial,
    onSubmit: async ({ value }) => {
      const parsed = ScheduleDraftSchema.safeParse(value);
      if (!parsed.success) { setMessage("Enter a title, local date, time and time zone."); return; }
      setMessage("");
      try {
        const saved = await save.mutateAsync({ ...parsed.data, expectedRevision: editor.round?.revision ?? 0 });
        onSaved(saved.round.roundId);
      } catch { /* Keep the same draft and expected revision visible. */ }
    },
  });
  return <form className="grid gap-4" onSubmit={(event) => { event.preventDefault(); void form.handleSubmit(); }}>
    <FieldGroup>
      <form.Field name="title">{(field) => <label>Interview round title
        <Input required maxLength={200} value={field.state.value} onChange={(e) => field.handleChange(e.target.value)} />
      </label>}</form.Field>
      <form.Field name="startsLocal">{(field) => <label>Local date and time
        <Input required type="datetime-local" value={field.state.value} onChange={(e) => field.handleChange(e.target.value)} />
      </label>}</form.Field>
      <form.Field name="timeZone">{(field) => <label>Time zone
        <Input required placeholder="Europe/Madrid" maxLength={100} value={field.state.value} onChange={(e) => field.handleChange(e.target.value)} />
      </label>}</form.Field>
      <form.Field name="format">{(field) => <PracticeSelect label="Interview format" value={field.state.value} options={formats}
        onChange={(value) => field.handleChange(value as ScheduleDraft["format"])} />}</form.Field>
      <form.Field name="status">{(field) => <PracticeSelect label="Round status" value={field.state.value}
        options={editor.round?.status === "completed" ? statuses.filter((option) => option.value === "completed") : statuses}
        onChange={(value) => field.handleChange(value as ScheduleDraft["status"])} />}</form.Field>
      <form.Field name="agenda">{(field) => <label>Agenda
        <Textarea maxLength={4000} value={field.state.value} onChange={(e) => field.handleChange(e.target.value)} />
      </label>}</form.Field>
      <form.Field name="workbook">{(field) => <PracticeSelect label="Link a saved workbook" value={workbookKey(field.state.value)}
        options={[{ value: "", label: "No workbook linked" }, ...workbookOptions]} onChange={(value) => {
          const [roundId, revision] = value.split(":");
          field.handleChange(roundId ? { roundId, revision: Number(revision) } : null);
        }} />}</form.Field>
      <form.Field name="preparationGeneration">{(field) => <PracticeSelect label="Link accepted preparation"
        value={field.state.value === null ? "" : String(field.state.value)}
        options={[{ value: "", label: "No preparation linked" }, ...prepOptions]}
        onChange={(value) => field.handleChange(value ? Number(value) : null)} />}</form.Field>
    </FieldGroup>
    {contactsAvailable ? <form.Field name="interviewers">{(field) => <InterviewerPicker job={job} selected={field.state.value}
      stored={editor.round?.interviewers ?? []} onChange={field.handleChange} />}</form.Field> : null}
    {workbooks.error || preparations.error ? <p role="alert">Workbook or preparation choices could not be loaded.</p> : null}
    {message || save.error ? <p role="alert">{message || save.error?.message}</p> : null}
    <div className="flex flex-wrap gap-2">
      <Button type="submit" disabled={save.isPending}>Save interview round</Button>
      <Button type="button" variant="ghost" disabled={save.isPending} onClick={onClose}>Cancel schedule edit</Button>
    </div>
  </form>;
}

function InterviewerPicker({ job, selected, stored, onChange }: {
  job: string; selected: ScheduleDraft["interviewers"]; stored: Schedule["interviewers"];
  onChange: (value: ScheduleDraft["interviewers"]) => void;
}) {
  const contacts = useInterviewerChoices(job);
  const [candidate, setCandidate] = useState("");
  const scoped = contacts.data?.contacts ?? [];
  const selectable = scoped.filter((row) => !selected.some((person) => person.contactId === row.contactId));
  const contact = selectable.find((row) => row.contactId === candidate);
  return <fieldset className="grid gap-2">
    <legend data-typography="component-title">Interviewers</legend>
    {selected.map((person) => {
      const recorded = stored.find((row) => row.contactId === person.contactId);
      const current = scoped.find((row) => row.contactId === person.contactId && row.revision === person.contactRevision);
      const name = recorded?.displayName || current?.displayName || "Unnamed contact";
      return <div key={person.contactId} className="flex flex-wrap items-end gap-2">
        <label>{name} · role in this round<Input value={person.role} maxLength={200} onChange={(event) =>
          onChange(selected.map((row) => row.contactId === person.contactId ? { ...row, role: event.target.value } : row))} />
        </label>
        <Button variant="ghost" type="button" aria-label={`Remove ${name} from the round`}
          onClick={() => onChange(selected.filter((row) => row.contactId !== person.contactId))}>Remove</Button>
      </div>;
    })}
    {selectable.length ? <PracticeSelect label="Saved interviewer contact" value={candidate} onChange={setCandidate}
      options={selectable.map((row) => ({ value: row.contactId, label: row.displayName || row.employer || "Unnamed contact" }))} />
      : <p>{contacts.isPending ? "Loading contacts…" : "Use Contacts to create an interviewer record."}</p>}
    <Button type="button" variant="outline" disabled={!contact || selected.length >= 12} onClick={() => {
      if (!contact) return;
      onChange([...selected, { contactId: contact.contactId, contactRevision: contact.revision, role: "Interviewer" }]);
      setCandidate("");
    }}>Add interviewer</Button>
    {contacts.error ? <p role="alert">Saved contacts could not be loaded.</p> : null}
  </fieldset>;
}

function AskedEditor({ job, round, occurrenceId, onClose }: {
  job: string; round: Schedule; occurrenceId: string; onClose: () => void;
}) {
  const { record } = useScheduleWrites(job, round.roundId);
  const [revision] = useState(round.revision);
  const [message, setMessage] = useState("");
  const initial: AskedDraft = { question: "", direction: "to_candidate", interviewerId: null,
    sourceKind: "recollection", sourceExcerpt: "", reviewed: false };
  const form = useForm({
    defaultValues: initial,
    onSubmit: async ({ value }) => {
      const parsed = AskedDraftSchema.safeParse(value);
      if (!parsed.success) { setMessage(parsed.error.issues[0]?.message ?? "Review the question and its source."); return; }
      setMessage("");
      try {
        await record.mutateAsync({ occurrenceId, body: { ...parsed.data, expectedRevision: revision } });
        onClose();
      } catch { /* Keep the reviewed occurrence identifier available for an explicit retry. */ }
    },
  });
  return <form className="grid gap-3" onSubmit={(event) => { event.preventDefault(); void form.handleSubmit(); }}>
    <form.Field name="question">{(field) => <label>Exact question wording
      <Textarea required maxLength={4000} value={field.state.value} onChange={(event) => field.handleChange(event.target.value)} />
    </label>}</form.Field>
    <form.Field name="direction">{(field) => <PracticeSelect label="Who asked the question?" value={field.state.value} options={directions}
      onChange={(value) => field.handleChange(value as AskedDraft["direction"])} />}</form.Field>
    {round.interviewers.length ? <form.Field name="interviewerId">{(field) => <PracticeSelect label="Interviewer for this question"
      value={field.state.value ?? ""} options={[{ value: "", label: "Interviewer unknown" },
        ...round.interviewers.map((person) => ({ value: person.contactId, label: panelName(person) }))]}
      onChange={(value) => field.handleChange(value || null)} />}</form.Field> : null}
    <form.Field name="sourceKind">{(field) => <PracticeSelect label="Source for this occurrence" value={field.state.value} options={sources}
      onChange={(value) => field.handleChange(value as AskedDraft["sourceKind"])} />}</form.Field>
    <form.Field name="sourceExcerpt">{(field) => <label>Source excerpt containing the exact question
      <Textarea required maxLength={4000} value={field.state.value} onChange={(event) => field.handleChange(event.target.value)} />
    </label>}</form.Field>
    <form.Field name="reviewed">{(field) => <label className="flex gap-2"><input type="checkbox" checked={field.state.value}
      onChange={(event) => field.handleChange(event.target.checked)} />I confirm this question was asked in this round.</label>}</form.Field>
    {message || record.error ? <p role="alert">{message || record.error?.message}</p> : null}
    <div className="flex flex-wrap gap-2">
      <Button type="submit" disabled={record.isPending}>Save reviewed question</Button>
      <Button type="button" variant="ghost" disabled={record.isPending} onClick={onClose}>Cancel question record</Button>
    </div>
  </form>;
}
