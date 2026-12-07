import { action, completed, expect, json, test, type ApplicationStack } from "../harness/fixtures.js";
import { createBaseline } from "./core-data.js";
import { indeedPage } from "./indeed-data.js";
import { modelSources, searchRoleExtraction } from "./requirements-data.js";

const opening = (key: string) => ({
  job_key: key, title: `Synthetic opening ${key}`, company: "Synthetic board employer", location: "Madrid",
  description: `The employee reviews and maintains the ${key} service.`,
});

async function role(app: ApplicationStack, description: string, verdict: "match" | "mismatch" | "unknown") {
  const call = await app.external.next({ match: candidate => candidate.body["operation"] === "requirements.extract"
    && modelSources(candidate).some(source => source.text === description) });
  call.reply(searchRoleExtraction(call, {}, { verdict }));
}

test("Search refills an off-target slot from its saved page and cursor and preserves an earlier search's opening", async ({ api, app }) => {
  await createBaseline(api);
  const outA = opening("off-target-a"), outB = opening("off-target-b");
  const kept = opening("retained"), extra = opening("after-limit"), replacement = opening("replacement");
  const controls = { locations: ["Madrid"], boards: ["indeed"], hoursOld: 0, newJobLimit: 1, prepareResumes: false };
  const board = () => app.external.next({ match: call => call.path === "/jobstreaming/indeed" });
  const start = await action(api, "discovery.search", { ...controls, queries: ["Synthetic engineer"] });
  (await board()).respond(indeedPage({ jobs: [outA, outB], cursor: "refill-cursor", complete: false }));
  await role(app, outA.description, "mismatch");
  await role(app, outB.description, "mismatch");
  const next = await board();
  expect(next.body["query"]).toContain('cursor: "refill-cursor"');
  next.respond(indeedPage({ jobs: [outA, kept, extra], cursor: null, complete: true }));
  await role(app, kept.description, "match");
  const result = (await completed(api, start.runId)).result as { newJobIds: string[] };
  expect(result).toMatchObject({ status: "completed", newJobs: 1, observedJobs: 3,
    roleTargetObservations: { match: 1, mismatch: 2 },
    postings: { received: 4, saved: 1, excluded: 2, beyond_limit: 1, pending: 0 } });
  const [keptId] = result.newJobIds;
  expect(result.newJobIds).toHaveLength(1);
  const checkpoint = await app.discoveryCheckpoint(start.runId);
  expect(checkpoint.receipts).toEqual({ accepted: 1, off_target: 2 });
  expect(new Set(checkpoint.adapters[0]!.acknowledgedKeys).size).toBe(4);
  expect(checkpoint.units[0]!.status).toBe("budget_exhausted");
  const active = () => json<{ jobs: { job_id: string; hidden: boolean }[] }>(api, "get", "/v1/jobs");
  expect((await active()).jobs.map(j => j.job_id)).toEqual([keptId]);
  const requirements = () => json<Record<string, unknown>>(api, "get", `/v1/jobs/${keptId}/requirements`);
  const { latest_attempt: firstAttempt, ...firstAccepted } = await requirements();

  const another = await action(api, "discovery.search", { ...controls, queries: ["Synthetic editor"] });
  (await board()).respond(indeedPage({ jobs: [kept, replacement], cursor: null, complete: true }));
  await Promise.all([role(app, kept.description, "mismatch"), role(app, replacement.description, "match")]);
  const later = (await completed(api, another.runId)).result as { newJobIds: string[] };
  expect(later).toMatchObject({ status: "completed", newJobs: 1, observedJobs: 2,
    roleTargetObservations: { match: 1, mismatch: 1 }, postings: { saved: 1, excluded: 1 } });
  expect(later.newJobIds).toHaveLength(1);
  expect(later.newJobIds).not.toContain(keptId);
  expect(new Set((await active()).jobs.map(job => job.job_id))).toEqual(new Set([keptId, ...later.newJobIds]));
  const { latest_attempt: latestAttempt, ...stillAccepted } = await requirements();
  expect(stillAccepted).toEqual(firstAccepted);
  expect(latestAttempt).not.toEqual(firstAttempt);
  const scoped = await json<{ decision: { receipt_id: string } }>(api, "get",
    `/v1/discovery/runs/${another.runId}/jobs/${keptId}/role-target`);
  expect(latestAttempt).toMatchObject({ failure_details: { outcome: "off_target", receiptId: scoped.decision.receipt_id } });
  expect(app.external.calls.filter(call => call.body["operation"] === "requirements.extract")).toHaveLength(5);
});

