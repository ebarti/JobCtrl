import { randomUUID } from "node:crypto";

import { action, completed, expect, json, modelCall, terminal, test } from "../harness/fixtures.js";
// @ts-expect-error The Node harness inventory is shared with the hosted predecessor fetch.
import { chromeReaderStagePredecessor } from "../harness/upgrade-revisions.mjs";
import { baseline, createBaseline } from "./core-data.js";
import { signedInPostingHeader, withPackagedChrome, withPackagedChromePostingReader } from "./linkedin-chrome-browser.js";
import { linkedinCard } from "./linkedin-data.js";
import { citeSources, modelSources } from "./requirements-data.js";
import { previousSearchTest, serveSavedAssessment, serveSearchAssessment } from "./search-assessment-data.js";

const claimRoute = "/v1/extension/posting-capture/claim";
const dispatchRoute = "/v1/extension/posting-capture/dispatch";
const completeRoute = "/v1/extension/posting-capture/complete";
const postingUrl = "https://www.linkedin.com/jobs/view/917611";
const detailPath = "/jobstreaming/linkedin/jobs/view/917611";
const description = "Maintain durable workflow recovery.";
const boundaryQuery = "reason=description_not_ready&stage=boundary_unrecognized";
const layoutParam = "body_shape:section:div:p,ul,other,p:31";
const layoutDiagnostic = { rule: "body_shape", parent: "section", node: "div", children: ["p", "ul", "other", "p"], count: 31 };
const boundaryRoute = `${completeRoute}?${boundaryQuery}`;
const layoutRoute = `${boundaryRoute}&layout=${layoutParam}`;
type Task = { taskId: string; leaseId: string; url: string; expiresAt: string; mode?: "existing_page" };
type Lease = { installationId: string; taskId: string; leaseId: string };
type Claim = { ok: true; databaseInstanceId: string; task: Task | null; protocol?: string };
type Throttle = {
  captureTransport?: string;
  phase: string;
  httpStatus: number;
  jobId?: string;
  postingRevision?: number;
  receiptKey?: string;
  taskId?: string;
  retryAfterSeconds: number | null;
  retryAtEpochSeconds: number;
  limitedAtEpochSeconds: number;
  retryAttempt: number;
};

async function throttles(api: Parameters<typeof json>[0], runId: string) {
  return (await json<{ events: { payload: Throttle }[] }>(api, "get",
    `/v1/events?aggregateId=${runId}&type=DiscoverySourceRateLimited`)).events.map(event => event.payload);
}

async function pairChrome(api: Parameters<typeof json>[0], existingPage = false) {
  const pairing = await api.get("/v1/extension/pairing-token", { headers: { "Sec-Fetch-Site": "same-origin" } });
  expect(pairing.ok()).toBe(true);
  const { token } = await pairing.json() as { token: string };
  const headers = { Authorization: `Bearer ${token}`, Origin: "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" };
  const installationId = randomUUID();
  const claim = async (id = installationId, diagnostics = false): Promise<Claim> => {
    const query = diagnostics ? "?existingPage=1&protocol=posting-capture-v3" : existingPage ? "?existingPage=1" : "";
    const response = await api.post(`${claimRoute}${query}`, { headers, data: { installationId: id } });
    expect(response.status()).toBe(200);
    return response.json();
  };
  return { headers, installationId, claim };
}

async function claimPosting(claim: () => Promise<Claim>, expectedUrl = postingUrl) {
  const claimed = { task: null as Task | null };
  await expect.poll(async () => {
    claimed.task = (await claim()).task;
    return claimed.task?.url;
  }, { timeout: 22_000 }).toBe(expectedUrl);
  return claimed.task!;
}

async function authorizeDispatch(api: Parameters<typeof json>[0], headers: Record<string, string>, lease: Lease) {
  const started = Date.now();
  const response = await api.post(dispatchRoute, { headers, data: lease });
  expect(response.status()).toBe(200);
  const authorization = await response.json() as { ok: boolean; authorized: boolean; dispatchExpiresAt: string };
  expect(authorization).toMatchObject({ ok: true, authorized: true });
  expect(Date.parse(authorization.dispatchExpiresAt)).toBeGreaterThan(started);
}

