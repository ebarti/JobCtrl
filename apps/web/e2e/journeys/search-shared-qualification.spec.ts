import { action, completed, expect, json, modelCall, terminal, test, type ApplicationStack, type ExternalCall } from "../harness/fixtures.js";
// @ts-expect-error The Node harness inventory is shared with the hosted predecessor fetch.
import { fitQuoteRefusalPredecessor } from "../harness/upgrade-revisions.mjs";
import { createBaseline } from "./core-data.js";
import { indeedPage } from "./indeed-data.js";
import { qualificationBatchDecision, qualificationBindings } from "./qualification-data.js";
import { catalogMatching, modelSources, typedExtraction, type CatalogChoice } from "./requirements-data.js";
import { captureReusePosting } from "./reuse-data.js";
import { serveSearchAssessment } from "./search-assessment-data.js";
import type { NormalizedSnapshot } from "./consolidation-data.js";
import type { FitAssessment, FitState } from "./fit-data.js";

function matching(app: ApplicationStack, predicate: (call: ExternalCall) => boolean): ApplicationStack {
  return { ...app, external: { ...app.external, next: (options) => app.external.next({ ...options, match: predicate }) } };
}

for (const [name, refusal] of [
  ["overlapping jobs share one paid qualification while an unrelated demand finishes", false],
  ["overlapping jobs retain a paid Fit refusal until an explicit single-job retry", true],
] as const) test(name, async ({ api, app }) => {
  const { library } = await createBaseline(api);
  const settings = await json<{ revision: number; laneConcurrency: Record<string, number> }>(api, "get", "/v1/settings");
  await json(api, "patch", "/v1/settings", { expectedRevision: settings.revision, dailyBudgetUsd: 0,
    laneConcurrency: { ...settings.laneConcurrency, scoring: 4 } });
  const first = { job_key: "owned-concurrent-a", url: "https://www.indeed.com/viewjob?jk=owned-concurrent-a", title: "Synthetic First Engineer",
    company: "Synthetic Company", description: "Maintain durable workflow recovery.", location: "Madrid" };
  const twin = { ...first, job_key: "owned-concurrent-b", url: "https://www.indeed.com/viewjob?jk=owned-concurrent-b", company: "Synthetic Second Employer" };
  const other = { ...first, job_key: "owned-concurrent-c", url: "https://www.indeed.com/viewjob?jk=owned-concurrent-c",
    title: "Synthetic Third Engineer", description: "Design controlled supplier payments." };
  const search = await action(api, "discovery.search", { boards: ["indeed"], queries: ["Synthetic Engineer"],
    locations: ["Madrid"], newJobLimit: 3, hoursOld: 0 });
  const board = () => app.external.next({ match: call => call.path === "/jobstreaming/indeed" });
  (await board()).respond(indeedPage({ jobs: [first], cursor: "second-page", complete: false }));
  const secondPage = await board();
  const model = matching(app, call => call.path === "/model" && call.body?.["operation"] !== "fit.qualification-batch");
  await serveSearchAssessment(model, library, first.description, { qualificationExpected: false });
  const held = await modelCall(app, "fit.qualification-batch");
  const sharedRequirement = qualificationBindings(held)[0]!.requirement_id;

  // Release two more real vacancies while the first qualification is still open.
  // The twin has the same title, description and target scope, so it reuses
  // the extraction and mapping. The independent job can finish.
  secondPage.respond(indeedPage({ jobs: [twin, other], cursor: null, complete: true }));
  await serveSearchAssessment(model, library, other.description, { qualificationExpected: false });
  const currentJobs = (await json<{ jobs: { url: string; job_id: string }[] }>(api, "get", "/v1/jobs")).jobs;
  const id = (url: string) => currentJobs.find((job) => job.url === url)!.job_id;
  expect(new Set(currentJobs.map(job => job.job_id)).size).toBe(3);
  const readFit = (url: string) => json<FitState>(api, "get", `/v1/jobs/${id(url)}/fit`);
  const readRequirement = async (url: string) =>
    (await json<NormalizedSnapshot>(api, "get", `/v1/jobs/${id(url)}/requirements`)).requirements[0]?.requirement_id;
  await expect.poll(() => readRequirement(twin.url)).toBe(sharedRequirement);
  expect(await readRequirement(first.url)).toBe(sharedRequirement);
  for (const operation of ["requirements.extract", "requirements.match_catalog"])
    expect(app.external.calls.filter(call => call.body?.["operation"] === operation), operation).toHaveLength(2);
  const otherCall = await app.external.next({ match: (call) => call.body?.["operation"] === "fit.qualification-batch"
    && qualificationBindings(call)[0]?.requirement_id !== sharedRequirement });
  expect(qualificationBindings(otherCall)[0]!.requirement_id).toBe(await readRequirement(other.url));
  const achievement = library.roles[0]!.achievements[0]!;
  const answer = (call: ExternalCall) => call.reply(qualificationBatchDecision(call, () => ({
    achievementIds: [achievement.achievement_id], evidenceSourceIds: [`evidence:${achievement.source_refs[0]!.source_id}`],
  })));
  answer(otherCall);
  await expect.poll(async () => (await readFit(other.url)).current).toBe(true);
  expect(held.closed).not.toBe(true);
  const billedShared = () => app.external.calls.filter((call) => call.body?.["operation"] === "fit.qualification-batch"
    && qualificationBindings(call)[0]?.requirement_id === sharedRequirement);
  expect(billedShared()).toHaveLength(1);
  if (refusal) {
    const invalid = qualificationBatchDecision(held, () => ({ achievementIds: [achievement.achievement_id],
      evidenceSourceIds: [`evidence:${achievement.source_refs[0]!.source_id}`] }));
    invalid.requirements[0]!.evidence = [{ source_id: "unowned", quote: "Outside the supplied factual inventory." }];
    held.reply(invalid);
    const result = (await completed(api, search.runId)).result;
    expect(result).toMatchObject({ preparation: { assessedJobs: 1, failedJobs: 2, failures: expect.arrayContaining([
      { jobId: id(first.url), stage: "fit", code: "model_schema_violation" },
      { jobId: id(twin.url), stage: "fit", code: "model_schema_violation" },
    ]) } });
    expect(billedShared()).toHaveLength(1);
    const retry = await action(api, "preparation.retry", { run_id: search.runId, job_ids: [id(twin.url)] });
    const fresh = await modelCall(app, "fit.qualification-batch");
    expect(qualificationBindings(fresh)[0]!.requirement_id).toBe(sharedRequirement);
    answer(fresh);
    await completed(api, retry.runId);
    expect((await readFit(twin.url)).current).toBe(true);
    expect((await readFit(first.url)).score).toBeNull();
    expect((await readFit(other.url)).current).toBe(true);
    expect(billedShared()).toHaveLength(2);
    return;
  }
  answer(held);
  expect((await completed(api, search.runId)).result).toMatchObject({ preparation: { assessedJobs: 3, failedJobs: 0 } });
  const accepted = (await readFit(first.url)).score.assessments[0]!;
  const reused = (await readFit(twin.url)).score.assessments[0]!;
  expect(reused.assessment_id).toBe(accepted.assessment_id);
  expect(reused.provenance.receipt_id).toBe(accepted.provenance.receipt_id);
  expect(billedShared()).toHaveLength(1);
});

