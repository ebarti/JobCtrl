import { action, completed, expect, json, modelCall, test } from "../harness/fixtures.js";
import { createBaseline } from "./core-data.js";
import { linkedinCard } from "./linkedin-data.js";
import { typedExtraction } from "./requirements-data.js";

const listing = "/jobstreaming/linkedin/jobs-guest/jobs/api/seeMoreJobPostings/search";
const detail = "/jobstreaming/linkedin/jobs/view/7311";

for (const advertised of [true, false]) {
  test(`LinkedIn detail waits for ${advertised ? "the source deadline across worker replacement" : "the default source cooldown"} before an assessment exists`, async ({ api, app }) => {
    await createBaseline(api);
    const { runId } = await action(api, "discovery.search", {
      queries: ["Synthetic engineer"], locations: ["Madrid"], boards: ["linkedin"], hoursOld: 0, newJobLimit: 1,
    });
    (await app.external.next({ match: call => call.path.startsWith(listing) })).raw(linkedinCard(7311));
    (await app.external.next({ match: call => call.path === detail })).raw("Busy", {
      status: 429, ...(advertised ? { headers: { "Retry-After": "9" } } : {}),
    });
    const limits = async () => (await json<{ events: { payload: { phase: string; receiptKey: string;
      receivedAt: string; retryAtEpochSeconds: number; retryAfterSeconds: number | null } }[] }>(api, "get",
      `/v1/events?aggregateId=${runId}&type=DiscoverySourceRateLimited`)).events;
    await expect.poll(async () => (await limits()).length).toBe(1);
    const throttle = (await limits())[0]!.payload;
    expect(throttle).toMatchObject({ phase: "detail", receiptKey: expect.stringMatching(/^jobstreaming:/),
      retryAfterSeconds: advertised ? 9 : null });
    expect(throttle.retryAtEpochSeconds * 1000 - Date.parse(throttle.receivedAt)).toBeGreaterThanOrEqual(advertised ? 8999 : 3999);
    expect((await app.discoveryCheckpoint(runId)).receipts).toEqual({});
    expect(await json(api, "get", "/v1/jobs")).toMatchObject({ jobs: [] });
    expect(app.external.calls.filter(call => call.path === "/model")).toHaveLength(0);
    if (advertised) {
      const replacement = await app.restartWorker();
      expect(replacement.current).not.toBe(replacement.previous);
    }
    const retry = await app.external.next({ match: call => call.path === detail, timeout: 30_000 });
    expect(retry.receivedAtMs).toBeGreaterThanOrEqual(Math.floor(throttle.retryAtEpochSeconds * 1000));
    const description = "Mantener el servicio sintético.";
    retry.raw(`<div class="show-more-less-html__markup"><p>${description}</p></div>`);
    const extraction = await modelCall(app, "requirements.extract");
    extraction.reply(typedExtraction(extraction, { classification: "non_english", status: "unsupported_language" }));
    expect((await completed(api, runId)).result).toMatchObject({ newJobs: 1, observedJobs: 1, failures: [] });
    expect(await json(api, "get", "/v1/jobs")).toMatchObject({ jobs: [{ revision: 1, content_state: "provider_detail",
      full_description: description, provenance: { sourceKind: "provider_detail", detailMethod: "jobstreaming.fetch_job_detail" } }] });
    expect(app.external.calls.filter(call => call.path === "/posting-page")).toHaveLength(0);
  });
}
