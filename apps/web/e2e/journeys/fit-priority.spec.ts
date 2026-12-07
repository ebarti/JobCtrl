import { completed, expect, json, modelCall, test } from "../harness/fixtures.js";
import { baseline, createBaseline } from "./core-data.js";
import { qualificationBatchDecision, qualificationBindings, type QualificationChoice } from "./qualification-data.js";
import { refreshPayload, startRefresh, type PendingRefresh } from "./fit-data.js";
import { typedExtraction } from "./requirements-data.js";
import { acceptReuseRequirements, captureReusePosting } from "./reuse-data.js";

type Language = "English" | "French" | "Spanish" | "German";
type Priority = "must_have" | "nice_to_have" | "unspecified";

test("Fit weights unstated requirements equally with mandatory ones and drafts at the displayed cutoff", async ({api, app, page}, testInfo) => {
  const profile = structuredClone(baseline);
  profile.resume.language_entries = [
    { id: "english", language: "English", proficiency: "Fluent" },
    { id: "french", language: "French", proficiency: "Fluent" },
  ];
  await createBaseline(api, profile);
  const { sources } = await json<{sources:{source_id:string;path?:string[];text:string}[]}>(api, "get", "/v1/profile/sources");
  const sourceFor = (language: string) => "evidence:" + sources.find(s => s.path?.[1] === "language_entries" && s.text.includes(language))!.source_id;
  async function extract(slug: string, items: [Language, Priority][]) {
    const languages = items.map(([language, priority]) => ({
      language, proficiency: "Fluent", priority, text: priority === "unspecified" ? `Communicate in fluent ${language}.` : `${priority === "must_have" ? "Required" : "Preferred"}: fluent ${language}.`,
    }));
    const job = await captureReusePosting(api, slug, languages.map(x => x.text).join("\n"));
    const pending = api.post(`/v1/jobs/${job.job_id}/requirements`, { data: { expected_revision: 0, expected_posting_revision: job.revision } });
    const call = await modelCall(app, "requirements.extract");
    call.reply(typedExtraction(call, { languages }));
    const response = await pending;
    expect(response.status(), await response.text()).toBe(200);
    const snapshot = await response.json() as {languages:{language:Language;requirement_id:string}[]};
    return {jobId: job.job_id, path: `/v1/jobs/${job.job_id}/fit`, names: new Map(snapshot.languages.map(x => [x.requirement_id, x.language]))};
  }
  const input = {expected_revision: 0, prepare_wording: false, prepare_coverage: false};
  const first = await extract("priority-first", [["English", "must_have"], ["French", "nice_to_have"], ["Spanish", "nice_to_have"]]);
  const assess = api.post(first.path + "/assess", {data: input});
  const firstCall = await modelCall(app, "fit.qualification-batch");
  const evidence: Record<Language, QualificationChoice> = {
    English: { evidenceSourceIds: [sourceFor("English")] }, French: { strength: "strong", evidenceSourceIds: [sourceFor("French")] },
    Spanish: { kind: "missing" }, German: { kind: "not_assessed" },
  };
  firstCall.reply(qualificationBatchDecision(firstCall, row => evidence[first.names.get(row.requirement_id)!]));
  const accepted = await assess;
  expect(accepted.status(), await accepted.text()).toBe(200);
  expect(await accepted.json()).toMatchObject({current: true, score: {score: 9, score_range: {low: 9, high: 9}, core_status: "met",
    assessments: [{contribution: {max_points: 1, awarded_points: 1}}, {contribution: {max_points: 0.25, awarded_points: 0.25}},
      {contribution: {max_points: 0.25, awarded_points: 0}}]}});

  const changed = await extract("priority-second", [["Spanish", "must_have"], ["English", "nice_to_have"], ["French", "nice_to_have"]]);
  const calls = app.external.calls.length;
  const peer = await json(api, "post", changed.path + "/assess", input);
  expect(peer).toMatchObject({current: true, reuse: {reused_qualifications: 3, assessed_qualifications: 0},
    score: {score: 4, score_range: {low: 4, high: 4}, core_status: "unmet"}, selection: {status: "below_threshold"}});
  expect(app.external.calls).toHaveLength(calls);

  const atCutoff = await extract("full-weight-at-cutoff", [["English", "unspecified"], ["French", "unspecified"], ["Spanish", "must_have"]]);
  expect(await json(api, "post", atCutoff.path + "/assess", input)).toMatchObject({
    score: {score: 7, core_status: "unmet", score_range: {low: 7, high: 7}, summary: {unknown_count: 0,
      priority_counts: {must_have: 1, unspecified: 2, nice_to_have: 0}}},
    selection: {status: "eligible", min_fit_score: 7, ready_for_materials: true},
    reuse: {reused_qualifications: 3, assessed_qualifications: 0},
  });
  const preferences = await extract("only-preferred", [["English", "nice_to_have"], ["Spanish", "nice_to_have"]]);
  expect(await json(api, "post", preferences.path + "/assess", input)).toMatchObject({
    score: {score: 6, core_status: "unestablished", score_range: {low: 6, high: 6}}, selection: {status: "below_threshold"},
  });

  const partial = await extract("priority-range", [["English", "must_have"], ["German", "nice_to_have"]]);
  const assessing = api.post(partial.path + "/assess", {data: input});
  const missing = await modelCall(app, "fit.qualification-batch");
  expect(qualificationBindings(missing).map(row => partial.names.get(row.requirement_id))).toEqual(["German"]);
  missing.reply(qualificationBatchDecision(missing, () => evidence.German));
  const result = await assessing;
  expect(result.status(), await result.text()).toBe(200);
  expect(await result.json()).toMatchObject({score: {score: 10, core_status: "met", score_range: {low: 7, high: 10}},
    selection: {status: "eligible", min_fit_score: 7, ready_for_materials: true}});
  const before = app.external.calls.length;
  const settings = await json<{revision:number}>(api, "get", "/v1/settings");
  await json(api, "patch", "/v1/settings", {expectedRevision: settings.revision, minFitScore: 8});
  expect(await json(api, "get", partial.path)).toMatchObject({current: true,
    selection: {status: "eligible", min_fit_score: 8, ready_for_materials: true}});
  await page.goto(`/jobs/${partial.jobId}`);
  const fit = page.getByRole("region", {name: "Person fit", exact: true});
  await expect(fit.getByText("7–10/10", {exact: true})).toBeVisible();
  await expect(fit.getByText("Résumé cutoff 8/10 · Meets the saved cutoff", {exact: true})).toBeVisible();
  const corrected = await json(api, "post", partial.path + "/correct", {
    expected_revision: 1, score: 9, rationale: "I reviewed the uncertain preference and accept a score of nine.",
  });
  expect(corrected).toMatchObject({score: {revision: 2, score: 9, computed_score: 10, score_range: {low: 7, high: 10}},
    selection: {status: "eligible", min_fit_score: 8, score_range: {low: 9, high: 9}}});
  expect(await json(api, "post", partial.path + "/assess", {...input, expected_revision: 2})).toMatchObject({
    score: {revision: 2, score: 9, origin: "manual"}, reuse: {score_reused: true, assessed_qualifications: 0},
  });
  expect(app.external.calls).toHaveLength(before);
  await page.reload();
  await expect(fit.getByText("Manual correction", {exact: true})).toBeVisible();
  await expect(fit.getByText(/Calculated score 10\/10.*I reviewed the uncertain preference/)).toBeVisible();
  await expect(fit.getByText("Résumé cutoff 8/10 · Meets the saved cutoff", {exact: true})).toBeVisible();
  await testInfo.attach("reviewed-fit-range", {contentType: "image/png", body: await fit.locator(".fit-score-summary").screenshot()});
});

