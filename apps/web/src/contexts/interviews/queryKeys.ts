import type { TenantId } from "@jobctrl/domain-types";

export const interviewKeys = {
  all: (tenantId: TenantId) => ["tenant", tenantId, "interviews"] as const,
  catalog: (tenantId: TenantId) => [...interviewKeys.all(tenantId), "catalog"] as const,
  questions: (tenantId: TenantId) => [...interviewKeys.all(tenantId), "question"] as const,
  question: (tenantId: TenantId, questionId: string) => [...interviewKeys.questions(tenantId), questionId] as const,
  jobs: (tenantId: TenantId) => [...interviewKeys.all(tenantId), "job"] as const,
  job: (tenantId: TenantId, jobId: string) => [...interviewKeys.jobs(tenantId), jobId] as const,
  rounds: (tenantId: TenantId, jobId: string) => [...interviewKeys.job(tenantId, jobId), "rounds"] as const,
  timeline: (tenantId: TenantId, jobId: string) => [...interviewKeys.job(tenantId, jobId), "timeline"] as const,
  interviewerChoices: (tenantId: TenantId, jobId: string) => [...interviewKeys.timeline(tenantId, jobId), "contact-options"] as const,
  history: (tenantId: TenantId, jobId: string) => [...interviewKeys.job(tenantId, jobId), "history"] as const,
  accepted: (tenantId: TenantId, jobId: string) => [...interviewKeys.job(tenantId, jobId), "accepted"] as const,
  notes: (tenantId: TenantId, jobId: string) => [...interviewKeys.job(tenantId, jobId), "notes"] as const,
  note: (tenantId: TenantId, jobId: string, questionId: string) => [...interviewKeys.notes(tenantId, jobId), questionId] as const,
  evidence: (tenantId: TenantId) => [...interviewKeys.all(tenantId), "profile-sources"] as const,
};
