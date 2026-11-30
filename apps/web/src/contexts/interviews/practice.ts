import { useQuery } from "@tanstack/react-query";
import { z } from "zod";

import { usePorts } from "../../shared/providers/PortsProvider.js";
import { useTenantId } from "../../shared/providers/TenantProvider.js";
import { interviewKeys } from "./queryKeys.js";

const metadata = z.object({
  id: z.string(), title: z.string(), count: z.number().int().positive(),
  direction: z.enum(["to_candidate", "candidate_to_panel"]),
  origin: z.enum(["preparation", "recorded_round", "candidate_recollection"]),
});
const question = z.object({
  sourceKey: z.string(), cue: z.string().optional(), prompt: z.string(), probes: z.array(z.string()), cardId: z.string().nullable(),
});
const index = z.object({ edition: z.string(), sets: z.array(metadata) });
const detail = z.object({ edition: z.string(), set: metadata.extend({ questions: z.array(question) }) });
export type PracticeSet = z.infer<typeof detail>;

export function usePracticeSets() {
  const tenant = useTenantId();
  const { http } = usePorts();
  return useQuery({ queryKey: [...interviewKeys.all(tenant), "practice-sets"],
    queryFn: async () => index.parse(await http.json("GET", "/v1/interviews/practice-sets")),
    staleTime: Infinity, meta: { suppressGlobalErrorToast: true } });
}

export function usePracticeSet(id: string) {
  const tenant = useTenantId();
  const { http } = usePorts();
  return useQuery({ queryKey: [...interviewKeys.all(tenant), "practice-sets", id], enabled: Boolean(id),
    queryFn: async () => detail.parse(await http.json("GET", `/v1/interviews/practice-sets/${encodeURIComponent(id)}`)),
    staleTime: Infinity, meta: { suppressGlobalErrorToast: true } });
}
