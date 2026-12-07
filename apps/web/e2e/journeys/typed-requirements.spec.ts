import { createHash } from "node:crypto";
import type { APIRequestContext, APIResponse, Request } from "@playwright/test";
import { test, expect, json, modelCall, action, completed, terminal, type ApplicationStack } from "../harness/fixtures.js";
import { baseline, createBaseline, current, type Profile, type Resume } from "./core-data.js";
import { catalogMatching, typedExtraction, modelSources } from "./requirements-data.js";
import { qualificationBatchDecision, qualificationBindings, type QualificationBinding, type QualificationChoice } from "./qualification-data.js";
import { acceptReuseRequirements, captureReusePosting, type RequirementSnapshot } from "./reuse-data.js";
import { groupedCoverageDecision, impactPartition, refreshPayload, startRefresh, type PendingRefresh, type RefreshOperation } from "./fit-data.js";

type DirectDemand = { requirement_id: string; category: "education" | "language"; revision: number };
type Snapshot = RequirementSnapshot & { education: DirectDemand[]; languages: DirectDemand[]; status: string };
type Evidence = { source_id: string; kind: string; text: string; path?: string[] };
type Assessment = { assessment_id: string; requirement_id: string; category: string; definition: string; kind: string; evidence_route: string | null; wording_support: string; evidence_refs: { source_id: string }[]; provenance: { receipt_id: string }; contribution: { max_points: number; awarded_points: number } };
type Fit = { current: boolean; score: { revision: number; score: number | null; fit_band: string | null; formula_version: string; summary: { assessed_count: number; supported_count: number; qualification_coverage: number | null }; assessments: Assessment[] } | null; coverage: { wording_gaps: unknown[] } };
const assess = { expected_revision: 0, prepare_wording: true, prepare_coverage: true };
const operations = (app: ApplicationStack, since = 0) => app.external.calls.slice(since).filter((call) => call.path === "/model").map((call) => call.body["operation"]);

test("selected Fit score refresh assesses only changed language evidence and keeps exact previous credits", async ({ api, app, page }) => {
  const { profile } = await createBaseline(api);
  const skill = (await json<{ sources: Evidence[] }>(api, "get", "/v1/profile/sources")).sources
    .find((row) => row.path?.[1] === "skill_categories")!;
  const skillText = "Demonstrate Python programming skill.";
  const languageText = "Use English at professional working proficiency.";
  const job = await captureReusePosting(api, "selected-language-only", `${skillText}\n${languageText}`);
  const requirements = api.post(`/v1/jobs/${job.job_id}/requirements`, {
    data: { expected_posting_revision: job.revision, expected_revision: 0 },
  });
  const extraction = await modelCall(app, "requirements.extract");
  extraction.reply(typedExtraction(extraction, { requirements: [{ localId: "python", text: skillText, category: "skill" }],
    languages: [{ text: languageText, language: "English", proficiency: "Professional working proficiency" }] }));
  const matching = await modelCall(app, "requirements.match_catalog");
  matching.reply(catalogMatching(matching, { python: { verdict: "new" } }));
  const extracted = await requirements;
  expect(extracted.status(), await extracted.text()).toBe(200);
  const saved = await extracted.json() as Snapshot;
  const languageId = saved.languages[0]!.requirement_id;
  const scoring = api.post(`/v1/jobs/${job.job_id}/fit/assess`, {
    data: { expected_revision: 0, prepare_wording: false, prepare_coverage: false },
  });
  const initial = await modelCall(app, "fit.qualification-batch");
  expect(qualificationBindings(initial).find((row) => row.category === "skill")?.permitted_evidence_ids)
    .toContain(`evidence:${skill.source_id}`);
  initial.reply(qualificationBatchDecision(initial, (row) => row.requirement_id === languageId
    ? { kind: "missing" } : { evidenceSourceIds: [`evidence:${skill.source_id}`] }));
  const accepted = await scoring;
  expect(accepted.status(), await accepted.text()).toBe(200);
  const before = await accepted.json() as Fit;
  const peer = await captureReusePosting(api, "selected-score-unrelated", "Administer managed database backups.");
  await acceptReuseRequirements(api, app, peer, [{ localId: "backup", text: peer.description }], { backup: { verdict: "new" } });
  const beforeEdit = app.external.calls.length;
  await json(api, "patch", "/v1/profile", { expectedProfileVersion: profile.profileVersion, profile: {
    ...profile.profile, resume: { ...profile.profile.resume,
      language_entries: [{ id: "english", language: "English", proficiency: "Professional working proficiency" }] },
  } });
  await page.goto(`/jobs/${job.job_id}?jobTab=fit`);
  await expect(page.getByText(/This assessment is out of date\. Profile language evidence changed/)).toBeVisible();
  await page.locator("summary").filter({ hasText: /^Update affected matches$/ }).click();
  const panel = page.getByRole("region", { name: "Affected matches", exact: true });
  await expect(panel.getByText("1 selected job is ready to update.")).toBeVisible();
  await expect(panel.getByText("0 requirements need reassessment. 1 more needs an impact check.")).toBeVisible();
  expect(await json(api, "get", `/v1/jobs/${job.job_id}/fit`)).toMatchObject({ current: false, score: before.score });
  expect(operations(app, beforeEdit)).toEqual([]);
  const admitted = page.waitForResponse((response) =>
    new URL(response.url()).pathname === "/v1/actions/fit.refresh" && response.request().method() === "POST");
  await panel.getByRole("button", { name: "Update affected matches", exact: true }).click();
  const response = await admitted;
  expect(response.status()).toBe(202);
  expect(response.request().postDataJSON()).toMatchObject({ job_ids: [job.job_id], score_only: true, prepare_coverage: false, prepare_wording: false });
  const run = await response.json() as { runId: string };
  const impact = await modelCall(app, "fit.catalog-impact");
  impact.reply(impactPartition(impact, { [languageId]: "affected" }));
  const batch = await modelCall(app, "fit.qualification-batch");
  const bindings = qualificationBindings(batch);
  expect(bindings.map((row) => row.requirement_id)).toEqual([languageId]);
  batch.reply(qualificationBatchDecision(batch, (row) => ({ evidenceSourceIds: row.permitted_evidence_ids })));
  await completed(api, run.runId);
  const after = await json<Fit>(api, "get", `/v1/jobs/${job.job_id}/fit`);
  expect(after.current).toBe(true);
  expect(after.score!.score).toBeGreaterThan(before.score!.score!);
  expect(after.score!.assessments.find((row) => row.category === "skill"))
    .toEqual(before.score!.assessments.find((row) => row.category === "skill"));
  expect(operations(app, beforeEdit)).toEqual(["fit.catalog-impact", "fit.qualification-batch"]);

  const updatedProfile = await json<Profile>(api, "get", "/v1/profile");
  await json(api, "patch", "/v1/profile", { expectedProfileVersion: updatedProfile.profileVersion, profile: {
    ...updatedProfile.profile, resume: { ...updatedProfile.profile.resume, language_entries: [
      ...updatedProfile.profile.resume.language_entries, { id: "spanish", language: "Spanish", proficiency: "Fluent" },
    ] },
  } });
  await json(api, "patch", `/v1/jobs/${job.job_id}`, { expectedRevision: job.revision, description: `${job.description}\nUse a new delivery process.` });
  expect(await json(api, "post", "/v1/fit/refresh/score-preview", { job_ids: [job.job_id] }))
    .toMatchObject({ available_job_ids: [], unavailable_jobs: { [job.job_id]: "requirements_not_current" } });
  expect(await json(api, "get", `/v1/jobs/${job.job_id}/fit`)).toMatchObject({
    current: false, stale_reasons: ["profile_language_evidence_changed", "posting_requirements_out_of_date"], score: after.score,
  });
});

