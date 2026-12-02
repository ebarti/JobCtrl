import { createHash } from "node:crypto";
import type { APIRequestContext } from "@playwright/test";
import { action, completed, expect, json, terminal, test, type ExternalCall } from "../harness/fixtures.js";
import { createBaseline } from "./core-data.js";
import { linkedinCard } from "./linkedin-data.js";
import { servePostingAssessment } from "./search-assessment-data.js";

const searchPath = "/jobstreaming/linkedin/jobs-guest/jobs/api/seeMoreJobPostings/search";
const url = (id: number) => `https://www.linkedin.com/jobs/view/${id}`;
const pageWithMore = (id: number) => linkedinCard(id) + '<div class="base-search-card"></div>'.repeat(9);
const scope = { queries: ["Synthetic navigation"], locations: ["Madrid"], boards: ["linkedin"], hoursOld: 0 };
const history = (api: APIRequestContext, run: string) => json<{ events: { payload: {
  phase: string; jobId?: string; receiptKey?: string; retryAtEpochSeconds: number; receivedAt: string; requestedAt: string;
  previousRunBoardRequest?: { requestedAt: string };
} }[] }>(api, "get", `/v1/events?aggregateId=${run}&type=DiscoverySourceRateLimited`);

function captured429(call: ExternalCall, finalUrl: string, retryAfter: string | null) {
  const requestedAt = new Date(call.receivedAtMs).toISOString();
  const receivedAt = new Date().toISOString();
  call.respond({ finalUrl, statusCode: 429, html: "", navigation: { requestedAt, receivedAt, retryAfter } });
  return { requestedAt, receivedAt };
}

