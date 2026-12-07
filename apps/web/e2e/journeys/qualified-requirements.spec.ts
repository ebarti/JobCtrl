import { action, expect, json, modelCall, terminal, test } from "../harness/fixtures.js";
import { authoredPartition } from "./consolidation-data.js";
import { authoredTypedExtraction, qualifiedCatalogMatching, typedExtraction } from "./requirements-data.js";

type Job = { job_id: string; revision: number; source_hash: string; source_id: string };
type Requirement = { requirement_id: string; job_id: string; source_id: string; source_hash: string;
  priority: string; spans: { quote: string; start: number; end: number }[]; equivalence_determination_ids: string[] };

test("distinct vacancies reuse source-bound qualified mappings and retain their own priority", async ({ api, app, page }, testInfo) => {
  const text = "Must have practical service recovery experience.";
  const capture = (id: string, description: string) => json<Job>(api, "post", "/v1/jobs/capture", {
    url: `https://example.com/vacancies/${id}`, title: "Operations Engineer", company: "Synthetic company", description,
  });
  const a = await capture("first", text);
  const b = await capture("second", text);
  expect(a.job_id).not.toBe(b.job_id);
  const refresh = (job: Job) => json<{ requirements: Requirement[]; local_requirements: Requirement[];
    extraction_determination_id: string }>(api, "post", `/v1/jobs/${job.job_id}/requirements`, {
    expected_posting_revision: job.revision, expected_revision: 0,
  });
  const first = refresh(a);
  const extraction = await modelCall(app, "requirements.extract");
  const second = refresh(b);
  const answer = authoredTypedExtraction(extraction, { requirements: [
    { localId: "recovery", text, name: "Service recovery", definition: "Perform service recovery." },
  ] });
  extraction.reply({ ...answer, requirements: answer.requirements.map(row => ({
    ...row, priority: "must_have", priority_evidence_refs: row.evidence_refs,
  })) });
  const match = await modelCall(app, "requirements.match_catalog");
  match.reply(qualifiedCatalogMatching(match, { recovery: { verdict: "new" } }));
  const [one, two] = await Promise.all([first, second]);
  expect(two.extraction_determination_id).toBe(one.extraction_determination_id);
  expect(two.requirements[0]!.equivalence_determination_ids).toEqual(one.requirements[0]!.equivalence_determination_ids);
  const canonical = one.requirements[0]!.requirement_id;
  for (const [result, job] of [[one, a], [two, b]] as const) {
    expect(result.requirements).toMatchObject([{ requirement_id: canonical, job_id: job.job_id,
      source_hash: job.source_hash, priority: "must_have", spans: [{ start: 0, end: text.length, quote: text }] }]);
  }
  expect(app.external.calls.map(call => call.body["operation"])).toEqual(["requirements.extract", "requirements.match_catalog"]);

  const preferred = "Prefer practical service recovery experience.";
  const c = await capture("third", preferred);
  const third = refresh(c);
  const changed = await modelCall(app, "requirements.extract");
  const newPriority = authoredTypedExtraction(changed, { requirements: [
    { localId: "new-extraction-id", text: preferred, name: "Service recovery", definition: "Perform service recovery." },
  ] });
  changed.reply({ ...newPriority, requirements: newPriority.requirements.map(row => ({
    ...row, priority: "nice_to_have", priority_evidence_refs: row.evidence_refs,
  })) });
  expect((await third).requirements).toMatchObject([{ requirement_id: canonical, job_id: c.job_id,
    priority: "nice_to_have", spans: [{ quote: preferred }] }]);
  expect(app.external.calls.filter(row => row.body["operation"] === "requirements.match_catalog")).toHaveLength(1);

  for (const [job, priority, quote, width] of [[a, "Must-have", text, 1360], [c, "Preferred", preferred, 390]] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/jobs/${job.job_id}`);
    await page.getByText("Posting, availability and requirement details", { exact: true }).click();
    const requirements = page.getByRole("region", { name: "Posting requirements", exact: true });
    const requirement = requirements.getByRole("listitem").filter({ has: page.getByText("Service recovery", { exact: true }) });
    await expect(requirement.getByText(`· Professional experience · ${priority}`, { exact: true })).toBeVisible();
    await requirement.getByText("Employer priority evidence", { exact: true }).click();
    await expect(requirement.locator("blockquote:visible")).toContainText(quote);
    await testInfo.attach(`posting-priority-${width}`, { contentType: "image/png", body: await requirement.screenshot() });
  }
});

test("concurrent new qualified catalog standards recheck a competing publication", async ({ api, app }) => {
  const save = (id: string, description: string) => json<Job>(api, "post", "/v1/jobs/capture", {
    url: `https://example.com/vacancies/${id}`, title: "Synthetic response role", company: "Synthetic employer", description,
  });
  const settings = await json<{ revision: number }>(api, "get", "/v1/settings");
  await json(api, "patch", "/v1/settings", { expectedRevision: settings.revision, dailyBudgetUsd: 0,
    laneConcurrency: { requirements: 2 } });
  const aText = "Restore the service after an outage.";
  const bText = "Recover service following an interruption.";
  const a = await save("race-a", aText);
  const b = await save("race-b", bText);
  const refresh = (job: Job) => json<{ requirements: Requirement[] }>(api, "post", `/v1/jobs/${job.job_id}/requirements`, {
    expected_posting_revision: job.revision, expected_revision: 0,
  });
  const first = refresh(a);
  const extractA = await modelCall(app, "requirements.extract");
  extractA.reply(typedExtraction(extractA, { requirements: [{ localId: "restore", text: aText }] }));
  const heldA = await modelCall(app, "requirements.match_catalog");
  const second = refresh(b);
  const extractB = await modelCall(app, "requirements.extract");
  extractB.reply(typedExtraction(extractB, { requirements: [{ localId: "recover", text: bText }] }));
  const heldB = await modelCall(app, "requirements.match_catalog");
  expect(heldA.body.context).toMatchObject({ candidates: [] });
  expect(heldB.body.context).toMatchObject({ candidates: [] });
  heldA.reply(qualifiedCatalogMatching(heldA, { restore: { verdict: "new" } }));
  const canonical = (await first).requirements[0]!.requirement_id;
  heldB.reply(qualifiedCatalogMatching(heldB, { recover: { verdict: "new" } }));
  const reconciled = await modelCall(app, "requirements.match_catalog");
  reconciled.reply(qualifiedCatalogMatching(reconciled, { recover: { verdict: "equivalent", requirementId: canonical } }));
  expect((await second).requirements).toMatchObject([{ requirement_id: canonical, spans: [{ quote: bText }] }]);
  expect(await json(api, "get", "/v1/requirements")).toMatchObject({ total: 1 });
});

