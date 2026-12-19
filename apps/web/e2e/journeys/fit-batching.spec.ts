import { createHash } from "node:crypto";
import { test, expect, json, modelCall, action, terminal, completed } from "../harness/fixtures.js";
import { baseline, createBaseline, type Profile } from "./core-data.js";
import { authoredQualificationBatchDecision, qualificationBatchDecision, qualificationKey, qualificationWireDecision, type QualificationBinding } from "./qualification-data.js";
import { captureReusePosting, acceptReuseRequirements, type CapturedPosting } from "./reuse-data.js";
import { catalogMatching, modelSources, qualifiedCatalogContext } from "./requirements-data.js";
import { createScoredFit, groupedCoverageDecision, impactPartition, refreshPayload, startRefresh, type GroupedCoverageContext, type PendingRefresh, type RefreshOperation } from "./fit-data.js";

const definitions = [
  { localId: "recovery", text: "Implement durable workflow recovery." },
  { localId: "ownership", text: "Establish review ownership for operational changes." },
];
const choices = { recovery: { verdict: "new" as const }, ownership: { verdict: "new" as const } };
type Assessment = {
  assessment_id: string; requirement_id: string; requirement_revision: number; determination_id: string;
  kind: string; rationale: string; requirement_citations: { source_id: string; quote: string }[];
  provenance: {
    receipt_id: string; prompt_version: string; accepted_result_fingerprint: string;
    qualification_result_fingerprint: string; provider: string; model: string; lane: string;
    citation_index_binding?: { inventory_fingerprint: string; raw_batch_fingerprint: string; raw_row_fingerprint: string };
  };
};
type Fit = { current: boolean; score: null | { revision: number; score: number; assessments: Assessment[] }; reused_qualifications?: number };
const fitPath = (job: CapturedPosting) => `/v1/jobs/${job.job_id}/fit`;
const assessBody = { expected_revision: 0, prepare_wording: false, prepare_coverage: false };
const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical)
  : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, entry]) => [key, canonical(entry)])) : value;
const fingerprint = (value: unknown) => createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");

async function cold(api: Parameters<typeof json>[0], app: Parameters<typeof modelCall>[0], slug: string, profile = baseline) {
  const { library } = await createBaseline(api, profile);
  const posting = await captureReusePosting(api, slug, definitions.map((row) => row.text).join("\n"));
  const { snapshot } = await acceptReuseRequirements(api, app, posting, definitions, choices);
  const achievement = library.roles[0]!.achievements[0]!;
  return { posting, snapshot, library, choose: (_binding: QualificationBinding) => ({ achievementIds: [achievement.achievement_id], evidenceSourceIds: [`evidence:${achievement.source_refs[0]!.source_id}`] }) };
}

test("Fit constrains achievement selections to the saved Profile inventory and preserves authoritative scores", async ({ api, app }) => {
  const seed = await cold(api, app, "achievement-selection");
  const path = fitPath(seed.posting);
  const history = await json(api, "get", `${path}/history`);
  const before = app.external.calls.length;
  const refused = api.post(`${path}/assess`, { data: assessBody });
  const invalidCall = await modelCall(app, "fit.qualification-batch");
  const invalid = qualificationBatchDecision(invalidCall, seed.choose);
  invalid.requirements[1]!.achievement_ids = ["invented-achievement-id"];
  invalidCall.reply(invalid);
  const refusal = await refused;
  const result = await refusal.json();
  expect(result).toMatchObject({ error: { code: "model_schema_violation" } });
  expect(await json(api, "get", `${path}/history`)).toEqual(history);
  expect((await json<Fit>(api, "get", path)).score).toBeNull();
  expect(app.external.calls).toHaveLength(before + 1);

  const assessing = api.post(`${path}/assess`, { data: assessBody });
  const validCall = await modelCall(app, "fit.qualification-batch");
  const schema = validCall.body["response_schema"] as {
    $defs: {
      SlottedIndexedQualification: { properties: { achievement_ids: { items: { enum: string[] } } } };
      RequirementCitation: { properties: { source_id: { type: "integer"; minimum: number; maximum: number } } };
      EvidenceCitation: { properties: { source_id: { type: "integer"; minimum: number; maximum: number } } };
    };
  };
  const acceptedAchievement = seed.library.roles[0]!.achievements[0]!;
  const offered = seed.library.roles.flatMap((role) => role.achievements.map((row) => row.achievement_id)).sort();
  expect(schema.$defs.SlottedIndexedQualification.properties.achievement_ids.items.enum).toEqual(offered);
  const sources = modelSources(validCall).map((row) => row.source_id);
  expect(validCall.body["context"]).toMatchObject({ qualification_citation_version: "fit-qualification-citation-indices-v1",
    qualification_citation_source_ids: sources });
  expect(schema.$defs.RequirementCitation.properties.source_id).toMatchObject({ type: "integer", minimum: 1, maximum: 2 });
  expect(schema.$defs.EvidenceCitation.properties.source_id).toMatchObject({ type: "integer", minimum: 3, maximum: sources.length });
  const valid = qualificationBatchDecision(validCall, seed.choose);
  validCall.reply(valid);
  const accepted = await assessing;
  expect(accepted.status(), await accepted.text()).toBe(200);
  const fit = await accepted.json() as Fit;
  expect(fit.current).toBe(true);
  expect(fit.score!.assessments).toHaveLength(2);
  for (const row of fit.score!.assessments) {
    expect(row).toMatchObject({ achievement_ids: [acceptedAchievement.achievement_id], provenance: {
      accepted_result_fingerprint: fingerprint(valid), receipt_id: row.determination_id,
    } });
  }
  const replay = await json<Fit>(api, "post", `${path}/assess`, { ...assessBody, expected_revision: fit.score!.revision });
  expect(replay.score).toEqual(fit.score);
  expect(app.external.calls).toHaveLength(before + 2);
});