test("Fit requirement corrections use the same qualified standard as the job score", async ({api, app}) => {
  await createBaseline(api);
  const items = [
    {localId: "recovery", text: "Design workflow recovery.", alternatives: [], conditionsForQualification: [], acceptsEquivalentExperience: false},
    {localId: "reliability", text: "Lead reliability engineering or equivalent incident command experience.",
      alternatives: ["Equivalent incident command experience"], conditionsForQualification: ["Lead the work"], acceptsEquivalentExperience: true},
    {localId: "console", text: "Operate the employer’s designated console.", alternatives: [], conditionsForQualification: [], acceptsEquivalentExperience: false},
  ];
  const job = await captureReusePosting(api, "qualified-correction", items.map(row => row.text).join("\n"));
  await acceptReuseRequirements(api, app, job, items, {recovery: {verdict: "new"}, reliability: {verdict: "new"}, console: {verdict: "uncertain"}});
  const scoring = api.post(`/v1/jobs/${job.job_id}/fit/assess`, {data: {expected_revision: 0, prepare_wording: false, prepare_coverage: false}});
  const batch = await modelCall(app, "fit.qualification-batch");
  batch.reply(qualificationBatchDecision(batch, () => ({kind: "missing"})));
  const response = await scoring;
  expect(response.status(), await response.text()).toBe(200);
  const {score} = await response.json() as {score:{assessments:{assessment_id:string;requirement_id:string;requirement_revision:number;
    fact_semantics_version:number;source_fingerprint:string;accepts_equivalent_experience:boolean;catalog_link_status:string}[]}};
  const linked = score.assessments.filter(row => row.catalog_link_status === "linked");
  const local = score.assessments.find(row => row.catalog_link_status === "unresolved")!;
  expect(linked.map(row => row.accepts_equivalent_experience).sort()).toEqual([false, true]);
  expect(local.assessment_id).toBeTruthy();
  const before = app.external.calls.length;
  for (const row of linked) {
    const saved = await json(api, "post", `/v1/fit/requirements/${encodeURIComponent(row.requirement_id)}/correct`, {
      expected_assessment_id: row.assessment_id, expected_fact_semantics_version: row.fact_semantics_version,
      requirement_revision: row.requirement_revision, kind: "not_assessed", strength: null, confidence: "low",
      rationale: "My available evidence leaves this requirement uncertain.", evidence_refs: [], achievement_ids: [],
      wording_support: "none", evidence_route: null,
    });
    expect(saved).toMatchObject({origin: "manual", correction_of: row.assessment_id,
      source_fingerprint: row.source_fingerprint, accepts_equivalent_experience: row.accepts_equivalent_experience});
  }
  const pending = await json<PendingRefresh>(api, "get", "/v1/fit/refresh/pending");
  const run = await startRefresh(api, {...refreshPayload(pending, [job.job_id]),
    prepare_coverage: false, prepare_wording: false}, "qualified-and-job-local-refresh");
  await completed(api, run.runId);
  const refreshed = await json<{current:boolean;score:{assessments:{assessment_id:string;catalog_link_status:string}[]}}>(api, "get", `/v1/jobs/${job.job_id}/fit`);
  expect(refreshed.current).toBe(true);
  expect(refreshed.score.assessments.find(row => row.catalog_link_status === "unresolved")?.assessment_id).toBe(local.assessment_id);
  expect(app.external.calls).toHaveLength(before);
});