for (const rejectsLayout of [false, true]) test(rejectsLayout
  ? "the packaged Chrome retry closes its owned tab and persists the rejected layout for that task"
  : "the paired Chrome popup recovers a throttled detail into the same saved posting", async ({ api, app, playwright }, testInfo) => {
  const { profile, library } = await createBaseline(api, { ...baseline,
    experience: { target_role: "Synthetic systems engineer", target_locations: "Madrid" } });
  const settings = await json<{ revision: number }>(api, "get", "/v1/discovery/settings");
  await json(api, "patch", "/v1/discovery/settings", { expectedRevision: settings.revision, boards: ["linkedin"], newJobLimit: 1, hoursOld: 0 });
  const pairing = await api.get("/v1/extension/pairing-token", { headers: { "Sec-Fetch-Site": "same-origin" } });
  expect(pairing.ok()).toBe(true);
  const { token } = await pairing.json() as { token: string };
  const origin = new URL(app.baseURL).origin;
  const exchanges: { path: string; status: number; taskId: string | null }[] = [];
  const navigations: number[] = [];
  const layoutReports: { taskId: string | null; query: Record<string, string>; fields: string[] }[] = [];

  await withPackagedChrome(playwright.chromium, testInfo, async (browser, worker) => {
    const title = "Synthetic Systems Engineer";
    const company = "Synthetic Board Company";
    const body = rejectsLayout
      ? '<span tabindex="-1" data-testid="expandable-text-box"><p>Private synthetic marker.</p></span>'
      : `<p>${description}</p>`;
    await browser.route(postingUrl, async route => {
      expect(route.request().isNavigationRequest()).toBe(true);
      navigations.push(Date.now());
      await route.fulfill({ contentType: "text/html", body: `
        <!doctype html><meta charset="utf-8"><title>${title} | ${company} | LinkedIn</title>
        <main>${signedInPostingHeader(title, company)}
          <div><div><h2>About the job</h2></div><div>${body}</div><p>Unrelated sibling.</p></div>
          <div><h2>More jobs</h2><p>Unrelated recommendation.</p></div></main>` });
    });

    const popup = await browser.newPage();
    await popup.goto(`chrome-extension://${new URL(worker.url()).hostname}/popup.html`);
    await popup.getByLabel("Local API address").fill(origin);
    await popup.getByLabel("Pairing token").fill(token);
    await popup.getByRole("button", { name: "Save", exact: true }).click();
    await expect(popup.getByText("Pairing token saved.", { exact: true })).toBeVisible();
    await expect.poll(() => exchanges.some(call => call.path === claimRoute && call.status === 200 && call.taskId === null)).toBe(true);

    const backgroundTab = rejectsLayout ? browser.waitForEvent("page", { timeout: 43_000 }) : null;
    const started = await action(api, "discovery.search", { queries: [], locations: [], expectedProfileVersion: profile.profileVersion });
    const listing = await app.external.next({ match: call => call.path.includes("/seeMoreJobPostings/search?") });
    listing.raw(linkedinCard(917611));
    const detail = await app.external.next({ match: call => call.path === detailPath });
    detail.raw("Synthetic posting detail throttle", { status: 429, headers: { "Retry-After": "6" } });
    await expect.poll(async () => (await throttles(api, started.runId)).find(event => event.phase === "detail"))
      .toMatchObject({ httpStatus: 429, receiptKey: expect.any(String) });
    const cutoff = (await throttles(api, started.runId)).find(event => event.phase === "detail")!.retryAtEpochSeconds;
    const ownedTab = await backgroundTab;
    if (ownedTab) await expect(ownedTab).toHaveURL(postingUrl, { timeout: 22_000 });
    const outcome = rejectsLayout ? "unavailable" : "captured";
    const navigationReceipt = async () => (await app.chromeCaptureReceipts(started.runId)).tasks
      .find(task => task.authorized && task.outcome === outcome);
    await expect.poll(navigationReceipt,
      { timeout: 43_000 }).toBeDefined();
    const { readerProtocol } = await app.chromeCaptureReceipts(started.runId);
    expect(readerProtocol).toBe("posting-capture-v3");
    const receipt = (await navigationReceipt())!;
    expect(exchanges.filter(call => call.taskId === receipt.taskId)).toEqual([
      { path: claimRoute, status: 200, taskId: receipt.taskId },
      { path: dispatchRoute, status: 200, taskId: receipt.taskId },
      { path: completeRoute, status: 200, taskId: receipt.taskId },
    ]);
    expect(navigations).toHaveLength(1);
    expect(navigations[0]!).toBeGreaterThanOrEqual(cutoff * 1_000);

    if (ownedTab) {
      await expect.poll(() => ownedTab.isClosed()).toBe(true);
      expect(popup.isClosed()).toBe(false);
      expect(layoutReports).toEqual([{
        taskId: receipt.taskId,
        query: { reason: "description_not_ready", stage: "boundary_unrecognized", layout: "body_position:div:div:span:1" },
        fields: ["installationId", "leaseId", "outcome", "taskId"],
      }]);
      expect(await navigationReceipt()).toEqual({
        taskId: receipt.taskId, state: "failed", authorized: true, outcome: "unavailable",
        reason: "description_not_ready", stage: "boundary_unrecognized", diagnosticsInReceipt: false,
        layout: { rule: "body_position", parent: "div", node: "div", children: ["span"], count: 1 },
      });
      const native = await app.external.next({ match: call => call.path === detailPath, timeout: 24_000 });
      native.raw(`<div class="show-more-less-html__markup"><p>${description}</p></div>`);
    } else {
      expect(receipt).toMatchObject({ state: "succeeded", authorized: true, reason: null });
    }

    await serveSearchAssessment(app, library, description);
    expect((await completed(api, started.runId)).result).toMatchObject({ status: "completed", newJobs: 1, preparation: { assessedJobs: 1 } });
    expect(await json(api, "get", "/v1/jobs")).toMatchObject({ jobs: [{
      title, company, full_description: description,
      provenance: rejectsLayout ? { detailMethod: "jobstreaming.fetch_job_detail" }
        : { detailMethod: "paired_chrome.posting_capture", chromePostingCapture: { taskId: receipt.taskId, url: postingUrl } },
    }] });
    expect(app.external.calls.filter(call => call.path === detailPath)).toHaveLength(rejectsLayout ? 2 : 1);
    expect(app.external.calls.filter(call => call.path === "/posting-page")).toHaveLength(0);
  }, async (request, response) => {
    try {
      const url = new URL(request.url ?? "/", origin);
      const authRoute = url.pathname === "/v1/extension/auth/status" && request.method === "GET";
      const postingRoute = [claimRoute, dispatchRoute, completeRoute].includes(url.pathname) &&
        ["OPTIONS", "POST"].includes(request.method ?? "");
      if (url.origin !== origin || (!authRoute && !postingRoute)) {
        response.writeHead(403).end();
        return;
      }
      const allowed = ["authorization", "origin", "sec-fetch-site", "content-type", "expected-database-instance-id",
        "access-control-request-method", "access-control-request-headers"];
      const headers = Object.fromEntries(Object.entries(request.headers).filter(
        ([key, value]) => typeof value === "string" && allowed.includes(key),
      )) as Record<string, string>;
      const chunks: Buffer[] = [];
      let bytes = 0;
      for await (const chunk of request) {
        bytes += chunk.length;
        if (bytes > 80_000) {
          response.writeHead(413).end();
          return;
        }
        chunks.push(Buffer.from(chunk));
      }
      const body = Buffer.concat(chunks);
      const forwarded = await api.fetch(url.pathname + url.search, {
        method: request.method!, headers, ...(bytes ? { data: body } : {}), maxRedirects: 0,
      });
      const reply = await forwarded.body();
      if (request.method === "POST") {
        const requestJson = JSON.parse(body.toString()) as { taskId?: string };
        const result = JSON.parse(reply.toString()) as { task?: { taskId: string } };
        exchanges.push({ path: url.pathname, status: forwarded.status(), taskId: result.task?.taskId ?? requestJson.taskId ?? null });
        if (rejectsLayout && url.pathname === completeRoute && url.searchParams.has("layout")) {
          layoutReports.push({ taskId: requestJson.taskId ?? null,
            query: Object.fromEntries(url.searchParams), fields: Object.keys(requestJson).sort() });
        }
      }
      const responseHeaders = Object.fromEntries(Object.entries(forwarded.headers()).filter(
        ([key]) => key.startsWith("access-control-") || ["content-type", "cache-control"].includes(key),
      ));
      response.writeHead(forwarded.status(), responseHeaders).end(reply);
    } catch {
      response.writeHead(502).end();
    }
  });
});

