import { test, expect, json, modelCall, completed, type ExternalCall } from "../harness/fixtures.js";
import { createBaseline } from "./core-data.js";
import { type FitState } from "./fit-data.js";
import { qualificationBatchDecision } from "./qualification-data.js";
import { acceptReuseRequirements, captureReusePosting } from "./reuse-data.js";

test.use({ sourceRevision: "bc1b7f432cf869c9ed81e6aa86a6189d1d58761e", modelReceiptDebugger: true });

function offeredAchievements(call: ExternalCall) {
  const schema = call.body["response_schema"] as {
    $defs: Record<string, { properties: { achievement_ids?: { items: { enum?: string[] } } } }>;
  };
  const row = schema.$defs["SlottedIndexedQualification"] ?? schema.$defs["IndexedQualification"] ?? schema.$defs["QualificationDecision"];
  return row?.properties.achievement_ids?.items.enum;
}

function requirementSourceBounds(call: ExternalCall) {
  const schema = call.body["response_schema"] as {
    $defs: { RequirementCitation?: { properties: { source_id: { type: string; minimum: number; maximum: number } } } };
  };
  return schema.$defs.RequirementCitation?.properties.source_id;
}

test("standalone Fit upgrades with an already settled qualification and retains accepted scores", async ({ api, app }) => {
  test.setTimeout(105_000);
  const { library } = await createBaseline(api);
  const achievement = library.roles[0]!.achievements[0]!;
  const qualify = (call: ExternalCall) => qualificationBatchDecision(call, () => ({
    achievementIds: [achievement.achievement_id],
    evidenceSourceIds: [`evidence:${achievement.source_refs[0]!.source_id}`],
  }));
  async function prepare(slug: string, text: string) {
    const posting = await captureReusePosting(api, slug, text);
    await acceptReuseRequirements(api, app, posting, [{ localId: "demand", text }], { demand: { verdict: "new" } });
    const path = `/v1/jobs/${posting.job_id}/fit`;
    const start = async () => {
      const response = await api.post("/v1/actions/fit.assess", {
        data: { job_id: posting.job_id, expected_revision: 0, prepare_wording: false, prepare_coverage: false },
        headers: { "idempotency-key": `assess-upgrade-${slug}` },
      });
      expect(response.status(), await response.text()).toBe(202);
      return response.json() as Promise<{ runId: string; workflowId: string; status: string }>;
    };
    return { start, path };
  }

  const saved = await prepare("previous-score", "Implement durable workflow recovery.");
  const previous = await saved.start();
  const first = await modelCall(app, "fit.qualification-batch");
  expect(offeredAchievements(first)).toBeUndefined();
  first.reply(qualify(first));
  const previousResult = await completed(api, previous.runId);
  const previousScore = (await json<FitState>(api, "get", saved.path)).score;
  const previousHistory = await json(api, "get", saved.path + "/history");

  const pending = await prepare("awaiting-publication", "Establish independent review for production recovery.");
  await app.armModelReceiptPause();
  const interrupted = await pending.start();
  const predecessorCall = await modelCall(app, "fit.qualification-batch");
  expect(offeredAchievements(predecessorCall)).toBeUndefined();
  expect(requirementSourceBounds(predecessorCall)).toBeUndefined();
  predecessorCall.reply(qualify(predecessorCall));
  const receiptId = await app.waitForModelReceiptPause();
  const providerReceipts = await app.fitProviderReceipts();
  expect(providerReceipts).toContainEqual({
    receiptId, ownerKey: `fit.qualification:${interrupted.runId}`, status: "succeeded",
    inputFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/), costUsd: 0.0001,
  });
  expect((await json<{ score: null }>(api, "get", pending.path)).score).toBeNull();
  const beforeUpgrade = app.external.calls.length;
  const replacement = await app.upgradeSource();
  expect(replacement.current).not.toBe(replacement.previous);

  const recovered = await completed(api, interrupted.runId);
  expect(recovered).toMatchObject({ workflowId: interrupted.workflowId, result: { score: {
    revision: 1, score: 10, assessments: [{ determination_id: receiptId }],
  } } });
  expect(await app.fitProviderReceipts()).toEqual(providerReceipts);
  expect(app.external.calls).toHaveLength(beforeUpgrade);
  expect(await pending.start()).toMatchObject({ runId: interrupted.runId, status: "succeeded" });
  expect(await saved.start()).toMatchObject({ runId: previous.runId, status: "succeeded" });
  expect(await completed(api, previous.runId)).toEqual(previousResult);
  expect((await json<FitState>(api, "get", saved.path)).score).toEqual(previousScore);
  expect(await json(api, "get", saved.path + "/history")).toEqual(previousHistory);

  const fresh = await prepare("fresh-wire", "Build the versioned import procedure for recovery records.");
  await app.armModelReceiptPause();
  const admitted = await fresh.start();
  const currentCall = await modelCall(app, "fit.qualification-batch");
  expect(offeredAchievements(currentCall))
    .toEqual(library.roles.flatMap((role) => role.achievements.map((row) => row.achievement_id)).sort());
  const currentDecision = qualify(currentCall);
  expect(requirementSourceBounds(currentCall)).toMatchObject({ type: "integer", minimum: 1, maximum: 1 });
  expect(currentDecision.requirements.map((row) => row.requirement_citations[0]!.source_id)).toEqual([1]);
  currentCall.reply(currentDecision);
  const freshReceiptId = await app.waitForModelReceiptPause();
  const beforeRestart = await app.fitProviderReceipts();
  const callsBeforeRestart = app.external.calls.length;
  const restarted = await app.restartWorker();
  expect(restarted.current).not.toBe(restarted.previous);
  expect(await completed(api, admitted.runId)).toMatchObject({ result: { score: {
    assessments: [{ determination_id: freshReceiptId }],
  } } });
  expect(await app.fitProviderReceipts()).toEqual(beforeRestart);
  expect(app.external.calls).toHaveLength(callsBeforeRestart);
});