test("an explicit HTTP Fit request recovers only missing qualifications after a settled API process exits", async ({ api, app }) => {
  const seed = await cold(api, app, "settled-api-exit");
  const shared = seed.snapshot.requirements.find((row) => row.local_id === "recovery")!.requirement_id;
  const remaining = seed.snapshot.requirements.find((row) => row.local_id === "ownership")!.requirement_id;
  const peer = await captureReusePosting(api, "settled-api-exit-peer", definitions[0]!.text);
  const peerRequirements = await acceptReuseRequirements(api, app, peer, [definitions[0]!], {}, { match: false });
  expect(peerRequirements.snapshot.requirements.map((row) => row.requirement_id)).toEqual([shared]);
  const offeredIds = (call: Awaited<ReturnType<typeof modelCall>>) =>
    (call.body["context"] as { requirements: QualificationBinding[] }).requirements.map((row) => row.requirement_id).sort();
  const setWeeklyLimit = async (limit: number | null) => {
    const settings = await json<{ revision: number }>(api, "get", "/v1/settings");
    await json(api, "patch", "/v1/settings", { expectedRevision: settings.revision, dailyBudgetUsd: 0, codexSharedWeeklyMaxUsedPercent: limit });
  };
  const quota = () => app.external.next({ match: (call) => call.body["operation"] === "providers.codex.subscription_usage" });
  await setWeeklyLimit(80);

  const interrupted = api.post(`${fitPath(seed.posting)}/assess`, { data: assessBody })
    .then((response) => response.status(), () => "interrupted");
  (await quota()).respond({ account: { type: "chatgpt", binding: "owned-codex-account" }, rateLimits: {
    limitId: "codex", primary: { windowDurationMins: 10080, resetsAt: Math.floor(Date.now() / 1000) + 86_400, usedPercent: 12 },
  } });
  const original = await modelCall(app, "fit.qualification-batch");
  expect(offeredIds(original)).toEqual([shared, remaining].sort());
  original.respond({ value: qualificationBatchDecision(original, seed.choose), usage: {
    input_tokens: 40, output_tokens: 20, cost_usd: 0.0001, estimated_credits_micros: 10,
  } });
  // The quota observation is requested after the gateway commits the provider reply.
  const afterSettlement = await quota();
  await app.restartApi();
  expect(await interrupted).toBe("interrupted");
  await expect.poll(() => afterSettlement.closed).toBe(true);
  const receipts = await app.fitProviderReceipts();
  expect(receipts).toEqual([expect.objectContaining({ ownerKey: expect.stringMatching(/^fit\.qualification:/),
    status: "succeeded", costUsd: 0.0001 })]);
  expect((await json<Fit>(api, "get", fitPath(seed.posting))).score).toBeNull();
  await setWeeklyLimit(null);

  const assessPeer = api.post(`${fitPath(peer)}/assess`, { data: assessBody });
  const peerBatch = await modelCall(app, "fit.qualification-batch");
  expect(offeredIds(peerBatch)).toEqual([shared]);
  peerBatch.reply(qualificationBatchDecision(peerBatch, seed.choose));
  expect((await assessPeer).status()).toBe(200);
  const peerFit = await json<Fit>(api, "get", fitPath(peer));
  expect(peerFit).toMatchObject({ current: true, score: { assessments: [{ requirement_id: shared }] } });

  const retry = api.post(`${fitPath(seed.posting)}/assess`, { data: assessBody });
  const retryBatch = await modelCall(app, "fit.qualification-batch");
  expect(offeredIds(retryBatch)).toEqual([remaining]);
  retryBatch.reply(qualificationBatchDecision(retryBatch, seed.choose));
  expect((await retry).status()).toBe(200);
  const recovered = await json<Fit>(api, "get", fitPath(seed.posting));
  expect(recovered.current).toBe(true);
  expect(recovered.score!.assessments.find((row) => row.requirement_id === shared)).toMatchObject({
    assessment_id: peerFit.score!.assessments[0]!.assessment_id,
    provenance: peerFit.score!.assessments[0]!.provenance,
  });
  expect(recovered.score!.assessments.every((row) => row.determination_id !== receipts[0]!.receiptId)).toBe(true);
  expect(await app.fitProviderReceipts()).toEqual(expect.arrayContaining(receipts));
  expect(app.external.calls.filter((call) => call.body["operation"] === "fit.qualification-batch")).toHaveLength(3);
});

test("Fit uses bounded citation indices for a large Profile and retains exact sources and raw provenance", async ({ api, app }) => {
  const profile = structuredClone(baseline);
  profile.resume.skill_categories.push(...Array.from({ length: 360 }, (_, index) => ({
    id: `synthetic-skill-${index}`, label: `Synthetic skill ${index}`, items: [`Declared source ${index}`],
  })));
  const seed = await cold(api, app, "indexed-citations", profile);
  const pending = api.post(`${fitPath(seed.posting)}/assess`, { data: assessBody });
  const batch = await modelCall(app, "fit.qualification-batch");
  const sourceIds = modelSources(batch).map((source) => source.source_id);
  expect(modelSources(batch).filter((source) => source.source_id.startsWith("evidence:") && source.text.includes("Declared source"))).toHaveLength(360);
  expect(batch.body["context"]).toMatchObject({
    qualification_citation_version: "fit-qualification-citation-indices-v1",
    qualification_citation_source_ids: sourceIds,
  });
  const schema = batch.body["response_schema"] as {
    $defs: Record<string, { properties: { source_id: unknown } }>;
  };
  expect(schema.$defs["RequirementCitation"]!.properties.source_id).toMatchObject({ type: "integer", minimum: 1, maximum: 2 });
  expect(schema.$defs["EvidenceCitation"]!.properties.source_id).toMatchObject({ type: "integer", minimum: 3, maximum: sourceIds.length });
  const authored = authoredQualificationBatchDecision(batch, seed.choose);
  const wire = qualificationWireDecision(batch, authored);
  batch.reply(wire);
  const accepted = await pending;
  expect(accepted.status(), await accepted.text()).toBe(200);
  const fit = await accepted.json() as Fit;
  expect(fit.current).toBe(true);
  expect(fit.score!.assessments).toHaveLength(2);
  for (const row of fit.score!.assessments) {
    const index = authored.requirements.findIndex((entry) => entry.requirement_id === row.requirement_id);
    expect(index).toBeGreaterThanOrEqual(0);
    expect(row).toMatchObject({
      requirement_citations: authored.requirements[index]!.requirement_citations,
      evidence_refs: authored.requirements[index]!.evidence.map(({ source_id, quote }) => ({
        source_id: source_id.slice("evidence:".length),
        revision: seed.library.roles[0]!.achievements[0]!.source_refs[0]!.revision,
        quote,
      })),
      provenance: {
        accepted_result_fingerprint: fingerprint(wire),
        citation_index_binding: {
          inventory_fingerprint: fingerprint(sourceIds), raw_batch_fingerprint: fingerprint(wire),
          raw_row_fingerprint: fingerprint(wire.requirements[index]),
        },
      },
    });
  }
});

