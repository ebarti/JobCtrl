import type { APIRequestContext } from "@playwright/test";
import { action, expect, json, terminal, test, type ApplicationStack } from "../harness/fixtures.js";
import { linkedinCard } from "./linkedin-data.js";

test.use({ discoveryTransport: "jobstreaming", features: "profile,jobs,discovery" });

const search = { queries: ["Synthetic service vacancy"], locations: ["Madrid"], hoursOld: 0, newJobLimit: 2 };
const publicCode = "discovery_provider_authentication_configuration";

test("a LinkedIn HTTP 503 reports the provider's longer retry wait", async ({ api, app, page }) => {
  const run = await action(api, "discovery.search", { ...search, boards: ["linkedin"] });
  const listing = await app.external.next();
  expect(listing.path).toContain("/seeMoreJobPostings/search?");
  listing.raw("Temporarily unavailable", { status: 503, headers: { "Retry-After": "90" } });
  const getRuns = () => json<{ runs: { runId: string; cooldowns: unknown[] }[] }>(api, "get", "/v1/discovery/runs");
  await expect.poll(async () => (await getRuns()).runs.find(row => row.runId === run.runId)?.cooldowns)
    .toContainEqual(expect.objectContaining({ board: "linkedin", retryDelaySource: "provider" }));
  await page.goto("/jobs");
  const waiting = page.getByText(/^LinkedIn paused this search\. JobCtrl will retry automatically\. Earliest retry in/);
  await expect(waiting).toBeVisible();
  await expect(waiting).not.toContainText("(estimated)");
  await json(api, "post", `/v1/action-runs/${run.runId}/cancel`, {});
  expect((await terminal(api, run.runId)).status).toBe("cancelled");
  expect(app.external.calls).toHaveLength(1);
});

type BoardFailure = { unitId: string; boards: string[]; code: string; diagnostic: string; message: string; httpStatus?: number };

async function failuresFor(api: APIRequestContext, app: ApplicationStack, runId: string, code = publicCode) {
  expect((await terminal(api, runId)).status).toBe("failed");
  const { runs } = await json<{ runs: { runId: string; failures: BoardFailure[] }[] }>(api, "get", "/v1/discovery/runs");
  const failures = runs.find((row) => row.runId === runId)!.failures;
  const { events } = await json<{ events: { payload: { sourceFailure?: BoardFailure } }[] }>(api, "get",
    `/v1/events?aggregateId=${runId}&type=DiscoveryRunUpdated&stage=board_search`);
  expect(events.map((event) => event.payload.sourceFailure)).toEqual(expect.arrayContaining(failures));
  expect(events).toHaveLength(failures.length);
  const saved = await app.discoveryCheckpoint(runId);
  for (const failure of failures) {
    expect(saved.units.find((unit) => unit.unitId === failure.unitId)).toMatchObject({ status: "failed", result: { failure } });
    expect(failure.code).toBe(code);
  }
  return failures;
}

test("board access diagnostics preserve a missing ZipRecruiter credential and a refused Indeed credential", async ({ api, app }) => {
  const started = await action(api, "discovery.search", { ...search, boards: ["zip_recruiter", "indeed"] });
  const call = await app.external.next();
  expect(call.path).toBe("/jobstreaming/indeed");
  call.respond({ reason: "Synthetic private access refusal" }, 401);
  const failures = await failuresFor(api, app, started.runId);
  expect(failures).toEqual([
    expect.objectContaining({ boards: ["zip_recruiter"], diagnostic: "missing_credential", message: expect.stringContaining("JOBSTREAMING_ZIPRECRUITER_AUTHORIZATION") }),
    expect.objectContaining({ boards: ["indeed"], diagnostic: "provider_access_denied", httpStatus: 401, message: expect.stringContaining("HTTP 401") }),
  ]);
  expect(app.external.calls.filter((outbound) => outbound.path.startsWith("/jobstreaming/"))).toHaveLength(1);

  const apiRefused = await action(api, "discovery.search", { ...search, boards: ["indeed"] });
  (await app.external.next()).respond({ errors: [{ message: "Unauthorized: synthetic private diagnostic marker" }] });
  const denied = await failuresFor(api, app, apiRefused.runId);
  expect(denied).toEqual([expect.objectContaining({ diagnostic: "provider_access_denied", message: expect.stringContaining("authentication or access error") })]);
  expect(JSON.stringify(denied)).not.toContain("private diagnostic marker");
});

