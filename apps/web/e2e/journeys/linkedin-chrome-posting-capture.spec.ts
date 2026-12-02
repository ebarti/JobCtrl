import { randomUUID } from "node:crypto";

import { action, completed, expect, json, modelCall, terminal, test } from "../harness/fixtures.js";
import { baseline, createBaseline } from "./core-data.js";
import { serveRoleTarget } from "./discovery-role-scope-data.js";
import { linkedinCard } from "./linkedin-data.js";
import { citeSources, modelSources } from "./requirements-data.js";
import { serveSavedAssessment } from "./search-assessment-data.js";

const claimRoute = "/v1/extension/posting-capture/claim";
const completeRoute = "/v1/extension/posting-capture/complete";
const postingUrl = "https://www.linkedin.com/jobs/view/917611";
const detailPath = "/jobstreaming/linkedin/jobs/view/917611";
const description = "Maintain durable workflow recovery.";
type Task = { taskId: string; leaseId: string; url: string; expiresAt: string };
type Claim = { ok: true; databaseInstanceId: string; task: Task | null };

async function pairChrome(api: Parameters<typeof json>[0]) {
  const pairing = await api.get("/v1/extension/pairing-token", { headers: { "Sec-Fetch-Site": "same-origin" } });
  expect(pairing.ok()).toBe(true);
  const { token } = await pairing.json() as { token: string };
  const headers = { Authorization: `Bearer ${token}`, Origin: "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" };
  const installationId = randomUUID();
  const claim = async (id = installationId): Promise<Claim> => {
    const response = await api.post(claimRoute, { headers, data: { installationId: id } });
    expect(response.status()).toBe(200);
    return response.json();
  };
  return { headers, installationId, claim };
}

async function claimPosting(claim: () => Promise<Claim>) {
  const claimed = { task: null as Task | null };
  await expect.poll(async () => {
    claimed.task = (await claim()).task;
    return claimed.task?.url;
  }, { timeout: 22_000 }).toBe(postingUrl);
  return claimed.task!;
}

for (const outcome of ["captured", "unavailable", "cancelled"] as const) {
  test(`a paired Chrome ${outcome} receipt settles only the exact due LinkedIn detail`, async ({ api, app }) => {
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
    const observed = async () => (await json<{ events: { payload: { phase: string; retryAtEpochSeconds: number } }[] }>(api, "get",
      `/v1/events?aggregateId=${started.runId}&type=DiscoverySourceRateLimited`)).events.find(event => event.payload.phase === "detail");
    await expect.poll(observed).toBeDefined();
    const deadline = (await observed())!.payload.retryAtEpochSeconds;
    expect((await claim()).task).toBeNull();

    const task = await claimPosting(claim);
    expect(Date.now() / 1000).toBeGreaterThanOrEqual(deadline);
    expect(Date.parse(task.expiresAt) - Date.now()).toBeGreaterThan(60_000);
    expect((await claim(randomUUID())).task).toBeNull();
    expect((await claim()).task).toBeNull();
    const data = { installationId, taskId: task.taskId, leaseId: task.leaseId, outcome: outcome === "cancelled" ? "unavailable" : outcome,
      ...(outcome === "captured" ? { capturedUrl: "https://www.linkedin.com/jobs/view/synthetic-role-917611", description } : {}) };
    const boundHeaders = { ...headers, "Expected-Database-Instance-Id": databaseInstanceId };
    if (outcome === "cancelled") {
      await json(api, "post", `/v1/action-runs/${started.runId}/cancel`, {});
      expect((await terminal(api, started.runId)).status).toBe("cancelled");
      expect((await api.post(completeRoute, { headers: boundHeaders, data })).status()).toBe(409);
      expect((await claim()).task).toBeNull();
      expect(app.external.calls.filter(call => call.path === detailPath)).toHaveLength(1);
      expect(await json(api, "get", "/v1/jobs")).toMatchObject({ jobs: [] });
      return;
    }
    expect((await api.post(completeRoute, { headers, data })).status()).toBe(409);
    expect((await api.post(completeRoute, { headers: boundHeaders, data: { ...data, leaseId: randomUUID() } })).status()).toBe(409);
    if (outcome === "captured") {
      expect((await api.post(completeRoute, { headers: boundHeaders, data: { ...data, capturedUrl: "https://www.linkedin.com/jobs/view/917612" } })).status()).toBe(409);
    }
    expect(await (await api.post(completeRoute, { headers: boundHeaders, data })).json()).toEqual({ ok: true });
    expect(await (await api.post(completeRoute, { headers: boundHeaders, data })).json()).toEqual({ ok: true });

    if (outcome === "unavailable") {
      const native = await app.external.next({ match: call => call.path === detailPath, timeout: 24000 });
      native.raw(`<div class="show-more-less-html__markup"><p>${description}</p></div>`);
    }
    await serveRoleTarget(app, "match");
    await serveSavedAssessment(app, library);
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

test("a paired Chrome assessment receipt refreshes the same saved posting through source-bound parsing", async ({ api, app }) => {
  const { library } = await createBaseline(api);
  const { headers, installationId, claim } = await pairChrome(api);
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
    requestedAt: new Date(retry.receivedAtMs).toISOString(), receivedAt: new Date().toISOString(), retryAfter: "6",
  } });
  const jobs = await json<{ jobs: { job_id: string; revision: number }[] }>(api, "get", "/v1/jobs");
  expect(jobs.jobs).toHaveLength(1);
  const saved = jobs.jobs[0]!;
  expect(saved.revision).toBe(1);
  await expect.poll(async () => (await json<{ events: { payload: { phase: string; jobId: string; postingRevision: number } }[] }>(api, "get",
    `/v1/events?aggregateId=${started.runId}&type=DiscoverySourceRateLimited`)).events.map(event => event.payload))
    .toContainEqual(expect.objectContaining({ phase: "assessment", jobId: saved.job_id, postingRevision: saved.revision }));

  const task = await claimPosting(claim);
  const boundHeaders = { ...headers, "Expected-Database-Instance-Id": databaseInstanceId };
  const receipt = { installationId, taskId: task.taskId, leaseId: task.leaseId, outcome: "captured", capturedUrl: postingUrl, description };
  expect((await api.post(completeRoute, { headers: boundHeaders, data: receipt })).status()).toBe(409);
  expect((await api.post(completeRoute, { headers: boundHeaders, data: { ...receipt, postingText: description } })).status()).toBe(409);
  const title = "Synthetic Systems Engineer";
  const employer = "Synthetic Board Company";
  const postingText = [title, employer, "Madrid", description].join("\n");
  const capture = { ...receipt, postingText };
  expect(await (await api.post(completeRoute, { headers: boundHeaders, data: capture })).json()).toEqual({ ok: true });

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
    title: cited(title), employer: cited(employer), location: cited("Madrid"), salary: absent, application_url: absent,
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
  expect(await json(api, "get", `/v1/jobs/${saved.job_id}`)).toMatchObject({ revision: 2, full_description: description,
    provenance: { captureProvenance: { sourceKind: "paired_chrome_posting_capture", taskId: task.taskId } } });
  expect(app.external.calls.filter(call => call.path === "/posting-page")).toHaveLength(1);
});
