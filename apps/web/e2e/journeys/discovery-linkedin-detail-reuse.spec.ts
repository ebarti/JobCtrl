import { action, completed, expect, json, test, type ApplicationStack } from "../harness/fixtures.js";
import { baseline, createBaseline } from "./core-data.js";
import { changeRoleReviewEffort, replyRoleTarget } from "./discovery-role-scope-data.js";
import { serveTitleBatch } from "./linkedin-title-screen-data.js";
import { linkedinCard, linkedinLocatedCard } from "./linkedin-data.js";
import { modelSources } from "./requirements-data.js";

test.use({ features: "profile,jobs,discovery" });

const listingPath = "/jobstreaming/linkedin/jobs-guest/jobs/api/seeMoreJobPostings/search";
const detailPath = (id: number) => `/jobstreaming/linkedin/jobs/view/${id}`;
const description = (text: string) => `<div class="show-more-less-html__markup"><p>${text}</p></div>`;

function nextBoardRequest(app: ApplicationStack) {
  return app.external.next({ timeout: 30_000, match: (call) => call.path.startsWith("/jobstreaming/linkedin/") });
}

async function listingFor(app: ApplicationStack, location: string) {
  const call = await nextBoardRequest(app);
  const url = new URL(call.path, "http://localhost");
  expect(url.pathname).toBe(listingPath);
  expect(url.searchParams.get("location")).toBe(location);
  return call;
}

async function serveDetail(app: ApplicationStack, id: number, text: string) {
  const call = await nextBoardRequest(app);
  expect(call.path).toBe(detailPath(id));
  call.raw(description(text));
}

async function decideRole(app: ApplicationStack, descriptionText: string, verdict: "match" | "mismatch") {
  const call = await app.external.next({ match: (request) => request.body?.["operation"] === "discovery.role_target_match" });
  expect(modelSources(call).find((source) => source.source_id === "posting:description")?.text).toContain(descriptionText);
  replyRoleTarget(call, verdict);
}

test("overlapping LinkedIn locations reuse an excluded posting's successful detail after worker replacement", async ({ api, app, page }) => {
  const { profile } = await createBaseline(api, { ...baseline, experience: {
    target_role: "Synthetic infrastructure engineer", target_locations: "Madrid\nValencia",
  } });
  const saved = await json<{ revision: number }>(api, "get", "/v1/discovery/settings");
  await json(api, "patch", "/v1/discovery/settings", { expectedRevision: saved.revision, boards: ["linkedin"], hoursOld: 0, newJobLimit: 5 });
  const controls = { queries: [], locations: [], expectedProfileVersion: profile.profileVersion };
  await page.goto("/jobs");
  const original = await action(api, "discovery.search", controls);
  const repeated = 7861, initiallyEmpty = 7862;
  const both = linkedinCard(repeated) + linkedinCard(initiallyEmpty);
  (await listingFor(app, "Madrid")).raw(both);
  await serveTitleBatch(app, "ambiguous");
  await serveDetail(app, repeated, "Review supplier contracts.");
  await decideRole(app, "Review supplier contracts.", "mismatch");
  await serveDetail(app, initiallyEmpty, "");

  (await listingFor(app, "Valencia")).raw("Busy", { status: 429, headers: { "Retry-After": "8" } });
  await expect.poll(async () => (await json<{ events: unknown[] }>(api, "get",
    `/v1/events?aggregateId=${original.runId}&type=DiscoverySourceRateLimited`)).events.length).toBe(1);
  await expect(page.getByRole("region", { name: "Job search progress" }).getByRole("button", { name: "Request stop" })).toBeVisible();
  const worker = await app.restartWorker();
  expect(worker.current).not.toBe(worker.previous);

  (await listingFor(app, "Valencia")).raw(both);
  await serveDetail(app, initiallyEmpty, "Reconcile supplier invoices.");
  await decideRole(app, "Reconcile supplier invoices.", "mismatch");
  expect((await completed(api, original.runId)).result).toMatchObject({ newJobs: 0, failures: [],
    postings: { received: 4, excluded: 4, pending: 0 },
    roleTargetObservations: { mismatch: 3, posting_description_missing: 1 } });
  expect((await app.discoveryCheckpoint(original.runId)).receiptKeys).toHaveLength(4);
  expect(app.external.calls.filter((call) => call.path.includes("/jobs/view/")).map((call) => call.path))
    .toEqual([detailPath(repeated), detailPath(initiallyEmpty), detailPath(initiallyEmpty)]);

  const fresh = await action(api, "discovery.search", { ...controls, locations: ["Madrid"] });
  (await listingFor(app, "Madrid")).raw(linkedinCard(repeated));
  await serveDetail(app, repeated, "Design durable workflow software.");
  await decideRole(app, "Design durable workflow software.", "match");
  expect((await completed(api, fresh.runId)).result).toMatchObject({ newJobs: 1, failures: [], roleTargetObservations: { match: 1 } });
  const { jobs } = await json<{ jobs: { description: string }[] }>(api, "get", "/v1/jobs");
  expect(jobs).toHaveLength(1);
  expect(jobs[0]!.description).toContain("Design durable workflow software.");
  expect(app.external.calls.filter(call => call.body?.["operation"] === "discovery.title_screen")).toHaveLength(1);
});