for (const retryAfter of ["11", null] as const) {
  test(`a search-owned LinkedIn posting 429 gates the next listing with ${retryAfter ? "Retry-After" : "the browser cooldown fallback"}`, async ({ api, app }, info) => {
    if (!retryAfter) info.setTimeout(110_000);
    const { library } = await createBaseline(api);
    const { runId } = await action(api, "discovery.search", { ...scope, newJobLimit: 3 });
    const first = await app.external.next();
    expect(first.path).toContain(searchPath);
    first.raw(pageWithMore(7311));
    const pending = await app.external.next();
    const inFlightListing = pending.path.startsWith(searchPath) ? pending : null;
    const posting = inFlightListing ? await app.external.next() : pending;
    expect(posting.path).toBe("/posting-page");
    expect(posting.body["url"]).toBe(url(7311));
    const timing = captured429(posting, url(7311), retryAfter);
    await expect.poll(async () => (await history(api, runId)).events.length).toBe(1);
    const limited = (await history(api, runId)).events[0]!.payload;
    expect(Date.parse(limited.requestedAt)).toBe(Date.parse(timing.requestedAt));
    expect(Date.parse(limited.receivedAt)).toBe(Date.parse(timing.receivedAt));
    expect(limited).toMatchObject({ phase: "assessment", httpStatus: 429, board: "linkedin",
      responses: { listing: 1, detail: 0, other: 0, assessment: 1 }, retryAfterSeconds: retryAfter ? 11 : null,
      previousRunBoardRequest: { phase: "listing", httpStatus: 200 }, ordinaryRequestIntervalSeconds: 8,
      jobId: expect.any(String), receiptKey: expect.stringMatching(/^jobstreaming:/), postingRevision: 1 });
    expect(limited).not.toHaveProperty("unitId");
    expect(limited).not.toHaveProperty("leaseEpoch");
    expect(JSON.stringify(limited)).not.toContain("linkedin.com");
    const deadline = limited.retryAtEpochSeconds;
    expect(deadline - Date.parse(timing.receivedAt) / 1000).toBeCloseTo(retryAfter ? 11 : 60, 2);
    const before = await app.discoveryCheckpoint(runId);
    const receipts = before.receiptKeys.filter(receipt => receipt.isNew);
    expect(receipts).toHaveLength(1);
    const { unitId, site, jobKey } = receipts[0]!;
    expect(site).toBe("linkedin");
    expect(limited.receiptKey).toBe("jobstreaming:" + createHash("sha256")
      .update(JSON.stringify([runId, unitId, site, jobKey])).digest("hex"));
    expect(await json(api, "get", `/v1/jobs/${limited.jobId}`)).toMatchObject({
      url: url(7311), revision: 1, source_native_id: jobKey, content_state: "listing_only",
    });
    if (inFlightListing) inFlightListing.raw(pageWithMore(7311));
    if (retryAfter) {
      const waits = async () => (await json<{ runs: { runId: string; cooldowns: unknown[] }[] }>(
        api, "get", "/v1/discovery/runs")).runs.find(run => run.runId === runId)?.cooldowns;
      await expect.poll(waits).toContainEqual(expect.objectContaining({ board: "linkedin", retryAtEpochSeconds: limited.retryAtEpochSeconds }));
      const replacement = await app.restartWorker();
      expect(replacement.current).not.toBe(replacement.previous);
    }

    const assessmentApp = { ...app, external: { ...app.external,
      next: () => app.external.next({ match: call => call.path === "/model" }) } };
    const description = "Maintain durable workflow recovery.";
    async function assess(call: ExternalCall) {
      expect(call.path).toBe("/posting-page");
      expect(call.body).toEqual({ url: url(7311) });
      const requestedAt = new Date(call.receivedAtMs).toISOString();
      await servePostingAssessment(assessmentApp, library, { url: url(7311), title: "Synthetic Systems Engineer",
        company: "Synthetic Board Company", description }, { pageRequest: { ...call, respond(value, status) {
          call.respond({ ...(value as object), navigation: { requestedAt, receivedAt: new Date().toISOString(), retryAfter: null } }, status);
        } } });
      return requestedAt;
    }

    const next = (timeout: number) => app.external.next({ timeout,
      match: call => call.path.startsWith(searchPath) || call.path === "/posting-page" });
    const firstEligible = await next(Math.max(0, deadline * 1000 - Date.now()) + 15_000);
    expect(firstEligible.receivedAtMs).toBeGreaterThanOrEqual(Math.floor(deadline * 1000));
    const assessmentFirst = firstEligible.path === "/posting-page";
    const assessmentRequestedAt = assessmentFirst ? await assess(firstEligible) : undefined;
    const limitedListing = assessmentFirst ? await next(20_000) : firstEligible;
    expect(limitedListing.path).toContain(searchPath);
    expect(limitedListing.receivedAtMs).toBeGreaterThanOrEqual(Math.floor(deadline * 1000));
    limitedListing.raw("Limited listing", { status: 429, headers: { "Retry-After": "1" } });
    await expect.poll(async () => (await history(api, runId)).events.length).toBe(2);
    const sdk = (await history(api, runId)).events.find(event => event.payload.phase === "listing")!.payload;
    expect(sdk).toMatchObject({ phase: "listing", unitId, board: "linkedin", httpStatus: 429, retryAfterSeconds: 1,
      previousRunBoardRequest: { phase: "assessment", httpStatus: assessmentFirst ? 200 : 429 },
      responses: { listing: inFlightListing ? 3 : 2, detail: 0, other: 0, assessment: assessmentFirst ? 2 : 1 } });
    expect(Date.parse(sdk.previousRunBoardRequest!.requestedAt)).toBe(Date.parse(assessmentRequestedAt ?? timing.requestedAt));
    expect(sdk.retryAtEpochSeconds).toBeGreaterThanOrEqual(Date.parse(sdk.receivedAt) / 1000 + 1);
    const resumeListing = (call: ExternalCall) => {
      expect(call.path).toBe(limitedListing.path);
      call.raw(linkedinCard(7311));
    };
    const afterListingLimit = await next(25_000);
    expect(afterListingLimit.receivedAtMs).toBeGreaterThanOrEqual(Math.floor(sdk.retryAtEpochSeconds * 1000));
    if (assessmentFirst) {
      resumeListing(afterListingLimit);
    } else {
      const nextIsPosting = afterListingLimit.path === "/posting-page";
      if (nextIsPosting) await assess(afterListingLimit);
      else resumeListing(afterListingLimit);
      const remaining = await next(25_000);
      expect(remaining.receivedAtMs).toBeGreaterThanOrEqual(Math.floor(sdk.retryAtEpochSeconds * 1000));
      if (nextIsPosting) resumeListing(remaining);
      else await assess(remaining);
    }

    const result = (await completed(api, runId)).result as { newJobIds: string[] };
    expect(result).toMatchObject({ status: "completed", acquisitionStatus: "completed", newJobIds: [limited.jobId], failures: [],
      preparation: { status: "succeeded", assessedJobs: 1, failedJobs: 0 } });
    const after = await app.discoveryCheckpoint(runId);
    expect(after.request.fingerprint).toBe(before.request.fingerprint);
    expect(after.receiptKeys.filter(receipt => receipt.isNew)).toEqual(receipts);
    const retry = await json<{ events: { payload: { requestedAt: string } }[] }>(api, "get",
      `/v1/events?aggregateId=${runId}&type=DiscoverySourceRetryResponse`);
    expect(retry.events.map(event => event.payload)).toEqual([expect.objectContaining({
      phase: "listing", unitId, httpStatus: 200, retryAtEpochSeconds: sdk.retryAtEpochSeconds,
    })]);
    expect(Date.parse(retry.events[0]!.payload.requestedAt)).toBeGreaterThanOrEqual(Math.floor(sdk.retryAtEpochSeconds * 1000));
    const job = await json(api, "get", `/v1/jobs/${limited.jobId}`);
    expect(job).toMatchObject({ revision: 2, content_state: "accepted_detail", description,
      source_id: "jobstreaming:linkedin", source_native_id: jobKey,
      provenance: { authority: "source_bound_model", sourceKind: "captured_page" } });
    expect(await json(api, "get", `/v1/jobs/${limited.jobId}/fit`)).toMatchObject({ current: true, score: { score: 10 } });
    expect(app.external.calls.filter(call => call.path === "/posting-page").map(call => call.body["url"]))
      .toEqual([url(7311), url(7311)]);
  });
}

