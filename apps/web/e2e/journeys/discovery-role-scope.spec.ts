import { indeedPage } from "./indeed-data.js";
import { action, completed, expect, json, test } from "../harness/fixtures.js";
import { baseline, createBaseline } from "./core-data.js";
import { linkedinLocatedCard } from "./linkedin-data.js";

test.use({ features: "profile,jobs,discovery" });

type Scope = { verdict: string };
type Job = { job_id: string; revision: number; title: string; provenance: { roleTargetMatch?: Scope; titleScreen?: Scope } };
type Review = { decision: Scope | null; jobId: string; postingRevision: number };

test("Indeed saves complete postings from the requested role and leaves assessment to Requirements", async ({ api, app }) => {
  const { profile } = await createBaseline(api, { ...baseline, experience: { target_role: "Synthetic systems leadership", target_locations: "Madrid" } });
  const controls = { boards: ["indeed"], hoursOld: 0, newJobLimit: 3, locations: ["Madrid"] };
  const search = await action(api, "discovery.search", { ...controls, queries: [], expectedProfileVersion: profile.profileVersion });
  const listing = (id: string, title: string) => ({ job_key: id, title, company: "Synthetic Employer",
    description: "The complete synthetic responsibilities for " + id, location: "Madrid", url: "https://www.indeed.com/viewjob?jk=" + id });
  const listings = [listing("exact", "Synthetic systems leadership"), listing("ambiguous", "Team Lead"), listing("unrelated", "Kitchen Manager")];
  const board = await app.external.next();
  expect(board.path).toBe("/jobstreaming/indeed");
  expect(String(board.body.query)).toContain('what: "Synthetic systems leadership"');
  expect(String(board.body.query)).toContain('where: "Madrid"');
  board.respond(indeedPage({ jobs: listings, cursor: null, complete: true }));
  expect((await completed(api, search.runId)).result).toMatchObject({ newJobs: 3, observedJobs: 3 });
  const { jobs } = await json<{ jobs: Job[] }>(api, "get", "/v1/jobs");
  expect(jobs.map((job) => job.title).sort()).toEqual(listings.map((row) => row.title).sort());
  expect((await app.discoveryCheckpoint(search.runId)).receipts).toEqual({ accepted: 3 });
  for (const job of jobs) {
    expect(job.provenance.roleTargetMatch).toBeUndefined();
    expect(job.provenance.titleScreen).toBeUndefined();
    const path = `/v1/discovery/runs/${search.runId}/jobs/${job.job_id}/role-target`;
    const review = await json<Review>(api, "get", path);
    expect(review).toMatchObject({ decision: null, reason: "role_assessed_with_requirements", postingRevision: job.revision });
    expect(await json(api, "post", path, { expectedPostingRevision: job.revision })).toEqual(review);
    expect((await api.post(path, { data: { expectedPostingRevision: job.revision + 1 } })).status()).toBe(409);
  }
  const override = await action(api, "discovery.search", { ...controls, queries: ["Exploratory role"] });
  const next = await app.external.next();
  expect(String(next.body.query)).toContain('what: "Exploratory role"');
  next.respond(indeedPage({ jobs: [], cursor: null, complete: true }));
  await completed(api, override.runId);
  expect((await api.get(`/v1/discovery/runs/${override.runId}/jobs/${jobs[0]!.job_id}/role-target`)).status()).toBe(404);
  expect(app.external.calls.filter(row => row.path === "/model")).toEqual([]);
});

test("saved LinkedIn locations go to the board and a remote result with an office description is retained", async ({ api, app }) => {
  const { profile } = await createBaseline(api, { ...baseline, experience: {
    target_role: "Synthetic systems engineer", target_locations: "Barcelona, Spain\nSpain", target_work_models: "hybrid, onsite\nremote",
  } });
  const search = await action(api, "discovery.search", { queries: [], locations: [], boards: ["linkedin"], hoursOld: 0,
    newJobLimit: 3, expectedProfileVersion: profile.profileVersion });
  for (const [location, remote, id, label, description] of [
    ["Barcelona, Spain", false, 8991, "Barcelona, Spain", "Design software in the Barcelona office."],
    ["Spain", true, 8992, "Madrid, Spain", "Full-time attendance is mandatory in Madrid."],
  ] as const) {
    const listing = await app.external.next({ match: request => request.path.includes("seeMoreJobPostings/search"), timeout: 35_000 });
    const params = new URL(listing.path, "http://localhost").searchParams;
    expect(params.get("location")).toBe(location);
    expect(params.get("f_WT")).toBe(remote ? "2" : null);
    listing.raw(linkedinLocatedCard(id, label));
    const detail = await app.external.next({ match: call => call.path.includes("/jobs/view/") });
    expect(detail.path).toBe("/jobstreaming/linkedin/jobs/view/" + id);
    detail.raw('<div class="show-more-less-html__markup"><p>' + description + '</p></div>');
  }
  expect((await completed(api, search.runId)).result).toMatchObject({ newJobs: 2, postings: { saved: 2 } });
  const { jobs } = await json<{ jobs: (Job & { location: string; full_description: string })[] }>(api, "get", "/v1/jobs");
  expect(jobs).toHaveLength(2);
  expect(jobs).toContainEqual(expect.objectContaining({ location: "Madrid, Spain", full_description: "Full-time attendance is mandatory in Madrid." }));
  for (const job of jobs) {
    const review = await json<Review>(api, "get", "/v1/discovery/runs/" + search.runId + "/jobs/" + job.job_id + "/role-target");
    expect(review).toMatchObject({ decision: null, reason: "role_assessed_with_requirements" });
    expect(job.provenance.titleScreen).toBeUndefined();
    expect(await json(api, "post", "/v1/discovery/runs/" + search.runId + "/jobs/" + job.job_id + "/role-target",
      { expectedPostingRevision: job.revision })).toEqual(review);
  }
  expect(app.external.calls.filter(call => call.path === "/model")).toHaveLength(0);
});

