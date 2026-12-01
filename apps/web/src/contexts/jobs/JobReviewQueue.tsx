import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { z } from "zod";

import { useRuntimeHealth } from "../runtime/index.js";
import { usePorts } from "../../shared/providers/PortsProvider.js";
import { useTenantId } from "../../shared/providers/TenantProvider.js";
import { Button } from "../../shared/ui/button.js";
import { jobsKeys } from "./client.js";
import { JobExampleComparison } from "./JobExampleComparison.js";
import { pageSchema, type ReviewRow } from "./reviewQueueData.js";
import "./job-review.css";

const decisions = z.enum(["pending", "saved", "skipped"]);
type Decision = z.infer<typeof decisions>;
const receiptSchema = z.object({
  jobId: z.string(),
  decision: decisions,
  reviewVersion: z.number().int().positive(),
  decidedAt: z.string(),
});
const pageSize = 10;

const viewLabels = { pending: "To review", saved: "Saved examples", skipped: "Skipped jobs" };
const emptyLabels = { pending: "No jobs to review on this page.", saved: "No saved examples on this page.", skipped: "No skipped jobs on this page." };
const confirmations = { pending: "Returned to the review queue.", saved: "Saved as an example.", skipped: "Skipped." };

function RecordedDate({ date }: { date: string }) {
  return <time dateTime={date}>{new Date(date).toLocaleDateString()}</time>;
}

