import { action, completed, expect, json, test, type ApplicationStack } from "../harness/fixtures.js";
import { baseline, createBaseline } from "./core-data.js";
import { linkedinLocatedCard } from "./linkedin-data.js";

test.use({ features: "profile,jobs,discovery" });

const board = "/jobstreaming/linkedin/";
const detailPath = (id: number) => board + "jobs/view/" + id;
const listing = (app: ApplicationStack) => app.external.next({ match: call => call.path.includes("/seeMoreJobPostings/search") });
const title = (id: number) => "Synthetic posting title " + id;
const card = (id: number) => linkedinLocatedCard(id, "Seville, Spain", title(id));
const detailText = (id: number) => "Full-time attendance is required at the Seville office for synthetic project " + id + ".";

async function detail(app: ApplicationStack, id: number, body: string) {
  const request = await app.external.next({ match: call => call.path.startsWith(board + "jobs/view/") });
  expect(request.path).toBe(detailPath(id));
  request.raw('<div class="show-more-less-html__markup"><p>' + body + '</p></div>');
}


test("LinkedIn uses the saved query and admits complete postings regardless of their titles before assessment", async ({ api, app }) => {
  const { profile } = await createBaseline(api, { ...baseline, experience: {
    target_role: "Systems engineer", target_locations: "Spain", target_work_models: "remote",
  } });
  const ai = await json<{ revision: number }>(api, "get", "/v1/settings");
  await json(api, "patch", "/v1/settings", { expectedRevision: ai.revision, aiExecutionPolicy: { enabled: false } });
  const settings = await json<{ revision: number }>(api, "get", "/v1/discovery/settings");
  await json(api, "patch", "/v1/discovery/settings", { expectedRevision: settings.revision, boards: ["linkedin"],
    exactTitleExclusions: ["Specifically excluded"], hoursOld: 0, newJobLimit: 6 });
  const { runId } = await action(api, "discovery.search", { queries: [], locations: [], expectedProfileVersion: profile.profileVersion });
  const page = await listing(app);
  const scope = new URL(page.path, "http://localhost").searchParams;
  expect(scope.get("keywords")).toBe("Systems engineer");
  expect(scope.get("location")).toBe("Spain");
  expect(scope.get("f_WT")).toBe("2");
  const titles = ["Systems engineer", "Delivery owner", "Hotel sales manager", "No description", "Specifically excluded"];
  page.raw(titles.map((label, index) => linkedinLocatedCard(92500 + index, "Seville, Spain", label)).join(""));
  for (const id of [92500, 92501, 92502]) await detail(app, id, detailText(id));
  await detail(app, 92503, "");
  expect((await completed(api, runId)).result).toMatchObject({
    newJobs: 3, postings: { received: 5, saved: 3, excluded: 2 }, detailUnavailable: { posting_description_missing: 1 },
  });
  const { jobs } = await json<{ jobs: { job_id: string; revision: number; title: string; full_description: string }[] }>(api, "get", "/v1/jobs");
  expect(jobs.map(job => [job.title, job.full_description]).sort()).toEqual(
    titles.slice(0, 3).map((label, index) => [label, detailText(92500 + index)]).sort());
  for (const job of jobs) {
    const path = `/v1/discovery/runs/${runId}/jobs/${job.job_id}/role-target`;
    const review = await json(api, "get", path);
    expect(review).toMatchObject({ postingRevision: job.revision, policy: "requirements-role-v1", decision: null, reason: "role_assessed_with_requirements" });
    expect(await json(api, "post", path, { expectedPostingRevision: job.revision })).toEqual(review);
  }
  const checkpoint = await app.discoveryCheckpoint(runId);
  expect(checkpoint.receiptKeys.every(row => !row.roleCheck)).toBe(true);
  expect(app.external.calls.filter(call => call.path === "/model")).toHaveLength(0);
  expect(app.external.calls.filter(call => call.path.startsWith(board + "jobs/view/")).map(call => call.path))
    .toEqual([92500, 92501, 92502, 92503].map(detailPath));
});

test("a replacement worker resumes the pending LinkedIn detail without a title check", async ({ api, app }) => {
  test.setTimeout(110_000);
  const { profile } = await createBaseline(api, { ...baseline, experience: { target_role: "Systems engineer", target_locations: "Spain" } });
  const { runId } = await action(api, "discovery.search", { queries: [], locations: [], boards: ["linkedin"],
    expectedProfileVersion: profile.profileVersion, newJobLimit: 1, hoursOld: 0 });
  (await listing(app)).raw(card(92540) + card(92541));
  const held = await app.external.next({ match: call => call.path === detailPath(92540) });
  try {
    const replacement = await app.restartWorker();
    expect(replacement.current).not.toBe(replacement.previous);
    await expect.poll(() => held.closed).toBe(true);
    await detail(app, 92540, detailText(92540));
    expect((await completed(api, runId)).result).toMatchObject({ newJobs: 1, observedJobs: 1 });
    expect(app.external.calls.filter(call => call.path === "/model")).toHaveLength(0);
    expect(app.external.calls.filter(call => call.path.includes("/seeMoreJobPostings/search"))).toHaveLength(1);
  } finally {
    if (!held.closed) held.disconnect();
  }
});
