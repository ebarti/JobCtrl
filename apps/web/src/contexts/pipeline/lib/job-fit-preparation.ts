import type { PreparationRun } from "../client.js";

type Step = PreparationRun["steps"][number];
type SearchAssessment = NonNullable<PreparationRun["pendingSearchAssessments"]>[number];
type RunForJob = { run: PreparationRun; steps: Map<string, Step>; searchAssessment?: SearchAssessment | undefined };
type Posting = { job_id: string; revision: number; source_hash: string };
export interface FitPreparationInput {
  job: Posting;
  currentRequirements?: { status: string; revision: number } | null | undefined;
  currentRoleAnalysis?: { posting_revision: number; source_hash: string } | null | undefined;
  latestRunId?: string | null | undefined;
}
export interface FitPreparationReason { state: "failed" | "cancelled" | "historical" | "skipped" | "progress"; label: string; detail: string; runId: string | null }

const stages = new Map([
  ["enrich", "Posting check"], ["role_analysis", "Role analysis"], ["requirements_extract", "Requirements extraction"],
  ["requirements", "Requirements check"], ["fit", "Fit assessment"],
]);
const fitRecipes = new Set(["run", "discover", "search", "assess", "score", "tailor", "prepare"]);
const active = (run: PreparationRun) => ["pending", "queued", "running"].includes(run.status);

