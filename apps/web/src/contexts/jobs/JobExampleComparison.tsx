import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { z } from "zod";

import { usePorts } from "../../shared/providers/PortsProvider.js";
import { useTenantId } from "../../shared/providers/TenantProvider.js";
import { Button } from "../../shared/ui/button.js";
import { jobsKeys } from "./client.js";
import { pageSchema, type ReviewRow } from "./reviewQueueData.js";

const action = "jobs.compare_example";
const pageSize = 25;
const identitySchema = z.object({
  jobId: z.string(), postingRevision: z.number(), jobStateRevision: z.number(), reviewVersion: z.number(),
});
const resultSchema = z.object({
  candidate: identitySchema, example: identitySchema, criteria: z.string(),
  verdict: z.enum(["similar", "different", "insufficient"]),
  explanation: z.string(),
  citations: z.array(z.object({ source_id: z.enum(["candidate:description", "example:description"]), quote: z.string() })),
  provenance: z.object({ provider: z.string(), model: z.string() }), profileRevision: z.null(),
});
const admissionSchema = z.object({ runId: z.string().min(1), workflowId: z.string().min(1), status: z.string() });
const runSchema = z.object({
  runId: z.string(), action: z.literal(action), status: z.string(), errorCode: z.string().nullable(),
  result: resultSchema.nullable(),
});
const statuses = { similar: "Similar for these criteria", different: "Different for these criteria", insufficient: "Insufficient evidence" };

function identity(job: ReviewRow) {
  return {
    jobId: job.jobId, postingRevision: job.currentPostingRevision,
    jobStateRevision: job.jobStateRevision, reviewVersion: job.reviewVersion,
  };
}

