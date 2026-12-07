import type { APIRequestContext } from "@playwright/test";
import { action, completed, expect, json, modelCall, test, type ApplicationStack, type ExternalCall } from "../harness/fixtures.js";
import { linkedinCard, linkedinDescription, testWithUnavailablePostingPages as legacyTest } from "./linkedin-data.js";
import { indeedPage } from "./indeed-data.js";
import { modelSources } from "./requirements-data.js";

const listing = "/jobstreaming/linkedin/jobs-guest/jobs/api/seeMoreJobPostings/search";
const detailPath = (id: number) => `/jobstreaming/linkedin/jobs/view/${id}`;

async function nextLinkedIn(app: ApplicationStack) {
  const call = await app.external.next({ timeout: 35_000, match: (request) => request.path.startsWith("/jobstreaming/linkedin/") });
  return { call, url: new URL(call.path, "http://localhost") };
}

async function serveDetail(app: ApplicationStack, id: number) {
  const { call, url } = await nextLinkedIn(app);
  expect(url.pathname).toBe(detailPath(id));
  await acceptPosting(app, call, `Maintain synthetic recovery service ${id}.`);
}

async function settleLegacyAssessment(app: ApplicationStack, description: string) {
  const call = await app.external.next({ match: request => request.path === "/model"
    && request.body["operation"] === "jobs.role_analysis" && modelSources(request).some(source => source.text === description) });
  call.respond({ error: "Synthetic assessment unavailable" }, 503);
}

async function acceptPosting(app: ApplicationStack, call: ExternalCall, description: string) {
  call.raw(linkedinDescription(description));
  await settleLegacyAssessment(app, description);
}

async function completedAcquisition(api: APIRequestContext, runId: string) {
  await completed(api, runId);
  const { runs } = await json<{ runs: { runId: string; status: string; failures: unknown[]; newJobs: number }[] }>(api, "get", "/v1/discovery/runs");
  const run = runs.find(row => row.runId === runId);
  expect(run).toMatchObject({ status: "completed", failures: [] });
  return run!;
}

