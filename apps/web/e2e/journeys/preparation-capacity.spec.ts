import { indeedPage } from "./indeed-data.js";
import type { APIRequestContext } from "@playwright/test";
import { action, completed, expect, getJsonAfterIdle, json, modelCall, terminal, test } from "../harness/fixtures.js";
import { createBaseline } from "./core-data.js";
import { posting, respondProducer } from "./preparation-cohort-data.js";
import { catalogMatching, modelSources, typedExtraction } from "./requirements-data.js";
import { serveQualification } from "./search-assessment-data.js";
import { qualificationBatchDecision } from "./qualification-data.js";

async function capturePosting(api: APIRequestContext, index: number, description?: string) {
  const row = posting(index);
  return json<{ job_id: string; revision: number }>(api, "post", "/v1/jobs/capture", {
    url: row.url, title: row.title, company: row.company, description: description ?? row.description,
  });
}

async function waitEvents(api: APIRequestContext, runId: string, stage: string, reason: string) {
  const query = new URLSearchParams({ aggregateId: runId, type: "PreparationWaitingForCapacity", stage });
  const { events } = await getJsonAfterIdle<{ events: { payload: { reason: string } }[] }>(api, `/v1/events?${query}`);
  return events.filter((event) => event.payload.reason === reason).length;
}

test("the uncapped Requirements lane admits five independent extractions on eight worker slots", async ({ api, app, page }) => {
  const settings = await json<{ revision: number; workerActivitySlots: number }>(api, "get", "/v1/settings");
  expect(settings.workerActivitySlots).toBe(8);
  await json(api, "patch", "/v1/settings", { expectedRevision: settings.revision, dailyBudgetUsd: 0 });
  const descriptions = [
    "Preparar diagramas para un circuito eléctrico.",
    "Mantener los procedimientos de recuperación de datos.",
    "Organizar el transporte de una colección itinerante.",
    "Diseñar consultas para un servicio de informes.",
    "Gestionar las pruebas de accesibilidad de formularios.",
  ];
  const postings = await Promise.all(descriptions.map((description, index) => capturePosting(api, 980 + index, description)));
  const runs = await Promise.all(postings.map((job) => action(api, "requirements.refresh", {
    job_id: job.job_id, expected_posting_revision: job.revision, expected_revision: 0,
  })));
  const held = await Promise.all(postings.map(() => modelCall(app, "requirements.extract")));
  expect(held.map((call) => modelSources(call)[0]!.text).sort()).toEqual([...descriptions].sort());
  const telemetry = await json<{ modelLanes: unknown }>(api, "get", "/v1/telemetry/pipeline");
  expect(telemetry.modelLanes).toMatchObject({ lanes: expect.arrayContaining([
    expect.objectContaining({ lane: "requirements", active: 5, unresolved: 0, capacity: null, availableCapacity: null }),
  ]) });
  await page.goto("/pipelines");
  const capacity = page.getByRole("region", { name: "Worker and model capacity" });
  await expect(capacity.getByText(/Configured activity slots: 8/)).toBeVisible();
  await expect(capacity.getByText(/requirements: 5 active · No lane cap/i)).toBeVisible();

  for (const call of held) {
    call.reply(typedExtraction(call, { classification: "non_english", status: "unsupported_language" }));
  }
  await Promise.all(runs.map(run => completed(api, run.runId)));
  for (const posting of postings) {
    const snapshot = await json(api, "get", `/v1/jobs/${posting.job_id}/requirements`);
    expect(snapshot).toMatchObject({ job_id: posting.job_id, revision: 1, posting_revision: posting.revision,
      stale: false, status: "unsupported_language" });
  }
  expect(app.external.calls.filter(call => call.path === "/model")).toHaveLength(5);
});

