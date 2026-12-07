import type { APIRequestContext } from "@playwright/test";
import { indeedPage } from "./indeed-data.js";
import { createHash } from "node:crypto";
import { test, expect, json, action, completed, modelCall, terminal, type ApplicationStack } from "../harness/fixtures.js";
import { acceptReuseRequirements, captureReusePosting, type CapturedPosting } from "./reuse-data.js";
import { createBaseline, type Profile } from "./core-data.js";
import { createScoredFit, type FitState } from "./fit-data.js";
import { serveQualification, serveSearchAssessment } from "./search-assessment-data.js";
import { readCatalog, type NormalizedSnapshot } from "./consolidation-data.js";
import { catalogMatching, catalogSource, modelSources, normalizationFingerprint, qualifiedCatalogMatching, typedExtraction } from "./requirements-data.js";
import { COMMON_DEMAND, posting, respondProducer, type CohortPosting } from "./preparation-cohort-data.js";
import { qualificationBatchDecision, qualificationBindings } from "./qualification-data.js";

test.describe("accepted posting and run history migration", () => {
  test.use({ sqlitePredecessor: true });

  test("SQLite import retains accepted posting detail and original search history before rediscovery", async ({ api, app }) => {
    const { posting, fit } = await createScoredFit(api, app, "preserve-imported-detail", { postingUrl: "https://www.indeed.com/viewjob?jk=preserve-imported-detail" });
    const settings = await json<{ revision: number }>(api, "get", "/v1/discovery/settings");
    await json(api, "patch", "/v1/discovery/settings", { expectedRevision: settings.revision, boards: ["indeed"], hoursOld: 0, newJobLimit: 1 });
    const jobPath = `/v1/jobs/${posting.job_id}`;
    const detail = await json<{ revision: number; source_hash: string; description: string; content_state: string }>(api, "get", jobPath);
    expect(detail.content_state).toBe("accepted_detail");
    const savedRequirements = await json<NormalizedSnapshot>(api, "get", `${jobPath}/requirements`);
    const payload = { queries: ["Synthetic engineer"], locations: ["Madrid"] };

    async function serveListing() {
      const source = await app.external.next();
      expect(source.path).toBe("/jobstreaming/indeed");
      source.respond(indeedPage({ complete: true, cursor: null, jobs: [{
        job_key: "preserve-imported-detail", url: posting.url, title: posting.title, company: posting.company,
        location: "Madrid", description: "A short search result summary.",
      }] }));
    }

    // The supported SQLite predecessor still exposes the public synchronous
    // action CLI. It writes canonical history without recreating Temporal.
    const predecessor = app.cli(["action", "discovery.search", "--data", JSON.stringify(payload)]);
    await serveListing();
    const previous = await predecessor;
    expect(previous.exitCode, previous.stderr).toBe(0);
    const previousResult = JSON.parse(previous.stdout) as { runId: string; newJobs: number };
    expect(previousResult).toMatchObject({ runId: expect.any(String), newJobs: 0 });
    const actionPath = `/v1/action-runs/${previousResult.runId}`;
    const before = await json<{ runId: string; workflowId: string; status: string; result: unknown }>(api, "get", actionPath);
    expect(before).toMatchObject({ status: "succeeded", result: previousResult });
    const previousPreparation = await json<{ jobIds: string[]; steps: unknown[] }>(api, "get", `/v1/preparation/runs/${before.runId}`);
    const lastObservations = await json<{ snapshots: unknown[]; observations: { run_id: string | null; posting_revision: number }[] }>(api, "get", `${jobPath}/snapshots`);
    expect(lastObservations.observations).toContainEqual(expect.objectContaining({ run_id: before.runId, posting_revision: detail.revision }));
    expect(await json(api, "get", jobPath)).toEqual(detail);

    const callsBeforeImport = app.external.calls.length;
    const imported = await app.upgradeSqliteToPostgres();
    expect(imported.first.state).toBe("active");
    expect(imported.repeated).toEqual(imported.first);
    expect(await json(api, "get", actionPath)).toMatchObject({ runId: before.runId, workflowId: before.workflowId, status: before.status, result: before.result });
    expect(await json(api, "get", `/v1/preparation/runs/${before.runId}`)).toMatchObject({
      jobIds: previousPreparation.jobIds,
      steps: previousPreparation.steps,
    });
    expect(await json(api, "get", `${jobPath}/snapshots`)).toEqual({
      ...lastObservations, employer_postings: { related_jobs: [], sources: [] },
    });
    const importedDetail = { ...detail, vacancy_id: posting.job_id, vacancy_source_conflict: false };
    expect(await json(api, "get", jobPath)).toEqual(importedDetail);
    expect(await json(api, "get", `${jobPath}/requirements`)).toEqual(savedRequirements);
    const importedFit = await json<FitState>(api, "get", `${jobPath}/fit`);
    expect(importedFit).toMatchObject({ current: false, stale_reasons: ["contract_changed"] });
    expect(importedFit.score).toEqual(fit.score);
    expect(app.external.calls).toHaveLength(callsBeforeImport);

    const next = await action(api, "discovery.search", payload);
    await serveListing();
    const extraction = await modelCall(app, "requirements.extract");
    expect(modelSources(extraction)[0]!.text).toBe(detail.description);
    extraction.reply(typedExtraction(extraction, { requirements: [{ localId: "capability", text: detail.description }] }));
    const matching = await modelCall(app, "requirements.match_catalog");
    matching.reply(catalogMatching(matching, {
      capability: { verdict: "equivalent", requirementId: savedRequirements.requirements[0]!.requirement_id },
    }));
    expect((await completed(api, next.runId)).result).toMatchObject({
      newJobs: 0, observedJobs: 1, preparation: { assessedJobs: 1, failedJobs: 0 },
    });
    expect(await json(api, "get", jobPath)).toEqual(importedDetail);
    const observed = await json<typeof lastObservations>(api, "get", `${jobPath}/snapshots`);
    expect(observed.snapshots).toEqual(lastObservations.snapshots);
    expect(observed.observations.filter((row) => row.run_id !== null)).toEqual(expect.arrayContaining([
      expect.objectContaining({ run_id: before.runId, posting_revision: detail.revision }),
      expect.objectContaining({ run_id: next.runId, posting_revision: detail.revision }),
    ]));
    const history = await json<{ versions: FitState["score"][] }>(api, "get", `${jobPath}/fit/history`);
    expect(history.versions).toHaveLength(2);
    expect(history.versions[0]).toMatchObject({ revision: fit.score.revision + 1, formula_version: "requirement-fit-v4-priority" });
    expect(history.versions[1]).toEqual(fit.score);
    expect(app.external.calls.slice(callsBeforeImport).map(call => call.body["operation"] ?? call.path)).toEqual([
      "/jobstreaming/indeed", "requirements.extract", "requirements.match_catalog",
    ]);
  });
});

