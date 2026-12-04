import { action, completed, expect, json, modelCall, terminal, test, type ExternalCall } from "../harness/fixtures.js";
import { createBaseline } from "./core-data.js";
import { posting, respondProducer } from "./preparation-cohort-data.js";

type RefreshStatus = { refresh: null | {
  runId: string; status: string; postingRevision: number; waitReason: string | null; retryAtEpochSeconds: number | null;
} };
const linkedPosting = (index: number) => ({ ...posting(index), url: `https://www.linkedin.com/jobs/view/${918710 + index}`,
  description: `Maintain the synthetic warehouse telemetry and document incident handover ${index}.`,
});

function targetRefusal(call: ExternalCall, url: string, seconds: number) {
  expect(call.path).toBe("/posting-page");
  expect(call.body).toEqual({ url });
  const requestedAt = new Date(call.receivedAtMs).toISOString();
  const receivedAt = new Date().toISOString();
  call.respond({ finalUrl: url, html: "", statusCode: 429, navigation: { requestedAt, receivedAt, retryAfter: String(seconds) } });
  return Date.parse(receivedAt) / 1000 + seconds;
}

test("a saved LinkedIn posting refresh resumes after the shared board deadline and survives worker restart", async ({ api, app, page }) => {
  await createBaseline(api);
  const [original, stopped, edited, peer] = [linkedPosting(1), linkedPosting(2), linkedPosting(3), linkedPosting(4)];
  async function save(source: typeof original) {
    return json<{ job_id: string; revision: number }>(api, "post", "/v1/jobs/capture", {
      url: source.url, title: source.title, company: source.company, description: "Previously accepted description.",
    });
  }
  const [job, stopJob, editJob, peerJob] = await Promise.all([save(original), save(stopped), save(edited), save(peer)]);
  const state = (id: string) => json<RefreshStatus>(api, "get", `/v1/jobs/${id}/refresh`);
  const capture = () => app.external.next({ match: call => call.path === "/posting-page", timeout: 25_000 });
  const start = (saved: typeof job) => action(api, "jobs.refresh", { job_id: saved.job_id, expectedRevision: saved.revision });

  await page.goto(`/jobs/${job.job_id}`);
  await page.getByText("Posting, availability and requirement details", { exact: true }).click();
  await page.getByRole("button", { name: "Refresh posting", exact: true }).click();
  const originalRead = await capture();
  const peerRun = await start(peerJob);
  const peerRead = await capture();
  const firstDeadline = targetRefusal(originalRead, original.url, 12);
  await expect.poll(async () => (await state(job.job_id)).refresh?.retryAtEpochSeconds).toBe(firstDeadline);
  const first = (await state(job.job_id)).refresh!;
  expect(first).toMatchObject({ status: "running", postingRevision: 1, waitReason: "source_cooldown" });
  await expect(page.getByText("The source asked JobCtrl to wait.", { exact: false })).toBeVisible();
  await expect(page.getByRole("link", { name: "View or stop refresh" })).toHaveAttribute("href", `/runs/${first.runId}`);
  const events = await json<{ events: { payload: Record<string, unknown> }[] }>(api, "get",
    `/v1/events?aggregateId=${first.runId}&type=DiscoverySourceRateLimited`);
  expect(events.events).toMatchObject([{ payload: { phase: "saved_posting", board: "linkedin", httpStatus: 429,
    retryAfterSeconds: 12, retryAtEpochSeconds: firstDeadline, jobId: job.job_id, postingRevision: 1 } }]);
  const retryTime = page.getByText("The source asked JobCtrl to wait.", { exact: false }).locator("time");
  await expect(retryTime).toHaveAttribute("datetime", new Date(firstDeadline * 1000).toISOString());

  // The other posting was requested before the first refusal. Its later
  // response extends the board cooldown while the first action is asleep.
  const waitUntil = targetRefusal(peerRead, peer.url, 17);
  expect(waitUntil).toBeGreaterThan(firstDeadline);
  await expect(retryTime).toHaveAttribute("datetime", new Date(waitUntil * 1000).toISOString());
  expect((await state(job.job_id)).refresh).toMatchObject({ runId: first.runId, retryAtEpochSeconds: waitUntil });
  await json(api, "post", `/v1/action-runs/${peerRun.runId}/cancel`, {});

  const direct = await api.post(`/v1/jobs/${stopJob.job_id}/refresh`, { data: { expectedRevision: 1 } });
  expect(direct.status()).toBe(409);
  expect(await direct.json()).toMatchObject({ error: { code: "posting_check_deferred_source_rate_limited",
    details: { retryAtEpochSeconds: waitUntil } } });
  const cancelled = await start(stopJob);
  const changed = await start(editJob);
  for (const other of [stopJob, editJob]) {
    await expect.poll(async () => (await state(other.job_id)).refresh?.retryAtEpochSeconds).toBe(waitUntil);
  }
  await json(api, "post", `/v1/action-runs/${cancelled.runId}/cancel`, {});
  await json(api, "patch", `/v1/jobs/${editJob.job_id}`, { expectedRevision: 1, title: `${edited.title} revised` });
  const search = await action(api, "discovery.search", { queries: ["Synthetic opening"], locations: ["Madrid"], boards: ["linkedin"], hoursOld: 0 });
  await expect.poll(async () => (await json<{ runs: { runId: string; cooldowns: unknown[] }[] }>(api, "get", "/v1/discovery/runs"))
    .runs.find(run => run.runId === search.runId)?.cooldowns).toContainEqual(expect.objectContaining({ board: "linkedin", retryAtEpochSeconds: waitUntil }));
  await json(api, "post", `/v1/action-runs/${search.runId}/cancel`, {});
  expect(app.external.calls.filter(call => call.path === "/posting-page" || call.path.startsWith("/jobstreaming/")).map(call => call.body["url"]))
    .toEqual([original.url, peer.url]);

  const worker = await app.restartWorker();
  expect(worker.current).not.toBe(worker.previous);
  expect((await state(job.job_id)).refresh).toMatchObject({ runId: first.runId, retryAtEpochSeconds: waitUntil });
  const retry = await capture();
  expect(retry.receivedAtMs).toBeGreaterThanOrEqual(waitUntil * 1000);
  expect(retry.body).toEqual({ url: original.url });
  respondProducer(retry, [original]);
  for (const operation of ["page_interpretation", "posting_extraction", "description_quality"])
    respondProducer(await modelCall(app, operation), [original]);
  expect((await completed(api, first.runId)).result).toMatchObject({ job_id: job.job_id, revision: 2, description: original.description });
  expect(await terminal(api, cancelled.runId)).toMatchObject({ status: "cancelled" });
  expect(await terminal(api, changed.runId)).toMatchObject({ status: "failed", errorCode: "revision_conflict" });
  expect((await state(job.job_id)).refresh).toMatchObject({ status: "succeeded", waitReason: null, retryAtEpochSeconds: null });
  expect(app.external.calls.filter(call => call.path === "/posting-page").map(call => call.body["url"])).toEqual([original.url, peer.url, original.url]);
  await expect(page.getByText("Posting revision 2 · source manual, revision 2", { exact: true })).toBeVisible();
});