test("removing language evidence preserves uncited missing Fit and keeps cited Fit and PDFs stale", async ({ api, app, page }) => {
  const { profile } = await createBaseline(api, { ...baseline, resume: { ...baseline.resume, language_entries: [
    { id: "french", language: "French", proficiency: "Professional working proficiency" },
    { id: "english", language: "English", proficiency: "Elementary proficiency" },
  ] } });
  const { sources } = await json<{ sources: Evidence[] }>(api, "get", "/v1/profile/sources");
  const french = sources.find((row) => row.kind === "language" && row.path?.[2] === "french")!;
  const english = sources.find((row) => row.kind === "language" && row.path?.[2] === "english")!;
  expect(french).toBeTruthy();
  expect(english).toBeTruthy();

  async function seed(slug: string, languages: { text: string; language: string; proficiency: string }[], choices: QualificationChoice[]) {
    const job = await captureReusePosting(api, slug, languages.map((row) => row.text).join("\n"));
    const extraction = api.post(`/v1/jobs/${job.job_id}/requirements`, {
      data: { expected_posting_revision: job.revision, expected_revision: 0 },
    });
    const extracting = await modelCall(app, "requirements.extract");
    extracting.reply(typedExtraction(extracting, { languages }));
    expect((await extraction).status()).toBe(200);
    const route = `/v1/jobs/${job.job_id}/fit`;
    const scoring = api.post(`${route}/assess`, { data: { expected_revision: 0, prepare_wording: false, prepare_coverage: false } });
    const batch = await modelCall(app, "fit.qualification-batch");
    expect(qualificationBindings(batch)).toHaveLength(choices.length);
    batch.reply(qualificationBatchDecision(batch, (_, index) => choices[index]!));
    const result = await scoring;
    expect(result.status(), await result.text()).toBe(200);
    return { job, route, fit: await result.json() as Fit };
  }
  const missing = await seed("withdrawn-uncited-language", [{ text: "Use Portuguese at working proficiency.", language: "Portuguese", proficiency: "Working proficiency" }], [{ kind: "missing" }]);
  const cited = await seed("withdrawn-cited-language", [
    { text: "Use French at professional working proficiency.", language: "French", proficiency: "Professional working proficiency" },
    { text: "Use English at full professional proficiency.", language: "English", proficiency: "Full professional proficiency" },
  ], [{ evidenceSourceIds: [`evidence:${french.source_id}`] }, { kind: "missing", evidenceSourceIds: [`evidence:${english.source_id}`] }]);
  expect(missing.fit.score!.assessments[0]).toMatchObject({ kind: "missing", contribution: { awarded_points: 0 }, evidence_refs: [] });
  expect(cited.fit.score!.assessments.map((row) => [row.kind, row.contribution.awarded_points, row.evidence_refs[0]!.source_id]))
    .toEqual([["matched", 1, french.source_id], ["missing", 0, english.source_id]]);

  const drafted = (await json<{ resume: Resume }>(api, "post", "/v1/resumes", { job_id: missing.job.job_id,
    expected_profile_revision: profile.profileVersion, mode: "tailored" })).resume;
  const resumePath = `/v1/resumes/${drafted.resume_id}`;
  const rendered = (await json<{ resume: Resume }>(api, "post", `${resumePath}/render`, { expected_version: drafted.version })).resume;
  const revision = current(rendered);
  expect(revision.document.languages?.map((row) => row.language)).toEqual(["French", "English"]);
  const accepted = (await json<{ resume: Resume }>(api, "post", `${resumePath}/accept`, { expected_version: rendered.version })).resume;
  const pdfPath = `${resumePath}/export?format=pdf&accepted=true`;
  const pdf = await api.get(pdfPath);
  expect(pdf.ok()).toBe(true);
  const bytes = await pdf.body();
  expect((await app.inspectPdf(bytes)).text).toContain("French");

  const calls = app.external.calls.length;
  await page.goto("/profile?section=languages");
  for (const index of [2, 1]) {
    const saving = page.waitForResponse(async (response) => new URL(response.url()).pathname === "/v1/profile"
      && response.request().method() === "PATCH" && response.ok() && (await response.json()).profile.resume.language_entries.length === index - 1);
    await page.getByRole("button", { name: `Remove language ${index}`, exact: true }).click();
    expect((await saving).status()).toBe(200);
    expect(await json<Fit>(api, "get", missing.route)).toMatchObject({ current: true, score: missing.fit.score });
  }

  expect(await json<Fit>(api, "get", missing.route)).toMatchObject({ current: true, qualifications_current: true,
    stale_reasons: [], score: missing.fit.score });
  expect(await json<Fit>(api, "get", cited.route)).toMatchObject({ current: false, qualifications_current: false,
    stale_reasons: ["profile_language_evidence_changed"], score: cited.fit.score });
  await page.goto(`/jobs/${missing.job.job_id}?jobTab=fit`);
  const fitPanel = page.getByRole("region", { name: "Person fit", exact: true });
  await expect(fitPanel.getByText("Missing", { exact: true })).toBeVisible();
  await expect(fitPanel.getByText(/This assessment is out of date/)).toHaveCount(0);
  const grid = await json<{ rows: { job: { job_id: string }; fit: { current: boolean } }[] }>(api, "get", "/v1/jobs/query");
  expect(grid.rows.find((row) => row.job.job_id === missing.job.job_id)?.fit.current).toBe(true);
  expect(grid.rows.find((row) => row.job.job_id === cited.job.job_id)?.fit.current).toBe(false);

  const retained = (await json<{ resume: Resume }>(api, "get", resumePath)).resume;
  expect(retained).toMatchObject({ accepted_revision_id: revision.revision_id, acceptances: accepted.acceptances,
    composition_freshness: { current: false, stale_reasons: expect.arrayContaining(["profile_changed"]) } });
  expect(current(retained).document.languages).toEqual(revision.document.languages);
  expect(await (await api.get(pdfPath)).body()).toEqual(bytes);
  const preview = (ids: string[]) => json<{ expected_input_fingerprint: string }>(api, "post", "/v1/fit/refresh/score-preview", { job_ids: ids });
  const onlyMissing = await preview([missing.job.job_id]);
  expect(onlyMissing).toMatchObject({ minimum_reassessments: 0, possible_reassessments: 0 });
  expect(await preview([missing.job.job_id, cited.job.job_id])).toMatchObject({ minimum_reassessments: 2, possible_reassessments: 0 });
  const run = await action(api, "fit.refresh", { profile_id: "default", job_ids: [missing.job.job_id], score_only: true,
    prepare_coverage: false, prepare_wording: false, expected_input_fingerprint: onlyMissing.expected_input_fingerprint,
    limits: { max_model_calls: 2, max_requirements: 2, max_wording_proposals: 1, max_duration_seconds: 90 } });
  expect((await completed(api, run.runId)).result).toMatchObject({ selected_requirement_ids: [], counters: { model_calls: 0, requirements_assessed: 0 } });
  expect((await json<Fit>(api, "get", missing.route)).score).toEqual(missing.fit.score);

  await page.goto(`/jobs/${missing.job.job_id}`);
  await page.getByRole("combobox", { name: "Resume to prepare", exact: true }).selectOption("tailored");
  await page.getByText("Preparation options and history", { exact: true }).click();
  await page.getByRole("checkbox", { name: "Prepare this job below the saved fit threshold" }).check();
  const preparationAdmission = page.waitForResponse((response) => new URL(response.url()).pathname === "/v1/actions/preparation.run"
    && response.request().method() === "POST");
  await page.getByRole("button", { name: "Prepare resume", exact: true }).click();
  const preparation = await preparationAdmission;
  expect(preparation.status()).toBe(202);
  expect(preparation.request().postDataJSON()).toMatchObject({ recipe: "prepare", scope: "selected", resume_mode: "tailored" });
  const { runId } = await preparation.json() as { runId: string };
  const settled = await terminal(api, runId);
  const stages = await json(api, "get", `/v1/preparation/runs/${runId}`);
  expect(settled.status, JSON.stringify(stages)).toBe("succeeded");
  expect(stages).toMatchObject({ steps: expect.arrayContaining([expect.objectContaining({ stage: "fit", status: "succeeded",
    result: expect.objectContaining({ revision: missing.fit.score!.revision }) })]) });
  const updated = (await json<{ resume: Resume }>(api, "get", resumePath)).resume;
  const newer = current(updated);
  expect(newer.revision_id).not.toBe(revision.revision_id);
  expect(newer.document.languages).toBeUndefined();
  expect(newer.renders).toHaveLength(1);
  expect(updated.acceptances).toEqual(accepted.acceptances);
  expect(await (await api.get(pdfPath)).body()).toEqual(bytes);
  const newerPdf = await api.get(`${resumePath}/export?format=pdf&artifact_id=${newer.renders[0]!.artifact_id}`);
  expect(newerPdf.ok()).toBe(true);
  const newerText = (await app.inspectPdf(await newerPdf.body())).text;
  expect(newerText).not.toContain("French");
  expect(newerText).not.toContain("English");
  const assessed = await json<Fit & { reuse: { score_reused: boolean; assessed_qualifications: number } }>(api, "post", `${missing.route}/assess`, {
    expected_revision: missing.fit.score!.revision, prepare_wording: false, prepare_coverage: false,
  });
  expect(assessed).toMatchObject({ current: true, score: missing.fit.score,
    reuse: { score_reused: true, assessed_qualifications: 0 } });

  const after = await json<Profile>(api, "get", "/v1/profile");
  await json(api, "patch", "/v1/profile", { expectedProfileVersion: after.profileVersion, profile: { ...after.profile,
    resume: { ...after.profile.resume, language_entries: [{ id: "portuguese", language: "Portuguese", proficiency: "Working proficiency" }] } } });
  expect(await json<Fit>(api, "get", missing.route)).toMatchObject({ current: false,
    stale_reasons: ["profile_language_evidence_changed"], score: missing.fit.score });
  expect(await preview([missing.job.job_id])).toMatchObject({ minimum_reassessments: 0, possible_reassessments: 1 });
  expect(operations(app, calls)).toEqual([]);
});