const refreshJob = (api: APIRequestContext, job: CapturedPosting) => action(api, "requirements.refresh", {
  job_id: job.job_id, expected_posting_revision: job.revision, expected_revision: 0,
});
const requirementsAttempt = (api: APIRequestContext, jobId: string) =>
  json(api, "get", `/v1/jobs/${jobId}/requirements/attempts/latest`);
const firstFit = (api: APIRequestContext, jobId: string) =>
  api.post(`/v1/jobs/${jobId}/fit/assess`, { data: { expected_revision: 0, prepare_wording: false, prepare_coverage: false } });
const modelCount = (app: ApplicationStack, operation: string) =>
  app.external.calls.filter(call => call.body["operation"] === operation).length;

test("preparation retains the extraction receipt and leaves entirely undetermined Fit unscored", async ({ api, app }) => {
  await createBaseline(api);
  const source = { ...posting(1), description: "Review incident reports using the protocol named in the appendix." };
  const job = await json<CapturedPosting>(api, "post", "/v1/jobs/capture", {
    url: source.url, title: source.title, company: source.company, description: source.description,
  });
  const run = await action(api, "preparation.run", { recipe: "assess", job_ids: [job.job_id], scope: "selected" });
  respondProducer(await modelCall(app, "jobs.role_analysis"), [source]);
  const extraction = await modelCall(app, "requirements.extract");
  const reason = "The source does not include the referenced appendix.";
  extraction.reply(typedExtraction(extraction, { status: "needs_review", undetermined: [{
    text: source.description, question: "Which review protocol is required?", reason,
  }] }));
  expect(await terminal(api, run.runId)).toMatchObject({ status: "succeeded", errorCode: null });
  const preparation = await json(api, "get", `/v1/preparation/runs/${run.runId}`);
  expect(preparation).toMatchObject({ steps: expect.arrayContaining([
    expect.objectContaining({ jobId: job.job_id, stage: "requirements", status: "succeeded",
      postingRevision: job.revision, result: expect.objectContaining({ status: "partial" }) }),
    expect.objectContaining({ jobId: job.job_id, stage: "fit", status: "succeeded",
      result: expect.objectContaining({ score: null, undeterminedCount: 1 }) }),
  ]) });
  const receipts = await app.requirementsExtractionReceipts();
  expect(receipts).toMatchObject([{ status: "succeeded", inputFingerprint: normalizationFingerprint(extraction.body) }]);
  const attempt = await requirementsAttempt(api, job.job_id);
  expect(attempt).toMatchObject({ job_id: job.job_id, posting_revision: job.revision,
    expected_revision: 0, state: "accepted", failure_code: null });
  const unresolved = [expect.objectContaining({ stage: "extraction", reason,
    spans: [expect.objectContaining({ quote: source.description })],
    provenance: expect.objectContaining({ receipt_id: receipts[0]!.receiptId }) })];
  expect(await json(api, "get", `/v1/jobs/${job.job_id}/requirements`)).toMatchObject({
    status: "partial", requirements: [], unresolved,
  });
  expect(await json(api, "get", `/v1/jobs/${job.job_id}/fit`)).toMatchObject({ current: true,
    score: { score: null, assessments: [], summary: { assessed_count: 0, undetermined_count: 1 },
      undetermined_requirements: unresolved },
  });
  expect(app.external.calls.filter(call => call.path === "/model").map(call => call.body["operation"]))
    .toEqual(["jobs.role_analysis", "requirements.extract"]);
});

test.describe("requirements refusal receipts across a source upgrade", () => {
  test.use({ sourceRevision: "9a9baa49dd5c8308879868f0d054e97c05a9e338" });

  test("an upgrade locates the predecessor's own refused extraction without crediting a peer", async ({ api, app }) => {
    await createBaseline(api);
    const settings = await json<{ revision: number }>(api, "get", "/v1/discovery/settings");
    await json(api, "patch", "/v1/discovery/settings", {
      expectedRevision: settings.revision, boards: ["indeed"], hoursOld: 0, newJobLimit: 1, resultsPerSite: 1,
    });
    const jobs: string[] = [];
    const priorAttempts: Record<string, unknown>[] = [];
    for (const ordinal of [1, 2]) {
      const source = { ...posting(ordinal), description: "Inspect each device against the specification in the appendix." };
      const search = await action(api, "discovery.search", { queries: ["Synthetic engineer"], locations: ["Madrid"] });
      const board = await app.external.next();
      expect(board.path).toBe("/jobstreaming/indeed");
      board.respond(indeedPage({ jobs: [source], cursor: null, complete: true }));
      const page = await app.external.next();
      expect(page.path).toBe("/posting-page");
      respondProducer(page, [source]);
      for (const operation of ["page_interpretation", "posting_extraction", "description_quality"]) {
        respondProducer(await modelCall(app, operation), [source]);
      }
      if (ordinal === 1) {
        respondProducer(await modelCall(app, "jobs.role_analysis"), [source]);
        const extract = await modelCall(app, "requirements.extract");
        const selection = typedExtraction(extract, { status: "needs_review" });
        extract.reply({ ...selection, unresolved: [{ question: "Which specification applies?",
          reason: "The posting refers to an absent appendix.", evidence_refs: selection.language.evidence_refs }] });
      }
      const result = (await completed(api, search.runId)).result as { jobIds: string[] };
      const id = result.jobIds[0]!;
      const attempt = await requirementsAttempt(api, id);
      expect(attempt).toMatchObject({ job_id: id, state: "blocked", failure_code: "extraction_uncertain" });
      expect(attempt).not.toHaveProperty("failure_details");
      jobs.push(id);
      priorAttempts.push(attempt);
    }
    const receipts = await app.requirementsExtractionReceipts();
    expect(receipts).toMatchObject([{ ownerKey: priorAttempts[0]!.attempt_id, status: "succeeded" }]);
    expect(priorAttempts[1]!.attempt_id).not.toBe(receipts[0]!.ownerKey);
    const revision = priorAttempts[0]!.posting_revision;
    await json(api, "patch", `/v1/jobs/${jobs[0]}`, { expectedRevision: revision, description: "The specification changed." });
    const calls = app.external.calls.filter(call => call.path === "/model").length;
    await app.upgradeSource();
    expect(await requirementsAttempt(api, jobs[0]!)).toEqual({ ...priorAttempts[0], failure_details: { receiptId: receipts[0]!.receiptId } });
    expect(await requirementsAttempt(api, jobs[1]!)).toEqual(priorAttempts[1]);
    for (const id of jobs) {
      expect(await json(api, "get", `/v1/jobs/${id}/requirements`)).toBeNull();
      expect(await json(api, "get", `/v1/jobs/${id}/fit`)).toMatchObject({ score: null });
    }
    expect(await app.requirementsExtractionReceipts()).toEqual(receipts);
    expect(app.external.calls.filter(call => call.path === "/model")).toHaveLength(calls);
  });
});