const recovery = { localId: "recovery", text: "Implement durable workflow recovery." };
const ownership = { localId: "ownership", text: "Establish review ownership for operational changes." };
const importTool = { localId: "import", text: "Build a versioned data import tool." };

function sharedIds(snapshot: NormalizedSnapshot) {
  return {
    recoveryId: snapshot.requirements.find(row => row.local_id === recovery.localId)!.requirement_id,
    ownershipId: snapshot.requirements.find(row => row.local_id === ownership.localId)!.requirement_id,
  };
}

function vacancy(key: string, requirements: { text: string }[]) {
  return { job_key: key, url: `https://www.indeed.com/viewjob?jk=${key}`, title: `Synthetic ${key} Engineer`,
    company: "Synthetic Company", location: "Madrid", description: requirements.map((row) => row.text).join("\n") };
}

async function normalize(app: ApplicationStack, requirements: { localId: string; text: string }[], choices: Record<string, CatalogChoice>) {
  const extraction = await modelCall(app, "requirements.extract");
  expect(modelSources(extraction)[0]!.text).toBe(requirements.map((row) => row.text).join("\n"));
  extraction.reply(typedExtraction(extraction, { requirements }));
  const matching = await modelCall(app, "requirements.match_catalog");
  const { incoming } = matching.body["context"] as { incoming: { local_id: string }[] };
  matching.reply(catalogMatching(matching, Object.fromEntries(incoming.map(row => [row.local_id, choices[row.local_id]!]))));
}