test("a saved LinkedIn posting refresh retains provider waits over two minutes", async ({ api, app }) => {
  const source = linkedPosting(4);
  const job = await json<{ job_id: string; revision: number }>(api, "post", "/v1/jobs/capture", {
    url: source.url, title: source.title, company: source.company, description: source.description,
  });
  const { runId } = await action(api, "jobs.refresh", { job_id: job.job_id, expectedRevision: job.revision });
  const waitUntil = targetRefusal(await app.external.next(), source.url, 135);
  await expect.poll(async () => (await json<RefreshStatus>(api, "get", `/v1/jobs/${job.job_id}/refresh`)).refresh?.retryAtEpochSeconds).toBe(waitUntil);
  expect(await json(api, "post", `/v1/action-runs/${runId}/cancel`, {})).toMatchObject({ cancellationRequested: true });
  expect(await terminal(api, runId)).toMatchObject({ status: "cancelled" });
  expect((await json<RefreshStatus>(api, "get", `/v1/jobs/${job.job_id}/refresh`)).refresh).toMatchObject({
    status: "cancelled", waitReason: null, retryAtEpochSeconds: null,
  });
  const direct = await api.post(`/v1/jobs/${job.job_id}/refresh`, { data: { expectedRevision: job.revision } });
  expect(direct.status()).toBe(409);
  expect(await direct.json()).toMatchObject({ error: { code: "posting_check_deferred_source_rate_limited",
    details: { retryAtEpochSeconds: waitUntil } } });
  expect(app.external.calls.filter(call => call.path === "/posting-page")).toHaveLength(1);
});

for (const remainingSeconds of [26, null]) {
  const delaySource = remainingSeconds === null ? "estimated" : "local_host";
  test(`a saved LinkedIn posting refresh persists a typed local host wait using ${delaySource} timing`, async ({ api, app }) => {
    const source = linkedPosting(5);
    const job = await json<{ job_id: string; revision: number }>(api, "post", "/v1/jobs/capture", {
      url: source.url, title: source.title, company: source.company, description: source.description,
    });
    const { runId } = await action(api, "jobs.refresh", { job_id: job.job_id, expectedRevision: job.revision });
    const call = await app.external.next();
    expect(call.path).toBe("/posting-page");
    expect(call.body).toEqual({ url: source.url });
    const deliveredAt = Date.now() / 1000;
    call.respond({ finalUrl: source.url, html: "", hostCooldown: { remainingSeconds } });
    const read = () => json<RefreshStatus>(api, "get", `/v1/jobs/${job.job_id}/refresh`);
    await expect.poll(async () => (await read()).refresh?.waitReason).toBe("source_cooldown");
    const deadline = (await read()).refresh!.retryAtEpochSeconds!;
    expect(deadline).toBeGreaterThanOrEqual(deliveredAt + (remainingSeconds ?? 4));
    expect(deadline).toBeLessThan(deliveredAt + (remainingSeconds ?? 8) + 2);
    const hostEvents = await json<{ events: { payload: Record<string, unknown> }[] }>(api, "get",
      `/v1/events?aggregateId=${runId}&type=JobPostingHostCooldown`);
    expect(hostEvents.events).toMatchObject([{ payload: { retryAtEpochSeconds: deadline, retryDelaySource: delaySource,
      hostRetryAtEpochSeconds: remainingSeconds === null ? null : deadline, board: "linkedin", jobId: job.job_id,
      postingRevision: job.revision } }]);
    expect(hostEvents.events[0]!.payload).not.toHaveProperty("httpStatus");
    expect(await json(api, "get", `/v1/events?aggregateId=${runId}&type=DiscoverySourceRateLimited`)).toMatchObject({ events: [] });
    await json(api, "post", `/v1/action-runs/${runId}/cancel`, {});
    expect(await terminal(api, runId)).toMatchObject({ status: "cancelled" });
    expect(app.external.calls.filter(request => request.path === "/posting-page")).toHaveLength(1);
  });
}
