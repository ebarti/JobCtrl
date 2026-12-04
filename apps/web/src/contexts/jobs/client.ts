import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";

import type { FeatureEventHandler } from "../../shared/ports/FeatureEvents.js";
import { createUnconfirmedWriteError } from "../../shared/lib/unconfirmed-write.js";
import { requestWorkspace } from "../../shared/lib/useSessionRequestIdentity.js";
import { usePorts } from "../../shared/providers/PortsProvider.js";
import { useTenantId } from "../../shared/providers/TenantProvider.js";
import { useJobGridSelectionStore } from "./gridSelection.js";

const jobSchema = z.object({
  job_id: z.string(), revision: z.number(), source_id: z.string(), source_revision: z.number(), source_hash: z.string(),
  title: z.string(), company: z.string().nullable().optional(), description: z.string(),
  location: z.string().nullable().optional(), url: z.string(), application_url: z.string().nullable().optional(),
  active_state: z.string().optional(), observed_at: z.string().optional(), provenance: z.unknown().optional(),
  hidden: z.boolean(), deleted: z.boolean(), state_revision: z.number(),
}).passthrough();
const listSchema = z.object({ jobs: z.array(jobSchema), total: z.number(), offset: z.number(), limit: z.number() }).passthrough();
export type PostingSnapshot = z.infer<typeof jobSchema>;
export const jobsKeys = {
  all: (tenantId: string) => ["tenant", tenantId, "jobs"] as const,
  lists: (tenantId: string) => [...jobsKeys.all(tenantId), "list"] as const,
  urlImports: (tenantId: string) => [...jobsKeys.all(tenantId), "url-imports"] as const,
  refreshes: (tenantId: string) => [...jobsKeys.all(tenantId), "refresh"] as const,
  review: (tenantId: string) => [...jobsKeys.all(tenantId), "review"] as const,
  list: (tenantId: string, q: string, offset: number, limit: number, status: string, sort: string, direction: string) => [...jobsKeys.lists(tenantId), { q, offset, limit, status, sort, direction }] as const,
  detail: (tenantId: string, jobId: string) => [...jobsKeys.all(tenantId), "detail", jobId] as const,
  employerPostings: (tenantId: string) => [...jobsKeys.all(tenantId), "employer-postings"] as const,
};
function parseJob(value: unknown): PostingSnapshot {
  const parsed = jobSchema.safeParse(value);
  if (!parsed.success) throw new Error("The captured posting response is invalid.");
  return parsed.data;
}
function parseList(value: unknown) {
  const parsed = listSchema.safeParse(value);
  if (!parsed.success) throw new Error("The jobs list response is invalid.");
  return parsed.data;
}
export function useJobs(q: string, offset: number, limit: number, status = "active", sort = "created_at", direction = "desc") {
  const tenantId = useTenantId(); const { http } = usePorts();
  return useQuery({ queryKey: jobsKeys.list(tenantId, q, offset, limit, status, sort, direction),
    queryFn: async () => parseList(await http.json<unknown>("GET", "/v1/jobs", { query: { q, offset, limit, status, sort, direction, include_hidden: status === "hidden" || status === "deleted" || status === "all" } })),
    meta: { suppressGlobalErrorToast: true },
  });
}
export function useJob(jobId: string) {
  const tenantId = useTenantId(); const { http } = usePorts();
  return useQuery({ queryKey: jobsKeys.detail(tenantId, jobId),
    queryFn: async () => parseJob(await http.json<unknown>("GET", `/v1/jobs/${encodeURIComponent(jobId)}`)),
    meta: { suppressGlobalErrorToast: true },
  });
}
const availabilityRead = z.object({
  last_confirmed: z.object({ at: z.string(), state: z.string() }).nullable().optional(),
  last_attempt: z.object({ at: z.string(), outcome: z.string() }).nullable().optional(),
  availability: z.unknown(),
});
export function usePostingAvailability(jobId: string, enabled: boolean) {
  const tenantId = useTenantId();
  const { http } = usePorts();
  return useQuery({
    queryKey: [...jobsKeys.detail(tenantId, jobId), "availability"],
    queryFn: async () => availabilityRead.parse(await http.json("GET", `/v1/jobs/${encodeURIComponent(jobId)}/availability`)),
    enabled,
    meta: { suppressGlobalErrorToast: true },
  });
}
const refreshStatus = z.object({
  refresh: z.object({ runId: z.string(), status: z.string(), postingRevision: z.number(), errorCode: z.string().nullable(),
    waitReason: z.enum(["source_cooldown", "source_pacing"]).nullable(), retryAtEpochSeconds: z.number().nullable() }).nullable(),
});
const refreshAdmission = z.object({ runId: z.string().min(1) });

