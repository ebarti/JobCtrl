import type { APIRequestContext } from "@playwright/test";
import { action, completed, expect, json, modelCall, test, type ApplicationStack, type ExternalCall } from "../harness/fixtures.js";
import { baseline, createBaseline, current, type Library, type Profile, type Resume } from "./core-data.js";
import { indeedPage } from "./indeed-data.js";
import { linkedinLocatedCard } from "./linkedin-data.js";
import { qualificationBatchDecision } from "./qualification-data.js";
import { catalogMatching, modelSources, searchRoleExtraction, SEARCH_ROLE_EXTRACTION_PROMPT_VERSION } from "./requirements-data.js";

const query = "Synthetic Platform Reliability Engineer";
const savedRole = "Synthetic Finance Controller";
const savedRetryRole = "Synthetic Workflow Engineer";
const title = "Synthetic Delivery Owner";
const preface = "The team supports a service shared across several offices.";
const notes = "The company records each release and separates its development, verification and operating groups. ".repeat(55).trim();
const duty = "Implement durable workflow recovery.";
const unrelated = "Reconcile approved supplier invoices and prepare payment registers.";
const locations = ["Madrid"];
const linkedinListing = "/jobstreaming/linkedin/jobs-guest/jobs/api/seeMoreJobPostings/search";
const linkedinPostingId = 91450;
const normalize = (text: string) => text.replace(/\s+/gu, " ").trim();

type Board = "linkedin" | "indeed";
type Job = { job_id: string; revision: number; source_hash: string; full_description: string; hidden: boolean };
type Step = { jobId: string; stage: string; status: string; errorCode?: string; result: unknown };
type SearchRoleContext = {
  search_role_target: { scope_fingerprint: string; title_source_id: string; target_source_ids: string[] };
  posting_evidence_passages: Record<string, { start: number; end: number }>;
};

async function setup(api: APIRequestContext, targetRole = savedRole) {
  return createBaseline(api, { ...baseline, experience: { target_role: targetRole, target_locations: "Seville" } });
}

async function serveLinkedIn(app: ApplicationStack, listing: ExternalCall, expectedQuery: string, html: string) {
  const url = new URL(listing.path, "http://localhost");
  expect(url.pathname).toBe(linkedinListing);
  expect(url.searchParams.get("keywords")).toBe(expectedQuery);
  listing.raw(linkedinLocatedCard(linkedinPostingId, locations[0]!, title));
  const detail = await app.external.next({ match: call => call.path.includes("/jobs/view/") });
  expect(detail.path).toBe(`/jobstreaming/linkedin/jobs/view/${linkedinPostingId}`);
  expect(operations(app)).toHaveLength(0);
  detail.raw(`<div class="show-more-less-html__markup">${html}</div>`);
}

async function admit(api: APIRequestContext, app: ApplicationStack, board: Board, paragraphs: string[],
  { useSavedRole, searchQuery = query, prepareResumes = true }: { useSavedRole?: string; searchQuery?: string; prepareResumes?: boolean } = {}) {
  const expectedQuery = useSavedRole ?? searchQuery;
  const run = await action(api, "discovery.search", { queries: useSavedRole ? [] : [searchQuery], locations, boards: [board],
    hoursOld: 0, resultsPerSite: 1, newJobLimit: 1, prepareResumes, minFitScore: 7 });
  const listing = await app.external.next({ match: call => call.path.startsWith(`/jobstreaming/${board}`) });
  expect(app.external.calls.filter(call => call.path === "/model")).toHaveLength(0);
  const html = paragraphs.map(text => `<p>${text}</p>`).join("");
  if (board === "linkedin") {
    await serveLinkedIn(app, listing, expectedQuery, html);
  } else {
    expect(listing.path).toBe("/jobstreaming/indeed");
    expect(listing.body["query"]).toContain(`what: "${expectedQuery}"`);
    const data = indeedPage({ jobs: [{ job_key: "synthetic-combined-role", title, company: "Synthetic Board Company", location: locations[0]!,
      url: "https://www.indeed.com/viewjob?jk=synthetic-combined-role", description: paragraphs.join("\n") }], cursor: null, complete: true });
    data.data.jobSearch.results[0]!.job.description.html = html;
    listing.respond(data);
  }
  return { ...run, expectedQuery };
}