export function JobReviewQueue() {
  const health = useRuntimeHealth();
  const tenant = useTenantId();
  const { http } = usePorts();
  const client = useQueryClient();
  const heading = useRef<HTMLHeadingElement>(null);
  const headingId = useId();
  const [open, setOpen] = useState(false);
  const [decision, setDecision] = useState<Decision>("pending");
  const [offset, setOffset] = useState(0);
  const [comparisonJobId, chooseComparisonJob] = useState<string>();
  const [notice, setNotice] = useState("");
  const available = health.data?.capabilities?.includes("jobs.curated_review") === true;
  const databaseInstanceId = health.data?.databaseInstanceId;
  const review = useQuery({
    queryKey: [...jobsKeys.review(tenant), databaseInstanceId, decision, offset],
    enabled: available && open && Boolean(databaseInstanceId),
    queryFn: async () => {
      if (!databaseInstanceId) throw new Error("The current workspace could not be verified.");
      return pageSchema.parse(await http.json<unknown>("GET", "/v1/jobs/review-queue", {
        expectedDatabaseInstanceId: databaseInstanceId,
        query: { decision, offset, limit: pageSize },
      }));
    },
    retry: false,
    meta: { suppressGlobalErrorToast: true },
  });
  const save = useMutation({
    mutationFn: async ({ job, next }: { job: ReviewRow; next: Decision }) => {
      if (!databaseInstanceId) throw new Error("The current workspace could not be verified.");
      const receipt = receiptSchema.parse(await http.json<unknown>("PUT", `/v1/jobs/${encodeURIComponent(job.jobId)}/review-decision`, {
        expectedDatabaseInstanceId: databaseInstanceId,
        body: {
          decision: next,
          postingRevision: job.currentPostingRevision,
          jobStateRevision: job.jobStateRevision,
          reviewVersion: job.reviewVersion,
        },
      }));
      if (receipt.jobId !== job.jobId || receipt.decision !== next || receipt.reviewVersion !== job.reviewVersion + 1) {
        throw new Error("The review decision could not be verified.");
      }
      return receipt;
    },
    onSuccess: (receipt) => {
      setOffset(0);
      setNotice(confirmations[receipt.decision]);
      heading.current?.focus();
    },
    onSettled: () => client.invalidateQueries({ queryKey: jobsKeys.review(tenant) }),
    meta: { suppressGlobalErrorToast: true },
  });

  if (!available) return null;
  const writeDisabled = !databaseInstanceId || save.isPending || review.isFetching || review.isError;
  const comparisonJob = decision === "pending" && comparisonJobId
    ? review.data?.jobs.find((job) => job.jobId === comparisonJobId)
    : undefined;
  const canCompare = health.data?.capabilities?.includes("jobs.compare_example") === true;
  function decide(job: ReviewRow, next: Decision) {
    setNotice("");
    save.mutate({ job, next });
  }

  return <details className="jobs-intake" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>Review saved jobs</summary>
    <section className="card job-review" aria-labelledby={headingId}>
      <h2 id={headingId} ref={heading} tabIndex={-1}>Job review queue</h2>
      <p>Save postings that represent roles you want to find again, or skip them. These choices only affect this queue.</p>
      <label className="job-review__filter">Show
        <select value={decision} onChange={(event) => {
          setDecision(decisions.parse(event.currentTarget.value));
          setOffset(0);
          setNotice("");
          save.reset();
        }} disabled={save.isPending}>
          {decisions.options.map((option) => <option value={option} key={option}>{viewLabels[option]}</option>)}
        </select>
      </label>
      {notice ? <p role="status">{notice}</p> : null}
      {review.isError ? <p role="alert">Could not load the review queue.{" "}
        <Button type="button" size="sm" variant="outline" onClick={() => void review.refetch()}>Reload review queue</Button>
      </p> : null}
      {save.isError ? <p role="alert">{save.error.message} Check the current decision before trying again.</p> : null}
      {open && review.isPending ? <p role="status">Loading jobs for review.</p> : null}
      {review.data?.jobs.length === 0 ? <p>{emptyLabels[decision]}</p> : null}
      {review.data?.jobs.length ? <ul>
        {review.data.jobs.map((job) => <li key={job.jobId}>
          <article aria-label={job.title}>
            <h3><Link to="/jobs/$jobId" params={{ jobId: job.jobId }}>{job.title}</Link></h3>
            {job.company || job.location ? <p>{[job.company, job.location].filter(Boolean).join(" · ")}</p> : null}
            <p className="muted">Source {job.sourceId} · Posting version {job.postingRevision} · Observed <RecordedDate date={job.observedAt} /></p>
            {decision !== "pending" && job.decidedAt ? <p>
              {decision === "saved" ? "Saved" : "Skipped"} on <RecordedDate date={job.decidedAt} />.
              {job.postingRevision !== job.currentPostingRevision ? " The posting has changed since this decision." : ""}
            </p> : null}
            <div className="toolbar">
              {decision === "pending" ? <>
                <Button type="button" size="sm" disabled={writeDisabled} onClick={() => decide(job, "saved")}>Save as example</Button>
                <Button type="button" size="sm" variant="outline" disabled={writeDisabled} onClick={() => decide(job, "skipped")}>Skip</Button>
                {canCompare ? <Button type="button" size="sm" variant="outline"
                  disabled={writeDisabled} onClick={() => chooseComparisonJob(job.jobId)}>Compare with saved example</Button> : null}
              </> : <Button type="button" size="sm" variant="outline" disabled={writeDisabled} onClick={() => decide(job, "pending")}>Return to review</Button>}
            </div>
          </article>
        </li>)}
      </ul> : null}
      {comparisonJob && canCompare && databaseInstanceId ? <JobExampleComparison
        key={JSON.stringify([databaseInstanceId, comparisonJob.jobId, comparisonJob.currentPostingRevision, comparisonJob.jobStateRevision, comparisonJob.reviewVersion])}
        candidate={comparisonJob} databaseId={databaseInstanceId} close={() => chooseComparisonJob(undefined)}
      /> : null}
      {offset > 0 || review.data?.hasMore ? <div className="toolbar" role="group" aria-label="Review pages">
        <Button type="button" size="sm" variant="outline" disabled={offset === 0 || writeDisabled}
          onClick={() => setOffset((value) => value - pageSize)}>Previous page</Button>
        <Button type="button" size="sm" variant="outline" disabled={!review.data?.hasMore || writeDisabled}
          onClick={() => setOffset((value) => value + pageSize)}>Next page</Button>
      </div> : null}
    </section>
  </details>;
}
