import { action, expect, json, modelCall, terminal, test } from "../harness/fixtures.js";
import { createBaseline, type Library } from "./core-data.js";
import { qualificationBatchDecision } from "./qualification-data.js";
import { acceptReuseRequirements, captureReusePosting } from "./reuse-data.js";

test.use({ sourceRevision: "bc1b7f432cf869c9ed81e6aa86a6189d1d58761e", modelReceiptDebugger: true });

test("recovered Fit reassessment rejects a changed Profile after saving assessments", async ({ api, app, page }) => {
  test.setTimeout(110_000);
  const { library } = await createBaseline(api);
  const achievement = library.roles[0]!.achievements[0]!;
  const text = "Implement durable workflow recovery.";
  const job = await captureReusePosting(api, "reassess-fit-profile-changes", text);
  await acceptReuseRequirements(api, app, job, [{ localId: "recovery", text }], { recovery: { verdict: "new" } });
  const fitPath = `/v1/jobs/${job.job_id}/fit`;
  const previous = await action(api, "preparation.run", { recipe: "score", job_ids: [job.job_id], scope: "selected" });
  (await modelCall(app, "fit.qualification-batch")).respond({ error: "controlled transport refusal" }, 503);
  const previousFailure = await terminal(api, previous.runId);
  expect(previousFailure).toMatchObject({ status: "failed" });
  const [old] = await app.fitProviderReceipts();
  expect(old).toMatchObject({ status: "uncertain", costUsd: null });
  await app.upgradeSource();
  const previewPath = `/v1/preparation/runs/${previous.runId}/jobs/${job.job_id}/fit-reassessment`;
  const preview = await json<{ eligible: boolean; receiptId: string; expected: { fingerprint: string; sources: unknown } }>(
    api, "get", previewPath,
  );
  expect(preview).toMatchObject({ eligible: true, receiptId: old!.receiptId });
  expect(preview).not.toHaveProperty("latestRun");
  const settings = await json<{ revision: number }>(api, "get", "/v1/settings");
  await json(api, "patch", "/v1/settings", { expectedRevision: settings.revision, dailyBudgetUsd: 0, laneTokenLimits: {} });

  await app.armModelReceiptPause("fit.assessments-published");
  const fresh = await action(api, "preparation.reassess_fit", {
    run_id: previous.runId, job_id: job.job_id, receipt_id: preview.receiptId,
    expected: preview.expected, acknowledge_unresolved_usage: true,
  });
  const call = await modelCall(app, "fit.qualification-batch");
  expect(call.body["context"]).toMatchObject({ qualification_requirement_version: "fit-qualification-requirement-indices-v1" });
  call.reply(qualificationBatchDecision(call, () => ({
    achievementIds: [achievement.achievement_id], evidenceSourceIds: [`evidence:${achievement.source_refs[0]!.source_id}`],
  })));
  const receiptId = await app.waitForModelReceiptPause();
  const receipts = await app.fitProviderReceipts();
  expect(receipts).toHaveLength(2);
  expect(receipts).toContainEqual(old);
  expect(receipts.find((row) => row.receiptId === receiptId)).toMatchObject({
    status: "succeeded", ownerKey: `fit.qualification:${fresh.runId}`,
  });
  expect(await json(api, "get", fitPath)).toMatchObject({ score: null });
  expect(await json(api, "get", previewPath)).toEqual({
    eligible: false, latestRun: { runId: fresh.runId, status: "running", errorCode: null },
  });
  expect(await json(api, "get", previewPath.replace(job.job_id, "another-job"))).toEqual({ eligible: false });

  type Versions = { profileVersion: number; factSemanticsVersion: number };
  const before = await json<Versions>(api, "get", "/v1/profile");
  const alternative = "Implemented a durable workflow service with a documented recovery process.";
  const authored = await json<Library>(api, "post", "/v1/profile/wording", {
    expectedProfileVersion: before.profileVersion, achievementId: achievement.achievement_id,
    sourceRefs: achievement.source_refs, text: alternative,
  });
  const variant = authored.variants.find((row) => row.text === alternative)!;
  await json(api, "post", `/v1/profile/wording/${encodeURIComponent(variant.variant_id)}/decision`, {
    expectedProfileVersion: authored.profileVersion, expectedVariantRevision: variant.revision,
    exactText: alternative, decision: "approve",
  });
  const changed = await json<Versions>(api, "get", "/v1/profile");
  expect(changed.profileVersion).toBeGreaterThan(before.profileVersion);
  expect(changed.factSemanticsVersion).toBe(before.factSemanticsVersion);

  const providerCalls = app.external.calls.length;
  const restarted = await app.restartWorker();
  expect(restarted.current).not.toBe(restarted.previous);
  expect(await terminal(api, fresh.runId)).toMatchObject({ status: "failed", errorCode: "fit_reassessment_changed" });
  expect(await json(api, "get", previewPath)).toEqual({
    eligible: false, latestRun: { runId: fresh.runId, status: "failed", errorCode: "fit_reassessment_changed" },
  });
  expect(await json(api, "get", fitPath)).toMatchObject({ score: null });
  expect(await json(api, "get", `/v1/action-runs/${previous.runId}`)).toEqual(previousFailure);
  expect(await app.fitProviderReceipts()).toEqual(receipts);
  await page.goto(`/jobs/${job.job_id}`);
  await expect(page.getByRole("link", { name: "View new Fit assessment", exact: true })).toHaveAttribute("href", `/runs/${fresh.runId}`);
  await expect(page.getByText(/^New Fit assessment failed\. fit reassessment changed\./)).toBeVisible();
  await expect(page.getByRole("button", { name: "Review new Fit assessment", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Continue unfinished preparation", exact: true })).toHaveCount(0);
  expect(app.external.calls).toHaveLength(providerCalls);
});
