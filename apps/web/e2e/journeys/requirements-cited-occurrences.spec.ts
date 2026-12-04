import { action, completed, expect, json, modelCall, terminal, test, type ExternalCall } from "../harness/fixtures.js";
import { requirementsPath, type NormalizedSnapshot } from "./consolidation-data.js";
import { baseline, createBaseline } from "./core-data.js";
import { qualificationBatchDecision, qualificationBindings } from "./qualification-data.js";
import { qualifiedCatalogMatching, modelSources, QUALIFIED_MATCH_PROMPT, typedExtraction } from "./requirements-data.js";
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
  const selection = (call: ExternalCall) => qualifiedCatalogMatching(call, {
    start: { verdict: "new" }, finish: { verdict: "equivalent", incomingLocalId: "start" },
    estimate: { verdict: "new" },
  });

  const first = await start("extra-assignment");
  const extraction = await modelCall(app, "requirements.extract");
  extraction.reply(typedExtraction(extraction, { requirements: ["start", "finish", "estimate"].map((localId, i) =>
    ({ localId, text: fields[i]!, category: "skill" })) }));
  const firstCall = await modelCall(app, "requirements.match_catalog");
  expect(firstCall.body.prompt_version).toBe(QUALIFIED_MATCH_PROMPT);
  const previous = selection(firstCall);
  firstCall.reply({ decisions: [...previous.decisions, previous.decisions[0]] });
  const refused = await terminal(api, first);
  expect(refused).toMatchObject({ status: "failed", errorCode: "incomplete_catalog_matching" });
  expect(await json(api, "get", path)).toBeNull();
  const count = app.external.calls.length;
  expect(await start("extra-assignment")).toBe(first);
  expect(await terminal(api, first)).toMatchObject({ status: "failed", errorCode: "incomplete_catalog_matching" });
  expect(app.external.calls).toHaveLength(count);

  for (const choice of ["cross-capability", "supported"] as const) {
    const fresh = await start(choice);
    const call = await modelCall(app, "requirements.match_catalog");
    expect(call.body.prompt_version).toBe(QUALIFIED_MATCH_PROMPT);
    const raw = selection(call);
    if (choice === "cross-capability") raw.decisions[0]!.evidence_ref = raw.decisions[2]!.evidence_ref;
    call.reply(raw);
    const outcome = await terminal(api, fresh);
    if (choice === "supported") {
      expect(outcome.status).toBe("succeeded");
    } else {
      expect(outcome).toMatchObject({ status: "failed", errorCode: "missing_source_citation" });
      expect(await json(api, "get", path)).toBeNull();
    }
  }
  const saved = await json<NormalizedSnapshot>(api, "get", path);
  expect(saved.requirements).toHaveLength(2);
  expect(saved.requirements[0]).toMatchObject({ spans: [{ quote: fields[0] }, { quote: fields[1] }] });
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
    expect(call.body.prompt_version).toBe(QUALIFIED_MATCH_PROMPT);
    const context = call.body.context as { matching_scope: string; scope: string; candidates: { requirement_id: string; revision: number }[] };
    expect(context).toMatchObject({ matching_scope: "qualified_catalog", scope: "full_catalog",
      candidates: [{ requirement_id: oldRoot, revision: old.requirements[0]!.requirement_revision }] });
    const incoming = modelSources(call).find(source => source.source_id === "incoming:scheduling")!;
    expect(JSON.parse(incoming.text).posting_evidence).toMatchObject({ [Object.keys(JSON.parse(incoming.text).posting_evidence)[0]!]:
      { quote: posting.description } });
    return { call };
  };

  const invalid = await refresh(first);
  await extract(text);
  const refusal = await compare(first);
  const value = qualifiedCatalogMatching(refusal.call, { scheduling: { verdict: "new" } });
  refusal.call.reply({ decisions: value.decisions, retained_mutation: { requirement_id: oldRoot } });
  expect(await terminal(api, invalid.runId)).toMatchObject({ status: "failed", errorCode: "model_schema_violation" });

  const race = await refresh(first);
  const held = await compare(first);
  const editedText = "Maintain independent fixture scheduling and capacity records.";
  const revised = await json<CapturedPosting>(api, "patch", `/v1/jobs/${first.job_id}`, {
    expectedRevision: first.revision, description: editedText,
  });
  held.call.reply(qualifiedCatalogMatching(held.call, { scheduling: { verdict: "new" } }));
  expect(await terminal(api, race.runId)).toMatchObject({ status: "failed", errorCode: "revision_conflict" });
  expect(await json(api, "get", targetPath)).toBeNull();

  const accepted = await refresh(revised);
  await extract(editedText);
  const matching = await compare(revised);
  matching.call.reply(qualifiedCatalogMatching(matching.call, { scheduling: { verdict: "new" } }));
  await completed(api, accepted.runId);
  const after = await json<NormalizedSnapshot>(api, "get", retainedPath);
  expect(after.requirements).toEqual(old.requirements);
  expect(after).toMatchObject({ revision: old.revision, posting_revision: prior.revision, stale: true });
  expect(await json(api, "get", targetPath)).toMatchObject({
    posting_revision: revised.revision, requirements: [expect.objectContaining({ name: expect.any(String) })],
  });
  expect(await json(api, "get", targetPath)).toMatchObject({ normalization_provenance: {
    kind: QUALIFIED_MATCH_PROMPT, reconciliation_id: accepted.runId,
  } });
  expect(await json(api, "get", "/v1/requirements")).toMatchObject({ normalization: { ready: false }, aliases: {} });
});
