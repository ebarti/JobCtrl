import { expect, type ExternalCall } from "../harness/fixtures.js";
import { createHash } from "node:crypto";
import { citeSources, modelSources } from "./requirements-data.js";

export type QualificationBinding = {
  requirement_index?: number;
  requirement_id: string;
  requirement_revision: string;
  demand_fingerprint: string | null;
  source_id: string;
  category: "skill" | "professional_experience" | "education" | "language" | "credential";
  permitted_evidence_ids: string[];
};
export type QualificationChoice = {
  kind?: "matched" | "missing" | "transferable" | "blocked" | "not_assessed";
  strength?: "direct" | "strong";
  achievementIds?: string[];
  evidenceSourceIds?: string[];
  keywords?: string[];
  evidenceRoute?: "education" | "equivalent_experience" | null;
  wordingSupport?: "section" | "achievement" | "none";
};

const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical)
  : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([key, entry]) => [key, canonical(entry)])) : value;
const fingerprint = (value: unknown) => createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");

/** Decode the actual wire; exact hashes prove mechanical scope expansion. */
export function qualificationBindings(call: ExternalCall): QualificationBinding[] {
  const context = structuredClone(call.body["context"]) as Record<string, unknown>;
  if (context["qualification_citation_version"] !== undefined) {
    expect(context["qualification_citation_version"]).toBe("fit-qualification-citation-indices-v1");
    expect(context["qualification_citation_source_ids"]).toEqual(modelSources(call).map((source) => source.source_id));
  }
  if (context["cohort_citation_version"] !== undefined) {
    expect(context["cohort_citation_version"]).toBe("fit-qualification-citation-refs-v1");
    const inventory = context["cohort_citation_sources"] as Record<string, string>;
    expect(inventory).toEqual(Object.fromEntries(modelSources(call).map((source, index) => [`s${index + 1}`, source.source_id])));
  }
  if (context["context_transport_version"] === undefined) return context["requirements"] as QualificationBinding[];
  expect(context["context_transport_version"]).toBe("fit-permission-scopes-v1");
  const binding = context["context_transport_binding"] as Record<string, unknown>;
  delete context["context_transport_binding"];
  expect(fingerprint(context)).toBe(binding["encoded_context_fingerprint"]);
  const scopes = context["permission_scopes"] as { scope_id: string; permitted_evidence_ids: string[] }[];
  expect(fingerprint(scopes)).toBe(binding["permission_scopes_fingerprint"]);
  expect(new Set(scopes.map((scope) => JSON.stringify(scope.permitted_evidence_ids))).size).toBe(scopes.length);
  const byId = new Map(scopes.map((scope) => [scope.scope_id, scope.permitted_evidence_ids]));
  const used = new Set<string>();
  const rows = context["requirements"] as (Omit<QualificationBinding, "permitted_evidence_ids"> & { permission_scope_id: string; permitted_evidence_ids?: never })[];
  context["requirements"] = rows.map((row) => {
    expect(row.permitted_evidence_ids).toBeUndefined();
    const { permission_scope_id, ...rest } = row;
    expect(byId.has(permission_scope_id)).toBe(true);
    used.add(permission_scope_id);
    return { ...rest, permitted_evidence_ids: byId.get(permission_scope_id)! };
  });
  expect(used.size).toBe(scopes.length);
  delete context["permission_scopes"];
  delete context["context_transport_version"];
  expect(fingerprint(context)).toBe(binding["expanded_context_fingerprint"]);
  return context["requirements"] as QualificationBinding[];
}

/** Select an exact supplied cohort source, without matching or rewriting it. */
export function cohortCitationSelection(call: ExternalCall, sourceId: string, line: number | null) {
  const context = call.body["context"] as { cohort_citation_version?: string; cohort_citation_sources?: Record<string, string>;
    qualification_citation_source_ids?: string[] };
  expect(context.cohort_citation_version).toBe("fit-qualification-citation-refs-v1");
  const matches = Object.entries(context.cohort_citation_sources ?? {}).filter(([, id]) => id === sourceId);
  expect(matches).toHaveLength(1);
  const source = modelSources(call).find((row) => row.source_id === sourceId);
  expect(source).toBeTruthy();
  if (line !== null) expect(source!.text.split(/\r?\n/)[line - 1]).toBeTruthy();
  const index = context.qualification_citation_source_ids?.indexOf(sourceId);
  if (index !== undefined) expect(index).toBeGreaterThanOrEqual(0);
  return { source_ref: index === undefined ? matches[0]![0] : index + 1, line };
}

/** Author a canonical choice before encoding it in the request's admitted wire. */
export function authoredQualificationBatchDecision(
  call: ExternalCall,
  choose: (binding: QualificationBinding, index: number) => QualificationChoice,
) {
  expect(call.body["operation"]).toBe("fit.qualification-batch");
  expect(call.body["prompt_version"]).toBe("fit-qualification-batch-v4-demand");
  return qualificationResponse(call, choose, true);
}

