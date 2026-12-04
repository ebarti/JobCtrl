import { indeedPage } from "./indeed-data.js";
import { action, completed, expect, json, terminal, test } from "../harness/fixtures.js";
import { baseline, createBaseline } from "./core-data.js";
import { replyExplicitWorkLocation, replyRoleTarget, roleEvidenceSuffix, roleTargetStream, serveRoleTarget } from "./discovery-role-scope-data.js";
import { linkedinLocatedCard } from "./linkedin-data.js";
import { modelSources } from "./requirements-data.js";

test.use({ features: "profile,jobs,discovery" });

type Scope = { verdict: string; work_location?: string; work_location_citations?: { source_id: string; quote: string }[];
  targetPlanId: string; profileRevision: number; provenance: { receipt_id: string; lane: string } };
type Job = { job_id: string; revision: number; title: string; provenance: { roleTargetMatch?: Scope } };
type Review = { decision: Scope | null; jobId: string; postingRevision: number };

test("saved role targets require cited scope before a provider listing spends capacity and allow a source-bound review of saved jobs", async ({ api, app }) => {
  const { profile } = await createBaseline(api, { ...baseline, experience: { target_role: "Synthetic systems leadership", target_locations: "Madrid" } });
  const settings = await json<{ revision: number }>(api, "get", "/v1/discovery/settings");
  await json(api, "patch", "/v1/discovery/settings", { expectedRevision: settings.revision, boards: ["indeed"], hoursOld: 0, newJobLimit: 1 });
  const controls = { queries: [], locations: [], expectedProfileVersion: profile.profileVersion };
  const listing = (id: string) => ({ job_key: id, title: "Synthetic position " + id, company: "Synthetic Employer",
    description: "The synthetic responsibilities for " + id, location: "Madrid", url: "https://www.indeed.com/viewjob?jk=" + id });
  const search = await action(api, "discovery.search", controls);
  const board = await app.external.next();
  expect(board.path).toBe("/jobstreaming/indeed");
  board.respond(indeedPage({ jobs: [{ ...listing("listing-only"), description: "" }, listing("one"), listing("two"), listing("three")], cursor: null, complete: true }));
  await serveRoleTarget(app, "mismatch");
  await serveRoleTarget(app, "unknown");
  await serveRoleTarget(app, "match");
  const done = await completed(api, search.runId);
  expect(done.result).toMatchObject({ newJobs: 1, observedJobs: 1,
    roleTargetObservations: { posting_description_missing: 1, mismatch: 1, unknown: 1, match: 1 } });
  const { jobs } = await json<{ jobs: Job[] }>(api, "get", "/v1/jobs");
  expect(jobs.map((job) => job.title)).toEqual(["Synthetic position three"]);
  const job = jobs[0]!;
  expect(job.provenance.roleTargetMatch).toMatchObject({ verdict: "match", profileRevision: profile.profileVersion, provenance: { lane: "discovery" } });
  const status = await app.discoveryCheckpoint(search.runId);
  expect(status.receipts).toEqual({ accepted: 1, filtered: 3 });
  const path = `/v1/discovery/runs/${search.runId}/jobs/${job.job_id}/role-target`;
  const beforeReview = app.external.calls.length;
  const details = await json<Review>(api, "get", path);
  expect(details.decision?.provenance.receipt_id).toBe(job.provenance.roleTargetMatch?.provenance.receipt_id);
  const review = await json<Review>(api, "post", path, { expectedPostingRevision: job.revision });
  expect(review).toEqual(details);
  expect((await api.post(path, { data: { expectedPostingRevision: job.revision + 1 } })).status()).toBe(409);
  expect(app.external.calls).toHaveLength(beforeReview);

  const invalidResults = ["missing_field", "unknown_verdict", "foreign_source", "extra_field", "authored_quote", "title_only"] as const;
  for (const invalid of invalidResults) {
    const refused = await action(api, "discovery.search", controls);
    const secondBoard = await app.external.next();
    secondBoard.respond(indeedPage({ jobs: [listing("invalid-evidence")], cursor: null, complete: true }));
    await serveRoleTarget(app, "match", invalid);
    expect(await terminal(api, refused.runId)).toMatchObject({ status: "failed" });
  }
  const previous = await json<{ jobs: Job[] }>(api, "get", "/v1/jobs");
  expect(previous.jobs).toEqual(jobs);
  expect(await json<Review>(api, "get", path)).toEqual(review);

  // A later, revision-bound provider detail needs its own judgment. This
  // exercises the post-search path used for rows without a prior scope result.
  const changed = await json<Job>(api, "post", "/v1/jobs/capture", {
    ...listing("three"), source_id: "manual", captureId: "role-update",
    description: "The provider has published materially different responsibilities here.",
    expectedRevision: job.revision,
  });
  expect(changed.job_id).toEqual(job.job_id);
  expect(changed.revision).toBeGreaterThan(job.revision);
  expect((await json<Review>(api, "get", path)).decision).toBeNull();
  const pending = json<Review>(api, "post", path, { expectedPostingRevision: changed.revision });
  await serveRoleTarget(app, "mismatch");
  const updated = await pending;
  expect(updated).toMatchObject({ jobId: changed.job_id, postingRevision: changed.revision, decision: { verdict: "mismatch" } });
  expect((await json<Review>(api, "get", path)).decision).toEqual(updated.decision);
  expect((await json<{ jobs: Job[] }>(api, "get", "/v1/jobs")).jobs.map(({ job_id }) => job_id)).toEqual([job.job_id]);

  // Explicit one-run queries can deliberately explore a different target.
  const explicit = await action(api, "discovery.search", { queries: ["exploratory"], locations: ["Madrid"] });
  (await app.external.next()).respond(indeedPage({ jobs: [listing("exploratory")], cursor: null, complete: true }));
  expect((await completed(api, explicit.runId)).result).toMatchObject({ newJobs: 1 });
  expect(app.external.calls.filter((call) => call.body["operation"] === "discovery.role_target_match")).toHaveLength(4 + invalidResults.length);
});

