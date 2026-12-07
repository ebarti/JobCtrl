import { action, completed, expect, json, modelCall, test } from "../harness/fixtures.js";
import { postingV13Predecessor } from "../harness/upgrade-revisions.mjs";
import { createBaseline } from "./core-data.js";
import { indeedPage } from "./indeed-data.js";
import { qualificationBatchDecision } from "./qualification-data.js";
import { EXTRACTION_PROMPT_VERSION, modelSources, typedExtraction } from "./requirements-data.js";

test.use({ sourceRevision: postingV13Predecessor });

test("First Criteria refresh after upgrade replaces a v13 language exclusion based on the listing excerpt", async ({ api, app }) => {
  await createBaseline(api);
  const title = "Synthetic systems auditor";
  const company = "Synthetic operations group";
  const key = "upgrade-language-source";
  const short = "Se requiere experiencia profesional.";
  const full = "This opening requires professional working proficiency in English.";
  const old = await json<{ job_id: string; revision: number }>(api, "post", "/v1/jobs/capture", {
    url: `https://www.indeed.com/viewjob?jk=${key}`, source_id: "jobstreaming:indeed", source_native_id: key,
    title, company, location: "Madrid", description: short, full_description: full,
  });
  const path = `/v1/jobs/${old.job_id}/requirements`;
  const prior = api.post(path, { data: { expected_revision: 0, expected_posting_revision: old.revision } });
  const legacy = await modelCall(app, "requirements.extract");
  expect(legacy.body["prompt_version"]).toBe("requirements-v2-extract-v13-source-passages");
  expect(modelSources(legacy)[0]!.text).toBe(short);
  legacy.reply(typedExtraction(legacy, { status: "unsupported_language", classification: "non_english" }));
  const priorResponse = await prior;
  expect(priorResponse.status(), await priorResponse.text()).toBe(200);
  const previous = await priorResponse.json() as {revision: number; extraction_determination_id: string};
  await app.upgradeSource();
  expect(await json(api, "get", path)).toMatchObject({ status: "unsupported_language", revision: previous.revision,
    extraction_determination_id: previous.extraction_determination_id });
  const run = await action(api, "discovery.search", { queries: ["Synthetic auditor"], locations: ["Madrid"],
    boards: ["indeed"], newJobLimit: 1, resultsPerSite: 1, hoursOld: 0 });
  const board = await app.external.next({ match: item => item.path === "/jobstreaming/indeed" });
  board.respond(indeedPage({ jobs: [{job_key: key, title, company, location: "Madrid", description: full}],
    cursor: null, complete: true }));
  expect((await completed(api, run.runId)).result).toMatchObject({newJobs: 0, preparation: {assessedJobs: 0, failedJobs: 0}});
  const retained = await json<{revision: number; posting_revision: number; extraction_determination_id: string}>(api, "get", path);
  expect(retained.extraction_determination_id).toBe(previous.extraction_determination_id);
  const posting = await json<{revision: number}>(api, "get", `/v1/jobs/${old.job_id}`);
  const refreshing = api.post(path, { data: { expected_revision: retained.revision, expected_posting_revision: posting.revision } });
  const updated = await modelCall(app, "requirements.extract");
  expect(updated.body["prompt_version"]).toBe(EXTRACTION_PROMPT_VERSION);
  expect(modelSources(updated)[0]!.text).toBe(full);
  updated.reply(typedExtraction(updated, { languages: [{ text: full, language: "English", priority: "must_have" }] }));
  const refreshed = await refreshing;
  expect(refreshed.status(), await refreshed.text()).toBe(200);
  const current = await json<{extraction_determination_id: string}>(api, "get", path);
  expect(current).toMatchObject({status: "complete", revision: previous.revision + 1,
    language: {classification: "english"}, languages: [{priority: "must_have"}]});
  expect(current.extraction_determination_id).not.toBe(previous.extraction_determination_id);
  const fitPath = `/v1/jobs/${old.job_id}/fit`;
  const assessing = api.post(`${fitPath}/assess`, { data: { expected_revision: 0, prepare_wording: false, prepare_coverage: false } });
  const fit = await modelCall(app, "fit.qualification-batch");
  fit.reply(qualificationBatchDecision(fit, () => ({kind: "missing"})));
  const assessed = await assessing;
  expect(assessed.status(), await assessed.text()).toBe(200);
  expect(await json(api, "get", fitPath)).toMatchObject({current: true, score: { score: 1, assessments: [{ priority: "must_have", kind: "missing" }] }});
});