test("a capture gateway 429, a different responding host and a manual refresh cannot throttle the search board", async ({ api, app }) => {
  await createBaseline(api);
  for (const [index, mode] of ["gateway", "redirect"].entries()) {
    const id = 7330 + index;
    const { runId } = await action(api, "discovery.search", { ...scope, newJobLimit: 1 });
    const listing = await app.external.next({ timeout: 20_000 });
    expect(listing.path).toContain(searchPath);
    listing.raw(linkedinCard(id));
    const posting = await app.external.next({ timeout: 20_000 });
    expect(posting.path).toBe("/posting-page");
    expect(posting.body["url"]).toBe(url(id));
    if (mode === "gateway") posting.raw("Capture service busy", { status: 429, headers: { "Retry-After": "120" } });
    else captured429(posting, "https://linkedin.com.example.org/jobs/redirected", "120");
    const result = (await completed(api, runId)).result as { newJobIds: string[] };
    expect(result).toMatchObject({ newJobs: 1, acquisitionStatus: "completed",
      preparation: { failures: [{ stage: "enrich", code: "posting_fetch_blocked" }] } });
    expect((await history(api, runId)).events).toHaveLength(0);
    if (mode === "gateway") {
      const manual = await action(api, "jobs.refresh", { job_id: result.newJobIds[0], expectedRevision: 1 });
      const read = await app.external.next();
      expect(read.path).toBe("/posting-page");
      captured429(read, url(id), "120");
      expect(await terminal(api, manual.runId)).toMatchObject({ status: "failed", errorCode: "posting_fetch_blocked" });
      expect((await history(api, runId)).events).toHaveLength(0);
    }
  }
});
