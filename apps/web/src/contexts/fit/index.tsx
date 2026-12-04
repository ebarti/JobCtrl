export { AssociationStateAction, RequirementAssociationPicker, requirementQualifierText, achievementChoices, type AchievementChoice, type LibraryRequirement, type UserAssociation } from "./components/RequirementAssociationPicker.js";
import { useForm } from "@tanstack/react-form";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { z } from "zod";

import { UndeterminedRequirementsList, undeterminedRequirementsSchema } from "../requirements/undetermined.js";
import { postingPriorityFields, PrioritySources, priorityLabel, type PostingQuote } from "../requirements/index.js";
import type { FeatureEventHandler } from "../../shared/ports/FeatureEvents.js";
import { usePorts } from "../../shared/providers/PortsProvider.js";
import { useTenantId } from "../../shared/providers/TenantProvider.js";
import { Button } from "../../shared/ui/button.js";
import { ContextHelp } from "../../shared/ui/context-help.js";
import { StatusBadge } from "../../shared/ui/status-badge.js";
import { createUnconfirmedWriteError } from "../../shared/lib/unconfirmed-write.js";
import { getApiCapabilityAvailability } from "../../shared/lib/apiCapabilityAvailability.js";
import "../../styles/redesign-fit.css";
import type { HttpPort } from "../../shared/ports/HttpPort.js";
export { AffectedMatchesPanel } from "./refresh.js";
export { applicableAchievementIds, linkedAchievementIds, earlierAchievementRecords, earlierOnlyAchievementCount, requirementProfileMatch } from "./requirement-presentation.js";
export { useRequirementLibrary, useRequirementAssociationActions, useRequirementAssociationHistory,
  requirementRelationshipKeys, useCurrentWordingActions, useCurrentWordingHistory } from "./requirement-library.js";
export type { RequirementLibrary, RequirementLibraryEntry, RequirementAssociation, RequirementAssessment,
  RequirementCoverage, RequirementAssociationHistory, CreateRequirementAssociation, ReviseRequirementAssociation,
  CurrentWordingAssignment, CurrentWordingHistory, SetCurrentWording } from "./requirement-library.js";

const evidenceSchema = z.object({ source_id: z.string(), revision: z.union([z.number(), z.string()]), quote: z.string() }).passthrough();
const assessmentSchema = z.object({
  ...postingPriorityFields, catalog_link_status: z.enum(["linked", "unresolved"]).optional(),
  assessment_id: z.string(), requirement_id: z.string(), requirement_revision: z.number(), text: z.string(),
  definition: z.string(), contract_version: z.string().optional(), category: z.enum(["skill", "professional_experience", "education", "language", "credential"]).optional(), name: z.string().optional(),
  scope: z.string().optional(), tier: z.string().optional(), weight: z.number().optional(),
  evidence_route: z.enum(["education", "equivalent_experience"]).nullable().optional(),
  wording_support: z.enum(["section", "achievement", "none"]).optional(), source_note: z.string().nullable().optional(),
  kind: z.enum(["matched", "transferable", "missing", "blocked", "not_assessed"]),
  strength: z.string().nullable(), confidence: z.string(), rationale: z.string(), evidence_refs: z.array(evidenceSchema),
  achievement_ids: z.array(z.string()), determination_id: z.string(), origin: z.string(),
  eligibility: z.enum(["eligible", "warning", "blocked", "unknown"]), blocker_category: z.string().nullable(), warning_category: z.string().nullable(),
  contribution: z.object({ max_points: z.number(), awarded_points: z.number().nullable() }).passthrough(),
}).passthrough();
const WEIGHTED_FIT_POLICY = "requirement-fit-v5-weighted";
const PRIORITY_BAND_POLICY = "requirement-fit-v4-priority";
const creditValue = new Intl.NumberFormat("en", { maximumSignificantDigits: 3 });
const coveragePercent = new Intl.NumberFormat("en", { style: "percent", maximumFractionDigits: 1 });
const scoreRangeSchema = z.object({ low: z.number().nullable(), high: z.number().nullable() });
const scoreSchema = z.object({
  score_range: scoreRangeSchema.optional(),
  core_status: z.enum(["met", "unmet", "uncertain", "unestablished"]).optional(),
  correction: z.object({ rationale: z.string(), corrected_score: z.number() }).nullable().optional(),
  revision: z.number(), score: z.number().nullable(), computed_score: z.number().nullable(), fit_band: z.string().nullable(), confidence: z.string().nullable(),
  contract_version: z.string().optional(), formula_version: z.string().optional(), policy_version: z.string().optional(),
  summary: z.object({ weighted_fit: z.number().nullable().optional(), unknown_count: z.number().int().nonnegative().optional(),
    priority_counts: z.object({ must_have: z.number(), nice_to_have: z.number(), unspecified: z.number() }).optional(), qualification_coverage: z.number().nullable().optional(), assessed_count: z.number().int().nonnegative().optional(), supported_count: z.number().int().nonnegative().optional(), blocker_count: z.number().int().nonnegative().optional(), undetermined_count: z.number().int().nonnegative().optional() }).passthrough().optional(),
  undetermined_requirements: undeterminedRequirementsSchema.optional(),
  eligibility: z.object({ status: z.string(), blockers: z.array(z.object({ requirement_id: z.string(), rationale: z.string(), evidence_refs: z.array(evidenceSchema) }).passthrough()), warnings: z.array(z.object({ requirement_id: z.string(), rationale: z.string(), evidence_refs: z.array(evidenceSchema) }).passthrough()) }).passthrough(),
  assessments: z.array(assessmentSchema),
  source_binding: z.object({ profile_revision: z.number(), fact_semantics_version: z.number(), requirements_revision: z.number(), posting_revision: z.number() }).passthrough(),
}).passthrough();
const wordingRelationSchema = z.object({ requirement_id: z.string(), achievement_id: z.string(), variant_id: z.string(),
  status: z.string(), determination_id: z.string().nullable() }).passthrough();
