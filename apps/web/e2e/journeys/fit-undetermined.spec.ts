import { action, completed, expect, json, modelCall, terminal, test, type ExternalCall } from "../harness/fixtures.js";
import { createBaseline } from "./core-data.js";
import { posting, respondProducer } from "./preparation-cohort-data.js";
import { catalogContext, catalogMatching, modelCitationSelections, EXTRACTION_PROMPT_VERSION, REFRESH_NORMALIZATION_PROMPT_VERSION,
  typedExtraction } from "./requirements-data.js";
import { qualificationBatchDecision } from "./qualification-data.js";

const clear = "Lead production incident response.";
const unclear = "Integrate QSX with the platform.";
const license = "Hold a license from the regulator.";
const unclearReason = "The posting supplies no expansion for QSX and different integrations require different expertise.";
const licenseReason = "The jurisdiction and license designation are unspecified.";

function partialComparison(call: ExternalCall) {
  const value = catalogMatching(call, { response: { verdict: "new" }, integration: { verdict: "uncertain" } });
  const context = catalogContext(call);
  const incoming = context.incoming.find((row) => row.local_id === "integration")!;
  const occurrence = context.occurrences.find((row) => row.occurrence_id === incoming.occurrence_id)!;
  const member = value.member_slots[incoming.model_source_id]!;
  const pending = value.occurrence_slots[occurrence.source_id]!;
  if (member.kind !== "unresolved" || pending.kind !== "unresolved") throw new Error("Expected an authored unresolved decision");
  member.citations = modelCitationSelections(call, [
    { sourceId: incoming.model_source_id, valuePath: ["spans", 0, "quote"] }, { sourceId: context.catalog_inventory_source_id },
  ]);
  pending.reason = unclearReason;
  for (const [id, group] of Object.entries(value.capability_groups))
    if (group?.citations.some((ref) => ref.source_id === incoming.model_source_id)) value.capability_groups[id] = null;
  for (const [id, group] of Object.entries(value.demand_groups))
    if (group?.citations.some((ref) => ref.source_id === occurrence.source_id)) value.demand_groups[id] = null;
  return value;
}

test("Fit scores supported requirements and shows separately undetermined posting evidence", async ({ api, app, page }) => {
  const { profile, library } = await createBaseline(api);
  const description = [clear, unclear, license].join("\n");
  const source = { ...posting(1), description };
  const job = await json<{ job_id: string; revision: number }>(api, "post", "/v1/jobs/capture", {
    url: source.url, title: source.title, company: source.company, description,
  });
  const prepare = await action(api, "preparation.run", { recipe: "assess", job_ids: [job.job_id], scope: "selected" });
  respondProducer(await modelCall(app, "jobs.role_analysis"), [source]);
  const extraction = await modelCall(app, "requirements.extract");
  expect(extraction.body.prompt_version).toBe(EXTRACTION_PROMPT_VERSION);
  extraction.reply(typedExtraction(extraction, { status: "needs_review", requirements: [
    { localId: "response", text: clear, category: "skill" },
    { localId: "integration", text: unclear, name: "QSX integration", category: "skill" },
  ], undetermined: [{ text: license, question: "Which license is required?", reason: licenseReason }] }));
  const matching = await modelCall(app, "requirements.match_catalog");
  expect(matching.body.prompt_version).toBe(REFRESH_NORMALIZATION_PROMPT_VERSION);
  const selection = partialComparison(matching);
  matching.reply(selection);
  const qualification = await modelCall(app, "fit.qualification-batch");
  const achievement = library.roles[0]!.achievements[0]!;
  let assessed = 0;
  qualification.reply(qualificationBatchDecision(qualification, () => {
    assessed++;
    return { kind: "matched", strength: "direct", achievementIds: [achievement.achievement_id],
      evidenceSourceIds: [`evidence:${achievement.source_refs[0]!.source_id}`] };
  }));
  expect(assessed).toBe(1);
  expect(await completed(api, prepare.runId)).toMatchObject({ status: "succeeded" });
  const requirementsPath = `/v1/jobs/${job.job_id}/requirements`;
  const requirements = await json<{ revision: number; unresolved: unknown[]; normalization_provenance: { reconciliation_id: string } }>(
    api, "get", requirementsPath);
  const unresolved = [
    expect.objectContaining({ stage: "extraction", reason: licenseReason, spans: [expect.objectContaining({ quote: license })],
      provenance: expect.objectContaining({ receipt_id: expect.any(String) }) }),
    expect.objectContaining({ stage: "catalog", name: "QSX integration", reason: unclearReason,
      spans: [expect.objectContaining({ quote: unclear })],
      provenance: expect.objectContaining({ receipt_id: expect.any(String), occurrence_id: expect.any(String) }) }),
  ];
  expect(requirements).toMatchObject({ status: "partial", unresolved, requirements: [expect.objectContaining({ definition: clear })] });
  const audit = await app.requirementsReconciliation(requirements.normalization_provenance.reconciliation_id);
  expect(audit.authority_receipt.value).toEqual(selection);
  const fitPath = `/v1/jobs/${job.job_id}/fit`;
  expect(await json(api, "get", fitPath)).toMatchObject({ current: true, selection: { ready_for_materials: false },
    score: { score: 10, summary: { assessed_count: 1, undetermined_count: 2, qualification_coverage: 1 },
      undetermined_requirements: requirements.unresolved }, coverage: null });

  await page.goto(`/jobs/${job.job_id}?jobTab=fit`);
  const fit = page.getByRole("region", { name: "Person fit", exact: true });
  await expect(fit.getByText("Provisional", { exact: true })).toBeVisible();
  await expect(fit.getByText("2 undetermined", { exact: true })).toBeVisible();
  const review = fit.getByRole("region", { name: "Undetermined requirements" });
  await expect(review.getByText(unclear, { exact: true })).toBeVisible();
  await expect(review.getByText(unclearReason, { exact: true })).toBeVisible();
  await expect(review.getByText(licenseReason, { exact: true })).toBeVisible();
  await expect(page.getByRole("table", { name: "Jobs table" }).getByText("10/10 · Provisional", { exact: true })).toBeVisible();

  const compose = await action(api, "resumes.compose", {
    job_id: job.job_id, expected_profile_revision: profile.profileVersion, mode: "tailored",
  });
  expect(await terminal(api, compose.runId)).toMatchObject({ status: "failed", errorCode: "requirements_partial" });
  expect(app.external.calls.filter((call) => call.path === "/model")).toHaveLength(4);

  const refresh = api.post(requirementsPath, { data: {
    expected_posting_revision: job.revision, expected_revision: requirements.revision, force: true,
  } });
  const nextExtraction = await modelCall(app, "requirements.extract");
  nextExtraction.reply(typedExtraction(nextExtraction, { requirements: [
    { localId: "response", text: clear, category: "skill" },
    { localId: "integration", text: unclear, name: "QSX integration", category: "skill" },
  ] }));
  const nextMatch = await modelCall(app, "requirements.match_catalog");
  const invalid = partialComparison(nextMatch);
  const context = catalogContext(nextMatch);
  const memberSource = context.incoming.find((row) => row.local_id === "integration")!.model_source_id;
  const slot = invalid.member_slots[memberSource]!;
  if (slot.kind !== "unresolved") throw new Error("Expected an authored unresolved decision");
  slot.citations = modelCitationSelections(nextMatch, [
    { sourceId: memberSource, valuePath: ["local_id"] }, { sourceId: context.catalog_inventory_source_id },
  ]);
  nextMatch.reply(invalid);
  const refused = await refresh;
  expect(refused.status()).toBe(422);
  expect(await refused.json()).toMatchObject({ error: { code: "requirements_undetermined_source_invalid" } });
  const retained = await json(api, "get", requirementsPath);
  expect(retained).toMatchObject({ status: "partial", revision: requirements.revision, unresolved: requirements.unresolved });
  expect(await json(api, "get", fitPath)).toMatchObject({ current: true, score: { score: 10, undetermined_requirements: requirements.unresolved } });
});

