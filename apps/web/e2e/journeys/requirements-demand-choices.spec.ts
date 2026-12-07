import { expect, json, modelCall, terminal, test } from "../harness/fixtures.js";
import { partitionRefreshPredecessor } from "../harness/upgrade-revisions.mjs";
import { baseline, createBaseline } from "./core-data.js";
import { authoredPartition, requirementsPath, retainedCapability, type NormalizedSnapshot } from "./consolidation-data.js";
import { qualificationBatchDecision, qualificationBindings } from "./qualification-data.js";
import { catalogContext, catalogMatching, catalogMemberMeaning, normalizationFingerprint, REFRESH_NORMALIZATION_PROMPT_VERSION,
  typedExtraction, type CatalogChoice, type OccurrenceRootSlot, type ReusableDemand } from "./requirements-data.js";
import { captureReusePosting } from "./reuse-data.js";

const predecessor = test.extend({ sourceRevision: partitionRefreshPredecessor });

predecessor("table comparisons bind each retained demand once and refuse foreign or ambiguous selections before publishing and assessing Fit", async ({ api, app }, info) => {
  await createBaseline(api, structuredClone(baseline));
  const repair = "Overhaul the pump assemblies.";
  const otherWording = "Perform overhauls on the pump assemblies.";
  const training = "Previous experience instructing apprentices.";
  const records = "Document the completed pump overhauls.";
  const skill = (localId: string, text: string): ReusableDemand => ({ localId, text, category: "skill" });
  const publish = async (slug: string, rows: ReusableDemand[], choices: Record<string, CatalogChoice>) => {
    const posting = await captureReusePosting(api, slug, rows.map(row => row.text).join("\n"));
    const request = api.post(requirementsPath(posting.job_id), { data: { expected_posting_revision: posting.revision, expected_revision: 0 } });
    const extraction = await modelCall(app, "requirements.extract");
    extraction.reply(typedExtraction(extraction, { requirements: rows }));
    const matching = await modelCall(app, "requirements.match_catalog");
    matching.reply(catalogMatching(matching, choices));
    const result = await request;
    expect(result.status(), await result.text()).toBe(200);
    return { id: posting.job_id, snapshot: await result.json() as NormalizedSnapshot };
  };
  const first = await publish("demand-choice-first", [skill("repair", repair), { localId: "trainer", text: training, category: "professional_experience" }],
    { repair: { verdict: "new" }, trainer: { verdict: "new" } });
  const firstRepair = first.snapshot.requirements.find(row => row.local_id === "repair")!;
  const trainer = first.snapshot.requirements.find(row => row.local_id === "trainer")!;
  const second = await publish("demand-choice-second", [skill("overhaul", otherWording)],
    { overhaul: { verdict: "equivalent", requirementId: firstRepair.requirement_id, demandDefinition: otherWording } });
  expect(second.snapshot.requirements[0]!.normalized_demand.demand_fingerprint).not.toBe(firstRepair.normalized_demand.demand_fingerprint);
  const third = await captureReusePosting(api, "demand-choice-third", `${repair}\n${records}`);
  const target = requirementsPath(third.job_id), data = { expected_posting_revision: third.revision, expected_revision: 0 };
  const failures = {
    ambiguous: "requirements_demand_reuse_invalid", absent: "requirements_demand_reuse_invalid", differentGroup: "requirements_demand_reuse_invalid",
    changedCategory: "requirements_demand_reuse_invalid", foreign: "model_schema_violation", bothDefinitionAndReference: "model_schema_violation",
    missingEvidence: "missing_source_citation", foreignOccurrence: "requirements_demand_source_invalid",
    missingCapabilityReuse: "model_schema_violation", ambiguousCapabilityReuse: "requirements_consolidation_reuse_invalid",
    foreignCapabilityReference: "model_schema_violation", crossRootCitation: "requirements_consolidation_reuse_invalid", reuseOnIncoming: "model_schema_violation",
    foreignMemberSlot: "model_schema_violation", missingOccurrenceSlot: "model_schema_violation",
  } as const;
  for (const choice of [...Object.keys(failures) as (keyof typeof failures)[], "valid"] as const) {
    const pending = api.post(target, { data });
    if (choice === "ambiguous") {
      const extracting = await modelCall(app, "requirements.extract");
      extracting.reply(typedExtraction(extracting, { requirements: [skill("repair", repair), skill("record", records)] }));
    }
    const matching = await modelCall(app, "requirements.match_catalog");
    expect(matching.body.prompt_version).toBe(REFRESH_NORMALIZATION_PROMPT_VERSION);
    const context = catalogContext(matching);
    const proposed = (id: string) => context.incoming.find(row => row.local_id === id)!;
    const shared = retainedCapability(matching, firstRepair.requirement_id, "shared");
    shared.memberIds.push(proposed("repair").member_id);
    const response = authoredPartition(matching, [shared,
      { groupId: "new", memberIds: [proposed("record").member_id], category: "skill", name: records, definition: records }], [
      { groupId: "shared", jobIds: [third.job_id], definition: repair, reuseDemandFingerprint: firstRepair.normalized_demand.demand_fingerprint },
      { groupId: "new", jobIds: [third.job_id], definition: records },
    ]);
    const slots = response.demand_groups;
    const source = context.accepted_demands.find(row => row.demand_fingerprint === firstRepair.normalized_demand.demand_fingerprint)!;
    const other = context.accepted_demands.find(row => row.demand_fingerprint === trainer.normalized_demand.demand_fingerprint)!;
    expect(source).toMatchObject({ definition: repair, group_member_ids: [firstRepair.requirement_id] });
    const group = (kind: string) => Object.entries(slots).find(([, slot]) => slot?.kind === kind)![0];
    const selected = group("select"), authored = group("author");
    const repairKey = context.members.find(row => row.member_id === firstRepair.requirement_id)!.source_id;
    const trainerKey = context.members.find(row => row.member_id === trainer.requirement_id)!.source_id;
    const choices = context.retained_demand_choices!;
    const expected = Object.entries(choices[repairKey]!).find(([, ref]) => ref === source.source_id);
    expect(expected).toBeDefined();
    expect(Object.values(choices[repairKey]!)).not.toContain(other.source_id);
    expect(choices[trainerKey]).toEqual({ 0: other.source_id });
    expect(slots[selected]).toMatchObject({ kind: "select", prior_demand_index: Number(expected![0]) });
    expect(slots[authored]).toMatchObject({ kind: "author", definition: records });
    expect(JSON.stringify(response)).not.toContain(firstRepair.normalized_demand.demand_fingerprint);
    const citations = slots[selected]!.citations;
    if (choice === "ambiguous") slots[selected] = { kind: "keep", citations };
    if (choice === "absent") slots[authored] = { kind: "keep", citations: slots[authored]!.citations };
    if (choice === "differentGroup") slots[authored] = { kind: "select", citations: slots[authored]!.citations, prior_demand_index: 0 };
    if (choice === "foreign") slots[selected] = { kind: "select", citations, prior_demand_source_id: context.catalog_inventory_source_id };
    const repairSlot = proposed("repair").model_source_id;
    const repairAssignment = response.member_slots[repairSlot]!;
    if (repairAssignment.kind !== "assigned") throw new Error("The incoming repair member must be assigned");
    const repairGroup = repairAssignment.capability_group_id;
    const retainedCore = response.capability_groups[repairGroup]!;
    if (retainedCore.kind !== "reuse") throw new Error("The accepted repair capability must be selected");
    expect(retainedCore).toEqual({ kind: "reuse", retained_source_id: repairKey,
      reason: expect.any(String), citations: expect.any(Array) });
    if (choice === "missingCapabilityReuse") delete retainedCore.retained_source_id;
    if (choice === "ambiguousCapabilityReuse") {
      const record = response.member_slots[proposed("record").model_source_id]!;
      if (record.kind !== "assigned") throw new Error("The incoming record member must be assigned");
      response.capability_groups[record.capability_group_id] = { ...retainedCore };
    }
    if (choice === "foreignCapabilityReference") retainedCore.retained_source_id = context.catalog_inventory_source_id;
    if (choice === "crossRootCitation") retainedCore.retained_source_id = trainerKey;
    if (choice === "reuseOnIncoming")
      response.member_slots[repairSlot] = { kind: "reuse", capability_group_id: repairGroup };
    if (choice === "foreignMemberSlot") {
      response.member_slots[trainerKey] = repairAssignment;
      delete response.member_slots[repairSlot];
    }
    if (choice === "missingOccurrenceSlot") delete response.occurrence_slots[context.occurrences[0]!.source_id];
    if (choice === "changedCategory") {
      const { name, definition } = catalogMemberMeaning(matching, firstRepair.requirement_id);
      response.capability_groups[repairGroup] = { kind: "author", name, definition, category: "professional_experience",
        reason: retainedCore.reason, citations: retainedCore.citations.filter(row => row.source_id !== repairKey) };
    }
    if (choice === "foreignOccurrence") citations.push(slots[authored]!.citations.find(row => row.source_id !== context.catalog_inventory_source_id)!);
    if (choice === "missingEvidence") slots[selected]!.citations = citations.filter(row => row.source_id === context.catalog_inventory_source_id);
    if (choice === "bothDefinitionAndReference") Object.assign(slots[selected]!, { definition: repair });
    matching.reply(response);
    const result = await pending;
    if (choice !== "valid") {
      expect(await result.json()).toMatchObject({ error: { code: failures[choice] } });
      expect(await json(api, "get", target)).toBeNull();
      expect(await json(api, "get", requirementsPath(second.id))).toEqual(second.snapshot);
      continue;
    }
    expect(result.status(), await result.text()).toBe(200);
    const saved = await result.json() as NormalizedSnapshot;
    const reused = saved.requirements.find(row => row.local_id === "repair")!;
    expect(reused.normalized_demand).toMatchObject({ definition: repair, demand_fingerprint: firstRepair.normalized_demand.demand_fingerprint });
    const unchanged = await json<NormalizedSnapshot>(api, "get", requirementsPath(first.id));
    expect(unchanged).toEqual(first.snapshot);
    const updated = await json<NormalizedSnapshot>(api, "get", requirementsPath(second.id));
    expect(updated).toEqual(second.snapshot);
    const audit = await app.requirementsReconciliation(reused.normalized_demand.provenance.reconciliation_id);
    expect(audit.selection).toEqual(response);
    expect(audit.authority_receipt.value).toEqual(response);
    const intermediate = audit.stored_report.intermediate_selection as {
      capabilities: { group_id: string; citations: OccurrenceRootSlot["citations"] }[];
      demands: (Omit<OccurrenceRootSlot, "kind"> & { bindings: { occurrence_ids: string[] }[] })[];
    };
    const expanded = structuredClone(response);
    expanded.member_slots = Object.fromEntries(context.incoming.map(row =>
      [row.member_id, response.member_slots[row.model_source_id]!]));
    expanded.member_slots[firstRepair.requirement_id] = { kind: "reuse", capability_group_id: repairGroup };
    expanded.occurrence_slots = {};
    for (const row of context.occurrences) {
      expect(response.occurrence_slots[row.source_id]).toEqual({ kind: "cited" });
      const owners = Object.entries(response.demand_groups).filter(([, group]) => group?.citations.some(ref => ref.source_id === row.source_id));
      expect(owners).toHaveLength(1);
      expanded.occurrence_slots[row.occurrence_id] = { kind: "assigned", demand_group_id: owners[0]![0] };
    }
    for (const [group, capability] of Object.entries(response.capability_groups)) {
      if (capability === null) continue;
      const citations = intermediate.capabilities.find(row => row.group_id === group)!.citations;
      if (capability.kind === "author") {
        const { kind: _kind, ...authored } = capability;
        expanded.capability_groups[group] = { ...authored, kind: "group", reuse_requirement_id: null, citations };
      }
      if (capability.kind === "reuse") {
        const [id] = Object.entries(expanded.member_slots).find(([, assignment]) =>
          assignment.kind === "reuse" && assignment.capability_group_id === group)!;
        const { category, name, definition } = catalogMemberMeaning(matching, id);
        const { retained_source_id: _source, ...selectedCore } = capability;
        expanded.capability_groups[group] = { ...selectedCore, kind: "group", category, name, definition, reuse_requirement_id: id, citations };
      }
    }
    for (const demand of intermediate.demands) {
      const assignment = expanded.occurrence_slots[demand.bindings[0]!.occurrence_ids[0]!]!;
      if (assignment.kind !== "assigned") throw new Error("The published demand must have a recorded occurrence assignment");
      expanded.demand_groups[assignment.demand_group_id] = { kind: "group", definition: demand.definition,
        reuse_demand_fingerprint: demand.reuse_demand_fingerprint, citations: demand.citations };
    }
    expect(audit.stored_report.partition_binding).toMatchObject({ raw_selection_fingerprint: normalizationFingerprint(response),
      expanded_group_selection_fingerprint: normalizationFingerprint(expanded), intermediate_fingerprint: normalizationFingerprint(intermediate) });
    await info.attach("demand-selection-bytes", { contentType: "application/json", body: JSON.stringify({
      request: Buffer.byteLength(JSON.stringify(matching.body)), selected: Buffer.byteLength(JSON.stringify(response)),
      equivalentFullSlots: Buffer.byteLength(JSON.stringify(expanded)),
    }) });
    const assessing = api.post(`/v1/jobs/${third.job_id}/fit/assess`, { data: { expected_revision: 0, prepare_coverage: false, prepare_wording: false } });
    const qualification = await modelCall(app, "fit.qualification-batch");
    expect(qualificationBindings(qualification).map(row => row.demand_fingerprint).sort()).toEqual(saved.requirements.map(row => row.normalized_demand.demand_fingerprint).sort());
    qualification.reply(qualificationBatchDecision(qualification, () => ({ kind: "missing" })));
    const assessed = await assessing;
    expect(assessed.status(), await assessed.text()).toBe(200);
    expect(await json(api, "get", `/v1/jobs/${third.job_id}/fit`)).toMatchObject({ current: true, qualifications_current: true,
      score: { summary: { assessed_count: 2 }, assessments: [{ contribution: { max_points: 1 } }, { contribution: { max_points: 1 } }] } });
    await app.upgradeSource();
    expect(await json(api, "get", target)).toMatchObject({ requirements: saved.requirements });
    expect(await app.requirementsReconciliation(reused.normalized_demand.provenance.reconciliation_id)).toEqual(audit);
  }
});