const fixedJobRelationSchema = wordingRelationSchema.extend({ relation_id: z.string(), assessment_id: z.string() });
const coverageSchema = z.object({
  status: z.string(),
  contract_version: z.string().optional(), section_support: z.array(z.object({ requirement_id: z.string(), assessment_id: z.string(), category: z.string(), evidence_refs: z.array(evidenceSchema) }).passthrough()).optional(),
  relations: z.array(wordingRelationSchema), fixed_job_relations: z.array(fixedJobRelationSchema).optional(),
  wording_gaps: z.array(z.object({ requirement_id: z.string(), status: z.string(), proposal_id: z.string().nullable().optional(), proposal_status: z.string().nullable().optional() }).passthrough()),
}).passthrough();
const fitSchema = z.object({
  job_id: z.string(), current: z.boolean(), stale_reasons: z.array(z.string()),
  requirements_current: z.boolean().optional(), qualifications_current: z.boolean().optional(),
  contract_version: z.string().optional(), synthetic: z.boolean().optional(),
  selection: z.object({ status: z.enum(["eligible", "blocked", "uncertain", "below_threshold", "unscored", "stale"]).optional(),
    min_fit_score: z.number(), ready_for_materials: z.boolean() }).passthrough().optional(),
  score: scoreSchema.nullable(), coverage: coverageSchema.nullable(),
}).passthrough();
const evidenceUsageSchema = z.object({
  job_id: z.string(), score_revision: z.number(), requirement_id: z.string(), kind: z.string(),
  evidence_ref: evidenceSchema, determination_id: z.string(), current: z.boolean(),
}).passthrough();
const evidenceMapSchema = z.object({
  profile_id: z.string(),
  sources: z.array(z.object({ source_id: z.string(), usages: z.array(evidenceUsageSchema) }).passthrough()),
  gaps: z.array(z.object({ job_id: z.string(), current: z.boolean(), score_revision: z.number(),
    requirement_id: z.string(), requirement_revision: z.number(), text: z.string(), kind: z.string(),
    category: z.string().optional(), name: z.string().optional(), tier: z.string().optional(), weight: z.number().optional(), rationale: z.string(), determination_id: z.string() }).passthrough()),
  coverage: z.array(z.object({ job_id: z.string(), current: z.boolean(), score_revision: z.number(),
    requirement_id: z.string(), requirement_revision: z.number(), achievement_id: z.string(), variant_id: z.string(),
    variant_revision: z.number(), status: z.string(), covered: z.boolean(), determination_id: z.string().nullable(),
    source_refs: z.array(z.object({ source_id: z.string(), revision: z.union([z.number(), z.string()]) }).passthrough()),
  }).passthrough()),
  wording_gaps: z.array(z.object({ job_id: z.string(), current: z.boolean(), score_revision: z.number(),
    requirement_id: z.string(), requirement_revision: z.number(), status: z.string(), person_qualification: z.string(),
  }).passthrough()),
}).passthrough();
const correctionSchema = z.object({ score: z.coerce.number().int().min(1).max(10), rationale: z.string().trim().min(1) });
export type FitSnapshot = z.infer<typeof fitSchema>;
export type FitEvidenceMap = z.infer<typeof evidenceMapSchema>;
export const fitKeys = {
  all: (tenantId: string) => ["tenant", tenantId, "fit"] as const,
  job: (tenantId: string, jobId: string) => [...fitKeys.all(tenantId), "job", jobId] as const,
};
function parseFit(value: unknown): FitSnapshot {
  const parsed = fitSchema.safeParse(value);
  if (!parsed.success) throw new Error("The fit response is invalid. Refresh to verify the saved assessment.");
  if (parsed.data.score && (parsed.data.score.contract_version !== "requirements-v2" || (parsed.data.score.formula_version !== WEIGHTED_FIT_POLICY && !(parsed.data.synthetic && parsed.data.score.formula_version === "requirement-fit-v3-equal")))) {
    return { ...parsed.data, current: false, stale_reasons: [...new Set([...parsed.data.stale_reasons, "contract_changed"])] };
  }
  return parsed.data;
}
async function writeFit(http: HttpPort, path: string, body: unknown): Promise<FitSnapshot> {
  const value = await http.json<unknown>("POST", path, { body });
  try { return parseFit(value); }
  catch (error) { throw createUnconfirmedWriteError("POST", path, error); }
}
export function useJobFit(jobId: string) {
  const tenantId = useTenantId();
  const { http } = usePorts();
  return useQuery({ queryKey: fitKeys.job(tenantId, jobId),
    queryFn: async () => parseFit(await http.json<unknown>("GET", `/v1/jobs/${encodeURIComponent(jobId)}/fit`)),
    meta: { suppressGlobalErrorToast: true },
  });
}
export function useFitEvidenceMap() {
  const tenantId = useTenantId(); const { http } = usePorts();
  return useQuery({ queryKey: [...fitKeys.all(tenantId), "evidence-map"], queryFn: async () => {
    const result = evidenceMapSchema.safeParse(await http.json<unknown>("GET", "/v1/fit/evidence-map"));
    if (!result.success) throw new Error("The recorded evidence map response is invalid. Refresh to verify the saved connections.");
    return result.data;
  }, meta: { suppressGlobalErrorToast: true } });
}
export function useFitSummaries(jobIds: readonly string[]) {
  const tenantId = useTenantId(); const { http } = usePorts();
  const ids = [...new Set(jobIds)].sort();
  return useQuery({ queryKey: [...fitKeys.all(tenantId), "summaries", ids], enabled: ids.length > 0,
    queryFn: async () => {
      const response = z.object({ summaries: z.record(z.string(), fitSchema) }).safeParse(await http.json<unknown>("POST", "/v1/fit/summaries", { body: { job_ids: ids } }));
      if (!response.success) throw new Error("The person-fit summaries response is invalid.");
      return Object.fromEntries(Object.entries(response.data.summaries).map(([id, snapshot]) => [id, parseFit(snapshot)]));
    }, meta: { suppressGlobalErrorToast: true },
  });
}
function useFitActions(jobId: string) {
  const tenantId = useTenantId();
  const { http } = usePorts();
  const client = useQueryClient();
  const accept = () => client.invalidateQueries({ queryKey: fitKeys.job(tenantId, jobId) });
  const assess = useMutation({
    mutationFn: async (body: { profile_id: string; expected_revision: number; prepare_wording?: boolean; prepare_coverage?: boolean }) =>
      writeFit(http, `/v1/jobs/${encodeURIComponent(jobId)}/fit/assess`, body),
    onSuccess: accept,
  });
  const correct = useMutation({
    mutationFn: async (body: { expected_revision: number; score: number; rationale: string }) =>
      writeFit(http, `/v1/jobs/${encodeURIComponent(jobId)}/fit/correct`, body),
    onSuccess: accept,
  });
  const correctRequirement = useMutation({
    mutationFn: ({ requirementId, body }: { requirementId: string; body: Record<string, unknown> }) =>
      http.json<unknown>("POST", `/v1/fit/requirements/${encodeURIComponent(requirementId)}/correct`, { body }),
    onSuccess: () => client.invalidateQueries({ queryKey: fitKeys.job(tenantId, jobId) }),
  });
  return { assess, correct, correctRequirement };
}

