import type { APIRequestContext } from "@playwright/test";
import { action, completed, expect, json, modelCall, terminal, test, type ApplicationStack } from "../harness/fixtures.js";
import { createBaseline } from "./core-data.js";
import { qualificationBatchDecision } from "./qualification-data.js";
import { acceptReuseRequirements, captureReusePosting } from "./reuse-data.js";

test.use({ sourceRevision: "bc1b7f432cf869c9ed81e6aa86a6189d1d58761e" });

async function retiredFit(api: APIRequestContext, app: ApplicationStack, slug: string) {
  const { library } = await createBaseline(api);
  const wording = library.roles[0]!.achievements[0]!;
  const text = "Implement durable workflow recovery.";
  const job = await captureReusePosting(api, slug, text);
  await acceptReuseRequirements(api, app, job, [{ localId: "recovery", text }], { recovery: { verdict: "new" } });
  const previous = await action(api, "preparation.run", { recipe: "score", job_ids: [job.job_id], scope: "selected" });
  const oldCall = await modelCall(app, "fit.qualification-batch");
  expect((oldCall.body["context"] as Record<string, unknown>)["qualification_citation_version"]).toBeUndefined();
  oldCall.respond({ error: "controlled transport refusal with no meter" }, 503);
  const failed = await terminal(api, previous.runId);
  expect(failed).toMatchObject({ status: "failed" });
  const [old] = await app.fitProviderReceipts();
  expect(old).toMatchObject({ status: "uncertain", costUsd: null });
  const fitPath = `/v1/jobs/${job.job_id}/fit`;
  expect(await json(api, "get", fitPath)).toMatchObject({ score: null });
  const before = app.external.calls.length;
  await app.upgradeSource();
  const previewPath = `/v1/preparation/runs/${previous.runId}/jobs/${job.job_id}/fit-reassessment`;
  const preview = await json<{ eligible: boolean; receiptId: string; expected: { fingerprint: string; sources: unknown } }>(
    api, "get", previewPath,
  );
  expect(preview).toMatchObject({ eligible: true, runId: previous.runId, jobId: job.job_id, receiptId: old!.receiptId });
  expect(app.external.calls).toHaveLength(before);

  const requested = { run_id: previous.runId, job_id: job.job_id, receipt_id: preview.receiptId,
    expected: preview.expected, acknowledge_unresolved_usage: true };
  return { job, wording, old, previous, failed, before, previewPath, preview, requested };
}