async function sharedBatchFixture(api: Parameters<typeof action>[0], app: ApplicationStack) {
  const { library } = await createBaseline(api);
  const settings = await json<{ revision: number; laneConcurrency: Record<string, number> }>(api, "get", "/v1/settings");
  await json(api, "patch", "/v1/settings", { expectedRevision: settings.revision, dailyBudgetUsd: 0,
    laneConcurrency: { ...settings.laneConcurrency, scoring: 4 } });
  const first = vacancy("quote-batch-first", [recovery, ownership]);
  const peer = vacancy("quote-batch-peer", [recovery, ownership, importTool]);
  const board = () => app.external.next({ match: call => call.path === "/jobstreaming/indeed" });
  const qualificationCalls = () => app.external.calls.filter(call => call.body?.["operation"] === "fit.qualification-batch");
  const search = (query: string) => action(api, "discovery.search", { boards: ["indeed"], queries: [query],
    locations: ["Madrid"], newJobLimit: 2, hoursOld: 0 });
  const jobId = async (posting: typeof first) => {
    const { jobs } = await json<{ jobs: { url: string; job_id: string }[] }>(api, "get", "/v1/jobs");
    return jobs.find(row => row.url === posting.url)!.job_id;
  };
  const requirements = (id: string) => json<NormalizedSnapshot>(api, "get", `/v1/jobs/${id}/requirements`);
  const readFit = (id: string) => json<Omit<FitState, "score"> & { score: FitState["score"] | null }>(api, "get", `/v1/jobs/${id}/fit`);
  const readLibrary = () => json<{ requirements: { requirement_id: string; assessment: FitAssessment | null }[] }>(api, "get", "/v1/fit/requirement-library");
  const normalizeFirst = () => normalize(app, [recovery, ownership], { recovery: { verdict: "new" }, ownership: { verdict: "new" } });
  const normalizePeer = (recoveryId: string, ownershipId: string) => normalize(app, [recovery, ownership, importTool], {
    recovery: { verdict: "equivalent", requirementId: recoveryId },
    ownership: { verdict: "equivalent", requirementId: ownershipId },
    import: { verdict: "new" },
  });
  const choose = (call: ExternalCall, missingIds: string[] = []) => {
    const achievement = library.roles[0]!.achievements[0]!;
    return qualificationBatchDecision(call, (binding) => missingIds.includes(binding.requirement_id) ? { kind: "missing" } : {
      achievementIds: [achievement.achievement_id], evidenceSourceIds: [`evidence:${achievement.source_refs[0]!.source_id}`],
    });
  };
  const rejectCapitalization = (call: ExternalCall, ownershipId: string) => {
    const index = qualificationBindings(call).findIndex(row => row.requirement_id === ownershipId);
    expect(index).toBeGreaterThanOrEqual(0);
    const answer = choose(call);
    const citation = answer.requirements[index]!.evidence[0]!;
    const exact = citation.quote;
    citation.quote = exact[0]!.toLowerCase() + exact.slice(1);
    expect(citation.quote).not.toBe(exact);
    call.reply(answer);
  };
  return { first, peer, board, qualificationCalls, search, jobId, requirements, readFit, readLibrary,
    normalizeFirst, normalizePeer, choose, rejectCapitalization };
}