test("a refused extraction and cancellation settle only the corresponding Requirements attempts", async ({ api, app }) => {
  await createBaseline(api);
  const rejectedJob = await captureReusePosting(api, "refused-extraction", COMMON_DEMAND);
  const rejected = await refreshJob(api, rejectedJob);
  const extraction = await modelCall(app, "requirements.extract");
  const decision = typedExtraction(extraction, { requirements: [{ localId: "r1", text: COMMON_DEMAND }] });
  decision.requirements[0]!.evidence_refs = ["not-in-the-quote-inventory"];
  extraction.reply(decision);
  expect(await terminal(api, rejected.runId)).toMatchObject({ status: "failed", errorCode: "foreign_or_duplicate_evidence_id" });
  const refusal = await requirementsAttempt(api, rejectedJob.job_id);
  expect(refusal).toMatchObject({ attempt_id: rejected.runId, job_id: rejectedJob.job_id, state: "blocked",
    failure_code: "foreign_or_duplicate_evidence_id", completed_at: expect.any(String) });

  const acceptedJob = await captureReusePosting(api, "accepted-extraction-sibling", `${COMMON_DEMAND}\nReview the saved record monthly.`);
  const { snapshot } = await acceptReuseRequirements(api, app, acceptedJob,
    [{ localId: "r1", text: COMMON_DEMAND }], { r1: { verdict: "new" } });
  const accepted = await json(api, "get", `/v1/jobs/${acceptedJob.job_id}/requirements`);

  const cancelledJob = await captureReusePosting(api, "cancelled-extraction", "Run controlled operational reviews.");
  const stopped = await refreshJob(api, cancelledJob);
  const held = await modelCall(app, "requirements.extract");
  expect(await requirementsAttempt(api, cancelledJob.job_id)).toMatchObject({ attempt_id: stopped.runId,
    state: "running", failure_code: null, completed_at: null });
  await json(api, "post", `/v1/action-runs/${stopped.runId}/cancel`, {});
  expect(await terminal(api, stopped.runId)).toMatchObject({ status: "cancelled" });
  await expect.poll(() => held.closed).toBe(true);
  expect(await requirementsAttempt(api, cancelledJob.job_id)).toMatchObject({ attempt_id: stopped.runId, state: "cancelled",
    failure_code: "cancelled", completed_at: expect.any(String) });
  expect(await requirementsAttempt(api, rejectedJob.job_id)).toEqual(refusal);
  for (const job of [rejectedJob, cancelledJob]) expect(await json(api, "get", `/v1/jobs/${job.job_id}/requirements`)).toBeNull();
  expect(await json(api, "get", `/v1/jobs/${acceptedJob.job_id}/requirements`)).toEqual(accepted);
  const paid = await app.requirementsExtractionReceipts();
  expect(paid).toHaveLength(3);
  expect(paid).toEqual(expect.arrayContaining([
    expect.objectContaining({ status: "succeeded", inputFingerprint: normalizationFingerprint(extraction.body) }),
    expect.objectContaining({ status: "succeeded", receiptId: snapshot.requirements[0]!.extraction_determination_id }),
    expect.objectContaining({ status: "uncertain", inputFingerprint: normalizationFingerprint(held.body), costUsd: null }),
  ]));
  expect(modelCount(app, "requirements.extract")).toBe(3);
  expect(modelCount(app, "requirements.match_catalog")).toBe(1);
});