test.describe("Indeed without a key", () => {
  test.use({ discoveryTransport: "jobstreaming-indeed-missing" });

  test("board access diagnostics preserve a missing Indeed key and a ZipRecruiter HTTP denial", async ({ api, app }) => {
    const started = await action(api, "discovery.search", { ...search, boards: ["indeed", "zip_recruiter"] });
    const call = await app.external.next();
    expect(call.path).toContain("/jobstreaming/ziprecruiter/jobs-app/jobs");
    call.respond({}, 403);
    expect(await failuresFor(api, app, started.runId)).toEqual([
      expect.objectContaining({ boards: ["indeed"], diagnostic: "missing_credential", message: expect.stringContaining("JOBSTREAMING_INDEED_API_KEY") }),
      expect.objectContaining({ boards: ["zip_recruiter"], diagnostic: "provider_access_denied", httpStatus: 403, message: expect.stringContaining("HTTP 403") }),
    ]);
    expect(app.external.calls.filter((outbound) => outbound.path.startsWith("/jobstreaming/"))).toHaveLength(1);
  });
});

test.describe("SDK TLS configuration", () => {
  test.use({ discoveryTransport: "jobstreaming-tls-failure" });

  test("board access diagnostics distinguish a custom CA refusal from a board credential failure", async ({ api, app }) => {
    const started = await action(api, "discovery.search", { ...search, boards: ["indeed"] });
    expect(await failuresFor(api, app, started.runId)).toEqual([
      expect.objectContaining({ boards: ["indeed"], diagnostic: "tls_configuration", message: expect.stringContaining("TLS configuration") }),
    ]);
    expect(app.external.calls.filter((outbound) => outbound.path.startsWith("/jobstreaming/"))).toHaveLength(0);
  });
});