test("Search isolates one invalid Fit quotation and rechecks only missing qualifications", async ({ api, app, page }) => {
  const fixture = await sharedBatchFixture(api, app);
  const search = await fixture.search("Synthetic overlapping Fit");
  (await fixture.board()).respond(indeedPage({ jobs: [fixture.first], cursor: "peer", complete: false }));
  const secondPage = await fixture.board();
  await fixture.normalizeFirst();
  const firstCall = await modelCall(app, "fit.qualification-batch");
  const firstId = await fixture.jobId(fixture.first);
  const firstRequirements = await fixture.requirements(firstId);
  const { recoveryId, ownershipId } = sharedIds(firstRequirements);

  secondPage.respond(indeedPage({ jobs: [fixture.peer], cursor: null, complete: true }));
  await fixture.normalizePeer(recoveryId, ownershipId);
  const peerId = await fixture.jobId(fixture.peer);
  await expect.poll(async () => (await fixture.requirements(peerId))?.requirements.length).toBe(3);
  const peerRequirements = await fixture.requirements(peerId);
  const peerOnlyId = peerRequirements.requirements.find(row => ![recoveryId, ownershipId].includes(row.requirement_id))!.requirement_id;
  expect(await fixture.readFit(firstId)).toMatchObject({ score: null });
  expect(await fixture.readFit(peerId)).toMatchObject({ score: null });
  expect(fixture.qualificationCalls()).toHaveLength(1);
  expect(firstCall.closed).not.toBe(true);

  fixture.rejectCapitalization(firstCall, ownershipId);
  const resolution = await Promise.race([
    app.external.next({ match: call => call.body?.["operation"] === "fit.qualification-batch" }).then(call => ({ call })),
    terminal(api, search.runId).then(outcome => ({ outcome })),
  ]);
  expect(resolution, "The overlapping job must qualify its missing rows after the first provider response settles").toHaveProperty("call");
  if (!("call" in resolution)) return;
  const secondCall = resolution.call;
  expect(qualificationBindings(secondCall).map(row => row.requirement_id).sort()).toEqual([ownershipId, peerOnlyId].sort());
  const receipts = await app.fitProviderReceipts();
  expect(receipts.map(row => row.status).sort()).toEqual(["running", "succeeded"]);
  const firstReceipt = receipts.find(row => row.status === "succeeded")!;
  expect(firstReceipt.costUsd).toBe(0.0001);
  const libraryBeforePeer = await fixture.readLibrary();
  const shared = libraryBeforePeer.requirements.find(row => row.requirement_id === recoveryId)!.assessment;
  expect(shared).toMatchObject({ kind: "matched", determination_id: firstReceipt.receiptId, provenance: {
    receipt_id: firstReceipt.receiptId, lane: "scoring", provider: firstCall.body["provider"], model: firstCall.body["model"],
  } });
  expect(libraryBeforePeer.requirements.find(row => row.requirement_id === ownershipId)!.assessment).toBeNull();
  expect(await fixture.readFit(firstId)).toMatchObject({ score: null });

  secondCall.reply(fixture.choose(secondCall, [ownershipId, peerOnlyId]));
  expect((await completed(api, search.runId)).result).toMatchObject({ preparation: { assessedJobs: 1, failedJobs: 1,
    failures: [{ jobId: firstId, stage: "fit", code: "fit_non_verbatim_quote" }],
  } });
  const peerFit = await fixture.readFit(peerId);
  expect(peerFit).toMatchObject({ current: true, score: { revision: 1 } });
  const peerRow = (id: string) => peerFit.score!.assessments.find(row => row.requirement_id === id)!;
  expect(peerRow(recoveryId)).toMatchObject({ assessment_id: shared!.assessment_id, provenance: shared!.provenance });
  expect(peerRow(ownershipId)).toMatchObject({ kind: "missing", evidence_refs: [] });
  expect(peerRow(ownershipId).provenance.receipt_id).not.toBe(firstReceipt.receiptId);
  expect(fixture.qualificationCalls()).toHaveLength(2);

  await page.goto(`/jobs/${peerId}`);
  const rows = page.getByRole("list", { name: "Requirement assessments" });
  const rejected = rows.getByRole("article").filter({ has: page.getByRole("heading", { name: ownership.text, exact: true }) });
  await expect(rejected.locator('[data-slot="status-badge"]').filter({ hasText: /^Missing$/ })).toBeVisible();
  await rejected.getByText("Evidence and assessment details", { exact: true }).click();
  await expect(rejected.getByText("No supporting source evidence was recorded.", { exact: false })).toBeVisible();

  const retry = await action(api, "preparation.retry", { run_id: search.runId, job_ids: [firstId] });
  await completed(api, retry.runId);
  const recovered = await fixture.readFit(firstId);
  expect(recovered).toMatchObject({ current: true, score: { revision: 1 } });
  expect(recovered.score!.assessments.map(row => row.assessment_id).sort()).toEqual([recoveryId, ownershipId].map(id => peerRow(id).assessment_id).sort());
  expect(await fixture.readFit(peerId)).toEqual(peerFit);
  expect(await fixture.requirements(firstId)).toEqual(firstRequirements);
  expect(await fixture.requirements(peerId)).toEqual(peerRequirements);
  expect(fixture.qualificationCalls()).toHaveLength(2);
});

