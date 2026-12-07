import { action, completed, expect, json, type ApplicationStack } from "../harness/fixtures.js";
import { indeedPage } from "./indeed-data.js";
import { linkedinCard, testWithUnavailablePostingPages as test } from "./linkedin-data.js";
import { modelSources, typedExtraction } from "./requirements-data.js";

const listingPath = "/jobstreaming/linkedin/jobs-guest/jobs/api/seeMoreJobPostings/search";
const detailPath = "/jobstreaming/linkedin/jobs/view/8411";

async function extractionFor(app: ApplicationStack, description: string) {
  const call = await app.external.next({ match: request => request.path === "/model" });
  expect(call.body["operation"]).toBe("requirements.extract");
  expect(modelSources(call)[0]!.text).toBe(description);
  return call;
}

for (const phase of ["detail", "listing"] as const) {
  test(`a worker loss during a LinkedIn retry replays the interrupted ${phase} before a fresh query`, async ({ api, app }) => {
    if (phase === "detail") {
      await json(api, "post", "/v1/jobs/capture", { url: "https://example.com/jobs/known-title",
        title: "Synthetic Systems Engineer", company: "Synthetic Board Company", description: "Previously captured duties." });
    }
    const { runId } = await action(api, "discovery.search", { queries: ["Crash A", "Crash B"], locations: ["Madrid"],
      boards: ["linkedin", "indeed"], newJobLimit: 2, hoursOld: 0 });
    const nextBoard = () => app.external.next({ match: call => call.path.startsWith("/jobstreaming/"), timeout: 35_000 });
    const first = await nextBoard();
    const firstUrl = new URL(first.path, "http://localhost");
    expect(firstUrl.pathname).toBe(listingPath);
    expect(firstUrl.searchParams.get("keywords")).toBe("Crash A");
    if (phase === "detail") first.raw(linkedinCard(8411));
    const limited = phase === "detail" ? await nextBoard() : first;
    expect(new URL(limited.path, "http://localhost").pathname).toBe(phase === "detail" ? detailPath : listingPath);
    limited.raw("Too many requests", { status: 429, headers: { "Retry-After": "8" } });
    const peer = await nextBoard();
    expect(peer.path).toBe("/jobstreaming/indeed");
    expect(peer.body["query"]).toContain('what: "Crash A"');
    const { events } = await json<{ events: { payload: { retryAtEpochSeconds: number } }[] }>(api, "get",
      `/v1/events?aggregateId=${runId}&type=DiscoverySourceRateLimited`);
    const deadline = events[0]!.payload.retryAtEpochSeconds;
    await expect.poll(() => Date.now(), { timeout: 13_000 }).toBeGreaterThanOrEqual(deadline * 1000);
    const peerDescription = "Responsabilidades específicas del puesto de trabajo.";
    peer.respond(indeedPage({ jobs: [{ job_key: "first-crash-slot", title: "Synthetic peer vacancy", company: "Fixture",
      description: peerDescription, location: "Madrid" }], complete: true, cursor: null }));
    const extraction = await extractionFor(app, peerDescription);
    extraction.reply(typedExtraction(extraction, { classification: "non_english", status: "unsupported_language" }));

    const retry = await nextBoard();
    expect(retry.path).toBe(limited.path);
    expect(retry.receivedAtMs).toBeGreaterThanOrEqual(Math.floor(deadline * 1000));
    retry.holdResponseBody();
    const retryEvents = () => json<{ events: { payload: { httpStatus: number; phase: string; unitId: string; retryAtEpochSeconds: number } }[] }>(
      api, "get", `/v1/events?aggregateId=${runId}&type=DiscoverySourceRetryResponse`);
    // BoardSession returns a buffered response. Headers alone cannot advance retry progress.
    expect((await retryEvents()).events).toHaveLength(0);
    const committed = () => json<{ events: { payload: { unitId: string; phase: string; receiptKey?: string; hasDescription?: boolean } }[] }>(
      api, "get", `/v1/events?aggregateId=${runId}&type=DiscoverySourceRetryProgressCommitted`);
    expect((await committed()).events).toHaveLength(0);
    const before = await app.discoveryCheckpoint(runId);
    expect(before.receiptKeys.filter(row => row.isNew)).toHaveLength(1);
    if (phase === "detail") expect(before.received.some(row => row.site === "linkedin" && row.status === "pending")).toBe(true);
    await app.restartWorker();

    const replay = await nextBoard();
    expect(replay.path).toBe(limited.path);
    replay.raw(phase === "detail" ? '<div class="show-more-less-html__markup"><p>Replayed distinct duties.</p></div>' : linkedinCard(8412));
    if (phase === "listing") {
      const detail = await nextBoard();
      expect(detail.path).toBe("/jobstreaming/linkedin/jobs/view/8412");
      detail.raw('<div class="show-more-less-html__markup"><p>Replayed distinct duties.</p></div>');
    }
    (await extractionFor(app, "Replayed distinct duties.")).respond({ error: "Synthetic assessment unavailable" }, 503);
    await completed(api, runId);
    const after = await app.discoveryCheckpoint(runId);
    expect(after.request.fingerprint).toBe(before.request.fingerprint);
    expect(after.receiptKeys.filter(row => row.isNew)).toHaveLength(2);
    expect(after.received.map(row => row.status)).not.toContain("pending");
    const responses = (await retryEvents()).events.map(event => event.payload);
    expect(responses).toEqual([expect.objectContaining({ phase, retryAtEpochSeconds: deadline, httpStatus: 200 })]);
    expect((await committed()).events.map(event => event.payload)).toEqual([expect.objectContaining({
      phase, retryAtEpochSeconds: deadline, unitId: responses[0]!.unitId, progress: phase === "detail" ? "detail_saved" : "page_acknowledged",
      ...(phase === "detail" ? { receiptKey: expect.stringMatching(/^jobstreaming:/), hasDescription: true } : {}),
    })]);
  });
}

