import { action, completed, expect, json, modelCall, test } from "../harness/fixtures.js";
import { baseline, createBaseline } from "./core-data.js";
import { indeedPage } from "./indeed-data.js";
import { qualificationBatchDecision } from "./qualification-data.js";
import { extractionBody, typedExtraction } from "./requirements-data.js";
import { reusableModelCatalog } from "./reuse-data.js";

const posting = {
  job_key: "shared-cutoff-vacancy", title: "Synthetic systems engineer", company: "Synthetic employer", location: "Madrid",
  description: "The employer would prefer a Workflow Operations Certificate.",
};

test("Separate searches deliver one current Fit against each frozen cutoff and reuse the verified PDF", async ({ api, app, page }) => {
  await createBaseline(api);
  async function search(threshold: number) {
    const settings = await json<{ revision: number }>(api, "get", "/v1/settings");
    await json(api, "patch", "/v1/settings", { expectedRevision: settings.revision, minFitScore: threshold });
    const run = await action(api, "discovery.search", { queries: [posting.title], locations: ["Madrid"], boards: ["indeed"],
      newJobLimit: 1, resultsPerSite: 1, hoursOld: 0, prepareResumes: true });
    const page = await app.external.next({ match: call => call.path === "/jobstreaming/indeed" });
    page.respond(indeedPage({ jobs: [posting], cursor: null, complete: true }));
    return run.runId;
  }
  const initial = await search(9);
  const extraction = await modelCall(app, "requirements.extract");
  extraction.reply(typedExtraction(extraction, { credentials: [{ text: posting.description, credential: "Workflow Operations Certificate",
    priority: "nice_to_have", priorityText: posting.description }] }));
  const qualification = await modelCall(app, "fit.qualification-batch");
  qualification.reply(qualificationBatchDecision(qualification, () => ({ kind: "missing" })));
  const first = await completed(api, initial);
  expect(first.result).toMatchObject({ preparation: { assessedJobs: 1, readyResumes: 0, failedJobs: 0 } });
  const [job] = (first.result as { newJobIds: string[] }).newJobIds;
  const path = `/v1/jobs/${job}/fit`;
  const fit = await json<{ score: { revision: number } }>(api, "get", path);
  const corrected = await json<{ score: { revision: number; score: number } }>(api, "post", `${path}/correct`, {
    expected_revision: fit.score.revision, score: 8, rationale: "Explicit synthetic owner correction for this opening.",
  });
  expect(corrected.score.score).toBe(8);
  const paidBefore = app.external.calls.filter(call => call.path === "/model").length;
  const high = await search(9);
  expect((await completed(api, high)).result).toMatchObject({ newJobs: 0, preparation: { assessedJobs: 1, readyResumes: 0, failedJobs: 0 } });
  const low = await search(7);
  expect((await completed(api, low)).result).toMatchObject({ newJobs: 0, preparation: { assessedJobs: 1, readyResumes: 1, failedJobs: 0 } });
  type Run = { sharedAssessments: { assessmentRunId: string; generation: number; disposition: string }[];
    steps: { stage: string; result: { revision?: number; artifact_id?: string; resume_id?: string } }[] };
  const history = (id: string) => json<Run>(api, "get", `/v1/preparation/runs/${id}`);
  const [owner, a, b] = await Promise.all([history(initial), history(high), history(low)]);
  expect(owner.sharedAssessments).toHaveLength(1);
  for (const result of [a, b]) {
    expect(result.sharedAssessments).toMatchObject([{ disposition: "reused", generation: owner.sharedAssessments[0]!.generation,
      assessmentRunId: owner.sharedAssessments[0]!.assessmentRunId }]);
    expect(result.steps.find(step => step.stage === "fit")?.result).toMatchObject({ revision: corrected.score.revision, score: 8 });
  }
  expect(a.steps.find(step => step.stage === "compose")?.result).toMatchObject({ skip: "below_fit_threshold", threshold: 9 });
  const artifact = b.steps.find(step => step.stage === "render")!.result;
  const pdf = await api.get(`/v1/resumes/${artifact.resume_id}/export?format=pdf&artifact_id=${artifact.artifact_id}`);
  expect(pdf.status()).toBe(200);
  expect((await pdf.body()).subarray(0, 5).toString()).toBe("%PDF-");
  const repeated = await search(7);
  expect((await completed(api, repeated)).result).toMatchObject({ preparation: { readyResumes: 1 } });
  expect((await history(repeated)).steps.find(step => step.stage === "render")?.result)
    .toMatchObject({ skip: "resume_already_rendered", artifact_id: artifact.artifact_id });
  const alternate = await json<{ template: { templateId: string; activeVersion: { versionId: string } } }>(api, "post", "/v1/resume-templates", {
    displayName: "Alternative search template", theme: { fontScale: 1.04 },
  });
  await json(api, "post", "/v1/resume-templates/default", { templateId: alternate.template.templateId,
    versionId: alternate.template.activeVersion.versionId, expectedRevision: 0 });
  const changed = await search(7);
  expect((await completed(api, changed)).result).toMatchObject({ preparation: { readyResumes: 1 } });
  const refreshedSteps = (await history(changed)).steps;
  const refreshed = refreshedSteps.find(step => step.stage === "render")!.result;
  expect(refreshedSteps.find(step => step.stage === "compose")!.result).toMatchObject({
    resume_id: refreshed.resume_id, artifact_id: refreshed.artifact_id,
  });
  expect(refreshed.resume_id).toBe(artifact.resume_id);
  expect(refreshed.artifact_id).toBeTruthy();
  expect(refreshed.artifact_id).not.toBe(artifact.artifact_id);
  expect(app.external.calls.filter(call => call.path === "/model")).toHaveLength(paidBefore);
  expect(app.external.calls.map(call => call.body["operation"])).not.toContain("jobs.role_analysis");
  await page.goto(`/runs/${high}`);
  const outcomes = page.getByRole("region", { name: "Preparation outcomes" });
  await expect(outcomes.getByText("Résumé cutoff for this search · 9/10")).toBeVisible();
  await expect(outcomes.getByText(/below fit threshold · requested cutoff 9\/10/)).toBeVisible();
  await outcomes.getByText("Technical details", { exact: true }).click();
  await expect(outcomes.getByText(/Reused saved assessment · assessment succeeded · request succeeded/)).toBeVisible();
  await page.goto(`/runs/${low}`);
  await expect(outcomes.getByText("Résumé cutoff for this search · 7/10")).toBeVisible();
  await expect(outcomes.getByRole("listitem").filter({ hasText: "render" })).toContainText("Succeeded");

});