test("an explicit Search retry assesses only the refused Fit row and retains the accepted score elsewhere", async ({ api, app, page }) => {
  const fixture = await sharedBatchFixture(api, app);
  const previous = vacancy("quote-batch-previous", [importTool]);
  const acceptedRun = await fixture.search("Synthetic previously assessed Fit");
  (await fixture.board()).respond(indeedPage({ jobs: [previous], cursor: null, complete: true }));
  await normalize(app, [importTool], { import: { verdict: "new" } });
  const acceptedCall = await modelCall(app, "fit.qualification-batch");
  acceptedCall.reply(fixture.choose(acceptedCall, qualificationBindings(acceptedCall).map(row => row.requirement_id)));
  await completed(api, acceptedRun.runId);
  const previousId = await fixture.jobId(previous);
  const priorScore = await fixture.readFit(previousId);
  expect(priorScore).toMatchObject({ current: true, score: { revision: 1 } });
  const priorHistory = await json(api, "get", `/v1/jobs/${previousId}/fit/history`);

  const search = await fixture.search("Synthetic Fit to retry");
  (await fixture.board()).respond(indeedPage({ jobs: [fixture.first], cursor: null, complete: true }));
  await fixture.normalizeFirst();
  const invalidCall = await modelCall(app, "fit.qualification-batch");
  const firstId = await fixture.jobId(fixture.first);
  const { recoveryId, ownershipId } = sharedIds(await fixture.requirements(firstId));
  expect(qualificationBindings(invalidCall).map(row => row.requirement_id).sort()).toEqual([recoveryId, ownershipId].sort());
  fixture.rejectCapitalization(invalidCall, ownershipId);
  expect((await completed(api, search.runId)).result).toMatchObject({ preparation: { assessedJobs: 0, failedJobs: 1,
    failures: [{ jobId: firstId, stage: "fit", code: "fit_non_verbatim_quote" }],
  } });
  expect(await fixture.readFit(firstId)).toMatchObject({ score: null });
  expect(fixture.qualificationCalls()).toHaveLength(2);
  const accepted = (await fixture.readLibrary()).requirements.find(row => row.requirement_id === recoveryId)!.assessment;
  expect(accepted).toMatchObject({ kind: "matched" });

  await page.goto(`/runs/${search.runId}`);
  await expect(page.getByText("A Fit quote did not match its source. Retry to assess the remaining requirements", { exact: true })).toBeVisible();
  const admitted = page.waitForResponse(response => new URL(response.url()).pathname === "/v1/actions/preparation.retry"
    && response.request().method() === "POST");
  await page.getByRole("button", { name: "Retry all unfinished jobs", exact: true }).click();
  const response = await admitted;
  expect(response.status(), await response.text()).toBe(202);
  const retry = await response.json() as { runId: string };
  const retryCall = await modelCall(app, "fit.qualification-batch");
  expect(qualificationBindings(retryCall).map(row => row.requirement_id)).toEqual([ownershipId]);
  retryCall.reply(fixture.choose(retryCall, [ownershipId]));
  await completed(api, retry.runId);
  const score = await fixture.readFit(firstId);
  expect(score).toMatchObject({ current: true, score: { assessments: expect.arrayContaining([
    expect.objectContaining({ requirement_id: recoveryId, determination_id: accepted!.determination_id }),
    expect.objectContaining({ requirement_id: ownershipId, kind: "missing", evidence_refs: [] }),
  ]) } });
  expect(await fixture.readFit(previousId)).toEqual(priorScore);
  expect(await json(api, "get", `/v1/jobs/${previousId}/fit/history`)).toEqual(priorHistory);
  expect(fixture.qualificationCalls()).toHaveLength(3);
});