test("reassess a retired Fit wire explicitly without clearing previous unknown usage", async ({ api, app, page }, testInfo) => {
  test.setTimeout(110_000);
  const { job, wording, old, previous, failed, before, previewPath, preview, requested } = await retiredFit(api, app, "reassess-retired-fit");
  const expectRefusal = async (operation: string, data: unknown, code: string) => {
    const response = await api.post(`/v1/actions/${operation}`, { data });
    expect(await response.json()).toMatchObject({ error: { code } });
  };
  await expectRefusal("preparation.retry", { run_id: previous.runId, job_ids: [job.job_id] }, "model_operation_unsettled");
  await expectRefusal("preparation.reassess_fit", { ...requested, acknowledge_unresolved_usage: false }, "fit_reassessment_invalid");
  await expectRefusal("preparation.reassess_fit", { ...requested, acknowledge_unresolved_usage: 1 }, "fit_reassessment_invalid");
  await expectRefusal("preparation.reassess_fit", { ...requested, receipt_id: "another-receipt" }, "fit_reassessment_changed");

  async function scoringLimit(limit: number) {
    const settings = await json<{ revision: number }>(api, "get", "/v1/settings");
    await json(api, "patch", "/v1/settings", { expectedRevision: settings.revision, dailyBudgetUsd: 0,
      laneTokenLimits: limit ? { scoring: limit } : {} });
  }
  await scoringLimit(10_000);
  const blocked = await action(api, "preparation.reassess_fit", requested);
  expect(await terminal(api, blocked.runId)).toMatchObject({ status: "failed", errorCode: "spend_accounting_unresolved" });
  expect(await json(api, "get", previewPath)).toEqual({
    ...preview, latestRun: { runId: blocked.runId, status: "failed", errorCode: "spend_accounting_unresolved" },
  });
  expect(await app.fitProviderReceipts()).toEqual([old]);
  expect(app.external.calls).toHaveLength(before);

  await scoringLimit(0);
  const reassessmentPath = "/v1/actions/preparation.reassess_fit";
  const admissions: unknown[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === reassessmentPath && request.method() === "POST") {
      admissions.push(request.postDataJSON());
    }
  });
  await page.goto(`/jobs/${job.job_id}`);
  const review = page.getByRole("button", { name: "Review new Fit assessment", exact: true });
  const confirmation = page.getByRole("dialog", { name: "Start a new Fit assessment?", exact: true });
  await review.click();
  await expect(confirmation).toContainText("Provider usage for the previous request is still unknown.");
  await expect(confirmation).toContainText("using your saved model and limits");
  await expect(confirmation.getByRole("link", { name: "View previous attempt", exact: true }))
    .toHaveAttribute("href", `/runs/${previous.runId}`);
  await confirmation.getByText("Reviewed revisions and receipt", { exact: true }).click();
  await expect(confirmation.getByText(old!.receiptId, { exact: true })).toBeVisible();
  await confirmation.screenshot({ animations: "disabled", path: testInfo.outputPath("review-new-fit-assessment.png") });
  await confirmation.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(confirmation).toBeHidden();
  expect(admissions).toEqual([]);
  expect(app.external.calls).toHaveLength(before);

  await review.click();
  const admitted = page.waitForResponse((response) =>
    new URL(response.url()).pathname === reassessmentPath && response.request().method() === "POST");
  await confirmation.getByRole("button", { name: "Start new Fit assessment", exact: true }).click();
  const response = await admitted;
  expect(response.status(), await response.text()).toBe(202);
  expect(admissions).toEqual([requested]);
  const fresh = await response.json() as { runId: string };
  const newCall = await modelCall(app, "fit.qualification-batch");
  await page.reload();
  await expect(page.getByRole("link", { name: "View new Fit assessment", exact: true })).toHaveAttribute("href", `/runs/${fresh.runId}`);
  await expect(page.getByText(/^New Fit assessment (queued|running)\./)).toBeVisible();
  expect((newCall.body["context"] as Record<string, unknown>)["qualification_citation_version"]).toEqual(expect.any(String));
  newCall.reply(qualificationBatchDecision(newCall, () => ({
    achievementIds: [wording.achievement_id], evidenceSourceIds: [`evidence:${wording.source_refs[0]!.source_id}`],
  })));
  const accepted = await completed(api, fresh.runId);
  const receipts = await app.fitProviderReceipts();
  expect(receipts).toHaveLength(2);
  expect(receipts).toContainEqual(old);
  const newReceipt = receipts.find((row) => row.receiptId !== old!.receiptId)!;
  expect(newReceipt).toMatchObject({ status: "succeeded", ownerKey: `fit.qualification:${fresh.runId}` });
  expect(accepted.result).toMatchObject({
    reassessment: { previousReceiptId: old!.receiptId, previousUsageUnknown: true },
    score: { revision: 1, score: 10, assessments: [{ determination_id: newReceipt.receiptId }] },
  });
  expect(await json(api, "get", `/v1/action-runs/${previous.runId}`)).toEqual(failed);
  expect(await json(api, "get", previewPath)).toEqual({
    eligible: false, latestRun: { runId: fresh.runId, status: "succeeded", errorCode: null },
  });
  await page.reload();
  await expect(page.getByText("New Fit assessment completed.", { exact: false })).toBeVisible();
  const freshRunLink = page.getByRole("link", { name: "View new Fit assessment", exact: true });
  await expect(freshRunLink).toHaveAttribute("href", `/runs/${fresh.runId}`);
  await expect(review).toHaveCount(0);
  await freshRunLink.click();
  await expect(page).toHaveURL((url) => url.pathname === `/runs/${fresh.runId}`);
  expect(app.external.calls).toHaveLength(before + 1);
});