predecessor("an interrupted demand-choice comparison keeps its original run and never dispatches a replacement decision", async ({ api, app }) => {
  const description = "Inspect the completed work before a workshop reopens.";
  const job = await captureReusePosting(api, "interrupted-demand-choice", description);
  const data = { job_id: job.job_id, expected_posting_revision: job.revision, expected_revision: 0 };
  const start = () => api.post("/v1/actions/requirements.refresh", { headers: { "idempotency-key": "interrupted-demand-choice" }, data });
  const started = await start();
  expect(started.ok(), await started.text()).toBe(true);
  const { runId } = await started.json();
  const extraction = await modelCall(app, "requirements.extract");
  extraction.reply(typedExtraction(extraction, { requirements: [{ localId: "inspection", category: "skill", text: description }] }));
  const held = await modelCall(app, "requirements.match_catalog");
  expect(held.body.prompt_version).toBe(REFRESH_NORMALIZATION_PROMPT_VERSION);
  const count = app.external.calls.length;
  await app.restartWorker();
  expect(await terminal(api, runId)).toMatchObject({ status: "failed", errorCode: "requirements_consolidation_call_unsettled" });
  await app.upgradeSource();
  const replay = await start();
  expect(await replay.json()).toMatchObject({ runId, status: "failed" });
  expect(app.external.calls).toHaveLength(count);
  expect(await json(api, "get", requirementsPath(job.job_id))).toBeNull();
});