test.describe("permission transport preserves accepted authority", () => {
test("Fit batches cold requirements once, shares exact receipts and reuses only current authority across Jobs", async ({ api, app }, testInfo) => {
  const seed = await cold(api, app, "batch-cold");
  const before = app.external.calls.length;
  const pending = api.post(`${fitPath(seed.posting)}/assess`, { data: assessBody });
  const batch = await modelCall(app, "fit.qualification-batch");
  const context = batch.body["context"] as { requirements: QualificationBinding[]; achievements: unknown[] };
  expect(context.requirements.map((row) => row.requirement_id).sort()).toEqual(seed.snapshot.requirements.map((row) => row.requirement_id).sort());
  const authored = authoredQualificationBatchDecision(batch, seed.choose);
  // Ordering is not authority: the complete reversed partition is still valid.
  authored.requirements.reverse();
  const response = qualificationWireDecision(batch, authored);
  batch.reply(response);
  const accepted = await pending;
  expect(accepted.status(), await accepted.text()).toBe(200);
  const first = await accepted.json() as Fit;
  expect(first.current).toBe(true);
  expect(first.score!.assessments).toHaveLength(2);
  expect(first.score!.score).toBe(10);
  expect(new Set(first.score!.assessments.map((row) => row.determination_id)).size).toBe(1);
  expect(new Set(first.score!.assessments.map((row) => row.assessment_id)).size).toBe(2);
  for (const row of first.score!.assessments) {
    const decision = authored.requirements.find((item) => item.requirement_id === row.requirement_id)!;
    expect(row.provenance).toMatchObject({ receipt_id: row.determination_id, prompt_version: "fit-qualification-batch-v4-demand", lane: "scoring", accepted_result_fingerprint: fingerprint(response), qualification_result_fingerprint: fingerprint(decision) });
    expect(row.requirement_revision).toBe(Number(decision.requirement_revision));
    expect(row.requirement_citations).toEqual(decision.requirement_citations);
    expect(row.requirement_citations[0]!.source_id).toBe("requirement:" + qualificationKey({ ...decision, demand_fingerprint: decision.demand_fingerprint ?? null }));
  }
  expect(app.external.calls.slice(before).map((call) => call.body["operation"])).toEqual(["fit.qualification-batch"]);
  const factualSources = modelSources(batch).filter((row) => row.source_id.startsWith("evidence:"));
  expect(factualSources.length).toBeGreaterThan(1);
  expect(new Set(factualSources.map((row) => row.source_id)).size).toBe(factualSources.length);

  const beforeSameJobReuse = app.external.calls.length;
  const sameJob = await json<Fit>(api, "post", `${fitPath(seed.posting)}/assess`, { ...assessBody, expected_revision: first.score!.revision });
  expect(sameJob.score).toEqual(first.score);
  expect(sameJob.current).toBe(true);
  expect(app.external.calls).toHaveLength(beforeSameJobReuse);

  const second = await captureReusePosting(api, "batch-exact-peer", definitions.map((row) => row.text).join("\n"));
  // The same body and exact standards reuse both accepted Requirements receipts.
  const peerRequirements = await acceptReuseRequirements(api, app, second, definitions, {}, { extract: false, match: false });
  expect(peerRequirements.snapshot.requirements.map(row => row.requirement_id).sort()).toEqual(
    seed.snapshot.requirements.map(row => row.requirement_id).sort());
  const beforeExact = app.external.calls.length;
  const reused = await json<Fit>(api, "post", `${fitPath(second)}/assess`, assessBody);
  expect(reused.score!.assessments.map((row) => row.assessment_id).sort()).toEqual(first.score!.assessments.map((row) => row.assessment_id).sort());
  expect(reused.score!.assessments.map((row) => row.provenance)).toEqual(first.score!.assessments.map((row) => row.provenance));
  expect(app.external.calls).toHaveLength(beforeExact);

  const extra = { localId: "import", text: "Build a versioned data import tool." };
  const mixedDefinitions = [...definitions, extra];
  const mixed = await captureReusePosting(api, "batch-mixed-peer", mixedDefinitions.map((row) => row.text).join("\n"));
  const mixedRequirements = await acceptReuseRequirements(api, app, mixed, mixedDefinitions, { import: { verdict: "new" } });
  const missingId = mixedRequirements.snapshot.requirements[2]!.requirement_id;
  const beforeMixed = app.external.calls.length;
  const assessingMixed = api.post(`${fitPath(mixed)}/assess`, { data: assessBody });
  const onlyMissing = await modelCall(app, "fit.qualification-batch");
  const wire = onlyMissing.body["context"] as { context_transport_version: string; context_transport_binding: Record<string, unknown>; permission_scopes: unknown[] };
  expect(wire.context_transport_version).toBe("fit-permission-scopes-v1");
  expect(wire.permission_scopes).toHaveLength(1);
  expect((onlyMissing.body["context"] as { requirements: QualificationBinding[] }).requirements.map((row) => row.requirement_id)).toEqual([missingId]);
  onlyMissing.reply(qualificationBatchDecision(onlyMissing, () => ({ kind: "missing" })));
  expect((await assessingMixed).status()).toBe(200);
  const mixedFit = await json<Fit>(api, "get", fitPath(mixed));
  for (const row of first.score!.assessments) expect(mixedFit.score!.assessments.find((item) => item.requirement_id === row.requirement_id)).toMatchObject({ assessment_id: row.assessment_id, provenance: row.provenance });
  expect(mixedFit.score!.assessments.find((row) => row.requirement_id === missingId)).toMatchObject({ kind: "missing" });
  expect(app.external.calls.slice(beforeMixed).map((call) => call.body["operation"])).toEqual(["fit.qualification-batch"]);
  expect(mixedFit.score!.assessments.find((row) => row.requirement_id === missingId)!.provenance).toMatchObject({ context_transport_binding: wire.context_transport_binding });
  await testInfo.attach("qualification-permission-transport", { contentType: "application/json",
    body: Buffer.from(JSON.stringify({ acceptedRetained: true, binding: wire.context_transport_binding }, null, 2)) });
});
});

async function saveChangedFacts(api: Parameters<typeof json>[0]) {
  const profile = await json<Profile>(api, "get", "/v1/profile");
  return json<Profile>(api, "patch", "/v1/profile", { expectedProfileVersion: profile.profileVersion,
    profile: { ...profile.profile, resume: { ...profile.profile.resume, experience_entries: profile.profile.resume.experience_entries.map((row, index) => index === 0 ? { ...row, summary: "Operated production service recovery with reviewed incident ownership." } : row) } },
  });
}