const priorReaderApiTest = test.extend({ sourceRevision: chromeReaderStagePredecessor });
for (const scenario of ["captured", "unavailable", "previous_api", "cancelled", "rate_limited"] as const) {
  const priorApi = scenario === "previous_api";
  const outcome = priorApi ? "unavailable" : scenario;
  const receiptTest = priorApi ? priorReaderApiTest : test;
  receiptTest(priorApi ? "the previous v3 Chrome API accepts optional reader diagnostics and preserves the receipt across upgrade" :
    `a paired Chrome ${outcome} receipt settles only the exact due LinkedIn detail`, async ({ api, app }) => {
    const { profile, library } = await createBaseline(api, { ...baseline,
      experience: { target_role: "Synthetic systems engineer", target_locations: "Madrid" } });
    const settings = await json<{ revision: number }>(api, "get", "/v1/discovery/settings");
    await json(api, "patch", "/v1/discovery/settings", { expectedRevision: settings.revision, boards: ["linkedin"], newJobLimit: 1, hoursOld: 0 });
    const { headers, installationId, claim } = await pairChrome(api);
    const withoutCapability = await api.post(claimRoute, { data: { installationId } });
    expect(withoutCapability.status()).toBe(401);
    expect(await withoutCapability.json()).toMatchObject({ error: { code: "invalid_extension_capability_token" } });
    const outsideOrigin = await api.post(claimRoute, {
      headers: { Origin: "https://untrusted.example" }, data: { installationId },
    });
    expect(outsideOrigin.status()).toBe(403);
    expect(await outsideOrigin.json()).toMatchObject({ error: { code: "cross_site_request" } });
    const { databaseInstanceId, task: idle } = await claim();
    expect(idle).toBeNull();
    const claimCurrent = (id = installationId) => claim(id, outcome === "unavailable");
    if (outcome === "unavailable") {
      expect((await claimCurrent()).protocol).toBe("posting-capture-v3");
    }

    const started = await action(api, "discovery.search", { queries: [], locations: [], expectedProfileVersion: profile.profileVersion });
    const listing = await app.external.next();
    expect(listing.path).toContain("/seeMoreJobPostings/search?");
    if (outcome === "captured") {
      listing.raw("Synthetic listing throttle", { status: 429, headers: { "Retry-After": "5" } });
      const resumed = await app.external.next({ match: call => call.path === listing.path });
      expect((await claim()).task).toBeNull();
      resumed.raw(linkedinCard(917611));
    } else {
      listing.raw(linkedinCard(917611));
    }
    const detail = await app.external.next({ match: call => call.path === detailPath });
    detail.raw("Synthetic detail throttle", { status: 429, headers: { "Retry-After": "6" } });
    const observed = async () => (await throttles(api, started.runId)).find(event => event.phase === "detail");
    await expect.poll(observed).toBeDefined();
    const nativeThrottle = (await observed())!;
    const deadline = nativeThrottle.retryAtEpochSeconds;
    const boundHeaders = { ...headers, "Expected-Database-Instance-Id": databaseInstanceId };
    if (outcome === "unavailable") {
      const read = await claimPosting(claimCurrent);
      expect(read.mode).toBe("existing_page");
      const local = { installationId, taskId: read.taskId, leaseId: read.leaseId, outcome: "unavailable" };
      if (!priorApi) expect((await api.post(layoutRoute, { headers: boundHeaders, data: local })).status()).toBe(409);
      expect(await (await api.post(`${completeRoute}?reason=reader_unavailable`, { headers: boundHeaders, data: local })).json()).toEqual({ ok: true });
      expect(await (await api.post(`${completeRoute}?reason=reader_unavailable`, { headers: boundHeaders, data: local })).json()).toEqual({ ok: true });
    } else {
      expect((await claim()).task).toBeNull();
    }

    const task = await claimPosting(claimCurrent);
    expect(Date.now() / 1000).toBeGreaterThanOrEqual(deadline);
    expect(Date.parse(task.expiresAt) - Date.now()).toBeGreaterThan(60_000);
    expect((await claimCurrent(randomUUID())).task).toBeNull();
    expect((await claimCurrent()).task).toBeNull();
    const lease = { installationId, taskId: task.taskId, leaseId: task.leaseId };
    const data = { ...lease, outcome: outcome === "cancelled" ? "unavailable" : outcome,
      ...(outcome === "captured" ? { capturedUrl: "https://www.linkedin.com/jobs/view/synthetic-role-917611", description } : {}) };
    if (outcome === "cancelled") {
      await json(api, "post", `/v1/action-runs/${started.runId}/cancel`, {});
      expect((await terminal(api, started.runId)).status).toBe("cancelled");
      expect((await api.post(dispatchRoute, { headers: boundHeaders, data: lease })).status()).toBe(409);
      expect((await api.post(completeRoute, { headers: boundHeaders, data })).status()).toBe(409);
      expect((await claim()).task).toBeNull();
      expect(app.external.calls.filter(call => call.path === detailPath)).toHaveLength(1);
      expect(await json(api, "get", "/v1/jobs")).toMatchObject({ jobs: [] });
      return;
    }
    expect((await api.post(completeRoute, { headers, data })).status()).toBe(409);
    expect((await api.post(completeRoute, { headers: boundHeaders, data: { ...data, leaseId: randomUUID() } })).status()).toBe(409);
    if (outcome === "captured" || outcome === "rate_limited") {
      expect((await api.post(completeRoute, { headers: boundHeaders, data })).status()).toBe(409);
    } else if (!priorApi) {
      expect((await api.post(layoutRoute, { headers: boundHeaders, data })).status()).toBe(409);
    }
    await authorizeDispatch(api, boundHeaders, lease);
    if (outcome === "unavailable") {
      const before = await app.chromeCaptureReceipts(started.runId);
      expect(before).toMatchObject({ protocol: "posting-capture-v2", readerProtocol: "posting-capture-v3", tasks: [
        { authorized: false, outcome: "unavailable", reason: null, diagnosticsInReceipt: false },
        { taskId: task.taskId, authorized: true, outcome: null, reason: null, diagnosticsInReceipt: false },
      ] });
      expect(Date.now() - before.lastSeen * 1000).toBeLessThan(75_000);
      expect((await api.post(`${completeRoute}?reason=free-form`, { headers: boundHeaders, data })).status()).toBe(400);
      expect((await api.post(`${completeRoute}?reason=reader_unavailable`, { headers: boundHeaders, data: { ...data, outcome: "rate_limited" } })).status()).toBe(400);
      if (!priorApi) {
        for (const query of ["stage=section_missing", "reason=description_not_ready&stage=untrusted-value",
          "reason=modal_open&stage=section_missing", `reason=description_not_ready&layout=${layoutParam}`,
          `reason=description_not_ready&stage=section_missing&layout=${layoutParam}`,
          `${boundaryQuery}&layout=${layoutParam}&layout=${layoutParam}`]) {
          expect((await api.post(`${completeRoute}?${query}`, { headers: boundHeaders, data })).status()).toBe(400);
        }
        for (const invalid of ["unknown:section:div:-:0", "body_shape:section:div:private:1",
          "body_shape:section:div:p:01", "body_shape:section:none:p:1"]) {
          expect((await api.post(`${boundaryRoute}&layout=${invalid}`, { headers: boundHeaders, data })).status()).toBe(400);
        }
        expect((await api.post(layoutRoute, { headers: boundHeaders, data: { ...data, outcome: "rate_limited" } })).status()).toBe(400);
        expect((await api.post(layoutRoute, { headers: boundHeaders, data: { ...data, leaseId: randomUUID() } })).status()).toBe(409);
        expect(await app.chromeCaptureReceipts(started.runId)).toEqual(before);
      }
    }
    expect((await api.post(dispatchRoute, { headers: boundHeaders, data: lease })).status()).toBe(409);
    if (outcome === "captured") {
      expect((await api.post(completeRoute, { headers: boundHeaders, data: { ...data, capturedUrl: "https://www.linkedin.com/jobs/view/917612" } })).status()).toBe(409);
    }
    const loadingRoute = `${completeRoute}?reason=description_not_ready`;
    const completionRoute = outcome === "unavailable" ? layoutRoute : completeRoute;
    expect(await (await api.post(completionRoute, { headers: boundHeaders, data })).json()).toEqual({ ok: true });
    expect(await (await api.post(completionRoute, { headers: boundHeaders, data })).json()).toEqual({ ok: true });
    if (outcome === "unavailable") {
      if (!priorApi) {
        expect((await api.post(`${loadingRoute}&stage=sections_conflict`, { headers: boundHeaders, data })).status()).toBe(409);
        expect((await api.post(`${boundaryRoute}&layout=body_shape:section:none:-:0`, { headers: boundHeaders, data })).status()).toBe(409);
      }
      expect((await api.post(`${completeRoute}?reason=reader_unavailable`, { headers: boundHeaders, data })).status()).toBe(409);
      const expectedRecord = { taskId: task.taskId, state: "failed", authorized: true, outcome: "unavailable",
        reason: "description_not_ready", ...(!priorApi && { stage: "boundary_unrecognized", layout: layoutDiagnostic }),
        diagnosticsInReceipt: false };
      expect((await app.chromeCaptureReceipts(started.runId)).tasks.filter(row => row.authorized)).toEqual([expectedRecord]);
      if (priorApi) await app.upgradeSource();
      for (const replay of [loadingRoute, boundaryRoute, completionRoute]) {
        expect(await (await api.post(replay, { headers: boundHeaders, data })).json()).toEqual({ ok: true });
      }
      expect((await app.chromeCaptureReceipts(started.runId)).tasks.filter(row => row.authorized)).toEqual([expectedRecord]);
      expect((await claim()).protocol).toBeUndefined();
      expect(await app.chromeCaptureReceipts(started.runId)).toMatchObject({ protocol: "posting-capture-v1", readerProtocol: null });
    } else {
      if (outcome === "captured") {
        expect((await api.post(layoutRoute, { headers: boundHeaders, data: { ...lease, outcome: "unavailable" } })).status()).toBe(409);
      }
      expect((await app.chromeCaptureReceipts(started.runId)).tasks).toEqual([
        { taskId: task.taskId, state: outcome === "captured" ? "succeeded" : "failed", authorized: false, outcome, reason: null,
          diagnosticsInReceipt: false },
      ]);
    }

    const browserThrottle = outcome === "rate_limited"
      ? (await throttles(api, started.runId)).filter(event => event.captureTransport === "paired_chrome")
      : [];
    if (outcome === "rate_limited") {
      expect(browserThrottle).toEqual([expect.objectContaining({ phase: "detail", httpStatus: 429, taskId: task.taskId,
        receiptKey: nativeThrottle.receiptKey, retryAfterSeconds: null, retryAttempt: 2 })]);
      const renewed = browserThrottle[0]!;
      expect(renewed.retryAtEpochSeconds - renewed.limitedAtEpochSeconds).toBeGreaterThanOrEqual(8);
      expect(renewed.retryAtEpochSeconds - renewed.limitedAtEpochSeconds).toBeLessThanOrEqual(16);
      expect((await claim()).task).toBeNull();
      expect(app.external.calls.filter(call => call.path === detailPath)).toHaveLength(1);
    }
    if (outcome === "unavailable" || outcome === "rate_limited") {
      const native = await app.external.next({ match: call => call.path === detailPath, timeout: 24000 });
      if (outcome === "rate_limited") {
        expect(native.receivedAtMs).toBeGreaterThanOrEqual(Math.floor(browserThrottle[0]!.retryAtEpochSeconds * 1000));
      }
      native.raw(`<div class="show-more-less-html__markup"><p>${description}</p></div>`);
    }
    await serveSearchAssessment(app, library, description);
    expect((await completed(api, started.runId)).result).toMatchObject({ status: "completed", newJobs: 1, preparation: { assessedJobs: 1 } });
    const jobs = await json<{ jobs: { job_id: string }[] }>(api, "get", "/v1/jobs");
    expect(jobs.jobs).toHaveLength(1);
    const saved = await json(api, "get", `/v1/jobs/${jobs.jobs[0]!.job_id}`);
    expect(saved).toMatchObject({ full_description: description, provenance: outcome === "captured"
      ? { detailMethod: "paired_chrome.posting_capture", chromePostingCapture: { taskId: task.taskId, url: data.capturedUrl } }
      : { detailMethod: "jobstreaming.fetch_job_detail" } });
    expect(app.external.calls.filter(call => call.path === detailPath)).toHaveLength(outcome === "captured" ? 1 : 2);
    expect(app.external.calls.filter(call => call.path === "/posting-page")).toHaveLength(0);
  });
}