test("A search can detach while a second search follows the same in-flight assessment", async ({ api, app, page }) => {
  const { profile } = await createBaseline(api);
  async function sighting(resultsPerSite: number) {
    const run = await action(api, "discovery.search", { queries: [posting.title], locations: ["Madrid"], boards: ["indeed"],
      newJobLimit: 1, resultsPerSite, hoursOld: 0 });
    const page = await app.external.next({ match: call => call.path === "/jobstreaming/indeed" });
    page.respond(indeedPage({ jobs: [posting], cursor: null, complete: true }));
    return run.runId;
  }
  const first = await sighting(1);
  const extraction = await modelCall(app, "requirements.extract");
  const edited = structuredClone(baseline);
  edited.resume.language_entries = [{ id: "french", language: "French", proficiency: "Fluent" }];
  await json(api, "patch", "/v1/profile", { expectedProfileVersion: profile.profileVersion, profile: edited });
  extraction.reply(typedExtraction(extraction, { credentials: [{ text: posting.description, credential: "Workflow Operations Certificate",
    priority: "nice_to_have", priorityText: posting.description }] }));
  // Role admission owns extraction. Hold the later shared qualification so
  // both searches can subscribe to the same durable assessment before Stop.
  const qualification = await modelCall(app, "fit.qualification-batch");
  const second = await sighting(2);
  type Link = { assessmentRunId: string; generation: number; disposition: string; status: string };
  const links = async (id: string) => (await json<{ sharedAssessments: Link[] }>(api, "get", `/v1/preparation/runs/${id}`)).sharedAssessments;
  const initial = await links(first);
  await expect.poll(() => links(second)).toMatchObject([{ disposition: "joined", generation: initial[0]!.generation,
    assessmentRunId: initial[0]!.assessmentRunId, status: "pending" }]);
  const stopped = await json<{ cancellationRequested: boolean }>(api, "post", `/v1/action-runs/${first}/cancel`, {});
  expect(stopped.cancellationRequested).toBe(true);
  expect((await json<{ cancellationRequested: boolean }>(api, "get", `/v1/action-runs/${initial[0]!.assessmentRunId}`)).cancellationRequested).toBe(false);
  qualification.reply(qualificationBatchDecision(qualification, () => ({ kind: "missing" })));
  expect((await completed(api, second)).result).toMatchObject({ preparation: { assessedJobs: 1, failedJobs: 0 } });
  expect(await links(second)).toMatchObject([{ disposition: "joined", status: "succeeded" }]);
  await expect.poll(() => links(first)).toMatchObject([{ disposition: "started", status: "cancelled" }]);
  await page.goto(`/runs/${second}`);
  const outcomes = page.getByRole("region", { name: "Preparation outcomes" });
  await outcomes.getByText("Technical details", { exact: true }).click();
  await expect(outcomes.getByText(/Joined existing assessment · assessment succeeded · request succeeded/)).toBeVisible();

  for (const operation of ["requirements.extract", "fit.qualification-batch"]) {
    expect(app.external.calls.filter(call => call.body["operation"] === operation)).toHaveLength(1);
  }
});