test("independent postings keep distinct occurrence IDs and share the canonical qualification receipt", async ({ api, app }) => {
  const { library } = await createBaseline(api);
  const achievement = library.roles[0]!.achievements[0]!;
  const scores: FitState["score"][] = [];
  const requirements: NormalizedSnapshot["requirements"][number][] = [];
  let comparisonFingerprint: string | undefined;
  for (const index of [1, 2, 3]) {
    const job = await captureReusePosting(api, `independent-demand-${index}`, posting(index).description);
    const started = await refreshJob(api, job);
    const extraction = await modelCall(app, "requirements.extract");
    extraction.reply(typedExtraction(extraction, { requirements: [{ localId: "r1", text: COMMON_DEMAND }] }));
    const retained = requirements[0];
    if (!retained) {
      const matching = await modelCall(app, "requirements.match_catalog");
      expect(matching.body.context).toMatchObject({ scope: "full_catalog", candidates: [],
        incoming: [{ local_id: "r1", model_source_id: "incoming:r1" }] });
      expect(catalogSource(matching, "incoming:r1")).toMatchObject({ definition: COMMON_DEMAND });
      const selection = qualifiedCatalogMatching(matching, { r1: { verdict: "new" } });
      comparisonFingerprint = normalizationFingerprint(selection);
      matching.reply(selection);
    }
    await completed(api, started.runId);
    const snapshot = await json<NormalizedSnapshot>(api, "get", `/v1/jobs/${job.job_id}/requirements`);
    const occurrence = snapshot.requirements[0]!;
    expect(snapshot.requirements).toHaveLength(1);
    expect(occurrence).toMatchObject({ local_id: "r1", job_id: job.job_id, source_hash: job.source_hash,
      spans: [expect.objectContaining({ quote: COMMON_DEMAND })] });
    if (retained) expect(occurrence).toMatchObject({ requirement_id: retained.requirement_id,
      normalized_demand: { demand_fingerprint: retained.normalized_demand.demand_fingerprint } });
    requirements.push(occurrence);
    const pending = firstFit(api, job.job_id);
    if (!retained) {
      const qualification = await modelCall(app, "fit.qualification-batch");
      expect(qualificationBindings(qualification)).toMatchObject([{ requirement_id: occurrence.requirement_id,
        demand_fingerprint: occurrence.normalized_demand.demand_fingerprint }]);
      qualification.reply(qualificationBatchDecision(qualification, () => ({
        achievementIds: [achievement.achievement_id], evidenceSourceIds: [`evidence:${achievement.source_refs[0]!.source_id}`],
      })));
    }
    const response = await pending;
    expect(response.status(), await response.text()).toBe(200);
    const fit = await json<FitState>(api, "get", `/v1/jobs/${job.job_id}/fit`);
    expect(fit).toMatchObject({ current: true, stale_reasons: [], score: { score: 10 } });
    scores.push(fit.score);
  }
  expect(new Set(requirements.map(row => row.occurrence_id)).size).toBe(3);
  expect(new Set(scores.map(row => row.assessments[0]!.assessment_id)).size).toBe(1);
  const receipts = await app.fitProviderReceipts();
  expect(receipts).toMatchObject([{ receiptId: scores[0]!.assessments[0]!.provenance.receipt_id, status: "succeeded" }]);
  for (const [index, row] of requirements.entries()) {
    expect((await json<FitState>(api, "get", `/v1/jobs/${row.job_id}/fit`)).score).toEqual(scores[index]);
  }
  const [receiptId] = requirements[0]!.equivalence_determination_ids;
  expect(receiptId).toBeTruthy();
  for (const occurrence of requirements) {
    expect(occurrence.equivalence_determination_ids).toEqual([receiptId]);
    expect(occurrence.provenance.resolution).toMatchObject([{ receipt_id: receiptId,
      prompt_version: "requirements-qualified-catalog-v1", accepted_result_fingerprint: comparisonFingerprint }]);
  }
  expect(modelCount(app, "requirements.extract")).toBe(3);
  expect(modelCount(app, "requirements.match_catalog")).toBe(1);
  expect(modelCount(app, "fit.qualification-batch")).toBe(1);
});

for (const fault of ["missing decision", "foreign decision", "foreign citation", "worker interruption"] as const) {
  const title = fault === "worker interruption" ? "worker interruption during normalization preserves accepted authority"
    : `per-job normalization refuses a ${fault} without publishing partial authority`;
  test(title, async ({ api, app }) => {
    const seed = await createScoredFit(api, app, `normalization-${fault.replaceAll(" ", "-")}`);
    const accepted = await json<NormalizedSnapshot>(api, "get", `/v1/jobs/${seed.posting.job_id}/requirements`);
    const catalogBefore = await readCatalog(api);
    const demands = [
      { localId: "inspection", text: "Inspect hydraulic seals before restarting a pump." },
      { localId: "log", text: "Record the pressure readings after each restart." },
    ];
    const job = await captureReusePosting(api, "normalization-refusal", demands.map(row => row.text).join("\n"));
    const started = await refreshJob(api, job);
    const extraction = await modelCall(app, "requirements.extract");
    extraction.reply(typedExtraction(extraction, { requirements: demands }));
    const matching = await modelCall(app, "requirements.match_catalog");
    expect(matching.body.context).toMatchObject({ scope: "full_catalog", candidates: [
      expect.objectContaining({ requirement_id: accepted.requirements[0]!.requirement_id }),
    ], incoming: [{ local_id: "inspection" }, { local_id: "log" }] });
    const invalid = qualifiedCatalogMatching(matching, { inspection: { verdict: "new" }, log: { verdict: "new" } });
    if (fault === "missing decision") invalid.decisions.pop();
    if (fault === "foreign decision") invalid.decisions[1]!.local_id = "foreign:unrecorded-decision";
    if (fault === "foreign citation") invalid.decisions[1]!.evidence_ref = "foreign:unrecorded-citation";
    const refusal = fault === "worker interruption" ? "model_operation_unsettled"
      : fault === "foreign citation" ? "missing_source_citation" : "incomplete_catalog_matching";
    if (fault === "worker interruption") {
      expect(await requirementsAttempt(api, job.job_id)).toMatchObject({ attempt_id: started.runId, state: "running" });
      const replacement = await app.restartWorker();
      expect(replacement.current).not.toBe(replacement.previous);
      await expect.poll(() => matching.closed).toBe(true);
    } else matching.reply(invalid);
    expect(await terminal(api, started.runId)).toMatchObject({ status: "failed", errorCode: refusal, cancellationRequested: false });
    expect(await requirementsAttempt(api, job.job_id)).toMatchObject({ attempt_id: started.runId, state: "blocked",
      failure_code: refusal, completed_at: expect.any(String) });
    expect(await json(api, "get", `/v1/jobs/${job.job_id}/requirements`)).toBeNull();
    expect((await json<{ score: null }>(api, "get", `/v1/jobs/${job.job_id}/fit`)).score).toBeNull();
    expect(await readCatalog(api)).toEqual(catalogBefore);
    expect(await json<NormalizedSnapshot>(api, "get", `/v1/jobs/${seed.posting.job_id}/requirements`)).toEqual(accepted);
    expect((await json<FitState>(api, "get", `/v1/jobs/${seed.posting.job_id}/fit`)).score).toEqual(seed.fit.score);
    expect(modelCount(app, "requirements.match_catalog")).toBe(2);
    expect(modelCount(app, "fit.qualification-batch")).toBe(1);
  });
}