test("an explicit Search retry binds the edited posting before its new Requirements role decision", async ({ api, app }) => {
  await createBaseline(api);
  const first = opening("role-edited");
  const original = await action(api, "discovery.search", { locations: ["Madrid"], queries: ["Synthetic engineer"],
    boards: ["indeed"], hoursOld: 0, newJobLimit: 1, prepareResumes: false });
  const page = await app.external.next({ match: call => call.path === "/jobstreaming/indeed" });
  page.respond(indeedPage({ jobs: [first], cursor: null, complete: true }));
  await role(app, first.description, "unknown");
  const sealed = (await completed(api, original.runId)).result as { newJobIds: string[] };
  expect(sealed).toMatchObject({ newJobs: 1, preparation: { failedJobs: 1, failures: [
    expect.objectContaining({ stage: "requirements", code: "requirements_search_role_undetermined" }),
  ] } });
  const [job] = sealed.newJobIds;
  const path = `/v1/jobs/${job}`;
  const lookup = `/v1/discovery/runs/${original.runId}/jobs/${job}/role-target`;
  const prior = await json<{ revision: number }>(api, "get", path);
  const description = "The employee maintains transaction processing and operates the service.";
  const edited = await json<{ revision: number; source_hash: string }>(api, "patch", path,
    { expectedRevision: prior.revision, description });
  expect(edited.revision).toBeGreaterThan(prior.revision);
  expect(await json(api, "get", lookup)).toMatchObject({ decision: null, postingRevision: edited.revision });
  const retry = await action(api, "preparation.retry", { run_id: original.runId, job_ids: [job] });
  await role(app, description, "match");
  await completed(api, retry.runId);
  const accepted = await json<{ extraction_determination_id: string }>(api, "get", path + "/requirements");
  expect(accepted).toMatchObject({ posting_revision: edited.revision, posting_hash: edited.source_hash });
  expect(await json(api, "get", lookup)).toMatchObject({ postingRevision: edited.revision, sourceHash: edited.source_hash,
    decision: { verdict: "match", receipt_id: accepted.extraction_determination_id } });
  expect((await completed(api, original.runId)).result).toEqual(sealed);
  expect(app.external.calls.filter(call => call.body["operation"] === "requirements.extract")).toHaveLength(2);
  expect(app.external.calls.filter(call => call.path === "/jobstreaming/indeed")).toHaveLength(1);
});

test("two exhausted queries seeing the same off-target opening release only one slot", async ({ api, app }) => {
  await createBaseline(api);
  const queries = ["Synthetic engineer", "Synthetic architect"];
  const run = await action(api, "discovery.search", { locations: ["Madrid"], queries, boards: ["indeed"],
    hoursOld: 0, newJobLimit: 1, prepareResumes: false });
  const item = opening("same-off-target");
  const board = () => app.external.next({ match: call => call.path === "/jobstreaming/indeed" });
  const first = await board();
  first.respond(indeedPage({ jobs: [item], cursor: null, complete: true }));
  await role(app, item.description, "mismatch");
  const second = await board();
  for (const query of queries) {
    expect([first, second].filter(call => String(call.body["query"]).includes(`what: "${query}"`))).toHaveLength(1);
  }
  second.respond(indeedPage({ jobs: [item], cursor: null, complete: true }));
  expect((await completed(api, run.runId)).result).toMatchObject({
    newJobs: 0, observedJobs: 2, newJobIds: [], jobIds: [], postings: { received: 2, excluded: 2, saved: 0, beyond_limit: 0 },
  });
  const after = await app.discoveryCheckpoint(run.runId);
  expect(after.receipts).toEqual({ off_target: 2 });
  expect(after.receiptKeys.filter(receipt => receipt.isNew)).toHaveLength(1);
  expect(after.units.map(unit => unit.status)).toEqual(["completed", "completed"]);
  expect(app.external.calls.filter(call => call.body["operation"] === "requirements.extract")).toHaveLength(1);
});