test("A replacement worker resumes the same shared Fit after Requirements have been accepted", async ({ api, app }) => {
  test.setTimeout(120_000);
  await createBaseline(api);
  const settings = await json<{ revision: number }>(api, "get", "/v1/settings");
  await json(api, "patch", "/v1/settings", { expectedRevision: settings.revision, dailyBudgetUsd: 0, laneConcurrency: { scoring: 1 } });
  const holder = await json<{ job_id: string; revision: number }>(api, "post", "/v1/jobs/capture", {
    url: "https://example.com/jobs/independent-scheduler", title: "Synthetic scheduler", company: "Synthetic company",
    description: "A Synthetic Scheduler Certificate would help.",
  });
  const holderRequirements = api.post(`/v1/jobs/${holder.job_id}/requirements`, { data: { expected_revision: 0,
    expected_posting_revision: holder.revision } });
  const firstExtraction = await modelCall(app, "requirements.extract");
  firstExtraction.reply(typedExtraction(firstExtraction, { credentials: [{ text: "A Synthetic Scheduler Certificate would help.",
    credential: "Synthetic Scheduler Certificate", priority: "nice_to_have", priorityText: "would help" }] }));
  expect((await holderRequirements).ok()).toBe(true);
  const occupancy = api.post(`/v1/jobs/${holder.job_id}/fit/assess`, { data: { expected_revision: 0, prepare_wording: false,
    prepare_coverage: false }, timeout: 110_000 });
  const held = await modelCall(app, "fit.qualification-batch");
  const search = await action(api, "discovery.search", { queries: ["Synthetic systems engineer"], locations: ["Madrid"], boards: ["indeed"],
    newJobLimit: 1, resultsPerSite: 1, hoursOld: 0 });
  (await app.external.next({ match: call => call.path === "/jobstreaming/indeed" })).respond(indeedPage({ jobs: [posting], cursor: null, complete: true }));
  const extraction = await modelCall(app, "requirements.extract");
  extraction.reply(typedExtraction(extraction, { credentials: [{ text: posting.description, credential: "Workflow Operations Certificate",
    priority: "nice_to_have", priorityText: posting.description }] }));
  const history = () => json<{ sharedAssessments: { assessmentRunId: string; generation: number }[];
    steps: { stage: string; status: string; result: { revision: number } }[] }>(api, "get", `/v1/preparation/runs/${search.runId}`);
  await expect.poll(async () => (await history()).steps.find(step => step.stage === "requirements")).toMatchObject({ status: "succeeded", result: { revision: 1 } });
  const link = (await history()).sharedAssessments[0]!;
  const waits = async () => (await json<{ events: { stage: string; payload: { reason: string } }[] }>(api, "get",
    `/v1/events?aggregateId=${link.assessmentRunId}&type=PreparationWaitingForCapacity`)).events.filter(event => event.stage === "fit" && event.payload.reason === "model_lane_busy").length;
  await expect.poll(waits).toBe(1);
  const replacement = await app.restartWorker();
  expect(replacement.current).not.toBe(replacement.previous);
  await expect.poll(waits, { timeout: 50_000 }).toBe(2);
  held.reply(qualificationBatchDecision(held, () => ({ kind: "missing" })));
  expect((await occupancy).ok()).toBe(true);
  const recovered = await modelCall(app, "fit.qualification-batch");
  recovered.reply(qualificationBatchDecision(recovered, () => ({ kind: "missing" })));
  expect((await completed(api, search.runId)).result).toMatchObject({ preparation: { assessedJobs: 1, failedJobs: 0 } });
  expect((await history()).sharedAssessments).toMatchObject([{ generation: link.generation, assessmentRunId: link.assessmentRunId,
    status: "succeeded", assessmentStatus: "succeeded" }]);
  expect(app.external.calls.filter(call => call.body["operation"] === "requirements.extract")).toHaveLength(2);
  expect(app.external.calls.filter(call => call.body["operation"] === "fit.qualification-batch")).toHaveLength(2);
});

