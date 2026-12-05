import { test, expect, json, action, completed, modelCall, terminal } from "../harness/fixtures.js";
import { baseline, createBaseline } from "./core-data.js";
import { indeedPage } from "./indeed-data.js";
import { posting, respondProducer } from "./preparation-cohort-data.js";
import { catalogMatching } from "./requirements-data.js";

test.use({ nativeAccountingPreflight: true, features: "profile,jobs,discovery" });

test("a saved search reaches the native board scope check without model pricing", async ({ api, app, page }) => {
  const forbiddenRequests: string[] = [];
  await page.route("**/v1/**", async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    // GET reads the local weekly observation. POST to the same path contacts Codex.
    const localObservation = pathname === "/v1/providers/codex/subscription-usage" && route.request().method() === "GET";
    if (pathname.startsWith("/v1/credentials") || (pathname.startsWith("/v1/providers") && !localObservation) || pathname === "/v1/setup/status") {
      forbiddenRequests.push(pathname);
      await route.abort("blockedbyclient");
      return;
    }
    await route.continue();
  });
  const { profile } = await createBaseline(api, { ...baseline, experience: {
    target_role: "Synthetic Reliability Engineer", target_functions: "Synthetic systems reliability",
    target_locations: "Madrid", target_work_models: "remote",
  } });
  const searchSettings = await json<{ revision: number }>(api, "get", "/v1/discovery/settings");
  await json(api, "patch", "/v1/discovery/settings", {
    expectedRevision: searchSettings.revision, boards: ["glassdoor"], hoursOld: 24, newJobLimit: 1, resultsPerSite: 1,
  });
  type Settings = { revision: number; defaultProvider: string; providerModels: Record<string, string>; dailyBudgetUsd: number; modelPricingQuotes: Record<string, unknown>; modelAccounting: { provider: string; model: string; available: boolean; costSource: string | null } };
  const initial = await json<Settings>(api, "get", "/v1/settings");
  expect(initial.modelAccounting).toMatchObject({ provider: "codex", model: "gpt-6", available: false, costSource: null });
  expect(initial.dailyBudgetUsd).toBe(25);
  const search = await action(api, "discovery.search", { queries: [], locations: [], expectedProfileVersion: profile.profileVersion });
  // This adapter rejects Remote locally. Native accounting has no synthetic
  // board endpoint, so this path exercises admission without an external request.
  expect(await terminal(api, search.runId)).toMatchObject({ status: "failed", errorCode: "discovery_sources_failed" });
  const { runs } = await json<{ runs: { runId: string; failures: { code: string }[] }[] }>(api, "get", "/v1/discovery/runs");
  expect(runs.find(run => run.runId === search.runId)?.failures).toContainEqual(
    expect.objectContaining({ code: "unsupported_remote_search", boards: ["glassdoor"] }));
  await page.goto("/jobs");
  const progress = page.getByRole("region", { name: "Job search progress" });
  await progress.getByText("Search details", { exact: true }).click();
  await expect(progress.getByRole("list", { name: "Search source failures" })).toContainText("Glassdoor");
  expect(await json(api, "get", "/v1/profile")).toEqual(profile);
  expect((await json<Settings>(api, "get", "/v1/settings")).modelAccounting).toEqual(initial.modelAccounting);
  expect(forbiddenRequests).toEqual([]);
  expect(app.external.calls).toEqual([]);
});

test.describe("literal search and downstream model budgeting", () => {
  test.use({ nativeAccountingPreflight: false, features: "profile,jobs,requirements,fit,resumes,discovery,preparation" });

  test("an explicit query keeps the captured posting when Fit reaches the monetary cap", async ({ api, app }) => {
    await createBaseline(api, { ...baseline, experience: {
      target_role: "Unrelated saved role", target_locations: "Madrid",
    } });
    const settings = await json<{ revision: number }>(api, "get", "/v1/settings");
    await json(api, "patch", "/v1/settings", { expectedRevision: settings.revision, dailyBudgetUsd: 1 });
    const row = posting(201);
    const search = await action(api, "discovery.search", {
      queries: ["Explicit synthetic query"], locations: ["Madrid"],
      boards: ["indeed"], hoursOld: 0, newJobLimit: 1, resultsPerSite: 1,
    });
    const board = await app.external.next();
    expect(board.path).toBe("/jobstreaming/indeed");
    board.respond(indeedPage({ jobs: [row], cursor: null, complete: true }));
    respondProducer(await modelCall(app, "requirements.extract"), [row]);
    const normalize = await modelCall(app, "requirements.match_catalog");
    normalize.respond({
      value: catalogMatching(normalize, { r1: { verdict: "new" } }),
      usage: { input_tokens: 20, output_tokens: 10, cost_usd: 1 },
    });

    const result = (await completed(api, search.runId)).result as { newJobIds: string[] };
    expect(result.newJobIds).toHaveLength(1);
    const [jobId] = result.newJobIds;
    expect(result).toMatchObject({
      status: "partial", acquisitionStatus: "completed", newJobs: 1, failures: [],
      preparation: { assessedJobs: 0, failedJobs: 1, failures: [{ jobId, stage: "fit", code: "spend_limit_reached" }] },
    });
    const job = await json<{ job_id: string; revision: number }>(api, "get", `/v1/jobs/${jobId}`);
    expect(job.job_id).toBe(jobId);
    expect(await json(api, "get", `/v1/jobs/${jobId}/fit`)).toMatchObject({ score: null });
    const path = `/v1/discovery/runs/${search.runId}/jobs/${jobId}/role-target`;
    const callsBefore = app.external.calls.length;
    const review = await json(api, "get", path);
    expect(review).toMatchObject({ decision: { verdict: "match", receipt_id: expect.any(String) } });
    expect(await json(api, "post", path, { expectedPostingRevision: job.revision })).toEqual(review);
    expect(app.external.calls).toHaveLength(callsBefore);
    const operations = app.external.calls.map((call) => call.body?.["operation"]);
    expect(operations.filter(operation => operation === "requirements.extract")).toHaveLength(1);
    expect(operations).not.toContain("discovery.title_screen");
    expect(operations).not.toContain("discovery.role_target_match");
    expect(operations).not.toContain("fit.qualification-batch");
    expect(operations).not.toContain("jobs.role_analysis");
    expect(app.external.calls.filter(call => call.path === "/posting-page")).toHaveLength(0);
  });
});
