import { action, completed, expect, json, test } from "../harness/fixtures.js";
import { baseline, createBaseline } from "./core-data.js";
import { replyRoleTarget, roleTargetStream } from "./discovery-role-scope-data.js";
import { serveTitleBatch } from "./linkedin-title-screen-data.js";
import { linkedinCard, linkedinLocatedCard } from "./linkedin-data.js";
import { modelSources } from "./requirements-data.js";

test.describe("Discovery with ZipRecruiter access", () => {
  test.use({ discoveryTransport: "jobstreaming-indeed-missing" });

  test("Discovery retains a long board excerpt without handing it to assessment", async ({ api, app, page }) => {
    await createBaseline(api);
    const { runId } = await action(api, "discovery.search", {
      queries: ["Synthetic engineer"], locations: ["Madrid"], boards: ["zip_recruiter"], hoursOld: 0, newJobLimit: 1,
    });
    const listing = await app.external.next({ match: call => call.path.includes("/jobs-app/jobs") });
    listing.respond({ continue: null, jobs: [{ listing_key: "synthetic-excerpt", name: "Synthetic Engineer",
      hiring_company: { name: "Synthetic Company" }, job_city: "Madrid", job_description: "Operate the synthetic data service. ".repeat(100),
    }] });
    const missingPage = await app.external.next({ match: call => call.path.startsWith("/jobstreaming/ziprecruiter/jobs/j?") });
    missingPage.raw("<main>No job detail here.</main>");
    expect((await completed(api, runId)).result).toMatchObject({
      newJobs: 0, observedJobs: 0, jobIds: [], postings: { received: 1, excluded: 1 },
      detailUnavailable: { posting_detail_unsupported: 1 },
    });
    expect(await json(api, "get", "/v1/jobs")).toMatchObject({ jobs: [] });
    expect((await app.discoveryCheckpoint(runId)).receipts).toEqual({ filtered: 1 });
    expect(app.external.calls.filter(call => call.path === "/model")).toHaveLength(0);
    await page.goto("/jobs");
    await page.getByText("Search details", { exact: true }).click();
    await expect(page.getByRole("region", { name: "Board coverage" }))
      .toContainText("The board does not identify a complete description for this listing");
  });
});

const intake = test.extend({ features: "profile,jobs,discovery" });
intake("Discovery reviews the revised full posting before saving any role verdict and processes its peer", async ({ api, app }) => {
  const { profile } = await createBaseline(api, { ...baseline, experience: { target_role: "Synthetic engineer", target_locations: "Madrid" } });
  const url = "https://www.linkedin.com/jobs/view/81932";
  const original = "Maintain the synthetic service. This position is fully remote.";
  const job = await json<{ job_id: string; revision: number }>(api, "post", "/v1/jobs/capture", {
    url, title: "Synthetic Systems Engineer", company: "Synthetic Board Company", description: original,
  });
  const { runId } = await action(api, "discovery.search", {
    queries: [], locations: [], expectedProfileVersion: profile.profileVersion,
    boards: ["linkedin"], hoursOld: 0, newJobLimit: 1,
  });
  const listing = await app.external.next({ match: call => call.path.includes("/seeMoreJobPostings/search") });
  listing.raw(linkedinCard(81932) + linkedinLocatedCard(81935, "Madrid", "Synthetic engineer"));
  await serveTitleBatch(app, "ambiguous");
  const pending = await roleTargetStream(app).external.next();
  expect(modelSources(pending)).toContainEqual({ source_id: "posting:description", text: original });
  const revised = "Maintain the synthetic service on site.";
  await json(api, "patch", `/v1/jobs/${job.job_id}`, { expectedRevision: job.revision, description: revised });
  replyRoleTarget(pending, "match");
  const review = await roleTargetStream(app).external.next();
  expect(modelSources(review)).toContainEqual({ source_id: "posting:description", text: revised });
  expect((await app.discoveryCheckpoint(runId)).receipts).toEqual({});
  replyRoleTarget(review, "mismatch");
  const detail = await app.external.next({ match: call => call.path.endsWith("/jobs/view/81935") });
  detail.raw("<div class='show-more-less-html__markup'><p>Maintain the independent synthetic system.</p></div>");
  expect((await completed(api, runId)).result).toMatchObject({
    newJobs: 1, observedJobs: 1, failures: [], roleTargetObservations: { match: 1, mismatch: 1 },
  });
  const checkpoint = await app.discoveryCheckpoint(runId);
  expect(checkpoint.receipts).toEqual({ filtered: 1, accepted: 1 });
  expect(checkpoint.receiptKeys.flatMap(row => row.roleCheck ? [row.roleCheck.verdict] : [])).toEqual(["mismatch"]);
  expect(await json(api, "get", `/v1/jobs/${job.job_id}`)).toMatchObject({ full_description: revised, revision: job.revision + 1 });
  expect(app.external.calls.filter(call => call.body?.["operation"] === "discovery.role_target_match")).toHaveLength(2);
  expect(app.external.calls.filter(call => call.path.includes("/jobs/view/")).map(call => call.path)).toEqual([detail.path]);
});

test.describe("source acquisition without optional preparation", () => {
  test.use({ features: "profile,jobs,discovery" });

  test("Discovery records a previously saved sighting after the new-job limit is filled", async ({ api, app }) => {
    await createBaseline(api);
    const known = await json<{ job_id: string; revision: number }>(api, "post", "/v1/jobs/capture", {
      url: "https://www.linkedin.com/jobs/view/81934", title: "Synthetic Systems Engineer", company: "Synthetic Board Company",
      description: "Maintain the audited synthetic system.",
    });
    const { runId } = await action(api, "discovery.search", {
      queries: ["Synthetic engineer"], locations: ["Madrid"], boards: ["linkedin"], hoursOld: 0, newJobLimit: 1,
    });
    const listing = await app.external.next({ match: call => call.path.includes("/seeMoreJobPostings/search") });
    listing.raw(linkedinCard(81933) + linkedinCard(81934));
    const detail = await app.external.next({ match: call => call.path.endsWith("/jobs/view/81933") });
    detail.raw("<div class='show-more-less-html__markup'><p>Maintain the synthetic index.</p></div>");
    expect((await completed(api, runId)).result).toMatchObject({
      newJobs: 1, observedJobs: 2, postings: { received: 2, saved: 1, duplicate: 1, beyond_limit: 0 },
    });
    const history = await json<{ observations: { run_id: string | null }[]; snapshots: unknown[] }>(api, "get", `/v1/jobs/${known.job_id}/snapshots`);
    expect(history.observations).toContainEqual(expect.objectContaining({ run_id: runId }));
    expect(history.snapshots).toHaveLength(1);
    expect(app.external.calls.filter(call => call.path.includes("/jobs/view/"))).toHaveLength(1);
  });
});