for (const fault of ["missing row", "foreign requirement slot", "foreign citation"] as const) {
  test(`qualification refuses a ${fault} without publishing a partial score`, async ({ api, app }) => {
    const seed = await createScoredFit(api, app, `qualification-${fault.replaceAll(" ", "-")}`);
    const secondDemand = "Check the assigned reviewer before authorizing a change.";
    const job = await captureReusePosting(api, "qualification-refusal", `${COMMON_DEMAND}\n${secondDemand}`);
    await acceptReuseRequirements(api, app, job,
      [{ localId: "r1", text: COMMON_DEMAND }, { localId: "r2", text: secondDemand }],
      { r1: { verdict: "new" }, r2: { verdict: "new" } });
    const normalized = await json<NormalizedSnapshot>(api, "get", `/v1/jobs/${job.job_id}/requirements`);
    expect(normalized.requirements).toHaveLength(2);
    const pending = firstFit(api, job.job_id);
    const batch = await modelCall(app, "fit.qualification-batch");
    const achievement = seed.library.roles[0]!.achievements[0]!;
    const invalid = qualificationBatchDecision(batch, () => ({ achievementIds: [achievement.achievement_id],
      evidenceSourceIds: [`evidence:${achievement.source_refs[0]!.source_id}`] }));
    expect(invalid.requirements).toHaveLength(2);
    if (fault === "missing row") invalid.requirements.pop();
    if (fault === "foreign requirement slot") Object.assign(invalid.requirements[1]!, { requirement_index: 3 });
    if (fault === "foreign citation") invalid.requirements[1]!.evidence = [{ source_id: "foreign-unowned-evidence", quote: "A source that was never supplied." }];
    const errors = {
      "missing row": "model_schema_violation", "foreign requirement slot": "model_schema_violation",
      "foreign citation": "model_schema_violation",
    };
    batch.reply(invalid);
    const result = await pending;
    expect(result.ok(), await result.text()).toBe(false);
    expect(await result.json()).toMatchObject({ error: { code: errors[fault] } });
    expect(await json<NormalizedSnapshot>(api, "get", `/v1/jobs/${job.job_id}/requirements`)).toEqual(normalized);
    expect((await json<{ score: null }>(api, "get", `/v1/jobs/${job.job_id}/fit`)).score).toBeNull();
    expect((await json<FitState>(api, "get", `/v1/jobs/${seed.posting.job_id}/fit`)).score).toEqual(seed.fit.score);
    expect(modelCount(app, "fit.qualification-batch")).toBe(2);
  });
}

test("an unsupported-language posting is skipped while its English sibling is assessed", async ({ api, app, page }) => {
  const { library } = await createBaseline(api);
  const modelSettings = await json<{ revision: number }>(api, "get", "/v1/settings");
  await json(api, "patch", "/v1/settings", { expectedRevision: modelSettings.revision, dailyBudgetUsd: 0 });
  const settings = await json<{ revision: number }>(api, "get", "/v1/discovery/settings");
  await json(api, "patch", "/v1/discovery/settings", { expectedRevision: settings.revision, boards: ["indeed"], hoursOld: 0, newJobLimit: 2 });
  const started = await action(api, "discovery.search", { queries: ["Synthetic recovery engineer"], locations: ["Madrid"] });
  const source = await app.external.next();
  expect(source.path).toBe("/jobstreaming/indeed");
  const english = posting(41);
  const spanish: CohortPosting = { ...posting(42), description: "Mantener la recuperación de los flujos de trabajo.", unsupported: true };
  const { unsupported: _fixtureOnly, ...spanishSource } = spanish;
  source.respond(indeedPage({ jobs: [english, spanishSource], cursor: null, complete: true }));
  await Promise.all([english, spanish].map(async row => {
    const extraction = await app.external.next({ match: call => call.body["operation"] === "requirements.extract"
      && modelSources(call)[0]!.text === row.description });
    respondProducer(extraction, [row]);
  }));
  const matching = await modelCall(app, "requirements.match_catalog");
  matching.reply(qualifiedCatalogMatching(matching, { r1: { verdict: "new" } }));
  await serveQualification(app, library);
  const { jobs } = await json<{ jobs: { job_id: string; url: string }[] }>(api, "get", "/v1/jobs");
  expect(jobs).toHaveLength(2);
  const englishId = jobs.find(job => job.url === english.url)!.job_id;
  const spanishId = jobs.find(job => job.url === spanish.url)!.job_id;
  expect((await completed(api, started.runId))["result"]).toMatchObject({ ok: true, status: "completed", preparation: {
    status: "succeeded", assessedJobs: 1, failedJobs: 0, skippedJobs: 1,
    skipped: [{ jobId: spanishId, reason: "unsupported_posting_language" }],
  } });
  expect((await json<FitState>(api, "get", `/v1/jobs/${englishId}/fit`)).current).toBe(true);
  expect((await json<{ score: null }>(api, "get", `/v1/jobs/${spanishId}/fit`)).score).toBeNull();
  expect(await json(api, "get", `/v1/jobs/${spanishId}/requirements`)).toMatchObject({ status: "unsupported_language" });
  await page.goto("/jobs?fit_state=unassessed");
  const row = page.getByRole("row").filter({ hasText: spanish.title });
  await expect(row.getByRole("link", { name: "Skipped · non-English posting" })).toHaveAttribute("href", `/runs/${started.runId}`);
  await row.getByRole("link", { name: spanish.title, exact: true }).click();
  const fitPanel = page.getByRole("region", { name: "Person fit", exact: true });
  await expect(fitPanel).toContainText("Person fit was skipped because this posting was identified as non-English");
  await expect(fitPanel.getByRole("link", { name: "View preparation run" })).toHaveAttribute("href", `/runs/${started.runId}`);
  const updated = await json<{ job_id: string }>(api, "post", "/v1/jobs/capture", {
    url: spanish.url, title: spanish.title, company: spanish.company, description: "A new English-language posting describes a different position.",
  });
  expect(updated.job_id).toBe(spanishId);
  await expect(fitPanel).toContainText("This preparation run checked an earlier posting revision. The current posting has no saved Fit score.");
  await expect(fitPanel.getByRole("link", { name: "View preparation run" })).toHaveAttribute("href", `/runs/${started.runId}`);
  expect(await json(api, "get", `/v1/jobs/${spanishId}/fit`)).toMatchObject({ score: null });
  await page.goto("/jobs?fit_state=unassessed");
  await expect(row.getByRole("link", { name: "Not assessed · posting changed", exact: true })).toHaveAttribute("href", `/runs/${started.runId}`);
  expect(app.external.calls.filter((call) => call.body?.["operation"] === "requirements.match_catalog")).toHaveLength(1);
  expect(app.external.calls.filter((call) => call.body?.["operation"] === "fit.qualification-batch")).toHaveLength(1);
});