test("a new Job initially batches historical and unseen qualifications after a factual role edit without refreshing old scores", async ({ api, app }) => {
  const seed = await createScoredFit(api, app, "historical-initial-old");
  const oldJob = seed.posting as CapturedPosting;
  const oldFit = await json<Fit>(api, "get", fitPath(oldJob));
  const oldHistory = await json(api, "get", `${fitPath(oldJob)}/history`);
  const sharedId = seed.requirements.requirements[0]!.requirement_id;
  const beforeSave = app.external.calls.length;
  const changed = await saveChangedFacts(api);
  expect(changed.profileVersion).toBeGreaterThan(seed.profile.profileVersion);
  expect((await json<Fit>(api, "get", fitPath(oldJob))).current).toBe(false);
  await json(api, "get", "/v1/fit/refresh/pending");
  expect(app.external.calls).toHaveLength(beforeSave);
  expect((await json<{ runs: unknown[] }>(api, "get", "/v1/action-runs?action=fit.refresh")).runs).toEqual([]);

  // A current unrelated Job makes the fixed-set boundary observable: the new
  // Job may not reassess this catalog authority or rewrite its accepted score.
  const unrelatedDefinitions = [{ localId: "checklists", text: "Document operational release checklists." }];
  const unrelated = await captureReusePosting(api, "historical-initial-unrelated", unrelatedDefinitions[0]!.text);
  const unrelatedRequirements = await acceptReuseRequirements(api, app, unrelated, unrelatedDefinitions, { checklists: { verdict: "new" } });
  const unrelatedRun = await action(api, "fit.assess", { job_id: unrelated.job_id, ...assessBody });
  const unrelatedBatch = await modelCall(app, "fit.qualification-batch");
  unrelatedBatch.reply(qualificationBatchDecision(unrelatedBatch, () => ({ kind: "missing" })));
  await completed(api, unrelatedRun.runId);
  const unrelatedFit = await json<Fit>(api, "get", fitPath(unrelated));
  expect(unrelatedFit.current).toBe(true);

  const incoming = [{ localId: "recovery", text: "Implement and maintain durable workflow recovery." },
    { localId: "import", text: "Build a versioned data import tool." }];
  const newJob = await captureReusePosting(api, "historical-initial-new", incoming.map((row) => row.text).join("\n"));
  const requirements = await acceptReuseRequirements(api, app, newJob, incoming, {
    import: { verdict: "new" },
  });
  expect((await json<Fit>(api, "get", fitPath(newJob))).score).toBeNull();
  const beforeInitial = app.external.calls.length;
  const initial = await action(api, "fit.assess", { job_id: newJob.job_id, ...assessBody });
  const batch = await modelCall(app, "fit.qualification-batch");
  const ids = (batch.body["context"] as { requirements: QualificationBinding[] }).requirements.map((row) => row.requirement_id).sort();
  expect(ids).toEqual(requirements.snapshot.requirements.map((row) => row.requirement_id).sort());
  expect(ids).toContain(sharedId);
  expect(ids).not.toContain(unrelatedRequirements.snapshot.requirements[0]!.requirement_id);
  batch.reply(qualificationBatchDecision(batch, (binding) => {
    const achievement = binding.requirement_id === sharedId ? seed.library.roles[0]!.achievements[0]! : seed.library.roles[1]!.achievements[0]!;
    return { achievementIds: [achievement.achievement_id], evidenceSourceIds: [`evidence:${achievement.source_refs[0]!.source_id}`] };
  }));
  const accepted = await completed(api, initial.runId);
  expect(accepted.result).toMatchObject({ reuse: { reused_qualifications: 0, assessed_qualifications: 2, score_reused: false } });
  const current = await json<Fit>(api, "get", fitPath(newJob));
  expect(current.current).toBe(true);
  expect(current.score!.revision).toBe(1);
  expect(current.score!.assessments).toHaveLength(2);
  expect(current.score!.assessments.find((row) => row.requirement_id === sharedId)!.assessment_id).not.toBe(oldFit.score!.assessments[0]!.assessment_id);
  expect(new Set(current.score!.assessments.map((row) => row.determination_id)).size).toBe(1);
  expect(app.external.calls.slice(beforeInitial).map((call) => call.body["operation"])).toEqual(["fit.qualification-batch"]);

  const beforeOldRetry = app.external.calls.length;
  for (const force of [false, true]) {
    const refused = await api.post(`${fitPath(oldJob)}/assess`, { data: { ...assessBody, expected_revision: oldFit.score!.revision, force } });
    expect(refused.status()).toBe(409);
    expect(await refused.json()).toMatchObject({ error: { code: "fit_refresh_required" } });
  }
  expect(app.external.calls).toHaveLength(beforeOldRetry);
  expect((await json<Fit>(api, "get", fitPath(oldJob)))).toMatchObject({ current: false, score: oldFit.score });
  expect(await json(api, "get", `${fitPath(oldJob)}/history`)).toEqual(oldHistory);
  expect(await json<Fit>(api, "get", fitPath(unrelated))).toEqual(unrelatedFit);

  const beforeExact = app.external.calls.length;
  const retry = await action(api, "fit.assess", { job_id: newJob.job_id, ...assessBody, expected_revision: current.score!.revision });
  const reused = await completed(api, retry.runId);
  expect(reused.result).toMatchObject({ reuse: { reused_qualifications: 2, assessed_qualifications: 0, score_reused: true }, score: current.score });
  expect(await json<Fit>(api, "get", fitPath(newJob))).toEqual(current);
  expect(app.external.calls).toHaveLength(beforeExact);
});

test("the uncapped scoring lane admits independent Fit actions concurrently", async ({ api, app }) => {
  const { library } = await createBaseline(api);
  const settings = await json<{ revision: number }>(api, "get", "/v1/settings");
  await json(api, "patch", "/v1/settings", { expectedRevision: settings.revision, dailyBudgetUsd: 0 });
  const jobs = [];
  for (const demand of definitions) {
    const posting = await captureReusePosting(api, "uncapped-score-" + demand.localId, demand.text);
    await acceptReuseRequirements(api, app, posting, [demand], { [demand.localId]: { verdict: "new" } });
    jobs.push(posting);
  }
  const runs = await Promise.all(jobs.map(job => action(api, "fit.assess", { job_id: job.job_id, ...assessBody })));
  const held = await Promise.all(runs.map(() => modelCall(app, "fit.qualification-batch")));
  const telemetry = await json<{ modelLanes: unknown }>(api, "get", "/v1/telemetry/pipeline");
  expect(telemetry.modelLanes).toMatchObject({ lanes: expect.arrayContaining([
    expect.objectContaining({ lane: "scoring", active: 2, capacity: null, unresolved: 0, availableCapacity: null }),
  ]) });
  const achievement = library.roles[0]!.achievements[0]!;
  for (const call of held) {
    call.reply(qualificationBatchDecision(call, () => ({ achievementIds: [achievement.achievement_id],
      evidenceSourceIds: ["evidence:" + achievement.source_refs[0]!.source_id] })));
  }
  await Promise.all(runs.map(run => completed(api, run.runId)));
  for (const job of jobs) expect(await json(api, "get", fitPath(job))).toMatchObject({ current: true, score: { revision: 1 } });
  const receipts = await app.fitProviderReceipts();
  expect(new Set(receipts.map(row => row.receiptId)).size).toBe(2);
  expect(receipts.every(row => row.status === "succeeded" && row.costUsd === 0.0001 && row.ownerKey !== null)).toBe(true);
});