for (const existing of ["captured", "unavailable"] as const) {
  test(`paired Chrome existing-page ${existing} keeps fresh LinkedIn requests behind the deadline`, async ({ api, app }) => {
    const { profile, library } = await createBaseline(api, { ...baseline,
      experience: { target_role: "Synthetic systems engineer", target_locations: "Madrid" } });
    const { headers, installationId, claim } = await pairChrome(api, true);
    const { databaseInstanceId, task: idle } = await claim();
    expect(idle).toBeNull();
    const settings = await json<{ revision: number }>(api, "get", "/v1/discovery/settings");
    await json(api, "patch", "/v1/discovery/settings", { expectedRevision: settings.revision, boards: ["linkedin"], newJobLimit: 1, hoursOld: 0 });
    const search = await action(api, "discovery.search", { queries: [], locations: [], expectedProfileVersion: profile.profileVersion });
    (await app.external.next()).raw(linkedinCard(917611));
    const native = await app.external.next({ match: call => call.path === detailPath });
    native.raw("Synthetic owned posting throttle", { status: 429, headers: { "Retry-After": existing === "captured" ? "30" : "9" } });
    const local = await claimPosting(claim);
    const limit = (await throttles(api, search.runId))[0]!;
    expect(local.mode).toBe("existing_page");
    expect(Date.now() / 1000).toBeLessThan(limit.retryAtEpochSeconds);
    const boundHeaders = { ...headers, "Expected-Database-Instance-Id": databaseInstanceId };
    const lease = { installationId, taskId: local.taskId, leaseId: local.leaseId };
    expect((await api.post(dispatchRoute, { headers: boundHeaders, data: lease })).status()).toBe(409);
    expect((await api.post(completeRoute, { headers: boundHeaders, data: { ...lease, outcome: "rate_limited" } })).status()).toBe(409);
    expect((await api.post(completeRoute, { headers: boundHeaders, data: { ...lease, outcome: "captured",
      capturedUrl: "https://www.linkedin.com/jobs/view/917612", description } })).status()).toBe(409);
    let sourceTask = local;
    if (existing === "captured") {
      expect(await (await api.post(completeRoute, { headers: boundHeaders,
        data: { ...lease, outcome: existing, capturedUrl: postingUrl, description } })).json()).toEqual({ ok: true });
    } else {
      expect(await (await api.post(completeRoute, { headers: boundHeaders, data: { ...lease, outcome: existing } })).json()).toEqual({ ok: true });
      const fresh = await claimPosting(claim);
      expect(Date.now() / 1000).toBeGreaterThanOrEqual(limit.retryAtEpochSeconds);
      expect(fresh.mode).toBeUndefined();
      expect(fresh.taskId).not.toBe(local.taskId);
      sourceTask = fresh;
      const freshLease = { installationId, taskId: fresh.taskId, leaseId: fresh.leaseId };
      await authorizeDispatch(api, boundHeaders, freshLease);
      expect(await (await api.post(completeRoute, { headers: boundHeaders, data: { ...freshLease, outcome: "captured",
        capturedUrl: postingUrl, description } })).json()).toEqual({ ok: true });
    }
    await serveSearchAssessment(app, library, description);
    expect((await completed(api, search.runId)).result).toMatchObject({ status: "completed", newJobs: 1 });
    if (existing === "captured") expect(Date.now() / 1000).toBeLessThan(limit.retryAtEpochSeconds);
    expect(await json(api, "get", "/v1/jobs")).toMatchObject({ jobs: [{ full_description: description,
      provenance: { detailMethod: "paired_chrome.posting_capture", chromePostingCapture: { taskId: sourceTask.taskId,
        ...(existing === "captured" ? { mode: "existing_page" } : {}) } } }] });
    expect(app.external.calls.filter(call => call.path === detailPath)).toHaveLength(1);
    expect((await throttles(api, search.runId)).map(event => event.captureTransport)).toEqual([undefined]);
  });
}