test("a search waiting for the Requirements lane survives worker replacement, cancellation of another waiter, and scores once", async ({ api, app }) => {
  test.setTimeout(120_000);
  const { library } = await createBaseline(api);
  const settings = await json<{ revision: number }>(api, "get", "/v1/settings");
  await json(api, "patch", "/v1/settings", { expectedRevision: settings.revision, dailyBudgetUsd: 0, laneConcurrency: { requirements: 1 } });
  const holder = await capturePosting(api, 948, "Mantener los sistemas de la empresa.");
  const abandoned = await capturePosting(api, 949);
  const heldRequest = api.post(`/v1/jobs/${holder.job_id}/requirements`, {
    data: { expected_posting_revision: holder.revision, expected_revision: 0 }, timeout: 110_000,
  });
  const held = await modelCall(app, "requirements.extract");
  const target = posting(951);
  const search = await action(api, "discovery.search", {
    queries: ["Synthetic reliability engineer"], locations: ["Madrid"],
    boards: ["indeed"], newJobLimit: 1,
  });
  const source = await app.external.next();
  expect(source.path).toBe("/jobstreaming/indeed");
  source.respond(indeedPage({ jobs: [target], cursor: null, complete: true }));
  const searchPreparation = () => json<{ pendingSearchAssessments: { jobId: string }[]; sharedAssessments: unknown[] }>(
    api, "get", `/v1/preparation/runs/${search.runId}`);
  await expect.poll(async () => (await searchPreparation()).pendingSearchAssessments).toHaveLength(1);
  const { jobId } = (await searchPreparation()).pendingSearchAssessments[0]!;
  // The role verdict carried by Requirements extraction gates shared assessment admission.
  expect((await searchPreparation()).sharedAssessments).toEqual([]);
  await expect.poll(() => waitEvents(api, search.runId, "requirements", "model_lane_busy")).toBe(1);
  const cancel = await action(api, "preparation.run", { recipe: "score", job_ids: [abandoned.job_id], resume_mode: "baseline" });
  await expect.poll(() => waitEvents(api, cancel.runId, "requirements", "model_lane_busy")).toBe(1);
  await json(api, "post", `/v1/action-runs/${cancel.runId}/cancel`, {});
  expect(await terminal(api, cancel.runId)).toMatchObject({ status: "cancelled" });
  const replacement = await app.restartWorker();
  expect(replacement.current).not.toBe(replacement.previous);
  await expect.poll(() => waitEvents(api, search.runId, "requirements", "model_lane_busy"), { timeout: 50_000 }).toBe(2);
  expect(app.external.calls.filter((call) => call.body?.["operation"] === "requirements.extract")).toHaveLength(1);
  held.reply(typedExtraction(held, { classification: "non_english", status: "unsupported_language" }));
  expect((await heldRequest).ok()).toBe(true);
  respondProducer(await modelCall(app, "requirements.extract"), [target]);
  const matching = await modelCall(app, "requirements.match_catalog");
  matching.reply(catalogMatching(matching, { r1: { verdict: "new" } }));
  await serveQualification(app, library);
  expect((await completed(api, search.runId)).result).toMatchObject({ newJobs: 1, preparation: { assessedJobs: 1, failedJobs: 0 } });
  expect(await json(api, "get", `/v1/jobs/${jobId}/fit`)).toMatchObject({ current: true, score: { revision: 1 } });
  const operations = app.external.calls.map((call) => call.body?.["operation"]);
  expect(operations.filter((name) => name === "requirements.extract")).toHaveLength(2);
  expect(operations).not.toContain("jobs.role_analysis");
  for (const name of ["requirements.match_catalog", "fit.qualification-batch"]) {
    expect(operations.filter((candidate) => candidate === name)).toHaveLength(1);
  }
  expect(app.external.calls.filter((call) => call.path === "/jobstreaming/indeed")).toHaveLength(1);
});

test("a large search completes every independently queued assessment without depending on cross-job request order", async ({ api, app }) => {
  test.setTimeout(120_000);
  const { library } = await createBaseline(api);
  const settings = await json<{ revision: number }>(api, "get", "/v1/settings");
  await json(api, "patch", "/v1/settings", { expectedRevision: settings.revision, dailyBudgetUsd: 0 });
  const rows = [posting(971), ...Array.from({ length: 10 }, (_, index) => ({
    ...posting(972 + index), description: `Gestionar el equipo de recuperación número ${index + 1}.`, unsupported: true,
  }))];
  const run = await action(api, "discovery.search", {
    queries: ["Synthetic reliability engineer"], locations: ["Madrid"],
    boards: ["indeed"], newJobLimit: rows.length, resultsPerSite: rows.length,
  });
  const source = await app.external.next();
  expect(source.path).toBe("/jobstreaming/indeed");
  source.respond(indeedPage({ jobs: rows.map(({ job_key, url, title, company, description, location }) =>
    ({ job_key, url, title, company, description, location })), cursor: null, complete: true }));

  const result = completed(api, run.runId);
  let comparisons = 0;
  for (;;) {
    const call = await Promise.race([result.then(() => null), app.external.next()]);
    if (!call) break;
    const operation = call.body?.["operation"];
    if (operation === "requirements.match_catalog") {
      comparisons++;
      call.reply(catalogMatching(call, { r1: { verdict: "new" } }));
    } else if (operation === "fit.qualification-batch") {
      const achievement = library.roles[0]!.achievements[0]!;
      call.reply(qualificationBatchDecision(call, () => ({
        achievementIds: [achievement.achievement_id],
        evidenceSourceIds: [`evidence:${achievement.source_refs[0]!.source_id}`],
      })));
    } else {
      respondProducer(call, rows);
    }
  }

  const frozen = await json<{ jobIds: string[]; targetRoute: string }>(api, "get", `/v1/preparation/runs/${run.runId}`);
  expect(frozen.targetRoute).toBe("per_job");
  expect(frozen.jobIds).toHaveLength(rows.length);
  expect((await result).result).toMatchObject({
    newJobs: rows.length, preparation: { assessedJobs: 1, failedJobs: 0, skippedJobs: 10 },
  });
  expect(comparisons).toBe(1);
  const jobs = await json<{ jobs: { job_id: string; url: string }[] }>(api, "get", "/v1/jobs");
  const assessedJobId = jobs.jobs.find(job => job.url === rows[0]!.url)!.job_id;
  expect(await json(api, "get", `/v1/jobs/${assessedJobId}/fit`)).toMatchObject({ current: true });
  expect(app.external.calls.filter((call) => call.body?.["operation"] === "requirements.extract")).toHaveLength(rows.length);
});