for (const race of ["matching", "different title", "edited after transfer"] as const) test({
  matching: "In-flight search follows a newly verified representative vacancy under its frozen draft policy",
  "different title": "In-flight search refuses a newly verified representative with different role evidence",
  "edited after transfer": "In-flight search refuses changes to a representative after verified transfer",
}[race], async ({ api, app }) => {
  await createBaseline(api);
  const canonical = await json<{ job_id: string; revision: number }>(api, "post", "/v1/jobs/capture", {
    url: "https://example.com/jobs/canonical-workflow-engineer",
    title: race === "different title" ? "Synthetic facilities manager" : posting.title, company: posting.company,
    location: posting.location, description: posting.description,
  });
  async function verify(job: { job_id: string; revision: number }) {
    const pending = api.post(`/v1/jobs/${job.job_id}/employer-postings`, { data: { expectedRevision: job.revision,
      url: "https://job-boards.greenhouse.io/synthetic/jobs/12001" } });
    const provider = await app.external.next({ match: call => call.path === "/posting-page" });
    const url = "https://boards-api.greenhouse.io/v1/boards/synthetic/jobs/12001";
    expect(provider.body["url"]).toBe(url);
    provider.respond({ finalUrl: url, statusCode: 200, html: JSON.stringify({ id: 12001, internal_job_id: 19301 }) });
    const response = await pending;
    expect(response.ok(), await response.text()).toBe(true);
  }
  await verify(canonical);
  const search = await action(api, "discovery.search", { queries: ["Synthetic systems engineer"], locations: ["Madrid"], boards: ["indeed"],
    newJobLimit: 1, resultsPerSite: 1, hoursOld: 0, prepareResumes: true, minFitScore: 9, allowBelowThreshold: true });
  (await app.external.next({ match: call => call.path === "/jobstreaming/indeed" })).respond(indeedPage({ jobs: [posting], cursor: null, complete: true }));
  const extraction = await modelCall(app, "requirements.extract");
  const criteria = { credentials: [{ text: posting.description, credential: "Workflow Operations Certificate",
    priority: "nice_to_have" as const, priorityText: posting.description }] };
  extraction.reply(typedExtraction(extraction, criteria));
  const held = await modelCall(app, "fit.qualification-batch");
  const run = () => json<{ jobIds: string[]; sharedAssessments: { jobId: string; postingRevision: number; status: string }[];
    steps: { jobId: string; stage: string; result: { resume_id?: string; vacancyId?: string } }[] }>(api, "get", `/v1/preparation/runs/${search.runId}`);
  const links = (await run()).sharedAssessments;
  expect(links).toHaveLength(1);
  const observed = links[0]!;
  expect(observed.jobId).not.toBe(canonical.job_id);
  const originalRequirements = `/v1/jobs/${observed.jobId}/requirements`;
  const { revision, extraction_determination_id } = await json<{ revision: number; extraction_determination_id: string }>(
    api, "get", originalRequirements);
  await verify({ job_id: observed.jobId, revision: observed.postingRevision });
  expect(await json(api, "get", `/v1/jobs/${observed.jobId}`)).toMatchObject({ vacancy_id: canonical.job_id });
  held.reply(qualificationBatchDecision(held, () => ({ kind: "missing" })));
  const settled = completed(api, search.runId);
  if (race === "different title") {
    expect((await settled).result).toMatchObject({ status: "partial", preparation: { assessedJobs: 0, failedJobs: 1,
      failures: [expect.objectContaining({ jobId: observed.jobId, stage: "fit", code: "posting_source_changed" })] } });
    expect(await json(api, "get", originalRequirements)).toMatchObject({ revision, extraction_determination_id });
    expect(await json(api, "get", `/v1/jobs/${canonical.job_id}/requirements`)).toBeNull();
    expect(await json(api, "get", `/v1/resumes?jobId=${canonical.job_id}`)).toMatchObject({ resumes: [] });
    expect(app.external.calls.filter(call => call.body["operation"] === "requirements.extract")).toHaveLength(1);
    return;
  }
  // The representative may reuse accepted qualification or need a new call
  // if the superseded member could no longer publish its held result.
  const outcome = settled.then(run => ({ run }));
  const nextCall = () => app.external.next({ match: call => call.path === "/model" }).then(call => ({ call }));
  let next = await Promise.race([outcome, nextCall()]);
  if (race === "edited after transfer") {
    expect("call" in next, "Hold the representative's Requirements call before changing its posting").toBe(true);
  }
  if ("call" in next) {
    expect(next.call.body["operation"]).toBe("requirements.extract");
    if (race === "edited after transfer") {
      const transfer = await run();
      expect(transfer.sharedAssessments).toMatchObject([{ jobId: canonical.job_id, status: "pending" }]);
      const currentPosting = await json<{ revision: number }>(api, "get", `/v1/jobs/${canonical.job_id}`);
      await json(api, "patch", `/v1/jobs/${canonical.job_id}`, { expectedRevision: currentPosting.revision,
        title: "Synthetic facilities manager", description: "Supervise maintenance of commercial facilities." });
      next.call.reply(typedExtraction(next.call, criteria));
      const refusal = await Promise.race([outcome, nextCall()]);
      expect("run" in refusal, "Edited role evidence must not trigger another shared model request").toBe(true);
      expect((await settled).result).toMatchObject({ status: "partial", preparation: { assessedJobs: 0, failedJobs: 1,
        failures: [expect.objectContaining({ jobId: canonical.job_id, stage: "fit", code: "posting_source_changed" })] } });
      expect(await json(api, "get", originalRequirements)).toMatchObject({ revision, extraction_determination_id });
      expect(await json(api, "get", `/v1/jobs/${canonical.job_id}/requirements`)).toBeNull();
      expect(await json(api, "get", `/v1/resumes?jobId=${canonical.job_id}`)).toMatchObject({ resumes: [] });
      return;
    }
    next.call.reply(typedExtraction(next.call, criteria));
    next = await Promise.race([outcome, nextCall()]);
    if ("call" in next) {
      expect(next.call.body["operation"]).toBe("fit.qualification-batch");
      next.call.reply(qualificationBatchDecision(next.call, () => ({ kind: "missing" })));
    }
  }
  expect((await settled).result).toMatchObject({ preparation: { assessedJobs: 1, readyResumes: 1, failedJobs: 0 } });
  const current = await run();
  expect(current).toMatchObject({ jobIds: [canonical.job_id], minFitScore: 9, allowBelowThreshold: true,
    sharedAssessments: [{ jobId: canonical.job_id, status: "succeeded" }] });
  expect(current.steps).toContainEqual(expect.objectContaining({ jobId: observed.jobId, stage: "vacancy_redirect", result: { vacancyId: canonical.job_id } }));
  const resume = current.steps.find(step => step.jobId === canonical.job_id && step.stage === "render")!.result.resume_id;
  expect(await json(api, "get", `/v1/resumes/${resume}`)).toMatchObject({ resume: { job_id: canonical.job_id } });
});