for (const mode of ["navigation", "existing", "missing_title"] as const) {
const existingPage = mode === "existing";
const missingTitle = mode === "missing_title";
previousSearchTest(existingPage ? "a paired Chrome existing-page assessment receipt refreshes the same saved posting before the cutoff" :
  missingTitle ? "a paired Chrome assessment without a verified title releases the exact posting for native fallback" :
  "a paired Chrome assessment receipt refreshes the same saved posting through source-bound parsing", async ({ api, app, playwright }, testInfo) => {
  const { library } = await createBaseline(api);
  const { headers, installationId, claim } = await pairChrome(api, existingPage);
  const { databaseInstanceId, task: idle } = await claim();
  expect(idle).toBeNull();
  const started = await action(api, "discovery.search", { queries: ["Synthetic systems engineer"], locations: ["Madrid"],
    boards: ["linkedin"], hoursOld: 0, newJobLimit: 1, resultsPerSite: 1 });
  const listing = await app.external.next();
  expect(listing.path).toContain("/seeMoreJobPostings/search?");
  listing.raw(linkedinCard(917611));
  const retry = await app.external.next({ match: call => call.path === "/posting-page" });
  expect(retry.body).toEqual({ url: postingUrl });
  retry.respond({ finalUrl: postingUrl, statusCode: 429, html: "", navigation: {
    requestedAt: new Date(retry.receivedAtMs).toISOString(), receivedAt: new Date().toISOString(), retryAfter: existingPage ? "35" : "6",
  } });
  const jobs = await json<{ jobs: { job_id: string; revision: number; company: string; source_hash: string }[] }>(api, "get", "/v1/jobs");
  expect(jobs.jobs).toHaveLength(1);
  const saved = jobs.jobs[0]!;
  expect(saved.revision).toBe(1);
  expect(saved.company).toBe("Synthetic Board Company");
  await expect.poll(async () => (await json<{ events: { payload: { phase: string; jobId: string; postingRevision: number } }[] }>(api, "get",
    `/v1/events?aggregateId=${started.runId}&type=DiscoverySourceRateLimited`)).events.map(event => event.payload))
    .toContainEqual(expect.objectContaining({ phase: "assessment", jobId: saved.job_id, postingRevision: saved.revision }));

  const task = await claimPosting(claim);
  await app.upgradeSource();
  const boundHeaders = { ...headers, "Expected-Database-Instance-Id": databaseInstanceId };
  const lease = { installationId, taskId: task.taskId, leaseId: task.leaseId };
  if (existingPage) {
    expect(task.mode).toBe("existing_page");
    expect((await api.post(dispatchRoute, { headers: boundHeaders, data: lease })).status()).toBe(409);
  } else {
    await authorizeDispatch(api, boundHeaders, lease);
  }
  const title = "Synthetic Systems Engineer";
  const employer = existingPage ? saved.company : "Synthetic Current Company";
  const parsed = await withPackagedChromePostingReader(playwright.chromium, testInfo, inspect => inspect({
    url: task.url, jobId: "917611",
    documentTitle: `${missingTitle ? "Ambiguous" : title} | ${employer} | LinkedIn`,
    markup: `<main>${signedInPostingHeader(title, employer, title, existingPage ? "" : employer)}
      <div><div><h2>About the job</h2></div><div><p>${description}</p></div><p>Unrelated sibling text.</p></div>
      <div><h2>More jobs</h2><p>Unrelated recommendation.</p></div></main>`,
  }));
  expect(parsed).toMatchObject({ outcome: "captured", capturedUrl: postingUrl, description });
  if (parsed.outcome !== "captured") throw new Error("The paired content script returned no exact description.");
  const capture = { ...lease, ...parsed };
  expect((await api.post(completeRoute, { headers: boundHeaders,
    data: { ...capture, capturedUrl: "https://www.linkedin.com/jobs/view/917612" } })).status()).toBe(409);
  expect((await api.post(completeRoute, { headers: boundHeaders, data: { ...capture, postingText: description } })).status()).toBe(409);
  expect(await (await api.post(completeRoute, { headers: boundHeaders, data: capture })).json()).toEqual({ ok: true });
  if (missingTitle) {
    expect(parsed.postingText).toBeUndefined();
    expect(await (await api.post(completeRoute, { headers: boundHeaders, data: capture })).json()).toEqual({ ok: true });
    expect((await api.post(completeRoute, { headers: boundHeaders, data: { ...capture, description: "Different description." } })).status()).toBe(409);
    const fallback = await app.external.next({ match: call => call.path === "/posting-page", timeout: 20_000 });
    expect(fallback.body).toEqual({ url: postingUrl });
    expect(await json(api, "get", `/v1/jobs/${saved.job_id}`)).toMatchObject({ revision: saved.revision });
    await json(api, "post", `/v1/action-runs/${started.runId}/cancel`, {});
    expect((await terminal(api, started.runId)).status).toBe("cancelled");
    return;
  }
  const postingText = `${existingPage ? title : `${title}\n${employer}`}\n\n${description}`;
  expect(parsed.postingText).toBe(postingText);

  const interpretation = await modelCall(app, "page_interpretation");
  expect(modelSources(interpretation).find(source => source.source_id === "rendered_page")?.text).toContain(postingText);
  const perceived = (value: string) => ({ value, citations: citeSources(interpretation, ["rendered_page"]), rationale: "The controlled Chrome pane is current source evidence." });
  interpretation.reply({ page_kind: perceived("posting"), access_state: perceived("clear"),
    availability: perceived("unknown"), apply_control: perceived("unknown") });
  const extraction = await modelCall(app, "posting_extraction");
  const lines = (extraction.body["context"] as {
    line_inventory: { source_id: string; lines: { line_id: string }[] }[];
  }).line_inventory.find(slot => slot.source_id === "rendered_page")!.lines;
  const cited = (value: string) => ({ value, citations: citeSources(extraction, ["rendered_page"]), rationale: "The visible posting text supplies this field." });
  const absent = { value: "", citations: [], rationale: "The posting text does not show this field." };
  extraction.reply({
    title: cited(title), employer: existingPage ? absent : cited(employer), location: absent, salary: absent, application_url: absent,
    description: { source_id: "rendered_page", first_line_id: lines.at(-1)!.line_id, last_line_id: lines.at(-1)!.line_id,
      value: null, citations: [], rationale: "The final line contains the exact job description." },
    source_origins: [],
  });
  const quality = await modelCall(app, "description_quality");
  quality.reply({ verdict: "sufficient", confidence: "high", citations: citeSources(quality, ["description"]),
    rationale: "The exact posting description states a responsibility." });
  await serveSavedAssessment(app, library);
  expect((await completed(api, started.runId)).result).toMatchObject({ status: "completed", newJobs: 1, preparation: { assessedJobs: 1 } });
  const finalJobs = await json<{ jobs: { job_id: string }[] }>(api, "get", "/v1/jobs");
  expect(finalJobs.jobs.map(job => job.job_id)).toEqual([saved.job_id]);
  const refreshed = await json(api, "get", `/v1/jobs/${saved.job_id}`);
  expect(refreshed).toMatchObject({ revision: 2, company: employer, full_description: description,
    provenance: { captureProvenance: { sourceKind: "paired_chrome_posting_capture", taskId: task.taskId } } });
  if (existingPage) {
    const limit = (await throttles(api, started.runId)).find(event => event.phase === "assessment")!;
    expect(Date.now() / 1000).toBeLessThan(limit.retryAtEpochSeconds);
    expect(refreshed).toMatchObject({ provenance: {
      captureProvenance: { captureMode: "existing_page" },
      retainedFields: { company: { postingRevision: saved.revision, sourceHash: saved.source_hash } },
    } });
  }
  expect(app.external.calls.filter(call => call.path === "/posting-page")).toHaveLength(1);
});
}