function fitStatusLabel(value: string): string {
  const labels: Record<string, string> = { must_have: "Must-have", nice_to_have: "Nice-to-have", skill: "Skill", professional_experience: "Professional experience",
    language: "Language", credential: "Certification or license", education: "Education", not_assessed: "Unknown", contract_changed: "Requirements contract changed",
    profile_language_evidence_changed: "Profile language evidence changed", requirements_bindings_changed: "Saved Requirements changed since this score",
    posting_requirements_out_of_date: "The posting changed after Requirements were analyzed" };
  const words = value.replaceAll("_", " ");
  return labels[value] ?? (words ? words[0]!.toLocaleUpperCase() + words.slice(1) : words);
}

const educationDefinitionSchema = z.object({ qualification: z.string(), subjects: z.array(z.string()), alternative: z.string().nullable(), source_note: z.string().nullish() });
const languageDefinitionSchema = z.object({ language: z.string(), proficiency: z.string().nullable(), source_note: z.string().nullish() });
function requirementDefinitionText(assessment: z.infer<typeof assessmentSchema>): string {
  if (assessment.category !== "education" && assessment.category !== "language" && assessment.category !== "credential") return assessment.definition;
  let value: unknown;
  try { value = JSON.parse(assessment.definition); } catch { return assessment.definition; }
  if (assessment.category === "credential") {
    const credential = z.object({ credential: z.string(), conditions: z.string().nullable() }).safeParse(value);
    return credential.success ? [credential.data.credential, credential.data.conditions].filter(Boolean).join(" · ") : assessment.definition;
  }
  const parsed = assessment.category === "education" ? educationDefinitionSchema.safeParse(value) : languageDefinitionSchema.safeParse(value);
  if (!parsed.success) return assessment.definition;
  const demand = parsed.data;
  const note = demand.source_note && demand.source_note !== assessment.source_note ? demand.source_note : null;
  return "qualification" in demand
    ? [demand.qualification, demand.subjects.length ? `Subjects: ${demand.subjects.join("; ")}` : null,
      demand.alternative ? `Alternative: ${demand.alternative}` : null, note].filter(Boolean).join(" · ")
    : [demand.language, `Proficiency: ${demand.proficiency ?? "Not specified in the posting"}`, note].filter(Boolean).join(" · ");
}

function CorrectionForm({ score, revision, onSave, pending }: {
  score: number; revision: number; onSave: (body: { expected_revision: number; score: number; rationale: string }) => void; pending: boolean;
}) {
  const form = useForm({ defaultValues: { score: String(score), rationale: "" }, onSubmit: ({ value }) => {
    const parsed = correctionSchema.safeParse(value);
    if (parsed.success) onSave({ expected_revision: revision, ...parsed.data });
  } });
  return <details className="fit-correction"><summary>Correct this assessment</summary><form onSubmit={(event) => { event.preventDefault(); event.stopPropagation(); void form.handleSubmit(); }}>
    <form.Field name="score">{(field) => <label>Corrected score (1–10)<input type="number" min="1" max="10" step="1" value={field.state.value} onBlur={field.handleBlur} onChange={(event) => field.handleChange(event.currentTarget.value)} /></label>}</form.Field>
    <form.Field name="rationale">{(field) => <label>Reason for correction<textarea value={field.state.value} onBlur={field.handleBlur} onChange={(event) => field.handleChange(event.currentTarget.value)} /></label>}</form.Field>
    <Button type="submit" disabled={pending}>Save correction</Button>
  </form></details>;
}

