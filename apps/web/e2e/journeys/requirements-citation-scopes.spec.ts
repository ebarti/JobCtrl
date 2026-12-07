import { action, completed, test, expect, json, modelCall, terminal, type ExternalCall } from "../harness/fixtures.js";
import { partitionRefreshPredecessor } from "../harness/upgrade-revisions.mjs";
import { captureReusePosting } from "./reuse-data.js";
import { catalogContext, catalogMatching, demandCitationPaths, modelCitationSelections, occurrenceRoots, typedExtraction } from "./requirements-data.js";
import { authoredPartition, readCatalog, requirementsPath, retainedCapability, type NormalizedSnapshot } from "./consolidation-data.js";
import { createBaseline } from "./core-data.js";
import { serveQualification } from "./search-assessment-data.js";

test.use({ sourceRevision: partitionRefreshPredecessor });

test("demand evidence excludes offered prior definitions while exact reuse and cross-job bindings remain valid", async ({ api, app }) => {
  const { library } = await createBaseline(api);
  const definition = "Operate release recovery safely.";
  const first = await captureReusePosting(api, "citation-role-first", definition);
  const firstPending = api.post(requirementsPath(first.job_id), { data: { expected_posting_revision: first.revision, expected_revision: 0 } });
  const extracting = await modelCall(app, "requirements.extract");
  extracting.reply(typedExtraction(extracting, { requirements: [{ localId: "recovery", text: definition }] }));
  const matching = await modelCall(app, "requirements.match_catalog");
  const firstSourceOccurrence = catalogContext(matching).occurrences[0]!.occurrence_id;
  matching.reply(catalogMatching(matching, { recovery: { verdict: "new" } }));
  const acceptedResponse = await firstPending;
  expect(acceptedResponse.status(), await acceptedResponse.text()).toBe(200);
  const firstAccepted = await acceptedResponse.json() as NormalizedSnapshot;
  const requirement = firstAccepted.requirements[0]!;
  const fingerprint = requirement.normalized_demand.demand_fingerprint;
  const catalogBefore = await readCatalog(api);
  const firstAudit = await app.requirementsReconciliation(requirement.normalized_demand.provenance.reconciliation_id);

  const second = await captureReusePosting(api, "citation-role-second", definition + "\nMaintain release readiness.");
  const payload = { expected_posting_revision: second.revision, expected_revision: 0 };
  const selectPriorDemand = (call: ExternalCall) => {
    const context = catalogContext(call);
    const prior = context.accepted_demands.find((row) => row.demand_fingerprint === fingerprint)!;
    expect(prior).toMatchObject({ definition, group_member_ids: [requirement.requirement_id] });
    expect(context.occurrences).toEqual([expect.objectContaining({ job_id: second.job_id, prior_demand_source_id: null })]);
    const capability = retainedCapability(call, requirement.requirement_id, "recovery");
    capability.memberIds.push(context.incoming[0]!.member_id);
    const selection = authoredPartition(call, [capability], [
      { groupId: capability.groupId, jobIds: [second.job_id], definition, reuseDemandFingerprint: fingerprint },
    ]);
    const { slot } = occurrenceRoots(selection)[0]!;
    const owner = context.members.find(row => row.member_id === requirement.requirement_id)!.source_id;
    expect(context.retained_demand_choices?.[owner]).toEqual({ 0: prior.source_id });
    expect(slot).toMatchObject({ kind: "select", prior_demand_index: 0 });
    return { selection, slot, prior, sourceOccurrence: context.occurrences[0]!.occurrence_id };
  };
  const callsBefore = app.external.calls.length;
  const refusing = api.post(requirementsPath(second.job_id), { data: payload });
  const secondExtraction = await modelCall(app, "requirements.extract");
  secondExtraction.reply(typedExtraction(secondExtraction, { requirements: [{ localId: "peer", text: definition }] }));
  const invalidCall = await modelCall(app, "requirements.match_catalog");
  const context = catalogContext(invalidCall);
  const { selection: invalid, slot: demand, prior } = selectPriorDemand(invalidCall);
  const schema = invalidCall.body["response_schema"] as { $defs: Record<string, { enum?: string[]; properties?: Record<string, unknown> }> };
  const eligiblePostings = context.posting_sources.filter((posting) => context.occurrences.some((occurrence) =>
    occurrence.job_id === posting.job_id && occurrence.posting_revision === posting.revision && occurrence.posting_hash === posting.source_hash));
  const allowed = [context.catalog_inventory_source_id, ...context.occurrences.map((row) => row.source_id), ...eligiblePostings.map((row) => row.source_id)];
  const scopedPaths = demandCitationPaths(invalidCall);
  expect([...scopedPaths.keys()].sort()).toEqual([...new Set(allowed)].sort());
  expect(scopedPaths.has(prior.source_id)).toBe(false);
  expect(schema.$defs["OfferedSourceId"]!.enum!.slice().sort()).toEqual(Object.keys(context.citation_segments).sort());
  expect(schema.$defs["OfferedSourceId"]!.enum).toContain(prior.source_id);
  // The offered prior definition can be selected for reuse. Inject it into
  // the demand evidence to verify that the gateway refuses that source role.
  demand.citations.push(...modelCitationSelections(invalidCall, [{ sourceId: prior.source_id, valuePath: ["definition"] }]));
  invalidCall.reply(invalid);
  const refused = await refusing;
  expect(refused.status(), await refused.text()).toBe(502);
  expect(await refused.json()).toMatchObject({ error: { code: "model_schema_violation" } });
  expect(await json(api, "get", requirementsPath(first.job_id))).toEqual(firstAccepted);
  expect(await json(api, "get", requirementsPath(second.job_id))).toBeNull();
  expect(await readCatalog(api)).toEqual(catalogBefore);
  expect(await app.requirementsReconciliation(requirement.normalized_demand.provenance.reconciliation_id)).toEqual(firstAudit);
  expect(app.external.calls.slice(callsBefore).map((call) => call.body["operation"])).toEqual(["requirements.extract", "requirements.match_catalog"]);

  const refusingPair = await action(api, "preparation.run", {
    recipe: "score", scope: "selected", job_ids: [second.job_id], resume_mode: "baseline",
  });
  const wrongPairCall = await modelCall(app, "requirements.match_catalog");
  const { selection: wrongPair, slot: wrongPairDemand } = selectPriorDemand(wrongPairCall);
  const pairContext = catalogContext(wrongPairCall);
  const postingSource = pairContext.posting_sources[0]!.source_id;
  const wrongPath = modelCitationSelections(wrongPairCall, [{ sourceId: postingSource, valuePath: ["text"] }])[0]!;
  if (!("path_id" in wrongPath)) throw new Error("The current wire needs a path ID");
  const occurrenceSource = pairContext.occurrences[0]!.source_id;
  const offeredPaths = demandCitationPaths(wrongPairCall);
  expect(offeredPaths.get(postingSource)).toContain(wrongPath.path_id);
  expect(offeredPaths.get(occurrenceSource)).not.toContain(wrongPath.path_id);
  wrongPairDemand.citations.push({ source_id: occurrenceSource, path_id: wrongPath.path_id });
  wrongPairCall.reply(wrongPair);
  await terminal(api, refusingPair.runId);
  expect(await json(api, "get", `/v1/preparation/runs/${refusingPair.runId}`)).toMatchObject({
    jobIds: [second.job_id], steps: [
      { stage: "requirements", status: "failed", errorCode: "model_schema_violation" },
      { stage: "fit", status: "blocked", errorCode: "upstream_stage_failed" },
    ],
  });
  expect(await readCatalog(api)).toEqual(catalogBefore);
  expect(await json(api, "get", requirementsPath(second.job_id))).toBeNull();

  // An explicit retry reuses the accepted extraction. The same exact
  // demand selection succeeds with citations from the current job.
  const publishing = await action(api, "preparation.retry", { run_id: refusingPair.runId, job_ids: [second.job_id] });
  const validCall = await modelCall(app, "requirements.match_catalog");
  const { selection: valid, sourceOccurrence } = selectPriorDemand(validCall);
  validCall.reply(valid);
  await serveQualification(app, library);
  await completed(api, publishing.runId);
  const accepted = await json<NormalizedSnapshot>(api, "get", requirementsPath(second.job_id));
  expect(await json(api, "get", `/v1/jobs/${second.job_id}/fit`)).toMatchObject({ current: true, score: { score: 10 } });
  const peer = accepted.requirements[0]!;
  expect(peer).toMatchObject({ requirement_id: requirement.requirement_id,
    normalized_demand: { definition, demand_fingerprint: fingerprint, provenance: { occurrence_ids: [sourceOccurrence] } } });
  const audit = await app.requirementsReconciliation(peer.normalized_demand.provenance.reconciliation_id);
  expect(audit.stored_report.intermediate_selection).toMatchObject({
    demands: [{ reuse_demand_fingerprint: fingerprint,
      bindings: [{ job_id: second.job_id, occurrence_ids: [sourceOccurrence] }] }],
  });
  expect(firstAudit.stored_report.intermediate_selection).toMatchObject({
    demands: [{ definition, bindings: [{ job_id: first.job_id, occurrence_ids: [firstSourceOccurrence] }] }],
  });
  expect(await json(api, "get", requirementsPath(first.job_id))).toEqual(firstAccepted);
  expect(await app.requirementsReconciliation(requirement.normalized_demand.provenance.reconciliation_id)).toEqual(firstAudit);
  expect(audit.selection).toEqual(valid);
  expect(audit.authority_receipt.value).toEqual(valid);

  await app.upgradeSource();
  expect(await json(api, "get", requirementsPath(first.job_id))).toMatchObject({ requirements: firstAccepted.requirements });
  expect(await json(api, "get", requirementsPath(second.job_id))).toMatchObject({ requirements: accepted.requirements });
  expect(await app.requirementsReconciliation(peer.normalized_demand.provenance.reconciliation_id)).toEqual(audit);
  expect(app.external.calls.slice(callsBefore).map((call) => call.body["operation"])).toEqual([
    "requirements.extract", "requirements.match_catalog", "requirements.match_catalog", "requirements.match_catalog", "fit.qualification-batch",
  ]);
});
