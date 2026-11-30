import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { usePorts } from "../../shared/providers/PortsProvider.js";
import { useTenantId } from "../../shared/providers/TenantProvider.js";
import { interviewKeys } from "./queryKeys.js";
import { roundPath, type SavedRound } from "./rounds.js";

export const Modes = z.enum(["questions_only", "feedback_on_cue", "pressure"]);
const question = z.object({ itemId: z.string(), label: z.string(), prompt: z.string(), direction: z.string(),
  probeIndex: z.number(), probeCount: z.number(), position: z.number(), total: z.number() });
export const Sessions = z.object({ sessions: z.array(z.object({ sessionId: z.string(), version: z.number(), updatedAt: z.string(), status: z.string(), mode: Modes })) });
export const Rehearsal = z.object({ session: z.object({ sessionId: z.string(), version: z.number(), status: z.enum(["active", "paused", "completed"]),
  mode: Modes, workbookRevision: z.number(), openAnswerVersion: z.number().nullable(), draftAnswer: z.string(), updatedAt: z.string() }),
  current: question.nullable(), turns: z.array(z.object({ version: z.number(), action: z.string(), at: z.string(),
    question: question, text: z.string().optional(), mode: Modes.optional() })) });
export type SessionRead = z.infer<typeof Rehearsal>;

export const Turn = z.object({ id: z.string(), speaker: z.string().trim().min(1).max(160), source: z.enum(["transcript", "recollection", "panel_feedback", "notes"]),
  time: z.string().regex(/^(?:(?:\d{1,3}:)?\d{1,3}:[0-5]\d)?$/), text: z.string().min(1).max(12000), uncertain: z.boolean(), itemId: z.string().nullable() });
export type DebriefTurn = z.infer<typeof Turn>;
export const DebriefDraft = z.object({ sourceNote: z.string().max(200), feedbackClaim: z.string().max(4000),
  turns: z.array(Turn).min(1).max(350), panelReading: z.string().max(4000), panelTurnIds: z.array(z.string()), candidateReading: z.string().max(4000),
  candidateTurnIds: z.array(z.string()), unresolved: z.string().max(4000), nextChange: z.string().max(4000), preparationGeneration: z.number().int().positive().nullable() });
export type DebriefDraftValue = z.infer<typeof DebriefDraft>;
export const Debrief = z.object({ debrief: DebriefDraft.extend({ version: z.number(), workbookRevision: z.number(), updatedAt: z.string() }).nullable(),
  versions: z.array(z.number()) });
export type SavedDebrief = NonNullable<z.infer<typeof Debrief>["debrief"]>;
const observation = z.object({ text: z.string(), citations: z.array(z.object({ source_id: z.string(), quote: z.string() })) });
export const Reviews = z.object({ reviews: z.array(z.object({ runId: z.string(), status: z.enum(["pending", "accepted", "failed", "cancelled"]),
  failure: z.string().nullable(), createdAt: z.string(), feedback: z.record(z.string(), observation).nullable(),
  receipt: z.object({ receipt_id: z.string(), provider: z.string(), model: z.string(), lane: z.string(), prompt_version: z.string(), input_fingerprint: z.string() }).nullable() })) });
export const Admission = z.object({ runId: z.string(), status: z.string() });

export type Edition = Pick<SavedRound, "jobId" | "roundId" | "revision">;
const base = (round: Edition) => `${roundPath(round.jobId)}/${encodeURIComponent(round.roundId)}/revisions/${round.revision}`;

export function usePracticeRead<T>(round: Edition, suffix: string, schema: z.ZodType<T>, enabled = true, watch?: (result: T) => boolean) {
  const tenant = useTenantId();
  const { http } = usePorts();
  return useQuery({ queryKey: [...interviewKeys.rounds(tenant, round.jobId), round.roundId, "practice", round.revision, suffix],
    queryFn: async () => schema.parse(await http.json("GET", base(round) + suffix)), enabled,
    refetchInterval: (query) => query.state.data && watch?.(query.state.data) ? 1500 : false,
    meta: { suppressGlobalErrorToast: true } });
}

export function usePracticeWrite<T>(round: Edition, schema: z.ZodType<T>) {
  const tenant = useTenantId();
  const client = useQueryClient();
  const { http } = usePorts();
  return useMutation({ mutationFn: async ({ method, suffix, body }: { method: "PUT" | "POST"; suffix: string; body: unknown }) =>
    schema.parse(await http.json(method, base(round) + suffix, { body })), retry: false,
    onSettled: () => client.invalidateQueries({ queryKey: [...interviewKeys.rounds(tenant, round.jobId), round.roundId, "practice", round.revision] }) });
}