test("concurrent initial Job fits share one paid qualification and preserve historical evidence", async ({ api, app }) => {
  const seed = await createScoredFit(api, app, "historical-head-old");
  const oldHistory = await json(api, "get", `/v1/jobs/${seed.posting.job_id}/fit/history`);
  await saveChangedFacts(api);
  const settings = await json<{ revision: number }>(api, "get", "/v1/settings");
  await json(api, "patch", "/v1/settings", { expectedRevision: settings.revision, dailyBudgetUsd: 0, laneConcurrency: { scoring: 2 } });
  const sharedId = seed.requirements.requirements[0]!.requirement_id;
  const requirement = [{ localId: "recovery", text: "Implement and maintain durable workflow recovery." }];
  const jobs = [];
  for (const suffix of ["first", "second"]) {
    const posting = await captureReusePosting(api, `historical-head-${suffix}`, `${requirement[0]!.text}\nAuthored ${suffix} source context.`);
    const { snapshot } = await acceptReuseRequirements(api, app, posting, requirement, {}, { match: false });
    expect(snapshot.requirements.map(row => row.requirement_id)).toEqual([sharedId]);
    jobs.push(posting);
  }
  const before = app.external.calls.length;
  const first = await action(api, "fit.assess", { job_id: jobs[0]!.job_id, ...assessBody });
  const firstBatch = await modelCall(app, "fit.qualification-batch");
  const second = await action(api, "fit.assess", { job_id: jobs[1]!.job_id, ...assessBody });
  expect(second.runId).not.toBe(first.runId);
  await expect.poll(async () => (await json<{ status: string }>(api, "get", `/v1/action-runs/${second.runId}`)).status).toBe("running");
  expect((firstBatch.body["context"] as { requirements: QualificationBinding[] }).requirements.map(row => row.requirement_id)).toEqual([sharedId]);
  const achievement = seed.library.roles[0]!.achievements[0]!;
  firstBatch.reply(qualificationBatchDecision(firstBatch, () => ({ achievementIds: [achievement.achievement_id], evidenceSourceIds: [`evidence:${achievement.source_refs[0]!.source_id}`] })));
  await Promise.all([completed(api, first.runId), completed(api, second.runId)]);
  const [winner, follower] = await Promise.all(jobs.map(job => json<Fit>(api, "get", fitPath(job))));
  expect(winner!.current).toBe(true);
  const shared = winner!.score!.assessments[0]!;
  expect(follower).toMatchObject({ current: true, score: { assessments: [{
    requirement_id: sharedId, assessment_id: shared.assessment_id, determination_id: shared.determination_id,
  }] } });
  const library = await json<{ requirements: { requirement_id: string; assessment: Assessment | null }[] }>(api, "get", "/v1/fit/requirement-library");
  expect(library.requirements.find((row) => row.requirement_id === sharedId)!.assessment).toMatchObject({ assessment_id: shared.assessment_id, determination_id: shared.determination_id, current: true });
  expect(await json(api, "get", `/v1/jobs/${seed.posting.job_id}/fit/history`)).toEqual(oldHistory);
  expect((await json<Fit>(api, "get", `/v1/jobs/${seed.posting.job_id}/fit`)).current).toBe(false);
  expect(app.external.calls.slice(before).map((call) => call.body["operation"])).toEqual(["fit.qualification-batch"]);
});

test("overlapping wording checks across two jobs share one accepted coverage receipt", async ({ api, app }) => {
  const { library } = await createBaseline(api);
  const settings = await json<{ revision: number }>(api, "get", "/v1/settings");
  await json(api, "patch", "/v1/settings", { expectedRevision: settings.revision, dailyBudgetUsd: 0, laneConcurrency: { scoring: 2 } });
  const requirement = definitions[0]!;
  const original = await captureReusePosting(api, "overlapping-wording", requirement.text);
  const { snapshot } = await acceptReuseRequirements(api, app, original, [requirement], { recovery: { verdict: "new" } });
  const other = await captureReusePosting(api, "overlapping-wording-other-job", `${requirement.text}\nA separate posting.`);
  const peer = await acceptReuseRequirements(api, app, other, [requirement], {}, { match: false });
  expect(peer.snapshot.requirements[0]!.requirement_id).toBe(snapshot.requirements[0]!.requirement_id);
  const achievement = library.roles[0]!.achievements[0]!;
  const evidenceSourceId = `evidence:${achievement.source_refs[0]!.source_id}`;
  const before = app.external.calls.length;
  const first = await action(api, "fit.assess", { job_id: original.job_id, ...assessBody, prepare_coverage: true });
  const qualification = await modelCall(app, "fit.qualification-batch");
  qualification.reply(qualificationBatchDecision(qualification, () => ({ achievementIds: [achievement.achievement_id], evidenceSourceIds: [evidenceSourceId] })));
  const firstCall = await modelCall(app, "fit.wording-coverage-grouped");
  const second = await action(api, "fit.assess", { job_id: other.job_id, ...assessBody, prepare_coverage: true });
  await expect.poll(async () => (await json<Fit>(api, "get", fitPath(other))).score?.revision).toBe(1);
  const { approved_variants: variants } = (firstCall.body["context"] as GroupedCoverageContext).binding;
  const answer = { evidenceSourceId, status: "covered", action: "reuse_approved", reusableVariantId: variants[0]!.variant_id } as const;
  firstCall.reply(groupedCoverageDecision(firstCall, answer));
  const [assessed, reused] = await Promise.all([completed(api, first.runId), completed(api, second.runId)]);
  expect(assessed.result).toMatchObject({ coverage_preparation: { assessed_groups: 1, reused_groups: 0 } });
  expect(reused.result).toMatchObject({ coverage_preparation: { assessed_groups: 0, reused_groups: 1 } });
  const receipts = await app.wordingCoverageReceipts();
  expect(receipts).toHaveLength(1);
  expect(receipts[0]).toMatchObject({ status: "succeeded", ownerKey: expect.stringContaining(first.runId) });
  for (const job of [original, other]) {
    expect(await json(api, "get", `${fitPath(job)}/coverage`)).toMatchObject({ coverage: { relations: [
      expect.objectContaining({ covered: true, determination_id: receipts[0]!.receiptId }),
    ] } });
  }
  expect(app.external.calls.slice(before).map((call) => call.body["operation"])).toEqual(["fit.qualification-batch", "fit.wording-coverage-grouped"]);
});

test("durable wording coverage waits for scoring capacity and cancels without spending", async ({ api, app }) => {
  const seed = await createScoredFit(api, app, "coverage-capacity");
  const settings = await json<{ revision: number }>(api, "get", "/v1/settings");
  await json(api, "patch", "/v1/settings", { expectedRevision: settings.revision, dailyBudgetUsd: 0, laneConcurrency: { scoring: 1 } });
  const text = "Lead an independent operational ownership review.";
  const holder = await captureReusePosting(api, "coverage-capacity-holder", text);
  const holderRequirements = await acceptReuseRequirements(api, app, holder, [{ localId: "ownership", text }], { ownership: { verdict: "new" } });
  const first = await action(api, "fit.assess", { job_id: holder.job_id, ...assessBody });
  const held = await modelCall(app, "fit.qualification-batch");
  const payload = { job_id: seed.posting.job_id, prepare_wording: false };
  const continuing = await action(api, "fit.refresh_coverage", payload);
  await expect.poll(async () => (await json<{ events: { payload: unknown }[] }>(api, "get",
    `/v1/events?aggregateId=${continuing.runId}&type=FitCoverageWaitingForCapacity`)).events.map(event => event.payload))
    .toEqual([{ jobId: seed.posting.job_id, reason: "model_lane_busy" }]);
  const peer = await action(api, "fit.refresh_coverage", payload);
  const cancelled = await action(api, "fit.refresh_coverage", payload);
  for (const { runId } of [peer, cancelled]) {
    await expect.poll(async () => (await json<{ status: string }>(api, "get", `/v1/action-runs/${runId}`)).status).toBe("running");
  }
  const calls = app.external.calls.length;
  await json(api, "post", `/v1/action-runs/${cancelled.runId}/cancel`, {});
  expect(await terminal(api, cancelled.runId)).toMatchObject({ status: "cancelled", errorCode: "action_cancelled" });
  expect(app.external.calls).toHaveLength(calls);

  const achievement = seed.library.roles[0]!.achievements[0]!;
  const evidenceSourceId = `evidence:${achievement.source_refs[0]!.source_id}`;
  held.reply(qualificationBatchDecision(held, () => ({ achievementIds: [achievement.achievement_id], evidenceSourceIds: [evidenceSourceId] })));
  const coverage = await modelCall(app, "fit.wording-coverage-grouped");
  const { approved_variants: variants, requirements } = (coverage.body["context"] as GroupedCoverageContext).binding;
  expect(requirements.map(row => row.requirement_id).sort()).toEqual([
    seed.requirements.requirements[0]!.requirement_id, holderRequirements.snapshot.requirements[0]!.requirement_id,
  ].sort());
  coverage.reply(groupedCoverageDecision(coverage, { evidenceSourceId, status: "covered", action: "reuse_approved",
    reusableVariantId: variants[0]!.variant_id }));
  const [, checked, reused] = await Promise.all([completed(api, first.runId), completed(api, continuing.runId), completed(api, peer.runId)]);
  expect(checked).toMatchObject({ result: { coverage_preparation: { assessed_groups: 1, reused_groups: 0 } } });
  expect(reused).toMatchObject({ result: { coverage_preparation: { assessed_groups: 0, reused_groups: 1 } } });
  expect(app.external.calls.slice(calls).map(call => call.body["operation"])).toEqual(["fit.wording-coverage-grouped"]);
  expect(await json(api, "get", fitPath(seed.posting))).toMatchObject({ current: true, coverage: {
    relations: expect.arrayContaining([expect.objectContaining({ covered: true })]),
  } });
});

