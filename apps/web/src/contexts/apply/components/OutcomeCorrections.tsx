import {
  APPLICATION_OUTCOME_KINDS, OutcomeCorrectionRequestSchema, type ApplicationOutcome,
  type ApplicationOutcomeKind, type OutcomeCorrectionHistory, type OutcomeCorrectionRequest,
} from "@jobctrl/contracts";
import { useForm } from "@tanstack/react-form";
import { useId, useRef, useState } from "react";

import { formatDateTime } from "../../../shared/lib/formatters.js";
import { useRetryableAction, type RetryableActionRetention } from "../../../shared/lib/useRetryableAction.js";
import { useTenantId } from "../../../shared/providers/TenantProvider.js";
import { Button } from "../../../shared/ui/button.js";
import { Field, FieldLabel } from "../../../shared/ui/field.js";
import { Input } from "../../../shared/ui/input.js";
import { Textarea } from "../../../shared/ui/textarea.js";
import { useCorrectApplicationOutcomeMutation } from "../hooks/useOutcomeMutations.js";
import type { JobOutcomeList } from "../outcomes.js";

export interface CorrectionRetention {
  actions: RetryableActionRetention<OutcomeCorrectionRequest>;
  reviews: Map<string, OutcomeCorrectionRequest>;
}

type LabelOutcome = (kind: ApplicationOutcomeKind) => string;

function Fact({ outcome, label }: { outcome: ApplicationOutcome; label: LabelOutcome }) {
  return <div>
    <strong>{label(outcome.kind)}</strong>{" · "}
    <time dateTime={outcome.occurredAt}>{formatDateTime(outcome.occurredAt)}</time>
    {outcome.interviewPrepGeneration !== null ? <span className="meta"> · Prep generation {outcome.interviewPrepGeneration}</span> : null}
    {outcome.note !== null ? <p className="outcome-note">{outcome.note}</p> : null}
  </div>;
}

export function OutcomeCorrections({ data, label, retention, generation }: {
  readonly data: JobOutcomeList;
  readonly label: LabelOutcome;
  readonly retention?: CorrectionRetention | undefined;
  readonly generation?: number | undefined;
}) {
  const tenantId = useTenantId();
  const local = useRef<CorrectionRetention>({ actions: new Map(), reviews: new Map() });
  const histories = new Map((data.correctionHistory ?? []).map((item) => [item.original.outcomeId, item]));
  const effective = new Map(data.outcomes.map((item) => [item.outcomeId, item]));
  const facts = (data.correctableOutcomeIds ?? []).flatMap((id) => {
    const history = histories.get(id);
    const original = history?.original ?? effective.get(id);
    return original && (generation === undefined || original.interviewPrepGeneration === generation)
      ? [{ original, corrections: history?.corrections ?? [] }] : [];
  });
  if (!facts.length) return null;
  return <section aria-label="Manual outcome corrections">
    <h3>Manual outcome corrections</h3>
    {facts.map(({ original, corrections }) => {
      const key = JSON.stringify([tenantId, data.reviewDatabaseId, data.jobKey, original.outcomeId]);
      return <OutcomeCorrectionReview key={key} reviewKey={key} original={original} corrections={corrections}
        databaseId={data.reviewDatabaseId} jobId={data.jobKey} label={label} retention={retention ?? local.current} />;
    })}
  </section>;
}

function OutcomeCorrectionReview({ original, corrections, databaseId, jobId, reviewKey, label, retention }: OutcomeCorrectionHistory & {
  readonly jobId: string;
  readonly databaseId: string;
  readonly reviewKey: string;
  readonly label: LabelOutcome;
  readonly retention: CorrectionRetention;
}) {
  const [expanded, setExpanded] = useState(false);
  const head = corrections.at(-1);
  const effective = head ? head.replacement : original;
  const status = head?.action === "void" ? "Voided" : head ? "Superseded" : "Effective";
  return <details className="outcome-correction" open={expanded} onToggle={(event) => {
    setExpanded(event.currentTarget.open);
  }}>
    <summary>Correct {label(original.kind)} · {formatDateTime(original.occurredAt)} · {status}</summary>
    {expanded ? <>
      <p>Original record · {status}</p>
      <Fact outcome={original} label={label} />
      {corrections.length ? <ol aria-label="Correction history">
        {corrections.map((correction, index) => <li key={correction.correctionId}>
          <strong>{correction.action === "void" ? "Voided" : correction === head ? "Replacement · Effective" : "Replacement · Superseded"}</strong>
          {" · "}<time dateTime={correction.recordedAt}>{formatDateTime(correction.recordedAt)}</time>
          <p className="outcome-note">{correction.reason}</p>
          {correction.replacement ? <Fact outcome={correction.replacement} label={label} /> : null}
          <span className="meta">Correction {index + 1} by you · {correction.correctionId}</span>
        </li>)}
      </ol> : null}
      <CorrectionForm key={head?.correctionId ?? original.outcomeId} databaseId={databaseId} jobId={jobId} original={original}
        effective={effective} headId={head?.correctionId ?? null} reviewKey={reviewKey} label={label} retention={retention} />
    </> : null}
  </details>;
}