test("cancelling unsettled initial Fit preserves the preparation manifest and spends no retry allowance", async ({ api, app }, testInfo) => {
  const { library } = await createBaseline(api);
  const posted = posting(51);
  const started = await action(api, "discovery.search", {
    boards: ["indeed"], newJobLimit: 1, hoursOld: 0,
    queries: ["Synthetic recovery engineer"], locations: ["Madrid"],
  });
  const source = await app.external.next();
  expect(source.path).toBe("/jobstreaming/indeed");
  source.respond(indeedPage({ jobs: [posted], cursor: null, complete: true }));
  await serveSearchAssessment(app, library, posted.description, { qualificationExpected: false });
  const held = await modelCall(app, "fit.qualification-batch");
  const { jobs } = await json<{ jobs: { job_id: string }[] }>(api, "get", "/v1/jobs");
  expect(jobs).toHaveLength(1);
  const jobId = jobs[0]!.job_id;
  const requirements = () => json<NormalizedSnapshot>(api, "get", `/v1/jobs/${jobId}/requirements`);
  const accepted = await requirements();
  expect(accepted.requirements).toHaveLength(1);
  expect(await json(api, "post", `/v1/action-runs/${started.runId}/cancel`, {})).toMatchObject({ cancellationRequested: true });
  const stopped = await terminal(api, started.runId);
  expect(stopped).toMatchObject({ status: "cancelled" });
  await expect.poll(() => held.closed).toBe(true);
  const cancelled = await json<{ status: string; jobIds: string[]; steps: { stage: string; status: string }[] }>(
    api, "get", `/v1/preparation/runs/${started.runId}`);
  expect(cancelled).toMatchObject({ status: "cancelled", jobIds: [jobId] });
  expect(cancelled.steps.filter(step => step.status === "pending" || step.status === "running")).toEqual([]);
  expect(await requirements()).toEqual(accepted);
  const paid = await app.fitProviderReceipts();
  expect(paid).toMatchObject([{ status: "uncertain", inputFingerprint: normalizationFingerprint(held.body), costUsd: null }]);
  const beforeRetry = app.external.calls.filter(call => call.path !== "/catalog").length;

  const retryRuns = () => json(api, "get", "/v1/action-runs?action=preparation.retry");
  const beforeAdmission = await retryRuns();
  const retry = await api.post("/v1/actions/preparation.retry", { data: { run_id: started.runId } });
  expect(retry.status(), await retry.text()).toBe(409);
  const refusal = await retry.json();
  expect(refusal).toMatchObject({ error: { code: "model_operation_unsettled" } });
  expect(await retryRuns()).toEqual(beforeAdmission);
  expect(await app.fitProviderReceipts()).toEqual(paid);
  expect(await requirements()).toEqual(accepted);
  expect((await json<{ score: null }>(api, "get", `/v1/jobs/${jobId}/fit`)).score).toBeNull();
  expect(app.external.calls.filter(call => call.path !== "/catalog")).toHaveLength(beforeRetry);
  expect(modelCount(app, "fit.qualification-batch")).toBe(1);
  expect(await json(api, "get", `/v1/action-runs/${started.runId}`)).toEqual(stopped);
  await testInfo.attach("cancelled-search-fit-receipt", { contentType: "application/json", body: JSON.stringify({
    searchId: started.runId, status: stopped.status, disconnected: held.closed, receipt: paid[0],
    retryStatus: retry.status(), retryError: refusal.error.code, providerCalls: modelCount(app, "fit.qualification-batch"),
  }) });
});

