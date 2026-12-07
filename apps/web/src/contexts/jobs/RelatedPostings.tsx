import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { z } from "zod";

import { usePorts } from "../../shared/providers/PortsProvider.js";
import { useTenantId } from "../../shared/providers/TenantProvider.js";
import { Button } from "../../shared/ui/button.js";
import { jobsKeys } from "./client.js";

const response = z.object({
  job_id: z.string(), posting_revision: z.number().nullable(), status: z.enum(["available", "model_unavailable", "index_incomplete", "posting_unavailable"]),
  neighbors: z.array(z.object({ job_id: z.string(), title: z.string(), company: z.string().nullable() })),
});

export function RelatedPostings({ jobId, postingRevision }: { jobId: string; postingRevision: number }) {
  const tenant = useTenantId();
  const { http } = usePorts();
  const [open, setOpen] = useState(false);
  const related = useQuery({
    queryKey: [...jobsKeys.detail(tenant, jobId), "neighbors", postingRevision],
    enabled: open,
    queryFn: async () => {
      const result = response.safeParse(await http.json<unknown>("GET", `/v1/jobs/${encodeURIComponent(jobId)}/neighbors`));
      if (!result.success || result.data.job_id !== jobId ||
          (result.data.status === "available" && result.data.posting_revision !== postingRevision)) {
        throw new Error("Related postings could not be verified for this posting revision.");
      }
      return result.data;
    },
    retry: false, meta: { suppressGlobalErrorToast: true },
  });
  return <details className="job-workspace-inspection" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>Similar saved postings</summary>
    {open && related.isPending ? <p role="status">Comparing saved descriptions…</p> : null}
    {related.error ? <p role="alert">{related.error.message} <Button size="sm" variant="outline" onClick={() => void related.refetch()}>Retry</Button></p> : null}
    {(related.data?.status === "model_unavailable" || related.data?.status === "index_incomplete") ? <p>Posting similarity is unavailable.</p> : null}
    {related.data?.status === "posting_unavailable" ? <p>A complete saved description is required to compare postings.</p> : null}
    {related.data?.status === "available" ? related.data.neighbors.length ? <ul>
      {related.data.neighbors.map((job) => <li key={job.job_id}><Link className="underline underline-offset-4" to="/jobs/$jobId" params={{ jobId: job.job_id }} search={(previous) => ({ ...previous, jobTab: "fit" })}>{job.title}{job.company ? ` · ${job.company}` : ""}</Link></li>)}
    </ul> : <p>No similar saved postings found.</p> : null}
  </details>;
}
