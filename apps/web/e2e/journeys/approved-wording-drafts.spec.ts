import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { APIRequestContext } from "@playwright/test";
import { action, completed, terminal, modelCall, test, expect, json, workspaceHeaders } from "../harness/fixtures.js";
import { acceptBaseline, createBaseline, createPosting, current, getResume, type Library, type Resume } from "./core-data.js";

import { indeedPage } from "./indeed-data.js";
import { catalogMatching, typedExtraction } from "./requirements-data.js";
import { qualificationBatchDecision } from "./qualification-data.js";
import { serveSearchAssessment } from "./search-assessment-data.js";
import type { RequirementSnapshot } from "./reuse-data.js";

const wording = "/v1/profile/wording";
type Draft = Resume & { wording_refresh: { status: string; achievement_ids: string[] } | null };
async function approve(api: APIRequestContext, library: Library, text: string, index = 0, roleIndex = 0) {
  const achievement = library.roles[roleIndex]!.achievements[index]!;
  const proposed = await json<Library>(api, "post", wording, {
    expectedProfileVersion: library.profileVersion, achievementId: achievement.achievement_id,
    sourceRefs: achievement.source_refs, text,
  });
  const variant = proposed.variants.find((row) => row.text === text)!;
  return json<Library>(api, "post", wording + "/" + variant.variant_id + "/decision", {
    expectedProfileVersion: proposed.profileVersion, expectedVariantRevision: variant.revision,
    exactText: text, decision: "approve",
  });
}

function pin(resume: Resume) {
  const artifact = current(resume).renders.at(-1)!;
  return { resumeId: resume.resume_id, revisionId: resume.current_revision, artifactId: artifact.artifact_id, sha256: artifact.sha256! };
}

