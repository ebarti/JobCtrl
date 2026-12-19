import { test, expect, json, action, completed, terminal, modelCall, type ApplicationStack, type ExternalCall } from "../harness/fixtures.js";
import { baseline, createBaseline, createPosting, type Posting } from "./core-data.js";
import { citeSources, modelSources } from "./requirements-data.js";

type Spend = {
  costUsd: number | null; knownCostUsd: number; costStatus: string; tokenStatus: string;
  accountingComplete: boolean; costAuthority: string; unlimited: boolean;
  accountingBlocked: boolean; monetaryAccountingBlocked: boolean; tokenAccountingBlockedLanes: string[];
  activeCalls: number; dailyActiveCalls: number; unresolvedCalls: number; unavailableCostCalls: number; unavailableTokenCalls: number;
};
function assessment(call: ExternalCall) {
  const source = modelSources(call)[0]!;
  const citations = citeSources(call, [source.source_id]);
  const statement = { text: source.text, citations, uncertainty: "Only the supplied posting was considered." };
  return { role_framing: statement,
    inferred_seniority: { value: "unknown", citations, rationale: "The posting does not specify a level." },
    ideal_candidate_narrative: statement, keywords: [] };
}
async function postingForAnalysis(api: Parameters<typeof createBaseline>[0]) {
  await createBaseline(api, { ...baseline, experience: {
    target_role: "Synthetic Reliability Engineer", target_locations: "Madrid", target_work_models: "remote",
  } });
  return createPosting(api, "model-accounting");
}
const startAnalysis = (api: Parameters<typeof createBaseline>[0], posting: Posting) =>
  action(api, "jobs.analyze", { job_id: posting.job_id, expectedRevision: posting.revision, force: true });
const readAnalysis = (api: Parameters<typeof createBaseline>[0], posting: Posting) =>
  json<{ accepted: { provenance: { receipt_id: string } } }>(api, "get", `/v1/jobs/${posting.job_id}/analysis`);
async function expectRefusal(api: Parameters<typeof createBaseline>[0], posting: Posting, runId: string) {
  expect(await terminal(api, runId)).toMatchObject({ status: "failed", errorCode: "role_analysis_failed" });
  const history = await json<{ attempts: unknown[] }>(api, "get", `/v1/jobs/${posting.job_id}/snapshots`);
  expect(history.attempts).toContainEqual(expect.objectContaining({ failure_code: "role_analysis_failed",
    data: expect.objectContaining({ failures: [expect.objectContaining({ code: "spend_accounting_unresolved" })] }) }));
}
async function settings(api: Parameters<typeof createBaseline>[0], patch: Record<string, unknown>) {
  const saved = await json<{ revision: number }>(api, "get", "/v1/settings");
  return json(api, "patch", "/v1/settings", { expectedRevision: saved.revision, ...patch });
}
const spend = async (api: Parameters<typeof createBaseline>[0]) => (await json<{ llmSpend: Spend }>(api, "get", "/v1/health")).llmSpend;

const subscriptionPath = "/v1/providers/codex/subscription-usage";
const quotaOperation = "providers.codex.subscription_usage";
const nextQuota = (app: ApplicationStack) => app.external.next({ match: (call) => call.body?.operation === quotaOperation });
function weeklyReading(usedPercent: number, resetsAt: number, weeklySlot: "primary" | "secondary" = "secondary") {
  const weekly = { usedPercent, windowDurationMins: 10080, resetsAt };
  const shorter = { usedPercent: 99, windowDurationMins: 300, resetsAt: Math.floor(Date.now() / 1000) + 3600 };
  return { account: { type: "chatgpt", binding: "owned-codex-account" },
    rateLimits: { limitId: "codex", primary: weeklySlot === "primary" ? weekly : shorter, secondary: weeklySlot === "secondary" ? weekly : shorter } };
}