async function readOnlyJob(api: APIRequestContext, state = "active") {
  const { jobs } = await json<{ jobs: Job[] }>(api, "get", `/v1/jobs?status=${state}`);
  expect(jobs).toHaveLength(1);
  return json<Job>(api, "get", `/v1/jobs/${jobs[0]!.job_id}`);
}

async function roleCall(app: ApplicationStack, paragraphs: string[], expectedQuery: string) {
  const call = await modelCall(app, "requirements.extract");
  expect(call.body).toMatchObject({ prompt_version: SEARCH_ROLE_EXTRACTION_PROMPT_VERSION, lane: "requirements" });
  const context = call.body["context"] as SearchRoleContext;
  expect(context.search_role_target).toEqual({ scope_fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/u),
    title_source_id: "posting:title", target_source_ids: ["target:roles"] });
  const [posting, ...other] = modelSources(call);
  expect(normalize(posting!.text)).toEqual(paragraphs.join(" "));
  expect(other).toHaveLength(2);
  expect(other).toEqual(expect.arrayContaining([
    { source_id: "target:roles", text: expectedQuery }, { source_id: "posting:title", text: title },
  ]));
  expect(call.body["response_schema"]).toMatchObject({ required: expect.arrayContaining(["role", "extraction"]) });
  const last = paragraphs.at(-1)!;
  const chars = Array.from(posting!.text);
  const lastRef = Object.entries(context.posting_evidence_passages).find(([, span]) => chars.slice(span.start, span.end).join("").includes(last))?.[0];
  expect(lastRef, "The role determination can cite the exact final passage").toBeDefined();
  return { call, lastRef: lastRef!, description: posting!.text, roleScope: context.search_role_target };
}

async function publishMatch(app: ApplicationStack, call: ExternalCall, lastRef: string, library: Library) {
  call.reply(searchRoleExtraction(call, { requirements: [{ localId: "recovery", text: duty }] }, {
    verdict: "match", posting_evidence_refs: [lastRef],
  }));
  const matching = await modelCall(app, "requirements.match_catalog");
  matching.reply(catalogMatching(matching, { recovery: { verdict: "new" } }));
  const fit = await modelCall(app, "fit.qualification-batch");
  const achievement = library.roles[0]!.achievements[0]!;
  fit.reply(qualificationBatchDecision(fit, () => ({ achievementIds: [achievement.achievement_id],
    evidenceSourceIds: [`evidence:${achievement.source_refs[0]!.source_id}`] })));
}

function operations(app: ApplicationStack) {
  return app.external.calls.filter(call => call.path === "/model").map(call => call.body["operation"]);
}

async function unpublished(api: APIRequestContext, job: Job) {
  expect(await json(api, "get", `/v1/jobs/${job.job_id}/requirements`)).toBeNull();
  expect(await json(api, "get", `/v1/jobs/${job.job_id}/fit`)).toMatchObject({ score: null });
  expect(await json(api, "get", `/v1/resumes?jobId=${job.job_id}`)).toMatchObject({ resumes: [] });
}

