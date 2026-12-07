import { action, expect, json, modelCall, terminal, test, type ApplicationStack } from "../harness/fixtures.js";
import type { APIRequestContext } from "@playwright/test";
import { createBaseline } from "./core-data.js";
import { qualificationBatchDecision } from "./qualification-data.js";
import { qualifiedCatalogMatching, typedExtraction, type ReusableDemand } from "./requirements-data.js";
import { captureReusePosting } from "./reuse-data.js";

type Receipt = { receipt_id: string };
type Authority = { receipt: Receipt; decision: { verdict: string }; local_reason?: string; scope: string;
  rejected_match?: {receipt: Receipt}; previous_catalog_comparison?: {receipt: Receipt; scope: string} };
type Snapshot = { status: string; requirements: {requirement_id: string}[]; local_requirements: {
  requirement_id: string; name: string; catalog_link_status: string; spans: {quote: string}[];
  normalized_demand: {provenance: {qualified_mapping: Authority}};
}[] };
async function start(api: APIRequestContext, app: ApplicationStack, slug: string, rows: ReusableDemand[]) {
  const job = await captureReusePosting(api, slug, rows.map(row => row.text).join("\n"));
  const request = api.post(`/v1/jobs/${job.job_id}/requirements`, {data: {expected_revision: 0, expected_posting_revision: job.revision}});
  const extraction = await modelCall(app, "requirements.extract");
  extraction.reply(typedExtraction(extraction, {requirements: rows}));
  const comparison = await modelCall(app, "requirements.match_catalog");
  return {job, comparison, request};
}
async function seed(api: APIRequestContext, app: ApplicationStack, id: string, text: string) {
  const started = await start(api, app, id, [{localId: id, text}]);
  started.comparison.reply(qualifiedCatalogMatching(started.comparison, {[id]: {verdict: "new"}}));
  const result = await started.request;
  expect(result.ok(), await result.text()).toBe(true);
  return ((await result.json()) as Snapshot).requirements[0]!.requirement_id;
}

test("catalog target repair checks only rejected rows and scores a repeatedly incompatible match locally", async ({api, app}) => {
  await createBaseline(api);
  const known = await seed(api, app, "operate", "Operate the console.");
  const rows = [
    {localId: "valid", text: "Use the console."},
    {localId: "repaired", text: "Operate the console on call.", conditionsForQualification: ["While on call"]},
    {localId: "local", text: "Operate the console during an incident.", conditionsForQualification: ["During incidents"]},
  ];
  const started = await start(api, app, "repair-mixed", rows);
  const offered = {verdict: "equivalent" as const, requirementId: known};
  started.comparison.reply(qualifiedCatalogMatching(started.comparison, {valid: offered, repaired: offered, local: offered}));
  const repair = await modelCall(app, "requirements.match_catalog");
  expect(repair.body.prompt_version).toBe("requirements-qualified-target-repair-v1");
  const repairContext = repair.body.context as {incoming: {local_id: string}[]; target_repair: Record<string,{reason: string;receipt_id: string}>};
  expect(repairContext.incoming.map(row => row.local_id)).toEqual(["repaired", "local"]);
  expect(repairContext.target_repair).toMatchObject({repaired: {reason: "incompatible_qualification_scope"},
    local: {reason: "incompatible_qualification_scope"}});
  repair.reply(qualifiedCatalogMatching(repair, {repaired: {verdict: "new"}, local: offered}));
  const result = await started.request;
  expect(result.ok(), await result.text()).toBe(true);
  const snapshot = await result.json() as Snapshot;
  expect(snapshot.status).toBe("complete");
  expect(snapshot.requirements).toHaveLength(2);
  expect(snapshot.requirements[0]!.requirement_id).toBe(known);
  expect(snapshot.local_requirements).toMatchObject([{catalog_link_status: "unresolved", spans: [{quote: rows[2]!.text}]}]);
  const local = snapshot.local_requirements[0]!;
  const binding = local.normalized_demand.provenance.qualified_mapping;
  expect(binding.local_reason).toBe("incompatible_qualification_scope");
  expect(binding.rejected_match?.receipt.receipt_id).toBe(repairContext.target_repair.local!.receipt_id);
  expect(binding.receipt.receipt_id).not.toBe(binding.rejected_match?.receipt.receipt_id);
  expect(await json(api, "get", "/v1/requirements")).toMatchObject({total: 2});
  const scoring = api.post(`/v1/jobs/${started.job.job_id}/fit/assess`, {data: {expected_revision: 0, prepare_wording: false, prepare_coverage: false}});
  const qualification = await modelCall(app, "fit.qualification-batch");
  qualification.reply(qualificationBatchDecision(qualification, () => ({kind: "missing"})));
  const scored = await scoring;
  expect(scored.ok(), await scored.text()).toBe(true);
  expect(await scored.json()).toMatchObject({score: {assessments: expect.arrayContaining([expect.objectContaining({
    requirement_id: local.requirement_id, catalog_link_status: "unresolved", qualification_conditions: rows[2]!.conditionsForQualification,
  })])}});
  expect(app.external.calls.filter(row => row.body.operation === "requirements.match_catalog")).toHaveLength(3);
});

