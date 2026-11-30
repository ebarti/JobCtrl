import { Button } from "../../../shared/ui/button.js";
import { Admission, Reviews, usePracticeRead, usePracticeWrite, type Edition } from "../round-practice.js";

const labels: Record<string, string> = { answered: "What the answer addressed", improvement: "One refinement",
  nextQuestion: "Question for a retry", panelReading: "Panel reading", candidateReading: "Candidate reading",
  unresolved: "What remains uncertain", nextChange: "One change for next time" };

export function ReviewPanel({ round, suffix, kind, sourceLabels, allowRequest = true }: {
  round: Edition; suffix: string; kind: "rehearsal" | "debrief"; sourceLabels: Record<string, string>; allowRequest?: boolean;
}) {
  const list = usePracticeRead(round, suffix, Reviews, true, (data) => data.reviews.some((review) => review.status === "pending"));
  const request = usePracticeWrite(round, Admission);
  const rows = list.data?.reviews ?? [];
  const pending = rows.some((review) => review.status === "pending");
  return <section aria-label="Source-bound feedback" className="grid gap-2">
    <h4 data-typography="component-title">{kind === "rehearsal" ? "Feedback on this answer" : "Review the feedback claim"}</h4>
    {allowRequest ? <><p className="muted">{kind === "rehearsal" ? "Requesting feedback sends this question and saved answer" : "Requesting a review sends the feedback claim and supplied speaker turns"} to your configured model.</p>
      <Button type="button" variant="outline" className="justify-self-start" disabled={!list.data || Boolean(list.error) || pending || request.isPending} onClick={() => request.mutate({
        method: "POST", suffix, body: { reviewNumber: rows.length + 1 },
      })}>{rows.length ? "Request a new review" : "Request feedback"}</Button></> : null}
    {list.error || request.error ? <div role="alert">{(list.error ?? request.error)?.message} <Button type="button" variant="ghost" onClick={() => void list.refetch()}>Check review history</Button></div> : null}
    {pending ? <p role="status">Feedback requested. You can leave and reopen the saved review.</p> : null}
    {rows.map((review) => <article key={review.runId}>{review.feedback ? <>
      {Object.entries(review.feedback).map(([key, value]) => <div key={key}><strong>{labels[key] ?? key}</strong><p>{value.text}</p>
        {value.citations.map((ref, i) => <blockquote key={i}>{sourceLabels[ref.source_id] ?? ref.source_id} · “{ref.quote}”</blockquote>)}</div>)}
      <details><summary>Feedback receipt</summary><p className="break-all">{review.receipt?.provider} · {review.receipt?.model} · {review.receipt?.lane} · {review.receipt?.prompt_version} · {review.receipt?.receipt_id}</p></details>
    </> : review.status === "failed" || review.status === "cancelled" ? <p role="status">Review {review.status} · {review.failure ?? "unavailable"}</p> : null}</article>)}
  </section>;
}
