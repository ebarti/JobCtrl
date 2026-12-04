import { action, completed, expect, json, terminal, test, type ApplicationStack } from "../harness/fixtures.js";
import { baseline, createBaseline } from "./core-data.js";
import { replyRoleTarget, roleEvidenceSuffix } from "./discovery-role-scope-data.js";
import { linkedinLocatedCard } from "./linkedin-data.js";
import { nextTitleBatch, offeredTitles, titleResponse } from "./linkedin-title-screen-data.js";
import { modelSources } from "./requirements-data.js";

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

test("two LinkedIn title batches overlap before any detail, and only an ambiguous complete posting receives role review", async ({ api, app }) => {
  const { profile } = await createBaseline(api, { ...baseline, experience: {
    target_role: "Systems engineer", target_locations: "Spain", target_work_models: "remote",
  } });
  const settings = await json<{ revision: number }>(api, "get", "/v1/settings");
  await json(api, "patch", "/v1/settings", { expectedRevision: settings.revision, dailyBudgetUsd: 0 });
  const search = await action(api, "discovery.search", { queries: [], locations: [], boards: ["linkedin"],
    expectedProfileVersion: profile.profileVersion, newJobLimit: 10, hoursOld: 0 });
  const page = await listing(app);
  const scope = new URL(page.path, "http://localhost").searchParams;
  expect(scope.get("location")).toBe("Spain");
  expect(scope.get("f_WT")).toBe("2");
  const ids = Array.from({ length: 10 }, (_, index) => 92500 + index);
  page.raw(ids.map(card).join(""));

  // No response is released until both independent requests have reached the external gateway.
  const [first, second] = await Promise.all([nextTitleBatch(app), nextTitleBatch(app)]);
  const items = [offeredTitles(first), offeredTitles(second)];
  expect(items.map(batch => batch.length)).toEqual([5, 5]);
  expect(items.flat().map(item => item.title).sort()).toEqual(ids.map(title).sort());
  expect(new Set(items.flat().map(item => item.item_id)).size).toBe(10);
  expect(app.external.calls.filter(call => call.path.startsWith(board + "jobs/view/"))).toHaveLength(0);
  const pipeline = await json(api, "get", "/v1/telemetry/pipeline");
  expect(pipeline.modelLanes).toMatchObject({ lanes: expect.arrayContaining([expect.objectContaining({ lane: "discovery", active: 2 })]) });
  const choices = new Map<string, "match" | "mismatch" | "ambiguous">(ids.map(id => [title(id), "mismatch"]));
  choices.set(title(92500), "match");
  choices.set(title(92501), "ambiguous");
  choices.set(title(92502), "ambiguous");
  second.reply(titleResponse(second, choices));
  first.reply(titleResponse(first, choices));

  await detail(app, 92500, detailText(92500));
  await detail(app, 92501, detailText(92501));
  const review = await app.external.next({ match: call => call.body?.["operation"] === "discovery.role_target_match" });
  expect(review.body["prompt_version"]).toBe("saved-role-scope-v1" + roleEvidenceSuffix);
  const evidence = modelSources(review);
  expect(evidence).toContainEqual({ source_id: "posting:description", text: detailText(92501) });
  expect(evidence.filter(source => source.source_id.includes("location"))).toHaveLength(0);
  replyRoleTarget(review, "match");
  await detail(app, 92502, "");
  const continuation = await listing(app);
  expect(new URL(continuation.path, "http://localhost").searchParams.get("start")).toBe("10");
  continuation.raw(card(92501) + card(92509)); // Already-settled accepted and rejected identities.

  expect((await completed(api, search.runId)).result).toMatchObject({ newJobs: 2, observedJobs: 2,
    detailUnavailable: { posting_description_missing: 1 } });
  const { jobs } = await json<{ jobs: { job_id: string; revision: number; title: string; full_description: string }[] }>(api, "get", "/v1/jobs");
  expect(jobs.map(job => [job.title, job.full_description]).sort()).toEqual(
    [92500, 92501].map(id => [title(id), detailText(id)]));
  expect(app.external.calls.filter(call => call.path.startsWith(board + "jobs/view/")).map(call => call.path))
    .toEqual([92500, 92501, 92502].map(detailPath));
  for (const job of jobs) {
    const path = `/v1/discovery/runs/${search.runId}/jobs/${job.job_id}/role-target`;
    const review = await json(api, "get", path);
    if (job.title === title(92500)) {
      expect(review).toMatchObject({ policy: "linkedin-title-screen-v1", decision: { verdict: "match",
        authority: "source_bound_model", provenance: { prompt_version: "linkedin-title-screen-v1" } } });
    } else {
      expect(review).toMatchObject({ titleScreen: { verdict: "ambiguous" }, decision: { verdict: "match",
        provenance: { prompt_version: "saved-role-scope-v1" + roleEvidenceSuffix } } });
    }
    expect(await json(api, "post", path, { expectedPostingRevision: job.revision })).toEqual(review);
  }
  const original = jobs.find(job => job.title === title(92500))!;
  const path = `/v1/discovery/runs/${search.runId}/jobs/${original.job_id}/role-target`;
  const changed = await json<{ revision: number }>(api, "patch", "/v1/jobs/" + original.job_id,
    { expectedRevision: original.revision, title: "Systems engineer" });
  expect(await json(api, "get", path)).toMatchObject({ postingRevision: changed.revision, decision: null });
  expect((await api.post(path, { data: { expectedPostingRevision: original.revision } })).status()).toBe(409);
  expect(await json(api, "post", path, { expectedPostingRevision: changed.revision })).toMatchObject({
    postingRevision: changed.revision, decision: { verdict: "match", authority: "literal_authored_target" },
  });
  expect(app.external.calls.filter(call => call.path === "/model").map(call => call.body["operation"])).toEqual([
    "discovery.title_screen", "discovery.title_screen", "discovery.role_target_match",
  ]);
});