test("A changed execution policy refreshes role-admitted Requirements before shared Fit without another sighting", async ({ api, app }) => {
  reusableModelCatalog(app);
  await createBaseline(api);
  const search = await action(api, "discovery.search", { queries: ["Synthetic systems engineer"], locations: ["Madrid"], boards: ["indeed"],
    newJobLimit: 1, resultsPerSite: 1, hoursOld: 0 });
  (await app.external.next({ match: call => call.path === "/jobstreaming/indeed" })).respond(indeedPage({ jobs: [posting], cursor: null, complete: true }));
  const old = await modelCall(app, "requirements.extract");
  type Link = { assessmentRunId: string; generation: number; status: string };
  const history = () => json<{ sharedAssessments: Link[] }>(api, "get", `/v1/preparation/runs/${search.runId}`);
  expect((await history()).sharedAssessments).toEqual([]);
  const settings = await json<{ revision: number; providerModels: { codex: string }; codexReasoningEfforts: Record<string, string> }>(api, "get", "/v1/settings");
  const model = settings.providerModels.codex;
  const before = (old.body["execution"] as { reasoning_effort: string }).reasoning_effort;
  const effort = before === "low" ? "high" : "low";
  await json(api, "patch", "/v1/settings", { expectedRevision: settings.revision, codexReasoningEfforts: { [model]: effort } });
  const facts = { credentials: [{ text: posting.description, credential: "Workflow Operations Certificate", priority: "nice_to_have" as const,
    priorityText: posting.description }] };
  old.reply(typedExtraction(old, facts));
  const replacement = await modelCall(app, "requirements.extract");
  expect(replacement.body["execution"]).toMatchObject({ reasoning_effort: effort });
  replacement.reply(typedExtraction(replacement, facts));
  const fit = await modelCall(app, "fit.qualification-batch");
  fit.reply(qualificationBatchDecision(fit, () => ({ kind: "missing" })));
  expect((await completed(api, search.runId)).result).toMatchObject({ preparation: { assessedJobs: 1, failedJobs: 0 } });
  const finished = (await history()).sharedAssessments[0]!;
  expect(finished).toMatchObject({ generation: 1, status: "succeeded", assessmentRunId: expect.any(String) });
  expect(app.external.calls.filter(call => call.path === "/jobstreaming/indeed")).toHaveLength(1);
  expect(app.external.calls.filter(call => call.body["operation"] === "requirements.extract")).toHaveLength(2);
  expect(app.external.calls.filter(call => call.body["operation"] === "fit.qualification-batch")).toHaveLength(1);
});