type EvidenceOption = { source_id: string; revision: number; text: string; kind: string; confirmation: string; path?: unknown; role_id?: unknown; achievement_id?: unknown };
type AchievementOption = { achievement_id: string; source_refs?: readonly { source_id: string; revision: number }[] };
function isCorrectionSectionSource(source: EvidenceOption) {
  return source.kind === "role" || source.kind === "fact" && Array.isArray(source.path)
    && source.path[0] === "resume" && source.path[1] === "skill_categories";
}
function permittedCorrectionSource(source: EvidenceOption, category: string | undefined) {
  if (["role", "authored_achievement", "evidence"].includes(source.kind) && typeof source.role_id === "string") return true;
  return category === "skill" && source.kind === "fact" && Array.isArray(source.path)
    && source.path[0] === "resume" && source.path[1] === "skill_categories";
}
function RequirementCorrection({ assessment, factVersion, sources, achievements, disabled, unavailableReason, onSave }: {
  assessment: z.infer<typeof assessmentSchema>; factVersion: number; sources: readonly EvidenceOption[];
  achievements: readonly AchievementOption[]; disabled: boolean; unavailableReason: string | null;
  onSave: (requirementId: string, body: Record<string, unknown>) => void;
}) {
  const [validation, setValidation] = useState("");
  const permittedSources = sources.filter((source) => permittedCorrectionSource(source, assessment.category));
  const form = useForm({ defaultValues: {
    kind: assessment.kind as string, strength: assessment.strength ?? "direct", confidence: assessment.confidence,
    rationale: assessment.rationale, evidence: {} as Record<string, string>,
    retainedRefs: assessment.evidence_refs.map((_, index) => index),
    achievementIds: assessment.achievement_ids,
    supportRoute: assessment.wording_support === "section" || assessment.wording_support === "achievement" ? assessment.wording_support as string : "",
  }, onSubmit: ({ value }) => {
    if (disabled) return;
    const schema = z.object({ kind: z.enum(["matched", "transferable", "missing", "blocked", "not_assessed"]),
      strength: z.enum(["direct", "strong"]), confidence: z.enum(["high", "medium", "low"]), rationale: z.string().refine((text) => text.trim().length > 0),
      evidence: z.record(z.string(), z.string()), retainedRefs: z.array(z.number().int().nonnegative()), achievementIds: z.array(z.string()),
      supportRoute: z.enum(["", "section", "achievement"]),
    });
    const parsed = schema.safeParse(value);
    if (!parsed.success) { setValidation("Choose a valid determination and provide a reason."); return; }
    const supported = parsed.data.kind === "matched" || parsed.data.kind === "transferable";
    if (supported && !parsed.data.supportRoute) { setValidation("Choose whether the factual support comes from a Profile section or an achievement."); return; }
    const refs: Array<{ source_id: string; revision: number | string; quote: string }> = [];
    for (const index of parsed.data.retainedRefs) {
      const reference = assessment.evidence_refs[index];
      if (!reference) { setValidation("A selected evidence reference is unavailable. Reload the assessment."); return; }
      if (!permittedSources.some((source) => source.source_id === reference.source_id && source.revision === reference.revision)) {
        setValidation("A previously selected source is unavailable, changed, or outside this category. Deselect it and cite current permitted evidence."); return;
      }
      refs.push(reference);
    }
    for (const [id, quote] of Object.entries(parsed.data.evidence)) {
      if (!quote.trim()) continue;
      const source = permittedSources.find((item) => item.source_id === id);
      if (source && source.text.includes(quote)) refs.push({ source_id: id, revision: source.revision, quote });
      else { setValidation("Each evidence quote must match its saved source exactly."); return; }
    }
    const route = supported ? parsed.data.supportRoute : "none";
    const achievementIds = route === "achievement" ? parsed.data.achievementIds : [];
    if (supported && !refs.length) { setValidation("Supported qualifications need at least one exact quote from the permitted saved sources."); return; }
    if (route === "section" && !refs.some((ref) => permittedSources.some((source) => source.source_id === ref.source_id && isCorrectionSectionSource(source)))) {
      setValidation("Profile section support needs a quote from a structured Skills section or professional role record. Choose Achievement when the support comes from an achievement."); return;
    }
    if (route === "achievement" && (!achievementIds.length || achievementIds.some((id) => !achievements.some((item) => item.achievement_id === id
      && item.source_refs?.some((source) => refs.some((ref) => source.source_id === ref.source_id && source.revision === ref.revision)))))) {
      setValidation("Choose supported achievements and cite at least one of each achievement’s current saved sources."); return;
    }
    setValidation("");
    onSave(assessment.requirement_id, { expected_assessment_id: assessment.assessment_id, expected_fact_semantics_version: factVersion,
      requirement_revision: assessment.requirement_revision, kind: parsed.data.kind,
      strength: parsed.data.kind === "matched" ? parsed.data.strength : null, confidence: parsed.data.confidence,
      rationale: parsed.data.rationale, evidence_refs: refs, achievement_ids: achievementIds,
      wording_support: route, evidence_route: null,
      eligibility: "unknown", blocker_category: null, warning_category: null, profile_id: "default" });
  } });
  return <details className="fit-correction"><summary>Correct this requirement assessment</summary>
    <p>Choose a determination and cite the exact saved evidence. This records your correction; use Update affected matches afterward to recalculate the score.</p>
    <p>{assessment.category === "skill" ? "Skill support can use structured Profile Skills or factual professional roles, achievements and evidence." : "Professional-experience support uses factual professional roles, achievements and evidence."} Education and Languages do not support this category.</p>
    {unavailableReason ? <p>{unavailableReason}</p> : null}
    <form onSubmit={(event) => { event.preventDefault(); event.stopPropagation(); void form.handleSubmit(); }}>
      <form.Field name="kind">{(field) => <label>Qualification<select value={field.state.value} onChange={(event) => field.handleChange(event.currentTarget.value)}>{["matched", "transferable", "missing", "blocked", "not_assessed"].map((value) => <option key={value} value={value}>{fitStatusLabel(value)}</option>)}</select></label>}</form.Field>
      <form.Subscribe selector={(state) => state.values.kind}>{(kind) => kind === "matched" || kind === "transferable" ? <form.Field name="supportRoute">{(field) => <label>Factual support route<select value={field.state.value} onChange={(event) => field.handleChange(event.currentTarget.value)}>
        <option value="">Choose the supporting source</option><option value="section">Profile section</option><option value="achievement">Achievement</option>
      </select><span className="muted">Profile section requires a structured Skills or professional role quote. Achievement requires selected achievement IDs and their exact saved sources.</span></label>}</form.Field>
        : <p className="muted">This qualification records no supported wording route or achievement links. Your evidence selections remain available while you edit.</p>}</form.Subscribe>
      <form.Field name="strength">{(field) => <label>Matched strength<select value={field.state.value} onChange={(event) => field.handleChange(event.currentTarget.value)}><option value="direct">Direct</option><option value="strong">Strong</option></select></label>}</form.Field>
      <form.Field name="confidence">{(field) => <label>Confidence<select value={field.state.value} onChange={(event) => field.handleChange(event.currentTarget.value)}><option value="high">High</option><option value="medium">Medium</option><option value="low">Low</option></select></label>}</form.Field>
      <form.Field name="rationale">{(field) => <label>Reason<textarea value={field.state.value} onBlur={field.handleBlur} onChange={(event) => field.handleChange(event.currentTarget.value)} /></label>}</form.Field>
      <form.Field name="retainedRefs">{(field) => <fieldset><legend>Previously recorded evidence</legend>{assessment.evidence_refs.map((ref, index) => <label key={`${ref.source_id}:${index}`}><input type="checkbox" checked={field.state.value.includes(index)} onChange={(event) => field.handleChange(event.currentTarget.checked ? [...field.state.value, index] : field.state.value.filter((item) => item !== index))} /> {ref.source_id}, revision {ref.revision}: {ref.quote}</label>)}</fieldset>}</form.Field>
      <form.Field name="evidence">{(field) => <fieldset><legend>Add exact evidence quotes</legend>
        {permittedSources.map((source) => <details key={source.source_id}><summary>{evidenceSection(source)} · {source.source_id} · {fitStatusLabel(source.confirmation)}</summary><p>{source.text}</p><label>Quote from this source<textarea value={field.state.value[source.source_id] ?? ""} onChange={(event) => field.handleChange({ ...field.state.value, [source.source_id]: event.currentTarget.value })} /></label></details>)}
        {!permittedSources.length ? <p>No current permitted sources are available. Reload the saved Profile evidence before correcting a supported qualification.</p> : null}
      </fieldset>}</form.Field>
      <form.Subscribe selector={(state) => [state.values.kind, state.values.supportRoute] as const}>{([kind, route]) => (kind === "matched" || kind === "transferable") && route === "achievement" ? <form.Field name="achievementIds">{(field) => <fieldset><legend>Supported achievements</legend>{achievements.map((item) => <label key={item.achievement_id}><input type="checkbox" checked={field.state.value.includes(item.achievement_id)} onChange={(event) => field.handleChange(event.currentTarget.checked ? [...field.state.value, item.achievement_id] : field.state.value.filter((id) => id !== item.achievement_id))} /> {sources.find((source) => source.achievement_id === item.achievement_id)?.text ?? item.achievement_id}</label>)}</fieldset>}</form.Field> : null}</form.Subscribe>
      <Button type="submit" disabled={disabled}>Save requirement correction</Button>
    </form>
    {validation ? <p role="alert">{validation}</p> : null}
  </details>;
}