test("qualified catalog shortlist novelty widens before publication and uncertain links stay job-local", async ({ api, app }) => {
  const capture = (id: string, description: string) => json<Job>(api, "post", "/v1/jobs/capture", {
    url: `https://example.com/vacancies/${id}`, title: "Fixture operator", company: "Synthetic company", description,
  });
  const refresh = (job: Job) => json<{ requirements: Requirement[]; local_requirements: Requirement[];
    normalization_provenance: { matching: { fallback_count: number } } }>(api, "post", `/v1/jobs/${job.job_id}/requirements`, {
    expected_posting_revision: job.revision, expected_revision: 0,
  });
  const items = ["Write recovery procedures.", "Inspect warehouse equipment.", "Deliver payroll reports.",
    "Review quality inspections.", "Train new operators.", "Plan transport routes.", "Prepare financial forecasts.",
    "Calibrate precision tools.", "Translate user manuals.", "Conduct accessibility reviews."];
  const seed = await capture("catalog-inventory", items.join("\n"));
  const seeded = refresh(seed);
  const extracted = await modelCall(app, "requirements.extract");
  extracted.reply(typedExtraction(extracted, { requirements: items.map((text, i) => ({ localId: "r" + i, text, category: "skill" })) }));
  const batch = await modelCall(app, "requirements.match_catalog");
  batch.reply(qualifiedCatalogMatching(batch, Object.fromEntries(items.map((_, i) => ["r" + i, { verdict: "new" }]))));
  const canonical = (await seeded).requirements[0]!.requirement_id;

  const text = "Document how to recover from an incident.\nUse the client’s designated monitoring console.";
  const other = await capture("catalog-fallback", text);
  const started = refresh(other);
  const extraction = await modelCall(app, "requirements.extract");
  extraction.reply(typedExtraction(extraction, { requirements: text.split("\n").map((passage, i) => ({
    localId: ["doc", "console"][i]!, text: passage, category: "skill",
  })) }));
  const first = await modelCall(app, "requirements.match_catalog");
  const shortlist = (first.body.context as { scope: string }).scope === "shortlist";
  if (shortlist) first.reply(qualifiedCatalogMatching(first, { doc: { verdict: "new" }, console: { verdict: "uncertain" } }));
  const full = shortlist ? await modelCall(app, "requirements.match_catalog") : first;
  expect(full.body.context).toMatchObject({ scope: "full_catalog" });
  expect((full.body.context as { candidates: unknown[] }).candidates).toHaveLength(items.length);
  full.reply(qualifiedCatalogMatching(full, { doc: { verdict: "equivalent", requirementId: canonical }, console: { verdict: "uncertain" } }));
  const result = await started;
  expect(result.requirements).toMatchObject([{ requirement_id: canonical }]);
  expect(result.local_requirements).toMatchObject([{ job_id: other.job_id, catalog_link_status: "unresolved", spans: [{ quote: text.split("\n")[1] }] }]);
  expect(result.normalization_provenance.matching.fallback_count).toBe(shortlist ? 2 : 0);
  expect(await json(api, "get", "/v1/requirements")).toMatchObject({ total: items.length });
});