test("a paid LinkedIn title batch exhausts the daily budget before a second batch can dispatch", async ({ api, app }) => {
  const { profile } = await createBaseline(api, { ...baseline, experience: { target_role: "Systems engineer", target_locations: "Spain" } });
  const settings = await json<{ revision: number }>(api, "get", "/v1/settings");
  await json(api, "patch", "/v1/settings", { expectedRevision: settings.revision, dailyBudgetUsd: 1 });
  const { runId } = await action(api, "discovery.search", { queries: [], locations: [], boards: ["linkedin"],
    expectedProfileVersion: profile.profileVersion, newJobLimit: 6, hoursOld: 0 });
  (await listing(app)).raw(Array.from({ length: 6 }, (_, index) => card(92520 + index)).join(""));
  const batch = await nextTitleBatch(app);
  const paid = offeredTitles(batch);
  const acceptedTitle = paid[0]!.title;
  const acceptedId = Array.from({ length: 6 }, (_, index) => 92520 + index).find(id => title(id) === acceptedTitle)!;
  const choices = new Map(paid.map(item => [item.title, item.title === acceptedTitle ? "match" as const : "mismatch" as const]));
  batch.respond({ value: titleResponse(batch, choices), usage: { input_tokens: 10, output_tokens: 5, cost_usd: 1 } });
  await detail(app, acceptedId, detailText(acceptedId));
  expect(await terminal(api, runId)).toMatchObject({ status: "failed", errorCode: "discovery_sources_failed" });
  const { runs } = await json<{ runs: { runId: string; failures: { code: string }[] }[] }>(api, "get", "/v1/discovery/runs");
  expect(runs.find(run => run.runId === runId)).toMatchObject({ newJobs: 1, observedJobs: 1,
    failures: [expect.objectContaining({ code: "spend_limit_reached" })] });
  expect(app.external.calls.filter(call => call.path === "/model")).toHaveLength(1);
  expect(app.external.calls.filter(call => call.path.startsWith(board + "jobs/view/"))).toHaveLength(1);
  expect(await json(api, "get", "/v1/jobs")).toMatchObject({ jobs: [{ title: acceptedTitle }] });
});

