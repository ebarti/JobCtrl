import { action, completed, expect, json, modelCall, test } from "../harness/fixtures.js";
import { createBaseline } from "./core-data.js";
import { indeedPage } from "./indeed-data.js";
import { qualificationBatchDecision } from "./qualification-data.js";
import { authoredTypedExtraction, qualifiedCatalogMatching } from "./requirements-data.js";

test.use({ sourceRevision: "be1085c42a6b477eb632fc7b9677341d7eeb6bd2" });

test("Search recovers a refused priority heading from its original posting receipt and reaches Fit", async ({ api, app }) => {
  await createBaseline(api);
  const heading = "Required competencies";
  const duty = "Design procurement audits.";
  const search = async (query: string) => {
    const run = await action(api, "discovery.search", { boards: ["indeed"], queries: [query], locations: ["Madrid"],
      newJobLimit: 1, resultsPerSite: 1, hoursOld: 0 });
    const board = await app.external.next({ match: row => row.path === "/jobstreaming/indeed" });
    const page = indeedPage({ jobs: [{ job_key: "priority-heading", title: "Synthetic auditor",
      company: "Synthetic audit group", location: "Madrid" }], cursor: null, complete: true });
    page.data.jobSearch.results[0]!.job.description.html = `<p>${heading}</p><p>${duty}</p>`;
    board.respond(page);
    return run;
  };
  const prior = await search("Synthetic auditor");
  const extract = await modelCall(app, "requirements.extract");
  const choice = authoredTypedExtraction(extract, { requirements: [{ text: duty, localId: "audits",
    priority: "must_have", priorityText: heading }] });
  const item = choice.requirements[0]!;
  const priorityRefs = item.priority_evidence_refs!;
  item.evidence_refs = item.evidence_refs.filter(id => !priorityRefs.includes(id));
  expect(priorityRefs).toHaveLength(1);
  expect(item.evidence_refs).toHaveLength(1);
  extract.reply(choice);
  const historical = await completed(api, prior.runId);
  const [job] = (await json<{ jobs: { job_id: string; revision: number }[] }>(api, "get", "/v1/jobs")).jobs;
  const path = `/v1/jobs/${job!.job_id}/requirements`;
  expect(historical.result).toMatchObject({ preparation: { assessedJobs: 0, failedJobs: 1,
    failures: [{ jobId: job!.job_id, stage: "requirements" }] } });
  expect(await json(api, "get", path)).toBeNull();
  const [receipt] = await app.requirementsExtractionReceipts();
  expect(receipt).toMatchObject({ status: "succeeded", receiptId: expect.any(String) });
  expect(await json(api, "get", path + "/attempts/latest")).toMatchObject({
    state: "blocked", failure_code: "foreign_or_duplicate_evidence_id", failure_details: { receiptId: receipt!.receiptId },
  });

  await app.upgradeSource();
  const current = await search("Synthetic procurement auditor");
  const matching = await modelCall(app, "requirements.match_catalog");
  expect(matching.body["context"]).toMatchObject({ incoming: [{ local_id: "audits", evidence_refs: item.evidence_refs }] });
  matching.reply(qualifiedCatalogMatching(matching, { audits: { verdict: "new" } }));
  const fit = await modelCall(app, "fit.qualification-batch");
  fit.reply(qualificationBatchDecision(fit, () => ({kind: "missing"})));
  expect((await completed(api, current.runId)).result).toMatchObject({ newJobs: 0, preparation: { assessedJobs: 1, failedJobs: 0 } });
  expect(await app.requirementsExtractionReceipts()).toEqual([receipt]);
  const snapshot = await json<{revision: number; posting_revision: number; requirements: unknown[]; quotes: unknown[]}>(api, "get", path);
  expect(snapshot).toMatchObject({ extraction_provenance: {receipt_id: receipt!.receiptId},
    requirements: [{ priority: "must_have", evidence_refs: item.evidence_refs, priority_evidence_refs: priorityRefs,
      spans: [{quote: duty}] }] });
  expect(snapshot.quotes).toEqual(expect.arrayContaining([
    expect.objectContaining({ evidence_id: item.evidence_refs[0], quote: duty, job_id: job!.job_id }),
    expect.objectContaining({ evidence_id: priorityRefs[0], quote: heading, job_id: job!.job_id }),
  ]));
  const fitPath = `/v1/jobs/${job!.job_id}/fit`;
  expect(await json(api, "get", fitPath)).toMatchObject({ current: true, score: { core_status: "unmet" } });
  for (const invalid of [["outside-current-posting"], [...priorityRefs, ...priorityRefs]]) {
    const pending = api.post(path, { data: { expected_revision: snapshot.revision,
      expected_posting_revision: snapshot.posting_revision, force: true } });
    const forced = await modelCall(app, "requirements.extract");
    forced.reply({ ...choice, requirements: [{ ...item, priority_evidence_refs: invalid }] });
    const refused = await pending;
    expect(refused.status(), await refused.text()).toBe(422);
    expect(await refused.json()).toMatchObject({ error: { code: "foreign_or_duplicate_evidence_id", details: { receiptId: expect.any(String) } } });
    expect(await json(api, "get", path)).toMatchObject({ revision: snapshot.revision, requirements: snapshot.requirements, quotes: snapshot.quotes });
  }
  expect(await json(api, "get", `/v1/action-runs/${prior.runId}`)).toEqual(historical);
});