test("interrupted catalog comparison fences another vacancy with an overlapping requirement", async ({ api, app }) => {
  const settings = await json<{ revision: number }>(api, "get", "/v1/settings");
  await json(api, "patch", "/v1/settings", { expectedRevision: settings.revision, dailyBudgetUsd: 0 });
  const aText = "Restore the service.\nPrepare the incident report.";
  const bText = "Restore the service.\nDocument the inventory.";
  const capture = (id: string, description: string) => json<Job>(api, "post", "/v1/jobs/capture", {
    url: `https://example.com/vacancies/${id}`, title: "Synthetic role", company: "Synthetic employer", description,
  });
  const a = await capture("interrupted", aText);
  const b = await capture("overlap", bText);
  const start = (job: Job) => action(api, "requirements.refresh", {
    job_id: job.job_id, expected_posting_revision: job.revision, expected_revision: 0,
  });
  const run = await start(a);
  const one = await modelCall(app, "requirements.extract");
  one.reply(typedExtraction(one, { requirements: [
    { localId: "restore", text: "Restore the service.", category: "skill" },
    { localId: "report", text: "Prepare the incident report.", category: "skill" },
  ] }));
  const held = await modelCall(app, "requirements.match_catalog");
  expect(held.body.context).toMatchObject({ scope: "full_catalog" });
  await app.restartWorker();
  expect(await terminal(api, run.runId)).toMatchObject({ status: "failed" });
  const overlap = await start(b);
  const two = await modelCall(app, "requirements.extract");
  two.reply(typedExtraction(two, { requirements: [
    { localId: "restore", text: "Restore the service.", category: "skill" },
    { localId: "inventory", text: "Document the inventory.", category: "skill" },
  ] }));
  const outcome = await terminal(api, overlap.runId);
  expect(outcome).toMatchObject({ status: "failed", errorCode: "model_shared_publication_pending" });
  expect(app.external.calls.filter(row => row.body.operation === "requirements.match_catalog")).toHaveLength(1);
  expect(await json(api, "get", `/v1/jobs/${a.job_id}/requirements`)).toBeNull();
  expect(await json(api, "get", `/v1/jobs/${b.job_id}/requirements`)).toBeNull();
});