test("the interrupted LinkedIn detail gets the next board request and yields one query after a repeated 429", async ({ api, app }) => {
  const detail = detailPath(8122);
  const queries = ["Track A", "Track B", "Track C"];
  const { runId } = await action(api, "discovery.search", { queries, locations: ["Madrid"], boards: ["linkedin"], newJobLimit: 6, hoursOld: 0 });
  const first = await nextLinkedIn(app);
  expect(first.url.pathname).toBe(listing);
  expect(first.url.searchParams.get("keywords")).toBe(queries[0]);
  first.call.raw(linkedinCard(8121).replace("Synthetic Systems Engineer", "First synthetic vacancy") + linkedinCard(8122));
  await serveDetail(app, 8121);
  const blocked = await nextLinkedIn(app);
  expect(blocked.url.pathname).toBe(detail);
  blocked.call.raw("Too many requests", { status: 429, headers: { "Retry-After": "5" } });
  const events = (type: string) => json<{ events: { payload: { unitId: string; receiptKey: string; phase: string; httpStatus: number;
    retryAtEpochSeconds: number; requestedAt: string } }[] }>(api, "get", `/v1/events?aggregateId=${runId}&type=${type}`);
  await expect.poll(async () => (await events("DiscoverySourceRateLimited")).events.length).toBe(1);
  const before = await app.discoveryCheckpoint(runId);
  expect(before.receiptKeys.filter((row) => row.isNew)).toHaveLength(1);
  await app.restartWorker();

  const firstRetry = await nextLinkedIn(app);
  expect(firstRetry.url.pathname).toBe(detail);
  firstRetry.call.raw("Too many requests", { status: 429, headers: { "Retry-After": "5" } });
  const peer = await nextLinkedIn(app);
  expect(peer.url.pathname).toBe(listing);
  expect(queries.slice(1)).toContain(peer.url.searchParams.get("keywords"));
  peer.call.raw("");

  const secondRetry = await nextLinkedIn(app);
  expect(secondRetry.url.pathname).toBe(detail);
  const recoveredDescription = "Operate the recovery test catalog.";
  secondRetry.call.raw(linkedinDescription(recoveredDescription));
  const other = await nextLinkedIn(app);
  expect(other.url.pathname).toBe(listing);
  expect(new Set([peer.url.searchParams.get("keywords"), other.url.searchParams.get("keywords")])).toEqual(new Set(queries.slice(1)));
  other.call.raw("");
  expect((await completedAcquisition(api, runId)).newJobs).toBe(2);
  expect(await json(api, "get", "/v1/jobs")).toMatchObject({ jobs: expect.arrayContaining([
    expect.objectContaining({ full_description: "Maintain synthetic recovery service 8121." }),
    expect.objectContaining({ full_description: recoveredDescription }),
  ]) });
  const after = await app.discoveryCheckpoint(runId);
  expect(after.request.fingerprint).toBe(before.request.fingerprint);
  expect(after.receiptKeys).toEqual(expect.arrayContaining(before.receiptKeys));
  expect(after.received.map((item) => item.status)).not.toContain("pending");
  const limits = (await events("DiscoverySourceRateLimited")).events.reverse().map(event => event.payload);
  const retries = (await events("DiscoverySourceRetryResponse")).events.reverse().map(event => event.payload);
  expect(limits).toHaveLength(2);
  expect(retries.map(response => response.httpStatus)).toEqual([429, 200]);
  for (const [index, retry] of retries.entries()) {
    const limit = limits[index]!;
    expect(limit.receiptKey).toMatch(/^jobstreaming:/);
    expect(retry).toMatchObject({ unitId: limit.unitId, receiptKey: limit.receiptKey, phase: "detail", retryAtEpochSeconds: limit.retryAtEpochSeconds });
    expect(Date.parse(retry.requestedAt)).toBeGreaterThanOrEqual(Math.trunc(limit.retryAtEpochSeconds * 1000));
  }
});

test("two interrupted LinkedIn listing queries both resume ahead of a fresh query", async ({ api, app }, info) => {
  const queries = ["Listing A", "Listing B", "Listing C"];
  const { runId } = await action(api, "discovery.search", { queries, locations: ["Madrid"], boards: ["linkedin"], newJobLimit: 6, hoursOld: 0 });
  const sequence = [
    { path: listing, query: queries[0], throttled: true },
    { path: listing, query: queries[0], throttled: true },
    { path: listing, query: queries[1], throttled: true },
    { path: listing, query: queries[0], id: 8223 },
    { path: detailPath(8223), minimumGap: 15_000 },
    { path: listing, query: queries[1], id: 8224 },
    { path: detailPath(8224), minimumGap: 13_000 },
    { path: listing, query: queries[2], minimumGap: 12_000 },
  ];
  const lastDescription = `Maintain the synthetic recovery service at ${detailPath(8224)}.`;
  const arrivals: { path: string; query: string | null; arrivedAtMs: number; reservationDeadlineMs: number }[] = [];
  for (const step of sequence) {
    const { call, url } = await nextLinkedIn(app);
    const query = url.searchParams.get("keywords");
    expect(url.pathname).toBe(step.path);
    if (step.query) expect(query).toBe(step.query);
    // Sample the shared board reservation while the response is held.
    const reservationDeadlineMs = await app.linkedInReservationDeadline();
    if (step.minimumGap)
      expect(reservationDeadlineMs - arrivals.at(-1)!.reservationDeadlineMs).toBeGreaterThanOrEqual(step.minimumGap);
    arrivals.push({ path: step.path, query, arrivedAtMs: call.receivedAtMs, reservationDeadlineMs });
    if (step.throttled) call.raw("Too many requests", { status: 429, headers: { "Retry-After": "1" } });
    else if (step.path === detailPath(8224)) call.raw(linkedinDescription(lastDescription));
    else if (step.path !== listing) await acceptPosting(app, call, `Maintain the synthetic recovery service at ${step.path}.`);
    else call.raw(step.id ? linkedinCard(step.id) : "");
  }
  await info.attach("linkedin-shared-request-order", { contentType: "application/json", body: JSON.stringify(arrivals) });
  expect((await completedAcquisition(api, runId)).newJobs).toBe(2);
  expect(await json(api, "get", "/v1/jobs")).toMatchObject({ jobs: expect.arrayContaining([
    expect.objectContaining({ full_description: `Maintain the synthetic recovery service at ${detailPath(8223)}.` }),
    expect.objectContaining({ full_description: lastDescription }),
  ]) });
  const retries = await json<{ events: { payload: { phase: string; httpStatus: number; unitId: string } }[] }>(api, "get",
    `/v1/events?aggregateId=${runId}&type=DiscoverySourceRetryResponse`);
  const responses = retries.events.reverse().map(event => event.payload);
  expect(responses.map(response => [response.phase, response.httpStatus])).toEqual([["listing", 429], ["listing", 200], ["listing", 200]]);
  expect(responses[0]!.unitId).toBe(responses[1]!.unitId);
  expect(responses[2]!.unitId).not.toBe(responses[0]!.unitId);
});