export function useJobActions(jobId?: string, refreshEnabled = false) {
  const tenantId = useTenantId(); const { http, requestIdentity } = usePorts(); const client = useQueryClient();
  const update = (job: PostingSnapshot) => {
    client.setQueryData<PostingSnapshot>(jobsKeys.detail(tenantId, job.job_id), (current) =>
      current && (current.revision > job.revision || current.state_revision > job.state_revision) ? current : job);
    void client.invalidateQueries({ queryKey: jobsKeys.lists(tenantId) });
  };
  const capture = useMutation({ mutationFn: async (body: { url: string; title: string; company: string; description: string; location: string }) =>
    parseJob(await http.json<unknown>("POST", "/v1/jobs/capture", { body })), onSuccess: update });
  const refreshKey = [...jobsKeys.refreshes(tenantId), jobId] as const;
  const latestRefresh = useQuery({
    queryKey: refreshKey, enabled: Boolean(jobId && refreshEnabled),
    queryFn: async () => refreshStatus.parse(await http.json("GET", `/v1/jobs/${encodeURIComponent(jobId ?? "")}/refresh`)).refresh,
    meta: { suppressGlobalErrorToast: true },
  });
  const refresh = useMutation({ mutationFn: async (revision: number) => {
    if (!jobId) throw new Error("No job selected.");
    const path = "/v1/actions/jobs.refresh";
    const { databaseInstanceId } = await requestWorkspace(http);
    const result = refreshAdmission.safeParse(await http.json<unknown>("POST", path, {
      body: { job_id: jobId, expectedRevision: revision }, idempotencyKey: requestIdentity.create(),
      expectedDatabaseInstanceId: databaseInstanceId,
    }));
    if (!result.success) throw createUnconfirmedWriteError("POST", path, result.error);
    return result.data;
  }, onSettled: () => client.invalidateQueries({ queryKey: refreshKey }) });
  const checkAvailability = useMutation({ mutationFn: async (revision: number) => {
    if (!jobId) throw new Error("No job selected.");
    return parseJob(await http.json<unknown>("POST", `/v1/jobs/${encodeURIComponent(jobId)}/availability`, { body: { expectedRevision: revision } }));
  }, onSuccess: update, onSettled: () => client.invalidateQueries({ queryKey: jobsKeys.detail(tenantId, jobId ?? "") }) });
  return { capture, refresh, latestRefresh, checkAvailability };
}
const deletionSelectionSchema = z.object({ selectionId: z.string(), jobIds: z.array(z.string()), count: z.number(), expiresAt: z.string(),
  retentionNotice: z.string(), retainedIndependentData: z.array(z.string()),
  jobs: z.array(z.object({ job_id: z.string(), title: z.string(), company: z.string().nullable() }).passthrough()),
}).passthrough();
const deletionReceiptSchema = z.object({
  ok: z.literal(true), jobIds: z.array(z.string()), affected: z.number().int().nonnegative(),
  deletionCommitted: z.literal(true), cleanupPending: z.boolean(), replayed: z.boolean(),
});
export type PermanentDeletionRequest = {
  readonly selectionId: string;
  readonly jobIds: readonly string[];
  readonly databaseInstanceId: string;
};
export function useJobBulkActions() {
  const tenantId = useTenantId(); const { http, session } = usePorts(); const client = useQueryClient();
  const bulk = useMutation({ mutationFn: (input: { action: "hide" | "unhide" | "delete" | "restore"; selected: readonly PostingSnapshot[] }) =>
    http.json<unknown>("POST", `/v1/jobs/bulk-${input.action}`, { body: { jobIds: input.selected.map((job) => job.job_id),
      expectedRevisions: Object.fromEntries(input.selected.map((job) => [job.job_id, job.revision])),
      expectedStateRevisions: Object.fromEntries(input.selected.map((job) => [job.job_id, job.state_revision])) } }),
    onSuccess: () => client.invalidateQueries({ queryKey: jobsKeys.all(tenantId) }),
  });
  const previewDelete = useMutation({ mutationFn: async (ids: readonly string[]) => {
    const { databaseInstanceId } = await requestWorkspace(http);
    const result = deletionSelectionSchema.safeParse(await http.json<unknown>("POST", "/v1/jobs/permanent-delete-selection", {
      body: { jobIds: ids }, expectedDatabaseInstanceId: databaseInstanceId,
    }));
    if (!result.success) throw new Error("The deletion selection could not be verified.");
    return { ...result.data, databaseInstanceId };
  } });
  const permanentDelete = useMutation({
    mutationFn: async ({ selectionId, jobIds, databaseInstanceId }: PermanentDeletionRequest) => {
      const path = "/v1/jobs/bulk-delete-permanent";
      const result = deletionReceiptSchema.safeParse(await http.json<unknown>("POST", path, {
        body: { selectionId, jobIds }, expectedDatabaseInstanceId: databaseInstanceId,
      }));
      if (!result.success || result.data.affected !== jobIds.length || result.data.jobIds.length !== jobIds.length ||
          !jobIds.every((id) => result.data.jobIds.includes(id))) {
        throw createUnconfirmedWriteError("POST", path, new Error("The permanent deletion receipt is invalid."));
      }
      return result.data;
    },
    onSuccess: (receipt, request) => {
      useJobGridSelectionStore.getState().recordCleanup(session, tenantId, request, receipt.cleanupPending);
      return client.invalidateQueries({ queryKey: jobsKeys.all(tenantId) });
    },
    meta: { suppressGlobalErrorToast: true },
  });
  return { bulk, previewDelete, permanentDelete };
}
export const jobsInvalidation: FeatureEventHandler = {
  eventTypes: ["JobCaptured", "JobSourceObserved", "JobUpdated", "JobCaptureAttempted", "PostingQuarantined", "JobAnalysisUpdated", "JobReviewChanged", "JobEmployerPostingVerified", "JobPostingRefreshWaiting", "JobPostingRefreshResumed", "JobPostingHostCooldown", "DiscoverySourceRateLimited", "ActionQueued", "ActionStarted", "ActionCompleted", "ActionFailed", "ActionCancellationRequested", "ActionCancellationAcknowledged"] as const,
  handle(event, invalidate) {
    if (event.eventType === "JobReviewChanged") {
      invalidate(jobsKeys.review(event.tenantId));
      return;
    }
    if (event.eventType === "JobEmployerPostingVerified") {
      invalidate(jobsKeys.employerPostings(event.tenantId));
      return;
    }
    if (event.eventType === "JobPostingRefreshWaiting" || event.eventType === "JobPostingRefreshResumed") {
      invalidate(jobsKeys.refreshes(event.tenantId));
      return;
    }
    if (event.eventType === "DiscoverySourceRateLimited" || event.eventType === "JobPostingHostCooldown") {
      if (event.payload && typeof event.payload === "object" && "board" in event.payload && event.payload.board === "linkedin")
        invalidate(jobsKeys.refreshes(event.tenantId));
      return;
    }
    if (event.eventType.startsWith("Action")) {
      if (event.payload && typeof event.payload === "object" && "action" in event.payload) {
        if (event.payload.action === "jobs.capture_url") invalidate(jobsKeys.urlImports(event.tenantId));
        if (event.payload.action === "jobs.refresh") invalidate(jobsKeys.refreshes(event.tenantId));
      }
      return;
    }
    invalidate(jobsKeys.all(event.tenantId));
  },
};
