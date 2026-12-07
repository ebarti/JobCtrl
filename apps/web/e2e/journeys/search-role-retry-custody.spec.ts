import { action, completed, expect, json, modelCall, terminal, test } from "../harness/fixtures.js";
import { createBaseline } from "./core-data.js";
import { indeedPage } from "./indeed-data.js";
import { qualificationBatchDecision } from "./qualification-data.js";
import { catalogMatching, searchRoleExtraction } from "./requirements-data.js";

test("a catalog-only Search retry retains the paid matching role reply from the earlier retry", async ({ api, app }) => {
  await createBaseline(api);
  const query = "Synthetic Workflow Engineer";
  const description = "Implement durable workflow recovery.";
  const posting = { job_key: "synthetic-role-retry-custody", url: "https://www.indeed.com/viewjob?jk=synthetic-role-retry-custody",
    title: query, company: "Synthetic Employer", location: "Madrid", description };
  const search = await action(api, "discovery.search", { queries: [query], locations: ["Madrid"], boards: ["indeed"],
    newJobLimit: 1, resultsPerSite: 1, hoursOld: 0, prepareResumes: false });
  const source = await app.external.next({ match: (call) => call.path === "/jobstreaming/indeed" });
  source.respond(indeedPage({ jobs: [posting], cursor: null, complete: true }));
  const unknown = await modelCall(app, "requirements.extract");
  unknown.reply(searchRoleExtraction(unknown, {}, { verdict: "unknown" }));
  const original = await completed(api, search.runId);
  const { jobs } = await json<{ jobs: { job_id: string }[] }>(api, "get", "/v1/jobs");
  expect(jobs).toHaveLength(1);
  const jobId = jobs[0]!.job_id;
  expect(original.result).toMatchObject({ preparation: { assessedJobs: 0, failedJobs: 1 } });
  const firstReceipts = await app.requirementsExtractionReceipts();
  expect(firstReceipts).toHaveLength(1);

  const retry = await action(api, "preparation.retry", { run_id: search.runId, job_ids: [jobId] });
  const match = await modelCall(app, "requirements.extract");
  match.reply(searchRoleExtraction(match, { requirements: [{ localId: "recovery", text: description }] }, { verdict: "match" }));
  const invalidCatalog = await modelCall(app, "requirements.match_catalog");
  invalidCatalog.reply({ decisions: [] });
  expect(await terminal(api, retry.runId)).toMatchObject({ status: "failed", errorCode: "preparation_partial" });
  const incomplete = await json<{ steps: unknown[] }>(api, "get", `/v1/preparation/runs/${retry.runId}`);
  expect(incomplete.steps).toContainEqual(expect.objectContaining({ jobId, stage: "requirements", status: "failed", errorCode: "model_schema_violation" }));
  const extractionReceipts = await app.requirementsExtractionReceipts();
  expect(extractionReceipts).toHaveLength(2);
  expect(extractionReceipts).toEqual(expect.arrayContaining(firstReceipts));
  const acceptedRole = extractionReceipts.find((receipt) => receipt.receiptId !== firstReceipts[0]!.receiptId)!;
  expect(await json(api, "get", `/v1/jobs/${jobId}/requirements`)).toBeNull();

  const catalogRetry = await action(api, "preparation.retry", { run_id: retry.runId, job_ids: [jobId] });
  const validCatalog = await modelCall(app, "requirements.match_catalog");
  validCatalog.reply(catalogMatching(validCatalog, { recovery: { verdict: "new" } }));
  const fit = await modelCall(app, "fit.qualification-batch");
  fit.reply(qualificationBatchDecision(fit, () => ({ kind: "missing" })));
  await completed(api, catalogRetry.runId);
  expect(await json(api, "get", `/v1/jobs/${jobId}/requirements`)).toMatchObject({ revision: 1,
    extraction_determination_id: acceptedRole.receiptId });
  expect(await json(api, "get", `/v1/discovery/runs/${search.runId}/jobs/${jobId}/role-target`)).toMatchObject({
    decision: { verdict: "match", receipt_id: acceptedRole.receiptId },
  });
  expect(await json(api, "get", `/v1/jobs/${jobId}/fit`)).toMatchObject({ current: true, score: { revision: 1 } });
  expect(await app.requirementsExtractionReceipts()).toEqual(extractionReceipts);
  expect(app.external.calls.filter((call) => call.path === "/model").map((call) => call.body["operation"])).toEqual([
    "requirements.extract", "requirements.extract", "requirements.match_catalog", "requirements.match_catalog", "fit.qualification-batch",
  ]);
});