test.describe("a retained terminal Fit refusal from the preceding source", () => {
  test.use({ sourceRevision: fitQuoteRefusalPredecessor });

  test("a fresh overlapping Search can replace a legacy refused reservation", async ({ api, app }) => {
    const fixture = await sharedBatchFixture(api, app);
    const original = await fixture.search("Synthetic legacy Fit refusal");
    (await fixture.board()).respond(indeedPage({ jobs: [fixture.first], cursor: null, complete: true }));
    await fixture.normalizeFirst();
    const call = await modelCall(app, "fit.qualification-batch");
    const firstId = await fixture.jobId(fixture.first);
    const oldSnapshot = await fixture.requirements(firstId);
    const { recoveryId, ownershipId } = sharedIds(oldSnapshot);
    fixture.rejectCapitalization(call, ownershipId);
    const refused = await completed(api, original.runId);
    expect(refused.result).toMatchObject({ preparation: { failedJobs: 1,
      failures: [{ jobId: firstId, stage: "fit", code: "fit_non_verbatim_quote" }],
    } });
    const [oldReceipt] = await app.fitProviderReceipts();
    expect(oldReceipt).toMatchObject({ status: "succeeded", costUsd: 0.0001 });
    const priorLibrary = await fixture.readLibrary();
    expect(priorLibrary.requirements).toHaveLength(2);
    expect(priorLibrary.requirements.every(row => row.assessment === null)).toBe(true);
    await app.upgradeSource();

    const search = await fixture.search("Synthetic newly overlapping Fit");
    (await fixture.board()).respond(indeedPage({ jobs: [fixture.peer], cursor: null, complete: true }));
    await fixture.normalizePeer(recoveryId, ownershipId);
    const fresh = await modelCall(app, "fit.qualification-batch");
    const peerId = await fixture.jobId(fixture.peer);
    const peerRequirements = await fixture.requirements(peerId);
    expect(qualificationBindings(fresh).map(row => row.requirement_id).sort()).toEqual(peerRequirements.requirements.map(row => row.requirement_id).sort());
    fresh.reply(fixture.choose(fresh, qualificationBindings(fresh).filter(row => row.requirement_id !== recoveryId).map(row => row.requirement_id)));
    expect((await completed(api, search.runId)).result).toMatchObject({ preparation: { assessedJobs: 1, failedJobs: 0 } });
    expect(await fixture.readFit(peerId)).toMatchObject({ current: true, score: { revision: 1 } });
    expect(await fixture.readFit(firstId)).toMatchObject({ score: null });
    expect(await fixture.requirements(firstId)).toEqual(oldSnapshot);
    expect(await terminal(api, original.runId)).toEqual(refused);
    expect(await app.fitProviderReceipts()).toEqual(expect.arrayContaining([oldReceipt]));
    expect(fixture.qualificationCalls()).toHaveLength(2);
  });
});

test("Search leaves overlapping Fit reserved while provider usage is unresolved", async ({ api, app }) => {
  const fixture = await sharedBatchFixture(api, app);
  const search = await fixture.search("Synthetic overlapping unsettled Fit");
  (await fixture.board()).respond(indeedPage({ jobs: [fixture.first], cursor: "peer", complete: false }));
  const secondPage = await fixture.board();
  await fixture.normalizeFirst();
  const firstCall = await modelCall(app, "fit.qualification-batch");
  const firstId = await fixture.jobId(fixture.first);
  const firstRequirements = await fixture.requirements(firstId);
  const { recoveryId, ownershipId } = sharedIds(firstRequirements);
  secondPage.respond(indeedPage({ jobs: [fixture.peer], cursor: null, complete: true }));
  await fixture.normalizePeer(recoveryId, ownershipId);
  const peerId = await fixture.jobId(fixture.peer);
  await expect.poll(async () => (await fixture.requirements(peerId))?.requirements.length).toBe(3);
  expect(fixture.qualificationCalls()).toHaveLength(1);
  expect(firstCall.closed).not.toBe(true);
  firstCall.respond({ error: "Controlled transport failure with unsettled usage" }, 503);

  const finished = await completed(api, search.runId);
  expect(finished.result).toMatchObject({ preparation: { assessedJobs: 0, failedJobs: 2, failures: expect.arrayContaining([
    expect.objectContaining({ jobId: peerId, stage: "fit", code: "model_shared_publication_pending" }),
  ]) } });
  expect(await fixture.readFit(firstId)).toMatchObject({ score: null });
  expect(await fixture.readFit(peerId)).toMatchObject({ score: null });
  expect(await fixture.requirements(firstId)).toEqual(firstRequirements);
  expect(await app.fitProviderReceipts()).toMatchObject([{ status: "uncertain", costUsd: null }]);
  expect(fixture.qualificationCalls()).toHaveLength(1);
});