test("selected matches recover an unchanged pre-upgrade request under its original identity", async ({ api, app, page, allowResponseError }) => {
  const seed = await typedJob(api, app, "legacy-selected-refresh");
  const pending = await json<PendingRefresh>(api, "get", "/v1/fit/refresh/pending");
  const { workspaceId, databaseInstanceId } = await json<{ workspaceId: string; databaseInstanceId: string }>(api, "get", "/v1/health");
  const body = {
    profile_id: "default", job_ids: [seed.posting.job_id], prepare_wording: true,
    limits: { max_model_calls: 40, max_requirements: 100, max_wording_proposals: 20, max_duration_seconds: 600 },
    expected_input_fingerprint: pending.expected_input_fingerprint, retry_wording_proposal_ids: [],
  };
  const operation = "fit.refresh";
  const requestId = "pre-upgrade-selected-fit-refresh";
  const identity = { version: 1, requestId, operation, workspaceId, databaseInstanceId,
    fingerprint: createHash("sha256").update(JSON.stringify({ action: operation, body })).digest("hex") };
  const key = `jobctrl:request-recovery:local:${encodeURIComponent(JSON.stringify(["local", operation, "affected-matches"]))}`;
  const isLookup = (url: URL) => url.pathname === "/v1/action-runs/by-idempotency-key" && url.searchParams.get("action") === operation;
  const forwardedLookups = new Map<Request, APIResponse>();
  const lookupChecks: Promise<unknown>[] = [];
  await page.route(isLookup, async (route) => {
    const upstream = await route.fetch();
    if (upstream.status() === 404) forwardedLookups.set(route.request(), upstream);
    await route.fulfill({ response: upstream });
    if (upstream.status() !== 404) await upstream.dispose();
  });
  page.on("response", (response) => {
    if (response.status() !== 404 || !isLookup(new URL(response.url()))) return;
    const upstream = forwardedLookups.get(response.request());
    lookupChecks.push(allowResponseError(response, { method: "GET", status: 404, code: "not_found",
      action: operation, idempotencyKey: requestId, databaseInstanceId }, upstream)
      .then(() => null, (error: unknown) => error).finally(() => upstream?.dispose()));
  });
  await page.addInitScript(({ key, identity }) => sessionStorage.setItem(key, JSON.stringify(identity)), { key, identity });
  const before = app.external.calls.length;
  await page.goto(`/jobs/${seed.posting.job_id}?jobTab=fit`);
  await page.locator("summary").filter({ hasText: /^Update affected matches$/ }).click();
  const panel = page.getByRole("region", { name: "Affected matches", exact: true });
  const admitted = page.waitForResponse((response) =>
    new URL(response.url()).pathname === "/v1/actions/fit.refresh" && response.request().method() === "POST");
  await panel.getByRole("button", { name: "Retry previous update", exact: true }).click();
  const response = await admitted;
  expect(response.status()).toBe(202);
  expect(await response.request().headerValue("idempotency-key")).toBe(requestId);
  expect(response.request().postDataJSON()).toEqual(body);
  const run = await response.json() as { runId: string };
  await completed(api, run.runId);
  await page.unrouteAll({ behavior: "wait" });
  expect(lookupChecks.length).toBeGreaterThanOrEqual(2);
  expect((await Promise.all(lookupChecks)).filter(Boolean)).toEqual([]);
  expect(operations(app, before)).toEqual([]);
});