test("manual catalog consolidation preserves different qualified alternatives and accepts a compatible partition", async ({ api, app }) => {
  const criteria = [
    { id: "certificate", text: "Hold the incident response certificate.", qualifiers: [] as string[] },
    { id: "alternative", text: "Hold the incident response certificate or demonstrate equivalent response practice.", qualifiers: ["Equivalent response practice"] },
  ];
  const saved = [];
  for (const criterion of criteria) {
    const job = await json<Job>(api, "post", "/v1/jobs/capture", {
      url: `https://example.com/vacancies/consolidation-${criterion.id}`, title: "Response operator", description: criterion.text,
    });
    const waiting = api.post(`/v1/jobs/${job.job_id}/requirements`, { data: { expected_posting_revision: job.revision, expected_revision: 0 } });
    const extraction = await modelCall(app, "requirements.extract");
    extraction.reply(typedExtraction(extraction, { requirements: [{ localId: criterion.id, text: criterion.text,
      category: "skill", name: "Incident response qualification", definition: criterion.text, alternatives: criterion.qualifiers }] }));
    const comparing = await modelCall(app, "requirements.match_catalog");
    comparing.reply(qualifiedCatalogMatching(comparing, { [criterion.id]: { verdict: "new" } }));
    const response = await waiting;
    expect(response.ok(), await response.text()).toBe(true);
    const snap = await response.json() as { requirements: Requirement[] };
    saved.push({ id: snap.requirements[0]!.requirement_id, jobId: job.job_id, definition: criterion.text, snapshot: snap });
  }
  const catalog = () => json<{ catalog_revision: number; total: number; aliases: Record<string, string> }>(api, "get", "/v1/requirements");
  const before = await catalog();
  const attempt = () => api.post("/v1/requirements/consolidate", { data: { expected_catalog_revision: before.catalog_revision } });
  const held = attempt();
  const merge = await modelCall(app, "requirements.match_catalog");
  const combined = "Perform qualified incident response work.";
  merge.reply(authoredPartition(merge, [{ groupId: "response", memberIds: saved.map(row => row.id), category: "skill",
    name: "Incident response qualification", definition: combined }], [
    { groupId: "response", definition: combined, jobIds: saved.map(row => row.jobId) },
  ]));
  const result = await held;
  expect(result.status(), await result.text()).toBe(422);
  expect(await result.json()).toMatchObject({ error: { code: "requirements_qualified_standards_conflict" } });
  expect(await catalog()).toMatchObject({ catalog_revision: before.catalog_revision, total: 2, aliases: {} });
  for (const row of saved)
    expect(await json(api, "get", `/v1/jobs/${row.jobId}/requirements`)).toMatchObject({ requirements: row.snapshot.requirements });

  const safe = attempt();
  const comparison = await modelCall(app, "requirements.match_catalog");
  const groups = saved.map((row, i) => ({ groupId: "g" + i, memberIds: [row.id], category: "skill" as const,
    name: i === 0 ? "Incident response qualification" : "Response certification or equivalent practice",
    definition: row.definition, reuseRequirementId: i === 0 ? row.id : null }));
  comparison.reply(authoredPartition(comparison, groups, saved.map((row, i) => ({ groupId: "g" + i,
    definition: row.definition, jobIds: [row.jobId] }))));
  const verified = await safe;
  expect(verified.ok(), await verified.text()).toBe(true);
  expect(await catalog()).toMatchObject({ total: 2, aliases: {}, normalization: { ready: true } });
  const alternate = saved[1]!;
  expect(await json(api, "get", `/v1/jobs/${alternate.jobId}/requirements`)).toMatchObject({
    normalization_provenance: { kind: "requirements-qualified-catalog-v1" },
    requirements: [{ requirement_id: alternate.id, requirement_revision: 2,
      canonical: { alternatives: criteria[1]!.qualifiers, definition: alternate.definition },
      spans: [{ quote: alternate.definition }] }],
  });
});

test("incoming peer chains refuse incompatible qualification routes before publishing a new root", async ({ api, app }) => {
  const criteria = [
    { localId: "root", text: "Operate the approved recovery console." },
    { localId: "middle", text: "Use the approved console for recovery." },
    { localId: "alternative", text: "Operate the approved recovery console or demonstrate equivalent operating experience.",
      alternatives: ["Equivalent operating experience"], acceptsEquivalentExperience: true },
  ];
  const capture = (id: string, description: string) => json<Job>(api, "post", "/v1/jobs/capture", {
    url: `https://example.com/vacancies/peer-${id}`, title: "Console operator", company: "Synthetic employer", description,
  });
  const start = (job: Job) => api.post(`/v1/jobs/${job.job_id}/requirements`, { data: { expected_posting_revision: job.revision, expected_revision: 0 } });
  const first = await capture("chain", criteria.map(row => row.text).join("\n"));
  const pending = start(first);
  const extraction = await modelCall(app, "requirements.extract");
  extraction.reply(typedExtraction(extraction, { requirements: criteria }));
  const linked = await modelCall(app, "requirements.match_catalog");
  linked.reply(qualifiedCatalogMatching(linked, {
    root: { verdict: "new" }, middle: { verdict: "equivalent", incomingLocalId: "root" },
    alternative: { verdict: "equivalent", incomingLocalId: "middle" },
  }));
  const rejected = await pending;
  expect(rejected.status(), await rejected.text()).toBe(422);
  expect(await rejected.json()).toMatchObject({ error: { code: "invalid_matching_target" } });
  expect(await json(api, "get", `/v1/jobs/${first.job_id}/requirements`)).toBeNull();
  expect(await json(api, "get", "/v1/requirements")).toMatchObject({ total: 0 });

  const last = criteria[2]!;
  const second = await capture("alternate", last.text);
  const separate = start(second);
  const otherExtraction = await modelCall(app, "requirements.extract");
  otherExtraction.reply(typedExtraction(otherExtraction, { requirements: [last] }));
  const own = await modelCall(app, "requirements.match_catalog");
  expect(own.body.context).toMatchObject({ candidates: [] });
  own.reply(qualifiedCatalogMatching(own, { alternative: { verdict: "new" } }));
  const published = await separate;
  expect(published.ok(), await published.text()).toBe(true);
  expect(await published.json()).toMatchObject({ requirements: [{
    canonical: { alternatives: last.alternatives, accepts_equivalent_experience: true }, spans: [{ quote: last.text }],
  }] });
});