legacyTest("an interrupted LinkedIn detail can use the last slot when fresh-query allocation favors a sibling", async ({ api, app }) => {
  await json(api, "post", "/v1/jobs/capture", { url: "https://example.com/jobs/old-listing",
    title: "Synthetic Systems Engineer", company: "Synthetic Board Company", description: "Prior unrelated work." });
  const queries = ["Budget A", "Budget B", "Budget C"];
  const { runId } = await action(api, "discovery.search", { queries, locations: ["Madrid"],
    boards: ["linkedin", "indeed"], newJobLimit: 2, hoursOld: 0 });
  const first = await nextLinkedIn(app);
  expect(first.url.searchParams.get("keywords")).toBe(queries[0]);
  first.call.raw(linkedinCard(8311) + linkedinCard(8312).replace("Synthetic Systems Engineer", "Surplus listing"));
  const blocked = await nextLinkedIn(app);
  expect(blocked.url.pathname).toBe("/jobstreaming/linkedin/jobs/view/8311");
  blocked.call.raw("Too many requests", { status: 429, headers: { "Retry-After": "8" } });
  const firstPeer = await app.external.next({ match: call => call.path === "/jobstreaming/indeed" });
  expect(firstPeer.body["query"]).toContain('what: "Budget A"');
  const { events } = await json<{ events: { payload: { retryAtEpochSeconds: number } }[] }>(api, "get",
    `/v1/events?aggregateId=${runId}&type=DiscoverySourceRateLimited`);
  await expect.poll(() => Date.now(), { timeout: 12_000 }).toBeGreaterThanOrEqual(events[0]!.payload.retryAtEpochSeconds * 1000);
  firstPeer.respond(indeedPage({ jobs: [{ job_key: "budget-1", title: "Indeed budget vacancy", company: "Fixture", description: "One new job.", location: "Madrid" }],
    cursor: null, complete: true }));
  const retry = await nextLinkedIn(app);
  expect(retry.url.pathname).toBe(blocked.url.pathname);
  const before = await app.discoveryCheckpoint(runId);
  expect(before.receiptKeys.filter(row => row.isNew)).toHaveLength(1);
  retry.call.raw('<div class="show-more-less-html__markup"><p>Accept a distinct recovered position.</p></div>');

  (await modelCall(app, "jobs.role_analysis")).respond({ error: "Synthetic assessment unavailable" }, 503);
  expect((await completedAcquisition(api, runId)).newJobs).toBe(2);
  const final = await app.discoveryCheckpoint(runId);
  expect(final.receiptKeys.filter(row => row.isNew)).toHaveLength(2);
  expect(final.received.filter(row => row.status === "beyond_limit")).toHaveLength(1);
  expect(app.external.calls.filter(call => call.path.startsWith("/jobstreaming/linkedin/"))).toHaveLength(3);
});

