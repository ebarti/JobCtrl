import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { z } from "zod";

import { useRuntimeHealth } from "../../runtime/index.js";
import { formatDateTime } from "../../../shared/lib/formatters.js";
import { createUnconfirmedWriteError, isUnconfirmedWrite } from "../../../shared/lib/unconfirmed-write.js";
import { usePorts } from "../../../shared/providers/PortsProvider.js";
import { useTenantId } from "../../../shared/providers/TenantProvider.js";
import { Button } from "../../../shared/ui/button.js";
import { employerWorkspaceKey } from "../queryKeys.js";

const watchReceipt = z.object({
  companyId: z.string().min(1),
  linkRevision: z.number().int().positive(),
  watch: z.object({ watched: z.boolean(), revision: z.number().int().nonnegative() }),
}).strict();

const employerWorkspace = watchReceipt.extend({
  name: z.string(),
  jobs: z.array(z.object({
    jobId: z.string().min(1), title: z.string(), sourceId: z.string(), location: z.string().nullable(), url: z.string(),
  })),
  responseHistory: z.array(z.object({
    jobId: z.string().min(1), appliedAt: z.string(), appliedOutcomeId: z.string().min(1),
    firstResponseAt: z.string().nullable(), firstResponseOutcomeId: z.string().min(1).nullable(),
    responseMinutes: z.number().nonnegative().nullable(),
  })).nullable(),
  contacts: z.array(z.object({
    contactId: z.string().min(1), displayName: z.string(), reviewId: z.string().min(1), reviewedAt: z.string(),
    reviewedJobId: z.string().min(1), contactRevision: z.number().int().positive(), companyLinkRevision: z.number().int().positive(),
  })).nullable(),
}).strict().nullable();

export function EmployerWorkspaceForJob({ jobId }: { readonly jobId: string }) {
  const tenant = useTenantId();
  const { http } = usePorts();
  const client = useQueryClient();
  const health = useRuntimeHealth();
  const databaseId = health.data?.databaseInstanceId;
  const path = `/v1/jobs/${encodeURIComponent(jobId)}/employer-workspace`;
  const key = employerWorkspaceKey(tenant);
  const query = useQuery({
    queryKey: [...key, jobId, databaseId],
    enabled: Boolean(databaseId && health.data?.mode !== "demo" && !health.isError),
    queryFn: async () => {
      if (!databaseId) throw new Error("The workspace identity is unavailable.");
      return employerWorkspace.parse(await http.json<unknown>("GET", path, { expectedDatabaseInstanceId: databaseId }));
    },
    meta: { suppressGlobalErrorToast: true },
  });
  const update = useMutation({
    mutationFn: async (target: NonNullable<z.infer<typeof employerWorkspace>>) => {
      if (!databaseId) throw new Error("The workspace identity is unavailable.");
      const expectedRevision = target.watch.revision;
      const watched = !target.watch.watched;
      const result = watchReceipt.safeParse(await http.json<unknown>("PATCH", path, {
        expectedDatabaseInstanceId: databaseId,
        body: { expectedLinkRevision: target.linkRevision, expectedRevision, watched },
      }));
      if (!result.success || result.data.companyId !== target.companyId || result.data.linkRevision !== target.linkRevision
          || result.data.watch.revision !== expectedRevision + 1 || result.data.watch.watched !== watched) {
        throw createUnconfirmedWriteError("PATCH", path, new Error("The response did not confirm the requested employer watch."));
      }
      return result.data;
    },
    onSettled: () => client.invalidateQueries({ queryKey: key }),
    meta: { suppressGlobalErrorToast: true },
  });

  if (query.isError && !query.data) return <p role="alert">Could not load the employer workspace.</p>;
  const workspace = query.data;
  if (!workspace) return null;
  const history = workspace.responseHistory;
  const recordedResponses = history?.filter(row => row.firstResponseAt !== null).length ?? 0;
  const titles = new Map(workspace.jobs.map(job => [job.jobId, job.title]));
  return <section className="section min-w-0" aria-label="Employer workspace">
    <h3>{workspace.name}</h3>
    <Button
      type="button"
      variant="outline"
      disabled={!databaseId || health.isError || query.isFetching || query.isError || update.isPending}
      onClick={() => update.mutate(workspace)}
    >
      {workspace.watch.watched ? "Stop watching employer" : "Watch employer"}
    </Button>
    {update.isError ? <p role="alert">{isUnconfirmedWrite(update.error)
      ? "The save could not be confirmed. Check the current watch setting before trying again."
      : "Could not update the employer watch. Check the current watch setting before trying again."}</p> : null}
    <details>
      <summary>Linked saved jobs ({workspace.jobs.length})</summary>
      <ul className="space-y-2">
        {workspace.jobs.map(job => <li key={job.jobId}>
          <div className="break-words"><Link to="/jobs/$jobId" params={{ jobId: job.jobId }}>{job.title}</Link></div>
          <div className="break-words">{[job.location, job.sourceId].filter(Boolean).join(" · ")}</div>
        </li>)}
      </ul>
    </details>
    {workspace.contacts ? <details>
      <summary>Reviewed contacts ({workspace.contacts.length})</summary>
      {workspace.contacts.length ? <ul className="space-y-2">
        {workspace.contacts.map(contact => <li key={contact.contactId} className="break-words">
          <strong>{contact.displayName || "Unnamed contact"}</strong>
          <div>
            Reviewed <time dateTime={contact.reviewedAt}>{formatDateTime(contact.reviewedAt)}</time>
            {" · "}<Link to="/jobs/$jobId" params={{ jobId: contact.reviewedJobId }} search={previous => ({ ...previous, jobTab: "people" })}>
              {titles.get(contact.reviewedJobId)}
            </Link>
          </div>
        </li>)}
      </ul> : <p>No current reviewed contacts.</p>}
    </details> : null}
    {history ? <details>
      <summary>My application responses</summary>
      <p>{recordedResponses} of {history.length} confirmed applications have a recorded employer response.</p>
      <ul className="space-y-2">
        {history.map(row => <li key={row.jobId} className="break-words">
          <Link to="/jobs/$jobId" params={{ jobId: row.jobId }} search={previous => ({ ...previous, jobTab: "application" })}>{titles.get(row.jobId)}</Link>
          <div>Applied <time dateTime={row.appliedAt}>{formatDateTime(row.appliedAt)}</time></div>
          {row.firstResponseAt && row.responseMinutes !== null ? <div>
            First recorded response <time dateTime={row.firstResponseAt}>{formatDateTime(row.firstResponseAt)}</time>
            {" · "}{Math.round(row.responseMinutes).toLocaleString()} minutes
          </div> : <div>Response unknown</div>}
        </li>)}
      </ul>
    </details> : null}
  </section>;
}
