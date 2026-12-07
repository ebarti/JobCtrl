import type { APIRequestContext } from "@playwright/test";
import { action, completed, expect, json, test, type ExternalCall } from "../harness/fixtures.js";
import { postingV13Predecessor } from "../harness/upgrade-revisions.mjs";
import { createBaseline } from "./core-data.js";
import { linkedinCard, linkedinDescription } from "./linkedin-data.js";
import { serveSavedAssessment } from "./search-assessment-data.js";

const searchPath = "/jobstreaming/linkedin/jobs-guest/jobs/api/seeMoreJobPostings/search";
const detailPath = "/jobstreaming/linkedin/jobs/view/7311";
const url = (id: number) => `https://www.linkedin.com/jobs/view/${id}`;
const scope = { queries: ["Synthetic navigation"], locations: ["Madrid"], boards: ["linkedin"], hoursOld: 0 };
const history = (api: APIRequestContext, run: string) => json<{ events: { payload: {
  phase: string; receiptKey: string; retryAtEpochSeconds: number; receivedAt: string; retryAfterSeconds: number | null;
} }[] }>(api, "get", `/v1/events?aggregateId=${run}&type=DiscoverySourceRateLimited`);

for (const retryAfter of ["11", null] as const) {
  test(`LinkedIn detail waits for ${retryAfter ? "the source deadline across worker replacement" : "the default source cooldown"} before an assessment exists`, async ({ api, app }) => {
    const { library } = await createBaseline(api);
    const { runId } = await action(api, "discovery.search", { ...scope, newJobLimit: 1 });
    const listing = await app.external.next();
    expect(listing.path).toContain(searchPath);
    listing.raw(linkedinCard(7311));
    const first = await app.external.next();
    expect(first.path).toBe(detailPath);
    first.raw("Too many requests", { status: 429, ...(retryAfter && { headers: { "Retry-After": retryAfter } }) });
    await expect.poll(async () => (await history(api, runId)).events.length).toBe(1);
    const throttle = (await history(api, runId)).events[0]!.payload;
    expect(throttle).toMatchObject({ phase: "detail", httpStatus: 429, board: "linkedin",
      responses: { listing: 1, detail: 1, other: 0 },
      receiptKey: expect.stringMatching(/^jobstreaming:/), retryAfterSeconds: retryAfter ? 11 : null });
    expect(throttle).not.toHaveProperty("jobId");
    expect(throttle.retryAtEpochSeconds * 1000 - Date.parse(throttle.receivedAt)).toBeGreaterThanOrEqual(retryAfter ? 10999 : 3999);
    expect((await app.discoveryCheckpoint(runId)).receipts).toEqual({});
    expect(await json(api, "get", "/v1/jobs")).toMatchObject({ jobs: [] });
    expect(app.external.calls.filter(call => call.path === "/model")).toHaveLength(0);
    if (retryAfter) {
      const replacement = await app.restartWorker();
      expect(replacement.current).not.toBe(replacement.previous);
    }
    const retry = await app.external.next({ timeout: 30_000 });
    expect(retry.path).toBe(detailPath);
    expect(retry.receivedAtMs).toBeGreaterThanOrEqual(Math.floor(throttle.retryAtEpochSeconds * 1000));
    const description = "Maintain durable workflow recovery.";
    retry.raw(linkedinDescription(description));
    await serveSavedAssessment(app, library, { analysisExpected: false });
    const result = (await completed(api, runId)).result as { newJobIds: string[] };
    expect(result).toMatchObject({ status: "completed", acquisitionStatus: "completed", newJobs: 1, failures: [],
      preparation: { status: "succeeded", assessedJobs: 1, failedJobs: 0 } });
    const jobId = result.newJobIds[0]!;
    expect(await json(api, "get", `/v1/jobs/${jobId}`)).toMatchObject({ revision: 1, content_state: "provider_detail",
      full_description: description, provenance: { sourceKind: "provider_detail", detailMethod: "jobstreaming.fetch_job_detail" } });
    expect(await json(api, "get", `/v1/jobs/${jobId}/fit`)).toMatchObject({ current: true, score: { score: 10 } });
    expect(app.external.calls.filter(call => call.path === "/posting-page")).toHaveLength(0);
  });
}

function captured429(call: ExternalCall, finalUrl: string, retryAfter: string) {
  const requestedAt = new Date(call.receivedAtMs).toISOString();
  const receivedAt = new Date().toISOString();
  call.respond({ finalUrl, statusCode: 429, html: "", navigation: { requestedAt, receivedAt, retryAfter } });
}

test.describe("previous Search posting capture", () => {
  test.use({ sourceRevision: postingV13Predecessor });

  test("a capture gateway 429 and a different responding host cannot throttle the search board", async ({ api, app }) => {
    await createBaseline(api);
    const runs: string[] = [];
    for (const [index, mode] of ["gateway", "redirect"].entries()) {
      const id = 7330 + index;
      const { runId } = await action(api, "discovery.search", { ...scope, newJobLimit: 1 });
      const listing = await app.external.next({ timeout: 20_000 });
      runs.push(runId);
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
    }
    await app.upgradeSource();
    for (const runId of runs) {
      expect((await history(api, runId)).events).toHaveLength(0);
      expect((await completed(api, runId)).result).toMatchObject({ newJobs: 1, acquisitionStatus: "completed",
        preparation: { failures: [{ stage: "enrich", code: "posting_fetch_blocked" }] } });
    }
  });
});
