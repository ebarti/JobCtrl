import { action, completed, expect, json, test, type ExternalCall } from "../harness/fixtures.js";
import { createBaseline } from "./core-data.js";
import { indeedPage } from "./indeed-data.js";
import { modelSources, typedExtraction } from "./requirements-data.js";

const linkedinListing = "/jobstreaming/linkedin/jobs-guest/jobs/api/seeMoreJobPostings/search";

test("Search assessments borrow the eighth worker slot during cooldown and yield it to the waking source", async ({ api, app }) => {
  test.setTimeout(110_000);
  await createBaseline(api);
  const settings = await json<{ revision: number; workerActivitySlots: number }>(api, "get", "/v1/settings");
  expect(settings.workerActivitySlots).toBe(8);
  await json(api, "patch", "/v1/settings", {
    expectedRevision: settings.revision, dailyBudgetUsd: 0, compensationAutomationEnabled: false,
  });
  const worker = await app.restartWorker();
  expect(worker.current).not.toBe(worker.previous);

  const search = await action(api, "discovery.search", {
    queries: ["Synthetic Workflow Engineer"], locations: ["Madrid"], boards: ["linkedin", "indeed"],
    newJobLimit: 10, resultsPerSite: 10, hoursOld: 0, prepareResumes: false,
  });
  const listing = await app.external.next({ match: call => call.path.startsWith(linkedinListing) });
  listing.raw("Cooling down", { status: 429, headers: { "Retry-After": "15" } });
  const postings = Array.from({ length: 9 }, (_, index) => {
    const key = "worker-lending-" + index;
    return {
      job_key: key, url: `https://www.indeed.com/viewjob?jk=${key}`,
      title: `Synthetic Workflow Engineer ${index}`, company: `Synthetic Systems ${index}`,
      location: "Madrid", description: `Gestionar la recuperación de datos para el departamento ${index}.`,
    };
  });
  const indeed = await app.external.next({ match: call => call.path === "/jobstreaming/indeed" });
  indeed.respond(indeedPage({ jobs: postings, cursor: null, complete: true }));

  const { events } = await json<{ events: { payload: { retryAtEpochSeconds: number } }[] }>(api, "get",
    `/v1/events?aggregateId=${search.runId}&type=DiscoverySourceRateLimited`);
  expect(events).toHaveLength(1);
  const wakeAt = events[0]!.payload.retryAtEpochSeconds * 1000;

  const extracting = () => app.external.next({ timeout: 15_000, match: call => call.body?.["operation"] === "requirements.extract" });
  const held: ExternalCall[] = [];
  for (let index = 0; index < 8; index++) held.push(await extracting());
  const descriptions = (call: ExternalCall) => modelSources(call)[0]!.text;
  expect(new Set(held.map(descriptions)).size).toBe(8);
  expect(Date.now()).toBeLessThan(wakeAt);

  await expect.poll(() => Date.now(), { timeout: 17_000 }).toBeGreaterThan(wakeAt + 500);
  expect(app.external.calls.filter(call => call.path.startsWith(linkedinListing))).toHaveLength(1);
  expect(app.external.calls.filter(call => call.body?.["operation"] === "requirements.extract")).toHaveLength(8);

  const answer = (call: ExternalCall) => call.reply(typedExtraction(call, {
    classification: "non_english", status: "unsupported_language",
  }));
  answer(held.shift()!);
  const next = await app.external.next({ match: call => call.path.startsWith(linkedinListing) || call.body?.["operation"] === "requirements.extract" });
  expect(next.path).toContain(linkedinListing);
  expect(app.external.calls.filter(call => call.body?.["operation"] === "requirements.extract")).toHaveLength(8);

  next.raw("");
  held.push(await extracting());
  for (const call of held) answer(call);
  expect((await completed(api, search.runId)).result).toMatchObject({
    newJobs: 9, preparation: { failedJobs: 0, skippedJobs: 9 },
  });
  const inputs = app.external.calls.filter(call => call.body?.["operation"] === "requirements.extract").map(descriptions);
  expect(inputs.sort()).toEqual(postings.map(posting => posting.description).sort());
});
