import { action, completed, expect, json, modelCall, test } from "../harness/fixtures.js";
import { baseline, createBaseline } from "./core-data.js";
import { posting, respondProducer } from "./preparation-cohort-data.js";
import { qualificationBindings } from "./qualification-data.js";
import { catalogContext, catalogMatching, catalogSource, EXTRACTION_PROMPT_VERSION, modelSources, REFRESH_NORMALIZATION_PROMPT_VERSION, typedExtraction } from "./requirements-data.js";
import { captureReusePosting } from "./reuse-data.js";
import { serveQualification } from "./search-assessment-data.js";

test("an unfinished optional preference leaves the supported Fit demands assessable", async ({ api, app }) => {
  const { library } = await createBaseline(api);
  const demand = "Inspect telemetry for early signs of equipment failure.";
  const fragment = "Familiarity with";
  const description = `Required:\n${demand}\n\nNice to have:\n${fragment}\n\nBenefits: Flexible working hours.`;
  const source = { ...posting(1), description };
  const job = await json<{ job_id: string; revision: number }>(api, "post", "/v1/jobs/capture", {
    url: source.url, title: source.title, company: source.company, description,
  });
  const run = await action(api, "preparation.run", { recipe: "assess", job_ids: [job.job_id], scope: "selected" });
  respondProducer(await modelCall(app, "jobs.role_analysis"), [source]);
  const extraction = await modelCall(app, "requirements.extract");
  expect(extraction.body["prompt_version"]).toBe(EXTRACTION_PROMPT_VERSION);
  expect(extraction.body["instructions"]).toContain("Omit an incomplete optional fragment with no independently assessable meaning.");
  expect(modelSources(extraction).map((item) => item.text)).toEqual([description]);
  extraction.reply(typedExtraction(extraction, { requirements: [{ localId: "telemetry", text: demand, category: "skill" }] }));
  const matching = await modelCall(app, "requirements.match_catalog");
  matching.reply(catalogMatching(matching, { telemetry: { verdict: "new" } }));
  await serveQualification(app, library);
  expect(await completed(api, run.runId)).toMatchObject({ status: "succeeded" });
  const fit = await json(api, "get", `/v1/jobs/${job.job_id}/fit`);
  expect(fit).toMatchObject({ current: true, score: { score: 10, assessments: [expect.any(Object)] } });
  const stored = await json(api, "get", `/v1/jobs/${job.job_id}`);
  expect(stored).toMatchObject({ revision: job.revision, description });
  expect(app.external.calls.filter((call) => call.body["operation"] === "requirements.extract")).toHaveLength(1);
});

test("catalog comparison retains the cited complete part of an unfinished optional preference", async ({ api, app }) => {
  const { library } = await createBaseline(api);
  const preference = "Experience operating regulated telemetry services";
  const fragment = " with distributed";
  const description = "Nice to have:\\n\\n" + preference + fragment + "\\n\\nHiring process: review the application.";
  const source = { ...posting(2), description };
  const job = await json<{ job_id: string; revision: number }>(api, "post", "/v1/jobs/capture", {
    url: source.url, title: source.title, company: source.company, description,
  });
  const refreshing = api.post("/v1/jobs/" + job.job_id + "/requirements", { data: {
    expected_posting_revision: job.revision, expected_revision: 0,
  } });
  const extraction = await modelCall(app, "requirements.extract");
  extraction.reply(typedExtraction(extraction, { requirements: [{ localId: "telemetry", text: preference,
    definition: "Operate regulated telemetry services.", sourceNote: "Nice to have." }] }));
  const matching = await modelCall(app, "requirements.match_catalog");
  expect(matching.body["prompt_version"]).toBe(REFRESH_NORMALIZATION_PROMPT_VERSION);
  expect(matching.body["instructions"]).toContain("normalize that demand at the exact supported scope");
  expect(matching.body["instructions"]).toContain("Keep needs_review for an incomplete mandatory qualification");
  const documents = modelSources(matching).map(source => catalogSource(matching, source.source_id));
  expect(documents.some(value => JSON.stringify(value).includes(preference + fragment))).toBe(true);
  const incoming = catalogContext(matching).incoming;
  expect(incoming).toHaveLength(1);
  matching.reply(catalogMatching(matching, { telemetry: { verdict: "new" } }));
  const accepted = await refreshing;
  expect(accepted.status(), await accepted.text()).toBe(200);
  const snapshot = await accepted.json();
  expect(snapshot.requirements).toHaveLength(1);
  expect(snapshot.requirements[0]).toMatchObject({
    normalized_demand: { definition: "Operate regulated telemetry services." },
    spans: [expect.objectContaining({ quote: description })],
  });
  const fitting = api.post("/v1/jobs/" + job.job_id + "/fit/assess", { data: {
    expected_revision: 0, prepare_wording: false, prepare_coverage: false,
  } });
  await serveQualification(app, library);
  const fit = await fitting;
  expect(fit.status(), await fit.text()).toBe(200);
  expect(await json(api, "get", "/v1/jobs/" + job.job_id + "/fit")).toMatchObject({ current: true, score: { score: 10 } });
});