for (const initialVerdict of ["match", "mismatch"] as const) {
  test(`an ambiguous LinkedIn title can change after an initial ${initialVerdict} and replay its exact paid review`, async ({ api, app }) => {
    const target = "Systems engineer";
    const { profile } = await createBaseline(api, { ...baseline, experience: {
      target_role: target, target_locations: "Madrid\nValencia\nSeville",
    } });
    const controls = { queries: [], locations: [], boards: ["linkedin"], expectedProfileVersion: profile.profileVersion,
      newJobLimit: 5, hoursOld: 0 };
    const { runId } = await action(api, "discovery.search", controls);
    const id = 7863, peer = 7864;
    const body = "The engineer designs and maintains the synthetic measurement system.";
    const first = "Measurement lead", second = "Measurement owner";
    const card = (title: string) => linkedinLocatedCard(id, "Spain", title);
    const flipped = initialVerdict === "match" ? "mismatch" : "match";
    async function review(title: string, verdict: "match" | "mismatch") {
      const call = await app.external.next({ match: row => row.body?.["operation"] === "discovery.role_target_match" });
      expect(modelSources(call)).toEqual(expect.arrayContaining([
        { source_id: "posting:title", text: title }, { source_id: "posting:description", text: body },
      ]));
      replyRoleTarget(call, verdict);
    }

    (await listingFor(app, "Madrid")).raw(card(first));
    await serveTitleBatch(app, "ambiguous");
    await serveDetail(app, id, body);
    await review(first, initialVerdict);
    (await listingFor(app, "Valencia")).raw(card(second) + linkedinLocatedCard(peer, "Spain", target));
    await serveTitleBatch(app, "ambiguous");
    await review(second, flipped);
    await serveDetail(app, peer, "Maintain independent measurement systems.");
    (await listingFor(app, "Seville")).raw("Busy", { status: 429, headers: { "Retry-After": "6" } });
    await expect.poll(async () => (await json<{ events: unknown[] }>(api, "get",
      `/v1/events?aggregateId=${runId}&type=DiscoverySourceRateLimited`)).events.length).toBe(1);
    await changeRoleReviewEffort(api, app);
    await app.restartWorker();
    (await listingFor(app, "Seville")).raw(card(second));
    const matches = initialVerdict === "match" ? 1 : 2;
    expect((await completed(api, runId)).result).toMatchObject({ newJobs: 2, failures: [],
      postings: { received: 4, pending: 0 }, roleTargetObservations: { match: matches + 1, mismatch: 3 - matches } });
    const { jobs } = await json<{ jobs: { job_id: string; revision: number; title: string }[] }>(api, "get", "/v1/jobs");
    const savedTitle = initialVerdict === "match" ? first : second;
    expect(jobs.map(row => row.title).sort()).toEqual([savedTitle, target].sort());
    const saved = jobs.find(row => row.title === savedTitle)!;
    const path = `/v1/discovery/runs/${runId}/jobs/${saved.job_id}/role-target`;
    const current = await json<{ decision: { provenance: { receipt_id: string } } }>(api, "get", path);
    expect(current).toMatchObject({ postingRevision: saved.revision, decision: { verdict: "match" } });
    expect(await json(api, "post", path, { expectedPostingRevision: saved.revision })).toEqual(current);
    const receipts = (await app.discoveryCheckpoint(runId)).receiptKeys.flatMap(row => row.roleCheck ? [row.roleCheck] : []);
    expect(receipts.map(row => [row.title, row.verdict])).toEqual([[first, initialVerdict], [second, flipped], [second, flipped]]);
    expect(receipts[0]!.receiptId).not.toBe(receipts[1]!.receiptId);
    expect(receipts[2]!.receiptId).toBe(receipts[1]!.receiptId);
    expect(current.decision.provenance.receipt_id).toBe(receipts.find(row => row.verdict === "match")!.receiptId);
    if (initialVerdict === "match") {
      // A new search can inherit a paid result from another search. Its second
      // sighting must still resolve that same receipt after an execution change.
      await changeRoleReviewEffort(api, app);
      const next = await action(api, "discovery.search", { ...controls, locations: ["Madrid", "Valencia"] });
      (await listingFor(app, "Madrid")).raw(card(second));
      const nextPage = await listingFor(app, "Valencia");
      await changeRoleReviewEffort(api, app);
      nextPage.raw(card(second));
      await serveTitleBatch(app, "ambiguous");
      expect((await completed(api, next.runId)).result).toMatchObject({ newJobs: 0, failures: [], roleTargetObservations: { mismatch: 2 } });
      const seen = (await app.discoveryCheckpoint(next.runId)).receiptKeys.map(row => row.roleCheck?.receiptId);
      expect(seen).toEqual([receipts[1]!.receiptId, receipts[1]!.receiptId]);
    }
    expect(app.external.calls.filter(row => row.body?.["operation"] === "discovery.role_target_match")).toHaveLength(2);
  });
}