test("the same saved role and posting honor the opposite external scope decision", async ({ api, app }) => {
  const { profile } = await createBaseline(api, { ...baseline, experience: { target_role: "Synthetic systems leadership", target_locations: "Madrid" } });
  const settings = await json<{ revision: number }>(api, "get", "/v1/discovery/settings");
  await json(api, "patch", "/v1/discovery/settings", { expectedRevision: settings.revision, boards: ["indeed"], hoursOld: 0, newJobLimit: 1 });
  const search = await action(api, "discovery.search", { queries: [], locations: [], expectedProfileVersion: profile.profileVersion });
  (await app.external.next()).respond(indeedPage({ jobs: [{ job_key: "three", title: "Synthetic position three", company: "Synthetic Employer",
    description: "The synthetic responsibilities for three", location: "Madrid", url: "https://www.indeed.com/viewjob?jk=three" }], cursor: null, complete: true }));
  await serveRoleTarget(app, "mismatch");
  expect((await completed(api, search.runId)).result).toMatchObject({ newJobs: 0, roleTargetObservations: { mismatch: 1 } });
  expect((await json<{ jobs: Job[] }>(api, "get", "/v1/jobs")).jobs).toEqual([]);
});

test("saved remote targets reject an office posting outside the allowed local locations", async ({ api, app }) => {
  const { profile } = await createBaseline(api, { ...baseline, experience: {
    target_role: "Synthetic systems engineer", target_locations: "Barcelona, Spain\nSpain", target_work_models: "hybrid, onsite\nremote",
  } });
  const settings = await json<{ revision: number }>(api, "get", "/v1/discovery/settings");
  await json(api, "patch", "/v1/discovery/settings", { expectedRevision: settings.revision, boards: ["linkedin"], hoursOld: 0, newJobLimit: 3 });
  const search = await action(api, "discovery.search", { queries: [], locations: [], expectedProfileVersion: profile.profileVersion });
  const listing = async (location: string, remote: boolean) => {
    const call = await app.external.next({ match: request => request.path.includes("seeMoreJobPostings/search"), timeout: 35_000 });
    const url = new URL(call.path, "http://localhost");
    expect(url.searchParams.get("location")).toEqual(location);
    expect(url.searchParams.get("f_WT")).toEqual(remote ? "2" : null);
    return call;
  };
  const remoteEvidence = "Workplace — fully remote from anywhere in Spain.";
  const locationChoice = async (id: number, detail: string, result: "local_match" | "remote_match" | "mismatch" | "unknown") => {
    const page = await app.external.next({ match: call => call.path === "/jobstreaming/linkedin/jobs/view/" + id, timeout: 35_000 });
    page.raw('<div class="show-more-less-html__markup"><p>' + detail + '</p></div>');
    const call = await roleTargetStream(app).external.next();
    expect(call.body["prompt_version"]).toBe("saved-role-and-work-location-v2" + roleEvidenceSuffix);
    const scope = modelSources(call).find(source => source.source_id === "target:work_locations")!;
    expect(JSON.parse(scope.text)).toEqual(expect.arrayContaining([
      { location: "Barcelona, Spain", remote_only: false }, { location: "Spain", remote_only: true },
    ]));
    if (id === 8994) {
      expect(modelSources(call)).toContainEqual({ source_id: "posting:description:passage-2", text: remoteEvidence });
      replyRoleTarget(call, "match", undefined, result, "posting:description:passage-2");
    } else {
      replyRoleTarget(call, "match", undefined, result);
    }
  };

  (await listing("Barcelona, Spain", false)).raw(linkedinLocatedCard(8991, "Barcelona, Spain"));
  await locationChoice(8991, "Design reliable software. Work in the Barcelona office.", "local_match");
  (await listing("Spain", true)).raw([8992, 8994, 8993].map(id => linkedinLocatedCard(id, "Madrid, Spain")).join(""));
  await locationChoice(8992, "Design reliable software. Attend the Madrid office three days per week.", "mismatch");
  await locationChoice(8994, "Design reliable software.</p><p>" + remoteEvidence, "remote_match");
  await locationChoice(8993, "Design reliable software. The office location is Madrid.", "unknown");

  expect((await completed(api, search.runId)).result).toMatchObject({ newJobs: 2,
    roleTargetObservations: { match: 2, mismatch: 1, unknown: 1 } });
  const { jobs } = await json<{ jobs: (Job & { source_native_id: string })[] }>(api, "get", "/v1/jobs");
  const decisions = jobs.map(job => job.provenance.roleTargetMatch).sort((a, b) => String(a?.work_location).localeCompare(String(b?.work_location)));
  expect(decisions).toMatchObject([{ verdict: "match", work_location: "local_match" }, { verdict: "match", work_location: "remote_match" }]);
  expect(decisions[1]?.provenance).toMatchObject({ prompt_version: "saved-role-and-work-location-v2" + roleEvidenceSuffix });
  expect(decisions[1]?.work_location_citations).toContainEqual(expect.objectContaining({
    source_id: "posting:description", quote: remoteEvidence,
  }));
  for (const job of jobs) {
    const review = await json<Review>(api, "get", "/v1/discovery/runs/" + search.runId + "/jobs/" + job.job_id + "/role-target");
    expect(review.decision).toEqual(job.provenance.roleTargetMatch);
  }
  expect(app.external.calls.filter(call => call.body?.["operation"] === "discovery.role_target_match")).toHaveLength(4);
});