test("catalog normalization keeps an excluded employment condition out of Fit while preserving the mixed source quote", async ({ api, app }) => {
  const name = "Warehouse lift control circuit diagnosis";
  const definition = "Diagnose control circuit faults in warehouse lifts.";
  const condition = "be available to travel on quarterly site visits";
  const quote = `You must diagnose control circuit faults in warehouse lifts and ${condition}.`;
  const authored = structuredClone(baseline);
  authored.resume.experience_entries[0]!.bullets[0] = "Diagnosed control circuit faults in warehouse lifts and documented test sequences.";
  const { library } = await createBaseline(api, authored);
  const job = await captureReusePosting(api, "mixed-employment-condition", quote);
  const path = `/v1/jobs/${job.job_id}`;

  const refreshing = api.post(`${path}/requirements`, { data: { expected_posting_revision: job.revision, expected_revision: 0 } });
  const extraction = await modelCall(app, "requirements.extract");
  expect(extraction.body["instructions"]).toContain("Exclude location, travel, work authorization");
  extraction.reply(typedExtraction(extraction, { requirements: [{ localId: "circuit", text: quote, category: "skill", name, definition }] }));
  const matching = await modelCall(app, "requirements.match_catalog");
  expect(matching.body["prompt_version"]).toBe(REFRESH_NORMALIZATION_PROMPT_VERSION);
  expect(matching.body["instructions"]).toContain("Apply the extraction scope exclusions when interpreting evidence");
  const context = catalogContext(matching);
  expect(context.occurrences).toHaveLength(1);
  expect(catalogSource(matching, context.occurrences[0]!.source_id)).toMatchObject({
    original: { category: "skill", name, definition, spans: [expect.objectContaining({ quote })] },
  });
  matching.reply(catalogMatching(matching, { circuit: { verdict: "new" } }));
  const published = await refreshing;
  expect(published.status(), await published.text()).toBe(200);
  const snapshot = await published.json();
  expect(snapshot.requirements).toMatchObject([{
    definition, spans: [expect.objectContaining({ quote })], canonical: { category: "skill", name, definition },
    normalized_demand: { definition, demand_fingerprint: expect.any(String) },
  }]);
  const [requirement] = snapshot.requirements;

  const fitting = api.post(`${path}/fit/assess`, { data: { expected_revision: 0, prepare_wording: false, prepare_coverage: false } });
  await serveQualification(app, library, { beforeQualification: async (call) => {
    const bindings = qualificationBindings(call);
    expect(bindings).toMatchObject([{
      requirement_id: requirement.requirement_id, demand_fingerprint: requirement.normalized_demand.demand_fingerprint, category: "skill",
    }]);
    const source = modelSources(call).find((row) => row.source_id === bindings[0]!.source_id)!;
    expect(source.text).toContain(definition);
    expect(source.text).not.toContain(condition);
  } });
  const assessed = await fitting;
  expect(assessed.status(), await assessed.text()).toBe(200);
  expect(await json(api, "get", `${path}/fit`)).toMatchObject({ current: true, score: { score: 10, assessments: [
    { requirement_id: requirement.requirement_id, kind: "matched", strength: "direct" },
  ] } });
});
