import { action, completed, expect, json, modelCall, terminal, test, type ExternalCall } from "../harness/fixtures.js";
import { authoredPartition, requirementsPath, type NormalizedSnapshot } from "./consolidation-data.js";
import { baseline, createBaseline } from "./core-data.js";
import { qualificationBatchDecision, qualificationBindings } from "./qualification-data.js";
import { catalogContext, catalogMatching, catalogSource, REFRESH_NORMALIZATION_PROMPT_VERSION, typedExtraction } from "./requirements-data.js";
import { acceptReuseRequirements, captureReusePosting, type CapturedPosting } from "./reuse-data.js";

test("a refused dual occurrence assignment stays refused on replay and a new source-cited partition supplies both Fit criteria", async ({ api, app }) => {
  await createBaseline(api, structuredClone(baseline));
  const fields = ["Inspect the first stage of a repair.", "Inspect the final stage of a repair.", "Provide accurate estimates to customers."];
  const job = await captureReusePosting(api, "cited-occurrences", fields.join("\n"));
  const path = requirementsPath(job.job_id);
  const start = async (key: string) => {
    const res = await api.post("/v1/actions/requirements.refresh", { headers: { "idempotency-key": key },
      data: { job_id: job.job_id, expected_posting_revision: job.revision, expected_revision: 0 } });
    expect(res.ok(), await res.text()).toBe(true);
    return (await res.json()).runId as string;
  };
  const selection = (call: ExternalCall) => {
    const context = catalogContext(call);
    const rows = ["start", "finish", "estimate"].map(id => context.incoming.find(row => row.local_id === id)!);
    expect(rows.every(Boolean)).toBe(true);
    const groups = [{ groupId: "inspection", memberIds: [rows[0]!.member_id, rows[1]!.member_id], category: "skill" as const,
      name: "Repair inspection", definition: "Inspect the initial and final stages of repairs." },
    { groupId: "estimates", memberIds: [rows[2]!.member_id], category: "skill" as const, name: "Cost estimation", definition: fields[2]! }];
    const raw = authoredPartition(call, groups, groups.map(group => ({ groupId: group.groupId, definition: group.definition, jobIds: [job.job_id] })));
    const occurrence = rows[1]!.occurrence_id;
    const source = context.occurrences.find(row => row.occurrence_id === occurrence)!.source_id;
    const owners = Object.entries(raw.demand_groups).filter(([, demand]) => demand?.citations.some(ref => ref.source_id === source));
    expect(owners).toHaveLength(1);
    const [owner, demand] = owners[0]!;
    const other = Object.entries(raw.demand_groups).find(([key, value]) => value !== null && key !== owner)![0];
    return { raw, source, demand: demand!, other };
  };

  const first = await start("extra-assignment");
  const extraction = await modelCall(app, "requirements.extract");
  extraction.reply(typedExtraction(extraction, { requirements: ["start", "finish", "estimate"].map((localId, i) =>
    ({ localId, text: fields[i]!, category: "skill" })) }));
  const firstCall = await modelCall(app, "requirements.match_catalog");
  expect(firstCall.body.prompt_version).toBe(REFRESH_NORMALIZATION_PROMPT_VERSION);
  const previous = selection(firstCall);
  expect(previous.raw.occurrence_slots[previous.source]).toEqual({ kind: "cited" });
  Object.assign(previous.raw.occurrence_slots[previous.source]!, { demand_group_id: previous.other });
  firstCall.reply(previous.raw);
  const refused = await terminal(api, first);
  expect(refused).toMatchObject({ status: "failed", errorCode: "model_schema_violation" });
  expect(await json(api, "get", path)).toBeNull();
  const count = app.external.calls.length;
  expect(await start("extra-assignment")).toBe(first);
  expect(await terminal(api, first)).toMatchObject({ status: "failed", errorCode: "model_schema_violation" });
  expect(app.external.calls).toHaveLength(count);

  for (const choice of ["cross-capability", "supported"] as const) {
    const fresh = await start(choice);
    const call = await modelCall(app, "requirements.match_catalog");
    expect(call.body.prompt_version).toBe(REFRESH_NORMALIZATION_PROMPT_VERSION);
    const { raw, source, demand, other } = selection(call);
    expect(raw.occurrence_slots[source]).toEqual({ kind: "cited" });
    if (choice === "cross-capability") {
      const moved = demand.citations.filter(ref => ref.source_id === source);
      demand.citations = demand.citations.filter(ref => ref.source_id !== source);
      raw.demand_groups[other]!.citations.push(...moved);
    }
    call.reply(raw);
    const outcome = await terminal(api, fresh);
    if (choice === "supported") {
      expect(outcome.status).toBe("succeeded");
    } else {
      expect(outcome).toMatchObject({ status: "failed", errorCode: "requirements_demand_partition_invalid" });
      expect(await json(api, "get", path)).toBeNull();
    }
  }
  const saved = await json<NormalizedSnapshot>(api, "get", path);
  expect(saved.requirements).toHaveLength(3);
  expect(new Set(saved.requirements.map(r => r.extraction_determination_id)).size).toBe(1);
  const demands = new Set(saved.requirements.map(r => r.normalized_demand.demand_fingerprint));
  expect(demands.size).toBe(2);
  const pending = api.post(`/v1/jobs/${job.job_id}/fit/assess`, { data: { expected_revision: 0, prepare_wording: false, prepare_coverage: false } });
  const qualification = await modelCall(app, "fit.qualification-batch");
  expect(qualificationBindings(qualification).map(row => row.demand_fingerprint).sort()).toEqual([...demands].sort());
  qualification.reply(qualificationBatchDecision(qualification, () => ({ kind: "missing" })));
  expect((await pending).status()).toBe(200);
  expect(await json(api, "get", `/v1/jobs/${job.job_id}/fit`)).toMatchObject({ current: true, qualifications_current: true, score: { summary: { assessed_count: 2 } } });
  expect(app.external.calls.filter(c => c.body.operation === "requirements.extract")).toHaveLength(1);
});

