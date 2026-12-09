import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { TestInfo } from "@playwright/test";
import { indeedPage } from "./indeed-data.js";
import { linkedinCard, linkedinLocatedCard } from "./linkedin-data.js";
import { test, expect, getJsonAfterIdle, json, action, completed, terminal, modelCall, type ApplicationStack, type ExternalCall } from "../harness/fixtures.js";
import { baseline, createBaseline, createPosting, current, type Library, type Profile, type Resume } from "./core-data.js";
import { createScoredFit, groupedCoverageDecision, type FitState, type GroupedCoverageContext } from "./fit-data.js";
import { qualificationBatchDecision } from "./qualification-data.js";
import { admitPreviousSearch, previousSearchTest, servePostingAssessment, serveQualification, serveSavedAssessment, serveSearchAssessment } from "./search-assessment-data.js";
import type { NormalizedSnapshot } from "./consolidation-data.js";
import { catalogMatching, citeSources, modelSources, QUALIFIED_MATCH_PROMPT, typedExtraction } from "./requirements-data.js";
import { respondProducer } from "./preparation-cohort-data.js";
import { acceptReuseRequirements, captureReusePosting, type CapturedPosting } from "./reuse-data.js";

// Source pages and independent Fit actions may be at external boundaries simultaneously.
function externalStream(app: ApplicationStack, match: (call: ExternalCall) => boolean): ApplicationStack {
  return { ...app, external: { ...app.external, next: (options) => app.external.next({ ...options, match }) } };
}

const assessments = (app: ApplicationStack) => externalStream(app,
  (call) => !call.path.startsWith("/jobstreaming/") && call.body?.["operation"] !== "discovery.role_target_match");
const boardPage = (app: ApplicationStack) => app.external.next({ match: (call) => call.path === "/jobstreaming/indeed" });
const readDraft = async <T extends Resume = Resume>(api: Parameters<typeof json>[0], resumeId: string) =>
  (await json<{ resume: T }>(api, "get", `/v1/resumes/${resumeId}`)).resume;