test("an interrupted detail can commit a peer query's saved description without another HTTP retry", async ({ api, app }) => {
  await json(api, "post", "/v1/jobs/capture", { url: "https://example.com/jobs/prior-peer",
    title: "Synthetic Systems Engineer", company: "Synthetic Board Company", description: "Previous duties." });
  const { runId } = await action(api, "discovery.search", { queries: ["Peer A", "Peer B"], locations: ["Madrid"],
    boards: ["linkedin"], newJobLimit: 4, hoursOld: 0 });
  const next = () => app.external.next({ match: call => call.path.startsWith("/jobstreaming/linkedin/"), timeout: 35_000 });
  const first = await next();
  expect(new URL(first.path, "http://localhost").searchParams.get("keywords")).toBe("Peer A");
  first.raw(linkedinCard(8411));
  for (let i = 0; i < 2; i++) {
    const detail = await next();
    expect(detail.path).toBe(detailPath);
    detail.raw("Too many requests", { status: 429, headers: { "Retry-After": "1" } });
  }
  const peer = await next();
  expect(new URL(peer.path, "http://localhost").searchParams.get("keywords")).toBe("Peer B");
  peer.raw(linkedinCard(8411));
  const peerDetail = await next();
  expect(peerDetail.path).toBe(detailPath);
  peerDetail.raw('<div class="show-more-less-html__markup"><p>Shared authoritative detail.</p></div>');
  (await extractionFor(app, "Shared authoritative detail.")).respond({ error: "Synthetic assessment unavailable" }, 503);
  await completed(api, runId);

  const events = (type: string) => json<{ events: { payload: { unitId: string; receiptKey: string; httpStatus?: number } }[] }>(api, "get",
    `/v1/events?aggregateId=${runId}&type=${type}`);
  const limited = (await events("DiscoverySourceRateLimited")).events[0]!.payload;
  const responses = (await events("DiscoverySourceRetryResponse")).events.map(event => event.payload.httpStatus);
  expect(responses).toEqual([429]);
  const finished = (await events("DiscoverySourceRetryProgressCommitted")).events.map(event => event.payload);
  expect(finished).toEqual([expect.objectContaining({ progress: "intake_settled", postingStatus: "duplicate",
    unitId: limited.unitId, receiptKey: limited.receiptKey })]);
  const checkpoint = await app.discoveryCheckpoint(runId);
  expect(checkpoint.receiptKeys).toHaveLength(2);
  expect(checkpoint.receiptKeys.filter(row => row.isNew)).toHaveLength(1);
  expect(new Set(checkpoint.receiptKeys.map(row => row.jobKey)).size).toBe(1);
  expect(new Set(checkpoint.receiptKeys.map(row => row.unitId)).size).toBe(2);
  const { jobs } = await json<{ jobs: { url: string; full_description: string }[] }>(api, "get", "/v1/jobs");
  expect(jobs.filter(job => new URL(job.url).hostname === "www.linkedin.com"))
    .toMatchObject([{ full_description: "Shared authoritative detail." }]);
  expect(app.external.calls.filter(call => call.path === detailPath)).toHaveLength(3);
});