test("Fit rebinds reordered degree subjects and separately qualifies a changed subject set", async ({api, app}) => {
  await createBaseline(api);
  async function capture(slug: string, subjects: string[]) {
    const text = `A degree in ${subjects.join(" or ")} is required.`;
    const job = await captureReusePosting(api, slug, text);
    const pending = api.post(`/v1/jobs/${job.job_id}/requirements`, {data: {expected_revision: 0, expected_posting_revision: job.revision}});
    const call = await modelCall(app, "requirements.extract");
    call.reply(typedExtraction(call, {education: [{text, qualification: "Degree", subjects, priority: "must_have"}]}));
    const accepted = await pending;
    expect(accepted.status(), await accepted.text()).toBe(200);
    return `/v1/jobs/${job.job_id}/fit/assess`;
  }
  const input = {expected_revision: 0, prepare_coverage: false, prepare_wording: false};
  const firstPath = await capture("first-degree-subject", ["Physics", "Mathematics"]);
  const first = api.post(firstPath, {data: input});
  const model = await modelCall(app, "fit.qualification-batch");
  model.reply(qualificationBatchDecision(model, () => ({kind: "missing"})));
  const accepted = await first;
  expect(accepted.status(), await accepted.text()).toBe(200);
  const {score} = await accepted.json() as {score:{assessments:{assessment_id:string;determination_id:string}[]}};
  const reversedPath = await capture("reordered-degree-subject", ["Mathematics", "Physics"]);
  const before = app.external.calls.length;
  expect(await json(api, "post", reversedPath, input)).toMatchObject({
    reuse: {reused_qualifications: 1, assessed_qualifications: 0},
    score: {assessments: [{origin: "revalidated", reused_direct_assessment_id: score.assessments[0]!.assessment_id,
      determination_id: score.assessments[0]!.determination_id, subjects: ["Mathematics", "Physics"]}]},
  });
  expect(app.external.calls).toHaveLength(before);
  const narrowerPath = await capture("narrower-degree-subject", ["Mathematics"]);
  const distinct = api.post(narrowerPath, {data: input});
  const next = await modelCall(app, "fit.qualification-batch");
  next.reply(qualificationBatchDecision(next, () => ({kind: "not_assessed"})));
  const result = await distinct;
  expect(result.status(), await result.text()).toBe(200);
  expect(await result.json()).toMatchObject({score: {score: null, score_range: {low: 1, high: 10}},
    selection: {status: "unscored", ready_for_materials: false}, reuse: {assessed_qualifications: 1, reused_qualifications: 0}});
});