test("a Codex quota refusal leaves the settled Fit reservation available for a later admitted retry", async ({ api, app }) => {
  const fixture = await sharedBatchFixture(api, app);
  const original = await fixture.search("Synthetic Fit quotation before weekly quota check");
  (await fixture.board()).respond(indeedPage({ jobs: [fixture.first], cursor: null, complete: true }));
  await fixture.normalizeFirst();
  const initial = await modelCall(app, "fit.qualification-batch");
  const firstId = await fixture.jobId(fixture.first);
  const { recoveryId, ownershipId } = sharedIds(await fixture.requirements(firstId));
  fixture.rejectCapitalization(initial, ownershipId);
  await completed(api, original.runId);
  const receipts = await app.fitProviderReceipts();
  const reservation = await app.fitSharedReservations();
  expect(reservation).toMatchObject([{ receiptId: receipts[0]!.receiptId, validationError: "fit_non_verbatim_quote" }]);

  const peer = await captureReusePosting(api, "quota-blocked-fit-peer", fixture.peer.description);
  const prepare = api.post(`/v1/jobs/${peer.job_id}/requirements`, { data: { expected_revision: 0, expected_posting_revision: peer.revision } });
  await fixture.normalizePeer(recoveryId, ownershipId);
  expect((await prepare).status()).toBe(200);
  const peerSnapshot = await fixture.requirements(peer.job_id);
  const settings = await json<{ revision: number }>(api, "get", "/v1/settings");
  const limited = await json<{ revision: number }>(api, "patch", "/v1/settings", { expectedRevision: settings.revision, codexSharedWeeklyMaxUsedPercent: 80 });
  const assess = () => action(api, "fit.assess", { job_id: peer.job_id, expected_revision: 0, prepare_wording: false, prepare_coverage: false });
  const blocked = await assess();
  const quota = await app.external.next({ match: call => call.body?.["operation"] === "providers.codex.subscription_usage" });
  quota.respond({ account: { type: "chatgpt", binding: "owned-codex-account" }, rateLimits: { limitId: "codex", primary: {
    usedPercent: 81, windowDurationMins: 10080, resetsAt: Math.floor(Date.now() / 1000) + 86400,
  } } });
  expect(await terminal(api, blocked.runId)).toMatchObject({ status: "failed", errorCode: "codex_shared_weekly_limit_reached" });
  expect(await app.fitSharedReservations()).toEqual(reservation);
  expect(await app.fitProviderReceipts()).toEqual(receipts);
  expect(await fixture.readFit(peer.job_id)).toMatchObject({ score: null });
  expect(fixture.qualificationCalls()).toHaveLength(1);

  await json(api, "patch", "/v1/settings", { expectedRevision: limited.revision, codexSharedWeeklyMaxUsedPercent: null });
  const retry = await assess();
  const resumed = await modelCall(app, "fit.qualification-batch");
  expect(qualificationBindings(resumed).map(row => row.requirement_id).sort()).toEqual(peerSnapshot.requirements.filter(row => row.requirement_id !== recoveryId).map(row => row.requirement_id).sort());
  resumed.reply(fixture.choose(resumed, qualificationBindings(resumed).map(row => row.requirement_id)));
  await completed(api, retry.runId);
  expect(await fixture.readFit(peer.job_id)).toMatchObject({ current: true, score: { revision: 1 } });
  expect(await app.fitSharedReservations()).toEqual([]);
  expect(await app.fitProviderReceipts()).toEqual(expect.arrayContaining(receipts));
  expect(fixture.qualificationCalls()).toHaveLength(2);
});

