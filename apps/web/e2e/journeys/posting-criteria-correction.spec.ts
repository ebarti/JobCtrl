import { action, completed, expect, json, modelCall, test } from "../harness/fixtures.js";
import { createBaseline } from "./core-data.js";
import { indeedPage } from "./indeed-data.js";
import { qualificationBatchDecision } from "./qualification-data.js";
import { catalogMatching, modelSources, searchRoleExtraction, typedExtraction } from "./requirements-data.js";

test("Repeated Search preserves a source-bound occurrence correction and uses its corrected priority in Fit", async ({ api, app }) => {
  await createBaseline(api);
  const preference = "Mentoring was a preference in the previous role.";
  const mandatory = "This opening requires mentoring engineering managers.";
  const lang = "Portuguese is preferred.";
  const posting = { job_key: "criterion-correction", title: "Synthetic engineering manager", company: "Synthetic example",
    location: "Madrid", description: [preference, mandatory, lang].join("\n") };
  const search = async (query: string) => {
    const run = await action(api, "discovery.search", { queries: [query], locations: ["Madrid"], boards: ["indeed"],
      newJobLimit: 1, resultsPerSite: 1, hoursOld: 0 });
    const page = await app.external.next({ match: item => item.path === "/jobstreaming/indeed" });
    page.respond(indeedPage({ jobs: [posting], cursor: null, complete: true }));
    return run.runId;
  };
  const first = await search("Synthetic engineering manager");
  const extracting = await modelCall(app, "requirements.extract");
  const name = "Mentor engineering managers";
  const uncorrected = {
    requirements: [{ text: preference, localId: "mentoring", category: "skill" as const, name, definition: name, priority: "nice_to_have" as const }],
    languages: [{ text: lang, language: "Portuguese", priority: "nice_to_have" as const }],
  };
  extracting.reply(typedExtraction(extracting, uncorrected));
  const matching = await modelCall(app, "requirements.match_catalog");
  matching.reply(catalogMatching(matching, { mentoring: { verdict: "new" } }));
  const facts = await modelCall(app, "fit.qualification-batch");
  facts.reply(qualificationBatchDecision(facts, () => ({kind: "missing"})));
  const result = await completed(api, first);
  const [job] = (result.result as { newJobIds: string[] }).newJobIds;
  type Snapshot = { revision: number; posting_revision: number; extraction_determination_id: string; languages: unknown[];
    requirements: { occurrence_id: string; requirement_id: string; priority: string; priority_evidence_refs: string[];
      correction_determination_id: string }[];
    quotes: { evidence_id: string; quote: string; job_id: string }[]; correction_history: unknown[] };
  const route = `/v1/jobs/${job}/requirements`;
  const prior = await json<Snapshot>(api, "get", route);
  const original = prior.requirements[0]!;
  const request = await action(api, "requirements.correct_occurrences", { job_id: job, expected_revision: prior.revision,
    expected_posting_revision: prior.posting_revision, corrections: [{ occurrence_id: original.occurrence_id,
      reason: "Use the requirement in the current opening." }] });
  const correction = await modelCall(app, "requirements.correct_occurrences");
  const source = modelSources(correction)[0]!;
  expect(source.text).toBe(modelSources(extracting)[0]!.text);
  correction.reply({status: "complete", quotes: [{ source_id: source.source_id, evidence_id: "current", quote: mandatory }],
    requirements: [{ local_id: original.occurrence_id, category: "skill", name, definition: name, basis: "explicit", rationale: null,
      source_note: null, evidence_refs: ["current"], priority: "must_have", priority_evidence_refs: ["current"],
      alternatives: [], qualification_conditions: [], accepts_equivalent_experience: false }] });
  await completed(api, request.runId);
  const corrected = await json<Snapshot>(api, "get", route);
  expect(corrected.revision).toBe(prior.revision + 1);
  expect(corrected.extraction_determination_id).toBe(prior.extraction_determination_id);
  expect(corrected.correction_history).toHaveLength(1);
  expect(corrected.languages).toEqual(prior.languages);
  const amended = corrected.requirements[0]!;
  expect(amended).toMatchObject({ requirement_id: original.requirement_id, previous_occurrence_id: original.occurrence_id,
    priority: "must_have", correction_determination_id: expect.any(String) });
  expect(corrected.quotes.filter(row => amended.priority_evidence_refs.includes(row.evidence_id)))
    .toMatchObject([{ quote: mandatory, job_id: job }]);
  const before = app.external.calls.filter(row => row.path === "/model").length;
  const second = await search("Synthetic engineering leadership");
  const secondRole = await modelCall(app, "requirements.extract");
  secondRole.reply(searchRoleExtraction(secondRole, uncorrected, { verdict: "match" }));
  expect((await completed(api, second)).result).toMatchObject({ newJobs: 0, preparation: { assessedJobs: 1, failedJobs: 0 } });
  const reused = await json<Snapshot>(api, "get", route);
  expect(reused).toMatchObject({ revision: corrected.revision + 1,
    extraction_determination_id: corrected.extraction_determination_id, correction_history: corrected.correction_history,
    requirements: [{ requirement_id: original.requirement_id, previous_occurrence_id: amended.occurrence_id,
      priority: "must_have", correction_determination_id: amended.correction_determination_id }],
  });
  const [reusedOccurrence] = reused.requirements;
  expect(reused.quotes.filter(row => reusedOccurrence!.priority_evidence_refs.includes(row.evidence_id)))
    .toMatchObject([{ quote: mandatory, job_id: job }]);
  expect(await json(api, "get", `/v1/jobs/${job}/fit`)).toMatchObject({current: true, score: {core_status: "unmet"}});
  expect(app.external.calls.filter(row => row.path === "/model").slice(before).map(row => row.body.operation))
    .toEqual(["requirements.extract"]);

  const changed = await json<{revision: number; source_hash: string}>(api, "patch", `/v1/jobs/${job}`,
    {expectedRevision: reused.posting_revision, title: "Synthetic engineering manager, updated title"});
  const rebound = await json<Snapshot>(api, "post", route, {expected_posting_revision: changed.revision, expected_revision: reused.revision});
  expect(rebound).toMatchObject({revision: reused.revision + 1, posting_revision: changed.revision,
    posting_hash: changed.source_hash, correction_history: corrected.correction_history,
    requirements: [{priority: "must_have", correction_determination_id: amended.correction_determination_id,
      previous_occurrence_id: reusedOccurrence!.occurrence_id, posting_revision: changed.revision}],
    languages: [{priority: "nice_to_have", posting_revision: changed.revision}]});
  expect(rebound.quotes.filter(row => amended.priority_evidence_refs.includes(row.evidence_id)))
    .toMatchObject([{quote: mandatory, posting_revision: changed.revision, source_hash: changed.source_hash}]);
  expect(app.external.calls.filter(row => row.path === "/model").slice(before).map(row => row.body.operation))
    .toEqual(["requirements.extract"]);
});
