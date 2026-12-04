import { action, completed, expect, json, modelCall, test } from "../harness/fixtures.js";
import { createBaseline, current, getResume, type Library, type Resume } from "./core-data.js";
import { indeedPage } from "./indeed-data.js";
import { qualificationBatchDecision } from "./qualification-data.js";
import { typedExtraction } from "./requirements-data.js";

test.use({ sourceRevision: "1ff35ec1048e3b47906c9c5c2c75d77a83ef94a2", cohortBoundaryDebugger: true });

for (const scenario of ["compose", "render", "render with changed source", "render after a Fit correction", "render followed by a manual PDF on the same revision"] as const) {
  test("Search recovers a committed predecessor " + scenario + " receipt before acknowledging it", async ({ api, app }) => {
    test.setTimeout(120_000);
    await createBaseline(api);
    // Use a built-in font that the historical renderer verifies on both macOS and Linux.
    const {template} = await json<{template: {templateId: string; activeVersion: {versionId: string}}}>(
      api, "post", "/v1/resume-templates", {displayName: "Historical serif résumé", theme: {fontFamily: "serif"}},
    );
    await json(api, "post", "/v1/resume-templates/default", {
      templateId: template.templateId, versionId: template.activeVersion.versionId, expectedRevision: 0,
    });
    const stage = scenario === "compose" ? "compose" : "render";
    const sourceChange = scenario === "render with changed source";
    const corrected = scenario === "render after a Fit correction";
    const secondRender = scenario === "render followed by a manual PDF on the same revision";
    const description = "The employer would prefer a Workflow Operations Certificate.";
    const posting = { job_key: "draft-receipt-recovery", title: "Synthetic systems engineer", company: "Synthetic employer",
      location: "Madrid", description };
    const pause = stage === "compose" ? "compose-receipt" : "render-receipt";
    await app.armCohortBoundaryPause(pause);
    const search = await action(api, "discovery.search", { queries: ["Synthetic systems engineer"], locations: ["Madrid"],
      boards: ["indeed"], resultsPerSite: 1, newJobLimit: 1, hoursOld: 0, prepareResumes: true, minFitScore: 7, allowBelowThreshold: true });
    (await app.external.next({ match: call => call.path === "/jobstreaming/indeed" }))
      .respond(indeedPage({ jobs: [posting], cursor: null, complete: true }));
    const extraction = await modelCall(app, "requirements.extract");
    extraction.reply(typedExtraction(extraction, { credentials: [{ text: description, credential: "Workflow Operations Certificate",
      priority: "nice_to_have", priorityText: description }] }));
    const fit = await modelCall(app, "fit.qualification-batch");
    fit.reply(qualificationBatchDecision(fit, () => ({ kind: "missing" })));
    await app.waitForCohortBoundaryPause(pause);
    type Run = { sharedAssessments: { jobId: string; postingRevision: number }[];
      steps: { stage: string; status: string; result: { resume_id?: string; revision_id?: string; artifact_id?: string; revision?: number; skip?: string }; errorCode?: string }[] };
    const history = () => json<Run>(api, "get", "/v1/preparation/runs/" + search.runId);
    const initial = await history();
    expect(initial.steps.find(step => step.stage === stage)?.status).toBe("running");
    const [{ jobId, postingRevision }] = initial.sharedAssessments as [{ jobId: string; postingRevision: number }];
    const drafts = () => json<{ resumes: Resume[] }>(api, "get", "/v1/resumes?jobId=" + jobId);
    const { resumes } = await drafts();
    expect(resumes).toHaveLength(1);
    const saved = resumes[0]!;
    expect(current(saved).renders).toHaveLength(stage === "render" ? 1 : 0);
    const pdf = (id: string) => api.get("/v1/resumes/" + saved.resume_id + "/export?format=pdf&artifact_id=" + id);
    const originalPdf = stage === "render" ? await (await pdf(current(saved).renders[0]!.artifact_id)).body() : undefined;
    if (originalPdf) expect(originalPdf.subarray(0, 5).toString()).toBe("%PDF-");
    if (secondRender) {
      const manual = (await json<{resume: Resume}>(api, "post", "/v1/resumes/" + saved.resume_id + "/render",
        {expected_version: saved.version})).resume;
      expect(manual.current_revision).toBe(saved.current_revision);
      expect(current(manual).renders).toHaveLength(2);
      expect(current(manual).renders[1]!.artifact_id).not.toBe(current(saved).renders[0]!.artifact_id);
    }
    const fitRevision = initial.steps.find(step => step.stage === "fit")!.result.revision!;
    if (corrected) await json(api, "post", "/v1/jobs/" + jobId + "/fit/correct", {
      expected_revision: fitRevision, score: 8, rationale: "The owner corrected the effective score before worker recovery.",
    });
    if (sourceChange || corrected) await app.armCohortBoundaryPause("render-inputs-frozen");
    async function checkInterruptedRecovery() {
      if (!sourceChange && !corrected) return;
      await app.waitForCohortBoundaryPause("render-inputs-frozen");
      try {
        expect((await history()).steps.find(step => step.stage === "fit")!.result.revision).toBe(fitRevision);
        if (sourceChange) await json(api, "patch", "/v1/jobs/" + jobId, { expectedRevision: postingRevision,
          description: "The employer now requires an independent certification in vendor selection." });
      } finally {
        await app.resumeCohortBoundary();
      }
    }
    // The restarted worker cannot send its readiness heartbeat while this debugger has it stopped.
    const [upgraded] = await Promise.all([app.upgradeSource(), checkInterruptedRecovery()]);
    expect(upgraded.current).not.toBe(upgraded.previous);

    const outcome = await completed(api, search.runId);
    const final = await history();
    const result = final.steps.find(step => step.stage === stage)!;
    const retained = await getResume(api, saved.resume_id);
    expect((await drafts()).resumes).toHaveLength(1);
    expect(retained.current_revision).toBe(saved.current_revision);
    expect(retained.revisions).toHaveLength(saved.revisions.length);
    expect(current(retained).render_attempts).toHaveLength(secondRender ? 2 : 1);
    expect(current(retained).renders).toHaveLength(secondRender ? 2 : 1);
    if (originalPdf) {
      expect(retained.version).toBe(saved.version + (secondRender ? 1 : 0));
      const originalId = current(saved).renders[0]!.artifact_id;
      expect(current(retained).renders[0]!.artifact_id).toBe(originalId);
      expect(await (await pdf(originalId)).body()).toEqual(originalPdf);
    }
    if (sourceChange) {
      expect(result).toMatchObject({ status: "failed", errorCode: "posting_source_changed" });
      expect(outcome.result).toMatchObject({ preparation: { readyResumes: 0 } });
    } else if (stage === "render") {
      const previousRevision = fitRevision + (corrected ? 1 : 0);
      const effectiveRevision = previousRevision + 1;
      expect(await json(api, "get", "/v1/jobs/" + jobId + "/fit")).toMatchObject({ current: true, score: {
        formula_version: "requirement-fit-v5-weighted", revision: effectiveRevision, recalculated_from_revision: previousRevision,
      } });
      expect(final.steps.find(step => step.stage === "fit")!.result.revision).toBe(effectiveRevision);
      expect(result).toMatchObject({ status: "skipped", result: { resume_id: saved.resume_id, revision_id: saved.current_revision,
        skip: "resume_already_rendered", artifact_id: current(saved).renders[0]!.artifact_id } });
      expect(outcome.result).toMatchObject({ preparation: { readyResumes: 1, failedJobs: 0 } });
    } else {
      expect(result).toMatchObject({ status: "succeeded", result: { resume_id: saved.resume_id, revision_id: saved.current_revision } });
      expect(outcome.result).toMatchObject({ preparation: { readyResumes: 1, failedJobs: 0 } });
    }
    if (scenario === "compose") {
      const firstPdf = current(retained).renders[0]!.artifact_id;
      const bytes = await (await pdf(firstPdf)).body();
      // A new Prepare may select fresh evidence. Resuming the interrupted Search could only finish its own revision.
      const prepare = await action(api, "preparation.run", {recipe: "prepare", scope: "selected", job_ids: [jobId],
        resume_mode: "tailored", allow_below_threshold: true});
      await completed(api, prepare.runId);
      const refreshed = await getResume(api, saved.resume_id);
      expect(refreshed.current_revision).not.toBe(saved.current_revision);
      expect(current(refreshed)).toMatchObject({achievement_selection: {selected_achievement_ids: [], provenance: null},
        selected_variants: [], renders: [expect.objectContaining({artifact_id: expect.any(String)})]});
      expect(await (await pdf(firstPdf)).body()).toEqual(bytes);
    }
    expect(app.external.calls.filter(call => call.path === "/model")).toHaveLength(2);
  });
}