for (const defect of ["schema", "incomplete", "duplicate", "foreign requirement", "foreign achievement", "uncited achievement", "foreign requirement citation", "cross-row citation", "non-verbatim evidence", "stale revision"] as const) {
  test(`Fit qualification batch ${defect} publishes no partial authority and keeps accepted scores`, async ({ api, app }) => {
    const seed = await createScoredFit(api, app, `batch-guard-${defect.replaceAll(" ", "-")}`, { twoRequirements: true });
    const original = await json<Fit>(api, "get", fitPath(seed.posting as CapturedPosting));
    const profile = await json<Profile>(api, "get", "/v1/profile");
    await json(api, "patch", "/v1/profile", { expectedProfileVersion: profile.profileVersion, profile: { ...profile.profile, resume: { ...profile.profile.resume, experience_entries: profile.profile.resume.experience_entries.map((row, index) => index === 0 ? { ...row, summary: "Maintained services with reviewed recovery evidence: Synthetic Batch Guard Change." } : row) } } });
    const pending = await json<PendingRefresh>(api, "get", "/v1/fit/refresh/pending");
    const before = app.external.calls.length;
    const run = await startRefresh(api, { ...refreshPayload(pending), prepare_wording: false }, `batch-invalid-${defect}`);
    const impact = await modelCall(app, "fit.catalog-impact");
    impact.reply(impactPartition(impact, Object.fromEntries(seed.requirements.requirements.map((row) => [row.requirement_id, "affected" as const]))));
    const batch = await modelCall(app, "fit.qualification-batch");
    const achievement = seed.library.roles[0]!.achievements[0]!;
    const response = qualificationBatchDecision(batch, () => ({ achievementIds: [achievement.achievement_id], evidenceSourceIds: [`evidence:${achievement.source_refs[0]!.source_id}`] }));
    const first = response.requirements[0]!;
    if (defect === "schema") Object.assign(response.requirements[1]!, { kind: "unoffered-support-kind" });
    if (defect === "incomplete") response.requirements.pop();
    if (defect === "duplicate") response.requirements[1] = structuredClone(first);
    if (defect === "foreign requirement") Object.assign(response.requirements[1]!, { requirement_id: "unrequested-canonical-requirement" });
    if (defect === "foreign achievement") response.requirements[1]!.achievement_ids = ["unrequested-achievement"];
    if (defect === "uncited achievement") response.requirements[1]!.achievement_ids = [seed.library.roles[1]!.achievements[0]!.achievement_id];
    if (defect === "foreign requirement citation") response.requirements[1]!.requirement_citations[0]!.source_id += "-unoffered";
    if (defect === "cross-row citation") response.requirements[1]!.requirement_citations = structuredClone(first.requirement_citations);
    if (defect === "non-verbatim evidence") response.requirements[1]!.evidence[0]!.quote = "This factual quote never occurred in any supplied source.";
    if (defect === "stale revision") Object.assign(response.requirements[1]!, { requirement_revision: "999" });
    batch.reply(response);
    const expectedCode = { schema: "model_schema_violation", incomplete: "fit_qualification_partition_invalid", duplicate: "fit_qualification_partition_invalid", "foreign requirement": "fit_qualification_partition_invalid", "foreign achievement": "model_schema_violation", "uncited achievement": "fit_achievement_binding_invalid", "foreign requirement citation": "model_schema_violation", "cross-row citation": "fit_foreign_source_id", "non-verbatim evidence": "fit_non_verbatim_quote", "stale revision": "fit_qualification_partition_invalid" }[defect];
    expect(await terminal(api, run.runId)).toMatchObject({ status: "failed", errorCode: expectedCode });
    const retained = await json<Fit>(api, "get", fitPath(seed.posting as CapturedPosting));
    expect(retained.score).toEqual(original.score);
    expect(retained.current).toBe(false);
    const result = await json<RefreshOperation>(api, "get", `/v1/fit/refresh/operations/${run.runId}`);
    expect(result.factual_published).toBe(false);
    expect(result.counters.model_calls).toBe(2);
    expect(result.counters.requirements_assessed).toBe(0);
    expect(app.external.calls.slice(before).map((call) => call.body["operation"])).toEqual(["fit.catalog-impact", "fit.qualification-batch"]);
    const library = await json<{ requirements: { requirement_id: string; assessment?: Assessment | null }[] }>(api, "get", "/v1/fit/requirement-library");
    for (const row of original.score!.assessments) {
      const current = library.requirements.find((item) => item.requirement_id === row.requirement_id);
      expect(current?.assessment).toMatchObject({ assessment_id: row.assessment_id, determination_id: row.determination_id, current: false });
    }
  });
}