previousSearchTest("a paired Chrome assessment 429 renews the same saved-posting cooldown across worker restart", async ({ api, app }) => {
  await createBaseline(api);
  const { headers, installationId, claim } = await pairChrome(api);
  const { databaseInstanceId, task: idle } = await claim();
  expect(idle).toBeNull();
  const started = await action(api, "discovery.search", { queries: ["Synthetic systems engineer"], locations: ["Madrid"],
    boards: ["linkedin"], hoursOld: 0, newJobLimit: 1, resultsPerSite: 1 });
  const listing = await app.external.next();
  expect(listing.path).toContain("/seeMoreJobPostings/search?");
  listing.raw(linkedinCard(917611));
  const native = await app.external.next({ match: call => call.path === "/posting-page" });
  expect(native.body).toEqual({ url: postingUrl });
  native.respond({ finalUrl: postingUrl, statusCode: 429, html: "", navigation: {
    requestedAt: new Date(native.receivedAtMs).toISOString(), receivedAt: new Date().toISOString(), retryAfter: "5",
  } });

  const task = await claimPosting(claim);
  const boundHeaders = { ...headers, "Expected-Database-Instance-Id": databaseInstanceId };
  const lease = { installationId, taskId: task.taskId, leaseId: task.leaseId };
  await authorizeDispatch(api, boundHeaders, lease);
  const report = { ...lease, outcome: "rate_limited" };
  expect((await api.post(completeRoute, { headers: boundHeaders, data: { ...report, retryAfter: "5" } })).status()).toBe(400);
  expect(await (await api.post(completeRoute, { headers: boundHeaders, data: report })).json()).toEqual({ ok: true });
  expect(await (await api.post(completeRoute, { headers: boundHeaders, data: report })).json()).toEqual({ ok: true });
  const events = await throttles(api, started.runId);
  const browser = events.filter(event => event.captureTransport === "paired_chrome");
  const original = events.find(event => event.phase === "assessment" && !event.captureTransport)!;
  expect(browser).toEqual([expect.objectContaining({ phase: "assessment", taskId: task.taskId, httpStatus: 429,
    retryAfterSeconds: null, jobId: original.jobId, postingRevision: original.postingRevision })]);
  const renewed = browser[0]!;
  expect(renewed.retryAtEpochSeconds - renewed.limitedAtEpochSeconds).toBeGreaterThanOrEqual(60);
  expect(renewed.retryAtEpochSeconds).toBeGreaterThan(original.retryAtEpochSeconds);
  const waiting = () => json(api, "get", `/v1/preparation/runs/${started.runId}`);
  const paused = { status: "running", steps: expect.arrayContaining([expect.objectContaining({
    jobId: original.jobId, stage: "enrich", status: "pending",
    result: { reason: "linkedin_rate_limited", retryAtEpochSeconds: renewed.retryAtEpochSeconds },
  })]) };
  expect(await waiting()).toMatchObject(paused);
  await app.upgradeSource();
  expect(await waiting()).toMatchObject(paused);
  expect((await claim()).task).toBeNull();
  expect(app.external.calls.filter(call => call.path === "/posting-page")).toHaveLength(1);
  await json(api, "post", `/v1/action-runs/${started.runId}/cancel`, {});
  expect((await terminal(api, started.runId)).status).toBe("cancelled");
});