function CorrectionForm({ databaseId, jobId, original, effective, headId, reviewKey, label, retention }: {
  readonly jobId: string;
  readonly databaseId: string;
  readonly original: ApplicationOutcome;
  readonly effective: ApplicationOutcome | null;
  readonly headId: string | null;
  readonly reviewKey: string;
  readonly label: LabelOutcome;
  readonly retention: CorrectionRetention;
}) {
  const fieldId = useId();
  const correction = useCorrectApplicationOutcomeMutation();
  const retry = useRetryableAction<OutcomeCorrectionRequest>(reviewKey, retention.actions);
  const [preview, setPreview] = useState<OutcomeCorrectionRequest | null>(() => retention.reviews.get(reviewKey) ?? null);
  const [invalid, setInvalid] = useState<string | null>(null);
  const basis = effective ?? original;
  const lockedKind = original.interviewPrepGeneration !== null;
  const form = useForm({
    defaultValues: {
      action: (effective ? "void" : "supersede") as "void" | "supersede",
      kind: basis.kind, occurredAt: "", note: basis.note ?? "", reason: "",
    },
    onSubmit: ({ value }) => {
      const date = value.action === "supersede" && value.occurredAt ? new Date(value.occurredAt) : null;
      if (date && Number.isNaN(date.getTime())) {
        setInvalid("Enter a valid replacement date and time.");
        return;
      }
      const draft = { action: value.action, expectedHeadId: headId, requestId: retry.requestId, reason: value.reason };
      const parsed = OutcomeCorrectionRequestSchema.safeParse(value.action === "void" ? draft : {
        ...draft, replacement: { kind: value.kind, occurredAt: date?.toISOString() ?? basis.occurredAt, note: value.note || null },
      });
      setInvalid(parsed.success ? null : "Enter a correction reason and valid replacement details.");
      if (parsed.success) setPreview(parsed.data);
    },
  });
  function dismiss() {
    retention.reviews.delete(reviewKey);
    retry.newAction();
    correction.reset();
    setPreview(null);
  }
  async function confirm() {
    if (!preview) return;
    const body = retry.prepare(preview);
    retention.reviews.set(reviewKey, body);
    try {
      await correction.mutateAsync({ databaseId, jobId, originalId: original.outcomeId, body });
      if (retention.reviews.get(reviewKey) === body) dismiss();
    } catch { /* The same reviewed command remains available for an exact retry. */ }
  }
  if (preview) return <section aria-label="Review outcome correction">
    <h4>Review outcome correction</h4>
    {preview.action === "void" ? <p>This outcome will become void.</p> : <div>
      <strong>Replacement · {label(preview.replacement.kind)}</strong>{" · "}
      <time dateTime={preview.replacement.occurredAt}>{formatDateTime(preview.replacement.occurredAt)}</time>
      {preview.replacement.note ? <p className="outcome-note">{preview.replacement.note}</p> : null}
    </div>}
    <p>Reason · {preview.reason}</p>
    {correction.error ? <p role="alert">{correction.error.message}</p> : null}
    <Button type="button" disabled={correction.isPending} onClick={() => void confirm()}>
      {retry.pending ? "Retry reviewed correction" : "Confirm correction"}
    </Button>
    <Button type="button" variant="outline" disabled={correction.isPending} onClick={dismiss}>
      {retry.pending ? "Review current outcome" : "Back to correction"}
    </Button>
  </section>;
  return <form onSubmit={(event) => { event.preventDefault(); void form.handleSubmit(); }}>
    <form.Field name="action">{(field) => <Field>
      <FieldLabel htmlFor={`${fieldId}-action`}>Correction action</FieldLabel>
      <select id={`${fieldId}-action`} value={field.state.value} onChange={(event) => field.handleChange(
        event.currentTarget.value === "void" ? "void" : "supersede",
      )}>
        {effective ? <option value="void">Void outcome</option> : null}
        <option value="supersede">Record a replacement</option>
      </select>
    </Field>}</form.Field>
    <form.Subscribe selector={(state) => state.values.action}>{(action) => action === "supersede" ? <>
      {!lockedKind ? <form.Field name="kind">{(field) => <Field>
        <FieldLabel htmlFor={`${fieldId}-kind`}>Replacement outcome</FieldLabel>
        <select id={`${fieldId}-kind`} value={field.state.value} onChange={(event) => {
          const value = APPLICATION_OUTCOME_KINDS.find((kind) => kind === event.currentTarget.value);
          if (value) field.handleChange(value);
        }}>
          {APPLICATION_OUTCOME_KINDS.map((kind) => <option key={kind} value={kind}>{label(kind)}</option>)}
        </select>
      </Field>}</form.Field> : null}
      <form.Field name="occurredAt">{(field) => <Field>
        <FieldLabel htmlFor={`${fieldId}-date`}>Replacement date and time (optional)</FieldLabel>
        <Input id={`${fieldId}-date`} type="datetime-local" value={field.state.value} onChange={(event) => field.handleChange(event.currentTarget.value)} />
      </Field>}</form.Field>
      <form.Field name="note">{(field) => <Field>
        <FieldLabel htmlFor={`${fieldId}-note`}>Replacement note</FieldLabel>
        <Textarea id={`${fieldId}-note`} maxLength={4000} value={field.state.value} onChange={(event) => field.handleChange(event.currentTarget.value)} />
      </Field>}</form.Field>
    </> : null}</form.Subscribe>
    <form.Field name="reason">{(field) => <Field>
      <FieldLabel htmlFor={`${fieldId}-reason`}>Correction reason</FieldLabel>
      <Textarea id={`${fieldId}-reason`} required maxLength={400} value={field.state.value} onChange={(event) => field.handleChange(event.currentTarget.value)} />
    </Field>}</form.Field>
    {invalid ? <p role="alert">{invalid}</p> : null}
    <Button type="submit" variant="outline">Review correction</Button>
  </form>;
}