for (const firstFailed of [false, true]) {
  test(firstFailed
    ? "worker replacement retains a failed Requirements result and finishes the saved sibling"
    : "worker replacement keeps accepted Requirements and Fit while the saved sibling resumes", async ({ api, app }) => {
    const { library } = await createBaseline(api);
    const modelSettings = await json<{ revision: number }>(api, "get", "/v1/settings");
    await json(api, "patch", "/v1/settings", {
      expectedRevision: modelSettings.revision, dailyBudgetUsd: 0, laneConcurrency: { requirements: 1 },
    });
    const settings = await json<{ revision: number }>(api, "get", "/v1/discovery/settings");
    await json(api, "patch", "/v1/discovery/settings", {
      expectedRevision: settings.revision, boards: ["indeed"], hoursOld: 0, newJobLimit: 2, resultsPerSite: 2,
    });
    const first = { ...posting(52), description: "Maintain first-job workflow recovery." };
    const second = { ...posting(53), description: "Document the later job’s operational handover." };
    const blocker = await captureReusePosting(api, "cohort-recovery-lane-holder", "Mantener las herramientas del equipo.");
    const started = await action(api, "discovery.search", {
      queries: ["Synthetic recovery engineer"], locations: ["Madrid"],
    });
    const board = () => app.external.next({ match: call => call.path === "/jobstreaming/indeed" });
    (await board()).respond(indeedPage({ jobs: [first], cursor: "saved-sibling", complete: false }));
    const secondPage = board();
    await serveSearchAssessment(app, library, first.description, firstFailed ? {
      qualificationExpected: false,
      catalogDecision: call => {
        const refused = qualifiedCatalogMatching(call, { capability: { verdict: "new" } });
        refused.decisions[0]!.evidence_ref = "foreign:unrecorded-citation";
        return refused;
      },
    } : {});

    type VisibleRun = { jobIds: string[]; executionPolicy: unknown; steps: {
      jobId: string | null; stage: string; status: string; errorCode: string | null; result: unknown;
    }[] };
    const state = () => json<VisibleRun>(api, "get", `/v1/preparation/runs/${started.runId}`);
    const firstJob = await json<{ jobs: { job_id: string; url: string }[] }>(api, "get", "/v1/jobs");
    const firstId = firstJob.jobs.find((row) => row.url === first.url)!.job_id;
    await expect.poll(async () => (await state()).steps.find((row) => row.jobId === firstId &&
      row.stage === (firstFailed ? "requirements" : "fit"))?.status).toBe(firstFailed ? "failed" : "succeeded");

    // Keep the saved sibling waiting for capacity without crossing provider
    // admission. The API-held reservation survives replacing the worker.
    const holding = api.post(`/v1/jobs/${blocker.job_id}/requirements`, {
      data: { expected_posting_revision: blocker.revision, expected_revision: 0 },
    });
    const held = await modelCall(app, "requirements.extract");
    expect(modelSources(held)[0]!.text).toBe(blocker.description);
    const sourcePage = await secondPage;
    expect(sourcePage.body["query"]).toContain('cursor: "saved-sibling"');
    sourcePage.respond(indeedPage({ jobs: [second], cursor: null, complete: true }));

    const queue = new URLSearchParams({ aggregateId: started.runId, type: "PreparationWaitingForCapacity", stage: "requirements" });
    const waits = async () => {
      const { events } = await json<{ events: { payload: { reason: string; jobId: string } }[] }>(api, "get", `/v1/events?${queue}`);
      return events.filter(event => event.payload.reason === "model_lane_busy").map(event => event.payload.jobId);
    };
    await expect.poll(waits).toHaveLength(1);
    const { jobs } = await json<{ jobs: { job_id: string; url: string }[] }>(api, "get", "/v1/jobs");
    const secondId = jobs.find(row => row.url === second.url)!.job_id;
    expect(await waits()).toEqual([secondId]);
    const before = await state();
    expect(before.jobIds).toEqual(expect.arrayContaining([firstId, secondId]));
    expect(before.jobIds).toHaveLength(2);
    expect(before.executionPolicy).toMatchObject({ version: "search-jobs-v1" });
    const stableSteps = before.steps.filter((row) => row.jobId === firstId && ["succeeded", "failed"].includes(row.status));
    const priorRequirements = await json<NormalizedSnapshot | null>(api, "get", `/v1/jobs/${firstId}/requirements`);
    const priorFit = await json<FitState | { score: null }>(api, "get", `/v1/jobs/${firstId}/fit`);
    if (firstFailed) {
      expect(priorRequirements).toBeNull();
      expect(priorFit.score).toBeNull();
    } else {
      expect(priorRequirements?.requirements).toHaveLength(1);
      expect(priorFit).toMatchObject({ current: true, score: { score: 10 } });
    }

    const replacement = await app.restartWorker();
    expect(replacement.current).not.toBe(replacement.previous);
    await expect.poll(waits).toEqual([secondId, secondId]);
    expect(modelCount(app, "requirements.extract")).toBe(2);
    expect(held.closed).not.toBe(true);
    held.reply(typedExtraction(held, { classification: "non_english", status: "unsupported_language" }));
    const blockerResult = await holding;
    expect(blockerResult.ok(), await blockerResult.text()).toBe(true);
    await serveSearchAssessment(app, library, second.description);
    const outcome = await completed(api, started.runId);
    expect(outcome.result).toMatchObject({
      status: firstFailed ? "partial" : "completed",
      newJobIds: expect.arrayContaining([firstId, secondId]),
      preparation: { assessedJobs: firstFailed ? 1 : 2, failedJobs: firstFailed ? 1 : 0 },
    });
    const after = await state();
    expect(after.jobIds).toEqual(before.jobIds);
    expect(after.steps).toEqual(expect.arrayContaining(stableSteps));
    expect(await json(api, "get", `/v1/jobs/${firstId}/requirements`)).toEqual(priorRequirements);
    expect(await json(api, "get", `/v1/jobs/${firstId}/fit`)).toMatchObject({ score: priorFit.score });
    expect(await json(api, "get", `/v1/jobs/${secondId}/fit`)).toMatchObject({ current: true, score: { score: 10 } });
    const external = app.external.calls;
    expect(external.filter((call) => call.path === "/jobstreaming/indeed")).toHaveLength(2);
    expect(external.filter((call) => call.path === "/posting-page")).toHaveLength(0);
    expect(modelCount(app, "requirements.extract")).toBe(3);
    expect(external.filter((call) => call.body?.["operation"] === "requirements.match_catalog")).toHaveLength(2);
    expect(external.filter((call) => call.body?.["operation"] === "fit.qualification-batch")).toHaveLength(firstFailed ? 1 : 2);
  });
}