function evidenceSection(source: EvidenceOption | undefined) {
  const path = source?.path;
  if (Array.isArray(path) && path[0] === "resume") {
    if (path[1] === "skill_categories") return "Profile · Skills";
    if (path[1] === "education_entries") return "Profile · Education";
    if (path[1] === "language_entries") return "Profile · Languages / Proficiency";
    if (path[1] === "credential_entries") return "Profile · Certifications and licenses";
    if (path[1] === "experience_entries") return "Profile · Professional experience";
  }
  if (source?.kind === "authored_achievement") return "Profile · Experience achievement";
  if (source?.kind === "role") return "Profile · Professional role";
  if (source?.kind === "evidence") return "Profile · Experience evidence";
  return source ? fitStatusLabel(source.kind) : "Recorded source";
}

// The website follows the public release. This guide documents the policy in this build.
const FIT_SCORE_GUIDE = "https://github.com/ebarti/JobCtrl/blob/main/docs/user/scoring-and-employer-analysis.md#how-the-score-is-calculated";
const PRIORITY_BAND_GUIDE = "https://github.com/ebarti/JobCtrl/blob/main/docs/user/scoring-and-employer-analysis.md#earlier-scoring-policies";
const HISTORICAL_FIT_SCORE_GUIDE = "https://github.com/ebarti/JobCtrl/blob/46f134c84fa4cd73798916f4816cb0809dd59c74/docs/user/scoring-and-employer-analysis.md#how-the-score-is-calculated";

function fitScoreHelp(policy: string | undefined, historical: boolean, provisional: boolean): string {
  if (policy === WEIGHTED_FIT_POLICY) return "Must-have and unlabelled requirements get full weight. Explicit preferences get at most half weight each. At a cutoff of 7, a displayed 7/10 qualifies unless eligibility is blocked. The range shows what unresolved evidence could change.";
  if (policy === PRIORITY_BAND_POLICY) return "This earlier policy started a fully met must-have set at 7 and capped an unmet set at 6. The recorded range included unspecified priorities.";
  if (historical) return `This assessment used ${policy ?? "an earlier scoring policy"}.`;
  return provisional ? "Each assessed requirement contributes its recorded support credit. Undetermined requirements are excluded from the calculation." : "Each distinct role requirement contributes its recorded support credit to the score.";
}