test("LinkedIn exact titles bypass the model and a peer citation cannot authorize another listing", async ({ api, app }) => {
  const { profile } = await createBaseline(api, { ...baseline, experience: { target_role: "Systems engineer", target_locations: "Spain" } });
  const settings = await json<{ revision: number }>(api, "get", "/v1/discovery/settings");
  await json(api, "patch", "/v1/discovery/settings", { expectedRevision: settings.revision, boards: ["linkedin"],
    exactTitleExclusions: ["Excluded title"], newJobLimit: 4, hoursOld: 0 });
  const { runId } = await action(api, "discovery.search", { queries: [], locations: [], expectedProfileVersion: profile.profileVersion });
  (await listing(app)).raw(linkedinLocatedCard(92530, "Spain", "SYSTEMS ENGINEER") + card(92531)
    + card(92532) + linkedinLocatedCard(92533, "Spain", "Excluded title"));
  const batch = await nextTitleBatch(app);
  const items = offeredTitles(batch);
  expect(items.map(item => item.title).sort()).toEqual([title(92531), title(92532)]);
  const valid = items.find(item => item.title === title(92531))!;
  const invalid = items.find(item => item.title === title(92532))!;
  const response = titleResponse(batch, "match");
  response.decisions.find(row => row.item_id === invalid.item_id)!.citations[0] = { source_id: valid.title_source_id };
  batch.reply(response);
  await detail(app, 92530, detailText(92530));
  await detail(app, 92531, detailText(92531));
  expect((await completed(api, runId)).result).toMatchObject({ newJobs: 2, postings: { received: 4, saved: 2, excluded: 2 } });
  const { jobs } = await json<{ jobs: { title: string }[] }>(api, "get", "/v1/jobs");
  expect(jobs.map(job => job.title).sort()).toEqual(["SYSTEMS ENGINEER", title(92531)]);
  expect(app.external.calls.filter(call => call.path === "/model")).toHaveLength(1);
  expect(app.external.calls.filter(call => call.path.startsWith(board + "jobs/view/")).map(call => call.path))
    .toEqual([92530, 92531].map(detailPath));
});

test("a replacement worker reuses the settled LinkedIn title batch while finishing its pending posting", async ({ api, app }) => {
  test.setTimeout(110_000);
  const { profile } = await createBaseline(api, { ...baseline, experience: { target_role: "Systems engineer", target_locations: "Spain" } });
  const { runId } = await action(api, "discovery.search", { queries: [], locations: [], boards: ["linkedin"],
    expectedProfileVersion: profile.profileVersion, newJobLimit: 1, hoursOld: 0 });
  (await listing(app)).raw(card(92540) + card(92541));
  const batch = await nextTitleBatch(app);
  batch.reply(titleResponse(batch, new Map([[title(92540), "match"], [title(92541), "mismatch"]])));
  const held = await app.external.next({ match: call => call.path === detailPath(92540) });
  try {
    const replacement = await app.restartWorker();
    expect(replacement.current).not.toBe(replacement.previous);
    await expect.poll(() => held.closed).toBe(true);
    await detail(app, 92540, detailText(92540));
    expect((await completed(api, runId)).result).toMatchObject({ newJobs: 1, observedJobs: 1 });
    expect(app.external.calls.filter(call => call.body?.["operation"] === "discovery.title_screen")).toHaveLength(1);
    expect(app.external.calls.filter(call => call.path.includes("/seeMoreJobPostings/search"))).toHaveLength(1);
  } finally {
    if (!held.closed) held.disconnect();
  }
});