async function typedJob(api: APIRequestContext, app: ApplicationStack, slug: string) {
  const authored = structuredClone(baseline);
  authored.resume.language_entries = [{ id: "english", language: "English", proficiency: "Professional working proficiency" }];
  // The same language text in Skills and a role is deliberately ineligible as
  // language evidence; only the separately authored Language row has authority.
  authored.resume.skill_categories[0]!.items.push("English");
  authored.resume.experience_entries[0]!.summary = "Operated production services and communicated in English.";
  const { profile } = await createBaseline(api, authored);
  const sources = (await json<{ sources: Evidence[] }>(api, "get", "/v1/profile/sources")).sources;
  const evidence = {
    skill: sources.find((row) => row.path?.[1] === "skill_categories")!,
    experience: sources.find((row) => row.kind === "role")!,
    education: sources.find((row) => row.path?.[1] === "education_entries")!,
    language: sources.find((row) => row.kind === "language")!,
  };
  for (const source of Object.values(evidence)) expect(source).toBeTruthy();
  const texts = [
    "Demonstrate Python programming skill.",
    "Bring professional experience operating production services.",
    "Hold an engineering degree.",
    "Hold an engineering degree or equivalent professional experience.",
    "Use English at professional working proficiency.",
  ];
  const posting = await captureReusePosting(api, slug, texts.join("\n"));
  const extracting = api.post(`/v1/jobs/${posting.job_id}/requirements`, { data: { expected_posting_revision: posting.revision, expected_revision: 0 } });
  const call = await modelCall(app, "requirements.extract");
  call.reply(typedExtraction(call, {
    requirements: [
      { localId: "python", text: texts[0]!, category: "skill", name: "Python programming" },
      { localId: "operations", text: texts[1]!, category: "professional_experience", name: "Production service operations" },
    ],
    education: [
      { text: texts[2]!, qualification: "Engineering degree", subjects: ["Engineering"] },
      { text: texts[3]!, qualification: "Engineering degree", alternative: "Equivalent professional experience" },
    ],
    languages: [{ text: texts[4]!, language: "English", proficiency: "Professional working proficiency" }],
  }));
  const matching = await modelCall(app, "requirements.match_catalog");
  expect((matching.body["context"] as { incoming: unknown[] }).incoming).toHaveLength(2);
  matching.reply(catalogMatching(matching, { python: { verdict: "new" }, operations: { verdict: "new" } }));
  const response = await extracting;
  expect(response.status(), await response.text()).toBe(200);
  const snapshot = await response.json() as Snapshot;
  const choose = (binding: QualificationBinding): QualificationChoice => {
    if (binding.category === "skill") return { evidenceSourceIds: [`evidence:${evidence.skill.source_id}`] };
    if (binding.category === "professional_experience") return { strength: "strong", evidenceSourceIds: [`evidence:${evidence.experience.source_id}`], keywords: ["Synthetic typed operations"] };
    if (binding.category === "language") return { evidenceSourceIds: [`evidence:${evidence.language.source_id}`] };
    return binding.requirement_id === snapshot.education[0]!.requirement_id
      ? { evidenceRoute: "education", evidenceSourceIds: [`evidence:${evidence.education.source_id}`] }
      : { kind: "transferable", evidenceRoute: "equivalent_experience", evidenceSourceIds: [`evidence:${evidence.experience.source_id}`] };
  };
  const assessing = api.post(`/v1/jobs/${posting.job_id}/fit/assess`, { data: assess });
  const batch = await modelCall(app, "fit.qualification-batch");
  const bindings = qualificationBindings(batch);
  expect(bindings).toHaveLength(5);
  expect(new Set(bindings.map((row) => row.category))).toEqual(new Set(["skill", "professional_experience", "education", "language"]));
  expect(bindings.find((row) => row.category === "language")!.permitted_evidence_ids).toEqual([`evidence:${evidence.language.source_id}`]);
  batch.reply(qualificationBatchDecision(batch, choose));
  const accepted = await assessing;
  expect(accepted.status(), await accepted.text()).toBe(200);
  return { posting, profile, snapshot, evidence, choose, texts, fit: await accepted.json() as Fit };
}