test("a preparation waiting on monetary serialization respects the actual settled spend limit without dispatch", async ({ api, app }) => {
  const settings = await json<{ revision: number }>(api, "get", "/v1/settings");
  await json(api, "patch", "/v1/settings", { expectedRevision: settings.revision, dailyBudgetUsd: 1 });
  const holder = await capturePosting(api, 958, "Mantener los sistemas de la empresa.");
  const target = await capturePosting(api, 959);
  const heldRequest = api.post(`/v1/jobs/${holder.job_id}/requirements`, {
    data: { expected_posting_revision: holder.revision, expected_revision: 0 },
  });
  const held = await modelCall(app, "requirements.extract");
  const run = await action(api, "preparation.run", { recipe: "analyze", job_ids: [target.job_id] });
  await expect.poll(() => waitEvents(api, run.runId, "role_analysis", "model_budget_busy")).toBe(1);
  held.respond({ value: typedExtraction(held, { classification: "non_english", status: "unsupported_language" }),
    usage: { input_tokens: 10, output_tokens: 5, cost_usd: 1 } });
  expect((await heldRequest).ok()).toBe(true);
  expect(await terminal(api, run.runId)).toMatchObject({ status: "failed", errorCode: "preparation_partial" });
  const detail = await json<{ steps: { stage: string; status: string; errorCode: string }[] }>(api, "get", `/v1/preparation/runs/${run.runId}`);
  expect(detail.steps).toContainEqual(expect.objectContaining({ stage: "role_analysis", status: "failed", errorCode: "role_analysis_failed" }));
  const history = await json<{ attempts: { failure_code: string; data: { failures: { code: string }[] } }[] }>(
    api, "get", `/v1/jobs/${target.job_id}/snapshots`);
  const attempt = history.attempts.find((item) => item.failure_code === "role_analysis_failed");
  expect(attempt?.data.failures).toMatchObject([{ code: "spend_limit_reached" }]);
  expect(app.external.calls.filter((call) => call.path === "/model")).toHaveLength(1);
});

test("an uncapped lane still settles explicitly limited token usage before admitting a peer", async ({ api, app }) => {
  const settings = await json<{ revision: number }>(api, "get", "/v1/settings");
  await json(api, "patch", "/v1/settings", {
    expectedRevision: settings.revision, dailyBudgetUsd: 0, laneTokenLimits: { requirements: 15 },
  });
  const holder = await capturePosting(api, 990, "Mantener las herramientas del equipo.");
  const target = await capturePosting(api, 991);
  const pending = api.post(`/v1/jobs/${holder.job_id}/requirements`, {
    data: { expected_posting_revision: holder.revision, expected_revision: 0 },
  });
  const held = await modelCall(app, "requirements.extract");
  const run = await action(api, "preparation.run", { recipe: "score", job_ids: [target.job_id], resume_mode: "baseline" });
  await expect.poll(() => waitEvents(api, run.runId, "requirements", "model_lane_busy")).toBe(1);
  const telemetry = await json<{ modelLanes: unknown }>(api, "get", "/v1/telemetry/pipeline");
  expect(telemetry.modelLanes).toMatchObject({ monetarySerialization: false, lanes: expect.arrayContaining([
    expect.objectContaining({ lane: "requirements", active: 1, capacity: null, tokenSerialization: true }),
  ]) });
  held.respond({ value: typedExtraction(held, { classification: "non_english", status: "unsupported_language" }),
    usage: { input_tokens: 10, output_tokens: 5, cost_usd: 0.0001 } });
  expect((await pending).ok()).toBe(true);
  expect(await terminal(api, run.runId)).toMatchObject({ status: "failed" });
  const result = await json<{ steps: { stage: string; errorCode: string }[] }>(api, "get", `/v1/preparation/runs/${run.runId}`);
  expect(result.steps).toContainEqual(expect.objectContaining({ stage: "requirements", errorCode: "spend_limit_reached" }));
  expect(app.external.calls.filter((call) => call.path === "/model")).toHaveLength(1);
});
