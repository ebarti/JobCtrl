import { useForm } from "@tanstack/react-form";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useId, useState } from "react";
import { z } from "zod";

import { createUnconfirmedWriteError } from "../../shared/lib/unconfirmed-write.js";
import { usePorts } from "../../shared/providers/PortsProvider.js";
import { useTenantId } from "../../shared/providers/TenantProvider.js";
import { Button } from "../../shared/ui/button.js";
import { Input } from "../../shared/ui/input.js";
import { useRuntimeHealth } from "../runtime/index.js";
import { jobsKeys } from "./client.js";

const exactUrl = z.string().trim().url().max(8192).startsWith("https://");
const storedSource = z.object({ board: z.string(), post_id: z.string(), url: exactUrl, record_url: exactUrl,
  posting_revision: z.number(), observed_at: z.string() });
const employerPostings = z.object({
  sources: z.array(z.union([
    storedSource.extend({ provider: z.literal("greenhouse").default("greenhouse"), internal_job_id: z.string(), requisition_id: z.string().nullable() }),
    storedSource.extend({ provider: z.literal("ashby"), application_url: exactUrl, evidence_hash: z.string() }),
  ])),
  source_conflicts: z.array(z.object({ observation_id: z.string(), observed_url: z.string(), accepted_url: z.string() })).optional(),
  related_jobs: z.array(z.object({ job_id: z.string(), title: z.string(), company: z.string(), location: z.string().nullish() })),
});

export function EmployerPostingSourcesPanel({ jobId, postingRevision }: {
  readonly jobId: string; readonly postingRevision: number;
}) {
  const { http } = usePorts();
  const tenant = useTenantId();
  const health = useRuntimeHealth();
  const client = useQueryClient();
  const help = useId();
  const [open, setOpen] = useState(false);
  const [validation, setValidation] = useState("");
  const canVerify = health.data?.capabilities?.includes("jobs.employer_postings") === true;
  const database = health.data?.databaseInstanceId;
  const path = `/v1/jobs/${encodeURIComponent(jobId)}/employer-postings`;
  const queryKey = [...jobsKeys.employerPostings(tenant), database, jobId] as const;
  const sources = useQuery({
    queryKey,
    enabled: canVerify && open && Boolean(database),
    queryFn: async () => {
      if (!database) throw new Error("The current workspace could not be verified.");
      return employerPostings.parse(await http.json<unknown>("GET", path, { expectedDatabaseInstanceId: database }));
    },
    meta: { suppressGlobalErrorToast: true },
  });
  const verify = useMutation({
    mutationFn: async (url: string) => {
      if (!database) throw new Error("The current workspace could not be verified.");
      const result = employerPostings.safeParse(await http.json<unknown>("POST", path, {
        expectedDatabaseInstanceId: database, body: { url, expectedRevision: postingRevision },
      }));
      if (!result.success) throw createUnconfirmedWriteError("POST", path, result.error);
      return result.data;
    },
    onSettled: () => client.invalidateQueries({ queryKey: jobsKeys.employerPostings(tenant) }),
    meta: { suppressGlobalErrorToast: true },
  });
  const form = useForm({ defaultValues: { url: "" }, onSubmit: async ({ value, formApi }) => {
    setValidation("");
    const url = exactUrl.safeParse(value.url);
    if (!url.success) {
      setValidation("Enter a complete HTTPS job posting URL.");
      return;
    }
    try {
      await verify.mutateAsync(url.data);
      formApi.reset();
    } catch { /* The mutation error is shown with the last verified sources. */ }
  } });

  if (!canVerify) return null;
  const greenhouse = sources.data?.sources.filter(source => source.provider === "greenhouse") ?? [];
  const ashby = sources.data?.sources.find(source => source.provider === "ashby");
  return <details onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>Employer posting sources</summary>
    <div className="mt-2 grid gap-3">
      {sources.isFetching && !sources.data ? <p>Loading verified sources…</p> : null}
      {sources.error ? <p role="alert">{sources.error.message}</p> : null}
      {sources.data?.source_conflicts?.length ? <div role="status">
        <p>These postings describe the same verified opening differently. JobCtrl kept the accepted description.</p>
        <p className="break-all">Accepted posting · {sources.data.source_conflicts[0]?.accepted_url}</p>
        <ul aria-label="Conflicting posting observations">
          {sources.data.source_conflicts.map(source => <li className="break-all" key={source.observation_id}>{source.observed_url}</li>)}
        </ul>
      </div> : null}
      {greenhouse.length ? <div>
        <p>Greenhouse vacancy {greenhouse[0]?.internal_job_id}</p>
        <ul aria-label="Verified Greenhouse posts">
          {greenhouse.map((source) => <li key={`${source.board}:${source.post_id}`}>
            <a className="underline" href={source.url} target="_blank" rel="noreferrer">{source.board} · post {source.post_id}</a>
            {source.requisition_id ? ` · Requisition ${source.requisition_id}` : ""}
            {" · "}<a className="underline" href={source.record_url} target="_blank" rel="noreferrer">Verification record</a>
          </li>)}
        </ul>
      </div> : null}
      {ashby ? <p>Ashby opening <a className="underline" href={ashby.record_url} target="_blank" rel="noreferrer">{ashby.board} · post {ashby.post_id}</a></p> : null}
      {sources.data?.related_jobs.length ? <div>
        <p>Saved jobs for the same verified opening</p>
        <ul aria-label="Saved jobs for the same verified opening">{sources.data.related_jobs.map((job) => <li key={job.job_id}>
          <Link className="underline" to="/jobs/$jobId" params={{ jobId: job.job_id }}>{[job.company, job.title, job.location].filter(Boolean).join(" · ")}</Link>
        </li>)}</ul>
      </div> : null}
      <form className="grid gap-2" onSubmit={(event) => { event.preventDefault(); void form.handleSubmit(); }}>
        <p id={help}>Link the exact Greenhouse or Ashby posting for this saved job.</p>
        <form.Field name="url">{(field) => <label className="grid gap-1">Employer posting URL
          <Input type="url" name={field.name} value={field.state.value} aria-describedby={help} required
            onBlur={field.handleBlur} onChange={(event) => field.handleChange(event.currentTarget.value)} />
        </label>}</form.Field>
        <Button className="justify-self-start" type="submit" variant="outline" disabled={!database || verify.isPending}>Verify and link</Button>
      </form>
      {validation || verify.error ? <p role="alert">{validation || verify.error?.message}</p> : null}
      {verify.isSuccess && !validation ? <p role="status">Verified employer posting saved.</p> : null}
    </div>
  </details>;
}