test("explicit remote queries require source-bound work location before admitting a new job", async ({ api, app }) => {
  await createBaseline(api, { ...baseline, experience: {
    target_role: "Synthetic systems engineer", target_locations: "Barcelona, Spain\nSpain", target_work_models: "hybrid, onsite\nremote",
  } });
  const search = await action(api, "discovery.search", {
    queries: ["Synthetic security lead"], locations: [{ location: "Spain", remote: true }],
    boards: ["indeed"], hoursOld: 0, newJobLimit: 2,
  });
  const listing = (id: string, description: string) => ({ job_key: id, title: "Synthetic security lead " + id,
    company: "Synthetic Employer", description, location: "Seville, Spain", url: "https://www.indeed.com/viewjob?jk=" + id });
  const board = await app.external.next();
  expect(board.path).toBe("/jobstreaming/indeed");
  board.respond(indeedPage({ jobs: [
    listing("onsite", "Full-time attendance is mandatory at the Seville site."),
    listing("ambiguous", "The team is based in Seville."),
    listing("remote", "This role can be performed fully remotely from anywhere in Spain."),
  ], cursor: null, complete: true }));
  for (const workLocation of ["mismatch", "unknown", "remote_match"] as const) {
    const call = await roleTargetStream(app).external.next({ timeout: 10_000 });
    expect(call.body["prompt_version"]).toBe("explicit-work-location-v1" + roleEvidenceSuffix);
    const sources = modelSources(call);
    expect(sources.map((source) => source.source_id)).toEqual(expect.arrayContaining(["target:work_locations:1", "target:saved_work_locations:2", "posting:description"]));
    expect(sources.some((source) => source.source_id === "target:roles")).toBe(false);
    replyExplicitWorkLocation(call, workLocation, workLocation === "remote_match"
      ? ["target:work_locations:1", "target:saved_work_locations:2", "posting:description"] : []);
  }
  expect((await completed(api, search.runId)).result).toMatchObject({ newJobs: 1,
    roleTargetObservations: { match: 1, mismatch: 1, unknown: 1 } });
  const { jobs } = await json<{ jobs: Job[] }>(api, "get", "/v1/jobs");
  expect(jobs.map((job) => job.title)).toEqual(["Synthetic security lead remote"]);
  expect(jobs[0]?.provenance.roleTargetMatch).toMatchObject({ verdict: "match", work_location: "remote_match", provenance: { lane: "discovery" } });
  const review = await json<Review>(api, "get", `/v1/discovery/runs/${search.runId}/jobs/${jobs[0]!.job_id}/role-target`);
  expect(review.decision).toEqual(jobs[0]?.provenance.roleTargetMatch);
});