previousSearchTest("a paired Chrome dispatch is refused when another posting renews the shared cooldown after claim", async ({ api, app }) => {
  await createBaseline(api);
  const { headers, installationId, claim } = await pairChrome(api);
  const { databaseInstanceId } = await claim();
  const started = await action(api, "discovery.search", { queries: ["Synthetic systems engineer"], locations: ["Madrid"],
    boards: ["linkedin"], hoursOld: 0, newJobLimit: 2, resultsPerSite: 2 });
  const listing = await app.external.next();
  expect(listing.path).toContain("/seeMoreJobPostings/search?");
  listing.raw(linkedinCard(917611) + linkedinCard(917612).replace("Synthetic Systems Engineer", "Synthetic Research Engineer"));
  const first = await app.external.next({ match: call => call.path === "/posting-page" });
  const second = await app.external.next({ match: call => call.path === "/posting-page" });
  const answerThrottle = (call: typeof first, retryAfter: string) => {
    call.respond({ finalUrl: String(call.body["url"]), statusCode: 429, html: "", navigation: {
      requestedAt: new Date(call.receivedAtMs).toISOString(), receivedAt: new Date().toISOString(), retryAfter,
    } });
  };
  answerThrottle(first, "5");
  const task = await claimPosting(claim, String(first.body["url"]));
  const lease = { installationId, taskId: task.taskId, leaseId: task.leaseId };
  const boundHeaders = { ...headers, "Expected-Database-Instance-Id": databaseInstanceId };

  answerThrottle(second, "25");
  await expect.poll(async () => (await throttles(api, started.runId)).map(event => event.retryAfterSeconds))
    .toContain(25);
  await app.upgradeSource();
  const denied = await api.post(dispatchRoute, { headers: boundHeaders, data: lease });
  expect(denied.status()).toBe(409);
  expect(await denied.json()).toMatchObject({ error: { code: "revision_conflict", message: expect.stringContaining("cooling down") } });
  expect((await api.post(completeRoute, { headers: boundHeaders, data: { ...lease, outcome: "rate_limited" } })).status()).toBe(409);
  const unavailable = { ...lease, outcome: "unavailable" };
  expect(await (await api.post(completeRoute, { headers: boundHeaders, data: unavailable })).json()).toEqual({ ok: true });
  expect((await api.post(layoutRoute, { headers: boundHeaders, data: unavailable })).status()).toBe(409);
  const renewed = (await throttles(api, started.runId)).find(event => event.retryAfterSeconds === 25)!;
  expect(renewed.retryAtEpochSeconds * 1000).toBeGreaterThan(Date.now());
  expect((await claim()).task).toBeNull();
  expect(app.external.calls.filter(call => call.path === "/posting-page")).toHaveLength(2);
  await json(api, "post", `/v1/action-runs/${started.runId}/cancel`, {});
  expect((await terminal(api, started.runId)).status).toBe("cancelled");
});