export function qualificationBatchDecision(
  call: ExternalCall,
  choose: (binding: QualificationBinding, index: number) => QualificationChoice,
) {
  return qualificationWireDecision(call, authoredQualificationBatchDecision(call, choose));
}

export function qualificationWireDecision(call: ExternalCall, authored: ReturnType<typeof authoredQualificationBatchDecision>) {
  const context = call.body["context"] as { qualification_citation_source_ids?: string[]; qualification_achievement_version?: string;
    qualification_requirement_version?: string; achievements?: { achievement_id: string }[] };
  if (!context.qualification_citation_source_ids) return authored;
  const sourceIds = context.qualification_citation_source_ids;
  const achievementIds = context.qualification_achievement_version ? context.achievements!.map((entry) => entry.achievement_id) : null;
  const position = (id: string, offered: string[]) => {
    const index = offered.indexOf(id);
    expect(index).toBeGreaterThanOrEqual(0);
    return index + 1;
  };
  const citations = (rows: { source_id: string; quote: string }[]) => rows.map((row) => ({
    ...row, source_id: position(row.source_id, sourceIds),
  }));
  const slots = context.qualification_requirement_version ? qualificationBindings(call) : null;
  if (slots) {
    expect(context.qualification_requirement_version).toBe("fit-qualification-requirement-indices-v1");
    expect(slots.map((binding) => binding.requirement_index)).toEqual(slots.map((_, index) => index + 1));
  }
  return { requirements: authored.requirements.map((row) => {
    const formatted = {
      ...row, evidence: citations(row.evidence), requirement_citations: citations(row.requirement_citations),
      achievement_ids: achievementIds ? row.achievement_ids.map((id) => position(id, achievementIds)) : row.achievement_ids,
    };
    if (!slots) return formatted;
    const { requirement_id, requirement_revision, demand_fingerprint, ...decision } = formatted;
    const index = slots.findIndex((entry) => qualificationKey(entry) === qualificationKey({
      requirement_id, requirement_revision, demand_fingerprint: demand_fingerprint ?? null,
    }));
    expect(index).toBeGreaterThanOrEqual(0);
    return { requirement_index: index + 1, ...decision };
  }) };
}

/** Only for a public predecessor running before capability/demand authority. */
export function legacyQualificationBatchDecision(
  call: ExternalCall,
  choose: (binding: Omit<QualificationBinding, "demand_fingerprint">, index: number) => QualificationChoice,
) {
  expect(call.body["operation"]).toBe("fit.qualification-batch");
  expect(call.body["prompt_version"]).toBe("fit-qualification-batch-v3");
  return qualificationResponse(call, choose, false);
}

export const qualificationKey = (binding: { requirement_id: string; requirement_revision: string | number; demand_fingerprint: string | null }) =>
  JSON.stringify([binding.requirement_id, String(binding.requirement_revision), binding.demand_fingerprint]);

function qualificationResponse(call: ExternalCall, choose: (binding: QualificationBinding, index: number) => QualificationChoice, withDemand: boolean) {
  expect(call.body["lane"]).toBe("scoring");
  const context = { requirements: qualificationBindings(call) };
  expect(context.requirements.length).toBeGreaterThan(0);
  expect(new Set(context.requirements.map((row) => withDemand ? qualificationKey(row) : row.requirement_id)).size).toBe(context.requirements.length);
  const sources = modelSources(call);
  expect(new Set(sources.map((row) => row.source_id)).size).toBe(sources.length);
  return { requirements: context.requirements.map((binding, index) => {
    expect(sources.some((row) => row.source_id === binding.source_id)).toBe(true);
    if (withDemand) {
      if (binding.category === "education" || binding.category === "language" || binding.category === "credential") expect(binding.demand_fingerprint).toBeNull();
      else expect(binding.demand_fingerprint).toEqual(expect.any(String));
    }
    const { kind = "matched", strength = "direct", achievementIds = [], evidenceSourceIds = [], keywords = [], evidenceRoute = null,
      wordingSupport = kind === "matched" || kind === "transferable" ? (binding.category === "education" || binding.category === "language" || binding.category === "credential" || !achievementIds.length ? "section" : "achievement") : "none" } = choose(binding, index);
    return {
      requirement_id: binding.requirement_id,
      requirement_revision: binding.requirement_revision,
      ...(withDemand ? { demand_fingerprint: binding.demand_fingerprint } : {}),
      kind,
      strength: kind === "matched" ? strength : null,
      confidence: "high",
      rationale: kind === "matched" || kind === "transferable"
        ? "The explicitly cited current authored facts support this qualification."
        : "The supplied current factual inventory does not establish this qualification.",
      evidence: citeSources(call, evidenceSourceIds),
      requirement_citations: citeSources(call, [binding.source_id]),
      achievement_ids: achievementIds,
      keywords,
      evidence_route: evidenceRoute,
      wording_support: wordingSupport,
      eligibility: "unknown",
      blocker_category: null,
      warning_category: null,
    };
  }) };
}