test("an exploratory local override honors saved location restrictions and preserves Barcelona office work", async ({ api, app }) => {
  await createBaseline(api, { ...baseline, experience: {
    target_role: "Synthetic engineer", target_locations: "Barcelona, Spain\nSpain", target_work_models: "hybrid, onsite\nremote",
  } });
  const controls = { queries: ["Synthetic security lead"], boards: ["indeed"], hoursOld: 0, newJobLimit: 2 };
  const listing = (city: string) => ({ job_key: city, title: "Synthetic security lead " + city, company: "Synthetic Employer",
    description: `Full-time attendance is mandatory in ${city}.`, location: `${city}, Spain`, url: `https://www.indeed.com/viewjob?jk=${city}` });

  const seville = await action(api, "discovery.search", { ...controls, locations: ["Seville, Spain"] });
  (await app.external.next()).respond(indeedPage({ jobs: [listing("Seville")], cursor: null, complete: true }));
  replyExplicitWorkLocation(await roleTargetStream(app).external.next(), "mismatch");
  expect((await completed(api, seville.runId)).result).toMatchObject({ newJobs: 0, roleTargetObservations: { mismatch: 1 } });

  const barcelona = await action(api, "discovery.search", { ...controls, locations: ["Barcelona, Spain"] });
  (await app.external.next()).respond(indeedPage({ jobs: [listing("Barcelona")], cursor: null, complete: true }));
  replyExplicitWorkLocation(await roleTargetStream(app).external.next(), "local_match",
    ["target:work_locations:1", "target:saved_work_locations:1", "posting:location"]);
  expect((await completed(api, barcelona.runId)).result).toMatchObject({ newJobs: 1, roleTargetObservations: { match: 1 } });
  const accepted = await json<{ jobs: Job[] }>(api, "get", "/v1/jobs");
  expect(accepted.jobs.map((job) => job.title)).toEqual(["Synthetic security lead Barcelona"]);

  const invalid = await action(api, "discovery.search", { ...controls, locations: [{ location: "Spain", remote: true }] });
  (await app.external.next()).respond(indeedPage({ jobs: [listing("Seville")], cursor: null, complete: true }));
  replyExplicitWorkLocation(await roleTargetStream(app).external.next(), "local_match",
    ["target:work_locations:1", "target:saved_work_locations:2", "posting:location"]);
  expect(await terminal(api, invalid.runId)).toMatchObject({ status: "failed" });
  expect(await json(api, "get", "/v1/jobs")).toEqual(accepted);
});