test("a screened-out LinkedIn page gives another role a turn before a second location for the first role", async ({ api, app }) => {
  const settings = await json<{ revision: number }>(api, "get", "/v1/discovery/settings");
  await json(api, "patch", "/v1/discovery/settings", {
    expectedRevision: settings.revision, exactTitleExclusions: ["Synthetic Systems Engineer"],
  });
  const queries = ["Principal fixture", "Security fixture"];
  const { runId } = await action(api, "discovery.search", {
    queries, locations: ["Barcelona", "Madrid"], boards: ["linkedin"], newJobLimit: 1, hoursOld: 0,
  });
  const first = await nextLinkedIn(app);
  expect(first.url.searchParams.get("keywords")).toBe(queries[0]);
  expect(first.url.searchParams.get("location")).toBe("Barcelona");
  first.call.raw(linkedinCard(8711));

  const peer = await nextLinkedIn(app);
  const afterFirst = await app.discoveryCheckpoint(runId);
  expect(afterFirst.received.map(item => item.status)).toContain("excluded");
  expect(peer.url.searchParams.get("keywords"), peer.url.pathname + peer.url.search).toBe(queries[1]);
  peer.call.raw(linkedinCard(8712).replace("Synthetic Systems Engineer", "Eligible security fixture"));
  await serveDetail(app, 8712);
  expect((await completedAcquisition(api, runId)).newJobs).toBe(1);
});

test("a repeatedly blocked LinkedIn detail yields to a different role before another location for the same role", async ({ api, app }) => {
  const queries = ["Role A fixture", "Role B fixture"];
  const { runId } = await action(api, "discovery.search", {
    queries, locations: ["Barcelona", "Madrid"], boards: ["linkedin"], newJobLimit: 1, hoursOld: 0,
  });
  const first = await nextLinkedIn(app);
  expect(first.url.searchParams.get("keywords")).toBe(queries[0]);
  first.call.raw(linkedinCard(8721));
  for (let count = 0; count < 2; count++) {
    const request = await nextLinkedIn(app);
    expect(request.url.pathname).toBe(detailPath(8721));
    request.call.raw("Too many requests", { status: 429, headers: { "Retry-After": "1" } });
  }

  const peer = await nextLinkedIn(app);
  expect(peer.url.pathname).toBe(listing);
  expect(peer.url.searchParams.get("keywords")).toBe(queries[1]);
  peer.call.raw(linkedinCard(8722).replace("Synthetic Systems Engineer", "Eligible peer fixture"));
  await serveDetail(app, 8722);
  expect((await completedAcquisition(api, runId)).newJobs).toBe(1);
});

test("two repeatedly throttled LinkedIn roles give an untried third role a turn", async ({ api, app }) => {
  const [first, second, third] = ["Role A fixture", "Role B fixture", "Role C fixture"];
  const { runId } = await action(api, "discovery.search", {
    queries: [first, second, third], locations: ["Barcelona"], boards: ["linkedin"], newJobLimit: 1, hoursOld: 0,
  });
  for (const query of [first, first, second, first]) {
    const request = await nextLinkedIn(app);
    expect(request.url.pathname).toBe(listing);
    expect(request.url.searchParams.get("keywords")).toBe(query);
    request.call.raw("Too many requests", { status: 429, headers: { "Retry-After": "1" } });
  }
  const request = await nextLinkedIn(app);
  expect(request.url.pathname).toBe(listing);
  expect(request.url.searchParams.get("keywords")).toBe(third);
  request.call.raw(linkedinCard(8731).replace("Synthetic Systems Engineer", "Eligible third role fixture"));
  await serveDetail(app, 8731);
  expect((await completedAcquisition(api, runId)).newJobs).toBe(1);
});