test("scoped refresh uses the complete catalog and rejects retained mutations while fencing its own posting", async ({ api, app }) => {
  const priorText = "Inspect maintenance work and communicate the verified findings to customers.";
  const prior = await captureReusePosting(api, "scoped-accepted-peer", priorText);
  await acceptReuseRequirements(api, app, prior, [{ localId: "inspection", text: priorText }],
    { inspection: { verdict: "new" } });
  const retainedPath = requirementsPath(prior.job_id);
  const old = await json<NormalizedSnapshot>(api, "get", retainedPath);
  const oldRoot = old.requirements[0]!.requirement_id;
  await json(api, "patch", `/v1/jobs/${prior.job_id}`, { expectedRevision: prior.revision,
    description: "Current unrelated revision asks for French fluency." });
  const text = "Maintain independent fixture scheduling records.";
  const first = await captureReusePosting(api, "scoped-catalog-incoming", text);
  const targetPath = requirementsPath(first.job_id);
  const refresh = (posting: CapturedPosting) => action(api, "requirements.refresh", { job_id: posting.job_id,
    expected_posting_revision: posting.revision, expected_revision: 0 });
  const extract = async (value: string) => {
    const call = await modelCall(app, "requirements.extract");
    call.reply(typedExtraction(call, { requirements: [{ localId: "scheduling", text: value }] }));
  };
  const compare = async (posting: CapturedPosting) => {
    const call = await modelCall(app, "requirements.match_catalog");
    expect(call.body.prompt_version).toBe(REFRESH_NORMALIZATION_PROMPT_VERSION);
    const context = catalogContext(call);
    expect(context.matching_scope).toBe("job_refresh");
    expect(context.candidates).toEqual([{ requirement_id: oldRoot, revision: old.requirements[0]!.requirement_revision }]);
    expect(context.occurrences.map(row => row.job_id)).toEqual([posting.job_id]);
    expect(context.posting_sources).toHaveLength(1);
    expect(catalogSource(call, context.posting_sources[0]!.source_id)).toMatchObject({
      job_id: posting.job_id, revision: posting.revision, source_hash: posting.source_hash, text: posting.description,
    });
    const retained = context.members.find(row => row.requirement_id === oldRoot)!;
    expect(catalogSource(call, retained.source_id)).toMatchObject({ canonical: { requirement_id: oldRoot } });
    return { call, retained };
  };

  const invalid = await refresh(first);
  await extract(text);
  const refusal = await compare(first);
  const value = catalogMatching(refusal.call, { scheduling: { verdict: "new" } });
  const authored = Object.values(value.member_slots)[0]!;
  value.member_slots[refusal.retained.source_id] = authored;
  refusal.call.reply(value);
  expect(await terminal(api, invalid.runId)).toMatchObject({ status: "failed", errorCode: "model_schema_violation" });

  const race = await refresh(first);
  const held = await compare(first);
  const editedText = "Maintain independent fixture scheduling and capacity records.";
  const revised = await json<CapturedPosting>(api, "patch", `/v1/jobs/${first.job_id}`, {
    expectedRevision: first.revision, description: editedText,
  });
  held.call.reply(catalogMatching(held.call, { scheduling: { verdict: "new" } }));
  expect(await terminal(api, race.runId)).toMatchObject({ status: "failed", errorCode: "revision_conflict" });
  expect(await json(api, "get", targetPath)).toBeNull();

  const accepted = await refresh(revised);
  await extract(editedText);
  const matching = await compare(revised);
  matching.call.reply(catalogMatching(matching.call, { scheduling: { verdict: "new" } }));
  await completed(api, accepted.runId);
  const after = await json<NormalizedSnapshot>(api, "get", retainedPath);
  expect(after.requirements).toEqual(old.requirements);
  expect(after).toMatchObject({ revision: old.revision, posting_revision: prior.revision, stale: true });
  expect(await json(api, "get", targetPath)).toMatchObject({
    posting_revision: revised.revision, requirements: [expect.objectContaining({ name: expect.any(String) })],
  });
  const comparison = await app.requirementsReconciliation(accepted.runId);
  expect(comparison.stored_report.report).toMatchObject({
    scope: "job_refresh", affected_jobs: [{ job_id: revised.job_id, revision: 1 }],
  });
  expect(await json(api, "get", "/v1/requirements")).toMatchObject({ normalization: { ready: false }, aliases: {} });
});
