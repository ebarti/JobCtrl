import { useForm } from "@tanstack/react-form";
import { useState } from "react";
import { z } from "zod";

import { Button } from "../../../shared/ui/button.js";
import { type ProfileSourceDecision, useProfileSourceActions, useProfileSourceHistory, useProfileSources } from "../hooks/useProfileSources.js";
import "../../../styles/redesign-profile-evidence.css";
import "../../../styles/panel-inset.css";

const textSchema = z.string().refine((value) => value.trim().length > 0);
const decisionLabels: Record<string, string> = {
  authored: "Authored",
  unconfirmed: "Pending review",
  review_required: "Review required",
  confirmed: "Confirmed",
  rejected: "Rejected",
  deferred: "Deferred",
  disputed: "Disputed",
  cannot_confirm: "Cannot confirm",
};
const sourceActions = [
  { decision: "confirm", status: "confirmed", label: "Confirm exact source" },
  { decision: "reject", status: "rejected", label: "Reject source" },
  { decision: "defer", status: "deferred", label: "Defer source" },
] as const;
const evidenceActions = [
  { decision: "dispute", status: "disputed", label: "Mark disputed" },
  { decision: "cannot_confirm", status: "cannot_confirm", label: "Cannot confirm" },
] as const;
const reviewStatuses: Partial<Record<string, string>> = Object.fromEntries(
  [...sourceActions, ...evidenceActions].map(({ decision, status }) => [decision, status]),
);
const allEvidenceActions = [...sourceActions, ...evidenceActions];

function SourceReviewHistory({ sourceId }: { sourceId: string }) {
  const [open, setOpen] = useState(false);
  const history = useProfileSourceHistory(sourceId, open);
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Review history</summary>
      {open && history.isPending ? <p>Loading review history…</p> : null}
      {open && history.error ? <p role="alert">{history.error.message}</p> : null}
      {open && history.data?.reviews.length === 0 ? <p>No decisions recorded.</p> : null}
      {open && history.data?.reviews.length ? <ol>{history.data.reviews.map((review) => {
        const status = reviewStatuses[review.decision] ?? review.decision;
        return (
          <li key={review.review_id}>
            <strong>{decisionLabels[status] ?? status} · Revision {review.reviewed_revision}</strong>
            <p>{review.exact_text}</p>
          </li>
        );
      })}</ol> : null}
    </details>
  );
}
export function ProfileEvidencePanel({ search = "", focusSourceId = "" }: { search?: string; focusSourceId?: string }) {
  const query = useProfileSources(); const { add, decide } = useProfileSourceActions(); const [validation, setValidation] = useState("");
  const needle = search.trim().toLocaleLowerCase();
  const visibleSources = query.data?.sources.filter((source) =>
    (!focusSourceId || source.source_id === focusSourceId)
    && (!needle || `${source.text}\n${source.source_id}\n${source.kind}`.toLocaleLowerCase().includes(needle))) ?? [];
  const form = useForm({ defaultValues: { text: "" }, onSubmit: async ({ value }) => {
    const parsed = textSchema.safeParse(value.text);
    if (!parsed.success || !query.data || query.data.profileVersion === null) { setValidation("Enter a source and save a profile first."); return; }
    setValidation("");
    try { await add.mutateAsync({ expectedProfileVersion: query.data.profileVersion, source: { kind: "attachment", text: parsed.data } }); form.reset(); } catch { /* Retain source text for retry. */ }
  } });
  return <section className="card profile-evidence-panel panel-inset" aria-labelledby="profile-evidence-title">
    <h2 id="profile-evidence-title">Profile sources</h2>
    <p>Review the recorded evidence and its confirmation. Save changed Profile evidence first; saving alone does not confirm it. Confirming a source is an explicit decision about its exact saved text and revision.</p>
    {query.isPending ? <p>Loading sources…</p> : null}
    {query.error ? <p role="alert">{query.error.message}</p> : null}
    {query.data === null || query.data?.profileVersion === null ? <p>Save a profile before adding or reviewing sources.</p> : null}
    {query.data && query.data.profileVersion !== null ? <>
      {visibleSources.length ? <ul>{visibleSources.map((source) => {
        const isAchievementEvidence = source.kind === "evidence" && source.origin === "profile";
        const unresolved = source.confirmation === "disputed" || source.confirmation === "cannot_confirm";
        const actions = isAchievementEvidence ? allEvidenceActions : sourceActions;
        const review = (decision: ProfileSourceDecision) => {
          decide.mutate({ source, profileVersion: query.data!.profileVersion!, decision });
        };
        return (
          <li key={source.source_id} id={`source-${source.source_id}`}>
            <h3>{source.kind} · {decisionLabels[source.confirmation] ?? source.confirmation}</h3>
            <p>{source.text}</p>
            <p className="muted">Source {source.source_id}, revision {source.revision}{source.origin ? ` · ${source.origin}` : ""}</p>
            {unresolved ? <p>Excluded from new assessments and wording. Confirm or reject the exact saved evidence to resolve the review.</p> : null}
            <div className="profile-evidence-panel__actions">
              {actions.map(({ decision, status, label }) => (
                <Button
                  key={decision}
                  type="button"
                  variant={decision === "confirm" ? "default" : "outline"}
                  disabled={decide.isPending || source.confirmation === status || (decision === "defer" && unresolved)}
                  onClick={() => review(decision)}
                >
                  {label}
                </Button>
              ))}
            </div>
            {isAchievementEvidence ? <SourceReviewHistory sourceId={source.source_id} /> : null}
          </li>
        );
      })}</ul> : <p>{search || focusSourceId ? "No sources match this filter or source ID." : "No sources recorded."}</p>}
      <details className="profile-evidence-panel__add"><summary>Add supporting source</summary><form onSubmit={(event) => { event.preventDefault(); event.stopPropagation(); void form.handleSubmit(); }}>
        <form.Field name="text">{(field) => <label>Source text<textarea value={field.state.value} onBlur={field.handleBlur} onChange={(event) => field.handleChange(event.currentTarget.value)} /></label>}</form.Field>
        <Button type="submit" disabled={add.isPending}>Add source</Button>
      </form></details>
    </> : null}
    {validation ? <p role="alert">{validation}</p> : null}
    {add.error || decide.error ? <p role="alert">{(add.error ?? decide.error)?.message} Saved sources remain available; reload before retrying a stale decision.</p> : null}
  </section>;
}