export function PersonFitPanel({ jobId, sources = [], achievements = [], defaultMode = null, managedPreparation = false, requirementsStatus, requirementSources, preparationNotice }: {
  jobId: string; sources?: readonly EvidenceOption[]; achievements?: readonly AchievementOption[]; defaultMode?: "baseline" | "tailored" | null;
  requirementSources?: { revision: number; posting_revision: number; quotes?: readonly PostingQuote[] | undefined } | null;
  managedPreparation?: boolean; preparationNotice?: ReactNode; requirementsStatus?: "complete" | "partial" | "unsupported_language" | "language_undetermined" | undefined;
}) {
  const { featureFlags } = usePorts();
  const assessmentAvailability = getApiCapabilityAvailability(featureFlags, "rescoreJob");
  const query = useJobFit(jobId);
  const { assess, correct, correctRequirement } = useFitActions(jobId);
  const fit = query.data;
  const busy = assess.isPending || correct.isPending || correctRequirement.isPending;
  const ambiguousLanguage = requirementsStatus === "language_undetermined";
  const unsupportedLanguage = requirementsStatus === "unsupported_language" || ambiguousLanguage;
  const historical = Boolean(fit?.score && fit.stale_reasons.includes("contract_changed"));
  const qualificationsChanged = fit?.current === true && fit.qualifications_current === false;
  const requirementCorrectionReason = !assessmentAvailability.available ? assessmentAvailability.reason
    : qualificationsChanged ? "Use Update affected matches to review the current requirements before correcting an assessment." : null;
  const undetermined = fit?.score?.undetermined_requirements ?? [];
  const undeterminedCount = fit?.score?.summary?.undetermined_count ?? undetermined.length;
  const score = fit?.score;
  const weighted = score?.formula_version === WEIGHTED_FIT_POLICY;
  const priorityBand = score?.formula_version === PRIORITY_BAND_POLICY;
  const counts = score?.summary?.priority_counts;
  const range = score?.score_range;
  const varies = range?.low != null && range.high != null && range.low !== range.high;
  const unknownCount = score?.summary?.unknown_count ?? undeterminedCount;
  const provisional = unknownCount > 0 || varies;
  const priorityQuotes = requirementSources && score && requirementSources.revision === score.source_binding.requirements_revision
    && requirementSources.posting_revision === score.source_binding.posting_revision ? requirementSources.quotes ?? [] : [];
  const selection = fit?.selection;
  const cutoffLabel = selection?.status ? {
    eligible: "Meets the saved cutoff", blocked: "Eligibility blocked", uncertain: "Cutoff decision uncertain",
    below_threshold: "Below the saved cutoff", unscored: "No qualifying score", stale: "Assessment needs updating",
  }[selection.status] : null;
  const sourcesById = new Map(sources.map((source) => [source.source_id, source]));
  const coverage = fit?.coverage;
  const sections = coverage?.section_support ?? [];
  const relationCount = coverage?.relations.length ?? 0;
  const gapCount = coverage?.wording_gaps.length ?? 0;
  const fixedRelations = coverage?.fixed_job_relations ?? [];
  const fixedCovered = new Set(fixedRelations.filter((row) => row.status === "covered").map((row) => row.assessment_id)).size;
  const coverageStatus = coverage?.status === "not_recorded" && gapCount > 0
    ? fixedRelations.length
      ? `${relationCount} maintained wording ${relationCount === 1 ? "relation" : "relations"} · ${gapCount} ${gapCount === 1 ? "requirement has" : "requirements have"} no maintained wording`
      : `${relationCount} recorded wording ${relationCount === 1 ? "relation" : "relations"} · ${gapCount} wording ${gapCount === 1 ? "gap" : "gaps"}`
    : coverage && fitStatusLabel(coverage.status);
  const runAssessment = () => { if (assessmentAvailability.available && !unsupportedLanguage) assess.mutate({ profile_id: "default", expected_revision: fit?.score?.revision ?? 0,
    prepare_wording: false, prepare_coverage: defaultMode === "tailored" }); };
  const evidence = (refs: z.infer<typeof evidenceSchema>[]) => refs.length ? refs.map((ref, index) => <blockquote key={`${ref.source_id}:${ref.revision}:${index}`}>
    {ref.quote}<footer>{evidenceSection(sourcesById.get(ref.source_id))} · {ref.source_id}, revision {ref.revision}</footer>
  </blockquote>) : <p>No supporting source evidence was recorded. This remains unknown or unsupported as shown in the determination.</p>;
  return <section className="section person-fit-panel" aria-labelledby="person-fit-title">
    <div className="fit-inline-help"><h3 id="person-fit-title">Person fit</h3>
      <ContextHelp openOnHover label="Person fit"
        description="Compares saved Profile evidence with the role. Approved achievement wording has its own coverage assessment." />
    </div>
    {fit?.synthetic ? <p role="note">This synthetic example uses the earlier equal-item scoring policy. The local app gives full weight to must-have and unlabelled requirements, and less weight to explicit preferences.</p> : null}
    {query.isPending ? <p>Loading person fit…</p> : null}
    {query.error ? <p role="alert">{query.error.message} {fit?.score ? "The last accepted assessment remains below." : ""}</p> : null}
    {ambiguousLanguage ? <p role="status">Fit is on hold because the posting language could not be established. Review the cited passages in posting details.</p> : unsupportedLanguage ? <p role="status">Person fit was skipped because this posting was identified as non-English. No zero score was assigned. Review the posting-language evidence in requirement details.</p> : null}
    {historical && priorityBand ? <p role="status">This historical score used the earlier priority bands. Résumé preparation uses the current weighted score.</p> : historical ? <p role="status">The requirements contract changed. This historical result cannot establish current fit or resume readiness. Refresh requirements, then manually update affected matches to obtain a current assessment.</p>
      : fit && !fit.current && fit.score ? <p role="status">This assessment is out of date. {fit.stale_reasons.map(fitStatusLabel).join(". ") || "A source changed"}. Update affected matches manually. The saved assessment stays in place until the update succeeds.</p> : null}
    {fit?.score && fit.current && fit.requirements_current === false ? <p role="status">This score reflects the last analyzed requirements. Analyze the current posting before preparing materials.</p> : null}
    {fit?.score && fit.requirements_current === true && qualificationsChanged
      ? <p role="status">The score remains current. The saved assessments reflect earlier requirement records. Use Update affected matches before preparing materials.</p> : null}
    {fit?.score ? <>
      <div className="fit-score-summary" aria-label={historical || unsupportedLanguage ? "Historical person-fit result" : provisional ? "Provisional person-fit result" : "Saved person-fit result"}>
        <div className="fit-score-summary__score">{historical || unsupportedLanguage ? <span>Historical assessment</span> : null}
          <div className="fit-inline-help">{fit.score.score === null ? <strong data-typography="section-title">No score</strong> : <strong data-typography="page-title"><span>Score </span>{fit.score.score}<span>/10</span></strong>}
            {fit.score.correction ? <StatusBadge>Manual correction</StatusBadge> : provisional ? <StatusBadge tone="warn">Provisional</StatusBadge> : null}
            <ContextHelp openOnHover label="Fit score"
              description={fitScoreHelp(fit.score.formula_version, historical, provisional)}
              documentation={{ href: weighted ? FIT_SCORE_GUIDE : priorityBand ? PRIORITY_BAND_GUIDE : HISTORICAL_FIT_SCORE_GUIDE, label: "How JobCtrl calculates Fit" }} />
          </div>
        </div>
        <dl className="fit-score-summary__facts">
          <div><dt>Fit</dt><dd>{fit.score.fit_band ? fitStatusLabel(fit.score.fit_band) : "Not calculated"}</dd></div>
          <div><dt>Confidence</dt><dd>{fit.score.confidence ? fitStatusLabel(fit.score.confidence) : "Not assessed"}</dd></div>
          {fit.score.core_status ? <div><dt>{weighted ? "Full-weight requirements" : "Must-haves"}</dt><dd>{{ met: "Met", unmet: "Unmet", uncertain: "Uncertain", unestablished: weighted ? "None" : "No confirmed core" }[fit.score.core_status]}</dd></div> : null}
          {varies ? <div><dt>Calculated range</dt><dd>{range.low}–{range.high}/10</dd></div> : null}
          {unknownCount > undeterminedCount ? <div><dt>Unassessed qualifications</dt><dd>{unknownCount - undeterminedCount}</dd></div> : null}
          {historical || fit.score.core_status ? <div><dt>Eligibility</dt><dd>{fitStatusLabel(fit.score.eligibility.status)}</dd></div> : null}
          {fit.score.summary?.assessed_count !== undefined ? <div><dt>{provisional ? "Assessed demands" : "Distinct demands"}</dt><dd>{fit.score.summary.assessed_count}</dd></div> : null}
          {undeterminedCount > 0 ? <div><dt>Posting requirements</dt><dd>{undeterminedCount} undetermined</dd></div> : null}
          {weighted && fit.score.summary?.weighted_fit != null ? <div><dt>Weighted coverage</dt><dd>{coveragePercent.format(fit.score.summary.weighted_fit)}</dd></div> : null}
          {fit.score.summary?.qualification_coverage !== undefined && fit.score.summary.qualification_coverage !== null ? <div><dt>{weighted ? "Unweighted coverage" : "Qualification coverage"}</dt><dd>{coveragePercent.format(fit.score.summary.qualification_coverage)}</dd></div> : null}
        </dl>
      </div>
      {counts ? <p>{counts.must_have} must-have · {counts.nice_to_have} preferred · {counts.unspecified} priority unspecified</p> : null}
      {fit.score.correction ? <p>Calculated score {fit.score.computed_score ?? "unavailable"}{fit.score.computed_score !== null ? "/10" : ""}. Correction reason: {fit.score.correction.rationale}</p> : null}
      {selection && cutoffLabel ? <p>Résumé cutoff {selection.min_fit_score}/10 · {cutoffLabel}</p> : null}
      {provisional && !fit.score.core_status ? <p role="note">A complete Fit assessment is required for ranking and tailored resume preparation.</p> : null}
      {fit.score.score === null ? <p>{score?.core_status && unknownCount > 0 ? "No determinate qualification evidence is available for a point estimate." : provisional ? "No demands could be assessed from the posting." : "No eligible demands were extracted, so no person-fit score was calculated. This does not indicate zero qualification."}</p> : null}
      {undetermined.length ? <section className="fit-audit" aria-labelledby="fit-undetermined-title">
        <h4 id="fit-undetermined-title">Undetermined requirements</h4>
        <UndeterminedRequirementsList items={undetermined} quotes={priorityQuotes} />
      </section> : null}
      {(historical || fit.score.core_status) && (fit.score.eligibility.blockers.length || fit.score.eligibility.warnings.length) ? <details className="fit-audit"><summary>Eligibility reasons</summary>
        {[...fit.score.eligibility.blockers, ...fit.score.eligibility.warnings].map((item, index) => <div key={`${item.requirement_id}:${index}`}><p>{item.rationale}</p>{evidence(item.evidence_refs)}</div>)}
      </details> : null}
      <details className="fit-audit"><summary>Assessment source versions</summary><p className="muted">Profile revision {fit.score.source_binding.profile_revision} · requirements revision {fit.score.source_binding.requirements_revision} · posting revision {fit.score.source_binding.posting_revision} · scoring policy {fit.score.formula_version ?? "unrecorded"}</p></details>
      <ul className="fit-requirements" aria-label="Requirement assessments">{fit.score.assessments.map((assessment, index) => {
        const localOnly = assessment.catalog_link_status === "unresolved";
        const direct = localOnly || assessment.category === "education" || assessment.category === "language" || assessment.category === "credential";
        const definition = requirementDefinitionText(assessment);
        return <li key={assessment.assessment_id}>
          <article className="fit-requirement" aria-label={`Requirement ${index + 1}`}>
            <div className="fit-requirement__demand">
              <p className="fit-requirement__label">Requirement</p>
              <h4 className="fit-requirement__text">{assessment.name ?? assessment.text}</h4>
              {definition !== (assessment.name ?? assessment.text) ? <p>{definition}</p> : null}
              {assessment.source_note ? <p><strong>Posting context</strong> {assessment.source_note}</p> : null}
              <p className="fit-requirement__contribution">{assessment.category ? fitStatusLabel(assessment.category) : "Historical requirement"}{assessment.priority ? ` · ${priorityLabel(assessment.priority)}` : ""}</p>
              {assessment.alternatives?.length ? <p>Accepted alternatives · {assessment.alternatives.join(" / ")}</p> : null}
              {assessment.qualification_conditions?.length ? <p>Conditions · {assessment.qualification_conditions.join(", ")}</p> : null}
              {localOnly ? <p>Assessed for this job only. Catalog match unresolved.</p> : null}
              <PrioritySources refs={assessment.priority_evidence_refs ?? []} quotes={priorityQuotes} />
            </div>
            <div className="fit-requirement__assessment">
              <div className="fit-requirement__heading">
                <h5 className="fit-requirement__label">Assessment</h5>
                <StatusBadge tone={assessment.kind === "matched" ? "ok" : assessment.kind === "transferable" ? "info" : assessment.kind === "blocked" ? "danger" : assessment.kind === "missing" ? "warn" : "muted"}>{fitStatusLabel(assessment.kind)}</StatusBadge>
                <span className="fit-requirement__contribution">{historical ? "Stored credit" : weighted ? "Weighted credit" : "Support credit"} {assessment.contribution.awarded_points === null
                  ? weighted ? `unknown · weight ${creditValue.format(assessment.contribution.max_points)}` : "unknown"
                  : `${creditValue.format(assessment.contribution.awarded_points)}/${creditValue.format(assessment.contribution.max_points)}`}</span>
              </div>
              <p className="fit-requirement__rationale">{assessment.rationale}</p>
            </div>
            <details className="fit-requirement__details"><summary>Evidence and assessment details</summary>
              {assessment.evidence_route === "equivalent_experience" ? <p>Matched through the posting’s equivalent-experience alternative. This does not assert a degree.</p>
              : assessment.evidence_route === "education" ? <p>Evidence route: Profile Education.</p>
              : assessment.category === "language" ? <p>Evidence section: Profile Languages / Proficiency. Other Profile sections do not establish language proficiency.</p>
              : assessment.category === "credential" ? <p>Evidence section: Profile Certifications and licenses.</p> : null}
              {assessment.wording_support === "section" && !direct ? <p>Supported from a Profile section. Achievement wording is not needed for this support.</p> : null}
              {evidence(assessment.evidence_refs)}
              <p>Requirement {assessment.requirement_id}, revision {assessment.requirement_revision}; determination {assessment.determination_id}; {fitStatusLabel(assessment.origin)}; confidence {fitStatusLabel(assessment.confidence)}.</p>
              {direct ? <p>This demand belongs to this job. Update saved evidence in the matching Profile section, then start Update affected matches manually.</p>
                : !historical && !unsupportedLanguage ? <RequirementCorrection assessment={assessment} factVersion={fit.score!.source_binding.fact_semantics_version} sources={sources} achievements={achievements} disabled={!assessmentAvailability.available || busy || !fit.current || qualificationsChanged} unavailableReason={requirementCorrectionReason} onSave={(requirementId, body) => correctRequirement.mutate({ requirementId, body })} /> : null}
            </details>
          </article>
        </li>;
      })}</ul>
      {!historical && !unsupportedLanguage && (fit.score.core_status || !provisional) && fit.current && fit.score.score !== null ? <CorrectionForm key={fit.score.revision} score={fit.score.score} revision={fit.score.revision} pending={busy} onSave={(body) => correct.mutate(body)} /> : null}
    </> : fit ? preparationNotice ?? (!unsupportedLanguage ? <p>No person-fit assessment has been recorded yet.</p> : null) : null}
    {fit && !fit.score && !managedPreparation && !unsupportedLanguage ? <div className="toolbar">
      <Button type="button" disabled={!assessmentAvailability.available || busy || query.isPending} onClick={runAssessment}>{assess.isPending ? "Assessing…" : "Assess person fit"}</Button>
    </div> : null}
    {!assessmentAvailability.available ? <p>{assessmentAvailability.reason}</p> : null}
    {assess.error || correct.error || correctRequirement.error ? <p role="alert">{(assess.error ?? correct.error ?? correctRequirement.error)?.message} {fit?.score ? "The previously loaded assessment remains available above." : "No assessment is shown."}</p> : null}
    {correctRequirement.isSuccess ? <p role="status">Requirement correction recorded. Use Update affected matches to recalculate this job's score.</p> : null}
    <section className="fit-wording-coverage" aria-labelledby="fit-wording-title">
      <div className="fit-inline-help"><h4 id="fit-wording-title">Approved wording coverage</h4>
        <ContextHelp openOnHover label="Approved wording coverage"
          description="An approved-text check records how wording covers this job. Maintained wording selections guide reuse across jobs. Profile section support is recorded separately." />
      </div>
      {fit && coverage && !unsupportedLanguage ? <>
        {fixedRelations.length ? <details className="fit-audit"><summary>Approved-text check for this job · {fixedCovered} {fixedCovered === 1 ? "requirement" : "requirements"} covered</summary><ul>
          {fixedRelations.map((relation) => <li key={relation.relation_id}><strong>{fit.score?.assessments.find((assessment) => assessment.assessment_id === relation.assessment_id)?.text ?? "Requirement details unavailable"}</strong><p>{fitStatusLabel(relation.status)}</p></li>)}
        </ul></details> : null}
        <p className="fit-wording-coverage__status">{historical ? "Historical coverage" : fixedRelations.length ? "Maintained wording" : "Status"}: {coverageStatus}</p>
        {sections.length ? <details className="fit-audit"><summary>Profile section support ({sections.length})</summary><ul>{sections.map((item) => <li key={item.requirement_id}><strong>{fit.score?.assessments.find((assessment) => assessment.requirement_id === item.requirement_id)?.name ?? fit.score?.assessments.find((assessment) => assessment.requirement_id === item.requirement_id)?.text ?? item.requirement_id}</strong><p>Supported without achievement wording.</p>{evidence(item.evidence_refs)}</li>)}</ul></details> : null}
        {!relationCount && !sections.length && !gapCount && !fixedRelations.length ? <p className="fit-wording-coverage__empty">No approved achievement-wording coverage has been recorded for this result. This does not establish a wording gap.</p> : null}
        {gapCount ? <details className="fit-audit"><summary>{fixedRelations.length ? "Requirements without maintained wording" : "Wording gap details"} ({gapCount})</summary><ul>{coverage.wording_gaps.map((gap) => <li key={gap.requirement_id}><strong>{fit.score?.assessments.find((assessment) => assessment.requirement_id === gap.requirement_id)?.text ?? "Requirement details unavailable"}</strong><p>{fitStatusLabel(gap.status)}{gap.proposal_status ? ` · Proposal ${fitStatusLabel(gap.proposal_status)}` : ""}</p></li>)}</ul></details> : relationCount || sections.length ? <p>{fixedRelations.length ? "No maintained wording gaps recorded." : "No wording gaps recorded."}</p> : null}
        {relationCount ? <details className="fit-audit"><summary>Recorded wording relations</summary><ul>{coverage.relations.map((relation) => <li key={`${relation.requirement_id}:${relation.variant_id}`}>Requirement {relation.requirement_id}: {fitStatusLabel(relation.status)}, achievement {relation.achievement_id}, wording {relation.variant_id}{relation.determination_id ? `, determination ${relation.determination_id}` : "; no determination recorded"}</li>)}</ul></details> : null}
      </> : <p>{unsupportedLanguage ? "Wording was not assessed for this skipped posting." : "Wording coverage has not been assessed for this result."}</p>}
    </section>
  </section>;
}

export const fitInvalidation: FeatureEventHandler = {
  eventTypes: ["FitAssessed", "FitCorrected", "FitRequirementCorrected", "FitCoverageUpdated", "FitRefreshUpdated", "FitAssociationUpdated", "FitCurrentWordingUpdated", "ProfileUpdated", "ProfileWordingUpdated", "ProfileSourceUpdated", "JobCaptured", "JobSourceObserved", "JobUpdated", "RequirementBindingCorrected", "RequirementsUpdated", "RequirementMeaningRevised", "RequirementsConsolidated"] as const,
  handle(event, invalidate) { invalidate(fitKeys.all(event.tenantId)); },
};
