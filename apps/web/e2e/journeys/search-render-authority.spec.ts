import { action, completed, expect, json, modelCall, terminal, test, type ExternalCall } from "../harness/fixtures.js";
import { acceptBaseline, createBaseline, current, getResume, type Resume } from "./core-data.js";
import { indeedPage } from "./indeed-data.js";
import { qualificationBatchDecision } from "./qualification-data.js";
import { typedExtraction } from "./requirements-data.js";

const posting = { job_key: "render-authority", title: "Synthetic systems engineer", company: "Synthetic employer",
  location: "Madrid", description: "The employer would prefer a Workflow Operations Certificate." };

function answerAssessment(call: ExternalCall) {
  if (call.body["operation"] === "requirements.extract") {
    call.reply(typedExtraction(call, { credentials: [{ text: posting.description, credential: "Workflow Operations Certificate",
      priority: "nice_to_have", priorityText: posting.description }] }));
  } else {
    expect(call.body["operation"]).toBe("fit.qualification-batch");
    call.reply(qualificationBatchDecision(call, () => ({ kind: "missing" })));
  }
}

test.describe("Search rendering authority", () => {
  test.use({ cohortBoundaryDebugger: true });
  for (const race of ["verified alias after automatic compose", "verified alias on a manual revision", "verified alias with different role evidence", "corrected Fit on a manual revision"] as const) {
    test("Search prevents PDF publication after " + race, async ({ api, app }) => {
      const { profile } = await createBaseline(api);
      const changedRoleEvidence = race === "verified alias with different role evidence";
      async function search(prepareResumes: boolean) {
        const run = await action(api, "discovery.search", { queries: [posting.title], locations: ["Madrid"], boards: ["indeed"],
          newJobLimit: 1, resultsPerSite: 1, hoursOld: 0, prepareResumes, minFitScore: 7,
          allowBelowThreshold: race.startsWith("verified alias") });
        (await app.external.next({ match: call => call.path === "/jobstreaming/indeed" }))
          .respond(indeedPage({ jobs: [posting], cursor: null, complete: true }));
        return run.runId;
      }
      const initial = await search(false);
      answerAssessment(await modelCall(app, "requirements.extract"));
      answerAssessment(await modelCall(app, "fit.qualification-batch"));
      const [job] = ((await completed(api, initial)).result as { newJobIds: string[] }).newJobIds;
      const jobPath = "/v1/jobs/" + job;
      const originalSource = await json<{ job_id: string; revision: number; source_hash: string }>(api, "get", jobPath);
      const fit = await json<{ score: { revision: number } }>(api, "get", jobPath + "/fit");
      const correct = (expected_revision: number, score: number) => json<typeof fit>(api, "post", jobPath + "/fit/correct",
        { expected_revision, score, rationale: "Explicit synthetic owner correction for this opening." });
      const qualified = await correct(fit.score.revision, 8);
      let historical: { url: string; bytes: Buffer; resumeId: string } | undefined;
      if (race.endsWith("manual revision")) {
        const prior = await acceptBaseline(api, job!, profile.profileVersion);
        const url = "/v1/resumes/" + prior.resume_id + "/export?format=pdf&accepted=true";
        historical = { url, bytes: await (await api.get(url)).body(), resumeId: prior.resume_id };
        const { resume } = await json<{ resume: Resume }>(api, "post", "/v1/resumes", {
          job_id: job, resume_id: prior.resume_id, expected_version: prior.version, expected_profile_revision: profile.profileVersion, mode: "tailored",
        });
        expect(current(resume)).not.toHaveProperty("draft_fit_binding");
        expect(current(resume).renders).toHaveLength(0);
      }

      async function verify(job: typeof originalSource) {
        const recordUrl = "https://boards-api.greenhouse.io/v1/boards/synthetic/jobs/12001";
        const pending = json(api, "post", "/v1/jobs/" + job.job_id + "/employer-postings", { expectedRevision: job.revision,
          url: "https://job-boards.greenhouse.io/synthetic/jobs/12001" });
        const provider = await app.external.next({ match: call => call.path === "/posting-page" });
        expect(provider.body["url"]).toBe(recordUrl);
        provider.respond({ finalUrl: recordUrl, statusCode: 200, html: JSON.stringify({ id: 12001, internal_job_id: 19301 }) });
        await pending;
      }
      let canonical: typeof originalSource | undefined;
      if (race.startsWith("verified alias")) {
        canonical = await json(api, "post", "/v1/jobs/capture", { url: "https://example.com/jobs/canonical-render",
          title: changedRoleEvidence ? "Synthetic facilities manager" : posting.title, company: posting.company,
          location: posting.location, description: posting.description });
        await verify(canonical!);
      }
      await app.armCohortBoundaryPause("render-before-publication");
      const rerun = await search(true);
      await app.waitForCohortBoundaryPause("render-before-publication");
      let rendering!: Resume;
      try {
        const documents = await json<{ resumes: Resume[] }>(api, "get", "/v1/resumes?jobId=" + job);
        expect(documents.resumes).toHaveLength(1);
        rendering = documents.resumes[0]!;
        expect(current(rendering).renders).toHaveLength(0);
        if (historical) {
          expect(rendering.resume_id).toBe(historical.resumeId);
          expect(current(rendering)).not.toHaveProperty("draft_fit_binding");
        } else {
          expect(current(rendering)).toMatchObject({ draft_fit_binding: { job_id: job, vacancy_id: job,
            posting_hash: originalSource.source_hash, posting_revision: originalSource.revision, revision: qualified.score.revision } });
        }
        if (canonical) {
          await verify(originalSource);
          expect(await json(api, "get", jobPath)).toMatchObject({ vacancy_id: canonical.job_id, revision: originalSource.revision,
            source_hash: originalSource.source_hash, vacancy_source_conflict: false });
        } else {
          await correct(qualified.score.revision, 5);
        }
      } finally {
        await app.resumeCohortBoundary();
      }
      // A redirected request may reuse receipts or ask the provider to assess the
      // representative. In either case it must reach normal durable settlement.
      const settled = terminal(api, rerun).then(run => ({ run }));
      let finalRun: Record<string, unknown> | undefined;
      for (let count = 0; count < 4; count++) {
        const next = await Promise.race([settled, app.external.next({ match: call => call.path === "/model" }).then(call => ({ call }))]);
        if ("run" in next) { finalRun = next.run; break; }
        answerAssessment(next.call);
      }
      expect(finalRun).toBeDefined();
      const retained = await getResume(api, rendering.resume_id);
      expect(retained.current_revision).toBe(rendering.current_revision);
      expect(current(retained).renders).toHaveLength(0);
      if (historical) expect(await (await api.get(historical.url)).body()).toEqual(historical.bytes);
      if (canonical && changedRoleEvidence) {
        expect(finalRun).toMatchObject({ status: "succeeded", result: { status: "partial", preparation: { failedJobs: 1,
          failures: expect.arrayContaining([expect.objectContaining({ jobId: job, stage: "fit", code: "posting_source_changed" })]) } } });
        expect(await json(api, "get", `/v1/resumes?jobId=${canonical.job_id}`)).toMatchObject({ resumes: [] });
        expect(await json(api, "get", jobPath + "/fit")).toMatchObject({ score: qualified.score });
      } else if (canonical) {
        expect(finalRun?.result).toMatchObject({ preparation: { assessedJobs: 1, readyResumes: 1, failedJobs: 0 } });
        const { resumes } = await json<{ resumes: Resume[] }>(api, "get", "/v1/resumes?jobId=" + canonical.job_id);
        expect(current(resumes[0]!).renders).toHaveLength(1);
      } else {
        const { events } = await json<{ events: { payload: { jobId: string; stage: string; status: string } }[] }>(
          api, "get", "/v1/events?aggregateId=" + rerun + "&type=PreparationUpdated&stage=render");
        expect(events.map(event => event.payload)).toContainEqual(expect.objectContaining({ jobId: job, stage: "render", status: "failed" }));
        const { steps } = await json<{ steps: { jobId: string; stage: string; status: string; result: object }[] }>(
          api, "get", "/v1/preparation/runs/" + rerun);
        const step = (stage: string) => steps.find(row => row.jobId === job && row.stage === stage);
        expect(step("fit")?.result).toMatchObject({ score: 5 });
        expect(step("compose")).toMatchObject({ status: "skipped", result: { skip: "below_fit_threshold", score: 5, threshold: 7 } });
        expect(step("render")).toMatchObject({ status: "skipped", result: { skip: "no_new_resume" } });
      }
    });
  }
});
