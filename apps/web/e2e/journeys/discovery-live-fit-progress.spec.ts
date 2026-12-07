import { action, expect, json, terminal, test } from "../harness/fixtures.js";
import { createBaseline } from "./core-data.js";
import { indeedPage } from "./indeed-data.js";

test("Jobs shows active and queued Fit work while the search is still acquiring postings", async ({ api, app, page }) => {
  const { profile } = await createBaseline(api);
  const capacity = await json<{ revision: number }>(api, "get", "/v1/settings");
  await json(api, "patch", "/v1/settings", { expectedRevision: capacity.revision, workerActivitySlots: 2 });
  await app.restartWorker();
  const settings = await json<{ revision: number }>(api, "get", "/v1/discovery/settings");
  await json(api, "patch", "/v1/discovery/settings",
    { expectedRevision: settings.revision, boards: ["indeed"], hoursOld: 0, newJobLimit: 5 });
  await page.goto("/jobs");

  const search = await action(api, "discovery.search", {
    queries: ["Synthetic engineer"], locations: [{ location: "Madrid" }], boards: ["indeed"],
    expectedProfileVersion: profile.profileVersion, newJobLimit: 5,
  });
  const source = await app.external.next({ match: (call) => call.path === "/jobstreaming/indeed" });
  const postings = Array.from({ length: 4 }, (_, index) => ({
    job_key: `live-fit-progress-${index}`,
    url: `https://www.indeed.com/viewjob?jk=live-fit-progress-${index}`,
    title: `Synthetic Engineer ${index + 1}`,
    company: "Synthetic Board Company",
    location: "Madrid",
    description: `Operate synthetic service ${index + 1}.`,
  }));
  source.respond(indeedPage({ jobs: postings, cursor: "next-live-fit-page", complete: false }));
  const postingCheck = await app.external.next({ match: call => call.path === "/posting-page" });
  expect(postings.map(posting => posting.url)).toContain(postingCheck.body["url"]);

  const run = () => json<{ cohortFrozen: boolean; jobIds: string[] }>(api, "get", `/v1/preparation/runs/${search.runId}`);
  await expect.poll(async () => (await run()).jobIds.length).toBe(4);
  expect(await run()).toMatchObject({ status: "running", cohortFrozen: false });
  const table = page.getByRole("table", { name: "Jobs table" });
  const checkingLink = page.getByRole("link", { name: "Checking the job", exact: true });
  const checking = table.locator(checkingLink);
  const queued = table.getByRole("link", { name: "Fit queued", exact: true });
  await expect(checking.or(queued)).toHaveCount(postings.length);
  await expect(checking.first()).toBeVisible();
  await expect(queued.first()).toBeVisible();
  expect(await checking.count()).toBeLessThanOrEqual(2);
  await table.getByRole("row").filter({ has: checkingLink }).first().getByRole("link", { name: /Synthetic Engineer/ }).click();
  await expect(page.getByRole("definition").filter({ hasText: "Checking the job" })).toBeVisible();

  // Finish the held posting check so the next source page can take a slot.
  postingCheck.raw("Synthetic posting unavailable", { status: 404 });
  const nextPage = await app.external.next({ match: (call) => call.path === "/jobstreaming/indeed" });
  expect(nextPage.body["query"]).toContain('cursor: "next-live-fit-page"');
  await json(api, "post", `/v1/action-runs/${search.runId}/cancel`, {});
  expect((await terminal(api, search.runId)).status).toBe("cancelled");
  if (!nextPage.closed) nextPage.respond(indeedPage({ jobs: [], cursor: null, complete: true }));
  expect(app.external.calls.filter(call => call.path === "/jobstreaming/indeed")).toHaveLength(2);
  const postingReads = app.external.calls.filter(call => call.path === "/posting-page").map(call => call.body["url"]);
  expect(new Set(postingReads).size).toBe(postingReads.length);
});