function explain(input: FitPreparationInput, candidates: RunForJob[]): FitPreparationReason | null {
  const { job, currentRequirements, currentRoleAnalysis } = input;
  if (currentRequirements?.status === "language_undetermined") {
    return { state: "skipped", label: "Posting language uncertain", detail: "The posting language could not be established.", runId: null };
  }
  const ongoing = candidates.filter(({ run }) => active(run));
  const shared = ongoing.flatMap(({ run }) => (run.sharedAssessments ?? [])
    .filter((item) => item.jobId === job.job_id && item.postingRevision === job.revision)
    .map((item) => ({ item, run })));
  const currentShared = shared.reduce<typeof shared[number] | undefined>((latest, entry) =>
    !latest || entry.item.generation > latest.item.generation ? entry : latest, undefined);
  if (currentRequirements?.status !== "unsupported_language" && currentShared) {
    const { assessmentStatus, stage } = currentShared.item;
    const runId = currentShared.run.runId;
    if (assessmentStatus === "pending") return { state: "progress", label: "Assessment pending", detail: "The worker has yet to confirm admission for this posting.", runId };
    if (assessmentStatus === "start_failed") return { state: "failed", label: "Assessment start unconfirmed", detail: "The worker could not confirm admission for this posting.", runId };
    if (assessmentStatus === "queued") return { state: "progress", label: "Fit queued", detail: "The shared assessment for this posting is queued.", runId };
    if (assessmentStatus === "running") return stage === "fit"
      ? { state: "progress", label: "Assessing fit", detail: "JobCtrl is assessing Profile evidence for this posting.", runId }
      : { state: "progress", label: "Checking the job", detail: "JobCtrl is checking the requirements for this posting.", runId };
    if (assessmentStatus === "failed") return { state: "failed", label: "Assessment failed", detail: "The shared assessment for this posting failed.", runId };
    if (assessmentStatus === "cancelled") return { state: "cancelled", label: "Assessment cancelled", detail: "The shared assessment for this posting was cancelled.", runId };
  }
  const owned = ongoing.filter(({ searchAssessment }) => searchAssessment?.postingRevision === job.revision &&
    searchAssessment.sourceHash === job.source_hash);
  // A bounded history is insufficient to choose between unrelated attempts.
  // Prefer an explicit active owner or the job projection's recorded run ID.
  const selected = ongoing.length ? (ongoing.length === 1 ? ongoing[0] : owned.length === 1 ? owned[0] : undefined)
    : input.latestRunId ? candidates.find(({ run }) => run.runId === input.latestRunId)
    : candidates.length === 1 ? candidates[0] : undefined;
  const steps = selected?.steps;
  const requirements = steps?.get("requirements");
  const recorded = requirements?.status === "succeeded" ? requirements.result : null;
  const matchesSource = recorded?.postingHash === job.source_hash;
  const matchesPosting = recorded?.postingRevision === job.revision && matchesSource;
  const languageFromSource = matchesSource && recorded?.status === "unsupported_language" &&
    typeof recorded.revision === "number" && Number.isSafeInteger(recorded.revision) && recorded.revision > 0;
  const languageFromRun = matchesPosting && languageFromSource;
  const fit = steps?.get("fit");
  if (currentRequirements?.status === "unsupported_language") {
    const linked = languageFromSource && currentRequirements.revision === recorded?.revision;
    return { state: "skipped", label: "Skipped · non-English posting", detail: "The accepted posting-language check identified a non-English posting.",
      runId: linked ? selected!.run.runId : null };
  }
  if (!selected || !steps) return null;
  const { run } = selected;
  // Older Jobs grids omit the current Requirements binding. Describe only what
  // this run recorded for this exact posting, even if it is later reassessed.
  if (currentRequirements === undefined && languageFromRun) {
    if (!fit) return { state: "skipped", label: "Non-English in this run", detail: "This run’s requirements check marked this posting revision as non-English.", runId: run.runId };
    if (fit.status === "skipped" && fit.result?.skip === "unsupported_posting_language" && fit.result.requirements_revision === recorded.revision &&
      (fit.postingRevision === undefined || fit.postingRevision === job.revision))
      return { state: "skipped", label: "Skipped in this run · non-English", detail: "This run skipped Fit after its requirements check marked this posting revision as non-English.", runId: run.runId };
  }
  const enrich = steps.get("enrich");
  const role = steps.get("role_analysis");
  const upstreamRevision = role?.status === "succeeded" ? role.result?.postingRevision
    : enrich && ["succeeded", "skipped"].includes(enrich.status) ? enrich.result?.revision : undefined;
  const earlierRevision = (value: unknown) =>
    typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value < job.revision;
  let earlierPosting = recorded?.status === "unsupported_language" && !matchesSource &&
    typeof recorded.postingHash === "string" && earlierRevision(recorded.postingRevision);
  for (const [stage, label] of stages) {
    const step = steps.get(stage);
    if (step?.status !== "failed" && step?.status !== "cancelled") continue;
    const sharedFailure = run.sharedAssessments?.find(item => item.jobId === job.job_id &&
      item.stage === stage && item.status === step.status && item.assessmentStatus === step.status);
    const revision = step.postingRevision ?? sharedFailure?.postingRevision ?? recorded?.postingRevision ?? upstreamRevision;
    if (revision !== job.revision || (recorded?.postingHash && !matchesPosting)) {
      if (earlierRevision(revision)) earlierPosting = true;
      continue;
    }
    if (stage === "role_analysis" && !active(run)
      && currentRoleAnalysis?.posting_revision === job.revision && currentRoleAnalysis.source_hash === job.source_hash) {
      return { state: "historical", label: "Role analysis saved · Fit not assessed",
        detail: "The current posting has an accepted role analysis. The linked preparation run stopped before saving a Fit score.",
        runId: run.runId };
    }
    if (step.status === "cancelled") {
      return { state: "cancelled", label: label + " cancelled",
        detail: `${label} was cancelled in this preparation run, before a Fit score was saved.`, runId: run.runId };
    }
    if (step.errorCode === "ai_disabled") {
      return { state: "failed", label: label + " · AI off",
        detail: "AI actions were turned off. Enable AI actions in Settings, then retry this job.", runId: run.runId };
    }
    return { state: "failed", label: label + " failed", detail: `${label} failed${step.errorCode ? ` (${step.errorCode})` : ""}.`, runId: run.runId };
  }
  if (!active(run)) return earlierPosting ? { state: "historical", label: "Not assessed · posting changed",
    detail: "This preparation run checked an earlier posting revision. The current posting has no saved Fit score.", runId: run.runId } : null;
  if (languageFromRun) return null;
  const searchAssessment = selected.searchAssessment;
  if (run.pendingSearchAssessments) {
    if (!searchAssessment) return null;
    const sameHandoff = searchAssessment.postingRevision === job.revision && searchAssessment.sourceHash === job.source_hash;
    const acceptedByRun = enrich?.status === "succeeded" && enrich.result?.revision === job.revision;
    if (!sameHandoff && !acceptedByRun) return null;
    const retryAt = enrich?.result?.retryAtEpochSeconds;
    if (sameHandoff && enrich?.status === "pending" && enrich.result?.reason === "linkedin_rate_limited" && typeof retryAt === "number") {
      const deadline = new Date(retryAt * 1000);
      const when = Number.isFinite(deadline.getTime()) ? ` after ${deadline.toLocaleString()}` : "";
      return { state: "progress", label: "Posting check paused",
        detail: `LinkedIn paused this posting check. JobCtrl will retry automatically${when}.`, runId: run.runId };
    }
    if (searchAssessment.status === "queued") {
      return { state: "progress", label: "Fit queued", detail: "This job is in the assessment queue.", runId: run.runId };
    }
    if (!fit) {
      return { state: "progress", label: "Checking the job", detail: "JobCtrl is checking the posting and requirements for this job.", runId: run.runId };
    }
  } else if (run.recipe !== "search" || !run.cohortFrozen || !["per_job", "cohort"].includes(run.targetRoute ?? "")) return null;
  if (recorded && !matchesPosting || upstreamRevision !== undefined && upstreamRevision !== job.revision) return null;
  for (const step of steps.values()) {
    if (["pending", "running"].includes(step.status) && step.postingRevision !== undefined && step.postingRevision !== job.revision) return null;
  }
  if (fit && !["pending", "running"].includes(fit.status)) return null;
  if (fit) return fit.status === "running"
    ? { state: "progress", label: "Assessing fit", detail: "The search is assessing fit for this job.", runId: run.runId }
    : { state: "progress", label: "Fit queued", detail: "This search has queued the job’s Fit assessment.", runId: run.runId };
  if (run.pendingSearchAssessments || run.executionPolicy?.version === "search-jobs-v1") {
    return { state: "progress", label: "Waiting for job checks", detail: "Fit can start once this job’s posting and requirements checks finish.", runId: run.runId };
  }
  return { state: "progress", label: "Waiting for search checks", detail: "This job is in the active search. Fit scoring waits for posting and requirements checks across the search.", runId: run.runId };
}

/** Only jobs on this page participate. Group the bulk run steps once for all rows. */
export function jobFitPreparation(inputs: readonly FitPreparationInput[], runs: readonly PreparationRun[]) {
  const histories = new Map(inputs.map(({ job }) => [job.job_id, [] as RunForJob[]]));
  for (const run of runs) {
    if (!fitRecipes.has(run.recipe)) continue;
    const members = new Map<string, Map<string, Step>>();
    const pending = new Map(run.pendingSearchAssessments?.map((item) => [item.jobId, item]));
    for (const id of run.jobIds) {
      const history = histories.get(id);
      if (!history) continue;
      const steps = new Map<string, Step>();
      members.set(id, steps);
      history.push({ run, steps, searchAssessment: pending.get(id) });
    }
    if (members.size) for (const step of run.steps) {
      if (step.jobId) members.get(step.jobId)?.set(step.stage, step);
    }
  }
  return new Map(inputs.map((input) => [input.job.job_id, explain(input, histories.get(input.job.job_id)!)]));
}