for (const changedSource of ["Profile", "posting", "requirement binding"] as const) {
  test(`Fit qualification batch rejects an in-flight ${changedSource} change before current publication`, async ({ api, app }) => {
    const seed = await cold(api, app, `batch-stale-${changedSource.replaceAll(" ", "-")}`);
    if (changedSource === "requirement binding") {
      // The concurrency probe needs two admitted external calls. A finite
      // monetary budget deliberately serializes unsettled calls instead.
      const settings = await json<{ revision: number }>(api, "get", "/v1/settings");
      await json(api, "patch", "/v1/settings", { expectedRevision: settings.revision, dailyBudgetUsd: 0 });
    }
    const run = await action(api, "fit.assess", { job_id: seed.posting.job_id, ...assessBody });
    const batch = await modelCall(app, "fit.qualification-batch");
    if (changedSource === "Profile") {
      const profile = await json<Profile>(api, "get", "/v1/profile");
      await json(api, "patch", "/v1/profile", { expectedProfileVersion: profile.profileVersion, profile: { ...profile.profile, resume: { ...profile.profile.resume, experience_entries: profile.profile.resume.experience_entries.map((row, index) => index === 0 ? { ...row, summary: "Maintained services with reviewed recovery evidence: Synthetic In-flight Profile." } : row) } } });
    } else if (changedSource === "posting") {
      const updated = await json<{ revision: number }>(api, "patch", `/v1/jobs/${seed.posting.job_id}`, {
        expectedRevision: seed.posting.revision, description: "Maintain the revised synthetic processing service.",
      });
      expect(updated.revision).toBe(seed.posting.revision + 1);
    } else {
      const occurrence = seed.snapshot.requirements[0]!;
      const correcting = api.post(`/v1/jobs/${seed.posting.job_id}/requirements/${occurrence.occurrence_id}/binding`, { data: {
        expected_posting_revision: seed.posting.revision, expected_revision: seed.snapshot.revision,
        requirement_id: occurrence.requirement_id, requirement_revision: occurrence.requirement_revision,
        reason: "Explicitly confirm this occurrence's qualified canonical meaning.",
      } });
      const correction = await modelCall(app, "requirements.match_catalog");
      const context = qualifiedCatalogContext(correction);
      expect(context.scope).toBe("full_catalog");
      expect(context.candidates).toContainEqual(expect.objectContaining({
        requirement_id: occurrence.requirement_id, revision: occurrence.requirement_revision,
      }));
      expect(context.incoming).toHaveLength(1);
      const incoming = context.incoming[0]!;
      const source = modelSources(correction).find(item => item.source_id === incoming.model_source_id)!;
      const authority = JSON.parse(source.text);
      expect(authority).toMatchObject({ posting_content_id: occurrence.model_source_id,
        extraction_determination_id: occurrence.extraction_determination_id });
      expect(Object.values(authority.posting_evidence)).toEqual(occurrence.spans);
      correction.reply(catalogMatching(correction, { [incoming.local_id]: { verdict: "equivalent", requirementId: occurrence.requirement_id } }));
      const corrected = await correcting;
      expect(corrected.status(), await corrected.text()).toBe(200);
      expect((await corrected.json()).revision).toBe(seed.snapshot.revision + 1);
    }
    batch.reply(qualificationBatchDecision(batch, seed.choose));
    expect((await terminal(api, run.runId)).status).toBe("failed");
    expect((await json<Fit>(api, "get", fitPath(seed.posting))).score).toBeNull();
    const library = await json<{ requirements: { assessment: unknown }[] }>(api, "get", "/v1/fit/requirement-library");
    expect(library.requirements.map((row) => row.assessment)).toEqual([null, null]);
    expect(app.external.calls.filter((call) => call.body["operation"] === "fit.qualification-batch")).toHaveLength(1);
  });
}

test("Fit qualification batch cancellation through the durable public action publishes no rows", async ({ api, app }) => {
  const seed = await cold(api, app, "batch-cancel");
  const run = await action(api, "fit.assess", { job_id: seed.posting.job_id, ...assessBody });
  const batch = await modelCall(app, "fit.qualification-batch");
  expect(await json(api, "post", `/v1/action-runs/${run.runId}/cancel`, {})).toMatchObject({ cancellationRequested: true });
  batch.reply(qualificationBatchDecision(batch, seed.choose));
  expect((await terminal(api, run.runId)).status).toBe("cancelled");
  expect((await json<Fit>(api, "get", fitPath(seed.posting))).score).toBeNull();
  expect((await json<{ requirements: { assessment: unknown }[] }>(api, "get", "/v1/fit/requirement-library")).requirements.map((row) => row.assessment)).toEqual([null, null]);
  expect(app.external.calls.filter((call) => call.body["operation"] === "fit.qualification-batch")).toHaveLength(1);
});

test("manual Fit batches two selected items within two persisted calls and exact replay adds no work", async ({ api, app }) => {
  const seed = await createScoredFit(api, app, "batch-manual-bounds", { twoRequirements: true });
  await saveChangedFacts(api);
  const pending = await json<PendingRefresh>(api, "get", "/v1/fit/refresh/pending");
  const payload = { ...refreshPayload(pending, undefined, { max_model_calls: 2, max_requirements: 2 }), prepare_wording: false, prepare_coverage: false };
  const before = app.external.calls.length;
  for (const [index, invalid] of [
    { prepare_coverage: "false" },
    { prepare_wording: true },
    { retry_wording_proposal_ids: ["synthetic-wording-retry"] },
  ].entries()) {
    const rejected = await api.post("/v1/actions/fit.refresh", {
      headers: { "idempotency-key": `score-only-invalid-${index}` }, data: { ...payload, ...invalid },
    });
    expect(rejected.status(), await rejected.text()).toBe(422);
    expect(await rejected.json()).toMatchObject({ error: { code: "fit_invalid_request" } });
  }
  expect(app.external.calls).toHaveLength(before);
  expect((await json<{ runs: unknown[] }>(api, "get", "/v1/action-runs?action=fit.refresh")).runs).toEqual([]);
  const run = await startRefresh(api, payload, "batch-manual-two-calls");
  const selector = await modelCall(app, "fit.catalog-impact");
  selector.reply(impactPartition(selector, Object.fromEntries(seed.requirements.requirements.map((row) => [row.requirement_id, "affected" as const]))));
  const batch = await modelCall(app, "fit.qualification-batch");
  expect((batch.body["context"] as { requirements: unknown[] }).requirements).toHaveLength(2);
  batch.reply(qualificationBatchDecision(batch, (binding) => {
    const index = seed.requirements.requirements.findIndex((row) => row.requirement_id === binding.requirement_id);
    expect(index).toBeGreaterThanOrEqual(0);
    const achievement = seed.library.roles[0]!.achievements[index]!;
    return { achievementIds: [achievement.achievement_id], evidenceSourceIds: [`evidence:${achievement.source_refs[0]!.source_id}`] };
  }));
  await completed(api, run.runId);
  const result = await json<RefreshOperation>(api, "get", `/v1/fit/refresh/operations/${run.runId}`);
  expect(result).toMatchObject({ status: "completed", phase: "complete", factual_published: true,
    prepare_coverage: false, prepare_wording: false,
    counters: { model_calls: 2, requirements_assessed: 2, wording_proposals: 0 } });
  expect(await json(api, "get", `/v1/jobs/${seed.posting.job_id}/fit`)).toMatchObject({ current: true, score: { score: 10, revision: 2 } });
  expect((await json<{ versions: unknown[] }>(api, "get", `/v1/jobs/${seed.posting.job_id}/fit/history`)).versions[1]).toEqual(seed.fit.score);
  expect((result as RefreshOperation & { limits: unknown }).limits).toEqual(payload.limits);
  expect((await startRefresh(api, payload, "batch-manual-two-calls")).runId).toBe(run.runId);
  expect(await json(api, "get", `/v1/fit/refresh/operations/${run.runId}`)).toEqual(result);
  expect(app.external.calls.slice(before).map((call) => call.body["operation"])).toEqual(["fit.catalog-impact", "fit.qualification-batch"]);
});