test("Search role admission reports its exact rejected requirement receipt", async ({ api, app }) => {
  await createBaseline(api);
  const search = await action(api, "discovery.search", { queries: ["Synthetic workflow auditor"], locations: ["Madrid"],
    boards: ["indeed"], resultsPerSite: 1, newJobLimit: 1, hoursOld: 0 });
  (await app.external.next({ match: call => call.path === "/jobstreaming/indeed" }))
    .respond(indeedPage({ jobs: [posting], cursor: null, complete: true }));
  const extraction = await modelCall(app, "requirements.extract");
  const decision = typedExtraction(extraction, { requirements: [
    { text: posting.description, localId: "workflow", priority: "must_have", priorityText: posting.description },
  ] });
  extractionBody(decision).requirements[0]!.priority_evidence_refs = ["foreign-evidence-id"];
  extraction.reply(decision);
  const result = await completed(api, search.runId);
  const [job] = (result.result as { newJobIds: string[] }).newJobIds;
  expect(result.result).toMatchObject({ preparation: { assessedJobs: 0, failedJobs: 1,
    failures: [{ jobId: job, stage: "requirements", code: "foreign_or_duplicate_evidence_id" }] } });
  const path = "/v1/jobs/" + job + "/requirements";
  const attempt = await json<{ attempt_id: string; failure_details: { receiptId: string } }>(api, "get", path + "/attempts/latest");
  expect(attempt).toMatchObject({ state: "blocked", failure_code: "foreign_or_duplicate_evidence_id", failure_details: { receiptId: expect.any(String) } });
  const history = await json<{ sharedAssessments: { assessmentRunId: string }[] }>(api, "get", "/v1/preparation/runs/" + search.runId);
  expect(history).toMatchObject({ steps: expect.arrayContaining([expect.objectContaining({ stage: "requirements", status: "failed",
    errorCode: "foreign_or_duplicate_evidence_id", result: { attemptId: attempt.attempt_id, receiptId: attempt.failure_details.receiptId } })]) });
  expect(history.sharedAssessments).toEqual([]);
  const admissions = await json<{ runs: unknown[] }>(api, "get", "/v1/action-runs?action=preparation.assess_discovered");
  expect(admissions.runs).toMatchObject([{ status: "failed", errorCode: "foreign_or_duplicate_evidence_id" }]);
  expect(await json(api, "get", path)).toBeNull();
});