test("catalog churn compares new heads once and preserves the sourced criterion after another publisher wins", async ({api, app}) => {
  const settings = await json<{revision:number}>(api, "get", "/v1/settings");
  await json(api, "patch", "/v1/settings", {expectedRevision: settings.revision, dailyBudgetUsd: 0});
  const known = await seed(api, app, "seed", "Operate the recovery console.");
  const rows = [{localId: "known", text: "Use the recovery console."}, {localId: "novel", text: "Prepare service continuity plans."}];
  const started = await start(api, app, "churn", rows);
  const added = await seed(api, app, "first-winner", "Order replacement equipment.");
  started.comparison.reply(qualifiedCatalogMatching(started.comparison, {known: {verdict: "equivalent", requirementId: known}, novel: {verdict:"new"}}));
  const delta = await modelCall(app, "requirements.match_catalog");
  expect(delta.body.context).toMatchObject({scope: "catalog_delta", candidates: [{requirement_id: added}],
    incoming: [{local_id: "novel"}]});
  const proof = (delta.body.context as {prior_comparisons: Record<string, {receipt_id: string}>}).prior_comparisons.novel!;
  await seed(api, app, "second-winner", "Schedule an inventory audit.");
  delta.reply(qualifiedCatalogMatching(delta, {novel: {verdict:"new"}}));
  const response = await started.request;
  expect(response.ok(), await response.text()).toBe(true);
  const snapshot = await response.json() as Snapshot;
  expect(snapshot).toMatchObject({status: "complete", requirements: [{requirement_id: known}],
    local_requirements: [{catalog_link_status: "unresolved", spans: [{quote: rows[1]!.text}]}]});
  expect(snapshot.local_requirements[0]!.normalized_demand.provenance.qualified_mapping).toMatchObject({
    scope: "catalog_delta", local_reason: "catalog_advanced_after_delta",
    previous_catalog_comparison: {scope: "full_catalog",receipt: {receipt_id: proof.receipt_id}},
  });
  expect(await json(api, "get", "/v1/requirements")).toMatchObject({total: 3});
  expect(app.external.calls.filter(row => row.body.operation === "requirements.match_catalog")).toHaveLength(5);
});

test("an interrupted target repair keeps its provider reservation across vacancies", async ({api, app}) => {
  const known = await seed(api, app, "ordinary-console", "Operate the console.");
  const text = "Operate the console while on call.";
  const row = {localId: "conditional", text, conditionsForQualification: ["While on call"]};
  const first = await captureReusePosting(api, "interrupted-repair", text);
  const peer = await captureReusePosting(api, "interrupted-peer", text);
  const startRun = (job: typeof first) => action(api, "requirements.refresh", {
    job_id: job.job_id, expected_posting_revision: job.revision, expected_revision: 0,
  });
  const one = await startRun(first);
  const extraction = await modelCall(app, "requirements.extract");
  extraction.reply(typedExtraction(extraction, {requirements: [row]}));
  const invalid = await modelCall(app, "requirements.match_catalog");
  invalid.reply(qualifiedCatalogMatching(invalid, {conditional: {verdict: "equivalent", requirementId: known}}));
  const held = await modelCall(app, "requirements.match_catalog");
  expect(held.body.prompt_version).toBe("requirements-qualified-target-repair-v1");
  await app.restartWorker();
  expect(await terminal(api, one.runId)).toMatchObject({status: "failed"});

  const two = await startRun(peer);
  const outcome = await terminal(api, two.runId);
  expect(outcome).toMatchObject({status: "failed", errorCode: expect.stringMatching(/^model_(shared_publication_pending|operation_unsettled)$/)});
  expect(app.external.calls.filter(call => call.body.prompt_version === "requirements-qualified-target-repair-v1")).toHaveLength(1);
  expect(await json(api, "get", `/v1/jobs/${first.job_id}/requirements`)).toBeNull();
  expect(await json(api, "get", `/v1/jobs/${peer.job_id}/requirements`)).toBeNull();
  expect(await json(api, "get", "/v1/requirements")).toMatchObject({total: 1});
});