test("manual Fit indexes oversized achievement and citation inventories within its fixed call budget", async ({ api, app }) => {
  const seed = await createScoredFit(api, app, "manual-indexed-achievements", { twoRequirements: true });
  const profile = await json<Profile>(api, "get", "/v1/profile");
  profile.profile.resume.experience_entries.push({
    id: "role-extra", title: "Synthetic Project Engineer", company: "Synthetic Source Company",
    date_range: "2015–2020", location: "Remote", summary: "Documented operational projects.",
    bullets: Array.from({ length: 360 }, (_, index) => `Recorded authored evidence for synthetic task ${index}.`),
    achievement_evidence: [],
  });
  await json(api, "patch", "/v1/profile", { expectedProfileVersion: profile.profileVersion, profile: profile.profile });
  const pending = await json<PendingRefresh>(api, "get", "/v1/fit/refresh/pending");
  const payload = { ...refreshPayload(pending, undefined, { max_model_calls: 2, max_requirements: 2 }),
    prepare_wording: false, prepare_coverage: false };
  const before = app.external.calls.length;
  const run = await startRefresh(api, payload, "manual-indexed-achievements");
  const selector = await modelCall(app, "fit.catalog-impact");
  selector.reply(impactPartition(selector, Object.fromEntries(seed.requirements.requirements.map((row) => [row.requirement_id, "affected" as const]))));
  const batch = await modelCall(app, "fit.qualification-batch");
  const sourceIds = modelSources(batch).map((source) => source.source_id);
  expect(batch.body["context"]).toMatchObject({
    qualification_citation_version: "fit-qualification-citation-indices-v1",
    qualification_achievement_version: "fit-qualification-achievement-indices-v1",
    qualification_citation_source_ids: sourceIds,
  });
  const { achievements } = batch.body["context"] as { achievements: { achievement_id: string }[] };
  const achievementIds = achievements.map((row) => row.achievement_id);
  expect(achievementIds).toHaveLength(363);
  const schema = batch.body["response_schema"] as {
    $defs: Record<string, { properties: Record<string, unknown> }>;
  };
  expect(schema.$defs["IndexedAchievementQualification"]!.properties["achievement_ids"]).toMatchObject({
    items: { type: "integer", minimum: 1, maximum: achievementIds.length },
  });
  const achievement = seed.library.roles[0]!.achievements[0]!;
  const sourceRef = achievement.source_refs[0]!;
  const authored = authoredQualificationBatchDecision(batch, () => ({
    achievementIds: [achievement.achievement_id], evidenceSourceIds: [`evidence:${sourceRef.source_id}`],
  }));
  const wire = qualificationWireDecision(batch, authored);
  batch.reply(wire);
  await completed(api, run.runId);
  expect(await json<RefreshOperation>(api, "get", `/v1/fit/refresh/operations/${run.runId}`)).toMatchObject({
    status: "completed", factual_published: true, counters: { model_calls: 2, requirements_assessed: 2 },
  });
  const fit = await json<Fit>(api, "get", fitPath(seed.posting));
  expect(fit).toMatchObject({ current: true, score: { score: 10, revision: 2 } });
  for (const row of fit.score!.assessments) {
    expect(row).toMatchObject({
      achievement_ids: [achievement.achievement_id],
      evidence_refs: [{ source_id: sourceRef.source_id, revision: sourceRef.revision, quote: authored.requirements[0]!.evidence[0]!.quote }],
      provenance: {
        accepted_result_fingerprint: fingerprint(wire),
        citation_index_binding: { achievement_inventory_fingerprint: fingerprint(achievementIds) },
      },
    });
  }
  expect((await json<{ versions: unknown[] }>(api, "get", `${fitPath(seed.posting)}/history`)).versions[1]).toEqual(seed.fit.score);
  expect((await startRefresh(api, payload, "manual-indexed-achievements")).runId).toBe(run.runId);
  expect(app.external.calls.slice(before).map((call) => call.body["operation"])).toEqual(["fit.catalog-impact", "fit.qualification-batch"]);
});

test("manual Fit retains its completed batch and fixed allowance across a real worker replacement", async ({ api, app }) => {
  const seed = await createScoredFit(api, app, "batch-retained-restart", { twoRequirements: true });
  const profile = await json<Profile>(api, "get", "/v1/profile");
  await json(api, "patch", "/v1/profile", { expectedProfileVersion: profile.profileVersion, profile: { ...profile.profile, resume: { ...profile.profile.resume, experience_entries: profile.profile.resume.experience_entries.map((row, index) => index === 0 ? { ...row, summary: "Maintained services with reviewed recovery evidence: Synthetic Batch Checkpoint." } : row) } } });
  const payload = refreshPayload(await json<PendingRefresh>(api, "get", "/v1/fit/refresh/pending"), undefined, { max_model_calls: 3, max_requirements: 2 });
  const before = app.external.calls.length;
  const run = await startRefresh(api, payload, "batch-retained-before-restart");
  const selector = await modelCall(app, "fit.catalog-impact");
  selector.reply(impactPartition(selector, Object.fromEntries(seed.requirements.requirements.map((row) => [row.requirement_id, "affected" as const]))));
  const batch = await modelCall(app, "fit.qualification-batch");
  batch.reply(qualificationBatchDecision(batch, (binding) => {
    const index = seed.requirements.requirements.findIndex((row) => row.requirement_id === binding.requirement_id);
    const achievement = seed.library.roles[0]!.achievements[index]!;
    return { achievementIds: [achievement.achievement_id], evidenceSourceIds: [`evidence:${achievement.source_refs[0]!.source_id}`] };
  }));
  const held = await modelCall(app, "fit.wording-coverage-grouped");
  const beforeRestart = await json<Fit>(api, "get", fitPath(seed.posting as CapturedPosting));
  expect(beforeRestart.current).toBe(true);
  expect(new Set(beforeRestart.score!.assessments.map((row) => row.determination_id)).size).toBe(1);
  const recorded = await json<RefreshOperation & { limits: unknown; deadline_at: string }>(api, "get", `/v1/fit/refresh/operations/${run.runId}`);
  expect(recorded).toMatchObject({ factual_published: true, counters: { model_calls: 3, requirements_assessed: 2 } });
  const replacement = await app.restartWorker();
  expect(replacement.current).not.toBe(replacement.previous);
  await expect.poll(() => held.closed).toBe(true);
  expect(await terminal(api, run.runId)).toMatchObject({ status: "failed", errorCode: "fit_refresh_interrupted" });
  const afterRestart = await json<RefreshOperation & { limits: unknown; deadline_at: string }>(api, "get", `/v1/fit/refresh/operations/${run.runId}`);
  expect(afterRestart).toMatchObject({ factual_published: true, counters: { model_calls: 3, requirements_assessed: 2 }, limits: recorded.limits, deadline_at: recorded.deadline_at });
  expect((await json<Fit>(api, "get", fitPath(seed.posting as CapturedPosting))).score).toEqual(beforeRestart.score);
  expect((await startRefresh(api, payload, "batch-retained-before-restart")).runId).toBe(run.runId);
  expect(app.external.calls.slice(before).map((call) => call.body["operation"])).toEqual(["fit.catalog-impact", "fit.qualification-batch", "fit.wording-coverage-grouped"]);
});
