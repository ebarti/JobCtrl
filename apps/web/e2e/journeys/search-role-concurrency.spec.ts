import { action, completed, expect, json, modelCall, test } from "../harness/fixtures.js";
import { createBaseline } from "./core-data.js";
import { indeedPage } from "./indeed-data.js";
import { qualificationBatchDecision } from "./qualification-data.js";
import { catalogMatching, modelSources, searchRoleExtraction, SEARCH_ROLE_EXTRACTION_PROMPT_VERSION } from "./requirements-data.js";

const posting = {
  job_key: "synthetic-concurrent-role", url: "https://www.indeed.com/viewjob?jk=synthetic-concurrent-role",
  title: "Synthetic Workflow Engineer", company: "Synthetic Employer", location: "Madrid",
  description: "Implement durable workflow recovery.",
};

type SearchRoleReview = {
  postingRevision: number;
  decision: { verdict: string; receipt_id: string; target_scope_fingerprint: string;
    target_citations: { source_id: string; quote: string }[] };
};

for (const scopes of ["identical", "different"] as const) {
  test(`concurrent Search role admission joins one canonical Requirements snapshot for ${scopes} scopes`, async ({ api, app }) => {
    await createBaseline(api);
    const settings = await json<{ revision: number; laneConcurrency: Record<string, number> }>(api, "get", "/v1/settings");
    await json(api, "patch", "/v1/settings", { expectedRevision: settings.revision, dailyBudgetUsd: 0,
      laneConcurrency: { ...settings.laneConcurrency, requirements: 4 } });

    async function sighting(query: string, resultsPerSite: number) {
      const run = await action(api, "discovery.search", { queries: [query], locations: ["Madrid"], boards: ["indeed"],
        newJobLimit: 1, resultsPerSite, hoursOld: 0, prepareResumes: false });
      const source = await app.external.next({ match: (call) => call.path === "/jobstreaming/indeed" });
      source.respond(indeedPage({ jobs: [posting], cursor: null, complete: true }));
      return run.runId;
    }
    async function requirementsStep(runId: string) {
      const run = await json<{ steps: { jobId: string; stage: string; status: string; result: { expectedRevision?: number; revision?: number } }[] }>(
        api, "get", `/v1/preparation/runs/${runId}`);
      return run.steps.find(step => step.stage === "requirements");
    }
    async function roleCall(query: string) {
      const call = await modelCall(app, "requirements.extract");
      expect(call.body["prompt_version"]).toBe(SEARCH_ROLE_EXTRACTION_PROMPT_VERSION);
      expect(modelSources(call)).toContainEqual({ source_id: "target:roles", text: query });
      return call;
    }

    const firstQuery = "Synthetic Workflow Engineer";
    const secondQuery = scopes === "identical" ? firstQuery : "Synthetic Reliability Engineer";
    const first = await sighting(firstQuery, 1);
    const firstRole = await roleCall(firstQuery);
    // The Search requests have separate admissions while the identical-role case
    // keeps every input to the model determination the same.
    const second = await sighting(secondQuery, 2);
    await expect.poll(() => requirementsStep(first)).toMatchObject({ status: "running", result: { expectedRevision: 0 } });
    await expect.poll(() => requirementsStep(second)).toMatchObject({ status: "running", result: { expectedRevision: 0 } });
    const jobId = (await requirementsStep(first))!.jobId;
    expect(await requirementsStep(second)).toMatchObject({ jobId });
    expect(await json(api, "get", `/v1/jobs/${jobId}/requirements`)).toBeNull();
    const secondRole = scopes === "different" ? await roleCall(secondQuery) : null;

    const criteria = { requirements: [{ localId: "recovery", text: posting.description }] };
    firstRole.reply(searchRoleExtraction(firstRole, criteria, { verdict: "match" }));
    secondRole?.reply(searchRoleExtraction(secondRole, criteria, { verdict: "match" }));
    const matching = await modelCall(app, "requirements.match_catalog");
    matching.reply(catalogMatching(matching, { recovery: { verdict: "new" } }));
    const fit = await modelCall(app, "fit.qualification-batch");
    fit.reply(qualificationBatchDecision(fit, () => ({ kind: "missing" })));

    for (const result of await Promise.all([completed(api, first), completed(api, second)])) {
      expect(result.result).toMatchObject({ preparation: { assessedJobs: 1, failedJobs: 0 } });
    }
    expect(await json(api, "get", `/v1/jobs/${jobId}/requirements`)).toMatchObject({ revision: 1 });
    expect(await json(api, "get", `/v1/jobs/${jobId}/fit`)).toMatchObject({ current: true, score: { revision: 1 } });
    const [a, b] = await Promise.all([first, second].map((runId) =>
      json<SearchRoleReview>(api, "get", `/v1/discovery/runs/${runId}/jobs/${jobId}/role-target`)));
    expect(a!.postingRevision).toBe(b!.postingRevision);
    for (const [result, query] of [[a, firstQuery], [b, secondQuery]] as const) {
      expect(result!.decision).toMatchObject({ verdict: "match", target_citations: [{ source_id: "target:roles", quote: query }] });
    }
    expect(a!.decision.receipt_id === b!.decision.receipt_id).toBe(scopes === "identical");
    expect(a!.decision.target_scope_fingerprint === b!.decision.target_scope_fingerprint).toBe(scopes === "identical");
    expect(app.external.calls.filter(call => call.path === "/model").map(call => call.body["operation"]).sort()).toEqual([
      "fit.qualification-batch", "requirements.extract", "requirements.match_catalog", ...(secondRole ? ["requirements.extract"] : []),
    ].sort());
  });
}