test("approved wording coalesces dependent drafts, preserves edited sections and freezes manual applications", async ({ api, app, page }) => {
  const { profile, library } = await createBaseline(api);
  // Each posting has a real, independent accepted PDF.
  const jobs = await Promise.all(["a", "b", "manual", "conflict", "disjoint"].map((id) => createPosting(api, "approved-wording-" + id)));
  const drafts = [];
  for (const job of jobs) drafts.push(await acceptBaseline(api, job.job_id, profile.profileVersion));
  const applied = drafts[2]!, edited = drafts[3]!, achievement = library.roles[0]!.achievements[0]!;
  const known = pin(applied), recorded = "/v1/jobs/" + jobs[2]!.job_id;
  const foreign = await api.post(recorded + "/outcomes", { data: { idempotencyKey: "foreign", kind: "applied_confirmation", submittedAttachment: pin(drafts[0]!) } });
  expect(foreign.status()).toBe(409);
  await page.goto(`/jobs/${jobs[2]!.job_id}?jobTab=application`);
  const submittedFile = page.getByLabel("Submitted résumé", { exact: true });
  await expect(submittedFile).toHaveValue("");
  await submittedFile.selectOption(known.artifactId);
  await page.getByRole("button", { name: "Record outcome", exact: true }).click();
  await expect(page.getByText("Outcome recorded", { exact: true })).toBeVisible();
  await page.locator("summary").filter({hasText: /^Submitted résumé$/}).click();
  await expect(page.getByText(known.sha256, { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Open submitted PDF" })).toHaveAttribute("href", "/artifacts/" + known.artifactId);
  expect(await json(api, "get", recorded + "/application")).toMatchObject({ application: { submittedAttachment: { status: "known", ...known } } });
  const { outcomes } = await json<{ outcomes: { outcomeId: string }[] }>(api, "get", recorded + "/outcomes");
  const correctionPath = recorded + "/outcomes/" + outcomes[0]!.outcomeId + "/corrections";
  let prior: string | null = null;
  for (const day of ["01", "02"]) {
    const { correction }: { correction: { correctionId: string } } = await json(api, "post", correctionPath, {
      action: "supersede", requestId: randomUUID(), reason: "Correct submitted date", expectedHeadId: prior,
      replacement: { kind: "applied_confirmation", occurredAt: "2026-03-" + day + "T12:00:00Z", note: "Corrected date" },
    }, await workspaceHeaders(api));
    prior = correction.correctionId;
    expect(await json(api, "get", recorded + "/application")).toMatchObject({
      application: { submittedAttachment: { status: "known", ...known } } });
  }
  const manual = structuredClone(current(edited).document);
  manual.experience[0]!.bullets[0]!.text = "A deliberately unresolved local draft edit.";
  const path = "/v1/resumes/" + edited.resume_id;
  const saved = await json<{ resume: Resume }>(api, "post", path + "/edit", { expected_version: edited.version, document: manual });
  const disjoint = drafts[4]!;
  const localDocument = structuredClone(current(disjoint).document);
  localDocument.experience[0]!.bullets[1]!.text = "Pending local wording outside the changed achievement.";
  localDocument.summary = "An unapproved summary saved in the editor.";
  const localPath = "/v1/resumes/" + disjoint.resume_id;
  await json(api, "post", localPath + "/edit", { expected_version: disjoint.version, document: localDocument });
  const text = "Documented recovery and implemented the durable workflow service.";
  await app.restartWorker(undefined, async () => {
    const first = await approve(api, library, "Documented recovery for the durable service.");
    await approve(api, first, text);
  });
  const refresh = async (id: string) => (await getResume(api, id)) as Draft;
  for (const draft of drafts.slice(0, 2)) {
    await expect.poll(async () => (await refresh(draft.resume_id)).wording_refresh?.status, { timeout: 60_000 }).toBe("current");
    const updated = await refresh(draft.resume_id);
    expect(updated.revisions).toHaveLength(draft.revisions.length + 1);
    expect(current(updated).selected_variants[0]).toMatchObject({ achievement_id: achievement.achievement_id, text });
    expect(updated.accepted_revision_id).toBe(draft.accepted_revision_id);
    const pdf = await api.get("/v1/resumes/" + draft.resume_id + "/export?format=pdf");
    expect(pdf.ok()).toBeTruthy();
    expect((await app.inspectPdf(await pdf.body())).text.replace(/\s+/g, " ")).toContain(text);
  }
  await expect.poll(async () => (await refresh(edited.resume_id)).wording_refresh, { timeout: 60_000 })
    .toMatchObject({ status: "conflict", achievement_ids: [achievement.achievement_id] });
  expect((await refresh(edited.resume_id)).current_revision).toBe(saved.resume.current_revision);
  await expect.poll(async () => (await refresh(disjoint.resume_id)).wording_refresh?.status, { timeout: 60_000 }).toBe("current");
  const refreshed = await refresh(disjoint.resume_id);
  const localHead = current(refreshed) as ReturnType<typeof current> & { edit_draft: { verified_revision_id: string } };
  expect(localHead.document.experience[0]!.bullets[0]!.text).toBe(text);
  expect(localHead.document.experience[0]!.bullets[1]!.text).toBe(localDocument.experience[0]!.bullets[1]!.text);
  expect(localHead.document.summary).toBe(localDocument.summary);
  expect(localHead.mechanical.status).toBe("invalid");
  expect(localHead.renders).toHaveLength(0);
  const cleanPdf = await api.get(localPath + "/export?format=pdf&revision_id=" + localHead.edit_draft.verified_revision_id);
  expect(cleanPdf.ok()).toBeTruthy();
  await page.goto(`/jobs/${jobs[4]!.job_id}?jobTab=resume`);
  const downloading = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download verified draft PDF" }).click();
  const file = await downloading;
  const downloaded = await readFile((await file.path())!);
  expect(createHash("sha256").update(downloaded).digest("hex")).toBe(createHash("sha256").update(await cleanPdf.body()).digest("hex"));
  const printed = (await app.inspectPdf(downloaded)).text.replace(/\s+/g, " ");
  expect(printed).toContain(text);
  expect(printed).not.toContain(localDocument.summary);
  expect(printed).not.toContain(localDocument.experience[0]!.bullets[1]!.text);
  expect(refreshed.accepted_revision_id).toBe(disjoint.accepted_revision_id);
  const frozen = await refresh(applied.resume_id);
  expect(frozen.wording_refresh).toBeNull();
  expect(frozen.current_revision).toBe(known.revisionId);
  const original = await api.get("/v1/resumes/" + known.resumeId + "/export?format=pdf&artifact_id=" + known.artifactId);
  expect(createHash("sha256").update(await original.body()).digest("hex")).toBe(known.sha256);
  expect(app.external.calls.filter((call) => call.path === "/model")).toHaveLength(0);
});

test.describe("wording publication race", () => {
  test.use({ cohortBoundaryDebugger: true });
  test("approved wording cannot publish while verified vacancy sources conflict", async ({ api, app }) => {
    const { profile, library } = await createBaseline(api);
    const first = await createPosting(api, "wording-before-source-conflict");
    const competing = await json<typeof first>(api, "post", "/v1/jobs/capture", {
      url: "https://example.com/jobs/independent-saved-posting",
      title: "Synthetic Reliability Engineer", company: "Synthetic Hiring Company",
      description: "Design a distributed monitoring platform.", location: "Remote",
    });
    async function verifyPosting(job: typeof first, id: number) {
      const url = "https://job-boards.greenhouse.io/synthetic-wording/jobs/" + id;
      const record = "https://boards-api.greenhouse.io/v1/boards/synthetic-wording/jobs/" + id;
      const attached = json(api, "post", "/v1/jobs/" + job.job_id + "/employer-postings", { expectedRevision: job.revision, url });
      const call = await app.external.next({ match: request => request.path === "/posting-page" });
      expect(call.body).toEqual({ url: record });
      call.respond({ finalUrl: record, statusCode: 200, html: JSON.stringify({ id, internal_job_id: 14001, requisition_id: "SYNTHETIC-REQ" }) });
      await attached;
    }
    await verifyPosting(first, 14011);
    const jobPath = "/v1/jobs/" + first.job_id;
    const before = await json<{ source_hash: string }>(api, "get", jobPath);
    const draft = await acceptBaseline(api, first.job_id, profile.profileVersion);
    const original = pin(draft);
    await app.armCohortBoundaryPause("wording-before-publication");
    await approve(api, library, "Documented the recovery workflow for the durable service.");
    await app.waitForCohortBoundaryPause("wording-before-publication");
    try {
      await verifyPosting(competing, 14012);
      expect(await json(api, "get", jobPath)).toMatchObject({
        source_hash: before.source_hash, revision: first.revision, vacancy_source_conflict: true,
      });
    } finally {
      await app.resumeCohortBoundary();
    }
    await expect.poll(async () => ((await getResume(api, draft.resume_id)) as Draft).wording_refresh)
      .toMatchObject({ status: "failed", failure_code: "posting_assessment_inadmissible" });
    const retained = await getResume(api, draft.resume_id);
    expect(pin(retained)).toEqual(original);
    expect(retained.revisions).toHaveLength(draft.revisions.length);
    const file = await api.get("/v1/resumes/" + original.resumeId + "/export?format=pdf&accepted=true");
    expect(createHash("sha256").update(await file.body()).digest("hex")).toBe(original.sha256);
  });

  test("approved wording cannot publish over a manual application recorded during PDF rendering", async ({ api, app, page }) => {
    const { profile, library } = await createBaseline(api);
    const job = await createPosting(api, "wording-render-race");
    const draft = await acceptBaseline(api, job.job_id, profile.profileVersion);
    const original = pin(draft);
    await app.armCohortBoundaryPause("wording-before-publication");
    await approve(api, library, "Kept a documented recovery process for the durable service.");
    await app.waitForCohortBoundaryPause("wording-before-publication");
    try {
      await json(api, "post", "/v1/jobs/" + job.job_id + "/outcomes", { kind: "applied_confirmation", idempotencyKey: "external-unknown" });
    } finally {
      await app.resumeCohortBoundary();
    }
    await expect.poll(async () => ((await getResume(api, draft.resume_id)) as Draft).wording_refresh?.status).toBe("frozen");
    const retained = await getResume(api, draft.resume_id);
    expect(pin(retained)).toEqual(original);
    const file = await api.get("/v1/resumes/" + draft.resume_id + "/export?format=pdf&accepted=true");
    expect(createHash("sha256").update(await file.body()).digest("hex")).toBe(original.sha256);
    expect(await json(api, "get", "/v1/jobs/" + job.job_id + "/application")).toMatchObject({ application: { submittedAttachment: { status: "unknown" } } });
    await page.goto(`/jobs/${job.job_id}?jobTab=application`);
    await expect(page.getByText("Submitted attachment unknown.", { exact: true })).toBeVisible();
    expect(app.external.sends).toHaveLength(0);
  });
});

test("approved wording PDFs retain their explicit job template when the default changes", async ({ api }) => {
  const { profile } = await createBaseline(api);
  const automaticJob = await createPosting(api, "default-template");
  const pinnedJob = await createPosting(api, "pinned-template");
  const automatic = await acceptBaseline(api, automaticJob.job_id, profile.profileVersion);
  const { resume: pinnedDraft } = await json<{ resume: Resume }>(api, "post", "/v1/resumes", {
    job_id: pinnedJob.job_id, expected_profile_revision: profile.profileVersion, mode: "baseline_copy",
    template_id: "built_in:modern-html", template_version: "built_in:modern-html:v1",
  });
  const path = "/v1/resumes/" + pinnedDraft.resume_id;
  const { resume: pinned } = await json<{ resume: Resume }>(api, "post", path + "/render", { expected_version: pinnedDraft.version });
  const original = pin(pinned);
  const second = await json<{ template: { templateId: string; activeVersion: { versionId: string } } }>(api, "post",
    "/v1/resume-templates", { displayName: "Compact page", theme: { fontScale: 0.96 } });
  await json(api, "post", "/v1/resume-templates/default", { templateId: second.template.templateId,
    versionId: second.template.activeVersion.versionId, expectedRevision: 0 });
  expect(await json(api, "get", "/v1/resumes/" + automatic.resume_id)).toMatchObject({
    resume: { composition_freshness: { current: false, stale_reasons: ["template_changed"] } } });
  expect(await json(api, "get", path)).toMatchObject({ resume: { composition_freshness: { current: true }, current_revision: original.revisionId } });
  const bytes = await api.get(path + "/export?format=pdf&artifact_id=" + original.artifactId);
  expect(createHash("sha256").update(await bytes.body()).digest("hex")).toBe(original.sha256);
});

test.describe("upgrading existing approved wording", () => {
  test.use({ sourceRevision: "34a953268a20a8c1e01a1897a166d9647b3d0ac2" });
  test("a search removes a recovered wording failure while another posting still needs assessment", async ({ api, app, page }) => {
    const { library } = await createBaseline(api);
    const wording = "Documented recovery for the durable service.";
    const historical = await approve(api, library, wording);
    await app.upgradeSource();
    const search = await action(api, "discovery.search", { boards: ["indeed"], hoursOld: 0, newJobLimit: 2,
      queries: ["Synthetic engineer", "Synthetic manager"], locations: ["Madrid"], prepareResumes: true });
    const posting = { job_key: "recover-search-wording", title: "Synthetic Engineer", company: "Synthetic employer",
      location: "Madrid", description: "Maintain recoverable workflows." };
    const board = () => app.external.next({ match: call => call.path === "/jobstreaming/indeed" });
    (await board()).respond(indeedPage({ jobs: [posting], cursor: null, complete: true }));
    const peerBoard = await board();
    await serveSearchAssessment(app, historical, posting.description);
    const historyUrl = "/v1/preparation/runs/" + search.runId;
    const history = () => json<{wordingChoiceDrafts: {jobId: string; status: string}[]; steps: {stage: string; errorCode: string | null}[]}>(api, "get", historyUrl);
    await expect.poll(async () => (await history()).wordingChoiceDrafts[0]?.status).toBe("waiting");
    const {jobId} = (await history()).wordingChoiceDrafts[0]!;
    await page.goto("/jobs/" + jobId);
    const progress = page.getByRole("region", {name: "Job search progress", exact: true});
    await expect(progress.getByText("1 awaiting a wording choice", {exact: true})).toBeVisible();
    await page.goto("/profile?section=experience");
    await page.getByRole("article", {name: "Saved wording", exact: true}).filter({hasText: wording})
      .getByRole("button", {name: "Use as current wording", exact: true}).click();
    await expect.poll(async () => (await history()).wordingChoiceDrafts[0]?.status).toBe("succeeded");
    await page.goto("/jobs");
    await expect(progress.getByText("1 résumé ready", {exact: true})).toBeVisible();
    await expect(progress.getByText(/^\d+ failed$/)).toHaveCount(0);

    const other = { ...posting, job_key: "unresolved-search-fit", title: "Synthetic Manager", description: "Manage release approvals." };
    peerBoard.respond(indeedPage({ jobs: [other], cursor: null, complete: true }));
    await serveSearchAssessment(app, historical, other.description, {invalidEvidence: true});
    await completed(api, search.runId);
    await page.reload();
    await expect(progress.getByText("1 failed", {exact: true})).toBeVisible();
    await expect(progress.getByText("1 résumé ready", {exact: true})).toBeVisible();
    expect((await history()).steps).toContainEqual(expect.objectContaining({ stage: "compose", errorCode: "wording_choice_required" }));
    const outcome = await json(api, "get", historyUrl + "?view=search-progress");
    expect(outcome).toMatchObject({ currentPreparation: { readyResumes: 1, failedJobs: 1, failures: [
      { jobId: expect.not.stringMatching(jobId), stage: "fit" },
    ] } });
  });

  test("four wording choices and a stopped résumé remain distinct as the search recovers", async ({api, app, page}) => {
    const {library} = await createBaseline(api);
    const wording = "Documented recovery for the durable service.";
    const historical = await approve(api, library, wording);
    await app.upgradeSource();
    const descriptions = ["Maintain recovery procedures.", "Develop workflow monitoring.", "Document incident handling.",
      "Design service health checks.", "Improve release coordination."];
    const search = await action(api, "discovery.search", {boards: ["indeed"], hoursOld: 0, newJobLimit: 5,
      queries: descriptions.map((_, i) => "Synthetic engineer " + i), locations: ["Madrid"], prepareResumes: true});
    const historyUrl = "/v1/preparation/runs/" + search.runId;
    type History = {wordingChoiceDrafts: {jobId: string; status: string; artifactId: string | null}[]};
    const history = () => json<History>(api, "get", historyUrl);
    const board = () => app.external.next({match: call => call.path === "/jobstreaming/indeed"});
    let request = await board();
    for (const [i, description] of descriptions.entries()) {
      const last = i === descriptions.length - 1;
      request.respond(indeedPage({jobs: [{job_key: "wording-summary-" + i, company: "Synthetic company " + i,
        title: "Synthetic engineer " + i, location: "Madrid", description}], complete: true, cursor: null}));
      if (!last) request = await board();
      await serveSearchAssessment(app, historical, description, {achievementCount: last ? 2 : 1});
      if (last) {
        const selection = await modelCall(app, "resumes.select_achievements");
        selection.reply({decisions: []});
      } else {
        await expect.poll(async () => (await history()).wordingChoiceDrafts.filter(row => row.status === "waiting").length).toBe(i + 1);
      }
    }
    const original = await completed(api, search.runId);
    expect(original.result).toMatchObject({preparation: {assessedJobs: 5, failedJobs: 5, readyResumes: 0,
      failures: expect.arrayContaining([expect.objectContaining({stage: "compose", code: "resume_selection_invalid"})])}});
    await page.goto("/jobs");
    const progress = page.getByRole("region", {name: "Job search progress", exact: true});
    await expect(progress.getByText("5 of 5 jobs assessed")).toBeVisible();
    await expect(progress.getByText("4 awaiting a wording choice", {exact: true})).toBeVisible();
    await expect(progress.getByText("1 résumé stopped", {exact: true})).toBeVisible();
    await progress.locator("summary").filter({hasText: "Search details"}).click();
    const failures = progress.getByRole("list", {name: "Recorded preparation failures"});
    await expect(failures.getByRole("listitem")).toHaveCount(1);
    await expect(failures).toContainText("resume_selection_invalid");

    const recheckedJob = (await history()).wordingChoiceDrafts[0]!.jobId;
    const fitPath = "/v1/jobs/" + recheckedJob + "/fit";
    const fit = await json<{score: {revision: number}}>(api, "get", fitPath);
    await json(api, "post", fitPath + "/correct", {expected_revision: fit.score.revision, score: 9,
      rationale: "The owner corrected the score and kept this job eligible for a draft."});
    const before = await json<{currentPreparation: {failedJobs: number}; resumeProgress: Record<string, string>}>(api, "get", historyUrl + "?view=search-progress");
    expect(before.currentPreparation.failedJobs).toBe(1);
    expect(Object.values(before.resumeProgress)).toEqual(Array(4).fill("awaiting_wording"));
    await progress.getByRole("button", {name: "Dismiss last search result"}).click();
    await expect(progress.getByText("5 of 5 jobs assessed · 4 awaiting a wording choice · 1 résumé stopped", {exact: true})).toBeVisible();
    await progress.getByRole("button", {name: "Show last search result"}).click();

    const chooser = await page.context().newPage();
    await chooser.goto("/profile?section=experience");
    await chooser.getByRole("article", {name: "Saved wording", exact: true}).filter({hasText: wording})
      .getByRole("button", {name: "Use as current wording", exact: true}).click();
    await expect.poll(async () => (await history()).wordingChoiceDrafts.filter(row => row.status === "succeeded" && row.artifactId).length,
      {timeout: 60_000}).toBe(4);
    await expect(progress.getByText("4 résumés ready", {exact: true})).toBeVisible();
    await expect(progress.getByText(/awaiting a wording choice/)).toHaveCount(0);
    await expect(progress.getByText("1 résumé stopped", {exact: true})).toBeVisible();
    await expect(failures.getByRole("listitem")).toHaveCount(1);
    expect(await json(api, "get", historyUrl + "?view=search-progress")).toMatchObject({
      currentPreparation: {assessedJobs: 5, readyResumes: 4, failedJobs: 1, failures: [
        {stage: "compose", code: "resume_selection_invalid"},
      ]},
    });
    await chooser.close();
  });

  for (const change of ["application", "separate draft", "cancelled continuation", "failed continuation"] as const) {
    test("an open search summary observes a wording wait stopped by " + change, async ({api, app, page}) => {
      const {library} = await createBaseline(api);
      const wording = "Documented recovery for the durable service.";
      const historical = await approve(api, library, wording);
      await app.upgradeSource();
      const search = await action(api, "discovery.search", {boards: ["indeed"], queries: ["Synthetic engineer"], locations: ["Madrid"],
        hoursOld: 0, newJobLimit: 1, prepareResumes: true});
      const description = "Maintain recoverable workflows.";
      (await app.external.next({match: call => call.path === "/jobstreaming/indeed"})).respond(indeedPage({jobs: [{
        job_key: "wording-authority", company: "Synthetic company", title: "Synthetic engineer", location: "Madrid", description,
      }], complete: true, cursor: null}));
      await serveSearchAssessment(app, historical, description);
      const found = await completed(api, search.runId);
      const job = (found.result as {newJobIds: string[]}).newJobIds[0]!;
      const historyUrl = "/v1/preparation/runs/" + search.runId;
      const wait = async () => (await json<{wordingChoiceDrafts: {status: string; actionRunId: string; reason: string | null}[]}>(api, "get", historyUrl)).wordingChoiceDrafts[0]!;
      await page.goto("/jobs");
      const progress = page.getByRole("region", {name: "Job search progress", exact: true});
      await expect(progress.getByText("1 awaiting a wording choice")).toBeVisible();
      if (change === "application") {
        await json(api, "post", "/v1/jobs/" + job + "/outcomes", {kind: "applied_confirmation", idempotencyKey: "outside-application"});
      } else {
        const chooser = await page.context().newPage();
        await chooser.goto("/profile?section=experience");
        await app.restartWorker(undefined, async () => {
          await chooser.getByRole("article", {name: "Saved wording", exact: true}).filter({hasText: wording})
            .getByRole("button", {name: "Use as current wording", exact: true}).click();
          await expect(progress.getByText("1 résumé in progress", {exact: true})).toBeVisible();
          if (change === "separate draft") {
            const profile = await json<Library>(api, "get", "/v1/profile/wording");
            await acceptBaseline(api, job, profile.profileVersion);
            await expect(progress.getByText("1 résumé stopped", {exact: true})).toBeVisible();
          } else if (change === "cancelled continuation") {
            await json(api, "post", "/v1/action-runs/" + (await wait()).actionRunId + "/cancel", {});
          } else {
            await app.failRendering();
          }
        });
        await chooser.close();
        await expect.poll(async () => (await wait()).status, {timeout: 30_000}).toBe(
          change === "separate draft" ? "superseded" : change === "cancelled continuation" ? "cancelled" : "failed");
      }
      await expect(progress.getByText("1 résumé stopped", {exact: true})).toBeVisible();
      await expect(progress.getByText(/awaiting a wording choice|résumé in progress/)).toHaveCount(0);
      const reason = change === "application" ? "application_submission_frozen" : (await wait()).reason;
      expect(reason).toBeTruthy();
      await progress.locator("summary").filter({hasText: "Search details"}).click();
      await expect(progress.getByRole("list", {name: "Recorded preparation failures"})).toContainText(reason!);
      expect(await json(api, "get", historyUrl + "?view=search-progress")).toMatchObject({
        currentPreparation: {assessedJobs: 1, failedJobs: 1, failures: [{jobId: job, stage: "compose", code: reason}]},
        resumeProgress: {},
      });
    });
  }

  test("choosing only job-relevant historical wordings completes the original eligible first draft after restart", async ({ api, app, page }) => {
    const { library } = await createBaseline(api);
    const alternatives = ["Documented recovery for the durable service.", "Assigned review owners for operational changes."];
    let historical = library;
    for (const [index, phrase] of alternatives.entries()) historical = await approve(api, historical, phrase, index);
    const unrelated = "Maintained a versioned import tool and documented its recovery record.";
    historical = await approve(api, historical, unrelated, 0, 1);
    const ids = historical.roles[0]!.achievements.map(a => a.achievement_id).sort();
    await app.upgradeSource();
    const settings = await json<{revision: number}>(api, "get", "/v1/settings");
    await json(api, "patch", "/v1/settings", { expectedRevision: settings.revision, minFitScore: 9 });
    const operations = [{localId: "recovery", text: "Maintain recoverable workflows."}, {localId: "ownership", text: "Document ownership of changes."}];
    const posting = {job_key: "waiting-on-two-approvals", title: "Synthetic systems engineer", company: "Synthetic employer",
      location: "Madrid", description: operations.map(row => row.text).join(" ")};
    const search = await action(api, "discovery.search", {queries: ["Systems engineer"], locations: ["Madrid"], boards: ["indeed"],
      newJobLimit: 1, resultsPerSite: 1, hoursOld: 0, prepareResumes: false});
    (await app.external.next({match: call => call.path === "/jobstreaming/indeed"})).respond(indeedPage({jobs: [posting], cursor: null, complete: true}));
    const extraction = await modelCall(app, "requirements.extract");
    extraction.reply(typedExtraction(extraction, {requirements: operations}));
    const matching = await modelCall(app, "requirements.match_catalog");
    matching.reply(catalogMatching(matching, {recovery: {verdict: "new"}, ownership: {verdict: "new"}}));
    const qualification = await modelCall(app, "fit.qualification-batch");
    const {jobs} = await json<{jobs: {job_id: string}[]}>(api, "get", "/v1/jobs");
    const requirements = await json<RequirementSnapshot>(api, "get", "/v1/jobs/" + jobs[0]!.job_id + "/requirements");
    qualification.reply(qualificationBatchDecision(qualification, binding => {
      const local = requirements.requirements.find(row => row.requirement_id === binding.requirement_id)!.local_id;
      const selected = historical.roles[0]!.achievements[operations.findIndex(row => row.localId === local)]!;
      return {achievementIds: [selected.achievement_id], evidenceSourceIds: ["evidence:" + selected.source_refs[0]!.source_id]};
    }));
    const found = await completed(api, search.runId);
    const [job] = (found.result as {newJobIds: string[]}).newJobIds;
    type Wait = {status: string; achievementIds: string[]; actionRunId: string | null; artifactId: string | null};
    const history = (id: string) => json<{wordingChoiceDrafts: Wait[]; steps: {stage: string; errorCode: string | null}[]}>(api, "get", "/v1/preparation/runs/" + id);
    expect((await history(search.runId)).wordingChoiceDrafts).toEqual([]);
    const path = "/v1/jobs/" + job + "/fit";
    const fit = await json<{score: {revision: number}}>(api, "get", path);
    const corrected = await json<{score: {revision: number}}>(api, "post", path + "/correct", {expected_revision: fit.score.revision,
      score: 8, rationale: "The owner chose eight for this job and accepted assessment."});
    const paid = app.external.calls.filter(call => call.path === "/model").length;
    const run = await action(api, "preparation.run", {recipe: "prepare", scope: "selected", job_ids: [job], resume_mode: "tailored", min_fit_score: 7});
    await terminal(api, run.runId);
    const held = await history(run.runId);
    expect(held.steps.find(step => step.stage === "compose")).toMatchObject({status: "failed", errorCode: "wording_choice_required"});
    expect(held.wordingChoiceDrafts).toMatchObject([{status: "waiting", achievementIds: ids, actionRunId: null}]);
    const stricter = await action(api, "preparation.run", {recipe: "prepare", scope: "selected", job_ids: [job], resume_mode: "tailored", min_fit_score: 8});
    await terminal(api, stricter.runId);
    expect((await history(stricter.runId)).wordingChoiceDrafts).toMatchObject([{status: "waiting", achievementIds: ids}]);
    const withdraw = await action(api, "preparation.run", {recipe: "prepare", scope: "selected", job_ids: [job], resume_mode: "tailored", min_fit_score: 6});
    await terminal(api, withdraw.runId);
    expect((await history(withdraw.runId)).wordingChoiceDrafts).toMatchObject([{status: "waiting", achievementIds: ids}]);
    const drafts = () => json<{resumes: Resume[]}>(api, "get", "/v1/resumes?jobId=" + job);
    expect((await drafts()).resumes).toHaveLength(0);
    await page.goto("/profile?section=experience");
    async function choose(phrase: string) {
      await page.getByRole("article", {name: "Saved wording", exact: true}).filter({hasText: phrase})
        .getByRole("button", {name: "Use as current wording", exact: true}).click();
      await expect(page.getByRole("article", {name: "Current wording", exact: true}).filter({hasText: phrase})).toBeVisible();
    }
    await choose(alternatives[0]!);
    expect((await history(run.runId)).wordingChoiceDrafts).toMatchObject([{status: "waiting", actionRunId: null}]);
    const latest = await json<{score: {revision: number}}>(api, "post", path + "/correct", {expected_revision: corrected.score.revision,
      score: 7, rationale: "Only the original, lower cutoff is still satisfied."});
    await app.restartWorker(undefined, async () => {
      await choose(alternatives[1]!);
      const waiting = (await history(withdraw.runId)).wordingChoiceDrafts[0]!;
      expect(waiting.status).toBe("queued");
      await json(api, "post", "/v1/action-runs/" + waiting.actionRunId + "/cancel", {});
      expect((await history(run.runId)).wordingChoiceDrafts).toMatchObject([{status: "queued"}]);
      expect((await drafts()).resumes).toHaveLength(0);
    });
    await expect.poll(async () => (await history(withdraw.runId)).wordingChoiceDrafts[0]?.status).toBe("cancelled");
    expect((await history(stricter.runId)).wordingChoiceDrafts).toMatchObject([{status: "superseded", reason: "fit_not_current", actionRunId: null}]);
    await expect.poll(async () => (await history(run.runId)).wordingChoiceDrafts[0]?.status).toBe("succeeded");
    const final = await history(run.runId);
    expect(final.steps).toEqual(held.steps);
    expect((await completed(api, final.wordingChoiceDrafts[0]!.actionRunId!)).action).toBe("preparation.resume_after_wording_choice");
    const {resumes} = await drafts();
    expect(resumes).toHaveLength(1);
    const prepared = current(resumes[0]!);
    expect(prepared).toMatchObject({draft_fit_binding: {minimum: 7, revision: latest.score.revision}, renders: [{artifact_id: final.wordingChoiceDrafts[0]!.artifactId}]});
    const pdf = await api.get("/v1/resumes/" + resumes[0]!.resume_id + "/export?format=pdf&artifact_id=" + final.wordingChoiceDrafts[0]!.artifactId);
    expect(pdf.ok()).toBe(true);
    const text = (await app.inspectPdf(await pdf.body())).text.replace(/\s+/g, " ");
    for (const phrase of alternatives) expect(text).toContain(phrase);
    expect(text).not.toContain(unrelated);
    expect(prepared.selected_variants.map(row => row.achievement_id).sort()).toEqual(ids);
    await app.restartWorker();
    expect((await drafts()).resumes).toEqual(resumes);
    expect((await history(run.runId)).wordingChoiceDrafts).toEqual(final.wordingChoiceDrafts);
    expect(app.external.calls.filter(call => call.path === "/model")).toHaveLength(paid);
  });

  test("approved wording from previous releases remains available for an explicit current choice in Profile", async ({ api, app, page }) => {
    const { profile, library } = await createBaseline(api);
    // Use a built-in font that the historical renderer verifies on macOS and Linux.
    const { template } = await json<{ template: { templateId: string; activeVersion: { versionId: string } } }>(
      api, "post", "/v1/resume-templates", { displayName: "Historical serif résumé", theme: { fontFamily: "serif" } },
    );
    await json(api, "post", "/v1/resume-templates/default", {
      templateId: template.templateId, versionId: template.activeVersion.versionId, expectedRevision: 0,
    });
    const oldJob = await createPosting(api, "predecessor-wording");
    const oldResume = await acceptBaseline(api, oldJob.job_id, profile.profileVersion);
    const oldFile = pin(oldResume);
    const oldUrl = "/v1/resumes/" + oldFile.resumeId + "/export?format=pdf&accepted=true";
    const oldBytes = await (await api.get(oldUrl)).body();
    expect(createHash("sha256").update(oldBytes).digest("hex")).toBe(oldFile.sha256);
    const alternative = "Documented the recovery process for an implemented workflow service.";
    const second = await approve(api, library, alternative);
    const original = await approve(api, second, "Implemented the durable workflow service and wrote its recovery procedure.");
    const achievement = original.roles[0]!.achievements[0]!;
    const saved = original.variants.filter(variant => variant.achievement_id === achievement.achievement_id);
    const chosen = saved.find(variant => variant.text === alternative)!;
    expect(saved).toHaveLength(3);
    expect(saved.every(variant => variant.status === "approved" && variant.approval_id)).toBe(true);
    // Previous releases could also render one alternative while this exact Profile was ambiguous.
    const ambiguousJob = await createPosting(api, "predecessor-ambiguous-draft");
    const ambiguousResume = await acceptBaseline(api, ambiguousJob.job_id, original.profileVersion);
    await app.upgradeSource();
    const upgraded = await json<Library>(api, "get", wording);
    expect(upgraded.roles[0]!.achievements[0]).toMatchObject({
      achievement_id: achievement.achievement_id, current_wording: { status: "choice_required", approval_id: null, variant_id: null },
    });
    expect(upgraded.variants).toEqual(original.variants);
    expect(await json(api, "get", "/v1/resumes/" + ambiguousResume.resume_id)).toMatchObject({
      resume: { composition_freshness: { current: false, stale_reasons: expect.arrayContaining(["profile_changed"]) } },
    });
    const newJob = await createPosting(api, "after-legacy-wording-choice");
    const blocked = await api.post("/v1/resumes", { data: {
      job_id: newJob.job_id, expected_profile_revision: upgraded.profileVersion, mode: "baseline_copy",
    } });
    expect(blocked.status()).toBe(422);
    expect(await blocked.json()).toMatchObject({ error: {
      code: "wording_choice_required", details: { achievement_id: achievement.achievement_id },
    } });
    await page.goto("/profile?section=experience");
    await expect(page.getByText("Choose which approved wording to use in résumés for this achievement.", { exact: true })).toBeVisible();
    const card = page.getByRole("article", { name: "Saved wording", exact: true }).filter({ hasText: alternative });
    await card.getByRole("button", { name: "Use as current wording", exact: true }).click();
    await expect(page.getByRole("article", { name: "Current wording", exact: true }).filter({ hasText: alternative })).toBeVisible();
    const result = await json<Library>(api, "get", wording);
    expect(result.roles[0]!.achievements[0]).toMatchObject({ current_wording: {
      status: "current", variant_id: chosen.variant_id, approval_id: chosen.approval_id,
    } });
    expect(result.variants).toEqual(original.variants);
    const refreshed = await acceptBaseline(api, newJob.job_id, result.profileVersion);
    expect(current(refreshed).selected_variants[0]).toMatchObject({
      variant_id: chosen.variant_id, approval_id: chosen.approval_id, revision: chosen.revision, source_refs: chosen.source_refs, text: alternative,
    });
    const newBytes = await (await api.get("/v1/resumes/" + refreshed.resume_id + "/export?format=pdf&accepted=true")).body();
    expect((await app.inspectPdf(newBytes)).text.replace(/\s+/g, " ")).toContain(alternative);
    expect(await (await api.get(oldUrl)).body()).toEqual(oldBytes);
    expect(app.external.calls.filter(call => call.path === "/model")).toHaveLength(0);
  });
});