test("an explicit Remote LinkedIn search reuses the exact saved description and requests detail for new cards", async ({ api, app }) => {
  const detail = "This position is fully remote from anywhere in Spain.";
  const saved = await json<Job>(api, "post", "/v1/jobs/capture", {
    captureId: "remote-known-linkedin", source_id: "manual",
    url: "https://www.linkedin.com/jobs/view/8995", title: "Synthetic Systems Engineer",
    company: "Synthetic Board Company", location: "Spain", description: detail,
  });
  const search = await action(api, "discovery.search", { queries: ["Synthetic engineer"],
    locations: [{ location: "Spain", remote: true }], boards: ["linkedin"], hoursOld: 0, newJobLimit: 2 });
  const board = await app.external.next();
  expect(new URL(board.path, "http://localhost").searchParams.get("f_WT")).toBe("2");
  board.raw(linkedinLocatedCard(8995, "Seville, Spain") + linkedinLocatedCard(8996, "Seville, Spain"));
  const known = await roleTargetStream(app).external.next();
  expect(modelSources(known).find((source) => source.source_id === "posting:description")?.text).toBe(detail);
  replyExplicitWorkLocation(known, "remote_match", ["target:work_locations:1", "posting:description"]);
  const newDetail = await app.external.next({ match: (call) => call.path.includes("/jobs/view/"), timeout: 30_000 });
  expect(newDetail.path).toBe("/jobstreaming/linkedin/jobs/view/8996");
  newDetail.raw('<div class="show-more-less-html__markup"><p>Full-time attendance is mandatory in Seville.</p></div>');
  replyExplicitWorkLocation(await roleTargetStream(app).external.next(), "mismatch");
  expect((await completed(api, search.runId)).result).toMatchObject({ newJobs: 0, observedJobs: 1,
    jobIds: [saved.job_id], roleTargetObservations: { match: 1, mismatch: 1 } });
  expect(await json(api, "get", "/v1/jobs/" + saved.job_id)).toMatchObject({ revision: saved.revision });
  expect(await json<Review>(api, "get", `/v1/discovery/runs/${search.runId}/jobs/${saved.job_id}/role-target`)).toMatchObject({
    postingRevision: saved.revision, decision: { work_location: "remote_match" },
  });
  expect(app.external.calls.filter((call) => call.path.includes("/jobs/view/"))).toHaveLength(1);
});

test("explicit Remote accepts a verified saved location and refuses the same text from a board label", async ({ api, app }) => {
  const location = "Europe (Remote)";
  const description = "The role owns incident response, service recovery, and coordination across operating teams.";
  const listing = (id: string) => ({ job_key: id, title: "Synthetic security lead " + id, company: "Synthetic Employer",
    description, location, url: "https://www.indeed.com/viewjob?jk=" + id });
  const page = (...ids: string[]) => {
    const result = indeedPage({ jobs: ids.map(listing), cursor: null, complete: true });
    for (const { job } of result.data.jobSearch.results) job.location.countryCode = "";
    return result;
  };
  const original = await json<Job>(api, "post", "/v1/jobs/capture", {
    ...listing("verified-location"), location: "Europe", captureId: "verified-work-location-source",
  });
  const accepted = await json<Job>(api, "patch", `/v1/jobs/${original.job_id}`, { expectedRevision: original.revision, location });
  const controls = { queries: ["Synthetic security lead"], locations: [{ location: "Spain", remote: true }],
    boards: ["indeed"], hoursOld: 0, newJobLimit: 2 };
  const run = await action(api, "discovery.search", controls);
  (await app.external.next()).respond(page("verified-location", "board-label"));
  const verified = await roleTargetStream(app).external.next();
  expect(modelSources(verified)).toEqual(expect.arrayContaining([
    { source_id: "posting:description", text: description }, { source_id: "posting:accepted_work_location", text: location },
  ]));
  replyExplicitWorkLocation(verified, "remote_match", ["target:work_locations:1", "posting:accepted_work_location"]);
  const plain = await roleTargetStream(app).external.next();
  expect(modelSources(plain)).toContainEqual({ source_id: "posting:location", text: location });
  expect(modelSources(plain).some((source) => source.source_id === "posting:accepted_work_location")).toBe(false);
  replyExplicitWorkLocation(plain, "unknown");
  expect((await completed(api, run.runId)).result).toMatchObject({ newJobs: 0, observedJobs: 1,
    jobIds: [original.job_id], roleTargetObservations: { match: 1, unknown: 1 } });
  const review = await json<Review>(api, "get", `/v1/discovery/runs/${run.runId}/jobs/${original.job_id}/role-target`);
  expect(review).toMatchObject({ postingRevision: accepted.revision, decision: { work_location: "remote_match" } });

  const refused = await action(api, "discovery.search", controls);
  (await app.external.next()).respond(page("unsupported-board-label"));
  replyExplicitWorkLocation(await roleTargetStream(app).external.next(), "remote_match", ["target:work_locations:1", "posting:location"]);
  expect(await terminal(api, refused.runId)).toMatchObject({ status: "failed" });
  expect((await json<{ jobs: Job[] }>(api, "get", "/v1/jobs")).jobs).toMatchObject([{ job_id: accepted.job_id, revision: accepted.revision }]);
});
