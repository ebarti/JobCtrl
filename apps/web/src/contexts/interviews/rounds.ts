import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";

import { usePorts } from "../../shared/providers/PortsProvider.js";
import { useTenantId } from "../../shared/providers/TenantProvider.js";
import { interviewKeys } from "./queryKeys.js";

const key = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
const short = z.string().max(200);
const text = z.string().max(4000);
const source = z.object({ edition: z.string(), setId: key, sourceKey: z.string() });
export const ItemDraftSchema = z.object({
  itemId: key, label: z.string().min(1).max(100), prompt: text.min(1), direction: z.enum(["to_candidate", "candidate_to_panel"]),
  origin: z.enum(["authored", "recruiter", "recollection", "transcript", "practice_set", "catalog"]),
  practiceSource: source.nullable(), cardId: short.nullable(), probes: z.array(text.min(1)).max(30),
  cue: text, situation: short, rebindEvidence: z.boolean().optional(), evidenceIds: z.array(short).max(8),
});
export const RoundDraftSchema = z.object({
  title: short.trim().min(1), audience: short, language: short, durationMinutes: z.number().int().min(1).max(1440).nullable(),
  criteria: text, briefSource: text, items: z.array(ItemDraftSchema).min(1).max(250),
});
export type ItemDraft = z.infer<typeof ItemDraftSchema>;
export type RoundDraft = z.infer<typeof RoundDraftSchema>;
const evidence = z.object({ sourceId: z.string(), sourceRevision: z.number().int(), profileVersion: z.number().int(), excerpt: z.string() });
const savedItem = ItemDraftSchema.extend({ evidence: z.array(evidence), card: z.object({
  id: z.string(), cardRevision: z.string(), cardDigest: z.string(),
}).nullable() });
const savedRound = RoundDraftSchema.extend({ jobId: z.string(), roundId: key, revision: z.number().int().positive(),
  updatedAt: z.string(), items: z.array(savedItem) });
export type SavedRound = z.infer<typeof savedRound>;
const detail = z.object({ round: savedRound, revisions: z.array(z.number().int().positive()) });
const index = z.object({ rounds: z.array(z.object({ roundId: key, revision: z.number().int(), title: z.string(),
  updatedAt: z.string(), itemCount: z.number().int() })) });

export const roundPath = (job: string) => `/v1/jobs/${encodeURIComponent(job)}/interview-rounds`;

export function useRoundList(job: string) {
  const tenant = useTenantId();
  const { http } = usePorts();
  return useQuery({ queryKey: interviewKeys.rounds(tenant, job),
    queryFn: async () => index.parse(await http.json("GET", roundPath(job))), meta: { suppressGlobalErrorToast: true } });
}

export function useRoundDetail(job: string, id: string, revision?: number) {
  const tenant = useTenantId();
  const { http } = usePorts();
  return useQuery({ queryKey: [...interviewKeys.rounds(tenant, job), id, revision ?? "latest"], enabled: Boolean(id),
    queryFn: async () => detail.parse(await http.json("GET", `${roundPath(job)}/${encodeURIComponent(id)}${revision ? `/revisions/${revision}` : ""}`)),
    meta: { suppressGlobalErrorToast: true } });
}

export function useSaveRound(job: string, id: string) {
  const tenant = useTenantId();
  const { http } = usePorts();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (body: RoundDraft & { expectedRevision: number; evidenceProfileVersion: number | null }) =>
      detail.parse(await http.json("PUT", `${roundPath(job)}/${encodeURIComponent(id)}`, { body })),
    retry: false,
    onSettled: () => client.invalidateQueries({ queryKey: interviewKeys.rounds(tenant, job) }),
  });
}

export type RoundLocation = { round?: string | undefined; edition?: number | undefined;
  activity?: "workbook" | "rehearsal" | "debrief" | undefined; session?: string | undefined };

export const emptyRound = (): RoundDraft => ({ title: "", audience: "", language: "", durationMinutes: null, criteria: "", briefSource: "", items: [] });
export const newItem = (itemId: string, label: string, prompt: string): ItemDraft => ({
  itemId, label, prompt, direction: "to_candidate", origin: "authored", practiceSource: null, cardId: null,
  probes: [], cue: "", situation: "", evidenceIds: [],
});