export function JobExampleComparison({ candidate, databaseId, close }: {
  candidate: ReviewRow; databaseId: string; close: () => void;
}) {
  const tenant = useTenantId();
  const { http, requestIdentity } = usePorts();
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [exampleId, choose] = useState("");
  const [criteria, setCriteria] = useState("");
  const [offset, setOffset] = useState(0);
  useEffect(() => { heading.current?.focus(); }, []);

  const examples = useQuery({
    queryKey: [...jobsKeys.review(tenant), databaseId, "comparison-examples", offset],
    queryFn: async () => pageSchema.parse(await http.json<unknown>("GET", "/v1/jobs/review-queue", {
      expectedDatabaseInstanceId: databaseId, query: { decision: "saved", offset, limit: pageSize },
    })),
    retry: false,
    meta: { suppressGlobalErrorToast: true },
  });
  const selected = examples.data?.jobs.find((job) => job.jobId === exampleId);
  const current = selected && selected.postingRevision === selected.currentPostingRevision ? selected : undefined;
  const start = useMutation({
    mutationFn: async (example: ReviewRow) => {
      const body = { candidate: identity(candidate), example: identity(example), criteria: criteria.trim() };
      // The exact same selection and criteria reconcile to their previous durable receipt.
      const key = await requestIdentity.fingerprint(JSON.stringify(body));
      const receipt = admissionSchema.safeParse(await http.json<unknown>("POST", "/v1/actions/" + action, {
        body, idempotencyKey: action + ":" + key, expectedDatabaseInstanceId: databaseId,
      }));
      if (!receipt.success) throw new Error("Could not verify admission. Retry the same comparison to recover its receipt.");
      return receipt.data.runId;
    },
    meta: { suppressGlobalErrorToast: true },
  });
  const read = useQuery({
    queryKey: [...jobsKeys.review(tenant), databaseId, action, start.data],
    enabled: Boolean(start.data),
    queryFn: async () => runSchema.parse(await http.json<unknown>("GET", "/v1/action-runs/" + encodeURIComponent(start.data ?? ""), {
      expectedDatabaseInstanceId: databaseId,
    })),
    retry: false,
    refetchInterval: (query) => query.state.data && !["succeeded", "failed", "cancelled"].includes(query.state.data.status) ? 1000 : false,
    meta: { suppressGlobalErrorToast: true },
  });
  const pending = start.isPending || Boolean(start.data && !read.isError && !["succeeded", "failed", "cancelled"].includes(read.data?.status ?? ""));
  const result = read.data?.result;
  const resultCurrent = result && current && JSON.stringify(identity(candidate)) === JSON.stringify(result.candidate)
    && JSON.stringify(identity(current)) === JSON.stringify(result.example) && criteria.trim() === result.criteria;

  function changePage(next: number) {
    setOffset(next);
    choose("");
  }

  return <section className="job-review__comparison" aria-labelledby={headingId}>
    <h3 id={headingId} ref={heading} tabIndex={-1}>Compare {candidate.title}</h3>
    <p>Send the two saved descriptions and your criteria to the configured model. This uses the Discovery budget.</p>
    <form onSubmit={(event) => {
      event.preventDefault();
      if (current && criteria.trim() && !pending && !examples.isFetching) start.mutate(current);
    }}>
      <label>Saved example
        <select value={exampleId} onChange={(event) => choose(event.currentTarget.value)} disabled={pending} required>
          <option value="">Choose an example</option>
          {examples.data?.jobs.map((job) => <option key={job.jobId} value={job.jobId}
            disabled={job.postingRevision !== job.currentPostingRevision}>{job.title}{job.postingRevision !== job.currentPostingRevision ? " (posting changed)" : ""}</option>)}
        </select>
      </label>
      {offset > 0 || examples.data?.hasMore ? <div className="toolbar" role="group" aria-label="Example pages">
        <Button type="button" size="sm" variant="outline" disabled={pending || examples.isFetching || offset === 0}
          onClick={() => changePage(offset - pageSize)}>Previous examples</Button>
        <Button type="button" size="sm" variant="outline" disabled={pending || examples.isFetching || !examples.data?.hasMore}
          onClick={() => changePage(offset + pageSize)}>Next examples</Button>
      </div> : null}
      <label>Comparison criteria
        <textarea disabled={pending} value={criteria} maxLength={500} required onChange={(event) => setCriteria(event.currentTarget.value)} />
      </label>
      <div className="toolbar">
        <Button type="submit" size="sm" disabled={pending || !current || !criteria.trim() || examples.isFetching}>Compare postings</Button>
        <Button type="button" size="sm" variant="outline" onClick={close}>Close comparison</Button>
      </div>
    </form>
    {examples.isPending ? <p role="status">Loading saved examples.</p> : null}
    {examples.data?.jobs.length === 0 ? <p>Save a job as an example to compare postings.</p> : null}
    {examples.isError ? <p role="alert">Could not load saved examples.{" "}
      <Button type="button" size="sm" variant="outline" onClick={() => void examples.refetch()}>Reload examples</Button>
    </p> : null}
    {pending ? <p role="status">Comparison in progress. You can check its run in Activity.</p> : null}
    {start.error ? <p role="alert">{start.error.message}</p> : null}
    {read.isError ? <p role="alert">Could not verify the comparison run.{" "}
      <Button type="button" size="sm" variant="outline" onClick={() => void read.refetch()}>Check run</Button>
    </p> : null}
    {read.data?.status === "failed" ? <p role="alert">The comparison was unavailable ({read.data.errorCode ?? "unknown error"}).</p> : null}
    {read.data?.status === "cancelled" ? <p role="status">The comparison was cancelled.</p> : null}
    {resultCurrent ? <div role="status">
      <h4>{statuses[result.verdict]}</h4>
      <p>{result.explanation}</p>
      <p>Posting version {result.candidate.postingRevision} and example version {result.example.postingRevision}.
        Compared by {result.provenance.provider} {result.provenance.model} using the two descriptions.</p>
      <ul>{result.citations.map((citation, index) => <li key={index}>
        <strong>{citation.source_id === "candidate:description" ? "Posting" : "Saved example"}</strong>
        <blockquote>{citation.quote}</blockquote>
      </li>)}</ul>
    </div> : result ? <p role="status">This result belongs to an earlier selection or criteria.</p> : null}
  </section>;
}