test("Fit stays unscored when every posting demand is undetermined", async ({ api, app, page }) => {
  await createBaseline(api);
  const source = { ...posting(2), description: unclear };
  const job = await json<{ job_id: string; revision: number }>(api, "post", "/v1/jobs/capture", {
    url: source.url, title: source.title, company: source.company, description: source.description,
  });
  const requirementsPath = `/v1/jobs/${job.job_id}/requirements`;
  const refreshing = api.post(requirementsPath, { data: { expected_posting_revision: job.revision, expected_revision: 0 } });
  const extraction = await modelCall(app, "requirements.extract");
  extraction.reply(typedExtraction(extraction, { status: "needs_review",
    undetermined: [{ text: unclear, question: "What is QSX?", reason: unclearReason }] }));
  const accepted = await refreshing;
  expect(accepted.status(), await accepted.text()).toBe(200);
  expect(await accepted.json()).toMatchObject({ status: "partial", requirements: [], unresolved: [expect.objectContaining({ stage: "extraction" })] });
  const response = await api.post(`/v1/jobs/${job.job_id}/fit/assess`, { data: {
    expected_revision: 0, prepare_wording: false, prepare_coverage: false,
  } });
  expect(response.status(), await response.text()).toBe(200);
  expect(await response.json()).toMatchObject({ current: true, selection: { ready_for_materials: false },
    score: { score: null, assessments: [], summary: { assessed_count: 0, undetermined_count: 1 } } });
  expect(app.external.calls.filter((call) => call.path === "/model")).toHaveLength(1);

  await page.goto(`/jobs/${job.job_id}?jobTab=fit`);
  await expect(page.getByRole("table", { name: "Jobs table" }).getByText("No score · Provisional", { exact: true })).toBeVisible();
  await page.getByText("Posting, availability and requirement details", { exact: true }).click();
  const refreshingAgain = page.waitForResponse((result) =>
    new URL(result.url()).pathname === requirementsPath && result.request().method() === "POST");
  await page.getByRole("button", { name: "Refresh requirements", exact: true }).click();
  const retry = await modelCall(app, "requirements.extract");
  retry.reply(typedExtraction(retry, { status: "needs_review",
    undetermined: [{ text: unclear, question: "What is QSX?", reason: unclearReason }] }));
  const refreshed = await refreshingAgain;
  expect(refreshed.request().postDataJSON()).toMatchObject({ force: true, expected_revision: 1 });
  expect(refreshed.status(), await refreshed.text()).toBe(200);
  expect(await refreshed.json()).toMatchObject({ status: "partial", revision: 2 });
});