test.describe("retained board failures", () => {

  test("retained board failures survive restart and a LinkedIn cooldown can be stopped from Jobs", async ({ api, app, page }, info) => {
    const code = "discovery_provider_rate_limited";
    const message = "The board rate-limited this search. Wait before running another search on this board.";
    const settings = await json<{ revision: number }>(api, "get", "/v1/discovery/settings");
    await json(api, "patch", "/v1/discovery/settings", {
      expectedRevision: settings.revision, boards: ["indeed", "linkedin"],
    });
    const previous = await action(api, "discovery.search", { ...search, queries: ["Completed query", "Limited query"], boards: ["indeed"] });
    const empty = await app.external.next();
    expect(empty.path).toBe("/jobstreaming/indeed");
    expect(empty.body["query"]).toContain('what: "Completed query"');
    empty.respond({ data: { jobSearch: { pageInfo: { nextCursor: null }, results: [] } } });
    const limited = await app.external.next({ timeout: 20_000 });
    expect(limited.path).toBe("/jobstreaming/indeed");
    expect(limited.body["query"]).toContain('what: "Limited query"');
    limited.respond({ errors: [{ message: "Too many requests" }] });
    const receipt = await terminal(api, previous.runId);
    expect(receipt).toMatchObject({ status: "succeeded", result: { status: "partial", failures: [{ code, message }] } });

    await app.restartWorker();
    await app.restartApi();
    const { runs } = await json<{ runs: { runId: string; failures: BoardFailure[] }[] }>(api, "get", "/v1/discovery/runs");
    expect(runs.find((run) => run.runId === previous.runId)?.failures).toEqual([
      expect.objectContaining({ boards: ["indeed"], code, diagnostic: "rate_limited", message }),
    ]);
    expect(runs.find((run) => run.runId === previous.runId)).toMatchObject({ boardCoverage: [{
      sourceId: "jobstreaming:indeed", outcomes: { source_exhausted: 1, discovery_provider_rate_limited: 1 }, rateLimitCount: 1,
    }] });
    expect((await terminal(api, previous.runId)).result).toEqual(receipt.result);
    await page.goto("/jobs");
    await page.getByRole("region", { name: "Job search progress" }).getByText("Search details", { exact: true }).click();
    const notice = page.getByRole("list", { name: "Search source failures" });
    await expect(notice).toContainText(`Indeed: ${message}`);
    const coverage = page.getByRole("region", { name: "Board coverage" });
    await expect(coverage).toContainText("Provider confirmed exhaustion");
    await expect(coverage).toContainText("Board rate-limited the search");
    await expect(coverage).toContainText("1 recorded rate-limit event");
    const { sources } = await json<{ sources: { sourceId: string; politeness: { rateLimitedCount: number } }[] }>(api, "get", "/v1/discovery/sources");
    expect(sources.find(source => source.sourceId === "jobstreaming:indeed")?.politeness.rateLimitedCount).toBe(1);

    // A known vacancy with a description requests targeted detail before intake.
    // LinkedIn's SDK raises its typed HTTP 429 directly on this path.
    await json(api, "post", "/v1/jobs/capture", { url: "https://example.com/jobs/known-rate-limit",
      title: "Synthetic service vacancy", company: "Synthetic board company", description: "Maintain the service directory." });
    const fresh = await action(api, "discovery.search", { ...search, boards: ["linkedin"] });
    const listing = await app.external.next();
    expect(listing.path).toContain("/jobstreaming/linkedin/jobs-guest/jobs/api/seeMoreJobPostings/search?");
    listing.raw('<div class="base-search-card"><a class="base-card__full-link" href="https://www.linkedin.com/jobs/view/test-1234"><span class="sr-only">Synthetic service vacancy</span></a><h4 class="base-search-card__subtitle">Synthetic board company</h4></div>');
    const detail = await app.external.next();
    expect(detail.path).toBe("/jobstreaming/linkedin/jobs/view/1234");
    detail.raw("Private synthetic response", { status: 429 });
    const retry = await app.external.next();
    expect(retry.path).toBe(detail.path);
    // Make the second cooldown longer than the ordinary outbound-call timeout on every run.
    retry.raw("Too many requests", { status: 429, headers: { "Retry-After": "18" } });
    await page.reload();
    const progress = page.getByRole("region", { name: "Job search progress" });
    await expect(progress).toContainText("JobCtrl will retry automatically. Earliest retry in");
    await expect(progress.getByRole("button", { name: "Continue LinkedIn search" })).toHaveCount(0);
    const getRun = async () => (await json<{ runs: { runId: string; boardCoverage: unknown; cooldowns: { board: string; retryAtEpochSeconds: number }[] }[] }>(api, "get", "/v1/discovery/runs")).runs.find(row => row.runId === fresh.runId)!;
    await expect.poll(getRun).toMatchObject({ boardCoverage: [{ sourceId: "jobstreaming:linkedin", outcomes: { waiting_for_source: 1 }, rateLimitCount: 2 }] });
    const retryAt = (await getRun()).cooldowns.find(wait => wait.board === "linkedin")!.retryAtEpochSeconds * 1000;
    await info.attach("automatic-linkedin-retry", { contentType: "image/png", body: await progress.screenshot() });
    await progress.getByRole("button", { name: "Request stop" }).click();
    expect((await terminal(api, fresh.runId)).status).toBe("cancelled");

    // The next search still honors the shared cooldown. Only its listing may be requested afterward.
    const { events: limits } = await json<{ events: { payload: { retryAtEpochSeconds: number } }[] }>(
      api, "get", `/v1/events?aggregateId=${fresh.runId}&type=DiscoverySourceRateLimited`);
    expect(limits).toHaveLength(2);
    const retryAtMs = Math.floor(Math.max(...limits.map(event => event.payload.retryAtEpochSeconds)) * 1000);
    expect(retryAtMs).toBe(Math.floor(retryAt));
    const later = await action(api, "discovery.search", { ...search, boards: ["linkedin"], queries: ["After stop"] });
    const next = await app.external.next({ timeout: Math.max(0, retryAtMs - Date.now()) + 15_000 });
    expect(next.receivedAtMs).toBeGreaterThanOrEqual(retryAtMs);
    expect(new URL(next.path, "http://localhost").searchParams.get("keywords")).toBe("After stop");
    next.raw(linkedinCard(7652));
    expect((await terminal(api, later.runId)).status).toBe("succeeded");
    expect(app.external.calls.filter(call => call.path === detail.path)).toHaveLength(2);
  });
});