test.describe("settled Fit before publication", () => {
  test.use({ modelReceiptDebugger: true });

  test("Search can finish overlapping Fit after the settled publisher is cancelled", async ({ api, app }) => {
    const fixture = await sharedBatchFixture(api, app);
    const original = await fixture.search("Synthetic Fit publisher to stop");
    (await fixture.board()).respond(indeedPage({ jobs: [fixture.first], cursor: null, complete: true }));
    await fixture.normalizeFirst();
    const call = await modelCall(app, "fit.qualification-batch");
    const firstId = await fixture.jobId(fixture.first);
    const snapshot = await fixture.requirements(firstId);
    const { recoveryId, ownershipId } = sharedIds(snapshot);
    const probeDemand = { localId: "rollback", text: "Document rollback procedures." };
    const probe = await captureReusePosting(api, "settled-publication-boundary", [recovery, probeDemand].map(row => row.text).join("\n"));
    const preparing = api.post(`/v1/jobs/${probe.job_id}/requirements`, { data: { expected_revision: 0, expected_posting_revision: probe.revision } });
    await normalize(app, [recovery, probeDemand], { recovery: { verdict: "equivalent", requirementId: recoveryId }, rollback: { verdict: "new" } });
    expect((await preparing).status()).toBe(200);
    await app.armModelReceiptPause();
    call.reply(fixture.choose(call, [ownershipId]));
    const receiptId = await app.waitForModelReceiptPause();
    const [oldReceipt] = await app.fitProviderReceipts();
    expect(oldReceipt).toMatchObject({ receiptId, status: "succeeded", costUsd: 0.0001 });
    expect(await json(api, "get", `/v1/action-runs/${original.runId}`)).toMatchObject({ status: "running" });
    expect(await fixture.readFit(firstId)).toMatchObject({ score: null });

    await app.restartWorker(undefined, async () => {
      // The old advisory lock is gone, but the original action still owns the
      // successful, unpublished reply until its terminal stop is recorded.
      expect(await json(api, "get", `/v1/action-runs/${original.runId}`)).toMatchObject({ status: "running" });
      const competing = await api.post(`/v1/jobs/${probe.job_id}/fit/assess`, {
        data: { expected_revision: 0, prepare_wording: false, prepare_coverage: false },
      });
      expect(competing.status(), await competing.text()).toBe(409);
      expect(await competing.json()).toMatchObject({ error: { code: "model_shared_publication_pending", details: { receiptId } } });
      expect(fixture.qualificationCalls()).toHaveLength(1);
      expect(await json(api, "post", `/v1/action-runs/${original.runId}/cancel`, {})).toMatchObject({ cancellationRequested: true });
    });
    expect(await terminal(api, original.runId)).toMatchObject({ status: "cancelled" });
    expect(await app.fitProviderReceipts()).toEqual([oldReceipt]);
    expect(fixture.qualificationCalls()).toHaveLength(1);

    const peerSearch = await fixture.search("Synthetic overlapping Fit after Stop");
    (await fixture.board()).respond(indeedPage({ jobs: [fixture.peer], cursor: null, complete: true }));
    await fixture.normalizePeer(recoveryId, ownershipId);
    const replacement = await modelCall(app, "fit.qualification-batch");
    const peerId = await fixture.jobId(fixture.peer);
    const peerSnapshot = await fixture.requirements(peerId);
    expect(qualificationBindings(replacement).map(row => row.requirement_id).sort()).toEqual(peerSnapshot.requirements.map(row => row.requirement_id).sort());
    replacement.reply(fixture.choose(replacement, qualificationBindings(replacement).filter(row => row.requirement_id !== recoveryId).map(row => row.requirement_id)));
    expect((await completed(api, peerSearch.runId)).result).toMatchObject({ preparation: { assessedJobs: 1, failedJobs: 0 } });
    expect(await fixture.readFit(peerId)).toMatchObject({ current: true, score: { revision: 1 } });
    expect(await fixture.readFit(firstId)).toMatchObject({ score: null });
    expect(await fixture.requirements(firstId)).toEqual(snapshot);
    expect(await app.fitProviderReceipts()).toEqual(expect.arrayContaining([oldReceipt]));
    expect(fixture.qualificationCalls()).toHaveLength(2);
  });
});