test("typed qualifications share one batch, use permitted Profile sections and refresh only manually selected direct demands", async ({ api, app, page }, testInfo) => {
  const seed = await typedJob(api, app, "typed-sections");
  expect(seed.snapshot).toMatchObject({ contract_version: "requirements-v2", status: "complete", education: [{ category: "education" }, { category: "education" }], languages: [{ category: "language" }] });
  expect(seed.fit.score).toMatchObject({ score: 9, formula_version: "requirement-fit-v3-equal", summary: { assessed_count: 5, supported_count: 5, qualification_coverage: 0.89 } });
  expect(seed.fit.score!.assessments.map((row) => row.contribution.max_points)).toEqual([1, 1, 1, 1, 1]);
  expect(seed.fit.score!.assessments.map((row) => row.wording_support)).toEqual(["section", "section", "section", "section", "section"]);
  expect(seed.fit.coverage.wording_gaps).toEqual([]);
  expect(operations(app)).toEqual(["requirements.extract", "requirements.match_catalog", "fit.qualification-batch"]);
  const callsBeforeName = app.external.calls.length;
  await page.goto(`/jobs/${seed.posting.job_id}?jobTab=fit`);
  const assessments = page.getByRole("list", { name: "Requirement assessments", exact: true });
  await expect(assessments.getByRole("article", { name: "Requirement 3", exact: true })).toContainText("Engineering degree · Subjects: Engineering");
  await expect(assessments.getByRole("article", { name: "Requirement 4", exact: true })).toContainText("Engineering degree · Alternative: Equivalent professional experience");
  await expect(assessments.getByRole("article", { name: "Requirement 5", exact: true })).toContainText("English · Proficiency: Professional working proficiency");
  for (const [index, row] of seed.fit.score!.assessments.entries()) {
    if (row.category === "education" || row.category === "language") {
      await expect(assessments.getByRole("article", { name: `Requirement ${index + 1}`, exact: true })).not.toContainText(row.definition);
    }
  }
  const fitPanel = page.getByRole("region", { name: "Person fit", exact: true });
  const providerHelp = page.getByRole("button", { name: "Help for Prepare resume", exact: true });
  await expect(providerHelp).toBeVisible();
  await providerHelp.focus();
  await providerHelp.press("Enter");
  await expect(page.getByRole("dialog", { name: "Prepare resume explanation", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  const fitHelp = fitPanel.getByRole("button", { name: "Help for Person fit", exact: true });
  await expect(fitPanel.getByText(/Compares saved Profile evidence/)).toHaveCount(0);
  await fitHelp.hover();
  await expect(page.getByRole("dialog", { name: "Person fit explanation", exact: true })).toBeVisible();
  const scoreHelp = fitPanel.getByRole("button", { name: "Help for Fit score", exact: true });
  await scoreHelp.hover();
  const scoreDocs = page.getByRole("link", { name: "How JobCtrl calculates Fit", exact: true });
  await expect(scoreDocs).toBeVisible();
  await scoreDocs.hover();
  await expect(scoreDocs).toHaveAttribute("href", /#how-the-score-is-calculated$/);
  await page.mouse.move(0, 0);
  await expect(scoreDocs).toBeHidden();
  const firstAssessment = assessments.getByRole("article", { name: "Requirement 1", exact: true });
  await expect(firstAssessment.getByText("Requirement", { exact: true })).toBeVisible();
  await expect(firstAssessment.getByRole("heading", { name: "Assessment", exact: true })).toBeVisible();
  const match = firstAssessment.locator('[data-slot="status-badge"]');
  await expect(match).toHaveText("Matched");
  await expect(match).toHaveAttribute("data-status-tone", "ok");
  expect((await json<Fit>(api, "get", `/v1/jobs/${seed.posting.job_id}/fit`)).score).toEqual(seed.fit.score);
  expect(app.external.calls).toHaveLength(callsBeforeName);
  await testInfo.attach("typed-readable-direct-demands", { contentType: "image/png", body: await page.screenshot({ fullPage: true }) });
  const identityOnly = await json<Profile>(api, "get", "/v1/profile");
  identityOnly.profile.personal.full_name = "Synthetic Updated Display Name";
  await json(api, "patch", "/v1/profile", { expectedProfileVersion: identityOnly.profileVersion, profile: identityOnly.profile });
  expect((await json<Fit>(api, "get", `/v1/jobs/${seed.posting.job_id}/fit`)).current).toBe(true);
  expect(app.external.calls).toHaveLength(callsBeforeName);
  const catalog = await json<{ requirements: { requirement_id: string; category: string }[] }>(api, "get", "/v1/requirements");
  expect(catalog.requirements.map((row) => row.category).sort()).toEqual(["professional_experience", "skill"]);
  for (const row of [...seed.snapshot.education, ...seed.snapshot.languages]) expect(row.requirement_id).toMatch(/^requirements-v2:direct:/);

  // A second occurrence of an equivalent skill changes no arithmetic. Direct
  // demands remain job-local, so only those three items need new qualification.
  const duplicate = await captureReusePosting(api, "typed-duplicate", [...seed.texts, "Demonstrate the same Python programming skill."].join("\n"));
  const extracting = api.post(`/v1/jobs/${duplicate.job_id}/requirements`, { data: { expected_posting_revision: duplicate.revision, expected_revision: 0 } });
  const extraction = await modelCall(app, "requirements.extract");
  extraction.reply(typedExtraction(extraction, {
    requirements: [
      { localId: "python", text: seed.texts[0]!, category: "skill" },
      { localId: "operations", text: seed.texts[1]!, category: "professional_experience" },
      { localId: "python-again", text: "Demonstrate the same Python programming skill.", category: "skill" },
    ],
    education: [{ text: seed.texts[2]!, qualification: "Engineering degree" }, { text: seed.texts[3]!, qualification: "Engineering degree", alternative: "Equivalent professional experience" }],
    languages: [{ text: seed.texts[4]!, language: "English", proficiency: "Professional working proficiency" }],
  }));
  const matching = await modelCall(app, "requirements.match_catalog");
  matching.reply(catalogMatching(matching, {
    python: { verdict: "equivalent", requirementId: seed.snapshot.requirements[0]!.requirement_id, demandDefinition: seed.texts[0]! },
    operations: { verdict: "equivalent", requirementId: seed.snapshot.requirements[1]!.requirement_id },
    "python-again": { verdict: "equivalent", requirementId: seed.snapshot.requirements[0]!.requirement_id, demandDefinition: seed.texts[0]! },
  }));
  const duplicateResponse = await extracting;
  expect(duplicateResponse.status(), await duplicateResponse.text()).toBe(200);
  const duplicateSnapshot = await duplicateResponse.json() as Snapshot;
  const assessing = api.post(`/v1/jobs/${duplicate.job_id}/fit/assess`, { data: assess });
  const directBatch = await modelCall(app, "fit.qualification-batch");
  expect((directBatch.body["context"] as { requirements: QualificationBinding[] }).requirements.map((row) => row.category).sort()).toEqual(["education", "education", "language"]);
  directBatch.reply(qualificationBatchDecision(directBatch, (binding) => binding.category === "language"
    ? { evidenceSourceIds: [`evidence:${seed.evidence.language.source_id}`] }
    : binding.requirement_id === duplicateSnapshot.education[0]!.requirement_id
      ? { evidenceRoute: "education", evidenceSourceIds: [`evidence:${seed.evidence.education.source_id}`] }
      : { kind: "transferable", evidenceRoute: "equivalent_experience", evidenceSourceIds: [`evidence:${seed.evidence.experience.source_id}`] }));
  const duplicateAccepted = await assessing;
  expect(duplicateAccepted.status(), await duplicateAccepted.text()).toBe(200);
  const duplicateFit = await duplicateAccepted.json() as Fit;
  expect(duplicateFit.score).toMatchObject({ score: 9, summary: { assessed_count: 5, qualification_coverage: 0.89 } });
  const beforeSave = app.external.calls.length;
  const profile = await json<Profile>(api, "get", "/v1/profile");
  profile.profile.resume.language_entries[0]!.proficiency = "Elementary proficiency";
  await json(api, "patch", "/v1/profile", { expectedProfileVersion: profile.profileVersion, profile: profile.profile });
  const pending = await json<PendingRefresh>(api, "get", "/v1/fit/refresh/pending");
  expect(await json<Fit>(api, "get", `/v1/jobs/${seed.posting.job_id}/fit`)).toMatchObject({
    current: false, stale_reasons: ["profile_language_evidence_changed"], score: seed.fit.score,
  });
  await expect(page.getByText(/This assessment is out of date\. Profile language evidence changed/)).toBeVisible();
  await json(api, "get", "/v1/fit/requirement-library");
  expect(app.external.calls).toHaveLength(beforeSave);
  expect((await json<{ runs: unknown[] }>(api, "get", "/v1/action-runs?action=fit.refresh")).runs).toEqual([]);
  const run = await startRefresh(api, { ...refreshPayload(pending, [seed.posting.job_id], { max_model_calls: 2, max_requirements: 1 }), prepare_wording: true }, "typed-direct-manual");
  const languageId = seed.snapshot.languages[0]!.requirement_id;
  const languageBatch = await modelCall(app, "fit.qualification-batch");
  expect((languageBatch.body["context"] as { requirements: QualificationBinding[] }).requirements.map((row) => row.requirement_id)).toEqual([languageId]);
  languageBatch.reply(qualificationBatchDecision(languageBatch, () => ({ kind: "missing" })));
  await completed(api, run.runId);
  expect(await json<RefreshOperation>(api, "get", `/v1/fit/refresh/operations/${run.runId}`)).toMatchObject({
    status: "completed", selected_requirement_ids: [languageId],
    counters: { model_calls: 1, requirements_assessed: 1, qualifications_reused: 4 },
  });
  const checkpoint = await app.fitRefreshCheckpoint(run.runId);
  const selection = checkpoint.checkpoints["selection"] as {
    kind: string;
    decision: { requirements: { requirement_id: string; verdict: string }[] };
    fixed_authorities: Record<string, { kind: string }>;
    model_decision: { requirements: unknown[] };
  };
  expect(selection.kind).toBe("structural");
  expect(selection.model_decision.requirements).toEqual([]);
  expect(selection.decision.requirements.map((row) => row.requirement_id).sort()).toEqual(
    [...seed.snapshot.requirements, ...seed.snapshot.education, ...seed.snapshot.languages].map((row) => row.requirement_id).sort(),
  );
  expect(selection.decision.requirements.map((row) => [row.requirement_id, row.verdict]).sort()).toEqual(
    selection.decision.requirements.map((row) => [row.requirement_id, row.requirement_id === languageId ? "affected" : "unchanged"]).sort(),
  );
  expect(Object.values(selection.fixed_authorities).map((row) => row.kind).sort()).toEqual([
    "exact_binding_reuse", "exact_binding_reuse", "exact_binding_reuse", "exact_binding_reuse", "mandatory_reassessment",
  ]);
  const refreshed = await json<Fit>(api, "get", `/v1/jobs/${seed.posting.job_id}/fit`);
  expect(refreshed.score).toMatchObject({ score: 7, summary: { assessed_count: 5, qualification_coverage: 0.69 } });
  expect(refreshed.score!.assessments.find((row) => row.requirement_id === languageId)).toMatchObject({
    kind: "missing", impact_selection_kind: "mandatory_reassessment",
    impact_selection_provenance: { kind: "structural", selection_kind: "mandatory_reassessment" },
  });
  const preservedAuthority = (fit: Fit) => fit.score!.assessments
    .filter((row) => row.requirement_id !== languageId)
    .map((row) => [row.requirement_id, row.assessment_id, row.provenance.receipt_id]).sort();
  expect(preservedAuthority(refreshed)).toEqual(preservedAuthority(seed.fit));
  expect((await json<Fit>(api, "get", `/v1/jobs/${duplicate.job_id}/fit`)).score).toEqual(duplicateFit.score);
  expect(operations(app, beforeSave)).toEqual(["fit.qualification-batch"]);
  await page.goto("/requirements");
  const requirementsTable = page.getByRole("table", { name: "Saved requirements", exact: true });
  await expect(requirementsTable.locator("tbody tr[data-row-id]")).toHaveCount(2);
  await expect(requirementsTable.getByText("Python programming", { exact: true })).toBeVisible();
  await expect(page.getByText("English", { exact: true })).toHaveCount(0);
  await testInfo.attach("typed-reusable-catalog", { contentType: "image/png", body: await page.screenshot() });
});

test("negative Education judgments retain explicit contrary-evidence routes without inferring a missing route", async ({ api, app }) => {
  const seed = await typedJob(api, app, "typed-education-contrary");
  const original = seed.fit.score;
  const profile = await json<Profile>(api, "get", "/v1/profile");
  profile.profile.resume.education_entries[0]!.degree = "General studies certificate";
  await json(api, "patch", "/v1/profile", { expectedProfileVersion: profile.profileVersion, profile: profile.profile });
  const ids = seed.snapshot.education.map((row) => row.requirement_id);
  const before = app.external.calls.length;
  for (const omitRoute of [true, false]) {
    const pending = await json<PendingRefresh>(api, "get", "/v1/fit/refresh/pending");
    const run = await startRefresh(api, { ...refreshPayload(pending, [seed.posting.job_id], { max_model_calls: 2, max_requirements: 2 }),
      prepare_wording: false, prepare_coverage: false }, `typed-education-route-${omitRoute ? "missing" : "explicit"}`);
    const impact = await modelCall(app, "fit.catalog-impact");
    const inputs = impact.body["context"] as { requirements: { requirement_id: string }[] };
    impact.reply(impactPartition(impact, Object.fromEntries(inputs.requirements.map((row) => [row.requirement_id, ids.includes(row.requirement_id) ? "affected" : "unchanged"]))));
    const batch = await modelCall(app, "fit.qualification-batch");
    expect((batch.body["context"] as { requirements: QualificationBinding[] }).requirements.map((row) => row.requirement_id).sort()).toEqual(ids.toSorted());
    batch.reply(qualificationBatchDecision(batch, (binding) => ({
      kind: binding.requirement_id === ids[0] ? "blocked" : "missing",
      evidenceRoute: omitRoute && binding.requirement_id === ids[0] ? null : "education",
      evidenceSourceIds: [`evidence:${seed.evidence.education.source_id}`],
    })));
    if (omitRoute) {
      expect(await terminal(api, run.runId)).toMatchObject({ status: "failed", errorCode: "fit_evidence_route_invalid" });
      expect((await json<Fit>(api, "get", `/v1/jobs/${seed.posting.job_id}/fit`)).score).toEqual(original);
    } else {
      await completed(api, run.runId);
      const accepted = await json<Fit>(api, "get", `/v1/jobs/${seed.posting.job_id}/fit`);
      expect(accepted).toMatchObject({ current: true, score: { score: 6,
        summary: { assessed_count: 5, supported_count: 3, qualification_coverage: 0.57 } } });
      expect(accepted.score!.assessments.filter((row) => row.category === "education").map((row) => ({
        kind: row.kind, evidence_route: row.evidence_route, wording_support: row.wording_support,
        evidence_ids: row.evidence_refs.map((ref) => ref.source_id),
      }))).toEqual(["blocked", "missing"].map((kind) => ({ kind, evidence_route: "education", wording_support: "none",
        evidence_ids: [seed.evidence.education.source_id] })));
    }
  }
  expect(operations(app, before)).toEqual(["fit.catalog-impact", "fit.qualification-batch", "fit.catalog-impact", "fit.qualification-batch"]);
});

test("typed qualification refuses cross-section evidence and unoffered education alternatives without replacing accepted scores", async ({ api, app }) => {
  const seed = await typedJob(api, app, "typed-source-fences");
  const profile = await json<Profile>(api, "get", "/v1/profile");
  profile.profile.resume.experience_entries[0]!.summary = "Operated production services with a reviewed recovery process.";
  profile.profile.resume.skill_categories[0]!.items.push("Source auditing");
  profile.profile.resume.education_entries[0]!.institution = "Synthetic Updated University";
  profile.profile.resume.language_entries[0]!.proficiency = "Full professional proficiency";
  await json(api, "patch", "/v1/profile", { expectedProfileVersion: profile.profileVersion, profile: profile.profile });
  const failures = [
    { category: "skill", evidence: seed.evidence.language, route: null },
    { category: "professional_experience", evidence: seed.evidence.education, route: null },
    { category: "language", evidence: seed.evidence.skill, route: null },
    { category: "education", evidence: seed.evidence.experience, route: "equivalent_experience" as const },
  ];
  for (const failure of failures) {
    const pending = await json<PendingRefresh>(api, "get", "/v1/fit/refresh/pending");
    const run = await startRefresh(api, { ...refreshPayload(pending, [seed.posting.job_id]), prepare_wording: false }, `typed-source-fence-${failure.category}`);
    const impact = await modelCall(app, "fit.catalog-impact");
    const impactInputs = impact.body["context"] as { requirements: { requirement_id: string }[] };
    impact.reply(impactPartition(impact, Object.fromEntries(impactInputs.requirements.map((row) => [row.requirement_id, "affected" as const]))));
    const call = await modelCall(app, "fit.qualification-batch");
    expect(modelSources(call).some((row) => row.source_id === `evidence:${failure.evidence.source_id}`)).toBe(true);
    call.reply(qualificationBatchDecision(call, (binding) => binding.category === failure.category && (binding.category !== "education" || binding.requirement_id === seed.snapshot.education[0]!.requirement_id)
      ? { evidenceSourceIds: [`evidence:${failure.evidence.source_id}`], evidenceRoute: failure.route, wordingSupport: "section" }
      : seed.choose(binding)));
    expect(await terminal(api, run.runId)).toMatchObject({ status: "failed", errorCode: failure.category === "education" ? "fit_evidence_route_invalid" : "fit_evidence_category_invalid" });
    expect((await json<Fit>(api, "get", `/v1/jobs/${seed.posting.job_id}/fit`)).score).toEqual(seed.fit.score);
  }
});

test("an English posting changing to non-English preserves its accepted score as history and refuses fresh qualification", async ({ api, app }) => {
  const seed = await typedJob(api, app, "typed-language-transition");
  expect(await json(api, "get", "/v1/scoring/keywords")).toMatchObject({ keywords: [{ display_keyword: "Synthetic typed operations", job_count: 1 }] });
  const revised = await json<{ revision: number }>(api, "patch", `/v1/jobs/${seed.posting.job_id}`, { expectedRevision: seed.posting.revision, description: "La empresa busca una persona con experiencia para operar sus servicios." });
  const refreshing = api.post(`/v1/jobs/${seed.posting.job_id}/requirements`, { data: { expected_posting_revision: revised.revision, expected_revision: seed.snapshot.revision } });
  const extraction = await modelCall(app, "requirements.extract");
  extraction.reply(typedExtraction(extraction, { classification: "non_english", status: "unsupported_language" }));
  const response = await refreshing;
  expect(response.status(), await response.text()).toBe(200);
  expect(await response.json()).toMatchObject({ status: "unsupported_language", requirements: [], education: [], languages: [] });
  const beforeRefusal = app.external.calls.length;
  expect(await json(api, "get", `/v1/jobs/${seed.posting.job_id}/fit`)).toMatchObject({ current: false, stale_reasons: ["unsupported_posting_language"], score: seed.fit.score });
  const refused = await api.post(`/v1/jobs/${seed.posting.job_id}/fit/assess`, { data: { ...assess, expected_revision: seed.fit.score!.revision } });
  expect(refused.status(), await refused.text()).toBe(409);
  expect(await refused.json()).toMatchObject({ error: { code: "unsupported_posting_language" } });
  const sorted = await json<{ rows: { job: { job_id: string }; scalars: { fit_score: number | null } }[] }>(api, "get", "/v1/jobs/query?sort=fit_score&direction=desc");
  expect(sorted.rows.find((row) => row.job.job_id === seed.posting.job_id)!.scalars.fit_score).toBeNull();
  expect(await json(api, "get", "/v1/jobs/query?minFitScore=1")).toMatchObject({ total: 0, rows: [] });
  expect(await json(api, "get", "/v1/scoring/keywords")).toEqual({ keywords: [] });
  expect(app.external.calls).toHaveLength(beforeRefusal);
});

test("Fit correction forms preserve explicit support routes across missing, section and achievement transitions", async ({ api, app, page }, testInfo) => {
  const seed = await typedJob(api, app, "typed-correction-routes");
  const library = await json<{ roles: { achievements: { achievement_id: string; baseline_variant_id: string; source_refs: { source_id: string }[] }[] }[] }>(api, "get", "/v1/profile/wording");
  const achievement = library.roles[0]!.achievements[0]!;
  const achievementSource = (await json<{ sources: Evidence[] }>(api, "get", "/v1/profile/sources")).sources.find((row) => row.source_id === achievement.source_refs[0]!.source_id)!;
  const requirementId = seed.snapshot.requirements[0]!.requirement_id;
  const before = app.external.calls.length;
  async function openCorrection() {
    await page.goto(`/jobs/${seed.posting.job_id}`);
    const item = page.getByRole("article", { name: "Requirement 1", exact: true });
    await item.locator("summary").filter({ hasText: /^Evidence and assessment details$/ }).click();
    await item.locator("summary").filter({ hasText: /^Correct this requirement assessment$/ }).click();
    return item.locator(".fit-correction form");
  }
  async function saveCorrection(form: Awaited<ReturnType<typeof openCorrection>>, key: string, support: "none" | "section" | "achievement") {
    const saved = page.waitForResponse((response) => new URL(response.url()).pathname === `/v1/fit/requirements/${encodeURIComponent(requirementId)}/correct` && response.request().method() === "POST");
    await form.getByRole("button", { name: "Save requirement correction", exact: true }).click();
    const response = await saved;
    expect(response.status(), await response.text()).toBe(200);
    const body = response.request().postDataJSON();
    expect(body).toMatchObject({ wording_support: support, evidence_route: null, eligibility: "unknown", blocker_category: null, warning_category: null, achievement_ids: support === "achievement" ? [achievement.achievement_id] : [] });
    if (support === "achievement") expect(body.evidence_refs).toContainEqual(expect.objectContaining({ source_id: achievementSource.source_id, quote: achievementSource.text.slice(0, 160) }));
    else expect(body.evidence_refs).toContainEqual(expect.objectContaining({ source_id: seed.evidence.skill.source_id }));
    const pending = await json<PendingRefresh>(api, "get", "/v1/fit/refresh/pending");
    const run = await startRefresh(api, { ...refreshPayload(pending, [seed.posting.job_id], { max_model_calls: 1, max_requirements: 0 }), prepare_wording: false }, key);
    if (support === "achievement") {
      const coverage = await modelCall(app, "fit.wording-coverage-grouped");
      coverage.reply(groupedCoverageDecision(coverage, { evidenceSourceId: `evidence:${achievementSource.source_id}`, status: "covered", action: "reuse_approved", reusableVariantId: achievement.baseline_variant_id }));
    }
    await completed(api, run.runId);
    expect((await json<Fit>(api, "get", `/v1/jobs/${seed.posting.job_id}/fit`)).current).toBe(true);
  }
  let form = await openCorrection();
  await form.getByRole("combobox", { name: "Qualification", exact: true }).selectOption("missing");
  await form.getByRole("textbox", { name: "Reason", exact: true }).fill("The saved source does not establish this skill; this is an explicit user correction.");
  await saveCorrection(form, "typed-correction-missing", "none");
  form = await openCorrection();
  await form.getByRole("combobox", { name: "Qualification", exact: true }).selectOption("matched");
  await form.getByRole("textbox", { name: "Reason", exact: true }).fill("The exact retained structured Skills source establishes this skill; this is an explicit user correction.");
  const postsBeforeValidation = app.external.calls.length;
  await form.getByRole("button", { name: "Save requirement correction", exact: true }).click();
  await expect(form.locator("..").getByRole("alert")).toContainText("Choose whether the factual support comes from a Profile section or an achievement.");
  expect(app.external.calls).toHaveLength(postsBeforeValidation);
  await form.getByRole("combobox", { name: /^Factual support route/ }).selectOption("section");
  await saveCorrection(form, "typed-correction-section", "section");
  form = await openCorrection();
  await form.getByRole("combobox", { name: /^Factual support route/ }).selectOption("achievement");
  const source = form.locator("details").filter({ hasText: achievementSource.source_id }).first();
  await source.locator("summary").click();
  await source.getByRole("textbox", { name: "Quote from this source", exact: true }).fill(achievementSource.text.slice(0, 160));
  await form.getByRole("group", { name: "Supported achievements", exact: true }).getByRole("checkbox").first().check();
  await form.getByRole("textbox", { name: "Reason", exact: true }).fill("The cited authored achievement establishes this skill and selects its exact saved wording support.");
  await saveCorrection(form, "typed-correction-achievement", "achievement");
  expect(operations(app, before)).toEqual(["fit.wording-coverage-grouped"]);
  await testInfo.attach("typed-correction-routes", { contentType: "image/png", body: await page.screenshot() });
});

for (const classification of ["non_english", "english"] as const) {
  test(`preparation terminally skips ${classification === "english" ? "an English posting with no demands and records no score" : "a non-English posting without translating or scoring"}`, async ({ api, app }) => {
    await createBaseline(api);
    const posting = await captureReusePosting(api, `typed-empty-${classification}`, classification === "english" ? "This is a synthetic company introduction." : "Esta empresa presenta su equipo y busca una persona para el puesto.");
    const run = await action(api, "preparation.run", { recipe: "prepare", scope: "selected", job_ids: [posting.job_id], limit: 1, resume_mode: "tailored" });
    const extraction = await modelCall(app, "requirements.extract");
    extraction.reply(typedExtraction(extraction, { classification, status: classification === "english" ? "complete" : "unsupported_language" }));
    await completed(api, run.runId);
    const result = await json<{ status: string; steps: { stage: string; status: string; result: Record<string, unknown> | null }[] }>(api, "get", `/v1/preparation/runs/${run.runId}`);
    expect(result.status).toBe("succeeded");
    expect(result.steps.find((row) => row.stage === "compose")).toMatchObject({ status: "skipped", result: { skip: classification === "english" ? "no_extractable_requirements" : "unsupported_posting_language" } });
    const fit = await json<Fit>(api, "get", `/v1/jobs/${posting.job_id}/fit`);
    if (classification === "english") expect(fit.score).toMatchObject({ score: null, fit_band: null, summary: { assessed_count: 0, qualification_coverage: null } });
    else expect(fit.score).toBeNull();
    expect((await json<{ resumes: unknown[] }>(api, "get", `/v1/resumes?jobId=${posting.job_id}`)).resumes).toEqual([]);
    expect(operations(app)).toEqual(["requirements.extract"]);
  });
}