for (const state of ["existing", "new"] as const) {
  test(`a concurrently saved ${state} manual capture during LinkedIn review retries the current evidence and preserves the saved title`, async ({ api, app }) => {
    const target = "Systems engineer", cardTitle = "Measurement lead", id = 7865;
    const { profile } = await createBaseline(api, { ...baseline, experience: {
      target_role: target, target_locations: "Madrid\nValencia",
    } });
    const { runId } = await action(api, "discovery.search", { queries: [], locations: [], boards: ["linkedin"],
      expectedProfileVersion: profile.profileVersion, newJobLimit: 4, hoursOld: 0 });
    const existing = state === "existing";
    (await listingFor(app, "Madrid")).raw(existing ? linkedinLocatedCard(id, "Spain", target) : "");
    const firstDescription = "Maintain the current synthetic test equipment.";
    if (existing) await serveDetail(app, id, firstDescription);
    (await listingFor(app, "Valencia")).raw(linkedinLocatedCard(id, "Spain", cardTitle));
    await serveTitleBatch(app, "ambiguous");
    if (!existing) await serveDetail(app, id, firstDescription);
    const pending = await app.external.next({ match: row => row.body?.["operation"] === "discovery.role_target_match" });
    expect(modelSources(pending)).toContainEqual({ source_id: "posting:description", text: firstDescription });
    const { jobs: [saved] } = await json<{ jobs: { job_id: string; revision: number }[] }>(api, "get", "/v1/jobs");
    const revisedDescription = "Design a distributed synthetic measurement platform.";
    const edited = await json<{ job_id: string; revision: number }>(api, "post", "/v1/jobs/capture", {
      url: `https://www.linkedin.com/jobs/view/${id}`, title: target, company: "Synthetic Board Company",
      description: revisedDescription, location: "Spain", source_id: "manual", captureId: "edited-role-during-intake",
      ...(saved ? { expectedRevision: saved.revision } : {}),
    });
    expect(edited.revision).toBeGreaterThan(saved?.revision ?? 0);
    replyRoleTarget(pending, "mismatch");
    const current = await app.external.next({ match: row => row.body?.["operation"] === "discovery.role_target_match" });
    expect(modelSources(current)).toEqual(expect.arrayContaining([
      { source_id: "posting:title", text: cardTitle }, { source_id: "posting:description", text: revisedDescription },
    ]));
    replyRoleTarget(current, "match");
    expect((await completed(api, runId)).result).toMatchObject({ newJobs: existing ? 1 : 0, observedJobs: existing ? 2 : 1, failures: [],
      roleTargetObservations: { match: existing ? 2 : 1 } });
    const after = await json<{ jobs: { job_id: string; title: string; revision: number }[] }>(api, "get", "/v1/jobs");
    expect(after.jobs).toEqual([expect.objectContaining({ job_id: edited.job_id, title: target, revision: edited.revision })]);
    const path = `/v1/discovery/runs/${runId}/jobs/${edited.job_id}/role-target`;
    expect(await json(api, "get", path)).toMatchObject({ postingRevision: edited.revision, decision: null });
    expect(await json(api, "post", path, { expectedPostingRevision: edited.revision })).toMatchObject({
      decision: { verdict: "match", authority: "literal_authored_target" },
    });
    const observations = (await app.discoveryCheckpoint(runId)).receiptKeys.filter(row => row.roleCheck);
    expect(observations).toHaveLength(1);
    expect(observations[0]!.roleCheck).toMatchObject({ title: cardTitle, verdict: "match" });
    expect(app.external.calls.filter(row => row.body?.["operation"] === "discovery.role_target_match")).toHaveLength(2);
  });
}