test("Indeed receives the requested Remote filter without a subsequent location model check", async ({ api, app }) => {
  await createBaseline(api, { ...baseline, experience: {
    target_role: "Synthetic systems engineer", target_locations: "Barcelona, Spain\nSpain", target_work_models: "hybrid, onsite\nremote",
  } });
  const search = await action(api, "discovery.search", {
    queries: ["Synthetic security lead"], locations: [{ location: "Spain", remote: true }],
    boards: ["indeed"], hoursOld: 0, newJobLimit: 3,
  });
  const listing = (id: string, description: string) => ({ job_key: id, title: "Synthetic security lead " + id,
    company: "Synthetic Employer", description, location: "Seville, Spain", url: "https://www.indeed.com/viewjob?jk=" + id });
  const board = await app.external.next();
  expect(board.path).toBe("/jobstreaming/indeed");
  expect(String(board.body.query)).toContain('keys: ["DSQF7"]');
  expect(String(board.body.query)).toContain('where: "Spain"');
  board.respond(indeedPage({ jobs: [
    listing("onsite", "Full-time attendance is mandatory at the Seville site."),
    listing("ambiguous", "The team is based in Seville."),
    listing("remote", "This role can be performed fully remotely from anywhere in Spain."),
  ], cursor: null, complete: true }));
  expect((await completed(api, search.runId)).result).toMatchObject({ newJobs: 3 });
  const { jobs } = await json<{ jobs: Job[] }>(api, "get", "/v1/jobs");
  expect(jobs.map((job) => job.title).sort()).toEqual(["Synthetic security lead ambiguous", "Synthetic security lead onsite", "Synthetic security lead remote"]);
  expect(app.external.calls.filter(row => row.path === "/model")).toEqual([]);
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
  const newDetail = await app.external.next({ match: (call) => call.path.includes("/jobs/view/"), timeout: 30_000 });
  expect(newDetail.path).toBe("/jobstreaming/linkedin/jobs/view/8996");
  newDetail.raw('<div class="show-more-less-html__markup"><p>Full-time attendance is mandatory in Seville.</p></div>');
  expect((await completed(api, search.runId)).result).toMatchObject({ newJobs: 1, observedJobs: 2,
    jobIds: expect.arrayContaining([saved.job_id]) });
  expect(await json(api, "get", "/v1/jobs/" + saved.job_id)).toMatchObject({ revision: saved.revision, full_description: detail });
  const { jobs } = await json<{ jobs: { full_description: string }[] }>(api, "get", "/v1/jobs");
  expect(jobs).toContainEqual(expect.objectContaining({ full_description: "Full-time attendance is mandatory in Seville." }));
  expect(app.external.calls.filter(call => call.path === "/model")).toHaveLength(0);
  expect(app.external.calls.filter((call) => call.path.includes("/jobs/view/"))).toHaveLength(1);
});

test("Indeed remote results preserve the location of an already saved posting", async ({ api, app }) => {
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
  expect((await completed(api, run.runId)).result).toMatchObject({ newJobs: 1, observedJobs: 2,
    jobIds: expect.arrayContaining([original.job_id]) });
  expect(await json(api, "get", `/v1/jobs/${original.job_id}`)).toMatchObject({ revision: accepted.revision, location, full_description: description });
  const { jobs } = await json<{ jobs: Job[] }>(api, "get", "/v1/jobs");
  expect(jobs.map(job => job.title).sort()).toEqual(["Synthetic security lead board-label", "Synthetic security lead verified-location"]);
  expect(app.external.calls.filter(row => row.path === "/model")).toEqual([]);
});