test("Search resumes an uncommitted predecessor compose with a newer Profile wording", async ({api, app}) => {
  const {library} = await createBaseline(api);
  await app.armCohortBoundaryPause("compose-inputs-frozen");
  const description = "The employer would prefer a Workflow Operations Certificate.";
  const search = await action(api, "discovery.search", {queries: ["Systems engineer"], locations: ["Madrid"],
    boards: ["indeed"], resultsPerSite: 1, newJobLimit: 1, hoursOld: 0, prepareResumes: true, minFitScore: 7, allowBelowThreshold: true});
  (await app.external.next({match: call => call.path === "/jobstreaming/indeed"})).respond(indeedPage({jobs: [{
    job_key: "old-initial-compose", title: "Synthetic systems engineer", company: "Synthetic employer", location: "Madrid", description,
  }], cursor: null, complete: true}));
  const extraction = await modelCall(app, "requirements.extract");
  extraction.reply(typedExtraction(extraction, {credentials: [{text: description, credential: "Workflow Operations Certificate",
    priority: "nice_to_have", priorityText: description}]}));
  const fit = await modelCall(app, "fit.qualification-batch");
  fit.reply(qualificationBatchDecision(fit, () => ({kind: "missing"})));
  await app.waitForCohortBoundaryPause("compose-inputs-frozen");
  expect(await json(api, "get", "/v1/resumes")).toMatchObject({resumes: []});
  const achievement = library.roles[0]!.achievements[0]!;
  const proposed = await json<Library>(api, "post", "/v1/profile/wording", {expectedProfileVersion: library.profileVersion,
    achievementId: achievement.achievement_id, sourceRefs: achievement.source_refs, text: "Recorded synthetic changes before release."});
  const variant = proposed.variants.find(row => row.text === "Recorded synthetic changes before release.")!;
  const approved = await json<Library>(api, "post", "/v1/profile/wording/" + variant.variant_id + "/decision", {
    expectedProfileVersion: proposed.profileVersion, exactText: variant.text, expectedVariantRevision: variant.revision, decision: "approve"});
  await app.upgradeSource();
  const outcome = await completed(api, search.runId);
  expect(outcome.result).toMatchObject({preparation: {readyResumes: 1, failedJobs: 0}});
  const {resumes} = await json<{resumes: Resume[]}>(api, "get", "/v1/resumes");
  expect(resumes).toHaveLength(1);
  expect(current(resumes[0]!)).toMatchObject({profile_snapshot: {profile_revision: approved.profileVersion},
    renders: [{artifact_id: expect.any(String)}]});
  expect(app.external.calls.filter(row => row.path === "/model")).toHaveLength(2);
});