for (const board of ["linkedin", "indeed"] as const) {
  test(`combined Search role admission qualifies a relevant ${board} posting from its full description and executed query`, async ({ api, app }) => {
    const { library } = await setup(api);
    const paragraphs = [preface, notes, duty];
    const run = await admit(api, app, board, paragraphs);
    const role = await roleCall(app, paragraphs, run.expectedQuery);
    expect(role.description.indexOf(duty)).toBeGreaterThan(4000);
    const before = await readOnlyJob(api);
    expect(before.full_description).toBe(role.description);
    await unpublished(api, before);

    await publishMatch(app, role.call, role.lastRef, library);
    expect((await completed(api, run.runId)).result).toMatchObject({ preparation: { assessedJobs: 1, failedJobs: 0, readyResumes: 1 } });
    const [extraction] = await app.requirementsExtractionReceipts();
    expect(extraction).toMatchObject({ status: "succeeded", receiptId: expect.any(String) });
    const requirements = await json<{ requirements: { requirement_id: string }[] }>(api, "get", `/v1/jobs/${before.job_id}/requirements`);
    expect(requirements).toMatchObject({ posting_revision: before.revision, posting_hash: before.source_hash,
      extraction_determination_id: extraction!.receiptId, requirements: [{ spans: [expect.objectContaining({ quote: duty })] }] });
    expect(await json(api, "get", `/v1/discovery/runs/${run.runId}/jobs/${before.job_id}/role-target`)).toMatchObject({
      policy: "requirements-role-v1", postingRevision: before.revision, sourceHash: before.source_hash, decision: {
        verdict: "match", receipt_id: extraction!.receiptId, target_scope_fingerprint: role.roleScope.scope_fingerprint,
        target_citations: [{ source_id: "target:roles", quote: query }],
        posting_citations: [expect.objectContaining({ quote: duty, job_id: before.job_id, source_hash: before.source_hash })],
      },
    });
    expect(await json(api, "get", `/v1/jobs/${before.job_id}/fit`)).toMatchObject({ current: true, score: { score: 10,
      assessments: [{ requirement_id: requirements.requirements[0]!.requirement_id, kind: "matched" }] } });
    const { resumes } = await json<{ resumes: Resume[] }>(api, "get", `/v1/resumes?jobId=${before.job_id}`);
    expect(resumes).toHaveLength(1);
    const artifact = current(resumes[0]!).renders[0]!.artifact_id;
    const pdf = await api.get(`/v1/resumes/${resumes[0]!.resume_id}/export?format=pdf&artifact_id=${artifact}`);
    expect(pdf.status()).toBe(200);
    expect((await pdf.body()).subarray(0, 5).toString()).toBe("%PDF-");
    expect(operations(app)).toEqual(["requirements.extract", "requirements.match_catalog", "fit.qualification-batch"]);
  });
}

test("combined Search role admission uses the union of enabled board queries without widening provider requests", async ({ api, app }) => {
  const { library } = await setup(api);
  const indeedQuery = "Synthetic Workflow Engineer";
  const sources = await json<{ sources: { sourceId: string; revision: number }[] }>(api, "get", "/v1/discovery/sources");
  const zipRecruiter = sources.sources.find(source => source.sourceId === "jobstreaming:zip_recruiter")!;
  await json(api, "patch", `/v1/discovery/sources/${encodeURIComponent(zipRecruiter.sourceId)}/state`, {
    expectedRevision: zipRecruiter.revision, state: "disabled", reason: "Synthetic explicit source deactivation.",
  });
  const queries = [
    { query: savedRole, source_scope: ["linkedin"] },
    { query: indeedQuery, source_scope: ["indeed"] },
    { query: "Synthetic Disabled Board Role", source_scope: ["zip_recruiter"] },
  ];
  const run = await action(api, "discovery.search", { queries, locations, boards: ["linkedin", "indeed", "zip_recruiter"],
    hoursOld: 0, resultsPerSite: 1, newJobLimit: 2, prepareResumes: false });
  const indeed = app.external.next({ match: call => call.path === "/jobstreaming/indeed" }).then(listing => {
    expect(listing.body["query"]).toContain(`what: "${indeedQuery}"`);
    listing.respond(indeedPage({ jobs: [], cursor: null, complete: true }));
  });
  const linkedin = await app.external.next({ match: call => call.path.startsWith(linkedinListing) });
  await serveLinkedIn(app, linkedin, savedRole, `<p>${duty}</p>`);
  const role = await roleCall(app, [duty], [savedRole, indeedQuery].sort().join("\n"));
  await publishMatch(app, role.call, role.lastRef, library);
  await indeed;
  expect((await completed(api, run.runId)).result).toMatchObject({ preparation: { assessedJobs: 1, failedJobs: 0 } });
  expect(app.external.calls.filter(call => call.path.startsWith("/jobstreaming/")).map(call => new URL(call.path, "http://localhost").pathname).sort())
    .toEqual(["/jobstreaming/indeed", linkedinListing, `/jobstreaming/linkedin/jobs/view/${linkedinPostingId}`].sort());
  expect(operations(app)).toEqual(["requirements.extract", "requirements.match_catalog", "fit.qualification-batch"]);
});