test("Jobs Start search delivers an approved PDF before an explicit wording check and retains it after restart", async ({ api, app, page }) => {
  const { library } = await createBaseline(api, { ...baseline, experience: {
    target_role: "Synthetic systems engineer", target_locations: "Madrid",
  } });
  const settings = await json<{ revision: number }>(api, "get", "/v1/discovery/settings");
  await json(api, "patch", "/v1/discovery/settings", {
    expectedRevision: settings.revision, boards: ["linkedin"], hoursOld: 0, newJobLimit: 1,
  });
  await page.goto("/jobs");
  const admission = page.waitForResponse((response) => new URL(response.url()).pathname === "/v1/actions/discovery.search"
    && response.request().method() === "POST");
  await page.getByRole("button", { name: "Start search", exact: true }).click();
  const admitted = await admission;
  expect(admitted.status()).toBe(202);
  expect(admitted.request().postDataJSON()).toMatchObject({ prepareResumes: true });
  const { runId } = await admitted.json() as { runId: string };
  const listing = await app.external.next();
  expect(listing.path).toContain("/jobstreaming/linkedin/jobs-guest/jobs/api/seeMoreJobPostings/search?");
  listing.raw(linkedinLocatedCard(1937, "Madrid", "Synthetic delivery owner"));
  const detail = await app.external.next();
  expect(detail.path).toBe("/jobstreaming/linkedin/jobs/view/1937");
  detail.raw('<div class="show-more-less-html__markup"><p>Maintain durable workflow recovery in Madrid.</p></div>');
  await serveSearchAssessment(app, library, "Maintain durable workflow recovery in Madrid.");
  const search = (await completed(api, runId)).result as { newJobIds: string[] };
  expect(search).toMatchObject({ newJobs: 1, preparation: { assessedJobs: 1, readyResumes: 1, failedJobs: 0 } });
  expect(app.external.calls.filter(call => call.body?.["operation"] === "fit.wording-coverage-grouped"
    || call.body?.["operation"] === "jobs.role_analysis" || call.body?.["operation"] === "discovery.title_screen"
    || call.body?.["operation"] === "discovery.role_target_match")).toHaveLength(0);

  const achievement = library.roles[0]!.achievements[0]!;
  const { jobs } = await json<{ jobs: { job_id: string }[] }>(api, "get", "/v1/jobs");
  expect(jobs).toHaveLength(1);
  const firstDrafts = await json<{ resumes: Resume[] }>(api, "get", `/v1/resumes?jobId=${jobs[0]!.job_id}`);
  expect(firstDrafts.resumes).toHaveLength(1);
  const reviewable = firstDrafts.resumes[0]!;
  const earlyRevision = current(reviewable);
  const earlyArtifact = earlyRevision.renders[0]!.artifact_id;
  expect(earlyRevision.mechanical.status).toBe("valid");
  expect(earlyRevision.fixed_wording_coverage).toBeUndefined();
  expect(earlyRevision.renders).toHaveLength(1);
  expect(reviewable.accepted_revision_id).toBeNull();
  const direct = await api.post("/v1/resumes", { data: { job_id: jobs[0]!.job_id, expected_profile_revision: library.profileVersion,
    mode: "tailored", _fixed_fit_revision: 1 } });
  expect(direct.status()).toBe(422);
  expect(await direct.json()).toMatchObject({ error: { code: "invalid_resume_request" } });
  const earlyExport = await api.get(`/v1/resumes/${reviewable.resume_id}/export?format=pdf&artifact_id=${earlyArtifact}`);
  expect(earlyExport.status()).toBe(200);
  const earlyBytes = await earlyExport.body();
  await expect(page.getByRole("region", { name: "Job search progress" }).getByText("1 résumé ready", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Synthetic delivery owner", exact: true }).click();
  await page.getByRole("tab", { name: "Resume", exact: true }).click();
  await expect(page.getByText("Wording coverage pending", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Open PDF preview", exact: true })).toHaveAttribute("href", `/artifacts/${earlyArtifact}`);
  await page.getByRole("button", { name: "Accept resume", exact: true }).click();
  await expect.poll(async () => (await readDraft(api, reviewable.resume_id)).accepted_revision_id).toBe(earlyRevision.revision_id);
  const reviewed = await readDraft(api, reviewable.resume_id);
  expect(reviewed.acceptances).toMatchObject([{ review_status: "not_requested" }]);
  const [job] = search.newJobIds;
  const manual = await action(api, "fit.refresh_coverage", { job_id: job, prepare_wording: true });
  const coverage = await modelCall(app, "fit.wording-coverage-grouped");
  const grouped = (coverage.body["context"] as GroupedCoverageContext).binding;
  const evidenceSourceId = `evidence:${achievement.source_refs[0]!.source_id}`;
  expect(grouped.achievement_id).toBe(achievement.achievement_id);
  expect(grouped.approved_variants.map((row) => row.variant_id)).toEqual([achievement.baseline_variant_id]);
  coverage.reply(groupedCoverageDecision(coverage, {
    evidenceSourceId, status: "not_covered", action: "propose_wording",
    gapRequirementIds: grouped.requirements.map((row) => row.requirement_id),
  }));
  const alternative = "Documented recovery for the durable workflow service I implemented.";
  const authoring = await modelCall(app, "profile.wording_authoring");
  authoring.reply({
    support: "supported", text: alternative,
    rationale: "Use the same recovery work already present in the authored achievement.",
    citations: citeSources(authoring, [achievement.source_refs[0]!.source_id]),
  });

  await completed(api, manual.runId);
  const recorded = await json<{ jobIds: string[]; status: string; steps: { jobId: string | null; stage: string; status: string;
    result?: { resume_id?: string; artifact_id?: string } }[] }>(api, "get", `/v1/preparation/runs/${runId}`);
  expect(recorded).toMatchObject({ status: "succeeded", jobIds: [job] });
  const steps = new Map(recorded.steps.map((step) => [step.stage, step]));
  for (const stage of ["discover", "requirements", "fit", "compose", "render"]) expect(steps.get(stage)?.status, stage).toBe("succeeded");
  const fit = await json<FitState>(api, "get", `/v1/jobs/${job}/fit`);
  expect(fit.score.assessments.map((row) => row.assessment_id)).toEqual(grouped.requirements.map((row) => row.assessment_id));
  expect(steps.has("wording")).toBe(false);
  expect(fit.coverage.wording_gaps).toContainEqual(expect.objectContaining({
    requirement_id: grouped.requirements[0]!.requirement_id, proposal_status: "pending", proposal_id: expect.any(String),
  }));
  const proposed = (await json<Library>(api, "get", "/v1/profile/wording")).variants.find((row) => row.text === alternative);
  expect(proposed).toMatchObject({ status: "pending", approval_id: null });
  expect(steps.get("render")?.jobId).toBe(job);
  expect(steps.get("render")?.result?.resume_id).toBe(steps.get("compose")?.result?.resume_id);
  const resumeId = steps.get("compose")?.result?.resume_id;
  const artifactId = steps.get("render")?.result?.artifact_id;
  expect(resumeId).toBeTruthy();
  expect(artifactId).toBeTruthy();
  expect(artifactId).toBe(earlyArtifact);
  expect(resumeId).toBe(reviewable.resume_id);
  const replacement = await app.restartWorker();
  expect(replacement.current).not.toBe(replacement.previous);
  await page.reload();
  await page.getByRole("tab", { name: "Resume", exact: true }).click();
  const { resume: saved } = await getJsonAfterIdle<{ resume: Resume }>(api, `/v1/resumes/${resumeId}`);
  expect(saved.revisions).toHaveLength(1);
  expect(saved.acceptances).toEqual(reviewed.acceptances);
  expect(saved.version).toBe(reviewed.version);
  const draft = current(saved);
  expect(draft.renders).toEqual(earlyRevision.renders);
  expect(draft.revision_id).toBe(earlyRevision.revision_id);
  expect(draft.document.experience[0]!.bullets[0]!.variant_id).toBe(achievement.baseline_variant_id);
  expect(draft.selected_variants.some((row) => row.variant_id === proposed!.variant_id)).toBe(false);
  const recordedPdf = await api.get(`/v1/resumes/${resumeId}/export?format=pdf&artifact_id=${artifactId}`);
  expect(recordedPdf.status()).toBe(200);
  expect(await recordedPdf.body()).toEqual(earlyBytes);
  await page.getByRole("link", { name: "Open PDF preview", exact: true }).click();
  await expect(page).toHaveURL((url) => url.pathname === `/artifacts/${artifactId}`);
  await expect(page.getByRole("heading", { name: "Recorded PDF preview" })).toBeVisible();
  const downloading = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download recorded PDF", exact: true }).click();
  const bytes = await readFile((await (await downloading).path())!);
  const sha = (data: Buffer) => createHash("sha256").update(data).digest("hex");
  expect(sha(bytes)).toBe(sha(await recordedPdf.body()));
  const pdfText = (await app.inspectPdf(bytes)).text.replace(/\s+/g, " ");
  expect(pdfText).toContain("Synthetic Candidate");
  expect(pdfText).toContain(baseline.resume.experience_entries[0]!.bullets[0]!);
  expect(pdfText).not.toContain(alternative);
});

const renderRetryTest = test.extend({cohortBoundaryDebugger: true});
renderRetryTest("search selects approved current wording and retries a failed PDF without repeating model work", async ({ api, app, page }) => {
  const { profile, library } = await createBaseline(api, { ...baseline, experience: {
    target_role: "Synthetic systems engineer", target_locations: "Madrid",
  } });
  const settings = await json<{ revision: number }>(api, "get", "/v1/discovery/settings");
  await json(api, "patch", "/v1/discovery/settings", {
    expectedRevision: settings.revision, boards: ["linkedin"], hoursOld: 0, newJobLimit: 1,
  });
  const achievement = library.roles[0]!.achievements[0]!;
  const wording = "Implemented a durable workflow service with a documented recovery process.";
  const authored = await json<Library>(api, "post", "/v1/profile/wording", {
    expectedProfileVersion: profile.profileVersion, achievementId: achievement.achievement_id,
    sourceRefs: achievement.source_refs, text: wording,
  });
  const variant = authored.variants.find((row) => row.text === wording)!;
  const approved = await json<Library>(api, "post", `/v1/profile/wording/${encodeURIComponent(variant.variant_id)}/decision`, {
    expectedProfileVersion: authored.profileVersion, expectedVariantRevision: variant.revision,
    exactText: wording, decision: "approve",
  });
  await app.failRendering();
  const search = await action(api, "discovery.search", { prepareResumes: true, queries: [], locations: [], expectedProfileVersion: approved.profileVersion });
  const listing = await app.external.next();
  listing.raw(linkedinCard(1938));
  const detail = await app.external.next();
  expect(detail.path).toBe("/jobstreaming/linkedin/jobs/view/1938");
  detail.raw('<div class="show-more-less-html__markup"><p>Maintain durable workflow recovery in Madrid.</p></div>');
  await serveSearchAssessment(app, approved, "Maintain durable workflow recovery in Madrid.");
  const first = (await completed(api, search.runId)).result as { newJobIds: string[] };
  expect(first).toMatchObject({ status: "partial", preparation: { assessedJobs: 1, readyResumes: 0,
    failures: [expect.objectContaining({ stage: "render" })] } });
  const [job] = first.newJobIds;
  const draftsBefore = await json<{ resumes: Resume[] }>(api, "get", `/v1/resumes?jobId=${job}`);
  expect(draftsBefore.resumes).toHaveLength(1);
  const draft = current(draftsBefore.resumes[0]!);
  expect(draft.document.experience[0]!.bullets[0]).toMatchObject({ variant_id: variant.variant_id, text: wording });
  expect(draft.selected_variants).toContainEqual(expect.objectContaining({ variant_id: variant.variant_id, approval_id: expect.any(String) }));
  expect(draft.coverage_manifest.requirements).toHaveLength(1);
  const calls = app.external.calls.length;
  await app.restoreRendering();
  await app.armCohortBoundaryPause("compose-inputs-frozen");
  const retry = await action(api, "preparation.retry", { run_id: search.runId, job_ids: [job] });
  await app.waitForCohortBoundaryPause("compose-inputs-frozen");
  const progress = page.getByRole("region", {name: "Job search progress", exact: true});
  try {
    await page.goto("/jobs");
    await expect(progress.getByText("1 résumé retrying", {exact: true})).toBeVisible();
    await expect(progress.getByText("1 résumé stopped", {exact: true})).toHaveCount(0);
    expect(await json(api, "get", "/v1/preparation/runs/" + search.runId + "?view=search-progress"))
      .toMatchObject({currentPreparation: {failedJobs: 0, failures: []}, resumeProgress: {[job!]: "retrying"}});
  } finally {
    await app.resumeCohortBoundary();
  }
  await completed(api, retry.runId);
  await expect(progress.getByText("1 résumé ready", {exact: true})).toBeVisible();
  const run = await json<{ steps: unknown[] }>(api, "get", `/v1/preparation/runs/${retry.runId}`);
  expect(run.steps).toContainEqual(expect.objectContaining({ stage: "render", status: "succeeded", result: expect.objectContaining({
    resume_id: draftsBefore.resumes[0]!.resume_id, artifact_id: expect.any(String),
  }) }));
  expect(run.steps).not.toContainEqual(expect.objectContaining({ stage: "wording" }));
  const original = "/v1/preparation/runs/" + search.runId;
  expect(await json(api, "get", original)).toMatchObject({ status: "partial", steps:
    expect.arrayContaining([expect.objectContaining({ stage: "render", status: "failed" })]) });
  expect(await json(api, "get", original + "?view=search-progress")).toMatchObject({
    currentPreparation: { readyResumes: 1, assessedJobs: 1, failedJobs: 0, failures: [] },
  });
  expect(app.external.calls).toHaveLength(calls);
  const after = current(await readDraft(api, draftsBefore.resumes[0]!.resume_id));
  expect(after.revision_id).toBe(draft.revision_id);
  const pdf = await api.get(`/v1/resumes/${draftsBefore.resumes[0]!.resume_id}/export?format=pdf&artifact_id=${after.renders[0]!.artifact_id}`);
  expect(pdf.status()).toBe(200);
  expect((await app.inspectPdf(await pdf.body())).text.replace(/\s+/g, " ")).toContain(wording);
  const saved = await readDraft(api, draftsBefore.resumes[0]!.resume_id);
  await json(api, "post", "/v1/resumes/" + saved.resume_id + "/accept", { expected_version: saved.version, override_review: false });
  const attachment = { resumeId: saved.resume_id, revisionId: saved.current_revision, artifactId: after.renders[0]!.artifact_id,
    sha256: createHash("sha256").update(await pdf.body()).digest("hex") };
  await json(api, "post", "/v1/jobs/" + job + "/outcomes", {
    idempotencyKey: "submitted-retry-artifact", kind: "applied_confirmation", submittedAttachment: attachment,
  });
  expect(await json(api, "get", "/v1/jobs/" + job + "/application")).toMatchObject({
    application: { submittedAttachment: { status: "known", ...attachment } },
  });
  expect(await json(api, "get", original + "?view=search-progress")).toMatchObject({
    currentPreparation: { readyResumes: 1, assessedJobs: 1, failedJobs: 0, failures: [] },
  });
});

async function acquireSearchDraft(app: ApplicationStack, library: Library, kind: "matched" | "missing" = "matched", achievementCount = 1) {
  const posting = {
    job_key: "draft-policy", url: "https://www.indeed.com/viewjob?jk=draft-policy", title: "Synthetic Recovery Engineer",
    company: "Synthetic Recovery Company", description: achievementCount > 1
      ? "Maintain durable workflow recovery and define change review ownership." : "Maintain durable workflow recovery.", location: "Madrid",
  };
  (await boardPage(app)).respond(indeedPage({ jobs: [posting], cursor: null, complete: true }));
  await servePostingAssessment(app, library, posting, { kind, achievementCount });
}

const groupedSearchWordingPredecessor = "06d51a734e127f9be448fffd57c71812347ac9b8";

const draftSearch = { boards: ["indeed"], newJobLimit: 1, hoursOld: 0,
  queries: ["Synthetic recovery engineer"], locations: ["Madrid"] };

const previousSearchWithRenderCheckpoint = previousSearchTest.extend({ cohortBoundaryDebugger: true });

previousSearchWithRenderCheckpoint("Search releases approved PDF slots to saved jobs before supplemental wording", async ({ api, app }, testInfo) => {
  // Four sequential PDF checkpoints and an intentional worker restart must
  // leave the final durable-action poll time to observe completion.
  test.setTimeout(150_000);
  const { library } = await createBaseline(api);
  const text = ["Implement durable workflow recovery.", "Maintain the service recovery documentation.",
    "Record the steps to recover a workflow.", "Build workflows that tolerate process interruption."];
  const postings = text.map((description, index) => ({ job_key: `wording-yield-${index}`, url: `https://www.indeed.com/viewjob?jk=wording-yield-${index}`,
    title: `Synthetic Recovery Engineer ${index + 1}`, company: "Synthetic Search Company", description, location: "Madrid" }));
  const search = await admitPreviousSearch(api, app, { ...draftSearch, prepareResumes: true, newJobLimit: postings.length, resultsPerSite: postings.length });
  (await boardPage(app)).respond(indeedPage({ jobs: postings, cursor: null, complete: true }));
  const nextPosting = () => app.external.next({ match: call => call.path === "/posting-page", timeout: 8_000 });
  const occupied = await Promise.all([nextPosting(), nextPosting(), nextPosting()]);
  const wordingCalls = () => app.external.calls.filter(call => call.body?.["operation"] === "fit.wording-coverage-grouped");
  const model = externalStream(app, call => call.path === "/model" && call.body?.["operation"] !== "fit.wording-coverage-grouped");
  const serve = async (call: ExternalCall) => {
    const posting = postings.find(row => row.url === call.body["url"])!;
    await servePostingAssessment(model, library, posting, { pageRequest: call, beforeQualification: async () => {
      expect(wordingCalls()).toHaveLength(0);
    } });
  };
  await expect.poll(async () => (await assessmentRun(api, search.runId)).jobIds.length).toBe(postings.length);
  await serve(occupied[0]!);
  const saved = await json<{ jobs: { job_id: string; url: string }[] }>(api, "get", "/v1/jobs");
  const firstJob = saved.jobs.find(row => row.url === occupied[0]!.body["url"])!;
  const drafts = (jobId: string) => json<{ resumes: Resume[] }>(api, "get", `/v1/resumes?jobId=${jobId}`);
  const expectPdf = (jobId: string) => expect.poll(
    async () => (await drafts(jobId)).resumes.flatMap(row => current(row).renders).length,
    { timeout: 30_000, message: "An approved PDF is published while other work is held" },
  ).toBe(1);
  await expectPdf(firstJob.job_id);
  const firstDraft = (await drafts(firstJob.job_id)).resumes[0]!;
  const artifact = current(firstDraft).renders[0]!.artifact_id;
  const earlyPdf = await api.get(`/v1/resumes/${firstDraft.resume_id}/export?format=pdf&artifact_id=${artifact}`);
  expect(earlyPdf.ok()).toBe(true);
  const earlyBytes = await earlyPdf.body();
  expect(await app.fitProviderReceipts()).toHaveLength(1);

  // The fourth posting cannot start until a worker permit is freed.
  const fourth = await nextPosting();
  expect(wordingCalls()).toHaveLength(0);
  const pendingUrls = [...occupied.slice(1), fourth].map(call => call.body["url"]).sort();
  const worker = await app.restartWorker();
  expect(worker.current).not.toBe(worker.previous);
  const resumed = await Promise.all([nextPosting(), nextPosting(), nextPosting()]);
  expect(resumed.map(call => call.body["url"]).sort()).toEqual(pendingUrls);
  const jobFor = (call: ExternalCall) => saved.jobs.find(row => row.url === call.body["url"])!.job_id;
  for (const call of resumed.slice(0, -1)) {
    await serve(call);
    await expectPdf(jobFor(call));
  }
  const last = resumed[resumed.length - 1]!;
  await app.armCohortBoundaryPause("render-before-publication");
  await serve(last);
  await app.waitForCohortBoundaryPause("render-before-publication");

  let authoring: ExternalCall;
  try {
    const draft = current((await drafts(jobFor(last))).resumes[0]!);
    expect(draft.renders).toHaveLength(0);
    const wording = await modelCall(app, "fit.wording-coverage-grouped");
    const binding = (wording.body["context"] as GroupedCoverageContext).binding;
    expect(binding.requirements).toHaveLength(1);
    replyWordingGroup(wording, library);
    const protectedGroup = await confirmSearchWordingGap(app, library);
    expect((protectedGroup.body["context"] as GroupedCoverageContext).binding.requirements).toHaveLength(postings.length);
    authoring = await modelCall(app, "profile.wording_authoring");
    expect(current((await drafts(jobFor(last))).resumes[0]!).selected_variants).toEqual(draft.selected_variants);
  } finally {
    await app.resumeCohortBoundary();
  }
  const achievement = library.roles[0]!.achievements[0]!;
  authoring.reply({ support: "supported", text: "Documented the recovery process for the durable workflow service I implemented.",
    rationale: "Only the recorded recovery work is expressed.", citations: citeSources(authoring, [achievement.source_refs[0]!.source_id]) });
  for (const _posting of postings.slice(1)) {
    const local = await searchWordingCall(api, app, search.runId, testInfo);
    const binding = (local.body["context"] as GroupedCoverageContext).binding;
    expect(binding.requirements).toHaveLength(1);
    expect((local.body["context"] as GroupedCoverageContext).missing_relations.every(row =>
      row.requirement_id === binding.requirements[0]!.requirement_id)).toBe(true);
    local.reply(groupedCoverageDecision(local, {
      evidenceSourceId: `evidence:${achievement.source_refs[0]!.source_id}`, status: "partial", action: "no_meaningful_gap",
    }));
  }
  expect((await completed(api, search.runId)).result).toMatchObject({ newJobs: postings.length,
    preparation: { assessedJobs: postings.length, readyResumes: postings.length, failedJobs: 0, wordingProposals: 1, wordingIssues: 0 } });
  expect(wordingCalls()).toHaveLength(postings.length + 1);
  expect(app.external.calls.filter(call => call.body?.["operation"] === "profile.wording_authoring")).toHaveLength(1);
  expect(await app.fitProviderReceipts()).toHaveLength(postings.length);
  const finalPdf = await api.get(`/v1/resumes/${firstDraft.resume_id}/export?format=pdf&artifact_id=${artifact}`);
  expect(finalPdf.ok()).toBe(true);
  expect(await finalPdf.body()).toEqual(earlyBytes);
});

test("individual wording approval refreshes the dependent Search draft and preserves its first PDF", async ({ api, app }) => {
  const { profile, library } = await createBaseline(api);
  const achievement = library.roles[0]!.achievements[0]!;
  const authored = await json<Library>(api, "post", "/v1/profile/wording", {
    expectedProfileVersion: profile.profileVersion, achievementId: achievement.achievement_id,
    sourceRefs: achievement.source_refs, text: "Documented workflow recovery for the service I implemented.",
  });
  const pending = authored.variants.find((variant) => variant.status === "pending")!;
  const started = await action(api, "discovery.search", { ...draftSearch, prepareResumes: true });
  const description = "Maintain durable workflow recovery.";
  (await boardPage(app)).respond(indeedPage({ jobs: [{ job_key: "draft-policy", title: "Synthetic Recovery Engineer",
    company: "Synthetic Recovery Company", description, location: "Madrid" }], cursor: null, complete: true }));
  await serveSearchAssessment(app, authored, description);
  expect((await completed(api, started.runId)).result).toMatchObject({ preparation: { readyResumes: 1 } });
  const { jobs } = await json<{ jobs: { job_id: string }[] }>(api, "get", "/v1/jobs");
  const getDraft = async () => {
    const { resumes } = await json<{ resumes: (Resume & { composition_freshness: { current: boolean } })[] }>(api, "get", `/v1/resumes?jobId=${jobs[0]!.job_id}`);
    expect(resumes).toHaveLength(1);
    return resumes[0]!;
  };
  const early = await getDraft();
  const pinned = current(early);
  expect(pinned.selected_variants).toContainEqual(expect.objectContaining({ variant_id: achievement.baseline_variant_id }));
  const artifact = pinned.renders[0]!.artifact_id;
  const url = `/v1/resumes/${early.resume_id}/export?format=pdf&artifact_id=${artifact}`;
  const bytes = await (await api.get(url)).body();
  const approved = await json<Library>(api, "post", `/v1/profile/wording/${encodeURIComponent(pending.variant_id)}/decision`, {
    expectedProfileVersion: authored.profileVersion, expectedVariantRevision: pending.revision, exactText: pending.text, decision: "approve",
  });
  expect(approved.variants.find((row) => row.variant_id === pending.variant_id)).toMatchObject({ status: "approved", approval_id: expect.any(String) });
  await expect.poll(async () => current(await getDraft()).document.experience[0]!.bullets[0]!.variant_id,
    { timeout: 60_000 }).toBe(pending.variant_id);
  const updated = await getDraft();
  const replacement = current(updated);
  expect(updated.composition_freshness.current).toBe(true);
  expect(updated.revisions).toHaveLength(2);
  expect(replacement.revision_id).not.toBe(pinned.revision_id);
  expect(replacement.renders[0]!.artifact_id).not.toBe(artifact);
  const exportNew = await api.get(`/v1/resumes/${early.resume_id}/export?format=pdf&artifact_id=${replacement.renders[0]!.artifact_id}`);
  expect(exportNew.ok()).toBe(true);
  expect((await app.inspectPdf(await exportNew.body())).text.replace(/\s+/g, " ")).toContain(pending.text);
  expect(await (await api.get(url)).body()).toEqual(bytes);

  await json(api, "patch", "/v1/profile", {
    expectedProfileVersion: approved.profileVersion,
    profile: { ...profile.profile, resume: { ...profile.profile.resume,
      executive_profile: { baseline_text: "A newly authored and distinct profile summary." } } },
  });
  const changed = await getDraft();
  expect(changed.composition_freshness.current).toBe(false);
  expect(current(changed).renders).toEqual(replacement.renders);
  const refused = await api.post(`/v1/resumes/${early.resume_id}/accept`, { data: { expected_version: changed.version } });
  expect(refused.ok()).toBe(false);
  expect(await (await api.get(url)).body()).toEqual(bytes);
});

previousSearchTest("manual approval of edited early wording leaves its coverage unrecorded", async ({ api, app }) => {
  const { library } = await createBaseline(api);
  const started = await admitPreviousSearch(api, app, { ...draftSearch, prepareResumes: true });
  await acquireSearchDraft(app, library);
  await modelCall(app, "fit.wording-coverage-grouped");
  const { jobs } = await json<{ jobs: { job_id: string }[] }>(api, "get", "/v1/jobs");
  const { resumes } = await json<{ resumes: Resume[] }>(api, "get", `/v1/resumes?jobId=${jobs[0]!.job_id}`);
  const early = resumes[0]!;
  const existing = current(early);
  const artifact = existing.renders[0]!.artifact_id;
  const path = `/v1/resumes/${early.resume_id}`;
  const readPdf = async () => (await api.get(`${path}/export?format=pdf&artifact_id=${artifact}`)).body();
  const bytes = await readPdf();
  const document = structuredClone(existing.document);
  const authored = "Documented workflow recovery for the durable service I implemented.";
  document.experience[0]!.bullets[0]!.text = authored;
  const edited = (await json<{ resume: Resume }>(api, "post", `${path}/edit`, { expected_version: early.version, document })).resume;
  expect(current(edited)).toMatchObject({ mechanical: { status: "invalid" }, fixed_wording_coverage: { status: "not_recorded" } });
  const approved = (await json<{ resume: Resume }>(api, "post", `${path}/approve-edits`, {
    expected_version: edited.version, user_confirmed: true,
  })).resume;
  expect(current(approved)).toMatchObject({ mechanical: { status: "valid" },
    coverage_manifest: { status: "not_recorded", requirements: [] }, renders: [],
    selected_variants: expect.arrayContaining([expect.objectContaining({ text: authored, approval_id: expect.any(String) })]),
  });
  expect(await readPdf()).toEqual(bytes);
  await json(api, "post", `/v1/action-runs/${started.runId}/cancel`, {});
  expect((await terminal(api, started.runId)).status).toBe("cancelled");
});

previousSearchTest("stopping search closes pending wording coverage and preserves the early PDF", async ({ api, app }) => {
  const { library } = await createBaseline(api);
  const started = await admitPreviousSearch(api, app, { ...draftSearch, prepareResumes: true });
  await acquireSearchDraft(app, library);
  await modelCall(app, "fit.wording-coverage-grouped");
  const { jobs } = await json<{ jobs: { job_id: string }[] }>(api, "get", "/v1/jobs");
  const read = async () => (await json<{ resumes: Resume[] }>(api, "get", `/v1/resumes?jobId=${jobs[0]!.job_id}`)).resumes[0]!;
  const pending = current(await read());
  expect(pending.fixed_wording_coverage?.status).toBe("pending");
  expect(pending.renders).toHaveLength(1);
  await json(api, "post", `/v1/action-runs/${started.runId}/cancel`, {});
  expect((await terminal(api, started.runId)).status).toBe("cancelled");
  await expect.poll(async () => current(await read()).fixed_wording_coverage?.status).toBe("cancelled");
  const stopped = await read();
  expect(stopped.accepted_revision_id).toBeNull();
  expect(current(stopped)).toMatchObject({ revision_id: pending.revision_id, renders: pending.renders });
});

test("individual approval during a paid Fit retains factual authority and selects the current approved wording", async ({ api, app }) => {
  const { profile, library } = await createBaseline(api);
  const achievement = library.roles[0]!.achievements[0]!;
  const authored = await json<Library>(api, "post", "/v1/profile/wording", {
    expectedProfileVersion: profile.profileVersion, achievementId: achievement.achievement_id,
    sourceRefs: achievement.source_refs, text: "Documented workflow recovery for the service I implemented.",
  });
  const pending = authored.variants.find((variant) => variant.status === "pending")!;
  const search = await action(api, "discovery.search", { ...draftSearch, prepareResumes: true });
  const posting = { job_key: "approval-during-paid-fit", url: "https://www.indeed.com/viewjob?jk=approval-during-paid-fit",
    title: "Synthetic Recovery Engineer", company: "Synthetic Recovery Company", location: "Madrid",
    description: "Maintain durable workflow recovery." };
  (await boardPage(app)).respond(indeedPage({ jobs: [posting], cursor: null, complete: true }));
  let factRevision: number | undefined;
  await serveSearchAssessment(app, authored, posting.description, { beforeQualification: async (held) => {
    factRevision = (held.body["context"] as { fact_semantics_version: number }).fact_semantics_version;
    expect(factRevision).toEqual(expect.any(Number));
    expect(modelSources(held).some((source) => source.text.includes(pending.text))).toBe(false);
    const before = await json<Profile>(api, "get", "/v1/profile");
    const approved = await json<Library>(api, "post", `/v1/profile/wording/${encodeURIComponent(pending.variant_id)}/decision`, {
      expectedProfileVersion: authored.profileVersion, expectedVariantRevision: pending.revision, exactText: pending.text, decision: "approve",
    });
    expect(approved.profileVersion).toBeGreaterThan(before.profileVersion);
    const after = await json<Profile>(api, "get", "/v1/profile");
    expect(after.profile).toEqual(before.profile);
    expect(approved.roles[0]!.achievements[0]).toMatchObject({
      achievement_id: achievement.achievement_id, source_refs: achievement.source_refs,
      current_wording: { variant_id: pending.variant_id, status: "current" },
    });
    expect(approved.variants.find((row) => row.variant_id === pending.variant_id)).toMatchObject({ status: "approved", approval_id: expect.any(String) });
    expect(held.closed).not.toBe(true);
  } });
  expect((await completed(api, search.runId)).result).toMatchObject({ preparation: { readyResumes: 1, failedJobs: 0 } });
  expect(app.external.calls.filter(call => call.body?.["operation"] === "fit.wording-coverage-grouped")).toHaveLength(0);
  const { jobs } = await json<{ jobs: { job_id: string }[] }>(api, "get", "/v1/jobs");
  const job = jobs[0]!.job_id;
  const before = await json<FitState>(api, "get", `/v1/jobs/${job}/fit`);
  const receipts = await app.fitProviderReceipts();
  expect(receipts).toHaveLength(1);
  expect(before).toMatchObject({ current: true, score: { revision: 1,
    source_binding: { fact_semantics_version: factRevision }, assessments: [{ determination_id: receipts[0]!.receiptId }],
  } });
  expect(await app.fitProviderReceipts()).toEqual(receipts);
  expect((await json<FitState>(api, "get", `/v1/jobs/${job}/fit`)).score).toEqual(before.score);
  expect(app.external.calls.filter((call) => call.body?.["operation"] === "fit.qualification-batch")).toHaveLength(1);
  const { resumes } = await json<{ resumes: Resume[] }>(api, "get", `/v1/resumes?jobId=${job}`);
  expect(resumes).toHaveLength(1);
  expect(current(resumes[0]!)).toMatchObject({ renders: [expect.objectContaining({ artifact_id: expect.any(String) })],
    selected_variants: expect.arrayContaining([expect.objectContaining({ variant_id: pending.variant_id })]),
  });
});

previousSearchTest.describe("approval after the Fit checkpoint", () => {
  test.use({ cohortBoundaryDebugger: true });

  previousSearchTest("approval before legacy Search composes selects the new current wording without replacing Fit", async ({ api, app }, testInfo) => {
    const { profile, library } = await createBaseline(api);
    const achievement = library.roles[0]!.achievements[0]!;
    const authored = await json<Library>(api, "post", "/v1/profile/wording", {
      expectedProfileVersion: profile.profileVersion, achievementId: achievement.achievement_id,
      sourceRefs: achievement.source_refs, text: "Documented workflow recovery for the service I implemented.",
    });
    const pending = authored.variants.find((variant) => variant.status === "pending")!;
    const started = await admitPreviousSearch(api, app, { ...draftSearch, prepareResumes: true });
    const posting = {job_key: "multi-option-after-fit-start", url: "https://www.indeed.com/viewjob?jk=multi-option-after-fit-start",
      title: "Synthetic Recovery Engineer", company: "Synthetic Recovery Company", location: "Madrid",
      description: "Maintain durable workflow recovery."};
    await app.armCohortBoundaryPause("fit-result-saved");
    (await boardPage(app)).respond(indeedPage({ jobs: [posting], cursor: null, complete: true }));
    await servePostingAssessment(app, authored, posting);
    await app.waitForCohortBoundaryPause("fit-result-saved");
    const { jobs } = await json<{ jobs: { job_id: string }[] }>(api, "get", "/v1/jobs");
    try {
      const fitPath = `/v1/jobs/${jobs[0]!.job_id}/fit`;
      const previous = await json<FitState>(api, "get", fitPath);
      expect(previous.current).toBe(true);
      await json<Library>(api, "post", `/v1/profile/wording/${encodeURIComponent(pending.variant_id)}/decision`, {
        expectedProfileVersion: authored.profileVersion, expectedVariantRevision: pending.revision, exactText: pending.text, decision: "approve",
      });
      const after = await json<FitState>(api, "get", fitPath);
      expect(after.current).toBe(true);
      expect(after.score).toEqual(previous.score);
    } finally {
      await app.resumeCohortBoundary();
    }
    await expect.poll(async () => (await assessmentRun(api, started.runId)).steps.find(
      (step) => step.jobId === jobs[0]!.job_id && step.stage === "render",
    )?.status, { timeout: 30_000, message: "The approved PDF is rendered before the wording check" }).toBe("succeeded");
    const coverage = await searchWordingCall(api, app, started.runId, testInfo);
    const path = `/v1/resumes?jobId=${jobs[0]!.job_id}`;
    const early = (await json<{ resumes: Resume[] }>(api, "get", path)).resumes;
    expect(early).toHaveLength(1);
    expect(current(early[0]!).selected_variants).toContainEqual(expect.objectContaining({ variant_id: pending.variant_id }));
    expect(current(early[0]!).renders).toHaveLength(1);
    const decision = groupedCoverageDecision(coverage, { evidenceSourceId: `evidence:${achievement.source_refs[0]!.source_id}`,
      action: "reuse_approved", status: "covered", reusableVariantId: pending.variant_id,
    });
    coverage.reply({ ...decision, relations: decision.relations.map((row) => row.variant_id === pending.variant_id
      ? row : { ...row, status: "not_covered" }) });
    expect((await completed(api, started.runId)).result).toMatchObject({ preparation: { readyResumes: 1, failedJobs: 0 } });
    const { resumes } = await json<{ resumes: Resume[] }>(api, "get", path);
    expect(resumes).toHaveLength(1);
    expect(current(resumes[0]!).selected_variants).toContainEqual(expect.objectContaining({ variant_id: pending.variant_id }));
    expect(current(resumes[0]!).fixed_wording_coverage?.status).toBe("checked");
    expect(app.external.calls.filter((call) => call.body?.["operation"] === "fit.qualification-batch")).toHaveLength(1);
  });

  for (const [boundary, when] of [["compose-inputs-frozen", "after early PDF inputs freeze"],
    ["compose-before-publication", "at early PDF publication"]] as const) {
    test(`approval ${when} publishes only the current wording and preserves Fit`, async ({ api, app }) => {
      const { profile, library } = await createBaseline(api);
      const achievement = library.roles[0]!.achievements[0]!;
      const authored = await json<Library>(api, "post", "/v1/profile/wording", {
        expectedProfileVersion: profile.profileVersion, achievementId: achievement.achievement_id,
        sourceRefs: achievement.source_refs, text: "Documented workflow recovery for the service I implemented.",
      });
      const alternate = authored.variants.find((variant) => variant.status === "pending")!;
      const search = await action(api, "discovery.search", { ...draftSearch, prepareResumes: true });
      const posting = { job_key: "approval-at-early-publication", url: "https://www.indeed.com/viewjob?jk=approval-at-early-publication",
        title: "Synthetic Recovery Engineer", company: "Synthetic Recovery Company", location: "Madrid",
        description: "Maintain durable workflow recovery." };
      await app.armCohortBoundaryPause(boundary);
      (await boardPage(app)).respond(indeedPage({ jobs: [posting], cursor: null, complete: true }));
      await serveSearchAssessment(app, authored, posting.description);
      await app.waitForCohortBoundaryPause(boundary);
      const { jobs } = await json<{ jobs: { job_id: string }[] }>(api, "get", "/v1/jobs");
      const fitPath = `/v1/jobs/${jobs[0]!.job_id}/fit`;
      const resumesPath = `/v1/resumes?jobId=${jobs[0]!.job_id}`;
      let fit: FitState;
      try {
        fit = await json<FitState>(api, "get", fitPath);
        expect(fit.current).toBe(true);
        if (boundary === "compose-before-publication") {
          const heartbeat = async () => {
            const { worker } = await json<{ worker: { pid: number; heartbeatAt: string | null } }>(api, "get", "/v1/health");
            return worker.pid === app.workerPid ? Date.parse(worker.heartbeatAt ?? "") : 0;
          };
          const before = await heartbeat();
          expect(before).toBeGreaterThan(0);
          await expect.poll(heartbeat, { message: "Worker heartbeat advances while composition is paused" }).toBeGreaterThan(before);
        }
        expect((await json<{ resumes: Resume[] }>(api, "get", resumesPath)).resumes).toHaveLength(0);
        await json<Library>(api, "post", `/v1/profile/wording/${encodeURIComponent(alternate.variant_id)}/decision`, {
          expectedProfileVersion: authored.profileVersion, expectedVariantRevision: alternate.revision, exactText: alternate.text, decision: "approve",
        });
      } finally {
        await app.resumeCohortBoundary();
      }
      const settled = await completed(api, search.runId);
      expect(settled.result).toMatchObject({ status: "completed", preparation: { readyResumes: 1, failures: [] } });
      const { resumes } = await json<{ resumes: Resume[] }>(api, "get", resumesPath);
      expect(resumes).toHaveLength(1);
      const resume = resumes[0]!;
      expect(resume.revisions).toHaveLength(1);
      const published = current(resume);
      expect(published).toMatchObject({ selected_variants: expect.arrayContaining([expect.objectContaining({ variant_id: alternate.variant_id })]),
        renders: [expect.objectContaining({ artifact_id: expect.any(String) })] });
      expect(published.fixed_wording_coverage).toBeUndefined();
      const pdf = await api.get(`/v1/resumes/${resume.resume_id}/export?format=pdf&artifact_id=${published.renders[0]!.artifact_id}`);
      expect(pdf.ok()).toBe(true);
      const text = (await app.inspectPdf(await pdf.body())).text.replace(/\s+/g, " ");
      expect(text).toContain(alternate.text);
      expect(text).not.toContain(library.variants.find(row => row.variant_id === achievement.baseline_variant_id)!.text);
      expect((await json<FitState>(api, "get", fitPath)).score).toEqual(fit.score);
      expect(await app.fitProviderReceipts()).toHaveLength(1);
    });
  }

  test("Search keeps the Fit-backed PDF selection when an unrelated wording is approved", async ({ api, app }) => {
    const { profile, library } = await createBaseline(api);
    const recovery = library.roles[0]!.achievements[0]!;
    const unrelated = library.roles[0]!.achievements[1]!;
    const authored = await json<Library>(api, "post", "/v1/profile/wording", {
      expectedProfileVersion: profile.profileVersion, achievementId: unrelated.achievement_id,
      sourceRefs: unrelated.source_refs, text: "Documented who reviews operational changes.",
    });
    const alternate = authored.variants.find((variant) => variant.status === "pending")!;
    const posting = { job_key: "unrelated-frozen-approval", url: "https://www.indeed.com/viewjob?jk=unrelated-frozen-approval",
      title: "Synthetic Recovery Engineer", company: "Synthetic Recovery Company", location: "Madrid",
      description: "Maintain durable workflow recovery." };
    const search = await action(api, "discovery.search", { ...draftSearch, prepareResumes: true });
    await app.armCohortBoundaryPause("compose-inputs-frozen");
    (await boardPage(app)).respond(indeedPage({ jobs: [posting], cursor: null, complete: true }));
    await serveSearchAssessment(app, authored, posting.description, { qualificationAchievement: recovery });
    await app.waitForCohortBoundaryPause("compose-inputs-frozen");
    const { jobs } = await json<{ jobs: { job_id: string }[] }>(api, "get", "/v1/jobs");
    const fitPath = `/v1/jobs/${jobs[0]!.job_id}/fit`;
    const resumesPath = `/v1/resumes?jobId=${jobs[0]!.job_id}`;
    const fit = await json<FitState>(api, "get", fitPath);
    try {
      expect(fit.current).toBe(true);
      const saved = await json<Library>(api, "post", `/v1/profile/wording/${encodeURIComponent(alternate.variant_id)}/decision`, {
        expectedProfileVersion: authored.profileVersion, expectedVariantRevision: alternate.revision, exactText: alternate.text, decision: "approve",
      });
      expect(saved.variants.find((row) => row.variant_id === alternate.variant_id)).toMatchObject({ status: "approved" });
    } finally {
      await app.resumeCohortBoundary();
    }
    const settled = await completed(api, search.runId);
    expect(settled.result).toMatchObject({ status: "completed", preparation: { readyResumes: 1, failures: [] } });
    const { resumes } = await json<{ resumes: Resume[] }>(api, "get", resumesPath);
    expect(resumes).toHaveLength(1);
    const [draft] = resumes;
    expect(draft!.revisions).toHaveLength(1);
    const early = current(draft!);
    const selected = library.variants.find(row => row.variant_id === recovery.baseline_variant_id)!;
    const assessment = fit.score.assessments[0]!;
    expect(early).toMatchObject({
      selected_variants: [expect.objectContaining({ achievement_id: recovery.achievement_id, variant_id: selected.variant_id })],
      achievement_selection: { fit_revision: fit.score.revision, selected_achievement_ids: [recovery.achievement_id],
        omitted_achievement_ids: expect.arrayContaining([unrelated.achievement_id]), provenance: null,
        requirements: [{ requirement_id: assessment.requirement_id, assessment_id: assessment.assessment_id,
          authority: "fit_or_approved_coverage", achievement_ids: [recovery.achievement_id] }] },
      renders: [expect.objectContaining({ artifact_id: expect.any(String) })] });
    const pdfPath = `/v1/resumes/${draft!.resume_id}/export?format=pdf&artifact_id=${early.renders[0]!.artifact_id}`;
    const pdf = await api.get(pdfPath);
    expect(pdf.ok()).toBe(true);
    const original = await pdf.body();
    const printed = (await app.inspectPdf(original)).text.replace(/\s+/g, " ");
    expect(printed).toContain(selected.text);
    expect(printed).not.toContain(alternate.text);
    expect(current(await readDraft(api, draft!.resume_id))).toMatchObject({ revision_id: early.revision_id,
      selected_variants: early.selected_variants, renders: early.renders });
    expect(await (await api.get(pdfPath)).body()).toEqual(original);
    expect((await json<FitState>(api, "get", fitPath)).score).toEqual(fit.score);
    expect(await app.fitProviderReceipts()).toHaveLength(1);
  });

  for (const pendingWording of [false, true]) {
    previousSearchTest(`changed posting blocks previously admitted Search composition despite an equivalent demand (wording approval: ${pendingWording})`, async ({ api, app }) => {
      const { profile, library } = await createBaseline(api);
      const achievement = library.roles[0]!.achievements[0]!;
      const startLibrary = pendingWording ? await json<Library>(api, "post", "/v1/profile/wording", {
        expectedProfileVersion: profile.profileVersion, achievementId: achievement.achievement_id,
        sourceRefs: achievement.source_refs, text: "Documented workflow recovery for the service I implemented.",
      }) : library;
      const search = await admitPreviousSearch(api, app, { ...draftSearch, prepareResumes: true });
      const posting = { job_key: "posting-changed-after-fit", url: "https://www.indeed.com/viewjob?jk=posting-changed-after-fit",
        title: "Synthetic Recovery Engineer", company: "Synthetic Recovery Company", location: "Madrid",
        description: "Maintain durable workflow recovery." };
      await app.armCohortBoundaryPause("fit-result-saved");
      (await boardPage(app)).respond(indeedPage({ jobs: [posting], cursor: null, complete: true }));
      await servePostingAssessment(app, startLibrary, posting);
      await app.waitForCohortBoundaryPause("fit-result-saved");
      const { jobs } = await json<{ jobs: { job_id: string; revision: number }[] }>(api, "get", "/v1/jobs");
      const job = jobs[0]!;
      const fitPath = `/v1/jobs/${job.job_id}/fit`;
      let oldScore: FitState["score"];
      try {
        oldScore = (await json<FitState>(api, "get", fitPath)).score;
        const prior = await json<NormalizedSnapshot>(api, "get", `/v1/jobs/${job.job_id}/requirements`);
        if (pendingWording) {
          const option = startLibrary.variants.find((variant) => variant.status === "pending")!;
          await json(api, "post", `/v1/profile/wording/${encodeURIComponent(option.variant_id)}/decision`, {
            expectedProfileVersion: startLibrary.profileVersion, expectedVariantRevision: option.revision,
            exactText: option.text, decision: "approve",
          });
        }
        const revised = await json<CapturedPosting>(api, "patch", `/v1/jobs/${job.job_id}`, {
          expectedRevision: job.revision, description: `${posting.description} The posting was updated today.`,
        });
        const { snapshot } = await acceptReuseRequirements(api, app, revised,
          [{ localId: "capability", text: posting.description }],
          { capability: { verdict: "equivalent", requirementId: prior.requirements[0]!.requirement_id } },
          { expectedRevision: prior.revision, force: true });
        expect(snapshot.posting_revision).toBeGreaterThan(prior.posting_revision);
        expect(snapshot.posting_hash).not.toBe(prior.posting_hash);
        expect(snapshot.requirements[0]).toMatchObject({ requirement_id: prior.requirements[0]!.requirement_id });
        expect(await json<FitState>(api, "get", fitPath)).toMatchObject({ current: false, requirements_current: true,
          qualifications_current: false, stale_reasons: ["requirements_changed"], score: oldScore });
      } finally {
        await app.resumeCohortBoundary();
      }
      const result = (await completed(api, search.runId)).result;
      expect(result).toMatchObject({ status: "partial", preparation: { assessedJobs: 0, failedJobs: 1, readyResumes: 0,
        failures: expect.arrayContaining([
          { jobId: job.job_id, stage: "fit", code: "revision_conflict" },
          { jobId: job.job_id, stage: "wording", code: "fit_not_current" },
        ]) } });
      expect(await app.wordingCoverageReceipts()).toEqual([]);
      expect(app.external.calls.filter((call) => call.body?.["operation"] === "fit.wording-coverage-grouped" || call.body?.["operation"] === "profile.wording_authoring")).toHaveLength(0);
      expect(app.external.calls.filter((call) => call.body?.["operation"] === "fit.qualification-batch")).toHaveLength(1);
      expect((await json<FitState>(api, "get", fitPath)).score).toEqual(oldScore!);
      expect((await json<{ resumes: Resume[] }>(api, "get", `/v1/resumes?jobId=${job.job_id}`)).resumes).toEqual([]);
    });
  }
});

for (const mode of ["below threshold", "baseline copy", "assessment only"] as const) {
  test(`search performs no wording work for ${mode}`, async ({ api, app }) => {
    const { library } = await createBaseline(api);
    const settings = await json<{ revision: number }>(api, "get", "/v1/settings");
    await json(api, "patch", "/v1/settings", {
      expectedRevision: settings.revision, resumeMode: mode === "baseline copy" ? "baseline" : "tailored", minFitScore: 7,
    });
    const search = await action(api, "discovery.search", {
      ...draftSearch, ...(mode === "assessment only" ? {} : { prepareResumes: true }),
    });
    const posting = { job_key: "draft-policy", title: "Synthetic Recovery Engineer", company: "Synthetic Recovery Company",
      description: "Maintain durable workflow recovery.", location: "Madrid" };
    (await boardPage(app)).respond(indeedPage({ jobs: [posting], cursor: null, complete: true }));
    await serveSearchAssessment(app, library, posting.description, { kind: mode === "below threshold" ? "missing" : "matched" });
    const result = (await completed(api, search.runId)).result as { newJobIds: string[] };
    expect(result).toMatchObject({ preparation: { assessedJobs: 1, failedJobs: 0 } });
    const { steps } = await json<{ steps: { stage: string; status: string; result: unknown }[] }>(api,
      "get", `/v1/preparation/runs/${search.runId}`);
    expect(steps.some(step => step.stage === "wording")).toBe(false);
    if (mode === "below threshold")
      expect(steps.find(step => step.stage === "compose")).toMatchObject({ status: "skipped", result: { skip: "below_fit_threshold", threshold: 7 } });
    const { resumes } = await json<{ resumes: Resume[] }>(api, "get", `/v1/resumes?jobId=${result.newJobIds[0]}`);
    if (mode === "baseline copy") {
      expect(resumes).toHaveLength(1);
      expect(current(resumes[0]!)).toMatchObject({ mode: "baseline_copy", renders: [expect.objectContaining({ artifact_id: expect.any(String) })] });
    } else {
      expect(resumes).toHaveLength(0);
    }
    expect(app.external.calls.filter((call) => /^(fit\.wording|profile\.wording|resumes\.)/.test(String(call.body?.["operation"])))).toHaveLength(0);
  });
}

test("Search keeps the first approved PDF available while a second vacancy qualifies a different achievement", async ({ api, app }) => {
  const { profile, library } = await createBaseline(api);
  const [recovery, ownership] = library.roles[0]!.achievements;
  const authored = await json<Library>(api, "post", "/v1/profile/wording", {
    expectedProfileVersion: profile.profileVersion, achievementId: ownership!.achievement_id,
    sourceRefs: ownership!.source_refs, text: "Documented who reviews operational changes.",
  });
  const pending = authored.variants.find((variant) => variant.status === "pending")!;
  const approved = await json<Library>(api, "post", `/v1/profile/wording/${encodeURIComponent(pending.variant_id)}/decision`, {
    expectedProfileVersion: authored.profileVersion, expectedVariantRevision: pending.revision, exactText: pending.text, decision: "approve",
  });
  expect(approved.variants.find((row) => row.variant_id === pending.variant_id)).toMatchObject({ status: "approved", approval_id: expect.any(String) });
  const search = await action(api, "discovery.search", { ...draftSearch, prepareResumes: true, newJobLimit: 2 });
  const first = { job_key: "alternate-unrelated", url: "https://www.indeed.com/viewjob?jk=alternate-unrelated",
    title: "Synthetic Recovery Engineer", company: "Synthetic Company", location: "Madrid", description: "Maintain durable workflow recovery." };
  const second = { ...first, job_key: "alternate-relevant", url: "https://www.indeed.com/viewjob?jk=alternate-relevant",
    title: "Synthetic Change Engineer", description: "Document change review ownership." };
  const resumeFor = async (url: string) => {
    const { jobs } = await json<{ jobs: { job_id: string; url: string }[] }>(api, "get", "/v1/jobs");
    const job = jobs.find((row) => row.url === url)!;
    return (await json<{ resumes: Resume[] }>(api, "get", `/v1/resumes?jobId=${job.job_id}`)).resumes;
  };
  const worker = assessments(app);
  (await boardPage(app)).respond(indeedPage({ jobs: [first], cursor: "alternate-relevant", complete: false }));
  const next = await boardPage(app);
  await serveSearchAssessment(worker, approved, first.description, { qualificationAchievement: recovery! });
  await expect.poll(async () => (await resumeFor(first.url)).flatMap(draft => current(draft).renders)).toHaveLength(1);
  const [early] = await resumeFor(first.url);
  expect(early).toBeDefined();
  const earlyRevision = current(early!);
  expect(earlyRevision).toMatchObject({ selected_variants: [{ variant_id: recovery!.baseline_variant_id }],
    renders: [expect.objectContaining({ artifact_id: expect.any(String) })],
  });
  const artifact = earlyRevision.renders[0]!.artifact_id;
  const exportEarly = () => api.get(`/v1/resumes/${early!.resume_id}/export?format=pdf&artifact_id=${artifact}`);
  const pdf = await exportEarly();
  expect(pdf.ok()).toBe(true);
  const bytes = await pdf.body();
  next.respond(indeedPage({ jobs: [second], cursor: null, complete: true }));
  await serveSearchAssessment(worker, approved, second.description, { qualificationAchievement: ownership! });
  expect((await completed(api, search.runId)).result).toMatchObject({ preparation: { assessedJobs: 2, readyResumes: 2, failedJobs: 0 } });
  const [checked] = await resumeFor(first.url);
  expect(current(checked!)).toMatchObject({ revision_id: earlyRevision.revision_id, renders: earlyRevision.renders,
    selected_variants: earlyRevision.selected_variants });
  expect(await (await exportEarly()).body()).toEqual(bytes);
  const [tailored] = await resumeFor(second.url);
  expect(current(tailored!)).toMatchObject({ renders: [expect.objectContaining({ artifact_id: expect.any(String) })],
    selected_variants: [{ variant_id: pending.variant_id }] });
  expect(current(tailored!).fixed_wording_coverage).toBeUndefined();
  expect(await app.fitProviderReceipts()).toHaveLength(2);
  expect(app.external.calls.filter(row => row.body?.["operation"] === "fit.wording-coverage-grouped")).toHaveLength(0);
});

test("two search drafts stay current while a requested wording change awaits approval", async ({ api, app }) => {
  const { profile, library } = await createBaseline(api);
  const started = await action(api, "discovery.search", { ...draftSearch, newJobLimit: 2, prepareResumes: true });
  const first = { job_key: "draft-first", url: "https://www.indeed.com/viewjob?jk=draft-first", title: "First Synthetic Engineer",
    company: "Synthetic Company", description: "Maintain durable workflow recovery.", location: "Madrid" };
  const later = { ...first, job_key: "draft-later", url: "https://www.indeed.com/viewjob?jk=draft-later",
    title: "Later Synthetic Engineer", description: "Document change review ownership." };
  type FreshDraft = Resume & {
    composition_freshness: { current: boolean; stale_reasons: string[] };
    accepted_freshness?: { status: string; library_outdated: boolean; coverage_stale: boolean; failures: string[] };
  };
  const resumeFor = async (url: string) => {
    const { jobs } = await json<{ jobs: { job_id: string; url: string }[] }>(api, "get", "/v1/jobs");
    const job = jobs.find((row) => row.url === url);
    if (!job) return undefined;
    const { resumes } = await json<{ resumes: FreshDraft[] }>(api, "get", `/v1/resumes?jobId=${job.job_id}`);
    return resumes[0];
  };
  const getDraft = (id: string) => readDraft<FreshDraft>(api, id);
  const worker = assessments(app);

  (await boardPage(app)).respond(indeedPage({ jobs: [first], cursor: "second-draft", complete: false }));
  const next = await boardPage(app);
  await serveSearchAssessment(worker, library, first.description);
  await expect.poll(async () => {
    const draft = await resumeFor(first.url);
    return draft ? current(draft).renders.length : 0;
  }).toBe(1);
  const firstDraft = (await resumeFor(first.url))!;
  const firstRevision = current(firstDraft);
  expect(firstDraft.composition_freshness.current).toBe(true);

  next.respond(indeedPage({ jobs: [later], cursor: null, complete: true }));
  const laterAchievement = library.roles[0]!.achievements[1]!;
  const laterEvidence = laterAchievement.source_refs[0]!.source_id;
  await serveSearchAssessment(worker, library, later.description, { qualificationAchievement: laterAchievement });
  expect((await completed(api, started.runId)).result).toMatchObject({ status: "completed",
    preparation: { assessedJobs: 2, failedJobs: 0, readyResumes: 2 } });
  expect(app.external.calls.filter(row => row.body?.["operation"] === "fit.wording-coverage-grouped")).toHaveLength(0);
  const jobs = await json<{ jobs: { url: string; job_id: string }[] }>(api, "get", "/v1/jobs");
  const laterJobId = jobs.jobs.find(job => job.url === later.url)!.job_id;
  const manual = await action(api, "fit.refresh_coverage", { job_id: laterJobId, prepare_wording: true });
  const laterCoverage = await modelCall(worker, "fit.wording-coverage-grouped");
  const laterBinding = (laterCoverage.body["context"] as GroupedCoverageContext).binding;
  expect(laterBinding.achievement_id).toBe(laterAchievement.achievement_id);
  laterCoverage.reply(groupedCoverageDecision(laterCoverage, {
    evidenceSourceId: `evidence:${laterEvidence}`, action: "propose_wording", status: "not_covered",
    gapRequirementIds: laterBinding.requirements.map((row) => row.requirement_id),
  }));
  const authoring = await modelCall(worker, "profile.wording_authoring");
  const proposedText = "Established clear ownership for reviewing operational changes.";
  authoring.reply({
    support: "supported", text: proposedText, rationale: "Use the same review ownership already in the source.",
    citations: citeSources(authoring, [laterEvidence]),
  });
  await completed(api, manual.runId);

  const withProposals = await json<Library>(api, "get", "/v1/profile/wording");
  expect(withProposals.profileVersion).toBeGreaterThan(library.profileVersion);
  const proposal = withProposals.variants.find((row) => row.text === proposedText)!;
  expect(proposal).toMatchObject({ status: "pending", approval_id: null });
  const laterDraft = (await resumeFor(later.url))!;
  expect(laterDraft.composition_freshness.current).toBe(true);
  expect(current(laterDraft).renders).toHaveLength(1);
  const firstRead = await getDraft(firstDraft.resume_id);
  expect(firstRead.composition_freshness).toMatchObject({ current: true, stale_reasons: [] });
  expect(current(firstRead)).toMatchObject({ revision_id: firstRevision.revision_id,
    document: firstRevision.document, selected_variants: firstRevision.selected_variants, renders: firstRevision.renders,
  });

  const firstUrl = `/v1/resumes/${firstDraft.resume_id}`;
  await json(api, "post", `${firstUrl}/accept`, { expected_version: firstRead.version });
  expect((await getDraft(firstDraft.resume_id)).accepted_freshness).toMatchObject({
    status: "current", library_outdated: false, coverage_stale: false,
  });
  const acceptedPdf = await api.get(`${firstUrl}/export?format=pdf&accepted=true`);
  expect(acceptedPdf.status()).toBe(200);
  const acceptedBytes = await acceptedPdf.body();

  const approved = await json<Library>(api, "post", `/v1/profile/wording/${encodeURIComponent(proposal.variant_id)}/decision`, {
    expectedProfileVersion: withProposals.profileVersion, expectedVariantRevision: proposal.revision,
    exactText: proposal.text, decision: "approve",
  });
  await expect.poll(async () => current(await getDraft(laterDraft.resume_id)).selected_variants.map(row => row.variant_id),
    { timeout: 60_000 }).toEqual([proposal.variant_id]);
  const updated = current(await getDraft(laterDraft.resume_id));
  expect(updated.renders).toHaveLength(1);
  expect(updated.revision_id).not.toBe(current(laterDraft).revision_id);
  const unchanged = await getDraft(firstDraft.resume_id);
  expect(current(unchanged)).toEqual(firstRevision);
  expect(unchanged.accepted_revision_id).toBe(firstRevision.revision_id);
  await json(api, "patch", "/v1/profile", {
    expectedProfileVersion: approved.profileVersion,
    profile: { ...profile.profile, resume: { ...profile.profile.resume,
      executive_profile: { baseline_text: "A revised authored and factual resume summary." },
    } },
  });
  const firstEdited = await getDraft(firstDraft.resume_id);
  expect(firstEdited.accepted_revision_id).toBe(firstRevision.revision_id);
  expect(firstEdited.accepted_freshness).toMatchObject({
    status: "invalid", failures: expect.arrayContaining(["selected_fact_or_source_authority_changed"]),
  });
  const retainedPdf = await api.get(`${firstUrl}/export?format=pdf&accepted=true`);
  expect(retainedPdf.status()).toBe(200);
  expect(await retainedPdf.body()).toEqual(acceptedBytes);
});

previousSearchTest.describe("checkpointed search composition", () => {
  test.use({ cohortBoundaryDebugger: true });

  for (const change of ["pending wording", "authored facts"] as const) {
    previousSearchTest(`search compose checkpoint compares effective Profile after ${change} change`, async ({ api, app }, testInfo) => {
      const { library, profile } = await createBaseline(api);
      const achievement = library.roles[0]!.achievements[0]!;
      const started = await admitPreviousSearch(api, app, { ...draftSearch, prepareResumes: true });
      await app.armCohortBoundaryPause("compose-inputs-frozen");
      await acquireSearchDraft(app, library);
      await app.waitForCohortBoundaryPause("compose-inputs-frozen");
      try {
        expect(await json(api, "get", `/v1/preparation/runs/${started.runId}`)).toMatchObject({
          steps: expect.arrayContaining([expect.objectContaining({ stage: "compose", status: "running" })]),
        });
        if (change === "pending wording") {
          await json(api, "post", "/v1/profile/wording", {
            expectedProfileVersion: profile.profileVersion, achievementId: achievement.achievement_id,
            sourceRefs: achievement.source_refs, text: "Implemented and documented recovery for the durable service.",
          });
        } else {
          await json(api, "patch", "/v1/profile", {
            expectedProfileVersion: profile.profileVersion,
            profile: { ...profile.profile, resume: { ...profile.profile.resume,
              executive_profile: { baseline_text: "An authored change to the résumé summary." },
            } },
          });
        }
        expect((await json<Library>(api, "get", "/v1/profile/wording")).profileVersion).toBeGreaterThan(profile.profileVersion);
      } finally {
        await app.resumeCohortBoundary();
      }
      if (change === "pending wording") {
        await expect.poll(async () => (await assessmentRun(api, started.runId)).steps.find(
          (step) => step.stage === "render",
        )?.status, { timeout: 30_000, message: "The approved PDF is rendered before the wording check" }).toBe("succeeded");
        const grouped = await searchWordingCall(api, app, started.runId, testInfo);
        grouped.reply(groupedCoverageDecision(grouped, {
          evidenceSourceId: `evidence:${achievement.source_refs[0]!.source_id}`,
          status: "covered", action: "reuse_approved", reusableVariantId: achievement.baseline_variant_id,
        }));
      }
      const result = (await completed(api, started.runId)).result;
      if (change === "pending wording") {
        expect(result).toMatchObject({ status: "completed", preparation: { readyResumes: 1, failedJobs: 0 } });
      } else {
        expect(result).toMatchObject({ status: "partial", preparation: { readyResumes: 0,
          failures: expect.arrayContaining([expect.objectContaining({ stage: "compose", code: "profile_revision_conflict" })]),
        } });
      }
    });
  }
});

previousSearchTest("a refused search wording quotation preserves Fit and retries unfinished draft work", async ({ api, app, page }) => {
  const { library } = await createBaseline(api);
  const search = await admitPreviousSearch(api, app, { ...draftSearch, prepareResumes: true });
  await acquireSearchDraft(app, library);
  const refused = await modelCall(app, "fit.wording-coverage-grouped");
  const achievement = library.roles[0]!.achievements[0]!;
  const decision = groupedCoverageDecision(refused, {
    evidenceSourceId: `evidence:${achievement.source_refs[0]!.source_id}`,
    status: "covered", action: "reuse_approved", reusableVariantId: achievement.baseline_variant_id,
  });
  decision.relations[0]!.citations[0]!.quote = "This wording quote never appears in the supplied source.";
  refused.reply(decision);
  const result = (await completed(api, search.runId)).result as { newJobIds: string[] };
  const [job] = result.newJobIds;
  expect(result).toMatchObject({ status: "partial", preparation: { assessedJobs: 1, readyResumes: 1,
    failures: [{ jobId: job, stage: "wording", code: "fit_non_verbatim_quote" }],
  } });
  await page.goto(`/runs/${search.runId}`);
  await expect(page.getByText("fit non verbatim quote", { exact: true })).toBeVisible();
  await expect(page.getByText("Retry to assess the remaining requirements", { exact: false })).toHaveCount(0);
  const first = await json<FitState>(api, "get", `/v1/jobs/${job}/fit`);
  expect(first).toMatchObject({ current: true, score: { score: 10 } });
  const oldDraft = current((await json<{ resumes: Resume[] }>(api, "get", `/v1/resumes?jobId=${job}`)).resumes[0]!);
  expect(oldDraft.fixed_wording_coverage?.status).toBe("failed");
  const calls = app.external.calls.length;
  const retry = await action(api, "preparation.retry", { run_id: search.runId, job_ids: [job] });
  const coverage = await modelCall(app, "fit.wording-coverage-grouped");
  coverage.reply(groupedCoverageDecision(coverage, {
    evidenceSourceId: `evidence:${achievement.source_refs[0]!.source_id}`,
    status: "covered", action: "reuse_approved", reusableVariantId: achievement.baseline_variant_id,
  }));
  await completed(api, retry.runId);
  expect(app.external.calls.slice(calls).map((call) => call.body?.["operation"])).toEqual(["fit.wording-coverage-grouped"]);
  const after = await json<FitState>(api, "get", `/v1/jobs/${job}/fit`);
  expect(after.score).toEqual(first.score);
  expect(coverage.body["prompt_version"]).toBe("fit-fixed-job-wording-v1");
  expect(after.coverage).toMatchObject({ relations: [] });
  const { resumes } = await json<{ resumes: Resume[] }>(api, "get", `/v1/resumes?jobId=${job}`);
  expect(resumes).toHaveLength(1);
  expect(current(resumes[0]!)).toMatchObject({ revision_id: oldDraft.revision_id, renders: oldDraft.renders,
    fixed_wording_coverage: { status: "checked", manifest: { requirements: [expect.objectContaining({ covered: true })] } },
  });
});

for (const heldStage of ["coverage", "authoring"] as const) {
  previousSearchTest(`search stops stale wording when Fit drops below threshold during ${heldStage}`, async ({ api, app }) => {
    const { library } = await createBaseline(api);
    const started = await admitPreviousSearch(api, app, { ...draftSearch, prepareResumes: true });
    await acquireSearchDraft(app, library);
    const achievement = library.roles[0]!.achievements[0]!;
    const evidence = achievement.source_refs[0]!.source_id;
    const coverage = await modelCall(app, "fit.wording-coverage-grouped");
    const coverageChoice = groupedCoverageDecision(coverage, {
      evidenceSourceId: `evidence:${evidence}`, status: "not_covered", action: "propose_wording",
      gapRequirementIds: (coverage.body["context"] as GroupedCoverageContext).binding.requirements.map((row) => row.requirement_id),
    });
    let authoring: ExternalCall | undefined;
    if (heldStage === "authoring") {
      coverage.reply(coverageChoice);
      await confirmSearchWordingGap(app, library);
      authoring = await modelCall(app, "profile.wording_authoring");
    }

    const { jobs } = await json<{ jobs: { job_id: string }[] }>(api, "get", "/v1/jobs");
    expect(jobs).toHaveLength(1);
    const job = jobs[0]!.job_id;
    const original = await json<FitState>(api, "get", `/v1/jobs/${job}/fit`);
    expect(original.score.score).toBe(10);
    const corrected = await json<FitState>(api, "post", `/v1/jobs/${job}/fit/correct`, {
      expected_revision: original.score.revision, score: 4, rationale: "Reviewed the automated numerical fit before preparation.",
    });
    expect(corrected.score).toMatchObject({ score: 4, revision: original.score.revision + 1 });
    expect(corrected.score.assessments).toEqual(original.score.assessments);
    if (authoring) {
      authoring.reply({
        support: "supported", text: "Implemented and documented recovery for the durable service.",
        rationale: "The wording retains only the original authored facts.", citations: citeSources(authoring, [evidence]),
      });
    } else {
      coverage.reply(coverageChoice);
    }

    expect((await completed(api, started.runId)).result).toMatchObject({
      status: "partial", preparation: { readyResumes: 0, failures: expect.arrayContaining([
        { jobId: job, stage: "wording", code: "search_fit_changed_before_wording" },
      ]) },
    });
    expect(app.external.calls.filter((call) => call.body?.["operation"] === "profile.wording_authoring")).toHaveLength(authoring ? 1 : 0);
    expect((await json<Library>(api, "get", "/v1/profile/wording")).variants).toEqual(library.variants);
    expect((await json<FitState>(api, "get", `/v1/jobs/${job}/fit`)).score).toEqual(corrected.score);
    const saved = await json<{ resumes: (Resume & { composition_freshness: { current: boolean } })[] }>(api, "get", `/v1/resumes?jobId=${job}`);
    expect(saved.resumes).toHaveLength(1);
    expect(saved.resumes[0]!.composition_freshness.current).toBe(false);
    expect(current(saved.resumes[0]!).renders).toHaveLength(1);
  });
}

previousSearchTest("search refuses to publish pending wording after a posting correction during authoring", async ({ api, app }) => {
  const { library } = await createBaseline(api);
  const started = await admitPreviousSearch(api, app, { ...draftSearch, prepareResumes: true });
  await acquireSearchDraft(app, library);
  const achievement = library.roles[0]!.achievements[0]!;
  const evidence = achievement.source_refs[0]!.source_id;
  const coverage = await modelCall(app, "fit.wording-coverage-grouped");
  coverage.reply(groupedCoverageDecision(coverage, {
    evidenceSourceId: `evidence:${evidence}`, status: "not_covered", action: "propose_wording",
    gapRequirementIds: (coverage.body["context"] as GroupedCoverageContext).binding.requirements.map((row) => row.requirement_id),
  }));
  await confirmSearchWordingGap(app, library);
  const authoring = await modelCall(app, "profile.wording_authoring");
  const { jobs } = await json<{ jobs: { job_id: string; revision: number }[] }>(api, "get", "/v1/jobs");
  expect(jobs).toHaveLength(1);
  const { job_id: job, revision } = jobs[0]!;
  const fitBefore = await json<FitState>(api, "get", `/v1/jobs/${job}/fit`);
  await json(api, "patch", `/v1/jobs/${job}`, {
    expectedRevision: revision, description: "The corrected posting requires documented production database recovery.",
  });
  const corrected = await json<FitState>(api, "get", `/v1/jobs/${job}/fit`);
  expect(corrected).toMatchObject({ requirements_current: false, score: fitBefore.score });
  authoring.reply({
    support: "supported", text: "Implemented and documented recovery for the durable service.",
    rationale: "The wording retains only the original authored facts.", citations: citeSources(authoring, [evidence]),
  });

  expect((await completed(api, started.runId)).result).toMatchObject({
    status: "partial", preparation: { readyResumes: 0, failures: expect.arrayContaining([
      { jobId: job, stage: "wording", code: "revision_conflict" },
    ]) },
  });
  expect((await json<Library>(api, "get", "/v1/profile/wording")).variants).toEqual(library.variants);
  expect((await json<FitState>(api, "get", `/v1/jobs/${job}/fit`)).score).toEqual(fitBefore.score);
});

test("saved-role LinkedIn discovery fetches details only for new postings", async ({ api, app }) => {
  const { profile, library } = await createBaseline(api, { ...baseline,
    experience: { target_role: "Synthetic systems engineer", target_locations: "Madrid" } });
  const saved = await json<{ job_id: string; revision: number }>(api, "post", "/v1/jobs/capture", {
    url: "https://www.linkedin.com/jobs/view/1234", title: "Saved Synthetic Engineer",
    company: "Synthetic Board Company", description: "Maintain reliability for synthetic systems in Madrid.",
  });
  const settings = await json<{ revision: number }>(api, "get", "/v1/discovery/settings");
  await json(api, "patch", "/v1/discovery/settings", { expectedRevision: settings.revision, boards: ["linkedin"], hoursOld: 0, newJobLimit: 1 });

  const search = await action(api, "discovery.search", { queries: [], locations: [], expectedProfileVersion: profile.profileVersion });
  const listing = await app.external.next();
  expect(listing.path).toContain("/jobstreaming/linkedin/jobs-guest/jobs/api/seeMoreJobPostings/search?");
  listing.raw(linkedinCard(1234) + linkedinCard(1235) + linkedinCard(1236));
  await serveSearchAssessment(assessments(app), library, "Maintain reliability for synthetic systems in Madrid.");
  const detail = await app.external.next();
  expect(detail.path).toBe("/jobstreaming/linkedin/jobs/view/1235");
  detail.raw('<div class="show-more-less-html__markup"><p>Maintain durable workflow recovery.</p></div>');
  await serveSearchAssessment(assessments(app), library, "Maintain durable workflow recovery.");

  const result = (await completed(api, search.runId)).result as { newJobIds: string[] };
  expect(result).toMatchObject({
    status: "completed", newJobs: 1, observedJobs: 2,
    jobIds: expect.arrayContaining([saved.job_id]),
    preparation: { status: "succeeded", assessedJobs: 2 },
  });
  expect(result.newJobIds).toHaveLength(1);
  expect(result.newJobIds).not.toContain(saved.job_id);
  expect(await json(api, "get", `/v1/resumes?jobId=${result.newJobIds[0]}`)).toMatchObject({ resumes: [] });
  expect(await json(api, "get", `/v1/jobs/${saved.job_id}`)).toMatchObject({
    revision: saved.revision, title: "Saved Synthetic Engineer", description: "Maintain reliability for synthetic systems in Madrid.",
  });
  expect((await app.discoveryCheckpoint(search.runId)).receipts).toEqual({ accepted: 2 });
  expect(app.external.calls.filter((call) => call.path.includes("/jobstreaming/linkedin/jobs/view/")).map((call) => call.path))
    .toEqual(["/jobstreaming/linkedin/jobs/view/1235"]);
  expect(app.external.calls.filter((call) => call.path === "/model" && call.body?.["operation"] === "discovery.role_target_match")).toHaveLength(0);
});

test("explicit LinkedIn search assesses exact provider detail acquired during duplicate review", async ({ api, app }) => {
  const { library } = await createBaseline(api);
  const existing = await json<{ job_id: string; revision: number }>(api, "post", "/v1/jobs/capture", {
    url: "https://example.com/synthetic-existing-posting", title: "Synthetic Systems Engineer",
    company: "Synthetic Board Company", description: "Maintain the separate synthetic inventory.",
  });
  const search = await action(api, "discovery.search", { queries: ["Synthetic systems engineer"], locations: ["Madrid"],
    boards: ["linkedin"], hoursOld: 0, newJobLimit: 1 });
  const listing = await app.external.next();
  expect(listing.path).toContain("/jobstreaming/linkedin/jobs-guest/jobs/api/seeMoreJobPostings/search?");
  listing.raw(linkedinCard(1243));
  const detail = await app.external.next();
  expect(detail.path).toBe("/jobstreaming/linkedin/jobs/view/1243");
  const description = "Maintain durable workflow recovery.";
  detail.raw(`<div class="show-more-less-html__markup"><p>${description}</p></div>`);
  await serveSearchAssessment(app, library, description);
  const result = (await completed(api, search.runId)).result as { newJobIds: string[] };
  expect(result).toMatchObject({ preparation: { assessedJobs: 1, failedJobs: 0 } });
  const [job] = result.newJobIds;
  expect(job).toBeTruthy();
  expect(job).not.toBe(existing.job_id);
  expect(await json(api, "get", `/v1/jobs/${job}`)).toMatchObject({
    active_state: "unknown", content_state: "provider_detail", needs_enrichment: true, full_description: description,
    provenance: { sourceKind: "provider_detail", detailMethod: "jobstreaming.fetch_job_detail" },
  });
  expect(await json(api, "get", `/v1/jobs/${existing.job_id}`)).toMatchObject({
    revision: existing.revision, description: "Maintain the separate synthetic inventory.",
  });
  const run = await json<{ steps: unknown[] }>(api, "get", `/v1/preparation/runs/${search.runId}`);
  expect(run.steps).toContainEqual(expect.objectContaining({ jobId: job, stage: "requirements", status: "succeeded" }));
  expect(run.steps).not.toContainEqual(expect.objectContaining({ stage: "enrich" }));
  expect(await json<FitState>(api, "get", `/v1/jobs/${job}/fit`)).toMatchObject({ current: true, score: { score: 10 } });
  expect(app.external.calls.filter((call) => call.path === "/posting-page")).toHaveLength(0);
});

test("search assesses the exact saved LinkedIn detail after a later posting is throttled", async ({ api, app }) => {
  const { profile, library } = await createBaseline(api, { ...baseline,
    experience: { target_role: "Synthetic systems engineer", target_locations: "Madrid" } });
  const settings = await json<{ revision: number }>(api, "get", "/v1/discovery/settings");
  await json(api, "patch", "/v1/discovery/settings", { expectedRevision: settings.revision, boards: ["linkedin"], hoursOld: 0, newJobLimit: 2 });
  const started = await action(api, "discovery.search", { queries: [], locations: [], expectedProfileVersion: profile.profileVersion });
  const listing = await app.external.next();
  expect(listing.path).toContain("/jobstreaming/linkedin/jobs-guest/jobs/api/seeMoreJobPostings/search?");
  listing.raw(linkedinLocatedCard(1234, "", "Synthetic position A") + linkedinLocatedCard(1235, "", "Synthetic position B"));
  const firstDetail = await app.external.next();
  expect(firstDetail.path).toBe("/jobstreaming/linkedin/jobs/view/1234");
  const description = "Maintain durable workflow recovery.";
  firstDetail.raw(`<div class="show-more-less-html__markup"><p>${description}</p></div>`);
  const secondDetail = await app.external.next({ match: (call) => call.path === "/jobstreaming/linkedin/jobs/view/1235" });
  expect(secondDetail.path).toBe("/jobstreaming/linkedin/jobs/view/1235");
  secondDetail.raw("Private synthetic response", { status: 429, headers: { "Retry-After": "601" } });
  await expect.poll(async () => (await json<{ events: unknown[] }>(api, "get",
    `/v1/events?aggregateId=${started.runId}&type=DiscoverySourceRateLimited`)).events.length).toBe(1);
  await serveSearchAssessment(app, library, description);

  const jobs = await json<{ jobs: { job_id: string }[] }>(api, "get", "/v1/jobs");
  expect(jobs.jobs).toHaveLength(1);
  const job = jobs.jobs[0]!.job_id;
  await expect.poll(async () => (await json<FitState>(api, "get", `/v1/jobs/${job}/fit`)).current).toBe(true);
  expect(await json(api, "get", `/v1/action-runs/${started.runId}`)).toMatchObject({ status: "running" });
  const posting = await json<{ revision: number }>(api, "get", `/v1/jobs/${job}`);
  expect(posting).toMatchObject({ content_state: "provider_detail", needs_enrichment: true, full_description: description });
  const run = await json<{ steps: unknown[] }>(api, "get", `/v1/preparation/runs/${started.runId}`);
  expect(run.steps).toContainEqual(expect.objectContaining({ jobId: job, stage: "requirements", status: "succeeded" }));
  expect(run.steps).not.toContainEqual(expect.objectContaining({ stage: "enrich" }));
  const fit = await json<FitState>(api, "get", `/v1/jobs/${job}/fit`);
  expect(fit).toMatchObject({ current: true, score: { score: 10 } });
  expect(fit.score.assessments[0]!.provenance).toMatchObject({ receipt_id: expect.any(String), lane: "scoring" });
  expect(app.external.calls.filter((call) => call.path === "/posting-page")).toHaveLength(0);
  const throttle = await json<{ events: { occurredAt: string; payload: unknown }[] }>(api, "get",
    `/v1/events?aggregateId=${started.runId}&type=DiscoverySourceRateLimited`);
  expect(throttle.events).toHaveLength(1);
  expect(throttle.events[0]).toEqual(expect.objectContaining({ occurredAt: expect.any(String), payload: {
    board: "linkedin", unitId: expect.any(String), receiptKey: expect.stringMatching(/^jobstreaming:/), phase: "detail", httpStatus: 429,
    leaseEpoch: 1, responses: { listing: 1, detail: 2, other: 0 }, elapsedMs: expect.any(Number),
    receivedAt: expect.any(String), retryAfterSeconds: 601, retryAtEpochSeconds: expect.any(Number), ordinaryRequestIntervalSeconds: 8,
    limitedAtEpochSeconds: expect.any(Number), retryAttempt: 1, retryDelaySource: "provider",
    requestedAt: expect.any(String), requestStartIntervalMs: expect.any(Number),
    previousRunBoardRequest: { requestedAt: expect.any(String), phase: "detail", httpStatus: 200 },
  } }));
  await json(api, "post", `/v1/action-runs/${started.runId}/cancel`, {});
  expect((await terminal(api, started.runId)).status).toBe("cancelled");
  expect((await json<FitState>(api, "get", `/v1/jobs/${job}/fit`)).score).toEqual(fit.score);
});

test("saved search checks each LinkedIn page before requesting the next with literal roles", async ({ api, app, page }) => {
  const { profile, library } = await createBaseline(api, { ...baseline, experience: {
    target_role: "Synthetic systems engineer", target_functions: "Synthetic workflow reliability",
    target_locations: "Madrid", target_work_models: "remote",
  } });
  const settings = await json<{ revision: number }>(api, "get", "/v1/discovery/settings");
  await json(api, "patch", "/v1/discovery/settings", { expectedRevision: settings.revision, boards: ["linkedin"], hoursOld: 0, newJobLimit: 100 });
  await page.goto("/jobs");
  const admitted = page.waitForResponse((response) => new URL(response.url()).pathname === "/v1/actions/discovery.search" && response.request().method() === "POST");
  await page.getByRole("button", { name: "Start search", exact: true }).click();
  const actionResponse = await admitted;
  expect(actionResponse.status()).toBe(202);
  const started = await actionResponse.json() as { runId: string };
  const listing = await app.external.next();
  const listingStart = performance.now();
  const listingParams = new URL(listing.path, "http://localhost").searchParams;
  expect(listingParams.get("keywords")).toBe("Synthetic systems engineer");
  expect(listingParams.get("location")).toBe("Madrid");
  expect(listingParams.get("f_WT")).toBe("2");
  listing.raw(linkedinLocatedCard(1237, "", "Synthetic position A") + linkedinLocatedCard(1238, "", "Synthetic position B") + '<div class="base-search-card"></div>'.repeat(8));
  const detail = await app.external.next();
  const detailStart = performance.now();
  expect(detail.path).toBe("/jobstreaming/linkedin/jobs/view/1237");
  expect(detailStart - listingStart).toBeGreaterThan(3500);
  detail.raw('<div class="show-more-less-html__markup"><p>This role is fully remote from Madrid, Spain. Maintain durable workflow recovery.</p></div>');
  const secondDetail = await app.external.next({ timeout: 12_000, match: (call) => call.path === "/jobstreaming/linkedin/jobs/view/1238" });
  expect(performance.now() - detailStart).toBeGreaterThan(3500);
  expect(app.external.calls.filter((call) => call.path.includes("/seeMoreJobPostings/search"))).toHaveLength(1);
  expect(app.external.calls.filter((call) => call.body?.["operation"] === "discovery.role_target_match")).toHaveLength(0);
  secondDetail.raw("<main>No description on this posting.</main>");
  const scoring = serveSearchAssessment(assessments(app), library, "This role is fully remote from Madrid, Spain. Maintain durable workflow recovery.");
  const continuation = await app.external.next({ match: (call) => call.path.includes("/seeMoreJobPostings/search") });
  expect(new URL(continuation.path, "http://localhost").searchParams.get("start")).toBe("10");
  expect(performance.now() - detailStart).toBeGreaterThan(3500);
  continuation.raw("Too many requests", { status: 429 });
  const throttles = () => json<{ events: { payload: unknown }[] }>(api, "get", `/v1/events?aggregateId=${started.runId}&type=DiscoverySourceRateLimited`);
  await expect.poll(async () => (await throttles()).events.map((event) => event.payload)).toEqual([expect.objectContaining({
    phase: "listing", responses: { listing: 2, detail: 2, other: 0 }, retryAfterSeconds: null,
  })]);
  await scoring;
  const resumed = await app.external.next();
  expect(resumed.path).toBe(continuation.path);
  resumed.raw(linkedinLocatedCard(1237, "", "Synthetic position A"));
  expect((await completed(api, started.runId)).result).toMatchObject({ status: "completed", newJobs: 1,
    detailUnavailable: { posting_description_missing: 1 },
    failures: [], preparation: { assessedJobs: 1 } });
  const plan = await json<{ accepted: { queries: unknown[]; provenance: unknown } }>(api, "get", "/v1/discovery/target-search");
  expect(plan.accepted).toMatchObject({ profileRevision: profile.profileVersion, provenance: null,
    queries: [{ query: "Synthetic systems engineer", authority: "literal_authored_target" }] });
  expect(app.external.calls.filter((call) => call.path.startsWith("/jobstreaming/linkedin"))).toHaveLength(5);
  expect(app.external.calls.filter((call) => call.body?.["operation"] === "discovery.query_plan")).toHaveLength(0);
});

function throttlePosting(call: ExternalCall, retryAfter: string | null, finalUrl = String(call.body["url"])) {
  call.respond({ finalUrl, statusCode: 429, html: "", navigation: {
    requestedAt: new Date(call.receivedAtMs).toISOString(), receivedAt: new Date().toISOString(), retryAfter,
  } });
}

type AssessmentRun = {
  jobIds: string[];
  status: string;
  steps: { jobId: string; stage: string; status: string; result: { reason?: string; retryAtEpochSeconds?: number } | null }[];
};
type AssessmentAction = { runId: string; workflowId: string; status: string };
type AssessmentCooldown = { phase: string; jobId: string; postingRevision: number; receivedAt: string;
  receiptKey?: string; retryAfterSeconds: number | null; retryAtEpochSeconds: number };

const assessmentRun = (api: Parameters<typeof json>[0], runId: string) =>
  getJsonAfterIdle<AssessmentRun>(api, `/v1/preparation/runs/${runId}`);
const assessmentActions = async (api: Parameters<typeof json>[0]) =>
  (await json<{ runs: AssessmentAction[] }>(api, "get", "/v1/action-runs?action=preparation.assess_discovered")).runs;
const sourceThrottles = async (api: Parameters<typeof json>[0], runId: string) =>
  (await getJsonAfterIdle<{ events: { payload: AssessmentCooldown }[] }>(api,
    `/v1/events?aggregateId=${runId}&type=DiscoverySourceRateLimited`)).events.map(event => event.payload);
const postingChecks = (app: ApplicationStack) => app.external.calls.filter(call => call.path === "/posting-page");

previousSearchTest("posting checks show the later shared cooldown after acquisition completes", async ({ api, app, page }) => {
  await createBaseline(api);
  const { runId } = await action(api, "discovery.search", { queries: ["Synthetic systems engineer"], locations: ["Madrid"],
    boards: ["linkedin"], hoursOld: 0, newJobLimit: 2, resultsPerSite: 2 });
  const listing = await app.external.next();
  expect(listing.path).toContain("/seeMoreJobPostings/search?");
  listing.raw(linkedinCard(1227) + linkedinCard(1228).replace("Synthetic Systems Engineer", "Synthetic Research Engineer"));
  const first = await app.external.next({ match: call => call.path === "/posting-page" });
  const second = await app.external.next({ match: call => call.path === "/posting-page" });
  throttlePosting(first, "20");
  const pending = () => assessmentRun(api, runId);
  await expect.poll(async () => (await pending()).steps.filter(step => step.stage === "enrich" &&
    step.status === "pending" && step.result?.reason === "linkedin_rate_limited")).toHaveLength(1);
  const [short] = await sourceThrottles(api, runId);
  const runsUrl = app.baseURL + "/v1/discovery/runs";
  const initialBoardResponse = page.waitForResponse(response => response.url() === runsUrl && response.ok());
  await page.goto("/jobs");
  expect(await (await initialBoardResponse).json()).toMatchObject({ activeCooldowns: [
    expect.objectContaining({ board: "linkedin", retryAtEpochSeconds: short!.retryAtEpochSeconds, retryDelaySource: "provider" }),
  ] });
  const waiting = page.getByText(/^LinkedIn paused posting checks\. JobCtrl will retry automatically/);
  await expect(waiting.locator("time")).toHaveAttribute("datetime", new Date(short!.retryAtEpochSeconds * 1000).toISOString());
  // Hold the real runs read while the independent assessment read catches up.
  let releaseRuns!: () => void;
  const runsAvailable = new Promise<void>(resolve => { releaseRuns = resolve; });
  let heldRuns = 0;
  await page.route(runsUrl, async route => {
    heldRuns++;
    await runsAvailable;
    await route.continue();
  });
  let latestDeadline: string;
  try {
    throttlePosting(second, null);
    await expect.poll(async () => (await sourceThrottles(api, runId)).length).toBe(2);
    const [long, prior] = await sourceThrottles(api, runId);
    expect(prior!.retryAtEpochSeconds).toBe(short!.retryAtEpochSeconds);
    expect(long!.retryAtEpochSeconds).toBeGreaterThan(short!.retryAtEpochSeconds);

    const runs = () => json<{ runs: { runId: string; status: string; cooldowns: unknown[] }[];
      activeCooldowns: unknown[] }>(api, "get", "/v1/discovery/runs");
    await expect.poll(async () => (await runs()).runs.find(run => run.runId === runId)).toMatchObject({ status: "completed", cooldowns: [] });
    expect((await runs()).activeCooldowns).toContainEqual(expect.objectContaining({
      board: "linkedin", retryAtEpochSeconds: long!.retryAtEpochSeconds, retryDelaySource: "estimated",
    }));
    await expect.poll(() => heldRuns).toBeGreaterThan(0);
    latestDeadline = new Date(long!.retryAtEpochSeconds * 1000).toISOString();
    await expect(waiting.locator("time")).toHaveAttribute("datetime", latestDeadline);
    await expect(waiting).not.toContainText("(estimated)");
  } finally {
    releaseRuns();
  }
  await expect(waiting).toContainText("(estimated)");
  await expect(waiting.locator("time")).toHaveAttribute("datetime", latestDeadline);
  // The source upgrade deliberately stops the API. Close this document's polls before the outage.
  await page.goto("about:blank");
  await app.upgradeSource();
  expect((await sourceThrottles(api, runId)).map(row => row.retryAtEpochSeconds))
    .toContain(Date.parse(latestDeadline) / 1000);
  await json(api, "post", `/v1/action-runs/${runId}/cancel`, {});
  expect((await terminal(api, runId)).status).toBe("cancelled");
  expect(postingChecks(app)).toHaveLength(2);
});

function replyWordingGroup(call: ExternalCall, library: Library, covered = false) {
  const { binding } = call.body["context"] as GroupedCoverageContext;
  const achievement = library.roles[0]!.achievements.find((row) => row.achievement_id === binding.achievement_id)!;
  expect(achievement).toBeTruthy();
  call.reply(groupedCoverageDecision(call, {
    evidenceSourceId: `evidence:${achievement.source_refs[0]!.source_id}`,
    ...(covered ? { status: "covered", action: "reuse_approved", reusableVariantId: achievement.baseline_variant_id }
      : { status: "not_covered", action: "propose_wording", gapRequirementIds: binding.requirements.map((row) => row.requirement_id) }),
  }));
  return achievement.achievement_id;
}

async function searchWordingCall(api: Parameters<typeof json>[0], app: ApplicationStack, runId: string, testInfo: TestInfo) {
  try {
    return await modelCall(app, "fit.wording-coverage-grouped");
  } catch (error) {
    async function read<T>(path: string): Promise<T> {
      const response = await api.get(path, { timeout: 3_000 });
      if (!response.ok()) throw new Error(`GET ${path}: ${response.status()}`);
      return response.json() as Promise<T>;
    }
    type ActionState = { action: string; runId: string; status: string; errorCode: string | null; updatedAt: string };
    type StageState = { jobId: string; stage: string; status: string; errorCode: string | null; updatedAt: string };
    const actionState = ({ action, runId, status, errorCode, updatedAt }: ActionState) => ({ action, runId, status, errorCode, updatedAt });
    const [parent, children, preparation, receipts] = await Promise.allSettled([
      read<ActionState>(`/v1/action-runs/${runId}`).then(actionState),
      read<{ runs: ActionState[] }>("/v1/action-runs?action=preparation.assess_discovered").then(({ runs }) => runs.map(actionState)),
      read<{ status: string; steps: StageState[] }>(`/v1/preparation/runs/${runId}`).then(({ status, steps }) => ({
        status, steps: steps.map(({ jobId, stage, status, errorCode, updatedAt }) => ({ jobId, stage, status, errorCode, updatedAt })),
      })),
      app.wordingCoverageReceipts(),
    ]);
    await testInfo.attach("search-wording-state", {
      contentType: "application/json",
      body: JSON.stringify({ runId, parent, children, preparation, receipts }),
    }).catch(() => undefined);
    throw error;
  }
}

async function confirmSearchWordingGap(app: ApplicationStack, library: Library) {
  const wholeGroup = await modelCall(app, "fit.wording-coverage-grouped");
  expect(wholeGroup.body["prompt_version"]).toBe("fit-wording-coverage-demand-v1");
  replyWordingGroup(wholeGroup, library);
  return wholeGroup;
}

async function selectBothSearchAchievements(app: ApplicationStack, library: Library) {
  const call = await modelCall(app, "resumes.select_achievements");
  const { requirements } = call.body["context"] as {
    requirements: { requirement_id: string; source_id: string; candidate_achievement_ids: string[] }[];
  };
  expect(requirements).toHaveLength(1);
  const [requirement] = requirements;
  const achievements = library.roles[0]!.achievements;
  expect(requirement!.candidate_achievement_ids.toSorted()).toEqual(achievements.map(row => row.achievement_id).toSorted());
  const sources = modelSources(call);
  call.reply({ decisions: [{
    requirement_id: requirement!.requirement_id,
    requirement_quote: sources.find(row => row.source_id === requirement!.source_id)!.text,
    evidence: achievements.map(({ achievement_id, baseline_variant_id }) => {
      const wording = library.variants.find(row => row.variant_id === baseline_variant_id)!;
      expect(sources).toContainEqual({ source_id: `wording:${baseline_variant_id}`, text: wording.text });
      return { achievement_id, variant_id: wording.variant_id, quote: wording.text };
    }),
  }] });
}

for (const weekly of [false, true]) {
  previousSearchTest(`first-time Fit gets the next scoring slot between two search wording checks${weekly ? " under the Codex weekly allowance" : ""}`, async ({ api, app }) => {
    const { library } = await createBaseline(api);
    const settings = await json<{ revision: number }>(api, "get", "/v1/settings");
    await json(api, "patch", "/v1/settings", {
      expectedRevision: settings.revision, dailyBudgetUsd: 0, laneConcurrency: { scoring: 1 },
    });
    const search = await admitPreviousSearch(api, app, { ...draftSearch, prepareResumes: true });
    const text = "Guide the compliance committee through its annual statutory audit.";
    const peer = await captureReusePosting(api, "scoring-turn-peer", text);
    const { snapshot } = await acceptReuseRequirements(api, assessments(app), peer, [{ localId: "audit", text }], {
      audit: { verdict: "new" },
    });
    await acquireSearchDraft(app, library, "matched", 2);
    await selectBothSearchAchievements(app, library);
    const firstCoverage = await modelCall(app, "fit.wording-coverage-grouped");
    if (weekly) {
      const saved = await json<{ revision: number }>(api, "get", "/v1/settings");
      await json(api, "patch", "/v1/settings", { expectedRevision: saved.revision, codexSharedWeeklyMaxUsedPercent: 80 });
    }
    const reset = Math.floor(Date.now() / 1000) + 86_400;
    const scoring = weekly ? { ...app, external: { ...app.external, next: async () => {
      for (;;) {
        const call = await app.external.next();
        if (call.body?.["operation"] !== "providers.codex.subscription_usage") return call;
        if (!call.closed) call.respond({ account: { type: "chatgpt", binding: "owned-codex-account" },
          rateLimits: { limitId: "codex", primary: { windowDurationMins: 10080, resetsAt: reset, usedPercent: 12 } } });
      }
    } } } : app;
    const score = await action(api, "preparation.run", { recipe: "score", job_ids: [peer.job_id], resume_mode: "baseline" });
    const wait = new URLSearchParams({ aggregateId: score.runId, type: "PreparationWaitingForCapacity", stage: "fit" });
    const reason = weekly ? "codex_weekly_reservation_busy" : "model_lane_busy";
    await expect.poll(async () => (await json<{ events: { payload: unknown }[] }>(api, "get", `/v1/events?${wait}`)).events)
      .toContainEqual(expect.objectContaining({ payload: expect.objectContaining({ jobId: peer.job_id, reason }) }));
    const firstAchievement = replyWordingGroup(firstCoverage, library, true);

    await serveQualification(scoring, library, { kind: "missing", beforeQualification: async (call) => {
      expect((call.body["context"] as { requirements: { requirement_id: string }[] }).requirements)
        .toMatchObject([{ requirement_id: snapshot.requirements[0]!.requirement_id }]);
    } });
    const secondCoverage = await modelCall(scoring, "fit.wording-coverage-grouped");
    await completed(api, score.runId);
    expect(await json(api, "get", `/v1/jobs/${peer.job_id}/fit`)).toMatchObject({ current: true, score: { revision: 1 } });
    expect(replyWordingGroup(secondCoverage, library, true)).not.toBe(firstAchievement);
    expect((await completed(api, search.runId)).result).toMatchObject({
      status: "completed", preparation: { assessedJobs: 1, failedJobs: 0, readyResumes: 1 },
    });
  });
}

previousSearchTest("a durable wording refresh keeps its scoring turn ahead of identical Search wording", async ({ api, app }) => {
  const search = await admitPreviousSearch(api, app, { ...draftSearch, prepareResumes: true });
  const board = await boardPage(app);
  // Admit the historical Search before upgrade and give the manual refresh
  // a Fit produced by the current policy while the Search listing is held.
  const seed = await createScoredFit(api, app, "wording-fifo-refresh");
  const settings = await json<{ revision: number }>(api, "get", "/v1/settings");
  await json(api, "patch", "/v1/settings", {
    expectedRevision: settings.revision, dailyBudgetUsd: 0, laneConcurrency: { scoring: 1 },
  });
  const audit = { localId: "audit", text: "Guide the audit committee through its annual statutory review." };
  const holder = await captureReusePosting(api, "wording-fifo-holder", audit.text);
  await acceptReuseRequirements(api, app, holder, [audit], { audit: { verdict: "new" } });
  const occupied = await action(api, "fit.assess", {
    job_id: holder.job_id, expected_revision: 0, prepare_wording: false, prepare_coverage: false,
  });
  const holdingCall = await modelCall(app, "fit.qualification-batch");

  const refresh = await action(api, "fit.refresh_coverage", { job_id: seed.posting.job_id, prepare_wording: false });
  const waitForAdmission = async (filters: Record<string, string>) => {
    const path = `/v1/events?${new URLSearchParams(filters)}`;
    await expect.poll(async () => (await json<{ events: { payload: unknown }[] }>(api, "get", path)).events)
      .toContainEqual(expect.objectContaining({ payload: expect.objectContaining({ reason: "model_lane_busy" }) }));
  };
  await waitForAdmission({ aggregateId: refresh.runId, type: "FitCoverageWaitingForCapacity" });

  const posting = { job_key: "wording-fifo-search", url: "https://www.indeed.com/viewjob?jk=wording-fifo-search",
    title: "Synthetic Recovery Engineer", company: "Synthetic Search Company", description: seed.posting.description, location: "Madrid" };
  board.respond(indeedPage({ jobs: [posting], cursor: null, complete: true }));
  await servePostingAssessment(assessments(app), seed.library, posting, { qualificationExpected: false,
    catalogDecision: call => catalogMatching(call, { capability: {
      verdict: "equivalent", requirementId: seed.requirements.requirements[0]!.requirement_id,
    } }) });
  await waitForAdmission({ aggregateId: search.runId, type: "PreparationWaitingForCapacity", stage: "wording" });
  expect(await app.wordingCoverageReceipts()).toEqual([]);

  holdingCall.reply(qualificationBatchDecision(holdingCall, () => ({ kind: "missing" })));
  replyWordingGroup(await modelCall(app, "fit.wording-coverage-grouped"), seed.library, true);
  const [, checked, found] = await Promise.all([completed(api, occupied.runId), completed(api, refresh.runId), completed(api, search.runId)]);
  expect(checked.result).toMatchObject({ coverage_preparation: { assessed_groups: 1, reused_groups: 0 } });
  expect(found.result).toMatchObject({ status: "completed", preparation: { assessedJobs: 1, readyResumes: 1, failedJobs: 0 } });
  const preparation = await json<{ steps: { stage: string; status: string; result: unknown }[] }>(api, "get", `/v1/preparation/runs/${search.runId}`);
  expect(preparation.steps.find(row => row.stage === "wording")).toMatchObject({
    status: "succeeded", result: { assessedRelations: 0, reusedRelations: 1 },
  });
  expect(await app.wordingCoverageReceipts()).toHaveLength(1);
});

previousSearchTest("search owns separate coverage and authoring receipts for two achievements", async ({ api, app }) => {
  const { library } = await createBaseline(api);
  const started = await admitPreviousSearch(api, app, { ...draftSearch, prepareResumes: true });
  await acquireSearchDraft(app, library, "matched", 2);
  await selectBothSearchAchievements(app, library);

  const first = replyWordingGroup(await modelCall(app, "fit.wording-coverage-grouped"), library);
  const second = replyWordingGroup(await modelCall(app, "fit.wording-coverage-grouped"), library);
  expect(new Set([first, second])).toEqual(new Set(library.roles[0]!.achievements.map((row) => row.achievement_id)));
  await confirmSearchWordingGap(app, library);
  await confirmSearchWordingGap(app, library);

  const origins = new Set<string>();
  const coverageReceipts = new Set<string>();
  const alternatives = new Map(library.roles[0]!.achievements.map((row, index) => [row.achievement_id, index === 0
    ? "Implemented and documented durable workflow recovery." : "Assigned owners to review operational changes."]));
  for (const id of [first, second]) {
    const authoring = await modelCall(app, "profile.wording_authoring");
    const context = authoring.body["context"] as { achievement_id: string; origin_key: string; support_receipt_id: string };
    expect(context).toMatchObject({ achievement_id: id, origin_key: expect.any(String), support_receipt_id: expect.any(String) });
    origins.add(context.origin_key);
    coverageReceipts.add(context.support_receipt_id);
    const achievement = library.roles[0]!.achievements.find((row) => row.achievement_id === id)!;
    authoring.reply({
      support: "supported",
      text: alternatives.get(id)!,
      rationale: "Use the factual evidence recorded for this achievement.",
      citations: citeSources(authoring, [achievement.source_refs[0]!.source_id]),
    });
  }
  expect(origins.size).toBe(2);
  expect(coverageReceipts.size).toBe(2);
  const outcome = (await completed(api, started.runId)).result;
  expect(outcome).toMatchObject({ status: "completed", preparation: { readyResumes: 1, wordingProposals: 2, wordingIssues: 0 } });
  const profile = await json<Library>(api, "get", "/v1/profile/wording");
  for (const [achievementId, text] of alternatives) expect(profile.variants).toContainEqual(expect.objectContaining({
    achievement_id: achievementId, text, status: "pending", approval_id: null,
  }));
  const state = await json<{ steps: unknown[] }>(api, "get", `/v1/preparation/runs/${started.runId}`);
  expect(state.steps).toContainEqual(expect.objectContaining({ stage: "wording", status: "succeeded", result: expect.objectContaining({
    assessedRelations: 2, reusedRelations: 0, pendingProposalIds: [expect.any(String), expect.any(String)],
  }) }));
});

previousSearchTest("search restart retains the first wording receipt and refuses to retry a second unsettled charge", async ({ api, app }) => {
  const { library } = await createBaseline(api);
  const started = await admitPreviousSearch(api, app, { ...draftSearch, prepareResumes: true });
  await acquireSearchDraft(app, library, "matched", 2);
  await selectBothSearchAchievements(app, library);
  const first = replyWordingGroup(await modelCall(app, "fit.wording-coverage-grouped"), library, true);
  const held = await modelCall(app, "fit.wording-coverage-grouped");
  const calls = app.external.calls.length;
  const replacement = await app.restartWorker();
  expect(replacement.current).not.toBe(replacement.previous);
  await expect.poll(() => held.closed).toBe(true);
  const result = (await completed(api, started.runId)).result as { newJobIds: string[] };
  const [job] = result.newJobIds;
  expect(result).toMatchObject({ status: "partial", preparation: { assessedJobs: 1, readyResumes: 1,
    failures: [{ jobId: job, stage: "wording", code: "model_operation_unsettled" }],
  } });
  const fit = await json<FitState & { coverage: { relations: { achievement_id: string; determination_id: string }[] } }>(api, "get", `/v1/jobs/${job}/fit`);
  expect(fit).toMatchObject({ current: true, score: { score: 10 } });
  expect(fit.coverage.relations).toHaveLength(0);
  expect(first).toBe(library.roles[0]!.achievements[0]!.achievement_id);
  const retry = await api.post("/v1/actions/preparation.retry", { data: { run_id: started.runId, job_ids: [job] } });
  expect(retry.status()).toBe(409);
  expect(await retry.text()).toContain("model_operation_unsettled");
  expect(app.external.calls).toHaveLength(calls);
  const spend = (await json<{ llmSpend: { costStatus: string; unresolvedCalls: number; costUsd: number | null } }>(api, "get", "/v1/health")).llmSpend;
  expect(spend).toMatchObject({ costStatus: "unresolved", unresolvedCalls: 1, costUsd: null });
});

async function usePortableWordingTemplate(api: Parameters<typeof json>[0]) {
  // The predecessor's Linux renderer can verify the exact PDF text in this template.
  const { template } = await json<{ template: { templateId: string; activeVersion: { versionId: string } } }>(
    api, "post", "/v1/resume-templates", { displayName: "Archived serif résumé", theme: { fontFamily: "serif" } },
  );
  await json(api, "post", "/v1/resume-templates/default", {
    templateId: template.templateId, versionId: template.activeVersion.versionId, expectedRevision: 0,
  });
}

function staleWordingOutcome(jobId: string) {
  return { status: "partial", preparation: { assessedJobs: 0, readyResumes: 0, failedJobs: 1,
    failures: [
      { jobId, stage: "fit", code: "search_fit_not_current" },
      { jobId, stage: "render", code: "search_resume_not_current" },
      { jobId, stage: "wording", code: "revision_conflict" },
    ],
  } };
}

test.describe("legacy grouped Search wording", () => {
  test.use({ sourceRevision: groupedSearchWordingPredecessor });

  for (const mode of ["unpaid", "after one paid check", "at paid recheck admission", "after two paid checks"] as const) {
    test(`Search revalidates related wording demand changes ${mode}`, async ({ api, app, page }) => {
      test.setTimeout(75_000);
      const { library } = await createBaseline(api);
      await usePortableWordingTemplate(api);
      const achievement = library.roles[0]!.achievements[0]!;
      const choose = () => ({ achievementIds: [achievement.achievement_id], evidenceSourceIds: [`evidence:${achievement.source_refs[0]!.source_id}`] });
      const configure = async (cap: number) => {
        const settings = await json<{ revision: number }>(api, "get", "/v1/settings");
        await json(api, "patch", "/v1/settings", { expectedRevision: settings.revision, dailyBudgetUsd: 0, laneConcurrency: { scoring: cap } });
      };
      await configure(mode === "unpaid" ? 1 : 2);
      const peers: CapturedPosting[] = [];
      for (const [index, text] of ["Document recovery procedures for a workflow service.", "Write operational instructions for a recoverable workflow."].entries()) {
        const job = await captureReusePosting(api, `wording-requeue-peer-${index}`, text);
        await acceptReuseRequirements(api, app, job, [{ localId: "documentation", text }], { documentation: { verdict: "new" } });
        peers.push(job);
      }
      const startPeer = (index: number) => action(api, "preparation.run", { recipe: "score", job_ids: [peers[index]!.job_id], resume_mode: "baseline" });
      const waitCount = async (runId: string, stage: string) => {
        const query = new URLSearchParams({ aggregateId: runId, type: "PreparationWaitingForCapacity", stage });
        return (await json<{ events: unknown[] }>(api, "get", `/v1/events?${query}`)).events.length;
      };
      const search = await action(api, "discovery.search", { ...draftSearch, prepareResumes: true });
      const posting = { job_key: "wording-requeue-target", url: "https://www.indeed.com/viewjob?jk=wording-requeue-target",
        title: "Synthetic Recovery Engineer", company: "Synthetic Recovery Company", description: "Maintain durable workflow recovery.", location: "Madrid" };
      (await boardPage(app)).respond(indeedPage({ jobs: [posting], cursor: null, complete: true }));
      await servePostingAssessment(app, library, posting, { qualificationExpected: false });
      const qualifyTarget = await modelCall(app, "fit.qualification-batch");
      let firstPeer;
      if (mode === "unpaid") {
        firstPeer = await startPeer(0);
        await expect.poll(() => waitCount(firstPeer!.runId, "fit")).toBeGreaterThan(0);
      }
      qualifyTarget.reply(qualificationBatchDecision(qualifyTarget, choose));

      let firstWording: ExternalCall | undefined;
      if (mode !== "unpaid") {
        firstWording = await modelCall(app, "fit.wording-coverage-grouped");
        firstPeer = await startPeer(0);
      }
      const peerOne = await modelCall(app, "fit.qualification-batch");
      const prepared = () => json<{ jobIds: string[]; steps: { stage: string; status: string; errorCode: string | null; result: unknown }[] }>(api,
        "get", `/v1/preparation/runs/${search.runId}`);
      const jobId = (await prepared()).jobIds[0]!;
      const drafts = async () => (await json<{ resumes: Resume[] }>(api, "get", `/v1/resumes?jobId=${jobId}`)).resumes;
      await expect.poll(async () => (await drafts()).flatMap(row => current(row).renders).length).toBe(1);
      const early = (await drafts())[0]!;
      const pdfPath = `/v1/resumes/${early.resume_id}/export?format=pdf&artifact_id=${current(early).renders[0]!.artifact_id}`;
      const beforePdf = await api.get(pdfPath);
      expect(beforePdf.ok()).toBe(true);
      const bytes = await beforePdf.body();
      const fitPath = `/v1/jobs/${jobId}/fit`;
      const originalFit = await json<FitState>(api, "get", fitPath);
      expect(originalFit).toMatchObject({ current: true, score: { revision: 1, score: 10 } });
      const wordingStep = async () => (await prepared()).steps.find(step => step.stage === "wording");

      if (mode === "unpaid") await expect.poll(() => waitCount(search.runId, "wording")).toBeGreaterThan(0);
      else {
        peerOne.reply(qualificationBatchDecision(peerOne, choose));
        await completed(api, firstPeer!.runId);
      }
      let rechecked: ExternalCall | undefined;
      if (mode === "after two paid checks") {
        replyWordingGroup(firstWording!, library, true);
        rechecked = await modelCall(app, "fit.wording-coverage-grouped");
      } else if (mode === "after one paid check") await configure(1);

      if (mode === "at paid recheck admission") replyWordingGroup(firstWording!, library, true);
      else {
        const secondPeer = await startPeer(1);
        if (mode !== "after two paid checks") await expect.poll(() => waitCount(secondPeer.runId, "fit")).toBeGreaterThan(0);
        if (mode === "unpaid") peerOne.reply(qualificationBatchDecision(peerOne, choose));
        if (mode === "after one paid check") replyWordingGroup(firstWording!, library, true);
        const peerTwo = await modelCall(app, "fit.qualification-batch");
        if (mode !== "after two paid checks") {
          await expect.poll(() => waitCount(search.runId, "wording")).toBeGreaterThan(mode === "unpaid" ? 1 : 0);
        }
        peerTwo.reply(qualificationBatchDecision(peerTwo, choose));
        await completed(api, secondPeer.runId);
      }

      let retained = await app.wordingCoverageReceipts();
      if (mode === "after one paid check") {
        await expect.poll(wordingStep).toMatchObject({ status: "pending", result: { resumeRechecked: true } });
        retained = await app.wordingCoverageReceipts();
        expect(retained).toHaveLength(1);
        const externalCalls = app.external.calls.length;
        await app.upgradeSource();
        expect((await completed(api, search.runId)).result).toMatchObject(staleWordingOutcome(jobId));
        expect(await app.wordingCoverageReceipts()).toEqual(retained);
        expect(app.external.calls).toHaveLength(externalCalls);
      } else if (mode === "after two paid checks") {
        replyWordingGroup(rechecked!, library, true);
        expect((await completed(api, search.runId)).result).toMatchObject({ status: "partial", preparation: {
          assessedJobs: 1, readyResumes: 1, failures: [{ jobId, stage: "wording", code: "fit_wording_scope_changed" }],
        } });
        const receipts = await app.wordingCoverageReceipts();
        expect(receipts.map(row => row.receiptId).sort()).toEqual(retained.map(row => row.receiptId).sort());
        expect(receipts).toHaveLength(2);
        expect(receipts.every(row => row.status === "succeeded" && row.costUsd === 0.0001)).toBe(true);
        for (const receipt of retained.filter(row => row.status === "succeeded")) expect(receipts).toContainEqual(receipt);
        await app.upgradeSource();
        await page.goto("/jobs");
        const progress = page.getByRole("region", { name: "Job search progress" });
        await expect(progress.getByRole("heading", { name: "Search completed · wording needs another review", exact: true })).toBeVisible();
        await expect(progress.getByText("1 résumé ready", { exact: true })).toBeVisible();
        await expect(progress.getByText("1 failed", { exact: true })).toHaveCount(0);
      } else {
        if (mode !== "unpaid") {
          await expect.poll(wordingStep).toMatchObject({ status: "pending", result: { resumeRechecked: true } });
          retained = await app.wordingCoverageReceipts();
          expect(retained).toHaveLength(1);
          const replacement = await app.restartWorker();
          expect(replacement.current).not.toBe(replacement.previous);
        }
        const final = await modelCall(app, "fit.wording-coverage-grouped");
        expect((final.body["context"] as GroupedCoverageContext).binding.requirements)
          .toHaveLength(mode === "at paid recheck admission" ? 2 : 3);
        replyWordingGroup(final, library, true);
        expect((await completed(api, search.runId)).result).toMatchObject({ status: "completed", preparation: {
          assessedJobs: 1, readyResumes: 1, failedJobs: 0,
        } });
        const receipts = await app.wordingCoverageReceipts();
        expect(receipts).toHaveLength(mode === "unpaid" ? 1 : 2);
        for (const receipt of retained) expect(receipts).toContainEqual(receipt);
        if (mode !== "unpaid") expect(receipts).toContainEqual(expect.objectContaining({ ownerKey: expect.stringContaining(":rechecked:coverage:") }));
      }
      if (mode === "unpaid" || mode === "at paid recheck admission") await app.upgradeSource();
      expect(await json<FitState>(api, "get", fitPath)).toMatchObject({
        current: false, stale_reasons: ["contract_changed"], score: originalFit.score,
      });
      const finalPdf = await api.get(pdfPath);
      expect(finalPdf.ok()).toBe(true);
      expect(await finalPdf.body()).toEqual(bytes);
    });
  }
});

test.describe("wording recheck recovery", () => {
  test.use({ sourceRevision: groupedSearchWordingPredecessor, modelReceiptDebugger: true });

  for (const expandedBeforeRecovery of [false, true]) test(expandedBeforeRecovery
    ? "search retains the paid wording recheck when related inputs change before recovery"
    : "search recovers the paid wording recheck after worker restart", async ({ api, app }) => {
    const { library } = await createBaseline(api);
    await usePortableWordingTemplate(api);
    const settings = await json<{ revision: number }>(api, "get", "/v1/settings");
    await json(api, "patch", "/v1/settings", {
      expectedRevision: settings.revision, dailyBudgetUsd: 0, laneConcurrency: { scoring: 2 },
    });
    const started = await action(api, "discovery.search", { ...draftSearch, prepareResumes: true });
    await acquireSearchDraft(app, library);
    const held = await modelCall(app, "fit.wording-coverage-grouped");
    const original = (held.body["context"] as GroupedCoverageContext).binding;
    expect(original.requirements).toHaveLength(1);
    const { jobIds: [jobId] } = await json<{ jobIds: string[] }>(api, "get", `/v1/preparation/runs/${started.runId}`);
    const fitPath = `/v1/jobs/${jobId}/fit`;
    const originalFit = await json<FitState>(api, "get", fitPath);
    expect(originalFit).toMatchObject({ current: true, score: { revision: 1, score: 10 } });
    const { resumes: [draft] } = await json<{ resumes: Resume[] }>(api, "get", `/v1/resumes?jobId=${jobId}`);
    const pdfPath = `/v1/resumes/${draft!.resume_id}/export?format=pdf&artifact_id=${current(draft!).renders[0]!.artifact_id}`;
    const pdf = await api.get(pdfPath);
    expect(pdf.ok()).toBe(true);
    const bytes = await pdf.body();

    const text = "Document recovery procedures for a workflow service.";
    const peer = await captureReusePosting(api, "wording-peer", text);
    const { snapshot } = await acceptReuseRequirements(api, app, peer, [{ localId: "documentation", text }],
      { documentation: { verdict: "new" } });
    const assessPeer = api.post(`/v1/jobs/${peer.job_id}/fit/assess`, {
      data: { expected_revision: 0, prepare_coverage: false, prepare_wording: false },
    });
    await serveQualification(app, library);
    const peerResponse = await assessPeer;
    expect(peerResponse.status(), await peerResponse.text()).toBe(200);
    const peerFit = await json<FitState>(api, "get", `/v1/jobs/${peer.job_id}/fit`);
    expect(peerFit).toMatchObject({ current: true, score: { score: 10 } });

    replyWordingGroup(held, library, true);
    const rechecked = await modelCall(app, "fit.wording-coverage-grouped");
    const grouped = (rechecked.body["context"] as GroupedCoverageContext).binding;
    expect(grouped.achievement_id).toBe(original.achievement_id);
    expect(grouped.requirements).toHaveLength(2);
    expect(grouped.requirements).toEqual(expect.arrayContaining([
      original.requirements[0],
      expect.objectContaining({ requirement_id: snapshot.requirements[0]!.requirement_id,
        assessment_id: peerFit.score.assessments[0]!.assessment_id }),
    ]));
    await app.armModelReceiptPause("fit.wording-coverage-grouped");
    replyWordingGroup(rechecked, library, true);
    const paidReceiptId = await app.waitForModelReceiptPause();
    const receipts = await app.wordingCoverageReceipts();
    expect(receipts).toHaveLength(2);
    expect(receipts).toEqual(expect.arrayContaining([
      expect.objectContaining({ ownerKey: expect.stringMatching(/^prep:[a-f0-9]{64}:coverage:/), status: "succeeded" }),
      expect.objectContaining({ receiptId: paidReceiptId, ownerKey: expect.stringMatching(/^prep:[a-f0-9]{64}:rechecked:coverage:/),
        status: "succeeded", costUsd: 0.0001 }),
    ]));
    expect(new Set(receipts.map((row) => row.inputFingerprint)).size).toBe(2);
    const before = await json<FitState>(api, "get", `/v1/jobs/${peer.job_id}/fit`);
    expect(before.coverage).toMatchObject({ relations: [] });
    if (expandedBeforeRecovery) {
      // The worker is stopped after the provider receipt committed. The API
      // can still accept an independent, newly qualified related demand.
      const additional = "Write operational instructions for a recoverable workflow.";
      const newcomer = await captureReusePosting(api, "wording-recheck-recovery-peer", additional);
      await acceptReuseRequirements(api, app, newcomer, [{ localId: "instructions", text: additional }], { instructions: { verdict: "new" } });
      const scored = api.post(`/v1/jobs/${newcomer.job_id}/fit/assess`, {
        data: { expected_revision: 0, prepare_coverage: false, prepare_wording: false },
      });
      await serveQualification(app, library);
      const response = await scored;
      expect(response.status(), await response.text()).toBe(200);
    }
    const externalCalls = app.external.calls.length;
    const replacement = expandedBeforeRecovery ? await app.upgradeSource() : await app.restartWorker();
    expect(replacement.current).not.toBe(replacement.previous);
    const outcome = (await completed(api, started.runId)).result;
    if (expandedBeforeRecovery) {
      expect(outcome).toMatchObject(staleWordingOutcome(jobId!));
    } else {
      expect(outcome).toMatchObject({ status: "completed", preparation: { assessedJobs: 1, readyResumes: 1, failedJobs: 0 } });
      const state = await json<{ steps: unknown[] }>(api, "get", `/v1/preparation/runs/${started.runId}`);
      expect(state.steps).toContainEqual(expect.objectContaining({ stage: "wording", status: "succeeded", result: expect.objectContaining({
        assessedRelations: 2, reusedRelations: 0,
      }) }));
      for (const id of [jobId, peer.job_id]) {
        const fit = await json<FitState & { coverage: { relations: { covered: boolean; determination_id: string }[] } }>(api, "get", `/v1/jobs/${id}/fit`);
        expect(fit.coverage.relations).toMatchObject([{ covered: true, determination_id: paidReceiptId }]);
      }
      await app.upgradeSource();
    }
    expect(await app.wordingCoverageReceipts()).toEqual(receipts);
    expect(app.external.calls).toHaveLength(externalCalls);
    expect(await json<FitState>(api, "get", fitPath)).toMatchObject({
      current: false, stale_reasons: ["contract_changed"], score: originalFit.score,
    });
    const preserved = await api.get(pdfPath);
    expect(preserved.ok()).toBe(true);
    expect(await preserved.body()).toEqual(bytes);
    if (expandedBeforeRecovery) return;

    const fresh = await action(api, "discovery.search", { ...draftSearch, prepareResumes: true });
    const posting = { job_key: "scoped-wording-after-upgrade", url: "https://www.indeed.com/viewjob?jk=scoped-wording-after-upgrade",
      title: "Synthetic Scoped Engineer", company: "Synthetic Durable Company", location: "Madrid",
      description: "Write durable service recovery and verification instructions." };
    (await boardPage(app)).respond(indeedPage({ jobs: [posting], cursor: null, complete: true }));
    await serveSearchAssessment(app, library, posting.description);
    expect((await completed(api, fresh.runId)).result).toMatchObject({ status: "completed", preparation: { readyResumes: 1 } });
    expect(await app.wordingCoverageReceipts()).toEqual(receipts);
  });
});

previousSearchTest("LinkedIn posting checks release the assessment slot and retry the exact posting after restart", async ({ api, app, page }, testInfo) => {
  const { library } = await createBaseline(api);
  const settings = await json<{ revision: number }>(api, "get", "/v1/settings");
  await json(api, "patch", "/v1/settings", { expectedRevision: settings.revision, workerActivitySlots: 1 });
  await app.restartWorker();
  await page.goto("/jobs");
  const { runId } = await action(api, "discovery.search", { queries: ["Synthetic systems engineer"], locations: ["Madrid"],
    boards: ["linkedin"], hoursOld: 0, newJobLimit: 2, resultsPerSite: 2 });
  const listing = await app.external.next();
  expect(listing.path).toContain("/seeMoreJobPostings/search?");
  listing.raw(linkedinCard(1236) + linkedinCard(1237).replace("Synthetic Systems Engineer", "Synthetic Research Engineer"));
  const first = await app.external.next();
  expect(first.path).toBe("/posting-page");
  throttlePosting(first, "14");

  // Both jobs defer with one activity slot. The second could not reach its
  // checkpoint if the first held the slot across the wait.
  const pending = () => assessmentRun(api, runId);
  await expect.poll(async () => (await pending()).steps.filter(step => step.stage === "enrich" &&
    step.status === "pending" && step.result?.reason === "linkedin_rate_limited")).toHaveLength(2);
  const [observed] = await sourceThrottles(api, runId);
  expect(observed).toMatchObject({ phase: "assessment", postingRevision: 1, retryAfterSeconds: 14 });
  const deadline = observed!.retryAtEpochSeconds;
  const before = await pending();
  expect(before.steps.filter(step => step.stage === "enrich").map(step => step.result?.retryAtEpochSeconds))
    .toEqual([deadline, deadline]);
  const actions = await assessmentActions(api);
  expect(actions).toHaveLength(2);
  expect(actions.every(item => item.status === "running")).toBe(true);
  expect(postingChecks(app)).toHaveLength(1);
  expect(app.external.calls.filter(call => call.path === "/model")).toHaveLength(0);
  const progress = page.getByRole("region", { name: "Job search progress", exact: true });
  const waiting = progress.getByText(/^LinkedIn paused posting checks\. JobCtrl will retry automatically/);
  await expect(waiting).toBeVisible();
  await expect(waiting.locator("time")).toHaveAttribute("datetime", new Date(deadline * 1000).toISOString());
  await testInfo.attach("linkedin-posting-cooldown", { contentType: "image/png", body: await progress.screenshot() });

  const firstJob = observed!.jobId;
  const secondJob = before.jobIds.find(job => job !== firstJob)!;
  const posting = await json<{ url: string; title: string; company: string }>(api, "get", `/v1/jobs/${firstJob}`);
  const { revision, description, source_hash } = await json<{ revision: number; description: string; source_hash: string }>(
    api, "patch", `/v1/jobs/${secondJob}`, { expectedRevision: 1, description: "Maintain the independently edited posting." },
  );
  expect(Date.now()).toBeLessThan(deadline * 1000);
  await page.goto("about:blank");
  const replacement = await app.upgradeSource();
  expect(replacement.current).not.toBe(replacement.previous);
  await page.goto("/jobs");

  const retry = await app.external.next({ timeout: 28_000 });
  expect(retry.path).toBe("/posting-page");
  expect(retry.body).toEqual({ url: posting.url });
  expect(retry.receivedAtMs).toBeGreaterThanOrEqual(Math.floor(deadline * 1000));
  throttlePosting(retry, "3");
  await expect.poll(async () => (await sourceThrottles(api, runId)).length).toBe(2);
  const repeated = (await sourceThrottles(api, runId)).find(event => event.retryAfterSeconds === 3);
  expect(repeated).toMatchObject({ phase: "assessment", jobId: firstJob, postingRevision: 1, retryAfterSeconds: 3 });

  const resumed = await app.external.next({ timeout: 22_000 });
  expect(resumed.receivedAtMs).toBeGreaterThanOrEqual(Math.floor(repeated!.retryAtEpochSeconds * 1000));
  await servePostingAssessment(assessments(app), library,
    { ...posting, description: "Maintain durable workflow recovery." }, { pageRequest: resumed });
  expect((await completed(api, runId)).result).toMatchObject({ status: "partial", acquisitionStatus: "completed", failures: [], newJobs: 2,
    preparation: { assessedJobs: 1, failedJobs: 1, failures: [expect.objectContaining({ jobId: secondJob, stage: "enrich", code: "revision_conflict" })] } });
  await expect(waiting).toHaveCount(0);
  expect(await json(api, "get", `/v1/jobs/${secondJob}`)).toMatchObject({ revision, description, source_hash });
  expect(await json<FitState>(api, "get", `/v1/jobs/${firstJob}/fit`)).toMatchObject({ current: true, score: { score: 10 } });
  const history = await json<{ attempts: { failure_code: string; data: unknown }[] }>(api, "get", `/v1/jobs/${firstJob}/snapshots`);
  expect(history.attempts.filter(attempt => attempt.failure_code === "posting_fetch_blocked").map(attempt => attempt.data))
    .toEqual(Array(2).fill(expect.objectContaining({
      captureFailure: { stage: "posting_fetch", kind: "blocked", reason_code: "rate_limited" },
    })));
  expect((await assessmentActions(api)).map(({ runId, workflowId }) => ({ runId, workflowId })))
    .toEqual(actions.map(({ runId, workflowId }) => ({ runId, workflowId })));
  expect(postingChecks(app).map(call => call.body["url"])).toEqual([posting.url, posting.url, posting.url]);
  expect(app.external.calls.filter(call => call.path.includes("/seeMoreJobPostings/search?"))).toHaveLength(1);
  expect(app.external.calls.filter(call => call.body?.["operation"] === "fit.qualification-batch")).toHaveLength(1);
});

async function failedLinkedInChecks(api: Parameters<typeof json>[0], app: ApplicationStack, count: number) {
  const search = await action(api, "discovery.search", { queries: ["Synthetic systems engineer"], locations: ["Madrid"],
    boards: ["linkedin"], hoursOld: 0, newJobLimit: count, resultsPerSite: count });
  const listing = await app.external.next();
  expect(listing.path).toContain("/seeMoreJobPostings/search?");
  listing.raw(Array.from({ length: count }, (_, index) => linkedinCard(1236 + index)
    .replace("Synthetic Systems Engineer", `Synthetic Posting ${index + 1}`)).join(""));
  for (let index = 0; index < count; index++) {
    const posting = await app.external.next();
    expect(posting.path).toBe("/posting-page");
    posting.respond({}, 503);
  }
  expect((await completed(api, search.runId)).result).toMatchObject({ status: "partial", newJobs: count,
    preparation: { assessedJobs: 0, failedJobs: count } });
  const original = await assessmentRun(api, search.runId);
  expect(original.steps.filter(step => step.stage === "enrich")).toEqual(Array(count).fill(expect.objectContaining({
    status: "failed", errorCode: "posting_fetch_unavailable", postingRevision: 1,
  })));
  return { search, original };
}

previousSearchTest("a selected LinkedIn retry resumes the exact posting after cooldown and worker restart", async ({ api, app, page }) => {
  const { library } = await createBaseline(api);
  const settings = await json<{ revision: number }>(api, "get", "/v1/settings");
  await json(api, "patch", "/v1/settings", { expectedRevision: settings.revision, workerActivitySlots: 1 });
  await app.restartWorker();
  const { search, original } = await failedLinkedInChecks(api, app, 2);
  await app.upgradeSource();
  const [jobId, sibling] = original.jobIds as [string, string];
  const posting = await json<{ url: string; title: string; company: string }>(api, "get", `/v1/jobs/${jobId}`);
  const siblingBefore = await json(api, "get", `/v1/jobs/${sibling}/snapshots`);

  const retry = await action(api, "preparation.retry", { run_id: search.runId, job_ids: [jobId] });
  const first = await app.external.next({ timeout: 18_000 });
  expect(first.path).toBe("/posting-page");
  expect(first.body).toEqual({ url: posting.url });
  throttlePosting(first, "18");
  const waiting = () => assessmentRun(api, retry.runId);
  await expect.poll(async () => (await waiting()).steps.find(step => step.stage === "enrich")?.status).toBe("pending");
  const [throttle] = await sourceThrottles(api, search.runId);
  expect(throttle).toMatchObject({ phase: "assessment", jobId, postingRevision: 1, retryAfterSeconds: 18 });
  const deadline = throttle!.retryAtEpochSeconds;
  await expect.poll(waiting).toMatchObject({ status: "running", jobIds: [jobId], steps: expect.arrayContaining([expect.objectContaining({
    jobId, stage: "enrich", status: "pending", result: { reason: "linkedin_rate_limited", retryAtEpochSeconds: deadline, chromeRetryObservedAt: expect.any(Number) },
  })]) });
  const child = (await assessmentActions(api)).find(item => item.status === "running");
  expect(child).toBeDefined();
  await page.goto("/jobs");
  await expect(page.getByRole("row").filter({ hasText: posting.title }).getByRole("link", { name: "Posting check paused" }))
    .toHaveAttribute("href", `/runs/${retry.runId}`);

  // An unrelated posting reaches its outside boundary with the only slot
  // while the selected retry waits for LinkedIn.
  const unrelatedUrl = "https://example.com/independent-during-retry";
  const unrelated = await action(api, "jobs.capture_url", { url: unrelatedUrl });
  const unrelatedPage = await app.external.next({ timeout: 8000 });
  expect(unrelatedPage.path).toBe("/posting-page");
  expect(unrelatedPage.body).toEqual({ url: unrelatedUrl });
  unrelatedPage.respond({}, 503);
  expect(await terminal(api, unrelated.runId)).toMatchObject({ status: "failed", errorCode: "posting_fetch_unavailable" });

  expect(Date.now()).toBeLessThan(deadline * 1000);
  const replacement = await app.restartWorker();
  expect(replacement.current).not.toBe(replacement.previous);
  const resumed = await app.external.next({ timeout: 28_000 });
  expect(resumed.receivedAtMs).toBeGreaterThanOrEqual(Math.floor(deadline * 1000));
  await servePostingAssessment(assessments(app), library,
    { ...posting, description: "Maintain durable workflow recovery." }, { pageRequest: resumed });
  expect(await completed(api, retry.runId)).toMatchObject({ result: { status: "succeeded", jobIds: [jobId] } });
  expect(await terminal(api, child!.runId)).toMatchObject({ status: "succeeded", workflowId: child!.workflowId });
  expect(await json<FitState>(api, "get", `/v1/jobs/${jobId}/fit`)).toMatchObject({ current: true, score: { score: 10 } });
  expect(await assessmentRun(api, search.runId)).toEqual({ ...original, wordingChoiceDrafts: [] });
  expect(await json(api, "get", `/v1/jobs/${sibling}/snapshots`)).toEqual(siblingBefore);
  expect(postingChecks(app).filter(call => call.body["url"] === posting.url)).toHaveLength(3);
  expect(app.external.calls.filter(call => call.path.includes("/seeMoreJobPostings/search?"))).toHaveLength(1);
});

previousSearchTest("stopping a selected LinkedIn retry cancels a paused check of a revised listing", async ({ api, app, page }, testInfo) => {
  const { search, original } = await failedLinkedInChecks(api, app, 1);
  await app.upgradeSource();
  const jobId = original.jobIds[0]!;
  const revised = await json<{ revision: number; url: string }>(api, "patch", `/v1/jobs/${jobId}`,
    { expectedRevision: 1, title: "Synthetic Revised Posting" });
  expect(revised).toMatchObject({ revision: 2, content_state: "listing_only", needs_enrichment: true });
  const savedRevision = await json(api, "get", `/v1/jobs/${jobId}`);
  const retry = await action(api, "preparation.retry", { run_id: search.runId, job_ids: [jobId] });
  const posting = await app.external.next({ timeout: 18_000 });
  expect(posting.path).toBe("/posting-page");
  expect(posting.body).toEqual({ url: revised.url });
  throttlePosting(posting, "120");
  await expect.poll(async () => (await assessmentRun(api, retry.runId)).steps.find(step => step.stage === "enrich")?.status)
    .toBe("pending");
  const [throttle] = await sourceThrottles(api, retry.runId);
  expect(throttle).toMatchObject({ phase: "assessment", jobId, postingRevision: revised.revision, retryAfterSeconds: 120 });
  expect(throttle).not.toHaveProperty("receiptKey");
  expect(await sourceThrottles(api, search.runId)).toEqual([]);
  const child = (await assessmentActions(api)).find(item => item.status === "running");
  expect(child).toBeDefined();
  await json(api, "post", `/v1/action-runs/${retry.runId}/cancel`, {});
  expect(await terminal(api, retry.runId)).toMatchObject({ status: "cancelled" });
  expect(await terminal(api, child!.runId)).toMatchObject({ status: "cancelled", workflowId: child!.workflowId });
  expect(Date.now()).toBeLessThan(throttle!.retryAtEpochSeconds * 1000);
  expect(await assessmentRun(api, retry.runId)).toMatchObject({ status: "cancelled", steps: expect.arrayContaining([expect.objectContaining({
    jobId, stage: "enrich", status: "cancelled", postingRevision: revised.revision, errorCode: "action_cancelled",
  })]) });
  expect(await assessmentRun(api, search.runId)).toEqual({ ...original, wordingChoiceDrafts: [] });
  expect(await json(api, "get", `/v1/jobs/${jobId}`)).toEqual(savedRevision);
  expect(await json(api, "get", `/v1/jobs/${jobId}/fit`)).toMatchObject({ score: null });
  await createPosting(api, "never-assessed-after-cancellation");
  await page.goto("/jobs?fit_state=unassessed");
  const row = page.getByRole("row").filter({ hasText: "Synthetic Revised Posting" });
  const cancelled = row.getByRole("link", { name: "Posting check cancelled", exact: true });
  await expect(cancelled).toBeVisible();
  await expect(cancelled).toHaveAttribute("href", `/runs/${retry.runId}`);
  const unattempted = page.getByRole("row").filter({ hasText: "Synthetic Reliability Engineer" });
  await expect(unattempted.getByRole("cell", { name: "Not assessed", exact: true })).toBeVisible();
  await page.screenshot({ animations: "disabled", path: testInfo.outputPath("fit-cancelled-and-unattempted.png") });

  const newer = await json<{ revision: number }>(api, "patch", `/v1/jobs/${jobId}`, {
    expectedRevision: revised.revision, title: "Synthetic Newer Posting",
  });
  expect(newer.revision).toBeGreaterThan(revised.revision);
  await page.goto("/jobs?fit_state=unassessed");
  const newerRow = page.getByRole("row").filter({ hasText: "Synthetic Newer Posting" });
  await expect(newerRow.getByRole("link", { name: "Not assessed · posting changed", exact: true }))
    .toHaveAttribute("href", `/runs/${retry.runId}`);
  await expect(newerRow.getByRole("link", { name: "Posting check cancelled", exact: true })).toHaveCount(0);
  expect(postingChecks(app)).toHaveLength(2);
  expect(app.external.calls.filter(call => call.path.includes("/seeMoreJobPostings/search?"))).toHaveLength(1);
});

for (const { retryAfter, minimumSeconds } of [{ retryAfter: "120", minimumSeconds: 120 }, { retryAfter: null, minimumSeconds: 60 }]) {
  previousSearchTest(`stopping LinkedIn posting cooldown cancels the original assessment promptly (${retryAfter ?? "no header"})`, async ({ api, app }) => {
    const { runId } = await action(api, "discovery.search", { queries: ["Synthetic systems engineer"], locations: ["Madrid"],
      boards: ["linkedin"], hoursOld: 0, newJobLimit: 1 });
    (await app.external.next()).raw(linkedinCard(1236));
    const first = await app.external.next();
    expect(first.path).toBe("/posting-page");
    throttlePosting(first, retryAfter);
    await expect.poll(async () => (await assessmentRun(api, runId)).steps.find(step => step.stage === "enrich")?.status)
      .toBe("pending");
    const [child] = await assessmentActions(api);
    expect(child).toMatchObject({ status: "running" });
    const [throttle] = await sourceThrottles(api, runId);
    expect(throttle!.retryAtEpochSeconds).toBeGreaterThanOrEqual(Date.parse(throttle!.receivedAt) / 1000 + minimumSeconds);
    expect(throttle!.retryAfterSeconds).toBe(retryAfter === null ? null : Number(retryAfter));
    await app.upgradeSource();
    await json(api, "post", `/v1/action-runs/${runId}/cancel`, {});
    expect(await terminal(api, runId)).toMatchObject({ status: "cancelled" });
    expect(await terminal(api, child!.runId)).toMatchObject({ status: "cancelled", workflowId: child!.workflowId });
    expect(Date.now()).toBeLessThan(throttle!.retryAtEpochSeconds * 1000);
    const run = await assessmentRun(api, runId);
    expect(run.steps).toContainEqual(expect.objectContaining({ stage: "enrich", status: "cancelled", postingRevision: 1 }));
    expect(await json(api, "get", `/v1/jobs/${run.jobIds[0]}`)).toMatchObject({ revision: 1, content_state: "listing_only" });
    expect(postingChecks(app)).toHaveLength(1);
  });
}

previousSearchTest("a posting transport throttle or another host's 429 cannot pause LinkedIn assessment", async ({ api, app }) => {
  const { search, original } = await failedLinkedInChecks(api, app, 2);
  await app.upgradeSource();
  const callsBefore = postingChecks(app).length;
  const { runId } = await action(api, "preparation.retry", { run_id: search.runId, job_ids: original.jobIds });
  const transport = await app.external.next();
  expect(transport.path).toBe("/posting-page");
  transport.respond({}, 429);
  const crossOrigin = await app.external.next({ timeout: 18_000 });
  expect(crossOrigin.path).toBe("/posting-page");
  throttlePosting(crossOrigin, "120", "https://example.com/redirected-posting");
  expect(await terminal(api, runId)).toMatchObject({ status: "failed" });
  const run = await assessmentRun(api, runId);
  expect(run.steps.filter(step => step.stage === "enrich")).toEqual(Array(2).fill(expect.objectContaining({
    status: "failed", errorCode: "posting_fetch_blocked", postingRevision: 1,
  })));
  expect(await sourceThrottles(api, search.runId)).toEqual([]);
  expect(postingChecks(app)).toHaveLength(callsBefore + 2);
});

previousSearchTest("a parked Search posting leaves supplemental wording available with one assessment permit", async ({ api, app }) => {
  test.setTimeout(60_000);
  const { library } = await createBaseline(api);
  await usePortableWordingTemplate(api);
  const settings = await json<{ revision: number }>(api, "get", "/v1/settings");
  await json(api, "patch", "/v1/settings", { expectedRevision: settings.revision, workerActivitySlots: 2 });
  const replacement = await app.restartWorker();
  expect(replacement.current).not.toBe(replacement.previous);

  const { runId } = await action(api, "discovery.search", { queries: ["Synthetic systems engineer"], locations: ["Madrid"],
    boards: ["linkedin", "indeed"], hoursOld: 0, newJobLimit: 2, resultsPerSite: 2, prepareResumes: true });
  (await app.external.next({ match: call => call.path.includes("/linkedin/jobs-guest/jobs/api/seeMoreJobPostings") })).raw(linkedinCard(1246));
  const linkedIn = () => app.external.next({ match: call => call.path.startsWith("/jobstreaming/linkedin/jobs/view/")
    || call.path === "/posting-page" && String(call.body["url"]).includes("linkedin.com/") });
  let first = await linkedIn();
  if (first.path !== "/posting-page") {
    first.raw('<div class="show-more-less-html__markup"><p>Maintain durable workflow recovery.</p></div>');
    first = await linkedIn();
  }
  throttlePosting(first, "120");
  await expect.poll(async () => (await assessmentRun(api, runId)).steps.find(step => step.stage === "enrich")?.status).toBe("pending");
  const [parked] = await sourceThrottles(api, runId);
  expect(parked).toMatchObject({ phase: "assessment", retryAfterSeconds: 120, jobId: expect.any(String) });
  const parkedJobId = parked!.jobId;
  const posting = { job_key: "parked-wording-peer", url: "https://www.indeed.com/viewjob?jk=parked-wording-peer", title: "Synthetic Recovery Engineer",
    company: "Synthetic Search Company", location: "Madrid", description: "Maintain durable workflow recovery." };
  (await boardPage(app)).respond(indeedPage({ jobs: [posting], cursor: null, complete: true }));
  const second = await app.external.next({ match: call => call.path === "/posting-page" && call.body["url"] === posting.url });
  await servePostingAssessment(assessments(app), library, posting, { pageRequest: second });
  const { jobs } = await json<{ jobs: { job_id: string; url: string }[] }>(api, "get", "/v1/jobs");
  const peer = jobs.find(job => job.url === posting.url);
  expect(peer).toBeDefined();
  const peerJobId = peer!.job_id;
  await expect.poll(async () => {
    const run = await assessmentRun(api, runId);
    return run.steps.filter(step => step.jobId === peerJobId && step.stage === "render");
  }).toEqual([expect.objectContaining({ status: "succeeded", result: expect.objectContaining({ artifact_id: expect.any(String) }) })]);
  replyWordingGroup(await modelCall(app, "fit.wording-coverage-grouped"), library);
  const wholeGroup = await modelCall(app, "fit.wording-coverage-grouped");
  expect(wholeGroup.body["prompt_version"]).toBe("fit-wording-coverage-demand-v1");
  // The held call owns the running receipt after the fixed-job receipt settles.
  const heldReceipts = await app.wordingCoverageReceipts();
  expect(heldReceipts.map(receipt => receipt.status).sort()).toEqual(["running", "succeeded"]);
  const wholeGroupReceipt = heldReceipts.find(receipt => receipt.status === "running")!;
  replyWordingGroup(wholeGroup, library);
  const authoring = await modelCall(app, "profile.wording_authoring");
  expect(authoring.body["context"]).toMatchObject({ support_receipt_id: wholeGroupReceipt.receiptId });
  const achievement = library.roles[0]!.achievements[0]!;
  const text = "Documented the recovery process for the durable workflow service I implemented.";
  authoring.reply({ support: "supported", text, rationale: "Use the recorded workflow achievement.",
    citations: citeSources(authoring, [achievement.source_refs[0]!.source_id]) });

  await expect.poll(async () => (await assessmentRun(api, runId)).steps.find(step => step.jobId === peerJobId && step.stage === "wording")?.status).toBe("succeeded");
  expect((await assessmentRun(api, runId)).steps).toContainEqual(expect.objectContaining({
    jobId: parkedJobId, stage: "enrich", status: "pending",
  }));
  const coverageReceipts = await app.wordingCoverageReceipts();
  expect(coverageReceipts).toHaveLength(2);
  expect(coverageReceipts.every(receipt => receipt.status === "succeeded")).toBe(true);
  expect(coverageReceipts.map(receipt => receipt.receiptId).sort())
    .toEqual(heldReceipts.map(receipt => receipt.receiptId).sort());
  expect(Date.now()).toBeLessThan(parked!.retryAtEpochSeconds * 1000);
  await app.upgradeSource();
  await json(api, "post", `/v1/action-runs/${runId}/cancel`, {});
  expect(await terminal(api, runId)).toMatchObject({ status: "cancelled" });
  expect((await assessmentRun(api, runId)).steps).toEqual(expect.arrayContaining([
    expect.objectContaining({ jobId: parkedJobId, stage: "enrich", status: "cancelled" }),
    expect.objectContaining({ jobId: peerJobId, stage: "render", status: "succeeded" }),
    expect.objectContaining({ jobId: peerJobId, stage: "wording", status: "succeeded" }),
  ]));
  expect((await json<Library>(api, "get", "/v1/profile/wording")).variants).toContainEqual(expect.objectContaining({ text, status: "pending" }));
  expect(await app.wordingCoverageReceipts()).toEqual(coverageReceipts);
});

test("search reports a saved job's refused person fit separately from successful source acquisition", async ({ api, app, page }) => {
  const { library } = await createBaseline(api);
  const settings = await json<{ revision: number }>(api, "get", "/v1/discovery/settings");
  await json(api, "patch", "/v1/discovery/settings", { expectedRevision: settings.revision, boards: ["indeed"], hoursOld: 0, newJobLimit: 1, resultsPerSite: 1 });
  await page.goto("/jobs");
  const started = await action(api, "discovery.search", { queries: ["Synthetic recovery engineer"], locations: ["Madrid"] });
  const source = await app.external.next();
  expect(source.path).toBe("/jobstreaming/indeed");
  const posting = { job_key: "refused-fit", url: "https://www.indeed.com/viewjob?jk=refused-fit", title: "Synthetic Refused Fit Engineer", company: "Synthetic Refusal Company", description: "Maintain durable workflow recovery.", location: "Madrid" };
  source.respond(indeedPage({ jobs: [posting], cursor: null, complete: true }));
  await serveSearchAssessment(app, library, posting.description, { invalidEvidence: true });
  const settled = await completed(api, started.runId);
  const result = settled["result"] as { jobIds: string[]; preparation: { failures: { jobId: string; stage: string; code: string }[] } };
  expect(settled["result"]).toMatchObject({ ok: false, status: "partial", acquisitionStatus: "completed", newJobs: 1, observedJobs: 1, failures: [], preparationAvailable: true, preparation: { status: "partial", assessedJobs: 0, failedJobs: 1, failures: [{ jobId: result.jobIds[0], stage: "fit", code: expect.any(String) }] } });
  const fit = await json<{ score: null }>(api, "get", `/v1/jobs/${result.jobIds[0]}/fit`);
  expect(fit.score).toBeNull();
  const acquired = await json<{ runs: { runId: string; status: string }[] }>(api, "get", "/v1/discovery/runs");
  expect(acquired.runs.find((run) => run.runId === started.runId)?.status).toBe("completed");
  const preparation = await json<{ steps: { stage: string; status: string; errorCode: string }[] }>(api, "get", `/v1/preparation/runs/${started.runId}`);
  expect(preparation.steps.find((step) => step.stage === "fit")).toMatchObject({ status: "failed", errorCode: result.preparation.failures[0]!.code });
  const progress = page.getByRole("region", { name: "Job search progress", exact: true });
  await expect(progress.getByRole("heading", { name: "Search completed · some fit assessments unavailable", exact: true })).toBeVisible();
  await expect(progress.getByText(/^0 (?:of 1 )?jobs assessed$/)).toBeVisible();
  await expect(progress.getByText("1 failed", { exact: true })).toHaveAttribute("data-status-tone", "danger");
  const row = page.getByRole("row").filter({ hasText: posting.title });
  await expect(row.getByRole("link", { name: "Fit assessment failed" })).toHaveAttribute("href", `/runs/${started.runId}`);
  await row.getByRole("link", { name: posting.title, exact: true }).click();
  const panel = page.getByRole("region", { name: "Person fit", exact: true });
  await expect(panel).toContainText(result.preparation.failures[0]!.code);
  await expect(panel.getByRole("link", { name: "View preparation run" })).toHaveAttribute("href", `/runs/${started.runId}`);
});

test("a selected-job retry owns a new Requirements attempt and reuses its accepted extraction", async ({ api, app, page }) => {
  const { library } = await createBaseline(api);
  const search = await action(api, "discovery.search", { boards: ["indeed"], newJobLimit: 1, hoursOld: 0,
    queries: ["Synthetic recovery engineer"], locations: ["Madrid"] });
  const posting = { job_key: "retry-requirements", url: "https://www.indeed.com/viewjob?jk=retry-requirements",
    title: "Synthetic Retry Engineer", company: "Synthetic Test Company", description: "Maintain durable workflow recovery.", location: "Madrid" };
  (await boardPage(app)).respond(indeedPage({ jobs: [posting], cursor: null, complete: true }));
  await serveSearchAssessment(app, library, posting.description, { qualificationExpected: false,
    catalogDecision: () => ({ decisions: [] }) });
  const settled = await completed(api, search.runId);
  const jobId = (settled.result as { newJobIds: string[] }).newJobIds[0]!;
  const attempt = () => json<{ attempt_id: string; state: string; failure_code: string | null }>(
    api, "get", "/v1/jobs/" + jobId + "/requirements/attempts/latest");
  const refused = await attempt();
  expect(refused).toMatchObject({ state: "blocked", failure_code: "model_schema_violation" });
  const priorRun = await json(api, "get", "/v1/preparation/runs/" + search.runId);
  const priorCalls = app.external.calls.length;
  await page.goto("/jobs/" + jobId + "?jobTab=fit");
  const progress = page.getByRole("region", { name: "Job search progress", exact: true });
  await expect(progress.getByText("1 failed", { exact: true })).toBeVisible();
  const admitted = page.waitForResponse(response => new URL(response.url()).pathname === "/v1/actions/preparation.retry"
    && response.request().method() === "POST");
  await page.getByRole("button", { name: "Retry fit assessment for this job", exact: true }).click();
  const response = await admitted;
  expect(response.status()).toBe(202);
  expect(response.request().postDataJSON()).toEqual({ run_id: search.runId, job_ids: [jobId] });
  const retryRunId = (await response.json() as { runId: string }).runId;
  const matching = await modelCall(app, "requirements.match_catalog");
  matching.reply(catalogMatching(matching, { capability: { verdict: "new" } }));
  await serveQualification(app, library);
  await completed(api, retryRunId);

  const accepted = await attempt();
  expect(accepted).toMatchObject({ state: "accepted", failure_code: null });
  expect(accepted.attempt_id).not.toEqual(refused.attempt_id);
  expect(await json(api, "get", "/v1/preparation/runs/" + search.runId)).toMatchObject({
    status: "partial", steps: (priorRun as { steps: unknown[] }).steps,
  });
  expect(await json<FitState>(api, "get", "/v1/jobs/" + jobId + "/fit")).toMatchObject({ current: true, score: { score: 10 } });
  expect(app.external.calls.slice(priorCalls).filter(call => call.path !== "/catalog").map(call => call.body?.["operation"]))
    .toEqual(["requirements.match_catalog", "fit.qualification-batch"]);
  await expect(progress.getByRole("heading", { name: "Search completed", exact: true })).toBeVisible();
  await expect(progress.getByText("1 of 1 jobs assessed", { exact: true })).toBeVisible();
  await expect(progress.getByText(/^\d+ failed$/)).toHaveCount(0);
  await page.goto("/jobs");
  await expect(progress.getByText("1 of 1 jobs assessed", { exact: true })).toBeVisible();
  await expect(progress.getByText(/^\d+ failed$/)).toHaveCount(0);
  const postingRevision = await json<{revision: number}>(api, "get", "/v1/jobs/" + jobId);
  await json(api, "patch", "/v1/jobs/" + jobId, { expectedRevision: postingRevision.revision,
    description: "Design a different synthetic workflow and coordinate a release." });
  await expect(progress.getByText("1 failed", { exact: true })).toBeVisible();

});

for (const outcome of ["below cutoff", "unsupported language", "failed PDF"] as const) {
  test("search reports the retry's current outcome: " + outcome, async ({ api, app }) => {
    const { library } = await createBaseline(api);
    const search = await action(api, "discovery.search", { boards: ["indeed"], newJobLimit: 1, hoursOld: 0,
      queries: ["Synthetic engineer"], locations: ["Madrid"], prepareResumes: true });
    const posting = { job_key: "search-retry-outcomes", title: "Synthetic Engineer", company: "Synthetic employer",
      description: "Maintain recoverable workflows.", location: "Madrid" };
    (await boardPage(app)).respond(indeedPage({ jobs: [posting], cursor: null, complete: true }));
    const rejected = await modelCall(app, "requirements.extract");
    rejected.reply({});
    const first = await completed(api, search.runId);
    const job = (first.result as { newJobIds: string[] }).newJobIds[0]!;
    expect(first.result).toMatchObject({ preparation: { failures: [{ jobId: job, stage: "requirements" }] } });
    if (outcome === "failed PDF") await app.failRendering();
    const retry = await action(api, "preparation.retry", {run_id: search.runId, job_ids: [job]});
    if (outcome === "unsupported language") {
      const language = await modelCall(app, "requirements.extract");
      language.reply(typedExtraction(language, { classification: "non_english", status: "unsupported_language" }));
    } else await serveSearchAssessment(app, library, posting.description, {kind: outcome === "below cutoff" ? "missing" : "matched"});
    const retried = await terminal(api, retry.runId);
    expect(retried.status).toBe(outcome === "failed PDF" ? "failed" : "succeeded");
    const original = "/v1/preparation/runs/" + search.runId;
    expect(await json(api, "get", original)).toMatchObject({ status: "partial", steps:
      expect.arrayContaining([expect.objectContaining({ stage: "requirements", status: "failed" })]) });
    const summary = await json(api, "get", original + "?view=search-progress");
    expect(summary).toMatchObject({ currentPreparation: {
      readyResumes: 0, assessedJobs: outcome === "unsupported language" ? 0 : 1,
      skippedJobs: outcome === "unsupported language" ? 1 : 0, belowCutoff: outcome === "below cutoff" ? 1 : 0,
      failedJobs: outcome === "failed PDF" ? 1 : 0, failures: outcome === "failed PDF" ? [{jobId: job, stage: "render"}] : [],
    } });
  });
}

test("the latest same-posting Requirements failure replaces its earlier reason without claiming a score", async ({ api, app }) => {
  await createBaseline(api);
  const search = await action(api, "discovery.search", { boards: ["indeed"], newJobLimit: 1, hoursOld: 0,
    queries: ["Synthetic engineer"], locations: ["Madrid"], prepareResumes: true });
  const posting = {job_key: "latest-requirements-failure", title: "Synthetic Engineer", company: "Synthetic employer",
    description: "Maintain recoverable workflows.", location: "Madrid"};
  (await boardPage(app)).respond(indeedPage({jobs: [posting], cursor: null, complete: true}));
  (await modelCall(app, "requirements.extract")).reply({});
  const original = await completed(api, search.runId);
  const first = original.result as {newJobIds: string[]; preparation: {failures: {code: string}[]}};
  const job = first.newJobIds[0]!;
  expect(first.preparation.failures).toEqual([{jobId: job, stage: "requirements", code: expect.any(String)}]);
  const firstCode = first.preparation.failures[0]!.code;
  expect(firstCode).not.toBe("ai_disabled");
  const settings = await json<{revision: number}>(api, "get", "/v1/settings");
  await json(api, "patch", "/v1/settings", {expectedRevision: settings.revision, aiExecutionPolicy: {enabled: false}});
  const retry = await action(api, "preparation.retry", {run_id: search.runId, job_ids: [job]});
  expect(await terminal(api, retry.runId)).toMatchObject({status: "failed"});
  const url = "/v1/preparation/runs/" + search.runId;
  expect(await json(api, "get", url + "?view=search-progress")).toMatchObject({currentPreparation: {
    assessedJobs: 0, failedJobs: 1, failures: [{jobId: job, stage: "requirements", code: "ai_disabled"}],
  }, steps: expect.arrayContaining([expect.objectContaining({jobId: job, stage: "requirements", errorCode: firstCode})])});
  expect(await json(api, "get", "/v1/jobs/" + job + "/fit")).toMatchObject({score: null});
});

test("search finalization keeps a current Fit after an equivalent Requirements revision", async ({ api, app }) => {
  const { library } = await createBaseline(api);
  const search = await action(api, "discovery.search", { boards: ["indeed"], hoursOld: 0, newJobLimit: 3,
    queries: ["Synthetic first job", "Synthetic second job"], locations: ["Madrid"] });
  const posting = { job_key: "equivalent-fit-requirements", url: "https://www.indeed.com/viewjob?jk=equivalent-fit-requirements",
    title: "Synthetic Workflow Engineer", company: "Synthetic Test Company", description: "Maintain durable workflow recovery.", location: "Madrid" };
  (await boardPage(app)).respond(indeedPage({ jobs: [posting], cursor: null, complete: true }));
  const heldSource = await boardPage(app);
  await serveSearchAssessment(assessments(app), library, posting.description);
  const { jobs } = await json<{ jobs: { job_id: string; revision: number }[] }>(api, "get", "/v1/jobs");
  expect(jobs).toHaveLength(1);
  const job = jobs[0]!;
  const readFit = () => json<FitState>(api, "get", "/v1/jobs/" + job.job_id + "/fit");
  await expect.poll(async () => (await readFit()).current).toBe(true);
  const score = (await readFit()).score;
  const path = "/v1/jobs/" + job.job_id + "/requirements";
  const prior = await json<NormalizedSnapshot>(api, "get", path);

  const pending = api.post(path, { data: { expected_posting_revision: prior.posting_revision,
    expected_revision: prior.revision, force: true } });
  const extraction = await modelCall(assessments(app), "requirements.extract");
  extraction.reply(typedExtraction(extraction, { requirements: [{ localId: "capability", text: modelSources(extraction)[0]!.text }] }));
  const catalog = await modelCall(assessments(app), "requirements.match_catalog");
  catalog.reply(catalogMatching(catalog, { capability: { verdict: "equivalent", requirementId: prior.requirements[0]!.requirement_id } }));
  const refreshed = await pending;
  expect(refreshed.status(), await refreshed.text()).toBe(200);
  expect(await refreshed.json()).toMatchObject({ posting_revision: prior.posting_revision, revision: prior.revision + 1 });
  expect(await readFit()).toMatchObject({ current: true, score });

  heldSource.respond(indeedPage({ jobs: [], cursor: null, complete: true }));
  const result = (await completed(api, search.runId)).result;
  expect(result).toMatchObject({ preparation: { status: "succeeded", assessedJobs: 1, failedJobs: 0, failures: [] } });
  expect(await readFit()).toMatchObject({ current: true, score });
  expect(app.external.calls.filter(call => call.body?.["operation"] === "fit.qualification-batch")).toHaveLength(1);
});

previousSearchTest("a refused first posting check explains unassessed Fit only for the revision submitted to the run", async ({ api, app, page }) => {
  await createBaseline(api);
  const settings = await json<{ revision: number }>(api, "get", "/v1/discovery/settings");
  await json(api, "patch", "/v1/discovery/settings", { expectedRevision: settings.revision, boards: ["indeed"], hoursOld: 0, newJobLimit: 1, resultsPerSite: 1 });
  const started = await admitPreviousSearch(api, app, { queries: ["Synthetic engineer"], locations: ["Madrid"] });
  const source = await app.external.next();
  expect(source.path).toBe("/jobstreaming/indeed");
  const job = { job_key: "refused-first-check", url: "https://www.indeed.com/viewjob?jk=refused-first-check",
    title: "Synthetic Posting Check Engineer", company: "Synthetic Company", description: "An original posting.", location: "Madrid" };
  source.respond(indeedPage({ jobs: [job], complete: true, cursor: null }));
  const fetch = await app.external.next();
  expect(fetch.path).toBe("/posting-page");
  fetch.respond({}, 503);
  const outcome = (await completed(api, started.runId))["result"] as { jobIds: string[] };
  const id = outcome.jobIds[0]!;
  const run = await json<{ steps: { jobId: string; stage: string; status: string; postingRevision?: number }[] }>(api, "get", `/v1/preparation/runs/${started.runId}`);
  expect(run.steps).toContainEqual(expect.objectContaining({ jobId: id, stage: "enrich", status: "failed", postingRevision: 1, errorCode: "posting_fetch_unavailable" }));
  await page.goto("/jobs");
  const row = page.getByRole("row").filter({ hasText: job.title });
  await expect(row.getByRole("link", { name: "Posting check failed" })).toHaveAttribute("href", `/runs/${started.runId}`);
  await row.getByRole("link", { name: job.title, exact: true }).click();
  const panel = page.getByRole("region", { name: "Person fit", exact: true });
  await expect(panel).toContainText("Posting check failed (posting_fetch_unavailable).");
  const revised = await json<{ job_id: string; revision: number }>(api, "post", "/v1/jobs/capture", {
    url: job.url, title: job.title, company: job.company, description: "A different posting replaces the earlier content.",
  });
  expect(revised.job_id).toBe(id);
  expect(revised.revision).toBeGreaterThan(1);
  await expect(panel).toContainText("This preparation run checked an earlier posting revision. The current posting has no saved Fit score.");
  await expect(panel.getByRole("link", { name: "View preparation run" })).toHaveAttribute("href", `/runs/${started.runId}`);
  await expect(panel).not.toContainText("Posting check failed");
  expect(app.external.calls.filter((call) => call.path === "/model")).toHaveLength(0);
});

test("explicit saved-job assessment recovers fit without acquisition and preserves accepted scores at the manual-refresh fence", async ({ api, app, page }, testInfo) => {
  const { library } = await createBaseline(api);
  const posting = await createPosting(api, "explicit-assessment");
  const missingSelection = await action(api, "preparation.run", { recipe: "assess", scope: "pending" });
  expect(await terminal(api, missingSelection.runId)).toMatchObject({ status: "failed", errorCode: "explicit_job_selection_required" });
  expect(app.external.calls.filter((call) => call.path !== "/catalog")).toEqual([]);

  const started = await action(api, "preparation.run", { recipe: "assess", job_ids: [posting.job_id], scope: "selected" });
  await serveSavedAssessment(app, library, { beforeQualification: async () => {
    await page.goto(`/jobs/${posting.job_id}`);
    const assessment = page.getByRole("region", { name: "Assess fit", exact: true });
    await expect(assessment).toBeVisible();
    await expect(assessment.getByRole("button", { name: "Assessing fit…", exact: true })).toBeDisabled();
    await expect(assessment.getByRole("combobox", { name: "Resume to prepare", exact: true })).toHaveCount(0);
    await expect(assessment).toContainText("Fit assessment running · fit.");
    const help = assessment.getByRole("button", { name: "Help for Fit assessment", exact: true });
    await help.hover();
    await expect(page.getByRole("dialog", { name: "Fit assessment explanation", exact: true })).toContainText("Checks the posting’s requirements and scores Fit");
    await page.mouse.move(0, 0);
    await expect(page.getByRole("region", { name: "Prepare resume", exact: true })).toHaveCount(0);
    await testInfo.attach("selected-job-assessing-fit", { contentType: "image/png", body: await page.screenshot() });
  } });
  await completed(api, started.runId);
  const preparation = page.getByRole("region", { name: "Prepare resume", exact: true });
  await expect(preparation.getByRole("button", { name: "Prepare resume", exact: true })).toBeEnabled();
  await expect(preparation.getByRole("combobox", { name: "Resume to prepare", exact: true })).toBeVisible();
  await expect(preparation).toContainText("Fit assessment complete.");
  await preparation.locator("summary").filter({ hasText: /^Preparation options and history$/ }).click();
  const history = preparation.getByRole("region", { name: "Preparation runs", exact: true });
  await expect(history.getByText("Assess selected jobs", { exact: true })).toBeVisible();
  await history.getByRole("button", { name: /^Assess selected jobs/ }).click();
  const outcomes = history.locator(".preparation-run-row__outcomes");
  await expect(outcomes.getByText("fit", { exact: true })).toBeVisible();
  const fitStep = outcomes.locator(".preparation-run-outcomes__steps > li").filter({ has: page.getByText("fit", { exact: true }) });
  await expect(fitStep).toHaveCount(1);
  await expect(fitStep.getByText("Succeeded", { exact: true })).toBeVisible();
  await expect(fitStep.getByText("Job 1 · Fit 10/10", { exact: true })).toBeVisible();
  await outcomes.locator("summary").filter({ hasText: /^Technical details$/ }).click();
  await expect(outcomes.getByRole("link", { name: posting.job_id, exact: true })).toBeVisible();
  const accepted = await json<FitState>(api, "get", `/v1/jobs/${posting.job_id}/fit`);
  expect(accepted.current).toBe(true);
  expect(accepted.score.score).toBe(10);
  expect(accepted.score.assessments[0]!.provenance).toMatchObject({ receipt_id: expect.any(String), provider: "codex", model: expect.any(String), lane: "scoring" });
  const requirements = await json<{ requirements: { requirement_id: string }[] }>(api, "get", `/v1/jobs/${posting.job_id}/requirements`);

  const refresh = await action(api, "preparation.run", { recipe: "assess", job_ids: [posting.job_id], scope: "selected", force: true });
  await serveSavedAssessment(app, library, { requirementId: requirements.requirements[0]!.requirement_id, qualificationExpected: false });
  expect(await terminal(api, refresh.runId)).toMatchObject({ status: "failed", errorCode: "preparation_partial" });
  const retained = await json<FitState>(api, "get", `/v1/jobs/${posting.job_id}/fit`);
  expect(retained.score).toEqual(accepted.score);
  const refused = await json<{ steps: { stage: string; status: string; errorCode: string }[] }>(api, "get", `/v1/preparation/runs/${refresh.runId}`);
  expect(refused.steps.find((step) => step.stage === "fit")).toMatchObject({ status: "failed", errorCode: "fit_refresh_required" });
  const runRows = history.locator(".preparation-run-row");
  await expect(runRows).toHaveCount(2);
  await history.locator('.preparation-run-row__toggle[aria-expanded="true"]').click();
  await runRows.nth(0).getByRole("button", { name: /^Assess selected jobs/ }).click();
  await expect(history.locator('.preparation-run-row__toggle[aria-expanded="true"]')).toHaveCount(1);
  await runRows.nth(1).getByRole("button", { name: /^Assess selected jobs/ }).click();
  await expect(history.locator('.preparation-run-row__toggle[aria-expanded="true"]')).toHaveCount(1);
  await expect(history.locator(".preparation-run-row__outcomes")).toHaveCount(1);
  await expect(runRows.nth(0).getByRole("button", { name: /^Assess selected jobs/ })).toHaveAttribute("aria-expanded", "false");
  expect(app.external.calls.some((call) => call.path === "/jobstreaming/indeed" || call.path === "/posting-page")).toBe(false);
  expect(app.external.calls.filter(call => call.body?.["operation"] === "requirements.match_catalog")
    .map(call => call.body["prompt_version"])).toEqual([QUALIFIED_MATCH_PROMPT, QUALIFIED_MATCH_PROMPT]);
  const operations = app.external.calls.filter((call) => call.path === "/model").map((call) => String(call.body?.["operation"]));
  expect(operations.filter((operation) => operation === "fit.qualification-batch")).toHaveLength(1);
  expect(operations.some((operation) => operation.startsWith("fit.coverage") || operation.startsWith("profile.wording") || operation.startsWith("resumes."))).toBe(false);
  expect((await json<{ runs: unknown[] }>(api, "get", "/v1/action-runs?action=fit.refresh")).runs).toEqual([]);
  expect((await json<{ resumes: unknown[] }>(api, "get", `/v1/resumes?jobId=${posting.job_id}`)).resumes).toEqual([]);

  const cohort: { job_id: string }[] = [];
  for (const index of [1, 2]) cohort.push(await json<{ job_id: string }>(api, "post", "/v1/jobs/capture", {
    url: `https://www.indeed.com/viewjob?jk=completed-cohort-${index}`, title: `Synthetic Cohort Engineer ${index}`,
    company: "Synthetic Cohort Company", description: `Maintain synthetic cohort ${index} recovery ownership.`,
  }));
  const cohortRun = await action(api, "preparation.run", { recipe: "assess", job_ids: cohort.map((row) => row.job_id), scope: "selected" });
  await serveSavedAssessment(app, library);
  await serveSavedAssessment(app, library, { beforeQualification: async () => {
    await page.goto(`/jobs/${cohort[0]!.job_id}`);
    const assessment = page.getByRole("region", { name: "Assess fit", exact: true });
    await expect(assessment.getByRole("button", { name: "Fit assessed for this job", exact: true })).toBeDisabled();
    await expect(assessment).toContainText("This job’s fit assessment is complete. Other jobs in this run are still being assessed.");
    await expect(assessment.getByRole("button", { name: "Stop fit assessment for 2 jobs", exact: true })).toBeVisible();
    await testInfo.attach("completed-job-active-fit-cohort", { contentType: "image/png", body: await assessment.screenshot({ animations: "disabled" }) });
  } });
  await completed(api, cohortRun.runId);
});

test("search cancellation after a worker kill during fit seals preparation and retains the exact saved cohort", async ({ api, app }) => {
  const { library } = await createBaseline(api);
  const settings = await json<{ revision: number }>(api, "get", "/v1/discovery/settings");
  await json(api, "patch", "/v1/discovery/settings", { expectedRevision: settings.revision, boards: ["indeed"], hoursOld: 0, newJobLimit: 1, resultsPerSite: 1 });
  const started = await action(api, "discovery.search", { queries: ["Synthetic recovery engineer"], locations: ["Madrid"] });
  const source = await app.external.next();
  expect(source.path).toBe("/jobstreaming/indeed");
  const posting = { job_key: "cancelled-fit", url: "https://www.indeed.com/viewjob?jk=cancelled-fit", title: "Synthetic Cancelled Fit Engineer", company: "Synthetic Cancellation Company", description: "Maintain durable workflow recovery.", location: "Madrid" };
  source.respond(indeedPage({ jobs: [posting], cursor: null, complete: true }));
  let cohort: string[] = [];
  await serveSearchAssessment(app, library, posting.description, { beforeQualification: async (call) => {
    const preparing = () => json<{ cohortFrozen: boolean; jobIds: string[] }>(api, "get", `/v1/preparation/runs/${started.runId}`);
    // Shared Fit can start while acquisition still owns the cohort.
    await expect.poll(async () => (await preparing()).cohortFrozen).toBe(true);
    cohort = (await preparing()).jobIds;
    expect(cohort).toHaveLength(1);
    // Once restarted, the worker can immediately settle the lost provider reply.
    // Request cancellation while the old worker has exited and the search is still active.
    const replacement = await app.restartWorker(undefined, async () => {
      await expect.poll(() => call.closed).toBe(true);
      expect(await json(api, "post", `/v1/action-runs/${started.runId}/cancel`, {})).toMatchObject({ runId: started.runId, cancellationRequested: true });
    });
    expect(replacement.current).not.toBe(replacement.previous);
    expect(await terminal(api, started.runId)).toMatchObject({ status: "cancelled" });
  } });
  const retained = await json<{ status: string; jobIds: string[]; steps: { stage: string; status: string }[] }>(api, "get", `/v1/preparation/runs/${started.runId}`);
  expect(retained.status).toBe("cancelled");
  expect(retained.jobIds).toEqual(cohort);
  expect(retained.steps.find((step) => step.stage === "requirements")).toMatchObject({ status: "succeeded" });
  expect((await json<{ score: null }>(api, "get", `/v1/jobs/${cohort[0]}/fit`)).score).toBeNull();
  expect((await json<{ requirements: unknown[] }>(api, "get", `/v1/jobs/${cohort[0]}/requirements`)).requirements).toHaveLength(1);
  expect(app.external.calls.filter((call) => call.path === "/jobstreaming/indeed")).toHaveLength(1);
  const spend = (await json<{ llmSpend: { costStatus: string; unresolvedCalls: number; costUsd: number | null } }>(api, "get", "/v1/health")).llmSpend;
  expect(spend).toMatchObject({ costStatus: "unresolved", unresolvedCalls: 1, costUsd: null });
});

previousSearchTest("search replay preserves a failed job while a replacement worker finishes the frozen later job", async ({ api, app, page }) => {
  const { library } = await createBaseline(api);
  const settings = await json<{ revision: number }>(api, "get", "/v1/discovery/settings");
  await json(api, "patch", "/v1/discovery/settings", { expectedRevision: settings.revision, boards: ["indeed"], hoursOld: 0, newJobLimit: 2, resultsPerSite: 2 });
  const started = await admitPreviousSearch(api, app, { queries: ["Synthetic recovery engineer"], locations: ["Madrid"] });
  const first = { job_key: "replay-failed", url: "https://www.indeed.com/viewjob?jk=replay-failed", title: "Synthetic First Replay Engineer", company: "Synthetic Replay Company", description: "Maintain first-job workflow recovery.", location: "Madrid" };
  const second = { job_key: "replay-later", url: "https://www.indeed.com/viewjob?jk=replay-later", title: "Synthetic Later Replay Engineer", company: "Synthetic Replay Company", description: "Maintain later-job workflow recovery.", location: "Madrid" };
  const source = await app.external.next();
  expect(source.path).toBe("/jobstreaming/indeed");
  source.respond(indeedPage({ jobs: [first, second], cursor: null, complete: true }));
  const authored = [{ ...first, demand: first.description, foreignExtractionSource: true }, { ...second, demand: second.description }];
  const held = await app.external.next({ match: (call) => call.path === "/posting-page" && call.body["url"] === second.url });
  for (;;) {
    const call = await assessments(app).external.next();
    respondProducer(call, authored);
    if (call.body?.["operation"] === "requirements.extract") break;
  }
  const state = () => json<{ jobIds: string[]; executionPolicy: unknown; steps: { jobId: string; stage: string; status: string; errorCode: string }[] }>(api, "get", `/v1/preparation/runs/${started.runId}`);
  await expect.poll(async () => (await state()).steps.find((step) => step.stage === "requirements" && step.status === "failed")?.errorCode).toBeTruthy();
  const frozen = await state();
  expect(frozen.executionPolicy).toMatchObject({ version: "search-jobs-v1" });
  expect(frozen.jobIds).toHaveLength(2);
  const failed = frozen.steps.find((step) => step.stage === "requirements" && step.status === "failed")!;
  expect(failed.jobId).toBeTruthy();
  await page.goto("/jobs");
  const failedRow = page.getByRole("row").filter({ hasText: first.title });
  await expect(failedRow.getByRole("link", { name: "Requirements check failed" })).toHaveAttribute("href", `/runs/${started.runId}`);
  const replacement = await app.restartWorker();
  expect(replacement.current).not.toBe(replacement.previous);
  await expect.poll(() => held.closed).toBe(true);
  const resumed = await app.external.next({ timeout: 45_000 });
  expect(resumed.path).toBe("/posting-page");
  expect(resumed.body).toEqual({ url: second.url });
  await servePostingAssessment(assessments(app), library, second, { pageRequest: resumed });
  const finished = await completed(api, started.runId);
  expect(finished["result"]).toMatchObject({ ok: false, status: "partial", preparation: { assessedJobs: 1, failedJobs: 1, failures: [{ jobId: failed.jobId, stage: "requirements", code: failed.errorCode }] } });
  const retained = await json<{ jobIds: string[]; steps: unknown[] }>(api, "get", `/v1/preparation/runs/${started.runId}`);
  expect(retained.jobIds).toEqual(frozen.jobIds);
  expect(retained.steps).toContainEqual(failed);
  expect(app.external.calls.filter((call) => call.path === "/jobstreaming/indeed")).toHaveLength(1);
  const sibling = frozen.jobIds.find((id) => id !== failed.jobId)!;
  expect((await json<FitState>(api, "get", `/v1/jobs/${sibling}/fit`)).current).toBe(true);
  expect(app.external.calls.filter((call) => call.body?.["operation"] === "requirements.match_catalog")).toHaveLength(1);
  expect(app.external.calls.filter((call) => call.body?.["operation"] === "fit.qualification-batch")).toHaveLength(1);
});

test("search reuses an already checked demand and reports a source edit before final settlement", async ({ api, app, page }) => {
  const { library } = await createBaseline(api);
  const settings = await json<{ revision: number; settings: { newJobLimit: number } }>(api, "get", "/v1/discovery/settings");
  await json(api, "patch", "/v1/discovery/settings", { expectedRevision: settings.revision, boards: ["indeed"], hoursOld: 0 });
  const started = await action(api, "discovery.search", { queries: ["Synthetic recovery engineer"], locations: ["Madrid"], newJobLimit: 3 });
  const first = { job_key: "demand-first", url: "https://www.indeed.com/viewjob?jk=demand-first", title: "First Synthetic Engineer",
    company: "Synthetic Company", description: "Maintain durable workflow recovery.", location: "Madrid" };
  const second = { ...first, job_key: "demand-second", url: "https://www.indeed.com/viewjob?jk=demand-second", title: "Second Synthetic Engineer" };
  const saved = async (url: string) => {
    const state = await json<{ jobs: { job_id: string; url: string }[] }>(api, "get", "/v1/jobs");
    return state.jobs.find((job) => job.url === url)!.job_id;
  };
  (await boardPage(app)).respond(indeedPage({ jobs: [first], cursor: "owned-next", complete: false }));
  const next = await boardPage(app);
  const worker = assessments(app);
  await serveSearchAssessment(worker, library, first.description);
  const firstId = await saved(first.url);
  await expect.poll(async () => (await json<FitState>(api, "get", `/v1/jobs/${firstId}/fit`)).current).toBe(true);
  const original = await json<FitState>(api, "get", `/v1/jobs/${firstId}/fit`);
  const requirement = (await json<NormalizedSnapshot>(api, "get", `/v1/jobs/${firstId}/requirements`)).requirements[0]!;
  expect(await json(api, "get", `/v1/action-runs/${started.runId}`)).toMatchObject({ status: "running" });

  next.respond(indeedPage({ jobs: [second], cursor: "owned-final", complete: false }));
  const secondExtraction = await modelCall(worker, "requirements.extract");
  expect(modelSources(secondExtraction)[0]!.text).toBe(second.description);
  secondExtraction.reply(typedExtraction(secondExtraction, { requirements: [{ localId: "capability", text: second.description }] }));
  const finalPage = await boardPage(app);
  await expect.poll(async () => (await json<{ jobs: unknown[] }>(api, "get", "/v1/jobs")).jobs.length).toBe(2);
  const secondId = await saved(second.url);
  await expect.poll(async () => (await json<FitState>(api, "get", `/v1/jobs/${secondId}/fit`)).current).toBe(true);
  const peer = await json<FitState>(api, "get", `/v1/jobs/${secondId}/fit`);
  expect(peer.score.assessments[0]).toMatchObject({
    assessment_id: original.score.assessments[0]!.assessment_id,
    provenance: { receipt_id: original.score.assessments[0]!.provenance.receipt_id },
  });
  const peerRequirement = (await json<NormalizedSnapshot>(api, "get", `/v1/jobs/${secondId}/requirements`)).requirements[0]!;
  expect(peerRequirement.requirement_id).toBe(requirement.requirement_id);
  expect(peerRequirement.spans).toContainEqual(expect.objectContaining({ quote: second.description }));
  expect(app.external.calls.filter(call => call.body?.["operation"] === "requirements.extract")).toHaveLength(2);
  expect(app.external.calls.filter(call => call.body?.["operation"] === "requirements.match_catalog")).toHaveLength(1);
  expect(peerRequirement.normalized_demand.demand_fingerprint).toBe(requirement.normalized_demand.demand_fingerprint);
  for (const fit of [original, peer])
    expect(fit.score).toMatchObject({ score: 10, core_status: "met", score_range: { low: 10, high: 10 },
      assessments: [expect.objectContaining({ kind: "matched", priority: "unspecified" })] });
  await page.goto("/jobs");
  for (const posting of [first, second]) {
    const row = page.getByRole("row").filter({ has: page.getByRole("link", { name: posting.title, exact: true }) });
    await expect(row.getByRole("cell", { name: "10/10", exact: true })).toBeVisible();
  }

  // Wait for both deliveries while Discovery's final page is still held.
  // An edit after delivery exercises the Search's final Fit reconciliation.
  type Delivery = { jobId: string; status: string; postingRevision: number; generation: number };
  const deliveries = async () => (await json<{ sharedAssessments: Delivery[] }>(api, "get", `/v1/preparation/runs/${started.runId}`)).sharedAssessments;
  const revision = (await json<{ revision: number }>(api, "get", `/v1/jobs/${firstId}`)).revision;
  await expect.poll(deliveries).toEqual(expect.arrayContaining([
    expect.objectContaining({ jobId: firstId, status: "succeeded", postingRevision: revision, generation: 1 }),
    expect.objectContaining({ jobId: secondId, status: "succeeded", generation: 1 }),
  ]));
  const originalDeliveries = await deliveries();
  const edited = await json<{ revision: number }>(api, "patch", `/v1/jobs/${firstId}`, { expectedRevision: revision,
    description: "The current posting now requires separately reviewed incident-command ownership." });
  expect(edited.revision).toBeGreaterThan(revision);
  const requestsBeforeSettlement = app.external.calls.filter(call => call.path === "/model");
  finalPage.respond(indeedPage({ jobs: [], cursor: null, complete: true }));
  expect((await completed(api, started.runId)).result).toMatchObject({ status: "partial", acquisitionStatus: "completed", newJobs: 2,
    preparation: { assessedJobs: 1, failedJobs: 1, failures: [{ jobId: firstId, stage: "fit", code: "posting_source_changed" }] } });
  expect(app.external.calls.filter(call => call.path === "/model")).toEqual(requestsBeforeSettlement);
  expect(await deliveries()).toEqual(originalDeliveries.map(delivery =>
    delivery.jobId === firstId ? { ...delivery, status: "failed" } : delivery));
  const retained = await json<FitState>(api, "get", `/v1/jobs/${firstId}/fit`);
  expect(retained.requirements_current).toBe(false);
  expect(retained.score).toEqual(original.score);
  expect((await json<FitState>(api, "get", `/v1/jobs/${secondId}/fit`)).score).toEqual(peer.score);
  expect(app.external.calls.filter((call) => call.body?.["operation"] === "fit.qualification-batch")).toHaveLength(1);
  expect((await json<{ settings: { newJobLimit: number } }>(api, "get", "/v1/discovery/settings")).settings.newJobLimit).toBe(settings.settings.newJobLimit);
});

test("search assesses retained new jobs after every source fails and preserves the canonical failed acquisition", async ({ api, app }) => {
  const { library } = await createBaseline(api);
  const settings = await json<{ revision: number }>(api, "get", "/v1/discovery/settings");
  await json(api, "patch", "/v1/discovery/settings", { expectedRevision: settings.revision, boards: ["indeed"], hoursOld: 0, newJobLimit: 5, resultsPerSite: 5 });
  const started = await action(api, "discovery.search", { queries: ["Synthetic recovery engineer"], locations: ["Madrid"] });
  const posting = { job_key: "retained-after-source-failure", url: "https://www.indeed.com/viewjob?jk=retained-after-source-failure", title: "Synthetic Retained Engineer", company: "Synthetic Retained Company", description: "Maintain retained-job workflow recovery.", location: "Madrid" };
  const source = await app.external.next();
  expect(source.path).toBe("/jobstreaming/indeed");
  source.respond(indeedPage({ jobs: [posting], cursor: "unfinished-source", complete: false }));
  const failing = await boardPage(app);
  expect(failing.path).toBe("/jobstreaming/indeed");
  failing.respond({ error: "controlled_external_provider_unavailable" }, 401);
  await serveSearchAssessment(app, library, posting.description);
  const finished = await completed(api, started.runId);
  const outcome = finished["result"] as { jobIds: string[]; failures: { code: string }[] };
  expect(outcome).toMatchObject({ ok: false, status: "partial", acquisitionStatus: "failed", newJobs: 1, preparation: { status: "succeeded", assessedJobs: 1, failedJobs: 0, failures: [] } });
  expect(outcome.failures).toHaveLength(1);
  const recorded = await json<{ runs: { runId: string; status: string; failures: { code: string }[] }[] }>(api, "get", "/v1/discovery/runs");
  expect(recorded.runs.find((run) => run.runId === started.runId)).toMatchObject({ status: "failed", failures: outcome.failures });
  expect((await json<FitState>(api, "get", `/v1/jobs/${outcome.jobIds[0]}/fit`)).score.score).toBe(10);
  expect(app.external.calls.filter((call) => call.path === "/jobstreaming/indeed")).toHaveLength(2);
});