previousSearchTest("a paired Chrome poll claims each due navigation despite queued reads and native contention", async ({ api, app }) => {
  await createBaseline(api);
  const { headers, installationId, claim } = await pairChrome(api, true);
  const { databaseInstanceId } = await claim();
  const boundHeaders = { ...headers, "Expected-Database-Instance-Id": databaseInstanceId };
  const peer = await json<{ job_id: string; revision: number }>(api, "post", "/v1/jobs/capture", {
    url: "https://www.linkedin.com/jobs/view/917613", title: "Synthetic peer posting", company: "Synthetic Board Company",
    description: "Maintain the peer posting fixture.",
  });
  const started = await action(api, "discovery.search", { queries: ["Synthetic systems engineer"], locations: ["Madrid"],
    boards: ["linkedin"], hoursOld: 0, newJobLimit: 2, resultsPerSite: 2 });
  const listing = await app.external.next();
  listing.raw(linkedinCard(917611) + linkedinCard(917612).replace("Synthetic Systems Engineer", "Synthetic Research Engineer"));
  const firstNative = await app.external.next({ match: call => call.path === "/posting-page" });
  const secondNative = await app.external.next({ match: call => call.path === "/posting-page" });
  const throttleTime = Date.now();
  for (const call of [firstNative, secondNative]) {
    call.respond({ finalUrl: String(call.body["url"]), statusCode: 429, html: "", navigation: {
      requestedAt: new Date(call.receivedAtMs).toISOString(), receivedAt: new Date().toISOString(), retryAfter: "18",
    } });
  }
  await expect.poll(async () => (await throttles(api, started.runId)).filter(event => event.phase === "assessment")).toHaveLength(2);
  const cutoff = Math.max(...(await throttles(api, started.runId)).map(event => event.retryAtEpochSeconds));
  await app.upgradeSource();
  const waitUntil = (at: number) => new Promise(resolve => setTimeout(resolve, Math.max(0, at - Date.now())));
  await waitUntil(throttleTime + 30_000);
  const first = (await claim()).task;
  expect(first).not.toBeNull();
  expect(first!.mode).toBeUndefined();
  expect(Date.now() / 1000).toBeGreaterThanOrEqual(cutoff);
  const firstLease = { installationId, taskId: first!.taskId, leaseId: first!.leaseId };
  await authorizeDispatch(api, boundHeaders, firstLease);

  // Use only the extension's 30-second polling cadence. While another
  // navigation holds the browser, the queued posting has had no claim window.
  await waitUntil(throttleTime + 56_000);
  const peerRefresh = await api.post(`/v1/jobs/${peer.job_id}/refresh`, { data: { expectedRevision: peer.revision } });
  expect(peerRefresh.status()).toBe(409);
  expect(await peerRefresh.json()).toMatchObject({ error: { code: "posting_check_deferred_source_rate_limited" } });
  expect(app.external.calls.filter(call => call.path === "/posting-page")).toHaveLength(2);
  expect(await (await api.post(completeRoute, { headers: boundHeaders,
    data: { ...firstLease, outcome: "unavailable" } })).json()).toEqual({ ok: true });

  await waitUntil(throttleTime + 60_000);
  const second = (await claim()).task;
  expect(second).not.toBeNull();
  expect(second!.mode).toBeUndefined();
  expect(new Set([first!.url, second!.url])).toEqual(new Set([firstNative.body["url"], secondNative.body["url"]]));
  await authorizeDispatch(api, boundHeaders, { installationId, taskId: second!.taskId, leaseId: second!.leaseId });
  expect(app.external.calls.filter(call => call.path === "/posting-page")).toHaveLength(2);
  await json(api, "post", `/v1/action-runs/${started.runId}/cancel`, {});
  expect((await terminal(api, started.runId)).status).toBe("cancelled");
});