test("reconcile a lost retired Fit request with the original identity after the posting changes", async ({
  api, app, page, allowRequestFailure, allowResponseError,
}) => {
  test.setTimeout(110_000);
  const { job, old, before, previewPath, requested } = await retiredFit(api, app, "reconcile-retired-fit");
  const actionPath = "/v1/actions/preparation.reassess_fit";
  const isSubmission = (url: URL) => url.pathname === actionPath;
  const admissionLookup = "/v1/action-runs/by-idempotency-key";
  const { databaseInstanceId } = await json<{ databaseInstanceId: string }>(api, "get", "/v1/health");

  let originalKey: string | undefined;
  const responseChecks: Promise<void>[] = [];
  page.on("response", (response) => {
    const url = new URL(response.url());
    if (url.pathname !== admissionLookup || url.searchParams.get("action") !== "preparation.reassess_fit" || response.status() !== 404) return;
    expect(originalKey).toBeTruthy();
    responseChecks.push(allowResponseError(response, {
      method: "GET", status: 404, code: "not_found", action: "preparation.reassess_fit",
      idempotencyKey: originalKey!, databaseInstanceId,
    }));
  });
  await page.route(isSubmission, async (route) => {
    originalKey = route.request().headers()["idempotency-key"];
    expect(route.request().postDataJSON()).toEqual(requested);
    await route.abort("failed");
  }, { times: 1 });
  await page.goto(`/jobs/${job.job_id}`);
  await page.getByRole("button", { name: "Review new Fit assessment", exact: true }).click();
  const interrupted = page.waitForEvent("requestfailed", (request) => isSubmission(new URL(request.url())));
  await page.getByRole("button", { name: "Start new Fit assessment", exact: true }).click();
  allowRequestFailure(await interrupted, "net::ERR_FAILED");

  const recover = page.getByRole("button", { name: "Review same Fit assessment request", exact: true });
  await expect(recover).toBeEnabled();
  expect(app.external.calls).toHaveLength(before);
  const revised = await json<{ revision: number }>(api, "patch", `/v1/jobs/${job.job_id}`, {
    expectedRevision: job.revision, description: "Maintain the revised synthetic processing service.",
  });
  expect(revised.revision).toBeGreaterThan(job.revision);
  expect(await json(api, "get", previewPath)).toEqual({ eligible: false });
  await page.reload();
  await recover.click();
  const dialog = page.getByRole("dialog", { name: "Send the same Fit assessment request?", exact: true });
  await expect(dialog).toContainText("the same request ID and reviewed inputs");
  const refused = page.waitForResponse((response) =>
    isSubmission(new URL(response.url())) && response.request().method() === "POST");
  await dialog.getByRole("button", { name: "Send same Fit assessment request", exact: true }).click();
  const response = await refused;
  await allowResponseError(response, { method: "POST", status: 409, code: "fit_reassessment_changed" });
  expect(response.request().headers()["idempotency-key"]).toBe(originalKey);
  expect(response.request().postDataJSON()).toEqual(requested);
  await expect(page.getByText("The reviewed receipt or its saved inputs changed.", { exact: false })).toBeVisible();
  await expect(page.getByRole("button", { name: "Check previous request", exact: true })).toHaveCount(0);
  expect((await json<{ runs: unknown[] }>(api, "get", "/v1/action-runs?action=preparation.reassess_fit")).runs).toEqual([]);
  expect(await app.fitProviderReceipts()).toEqual([old]);
  expect(app.external.calls).toHaveLength(before);
  await Promise.all(responseChecks);
  expect(responseChecks.length).toBeGreaterThan(0);
});
