import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";

import { usePorts } from "../../shared/providers/PortsProvider.js";
import { useTenantId } from "../../shared/providers/TenantProvider.js";
import { interviewKeys } from "./queryKeys.js";

const key = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
const revision = z.number().int().positive();
const format = z.enum(["video", "phone", "in_person", "other"]);
const status = z.enum(["scheduled", "completed", "cancelled"]);
const short = z.string().max(200);
const text = z.string().max(4000);
const contactSelection = z.object({ contactId: key, contactRevision: revision, role: short });
const interviewer = contactSelection.extend({ displayName: z.string() });
const workbookReference = z.object({ roundId: key, revision });
const roundBase = z.object({
  title: short.trim().min(1), startsLocal: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/),
  timeZone: z.string().min(1).max(100), status,
});
export const ScheduleDraftSchema = roundBase.extend({
  format, agenda: text, interviewers: z.array(contactSelection).max(12),
  workbook: workbookReference.nullable(), preparationGeneration: revision.nullable(),
});
const entry = roundBase.extend({ roundId: key, revision });
const round = ScheduleDraftSchema.extend({
  jobId: z.string(), roundId: key, revision,
  startsAt: z.string(), updatedAt: z.string(), workbookTitle: z.string().nullable(), interviewers: z.array(interviewer).max(12),
});
export const AskedDraftSchema = z.object({
  question: text.min(1), direction: z.enum(["to_candidate", "candidate_to_panel"]),
  interviewerId: key.nullable(), sourceKind: z.enum(["recollection", "notes", "transcript"]),
  sourceExcerpt: text.min(1), reviewed: z.boolean(),
}).superRefine((value, context) => {
  if (!value.question.trim() || !value.sourceExcerpt.includes(value.question)) {
    context.addIssue({ code: "custom", message: "Include the exact question wording in the source excerpt." });
  }
  if (!value.reviewed) context.addIssue({ code: "custom", message: "Confirm that this question was asked." });
});
const question = AskedDraftSchema.safeExtend({
  jobId: z.string(), roundId: key, occurrenceId: key, scheduleRevision: revision, interviewer: interviewer.nullable(),
  recordedAt: z.string(), reviewed: z.literal(true),
});
const index = z.object({ rounds: z.array(entry), contactsAvailable: z.boolean() });
const interviewerOptions = z.object({ available: z.boolean(), contacts: z.array(z.object({
  contactId: key, revision, displayName: z.string(), employer: z.string().nullable(),
})) });
const detail = z.object({ round, revisions: z.array(revision), questions: z.array(question) });
export type ScheduleDraft = z.infer<typeof ScheduleDraftSchema>;
export type Schedule = z.infer<typeof round>;
export type AskedDraft = z.infer<typeof AskedDraftSchema>;

export const timelinePath = (job: string) => `/v1/jobs/${encodeURIComponent(job)}/interview-timeline`;
const roundPath = (job: string, id: string) => `${timelinePath(job)}/${encodeURIComponent(id)}`;

export function useTimeline(job: string) {
  const tenant = useTenantId();
  const { http } = usePorts();
  return useQuery({
    queryKey: interviewKeys.timeline(tenant, job),
    queryFn: async () => index.parse(await http.json("GET", timelinePath(job))),
    meta: { suppressGlobalErrorToast: true },
  });
}

export function useScheduledRound(job: string, id: string, edition?: number) {
  const tenant = useTenantId();
  const { http } = usePorts();
  return useQuery({
    queryKey: [...interviewKeys.timeline(tenant, job), id, edition ?? "latest"], enabled: Boolean(id),
    queryFn: async () => detail.parse(await http.json("GET", `${roundPath(job, id)}${edition ? `/revisions/${edition}` : ""}`)),
    meta: { suppressGlobalErrorToast: true },
  });
}

export function useInterviewerChoices(job: string) {
  const tenant = useTenantId();
  const { http } = usePorts();
  return useQuery({
    queryKey: interviewKeys.interviewerChoices(tenant, job),
    queryFn: async () => interviewerOptions.parse(await http.json("GET", `${timelinePath(job)}/options/contacts`)),
    meta: { suppressGlobalErrorToast: true },
  });
}

export function useScheduleWrites(job: string, id: string) {
  const tenant = useTenantId();
  const { http } = usePorts();
  const client = useQueryClient();
  const refresh = () => client.invalidateQueries({ queryKey: interviewKeys.timeline(tenant, job) });
  const save = useMutation({
    mutationFn: async (body: ScheduleDraft & { expectedRevision: number }) =>
      detail.parse(await http.json("PUT", roundPath(job, id), { body })),
    retry: false, onSettled: refresh,
  });
  const record = useMutation({
    mutationFn: async ({ occurrenceId, body }: { occurrenceId: string; body: AskedDraft & { expectedRevision: number } }) =>
      detail.parse(await http.json("PUT", `${roundPath(job, id)}/questions/${encodeURIComponent(occurrenceId)}`, { body })),
    retry: false, onSettled: refresh,
  });
  return { save, record };
}