test.describe("per-job Fit receipt recovery", () => {
  test.use({ modelReceiptDebugger: true });

  test("a settled Fit receipt survives worker loss and qualifies a second identical demand without a second bill", async ({ api, app }) => {
    const { library } = await createBaseline(api);
    const settings = await json<{ revision: number }>(api, "get", "/v1/discovery/settings");
    await json(api, "patch", "/v1/discovery/settings", { expectedRevision: settings.revision, boards: ["indeed"], hoursOld: 0, newJobLimit: 1 });

    async function startSearch(row: CohortPosting) {
      const run = await action(api, "discovery.search", {
        queries: ["Synthetic recovery engineer"], locations: ["Madrid"],
      });
      const source = await app.external.next();
      expect(source.path).toBe("/jobstreaming/indeed");
      source.respond(indeedPage({ jobs: [row], cursor: null, complete: true }));
      return run;
    }

    async function savedJob(url: string) {
      const { jobs } = await json<{ jobs: { job_id: string; url: string }[] }>(api, "get", "/v1/jobs");
      const saved = jobs.find((job) => job.url === url);
      expect(saved, "The acquired posting is already committed").toBeTruthy();
      return saved!.job_id;
    }

    const first = posting(61);
    const search = await startSearch(first);
    await serveSearchAssessment(app, library, first.description, { beforeQualification: () => app.armModelReceiptPause() });
    const pausedReceiptId = await app.waitForModelReceiptPause();
    const jobId = await savedJob(first.url);
    const run = await json<{ sharedAssessments: { jobId: string; assessmentRunId: string }[] }>(
      api, "get", `/v1/preparation/runs/${search.runId}`);
    expect(run.sharedAssessments).toMatchObject([{ jobId, assessmentRunId: expect.any(String) }]);
    const ownerKey = "shared:" + createHash("sha256").update(JSON.stringify([run.sharedAssessments[0]!.assessmentRunId, "fit"])).digest("hex");
    const before = await app.fitProviderReceipts();
    expect(before).toEqual([{
      receiptId: pausedReceiptId, ownerKey, status: "succeeded", inputFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
      costUsd: 0.0001,
    }]);
    expect((await json<{ score: null }>(api, "get", `/v1/jobs/${jobId}/fit`)).score).toBeNull();
    const callsBeforeRestart = app.external.calls.length;
    const replacement = await app.restartWorker();
    expect(replacement.current).not.toBe(replacement.previous);
    expect((await completed(api, search.runId)).result).toMatchObject({
      ok: true, status: "completed", preparation: { assessedJobs: 1, failedJobs: 0 },
    });
    expect(await app.fitProviderReceipts()).toEqual(before);
    expect(app.external.calls).toHaveLength(callsBeforeRestart);

    const firstFit = await json<FitState>(api, "get", `/v1/jobs/${jobId}/fit`);
    expect(firstFit).toMatchObject({ current: true, score: { score: 10 } });
    expect(firstFit.score.assessments[0]!.provenance.receipt_id).toBe(pausedReceiptId);

    const requirements = await json<NormalizedSnapshot>(api, "get", `/v1/jobs/${jobId}/requirements`);
    const requirementId = requirements.requirements[0]!.requirement_id;
    const peer = { ...posting(62), description: first.description };
    const second = await startSearch(peer);
    // The second exact demand gets a new source-bound role decision for
    // its distinct title and reuses the established catalog and Fit authority.
    const extraction = await modelCall(app, "requirements.extract");
    expect(modelSources(extraction).map(source => source.text)).toEqual(expect.arrayContaining([peer.description, peer.title]));
    extraction.reply(typedExtraction(extraction, { requirements: [{ localId: "capability", text: peer.description }] }));
    expect((await completed(api, second.runId)).result).toMatchObject({
      ok: true, status: "completed", preparation: { assessedJobs: 1, failedJobs: 0 },
    });
    const secondJobId = await savedJob(peer.url);
    expect(secondJobId).not.toBe(jobId);
    const peerRequirements = await json<NormalizedSnapshot>(api, "get", `/v1/jobs/${secondJobId}/requirements`);
    expect(peerRequirements.requirements).toMatchObject([{ job_id: secondJobId, requirement_id: requirementId }]);
    expect(peerRequirements.requirements[0]!.occurrence_id).not.toBe(requirements.requirements[0]!.occurrence_id);
    expect(modelCount(app, "requirements.match_catalog")).toBe(1);
    const secondFit = await json<FitState>(api, "get", `/v1/jobs/${secondJobId}/fit`);
    expect(secondFit).toMatchObject({ current: true, score: { score: 10 } });
    expect(secondFit.score.assessments[0]!.assessment_id).toBe(firstFit.score.assessments[0]!.assessment_id);
    expect(secondFit.score.assessments[0]!.provenance.receipt_id).toBe(pausedReceiptId);
    expect(await app.fitProviderReceipts()).toEqual(before);
    expect(app.external.calls.filter((call) => call.body?.["operation"] === "fit.qualification-batch")).toHaveLength(1);
  });
});

test("a Profile edit during qualification refuses stale authority and preserves prior scores", async ({ api, app }) => {
  const seed = await createScoredFit(api, app, "initial-fit-profile-race");
  const job = await captureReusePosting(api, "new-job-profile-race", COMMON_DEMAND);
  await acceptReuseRequirements(api, app, job, [{ localId: "r1", text: COMMON_DEMAND }], { r1: { verdict: "new" } });
  const requirements = () => json<NormalizedSnapshot>(api, "get", `/v1/jobs/${job.job_id}/requirements`);
  const accepted = await requirements();
  const pending = firstFit(api, job.job_id);
  const batch = await modelCall(app, "fit.qualification-batch");
  const profile = await json<Profile>(api, "get", "/v1/profile");
  await json(api, "patch", "/v1/profile", { expectedProfileVersion: profile.profileVersion, profile: { ...profile.profile,
    resume: { ...profile.profile.resume, experience_entries: profile.profile.resume.experience_entries.map((row, index) => index ? row
      : { ...row, summary: "Maintained services with a newly reviewed operational summary." }) } } });
  const achievement = seed.library.roles[0]!.achievements[0]!;
  batch.reply(qualificationBatchDecision(batch, () => ({ achievementIds: [achievement.achievement_id],
    evidenceSourceIds: [`evidence:${achievement.source_refs[0]!.source_id}`] })));
  const refused = await pending;
  expect(refused.status(), await refused.text()).toBe(409);
  expect(await refused.json()).toMatchObject({ error: { code: "revision_conflict" } });
  expect(await requirements()).toEqual(accepted);
  expect((await json<{ score: null }>(api, "get", `/v1/jobs/${job.job_id}/fit`)).score).toBeNull();
  expect((await json<FitState>(api, "get", `/v1/jobs/${seed.posting.job_id}/fit`)).score).toEqual(seed.fit.score);
  expect(modelCount(app, "fit.qualification-batch")).toBe(2);
});