test("combined Search role admission hides an off-target LinkedIn posting without publishing Requirements, Fit or a PDF", async ({ api, app }) => {
  await setup(api);
  const paragraphs = [preface, unrelated];
  const run = await admit(api, app, "linkedin", paragraphs);
  const role = await roleCall(app, paragraphs, run.expectedQuery);
  const before = await readOnlyJob(api);
  expect(before.hidden).toBe(false);
  role.call.reply(searchRoleExtraction(role.call, {}, { verdict: "mismatch", posting_evidence_refs: [role.lastRef] }));

  expect((await completed(api, run.runId)).result).toMatchObject({ newJobs: 0, roleTargetObservations: { mismatch: 1 },
    postings: { excluded: 1, saved: 0 }, preparation: { assessedJobs: 0, failedJobs: 0, readyResumes: 0 } });
  const hidden = await readOnlyJob(api, "hidden");
  expect(hidden).toMatchObject({ job_id: before.job_id, revision: before.revision, source_hash: before.source_hash, hidden: true, deleted: false });
  expect(await json(api, "get", "/v1/jobs")).toMatchObject({ jobs: [] });
  const [receipt] = await app.requirementsExtractionReceipts();
  expect(receipt).toMatchObject({ status: "succeeded", receiptId: expect.any(String) });
  expect(await json(api, "get", `/v1/discovery/runs/${run.runId}/jobs/${hidden.job_id}/role-target`)).toMatchObject({
    decision: { verdict: "mismatch", receipt_id: receipt!.receiptId, posting_citations: [expect.objectContaining({ quote: unrelated })] },
  });
  const preparation = await json<{ steps: Step[] }>(api, "get", `/v1/preparation/runs/${run.runId}`);
  for (const stage of ["requirements", "fit", "compose", "render"])
    expect(preparation.steps).toContainEqual(expect.objectContaining({ jobId: hidden.job_id, stage, status: "skipped",
      result: expect.objectContaining({ skip: "off_target_role", receiptId: receipt!.receiptId, postingRevision: before.revision, postingHash: before.source_hash }) }));
  await unpublished(api, hidden);
  expect(operations(app)).toEqual(["requirements.extract"]);
});

for (const failure of ["unknown", "malformed"] as const) {
  test(`combined Search role admission retries the ${failure} verdict against the original frozen query`, async ({ api, app }) => {
    const { library } = await setup(api, savedRetryRole);
    const paragraphs = [preface, duty];
    const run = await admit(api, app, "linkedin", paragraphs, { useSavedRole: savedRetryRole, prepareResumes: false });
    const first = await roleCall(app, paragraphs, savedRetryRole);
    if (failure === "unknown") first.call.reply(searchRoleExtraction(first.call, {}, { verdict: "unknown", posting_evidence_refs: [first.lastRef] }));
    else first.call.reply({ extraction: searchRoleExtraction(first.call, { requirements: [{ localId: "recovery", text: duty }] }, { verdict: "match" }).extraction });
    const errorCode = failure === "unknown" ? "requirements_search_role_undetermined" : "model_schema_violation";
    const outcome = await completed(api, run.runId);
    const job = await readOnlyJob(api);
    expect(outcome.result).toMatchObject({ preparation: { assessedJobs: 0, failedJobs: 1,
      failures: [expect.objectContaining({ jobId: job.job_id, stage: "requirements", code: errorCode })] } });
    expect(job).toMatchObject({ hidden: false, full_description: first.description });
    const rolePath = `/v1/discovery/runs/${run.runId}/jobs/${job.job_id}/role-target`;
    expect(await json(api, "get", rolePath)).toMatchObject({ decision: null });
    await unpublished(api, job);
    expect(operations(app)).toEqual(["requirements.extract"]);
    const initialReceipts = await app.requirementsExtractionReceipts();
    expect(initialReceipts).toHaveLength(1);

    const edited = await json<Profile>(api, "get", "/v1/profile");
    await json(api, "patch", "/v1/profile", { expectedProfileVersion: edited.profileVersion,
      profile: { ...edited.profile, experience: { target_role: "Synthetic changed search target", target_locations: "Valencia" } } });
    const retry = await action(api, "preparation.retry", { run_id: run.runId, job_ids: [job.job_id] });
    const second = await roleCall(app, paragraphs, savedRetryRole);
    expect(second.roleScope).toEqual(first.roleScope);
    expect(second.description).toBe(first.description);
    await publishMatch(app, second.call, second.lastRef, library);
    await completed(api, retry.runId);
    expect(await readOnlyJob(api)).toMatchObject({ job_id: job.job_id, revision: job.revision, source_hash: job.source_hash, hidden: false });
    expect(await json(api, "get", `/v1/jobs/${job.job_id}/fit`)).toMatchObject({ current: true, score: { score: 10 } });
    const receipts = await app.requirementsExtractionReceipts();
    expect(receipts).toHaveLength(2);
    expect(receipts).toEqual(expect.arrayContaining(initialReceipts));
    const accepted = receipts.find(receipt => receipt.receiptId !== initialReceipts[0]!.receiptId)!;
    expect(await json(api, "get", rolePath)).toMatchObject({ decision: { verdict: "match", receipt_id: accepted.receiptId,
      target_scope_fingerprint: first.roleScope.scope_fingerprint } });
    expect(operations(app)).toEqual(["requirements.extract", "requirements.extract", "requirements.match_catalog", "fit.qualification-batch"]);
    expect(app.external.calls.filter(call => call.path.startsWith("/jobstreaming/linkedin/"))).toHaveLength(2);
  });
}

