import { action, completed, expect, json, modelCall, terminal, test } from "../harness/fixtures.js";
import { requirementsPath, type NormalizedSnapshot } from "./consolidation-data.js";
import { createBaseline } from "./core-data.js";
import { catalogMatching, catalogSource, modelSources, QUALIFIED_MATCH_PROMPT, typedExtraction } from "./requirements-data.js";
import { captureReusePosting } from "./reuse-data.js";
import { serveQualification } from "./search-assessment-data.js";

test.use({ sourceRevision: "e9e02e6e2fc4c402c43adf93478b1153ebd1e0f0", cohortBoundaryDebugger: true });

test("a mixed preparation retry updates only the refused Requirements wire and recovers the cancelled committed sibling", async ({ api, app }) => {
  test.setTimeout(150_000);
  const { library } = await createBaseline(api);
  const rejectedText = "Calibrate microscope objectives.";
  const cancelledText = "Maintain a valve controller.";
  const refusedJob = await captureReusePosting(api, "mixed-retry-refused", rejectedText);
  const cancelledJob = await captureReusePosting(api, "mixed-retry-cancelled", cancelledText);
  const parent = await action(api, "preparation.run", {
    recipe: "score", scope: "selected", job_ids: [refusedJob.job_id, cancelledJob.job_id], resume_mode: "baseline",
  });
  const oldPrompt = "requirements-capability-demand-partition-v23-job-refresh-qualification-scope";

  const refusedExtraction = await modelCall(app, "requirements.extract");
  refusedExtraction.reply(typedExtraction(refusedExtraction, { requirements: [{ localId: "optics", text: rejectedText, category: "skill" }] }));
  const refusedMatch = await modelCall(app, "requirements.match_catalog");
  expect(refusedMatch.body["prompt_version"]).toBe(oldPrompt);
  refusedMatch.reply({ ...catalogMatching(refusedMatch, { optics: { verdict: "new" } }), invalid: true });

  const cancelledExtraction = await modelCall(app, "requirements.extract");
  cancelledExtraction.reply(typedExtraction(cancelledExtraction, { requirements: [{ localId: "valves", text: cancelledText, category: "skill" }] }));
  const cancelledMatch = await modelCall(app, "requirements.match_catalog");
  expect(cancelledMatch.body["prompt_version"]).toBe(oldPrompt);
  await app.armCohortBoundaryPause("requirements-result");
  cancelledMatch.reply(catalogMatching(cancelledMatch, { valves: { verdict: "new" } }));
  await app.waitForCohortBoundaryPause("requirements-result");
  const accepted = await json<NormalizedSnapshot>(api, "get", requirementsPath(cancelledJob.job_id));
  const oldOperation = accepted.requirements[0]!.normalized_demand.provenance.reconciliation_id;
  const oldAudit = await app.requirementsReconciliation(oldOperation);
  expect(oldAudit.authority_receipt).toMatchObject({ prompt_version: oldPrompt });
  const parentPath = `/v1/preparation/runs/${parent.runId}`;
  expect(await json(api, "get", parentPath)).toMatchObject({ steps: expect.arrayContaining([
    expect.objectContaining({ jobId: refusedJob.job_id, stage: "requirements", status: "failed", errorCode: "model_schema_violation" }),
    expect.objectContaining({ jobId: cancelledJob.job_id, stage: "requirements", status: "running" }),
  ]) });

  const upgrade = await app.upgradeSource({ whileWorkerSuspended: async () => {
    await json(api, "post", `/v1/action-runs/${parent.runId}/cancel`, {});
  } });
  expect(upgrade.current).not.toBe(upgrade.previous);
  expect(await terminal(api, parent.runId)).toMatchObject({ status: "cancelled" });
  expect(await json(api, "get", parentPath)).toMatchObject({ steps: expect.arrayContaining([
    expect.objectContaining({ jobId: refusedJob.job_id, stage: "requirements", status: "failed" }),
    expect.objectContaining({ jobId: cancelledJob.job_id, stage: "requirements", status: "cancelled" }),
  ]) });

  const beforeRetry = app.external.calls.length;
  const retry = await action(api, "preparation.retry", { run_id: parent.runId, job_ids: [refusedJob.job_id, cancelledJob.job_id] });
  const freshExtraction = await modelCall(app, "requirements.extract");
  expect(modelSources(freshExtraction).map(source => source.text)).toEqual([rejectedText]);
  expect(freshExtraction.body.prompt_version).not.toBe(refusedExtraction.body.prompt_version);
  freshExtraction.reply(typedExtraction(freshExtraction, { requirements: [{ localId: "optics", text: rejectedText, category: "skill" }] }));
  const freshMatch = await modelCall(app, "requirements.match_catalog");
  expect(freshMatch.body["prompt_version"]).toBe(QUALIFIED_MATCH_PROMPT);
  expect(freshMatch.body.context).toMatchObject({ incoming: [{ local_id: "optics", model_source_id: "incoming:optics" }] });
  expect(catalogSource(freshMatch, "incoming:optics")).toMatchObject({ definition: rejectedText });
  freshMatch.reply(catalogMatching(freshMatch, { optics: { verdict: "new" } }));
  await serveQualification(app, library, { kind: "missing" });
  await serveQualification(app, library, { kind: "missing" });
  const result = await completed(api, retry.runId);
  expect(result.result).toMatchObject({ parentRunId: parent.runId, status: "succeeded", steps: expect.arrayContaining([
    expect.objectContaining({ jobId: refusedJob.job_id, stage: "requirements", status: "succeeded" }),
    expect.objectContaining({ jobId: cancelledJob.job_id, stage: "requirements", status: "succeeded" }),
    expect.objectContaining({ jobId: cancelledJob.job_id, stage: "fit", status: "succeeded" }),
  ]) });
  expect(await json(api, "get", requirementsPath(cancelledJob.job_id))).toEqual(accepted);
  expect(await app.requirementsReconciliation(oldOperation)).toEqual(oldAudit);
  expect(app.external.calls.slice(beforeRetry).map((call) => call.body["operation"])).toEqual([
    "requirements.extract", "requirements.match_catalog", "fit.qualification-batch", "fit.qualification-batch",
  ]);
});