test("Budgets checks the shared weekly window on request and distinguishes an unavailable JobCtrl-only allowance", async ({ api, app, page }, testInfo) => {
  const reset = Math.floor(Date.now() / 1000) + 86400;
  const readSettings = () => json<{ codexSharedWeeklyMaxUsedPercent: number | null; codexJobCtrlWeeklyMaxUsedPercent: number | null; dailyBudgetUsd: number }>(api, "get", "/v1/settings");
  const original = await readSettings();
  await page.goto("/settings/budgets");
  const panel = page.getByRole("region", { name: "Codex weekly limits" });
  await expect(panel.getByText("Weekly account usage has not been checked yet.", { exact: true })).toBeVisible();
  const shared = panel.getByRole("checkbox", { name: "Limit shared account usage" });
  await shared.check();
  await panel.getByRole("spinbutton", { name: "Pause when account usage reaches (%)", exact: true }).fill("75");
  await page.getByRole("button", { name: "Save settings", exact: true }).click();
  await expect.poll(readSettings).toMatchObject({ codexSharedWeeklyMaxUsedPercent: 75, dailyBudgetUsd: original.dailyBudgetUsd });
  expect(app.external.calls).toHaveLength(0);
  const check = panel.getByRole("button", { name: "Check weekly usage" });
  await check.click();
  (await nextQuota(app)).respond(weeklyReading(75, reset));
  await expect(panel.getByText("75% weekly usage reported by Codex")).toBeVisible();
  await expect(panel.getByText("Account usage reached your 75% threshold.", { exact: false })).toBeVisible();
  await expect(page.getByRole("link", { name: "Codex weekly limit reached", exact: true })).toHaveAttribute("href", /settings\/budgets/);
  await testInfo.attach("weekly-limit-at-threshold", { contentType: "image/png", body: await panel.screenshot() });
  await page.reload();
  await expect(panel.getByText("75% weekly usage reported by Codex")).toBeVisible();
  expect(app.external.calls).toHaveLength(1);
  await shared.uncheck();
  await panel.locator("summary").filter({ hasText: "JobCtrl-only allowance" }).click();
  await panel.getByRole("checkbox", { name: "Require a JobCtrl-only allowance" }).check();
  await panel.getByRole("spinbutton", { name: "Maximum JobCtrl share (%)" }).fill("20");
  await page.getByRole("button", { name: "Save settings", exact: true }).click();
  await expect.poll(readSettings).toMatchObject({ codexSharedWeeklyMaxUsedPercent: null, codexJobCtrlWeeklyMaxUsedPercent: 20 });
  await expect(panel.getByText("Turn off the JobCtrl-only allowance to use this sign-in.", { exact: false })).toBeVisible();
  const usage = await json(api, "get", subscriptionPath);
  expect(usage).toMatchObject({ jobctrl: { limitPercent: 20, usedPercent: null, reason: "denominator_unavailable" } });
  expect(app.external.calls).toHaveLength(1);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(panel.getByRole("spinbutton", { name: "Maximum JobCtrl share (%)" })).toBeVisible();
  expect(await panel.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await testInfo.attach("weekly-limit-mobile", { contentType: "image/png", body: await panel.screenshot() });
});

test("a Codex weekly reserve blocks new calls, interrupts active work and preserves accepted job analysis", async ({ api, app }) => {
  const posting = await postingForAnalysis(api);
  const reset = Math.floor(Date.now() / 1000) + 86400;
  await settings(api, { dailyBudgetUsd: 0, codexSharedWeeklyMaxUsedPercent: 80 });
  const admitted = await startAnalysis(api, posting);
  (await nextQuota(app)).respond(weeklyReading(12, reset, "primary"));
  const first = await modelCall(app, "jobs.role_analysis");
  first.respond({ value: assessment(first), usage: { input_tokens: 20, output_tokens: 10 } });
  await completed(api, admitted.runId);
  const accepted = await readAnalysis(api, posting);

  const ongoing = await startAnalysis(api, posting);
  (await nextQuota(app)).respond(weeklyReading(18, reset));
  const inference = await modelCall(app, "jobs.role_analysis");
  // A worker owns the first call. A separate API process attempts another one.
  const competing = await api.post(`/v1/jobs/${posting.job_id}/analysis`, {
    data: { expectedRevision: posting.revision, force: true, operationId: "weekly-reserve-contender" },
  });
  expect(competing.status()).toBe(503);
  expect(await competing.json()).toMatchObject({ error: { details: { failures: [{ code: "codex_weekly_reservation_busy" }] } } });
  (await nextQuota(app)).respond(weeklyReading(81, reset));
  await expect.poll(() => inference.closed).toBe(true);
  expect(await terminal(api, ongoing.runId)).toMatchObject({ status: "failed" });
  expect(await readAnalysis(api, posting)).toEqual(accepted);

  const inferenceCount = () => app.external.calls.filter((call) => call.body?.operation === "jobs.role_analysis").length;
  const refused = await startAnalysis(api, posting);
  (await nextQuota(app)).respond(weeklyReading(81, reset));
  expect(await terminal(api, refused.runId)).toMatchObject({ status: "failed" });
  expect(inferenceCount()).toBe(2);
  expect(await json(api, "get", subscriptionPath)).toMatchObject({ sharedAccount: { status: "limit_reached", usedPercent: 81 } });

  await settings(api, { codexJobCtrlWeeklyMaxUsedPercent: 20 });
  const unmeasurable = await startAnalysis(api, posting);
  (await nextQuota(app)).respond({ ...weeklyReading(5, reset), account: { type: "chatgpt", binding: "owned-second-account" } });
  expect(await terminal(api, unmeasurable.runId)).toMatchObject({ status: "failed" });
  expect(inferenceCount()).toBe(2);
  expect(await readAnalysis(api, posting)).toEqual(accepted);
  expect(await json(api, "get", subscriptionPath)).toMatchObject({ sharedAccount: { usedPercent: 5 }, jobctrl: { usedPercent: null } });

  await settings(api, { codexSharedWeeklyMaxUsedPercent: null, codexJobCtrlWeeklyMaxUsedPercent: null });
  const retried = await startAnalysis(api, posting);
  const retryCall = await modelCall(app, "jobs.role_analysis");
  retryCall.respond({ value: assessment(retryCall), usage: { input_tokens: 22, output_tokens: 11 } });
  await completed(api, retried.runId);
  expect((await readAnalysis(api, posting)).accepted.provenance.receipt_id).not.toBe(accepted.accepted.provenance.receipt_id);
});

test("weekly checks reject ambiguous periods, stale replies and preserve API-key admission", async ({ api, app }) => {
  const posting = await postingForAnalysis(api);
  await settings(api, { dailyBudgetUsd: 0, codexSharedWeeklyMaxUsedPercent: 80, codexJobCtrlWeeklyMaxUsedPercent: 25 });
  const reset = Math.floor(Date.now() / 1000) + 86400;
  const check = async (metadata: unknown) => {
    const result = json(api, "post", subscriptionPath, {});
    (await nextQuota(app)).respond(metadata);
    return result;
  };
  const weekly = weeklyReading(15, reset);
  const ambiguous = { ...weekly, rateLimits: { ...weekly.rateLimits, primary: weekly.rateLimits.secondary } };
  expect(await check(ambiguous)).toMatchObject({ sharedAccount: { status: "unavailable", usedPercent: null }, jobctrl: { usedPercent: null } });
  expect(await check(weeklyReading(15, Math.floor(Date.now() / 1000) - 1))).toMatchObject({ sharedAccount: { status: "unavailable", usedPercent: null } });

  const slowerCheck = json(api, "post", subscriptionPath, {});
  const older = await nextQuota(app);
  const newer = await check(weeklyReading(82, reset));
  expect(newer).toMatchObject({ sharedAccount: { status: "limit_reached", usedPercent: 82 } });
  older.respond(weekly);
  await slowerCheck;
  await app.restartApi();
  expect(await json(api, "get", subscriptionPath)).toMatchObject({ sharedAccount: { status: "limit_reached", usedPercent: 82 } });
  expect(await check(weekly)).toMatchObject({ sharedAccount: { status: "unavailable", usedPercent: null } });
  expect(await check(weeklyReading(2, reset + 300))).toMatchObject({ sharedAccount: { status: "unavailable", usedPercent: null } });
  expect(await check({ ...weeklyReading(2, reset), account: { type: "chatgpt", binding: "another-owned-account" } }))
    .toMatchObject({ sharedAccount: { status: "available", usedPercent: 2 } });

  const key = { account: { type: "apiKey" } };
  expect(await check(key)).toMatchObject({ billingMode: "api_key", sharedAccount: { status: "disabled", usedPercent: null }, jobctrl: { status: "disabled" } });
  const run = await startAnalysis(api, posting);
  (await nextQuota(app)).respond(key);
  const call = await modelCall(app, "jobs.role_analysis");
  call.respond({ value: assessment(call), usage: { input_tokens: 20, output_tokens: 10, cost_usd: 0.05 } });
  await completed(api, run.runId);
  expect(await spend(api)).toMatchObject({ costUsd: 0.05 });
});

test("returning to a Codex account cannot erase its active weekly window or included-usage refusal", async ({ api, app }) => {
  const posting = await postingForAnalysis(api);
  await settings(api, { dailyBudgetUsd: 0, codexSharedWeeklyMaxUsedPercent: 80 });
  const reset = Math.floor(Date.now() / 1000) + 86400;
  const check = async (metadata: unknown) => {
    const result = json(api, "post", subscriptionPath, {});
    (await nextQuota(app)).respond(metadata);
    return result;
  };
  const denied = { ...weeklyReading(50, reset), ordinaryUsageAllowed: false };
  const other = { ...weeklyReading(4, reset), account: { type: "chatgpt", binding: "owned-other" } };
  expect(await check(denied)).toMatchObject({ sharedAccount: { status: "unavailable", ordinaryUsageAllowed: false } });
  expect(await check(other)).toMatchObject({ sharedAccount: { status: "available", usedPercent: 4 } });
  await app.restartApi();
  expect(await check({ ...weeklyReading(5, reset), ordinaryUsageAllowed: true }))
    .toMatchObject({ sharedAccount: { status: "unavailable", usedPercent: null } });
  expect(await check(weeklyReading(51, reset))).toMatchObject({
    sharedAccount: { status: "unavailable", usedPercent: 51, ordinaryUsageAllowed: false },
  });
  const refused = await startAnalysis(api, posting);
  (await nextQuota(app)).respond(weeklyReading(52, reset));
  expect(await terminal(api, refused.runId)).toMatchObject({ status: "failed" });
  expect(app.external.calls.every((call) => call.body?.operation === quotaOperation)).toBe(true);
  expect(await check({ ...weeklyReading(53, reset), ordinaryUsageAllowed: true }))
    .toMatchObject({ sharedAccount: { status: "available", usedPercent: 53 } });
  expect(await check(other)).toMatchObject({ sharedAccount: { status: "available", usedPercent: 4 } });
});

test("unlimited money accepts repeated settled token receipts without inventing spend or reconciliation and finite money still refuses", async ({ api, app, page }, testInfo) => {
  const posting = await postingForAnalysis(api);
  await settings(api, { dailyBudgetUsd: 0 });
  let lastAccepted: unknown;
  for (let count = 1; count <= 2; count++) {
    const run = await startAnalysis(api, posting);
    const call = await modelCall(app, "jobs.role_analysis");
    expect(await spend(api)).toMatchObject({ costStatus: "pending", tokenStatus: "pending", activeCalls: 1, dailyActiveCalls: 1, unresolvedCalls: 0, costUsd: null, unlimited: true });
    await Promise.all([
      page.waitForResponse((response) => new URL(response.url()).pathname === "/v1/digest" && response.request().method() === "GET" && response.ok()),
      page.goto("/jobs"),
    ]);
    await expect(page.locator(".connection-spend")).toHaveText("LLM running · No daily limit");
    await expect(page.getByText("Model call needs reconciliation", { exact: true })).toHaveCount(0);
    await expect(page.getByText("Spending needs reconciliation", { exact: true })).toHaveCount(0);
    call.respond({ value: assessment(call), usage: { input_tokens: 20, output_tokens: 10 } });
    await completed(api, run.runId);
    expect(await spend(api)).toMatchObject({ costStatus: "unavailable", tokenStatus: "complete", costUsd: null, knownCostUsd: 0,
      accountingComplete: false, costAuthority: "incomplete", activeCalls: 0, dailyActiveCalls: 0, unresolvedCalls: 0,
      unavailableCostCalls: count, unavailableTokenCalls: 0, unlimited: true });
    const saved = await readAnalysis(api, posting);
    expect(saved.accepted.provenance.receipt_id).toBeTruthy();
    lastAccepted = saved;
    const digest = await json<{ budget: Record<string, unknown> }>(api, "get", "/v1/digest");
    expect(digest.budget).toMatchObject({ status: "ok", unlimited: true, estimatedUsd: null, knownUsd: 0, remainingUsd: null, costStatus: "unavailable", tokenStatus: "complete" });
    await Promise.all([
      page.waitForResponse((response) => new URL(response.url()).pathname === "/v1/digest" && response.request().method() === "GET" && response.ok()),
      page.goto("/jobs"),
    ]);
    await expect(page.locator(".connection-spend")).toContainText("No daily limit");
    await expect(page.getByText("Spending needs reconciliation", { exact: true })).toHaveCount(0);
    await expect(page.getByText("Model call needs reconciliation", { exact: true })).toHaveCount(0);
    await expect(page.getByText("LLM spend pending or unresolved", { exact: true })).toHaveCount(0);
  }
  await expect(page.getByRole("button", { name: "Start search", exact: true })).toBeEnabled();
  await testInfo.attach("unlimited-settled-cost-unavailable", { contentType: "image/png", body: await page.screenshot({ animations: "disabled" }) });
  const calls = app.external.calls.length;
  await settings(api, { dailyBudgetUsd: 25 });
  const refused = await startAnalysis(api, posting);
  await expectRefusal(api, posting, refused.runId);
  expect(app.external.calls).toHaveLength(calls);
  expect(await readAnalysis(api, posting)).toEqual(lastAccepted);
  expect((await json<{ budget: Record<string, unknown> }>(api, "get", "/v1/digest")).budget).toMatchObject({ status: "incomplete", unlimited: false, costStatus: "unavailable", estimatedUsd: null });
  await Promise.all([
      page.waitForResponse((response) => new URL(response.url()).pathname === "/v1/digest" && response.request().method() === "GET" && response.ok()),
      page.goto("/jobs"),
    ]);
  await expect(page.getByRole("link", { name: "Daily limit needs cost tracking", exact: true })).toBeVisible();
});

test("settled monetary receipts remain complete when token counts are unavailable and a finite token lane still refuses", async ({ api, app, page }) => {
  const posting = await postingForAnalysis(api);
  const run = await startAnalysis(api, posting);
  const call = await modelCall(app, "jobs.role_analysis");
  call.respond({ value: assessment(call), usage: { cost_usd: 0.25, cost_source: "provider_reported" } });
  await completed(api, run.runId);
  const accepted = await readAnalysis(api, posting);
  expect(await spend(api)).toMatchObject({ costStatus: "complete", tokenStatus: "unavailable", costUsd: 0.25, knownCostUsd: 0.25,
    costAuthority: "reported", accountingComplete: false, activeCalls: 0, unresolvedCalls: 0, unavailableCostCalls: 0, unavailableTokenCalls: 1 });
  expect((await json<{ budget: Record<string, unknown> }>(api, "get", "/v1/digest")).budget).toMatchObject({ status: "ok", estimatedUsd: 0.25, remainingUsd: 24.75, costStatus: "complete", tokenStatus: "unavailable" });
  await Promise.all([
      page.waitForResponse((response) => new URL(response.url()).pathname === "/v1/digest" && response.request().method() === "GET" && response.ok()),
      page.goto("/jobs"),
    ]);
  await expect(page.locator(".connection-spend")).toHaveText("LLM $0.25");
  await expect(page.getByText("Model call needs reconciliation", { exact: true })).toHaveCount(0);
  await settings(api, { dailyBudgetUsd: 0, laneTokenLimits: { analysis: 1000 } });
  const calls = app.external.calls.length;
  const refused = await startAnalysis(api, posting);
  await expectRefusal(api, posting, refused.runId);
  expect(app.external.calls).toHaveLength(calls);
  expect(await readAnalysis(api, posting)).toEqual(accepted);
});


test("unknown usage after public cancellation is informational without caps while finite money and affected token lanes still refuse", async ({ api, app, page }, testInfo) => {
  const posting = await postingForAnalysis(api);
  await settings(api, { dailyBudgetUsd: 0 });
  const cancelled = await startAnalysis(api, posting);
  const held = await modelCall(app, "jobs.role_analysis");
  await json(api, "post", `/v1/action-runs/${cancelled.runId}/cancel`, {});
  expect(await terminal(api, cancelled.runId)).toMatchObject({ status: "cancelled", cancellationRequested: true });
  await expect.poll(() => held.closed).toBe(true);
  expect(await spend(api)).toMatchObject({ costStatus: "unresolved", tokenStatus: "unresolved", unresolvedCalls: 1,
    costUsd: null, accountingComplete: false, accountingBlocked: false, monetaryAccountingBlocked: false, tokenAccountingBlockedLanes: [] });
  expect((await json<{ budget: Record<string, unknown> }>(api, "get", "/v1/digest")).budget).toMatchObject({ status: "ok", costStatus: "unresolved", estimatedUsd: null, accountingBlocked: false });
  // A finite unrelated lane is not a global blocker for the analysis receipt.
  await settings(api, { laneTokenLimits: { scoring: 1000 } });
  expect((await spend(api)).tokenAccountingBlockedLanes).toEqual([]);
  const fresh = await startAnalysis(api, posting);
  const next = await modelCall(app, "jobs.role_analysis");
  expect(await spend(api)).toMatchObject({ activeCalls: 1, unresolvedCalls: 1, costStatus: "unresolved", accountingBlocked: false });
  await Promise.all([
    page.waitForResponse((response) => new URL(response.url()).pathname === "/v1/digest" && response.ok()),
    page.goto("/jobs"),
  ]);
  await expect(page.locator(".connection-spend")).toHaveText("LLM running · No daily limit");
  await expect(page.getByRole("heading", { name: "Needs attention", exact: true })).toHaveCount(0);
  next.respond({ value: assessment(next), usage: { input_tokens: 20, output_tokens: 10 } });
  await completed(api, fresh.runId);
  const accepted = await readAnalysis(api, posting);
  await page.goto("/settings/budgets");
  await page.getByText("Today's model usage", { exact: true }).click();
  await expect(page.getByText("1 past model call has unknown final usage. The original receipts remain unchanged.", { exact: true })).toBeVisible();
  await expect(page.getByText("No enabled accounting limit is blocked by this history. New work can continue under the saved policies.", { exact: true })).toBeVisible();
  await expect(page.locator(".connection-spend")).toHaveText("LLM · No daily limit");
  await testInfo.attach("unknown-usage-informational", { contentType: "image/png", body: await page.screenshot({ animations: "disabled" }) });
  const calls = app.external.calls.length;
  for (const policy of [
    { dailyBudgetUsd: 25, laneTokenLimits: {}, monetaryAccountingBlocked: true, tokenAccountingBlockedLanes: [], label: "Daily limit needs cost tracking" },
    { dailyBudgetUsd: 0, laneTokenLimits: { analysis: 1000 }, monetaryAccountingBlocked: false, tokenAccountingBlockedLanes: ["analysis"], label: "Token limit needs usage tracking" },
  ]) {
    await settings(api, { dailyBudgetUsd: policy.dailyBudgetUsd, laneTokenLimits: policy.laneTokenLimits });
    const refused = await startAnalysis(api, posting);
    await expectRefusal(api, posting, refused.runId);
    expect(app.external.calls).toHaveLength(calls);
    expect(await readAnalysis(api, posting)).toEqual(accepted);
    expect(await spend(api)).toMatchObject({ unresolvedCalls: 1, costUsd: null, accountingBlocked: true,
      monetaryAccountingBlocked: policy.monetaryAccountingBlocked, tokenAccountingBlockedLanes: policy.tokenAccountingBlockedLanes });
    await Promise.all([
      page.waitForResponse((response) => new URL(response.url()).pathname === "/v1/digest" && response.ok()),
      page.goto("/jobs"),
    ]);
    await expect(page.getByRole("link", { name: policy.label, exact: true })).toBeVisible();
  }
});

test("turning on the shared weekly reserve interrupts a running uncapped Codex call", async ({ api, app }) => {
  const posting = await postingForAnalysis(api);
  await settings(api, { dailyBudgetUsd: 0 });
  const run = await startAnalysis(api, posting);
  const inference = await modelCall(app, "jobs.role_analysis");
  expect(app.external.calls.filter((call) => call.body?.operation === quotaOperation)).toHaveLength(0);
  await settings(api, { codexSharedWeeklyMaxUsedPercent: 70 });
  (await nextQuota(app)).respond(weeklyReading(71, Math.floor(Date.now() / 1000) + 3600));
  await expect.poll(() => inference.closed).toBe(true);
  expect(await terminal(api, run.runId)).toMatchObject({ status: "failed" });
});

test("run details show the estimated weekly share alongside attributed tokens", async ({ api, app, page }, testInfo) => {
  const posting = await postingForAnalysis(api);
  const reset = Math.floor(Date.now() / 1000) + 3600;
  await settings(api, { dailyBudgetUsd: 0, codexSharedWeeklyMaxUsedPercent: 90 });
  const sample = async (before: number, after: number, credits: number, binding = "owned-codex-account") => {
    const reading = (percent: number) => ({ ...weeklyReading(percent, reset), account: { type: "chatgpt", binding } });
    const run = await startAnalysis(api, posting);
    (await nextQuota(app)).respond(reading(before));
    const inference = await modelCall(app, "jobs.role_analysis");
    inference.respond({ value: assessment(inference),
      usage: { input_tokens: 120, output_tokens: 30, estimated_credits_micros: credits } });
    (await nextQuota(app)).respond(reading(after));
    await completed(api, run.runId);
    return run.runId;
  };
  await sample(10, 10, 500);
  const withoutCalibration = await sample(10, 12, 500);
  expect(await json(api, "get", `/v1/action-runs/${withoutCalibration}`)).toMatchObject({
    modelUsage: { inputTokens: 120, outputTokens: 30, codexWeeklyEstimate: null },
  });
  await sample(12, 15, 1000);
  const target = await sample(15, 16, 100);
  expect(await json(api, "get", `/v1/action-runs/${target}`)).toMatchObject({
    modelUsage: { inputTokens: 120, outputTokens: 30, codexWeeklyEstimate: {
      estimatedPercent: 0.25, sampleMinPercent: 0.2, sampleMaxPercent: 0.3, sampleCount: 2,
    } },
  });
  await page.goto(`/runs/${target}`);
  const usage = page.getByRole("region", { name: "Model usage" });
  await expect(usage.getByText("Input tokens")).toBeVisible();
  await expect(usage.getByText("120", { exact: true })).toBeVisible();
  await expect(usage.getByText("About 0.25%")).toBeVisible();
  await expect(usage.getByText(/Other clients can affect the account readings/)).toBeVisible();
  const otherAccount = await sample(1, 3, 100, "different-owned-account");
  expect(await json(api, "get", `/v1/action-runs/${otherAccount}`)).toMatchObject({
    modelUsage: { inputTokens: 120, outputTokens: 30, codexWeeklyEstimate: null },
  });
  await testInfo.attach("weekly-run-estimate", { contentType: "image/png", body: await usage.screenshot() });
});

test("the opt-in estimated JobCtrl weekly budget pauses uncalibrated or spent work", async ({ api, app, page }, testInfo) => {
  const posting = await postingForAnalysis(api);
  const reset = Math.floor(Date.now() / 1000) + 3600;
  const settingName = "codexEstimatedJobCtrlWeeklyMaxUsedPercent";
  const respondQuota = async (used: number) => (await nextQuota(app)).respond(weeklyReading(used, reset));
  await settings(api, { dailyBudgetUsd: 0, [settingName]: 8 });
  const uncalibrated = await startAnalysis(api, posting);
  await respondQuota(10);
  expect(await terminal(api, uncalibrated.runId)).toMatchObject({ status: "failed" });
  expect(await json(api, "get", subscriptionPath)).toMatchObject({
    jobctrlEstimate: { status: "unavailable", reason: "calibration_unavailable", usedPercent: null },
  });
  expect(app.external.calls.filter(call => call.body?.operation === "jobs.role_analysis")).toHaveLength(0);

  await settings(api, { [settingName]: null, codexSharedWeeklyMaxUsedPercent: 95 });
  const sample = async (before: number, after: number) => {
    const run = await startAnalysis(api, posting);
    await respondQuota(before);
    const inference = await modelCall(app, "jobs.role_analysis");
    inference.respond({ value: assessment(inference),
      usage: { input_tokens: 120, output_tokens: 30, estimated_credits_micros: 1000 } });
    await respondQuota(after);
    await completed(api, run.runId);
  };
  await sample(10, 12);
  await sample(12, 15);
  await settings(api, { codexSharedWeeklyMaxUsedPercent: null });

  await page.goto("/settings/budgets");
  await page.getByRole("checkbox", { name: "Limit estimated JobCtrl weekly usage" }).check();
  await page.getByRole("spinbutton", { name: "Pause when estimated JobCtrl usage reaches (%)" }).fill("8");
  await page.getByRole("button", { name: "Save settings", exact: true }).click();
  await expect(page.getByText("6% estimated JobCtrl usage", { exact: true })).toBeVisible();
  const meter = page.getByRole("meter", { name: "Estimated JobCtrl weekly usage" });
  await expect(meter).toHaveAttribute("value", "6");
  const estimate = page.getByRole("status").filter({ has: meter });
  await expect(estimate).toContainText("2 intervals between Codex account readings");
  const observed = await json<{ sharedAccount: { observedAt: string } }>(api, "get", subscriptionPath);
  await expect(estimate.locator("time").first()).toHaveAttribute("datetime", observed.sharedAccount.observedAt);
  await expect(estimate.locator("time").last()).toHaveAttribute("datetime", new Date(reset * 1000).toISOString().replace(".000Z", "Z"));
  expect(await json(api, "get", subscriptionPath)).toMatchObject({
    jobctrl: { limitPercent: null, usedPercent: null },
    jobctrlEstimate: { status: "available", usedPercent: 6, sampleCount: 2 },
    sharedAccount: { status: "disabled" },
  });

  await sample(15, 16);
  const atLimit = await startAnalysis(api, posting);
  await respondQuota(16);
  expect(await terminal(api, atLimit.runId)).toMatchObject({ status: "failed" });
  expect(await json(api, "get", subscriptionPath)).toMatchObject({
    jobctrlEstimate: { status: "limit_reached", usedPercent: 9, limitPercent: 8 },
  });
  expect(app.external.calls.filter(call => call.body?.operation === "jobs.role_analysis")).toHaveLength(3);
  expect((await spend(api)).costUsd).toBeNull();
  await page.reload();
  await expect(page.getByText("9% estimated JobCtrl usage", { exact: true })).toBeVisible();
  await expect(meter).toHaveAttribute("value", "9");
  await expect(estimate).toContainText("New Codex calls are paused.");
  await expect(meter).toHaveAttribute("high", "8");
  await testInfo.attach("estimated-weekly-desktop", { contentType: "image/png", body: await estimate.screenshot() });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await estimate.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await testInfo.attach("estimated-weekly-budget-reached", {
    contentType: "image/png", body: await page.getByRole("region", { name: "Codex weekly limits" }).screenshot(),
  });

  await settings(api, { [settingName]: 20 });
  const unmeasured = await startAnalysis(api, posting);
  await respondQuota(16);
  const call = await modelCall(app, "jobs.role_analysis");
  call.respond({ value: assessment(call), usage: { input_tokens: 120, output_tokens: 30 } });
  await completed(api, unmeasured.runId);
  const lackingAttribution = await startAnalysis(api, posting);
  await respondQuota(17);
  expect(await terminal(api, lackingAttribution.runId)).toMatchObject({ status: "failed" });
  expect(await json(api, "get", subscriptionPath)).toMatchObject({
    jobctrlEstimate: { status: "unavailable", reason: "attribution_unavailable" },
  });
  await page.reload();
  await expect(page.getByText("Estimated budget paused.", { exact: true })).toBeVisible();
  await expect(meter).toHaveCount(0);
  expect(app.external.calls.filter(call => call.body?.operation === "jobs.role_analysis")).toHaveLength(4);
});