for (const { hideOwner, restored } of [
  { hideOwner: "search", restored: false },
  { hideOwner: "operator", restored: false },
  { hideOwner: "search", restored: true },
  { hideOwner: "operator", restored: true },
]) {
  const subject = restored ? "restored" : "saved";
  test(`Search role visibility respects a ${hideOwner} hide when another search matches the ${subject} posting`, async ({ api, app }) => {
    const { library } = await setup(api);
    const paragraphs = [preface, duty];
    const original = await admit(api, app, "linkedin", paragraphs, { searchQuery: savedRole, prepareResumes: false });
    const excluded = await roleCall(app, paragraphs, savedRole);
    const before = await readOnlyJob(api);
    excluded.call.reply(searchRoleExtraction(excluded.call, {}, { verdict: "mismatch", posting_evidence_refs: [excluded.lastRef] }));
    await completed(api, original.runId);
    expect(await readOnlyJob(api, "hidden")).toMatchObject({ job_id: before.job_id, hidden: true });
    if (hideOwner === "operator") {
      expect(await json(api, "post", `/v1/jobs/${before.job_id}/hide`, {})).toMatchObject({ jobIds: [before.job_id], affected: 1 });
    }

    if (restored) {
      const path = `/v1/jobs/${before.job_id}`;
      await json(api, "post", `${path}/delete`, {});
      expect(await json(api, "get", "/v1/jobs?status=deleted&include_hidden=true")).toMatchObject({
        jobs: [{ job_id: before.job_id, deleted: true, hidden: true }],
      });
      await json(api, "post", `${path}/restore`, {});
      expect(await readOnlyJob(api, "hidden")).toMatchObject({
        job_id: before.job_id, revision: before.revision, source_hash: before.source_hash, deleted: false, hidden: true,
      });
    }

    const next = await action(api, "discovery.search", { queries: [savedRetryRole], locations, boards: ["linkedin"],
      hoursOld: 0, resultsPerSite: 1, newJobLimit: 1, prepareResumes: false });
    const listing = await app.external.next({ match: call => call.path.startsWith(linkedinListing) });
    expect(new URL(listing.path, "http://localhost").searchParams.get("keywords")).toBe(savedRetryRole);
    listing.raw(linkedinLocatedCard(linkedinPostingId, locations[0]!, title));
    const matched = await roleCall(app, paragraphs, savedRetryRole);
    expect(matched.roleScope.scope_fingerprint).not.toBe(excluded.roleScope.scope_fingerprint);
    expect(matched.description).toBe(excluded.description);
    await publishMatch(app, matched.call, matched.lastRef, library);
    expect((await completed(api, next.runId)).result).toMatchObject({ newJobs: 0, preparation: { assessedJobs: 1, failedJobs: 0 } });
    const readRole = (runId: string) => json(api, "get", `/v1/discovery/runs/${runId}/jobs/${before.job_id}/role-target`);
    expect(await readRole(original.runId)).toMatchObject({ decision: { verdict: "mismatch", target_scope_fingerprint: excluded.roleScope.scope_fingerprint } });
    expect(await readRole(next.runId)).toMatchObject({ decision: { verdict: "match", target_scope_fingerprint: matched.roleScope.scope_fingerprint } });
    const hidden = hideOwner === "operator";
    expect(await readOnlyJob(api, hidden ? "hidden" : "active")).toMatchObject({ job_id: before.job_id, revision: before.revision,
      source_hash: before.source_hash, hidden, deleted: false });
    expect(operations(app)).toEqual(["requirements.extract", "requirements.extract", "requirements.match_catalog", "fit.qualification-batch"]);
  });
}
