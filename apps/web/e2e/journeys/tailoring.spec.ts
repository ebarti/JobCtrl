import { createHash } from "node:crypto";
import type { Request, Route } from "@playwright/test";
import {
  test,
  expect,
  json,
  modelCall,
  completed,
  action,
  type ExternalCall,
} from "../harness/fixtures.js";
import {
  acceptBaseline,
  baseline,
  createBaseline,
  createPosting,
  current,
  getResume,
  type Library,
  type Profile,
  type Resume,
} from "./core-data.js";
import { catalogMatching, typedExtraction } from "./requirements-data.js";
import { qualificationBatchDecision } from "./qualification-data.js";
import {
  createScoredFit,
  groupedCoverageDecision,
  type GroupedCoverageContext,
} from "./fit-data.js";
import { acceptReuseRequirements, captureReusePosting } from "./reuse-data.js";

type Source = { source_id: string; text: string };
type Fit = {
  current: boolean;
  score: { score: number; revision: number };
  coverage: { wording_gaps: unknown[] };
};
const sources = (call: ExternalCall) => call.body["sources"] as Source[];
const citations = (values: Source[]) =>
  values.map((source) => ({ source_id: source.source_id, quote: source.text }));

test("a tailored draft stays current across an unused approval and detects a changed selection", async ({
  api, app, page,
}, testInfo) => {
  const { posting, profile, library, fit } = await createScoredFit(api, app, "legacy-editorial-freshness");
  const achievement = library.roles[0]!.achievements[0]!;
  const draft = (await json<{ resume: Resume }>(api, "post", "/v1/resumes", {
    job_id: posting.job_id, expected_profile_revision: profile.profileVersion, mode: "tailored",
  })).resume;
  expect(current(draft).fixed_wording_coverage).toBeUndefined();
  const rendered = (await json<{ resume: Resume }>(api, "post", `/v1/resumes/${draft.resume_id}/render`, {
    expected_version: draft.version,
  })).resume;
  const revision = current(rendered);
  const artifact = revision.renders[0]!;
  const pdfPath = `/v1/resumes/${draft.resume_id}/export?format=pdf&artifact_id=${artifact.artifact_id}`;
  const originalPdf = await api.get(pdfPath);
  expect(originalPdf.status()).toBe(200);
  const originalBytes = await originalPdf.body();
  expect(originalBytes.subarray(0, 5).toString()).toBe("%PDF-");
  const listPath = `/v1/resumes?jobId=${posting.job_id}`;

  const beforeApproval = app.external.calls.length;
  const approveAlternative = async (target: typeof achievement, text: string) => {
    const saved = await json<Library>(api, "get", "/v1/profile/wording");
    const proposed = await json<Library>(api, "post", "/v1/profile/wording", {
      expectedProfileVersion: saved.profileVersion, achievementId: target.achievement_id, sourceRefs: target.source_refs, text,
    });
    const variant = proposed.variants.find((row) => row.text === text)!;
    await json<Library>(api, "post", `/v1/profile/wording/${variant.variant_id}/decision`, {
      expectedProfileVersion: proposed.profileVersion, expectedVariantRevision: variant.revision,
      exactText: variant.text, decision: "approve",
    });
  };
  const unused = library.roles[1]!.achievements[0]!;
  expect(revision.selected_variants.map(row => row.achievement_id)).not.toContain(unused.achievement_id);
  await approveAlternative(unused, "Built tools to verify versioned data imports.");
  const startedAt = performance.now();
  const detail = await getResume(api, draft.resume_id);
  const detailMs = Math.round(performance.now() - startedAt);
  const startedListing = performance.now();
  const list = await json<{ resumes: Resume[] }>(api, "get", listPath);
  const listMs = Math.round(performance.now() - startedListing);
  await testInfo.attach("tailored-draft-read-timing", {
    body: JSON.stringify({ detailMs, listMs }), contentType: "application/json",
  });
  for (const saved of [detail, list.resumes[0]!]) {
    expect(saved).toMatchObject({ version: rendered.version, current_revision: revision.revision_id,
      composition_freshness: { current: true, stale_reasons: [] } });
    expect(current(saved)).toEqual(revision);
  }
  await page.goto(`/jobs/${posting.job_id}?jobTab=resume`);
  await expect(page.getByRole("tab", { name: "Resume", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByText("Recorded profile, coverage or current wording changed.", { exact: false })).toHaveCount(0);
  expect(await json(api, "get", `/v1/jobs/${posting.job_id}/fit`)).toMatchObject({ current: true, score: fit.score });
  const acceptPath = `/v1/resumes/${draft.resume_id}/accept`;
  const accepted = (await json<{ resume: Resume }>(api, "post", acceptPath, {
    expected_version: rendered.version, override_review: false,
  })).resume;
  expect(accepted.accepted_revision_id).toBe(revision.revision_id);
  expect(app.external.calls.slice(beforeApproval).filter((call) => call.path === "/model")).toHaveLength(0);

  const changedText = "Implemented a durable recovery process for an operational workflow.";
  const selected = await app.restartWorker(undefined, async () => {
    await approveAlternative(achievement, changedText);
    const historical = await getResume(api, draft.resume_id);
    expect(historical).toMatchObject({ accepted_revision_id: revision.revision_id,
      composition_freshness: { current: false, stale_reasons: expect.arrayContaining(["profile_changed"]) } });
    expect(historical.acceptances).toEqual(accepted.acceptances);
    const refused = await api.post(acceptPath, { data: { expected_version: historical.version, override_review: false } });
    expect(refused.status()).toBe(409);
    expect(await refused.json()).toMatchObject({ error: { code: "profile_revision_conflict" } });
    const exactAccepted = await api.get(`/v1/resumes/${draft.resume_id}/export?format=pdf&accepted=true`);
    expect(exactAccepted.status()).toBe(200);
    expect(await exactAccepted.body()).toEqual(originalBytes);
  });
  expect(selected.current).not.toBe(selected.previous);
  const updated = await json<Library>(api, "get", "/v1/profile/wording");
  const alternative = updated.variants.find(row => row.text === changedText)!;
  const replacement = (await json<{ resume: Resume }>(api, "post", "/v1/resumes", {
    job_id: posting.job_id, expected_profile_revision: updated.profileVersion, mode: "tailored",
  })).resume;
  expect(current(replacement).selected_variants.map((row) => row.variant_id)).toContain(alternative.variant_id);
});

test("legacy draft editing and explicit wording approval retain the accepted PDF after other approvals", async ({ api, app }) => {
  const { posting, profile, library } = await createScoredFit(api, app, "legacy-editorial-edit");
  const achievement = library.roles[0]!.achievements[0]!;
  const draft = (await json<{ resume: Resume }>(api, "post", "/v1/resumes", {
    job_id: posting.job_id, expected_profile_revision: profile.profileVersion, mode: "tailored",
  })).resume;
  const path = `/v1/resumes/${draft.resume_id}`;
  const rendered = (await json<{ resume: Resume }>(api, "post", `${path}/render`, {
    expected_version: draft.version,
  })).resume;
  const accepted = (await json<{ resume: Resume }>(api, "post", `${path}/accept`, {
    expected_version: rendered.version, override_review: false,
  })).resume;
  const original = current(accepted);
  expect(original.fixed_wording_coverage).toBeUndefined();
  const pdfPath = `${path}/export?format=pdf&accepted=true`;
  const pdf = await api.get(pdfPath);
  expect(pdf.status()).toBe(200);
  const bytes = await pdf.body();

  const calls = app.external.calls.length;
  const approveAlternative = async (text: string) => {
    const saved = await json<Library>(api, "get", "/v1/profile/wording");
    const proposed = await json<Library>(api, "post", "/v1/profile/wording", {
      expectedProfileVersion: saved.profileVersion, achievementId: achievement.achievement_id,
      sourceRefs: achievement.source_refs, text,
    });
    const variant = proposed.variants.find((row) => row.text === text)!;
    await json(api, "post", `/v1/profile/wording/${variant.variant_id}/decision`, {
      expectedProfileVersion: proposed.profileVersion, expectedVariantRevision: variant.revision,
      exactText: variant.text, decision: "approve",
    });
  };
  await approveAlternative("Implemented a documented recovery process for an operational workflow.");
  const saved = (await json<{ resume: Resume }>(api, "post", `${path}/edit`, {
    expected_version: accepted.version, document: original.document,
  })).resume;
  expect(current(saved)).toMatchObject({ mechanical: { status: "valid" }, selected_variants: original.selected_variants });

  const changedText = "Implemented a workflow service with a documented recovery process.";
  const editedDocument = structuredClone(original.document);
  editedDocument.experience[0]!.bullets[0]!.text = changedText;
  const dirty = (await json<{ resume: Resume }>(api, "post", `${path}/edit`, {
    expected_version: saved.version, document: editedDocument,
  })).resume;
  expect(current(dirty).mechanical.status).toBe("invalid");
  await approveAlternative("Implemented the workflow service and documented how to recover it.");
  const approvePath = `${path}/approve-edits`;
  const approved = (await json<{ resume: Resume }>(api, "post", approvePath, {
    expected_version: dirty.version, user_confirmed: true,
  })).resume;
  expect(current(approved)).toMatchObject({ mechanical: { status: "valid" }, renders: [] });
  expect(current(approved).selected_variants[0]).toMatchObject({
    achievement_id: achievement.achievement_id, text: changedText, approval_id: expect.any(String),
  });

  const changedFact = structuredClone(current(approved).document);
  changedFact.personal.full_name = "Different Synthetic Name";
  const notApproved = (await json<{ resume: Resume }>(api, "post", `${path}/edit`, {
    expected_version: approved.version, document: changedFact,
  })).resume;
  const approve = (version: number) => api.post(approvePath, { data: { expected_version: version, user_confirmed: true } });
  const factRefusal = await approve(notApproved.version);
  expect(factRefusal.status()).toBe(422);
  expect(await factRefusal.json()).toMatchObject({ error: { code: "profile_fact_edit_requires_profile_save" } });

  const latest = await json<Profile>(api, "get", "/v1/profile");
  await json(api, "patch", "/v1/profile", { expectedProfileVersion: latest.profileVersion,
    profile: { ...latest.profile, resume: { ...latest.profile.resume,
      language_entries: [{ id: "changed-language", language: "English", proficiency: "Fluent" }] } } });
  const staleRefusal = await approve(notApproved.version);
  expect(staleRefusal.status()).toBe(409);
  expect(await staleRefusal.json()).toMatchObject({ error: { code: "profile_revision_conflict" } });
  const stillAccepted = await getResume(api, draft.resume_id);
  expect(stillAccepted).toMatchObject({ version: notApproved.version, accepted_revision_id: original.revision_id,
    acceptances: accepted.acceptances });
  expect(await (await api.get(pdfPath)).body()).toEqual(bytes);
  expect(app.external.calls.slice(calls).filter((call) => call.path === "/model")).toHaveLength(0);
});

test("Fit retries a Profile change during grouped wording coverage before resume preparation", async ({ api, app }) => {
  const { posting, library, fit } = await createScoredFit(api, app, "coverage-profile-retry");
  const achievement = library.roles[0]!.achievements[0]!;
  const evidenceSourceId = `evidence:${achievement.source_refs[0]!.source_id}`;
  const coverageCallsBefore = app.external.calls.length;
  const assessing = api.post(`/v1/jobs/${posting.job_id}/fit/assess`, {
    data: { expected_revision: fit.score.revision, prepare_wording: false, prepare_coverage: true },
  });
  const replyWithApprovedWording = (call: ExternalCall) => call.reply(groupedCoverageDecision(call, {
    evidenceSourceId,
    status: "covered",
    action: "reuse_approved",
    reusableVariantId: achievement.baseline_variant_id,
  }));
  const staleCoverage = await modelCall(app, "fit.wording-coverage-grouped");
  const before = await json<Profile>(api, "get", "/v1/profile");
  const languages = [{ id: "language-new", language: "English", proficiency: "Fluent" }];
  const saved = await json<Profile>(api, "patch", "/v1/profile", {
    expectedProfileVersion: before.profileVersion,
    profile: { ...before.profile, resume: { ...before.profile.resume, language_entries: languages } },
  });
  expect(saved.profileVersion).toBe(before.profileVersion + 1);
  replyWithApprovedWording(staleCoverage);
  const freshCoverage = await modelCall(app, "fit.wording-coverage-grouped");
  const binding = (freshCoverage.body["context"] as GroupedCoverageContext).binding;
  expect(binding.requirements.map((row) => row.assessment_id)).toEqual(fit.score!.assessments.map((row) => row.assessment_id));
  replyWithApprovedWording(freshCoverage);
  const coverage = await assessing;
  expect(coverage.status(), await coverage.text()).toBe(200);
  expect(await coverage.json()).toMatchObject({ coverage_preparation: { assessed_relations: 1 } });
  const run = await action(api, "preparation.run", {
    recipe: "prepare", scope: "selected", job_ids: [posting.job_id], resume_mode: "tailored",
  });
  await completed(api, run.runId);
  expect(app.external.calls.slice(coverageCallsBefore).filter((call) => call.path === "/model")
    .map((call) => call.body["operation"])).toEqual(["fit.wording-coverage-grouped", "fit.wording-coverage-grouped"]);
  expect(await json(api, "get", `/v1/jobs/${posting.job_id}/fit`)).toMatchObject({ current: true, score: fit.score });
  const { resumes } = await json<{ resumes: Resume[] }>(api, "get", `/v1/resumes?jobId=${posting.job_id}`);
  const composed = current(resumes[0]!);
  expect(composed.document.languages).toEqual(languages);
  expect(composed.renders).toHaveLength(1);
});

test("Fit retains grouped wording coverage across two unrelated Requirements publications before resume preparation", async ({ api, app }) => {
  const { posting, library, fit, requirements } = await createScoredFit(api, app, "coverage-catalog-retry");
  const settings = await json<{ revision: number }>(api, "get", "/v1/settings");
  // The scoring and Requirements lanes can overlap when no monetary cap serializes them.
  await json(api, "patch", "/v1/settings", { expectedRevision: settings.revision, dailyBudgetUsd: 0 });
  const achievement = library.roles[0]!.achievements[0]!;
  const replyWithApprovedWording = (call: ExternalCall) => call.reply(groupedCoverageDecision(call, {
    evidenceSourceId: `evidence:${achievement.source_refs[0]!.source_id}`,
    status: "covered",
    action: "reuse_approved",
    reusableVariantId: achievement.baseline_variant_id,
  }));
  const before = app.external.calls.length;
  const assessing = api.post(`/v1/jobs/${posting.job_id}/fit/assess`, {
    data: { expected_revision: fit.score.revision, prepare_wording: false, prepare_coverage: true },
  });
  const held = await modelCall(app, "fit.wording-coverage-grouped");
  for (const demand of [
    { localId: "databases", text: "Administer managed database backups." },
    { localId: "volumes", text: "Maintain water treatment equipment." },
  ]) {
    const peer = await captureReusePosting(api, `coverage-catalog-peer-${demand.localId}`, demand.text);
    await acceptReuseRequirements(api, app, peer, [demand], { [demand.localId]: { verdict: "new" } });
  }
  expect(await json(api, "get", `/v1/jobs/${posting.job_id}/requirements`))
    .toMatchObject({ revision: requirements.revision, stale: false });
  replyWithApprovedWording(held);
  const coverage = await assessing;
  expect(coverage.status(), await coverage.text()).toBe(200);
  expect(await coverage.json()).toMatchObject({ coverage_preparation: { assessed_relations: 1 } });
  const run = await action(api, "preparation.run", {
    recipe: "prepare", scope: "selected", job_ids: [posting.job_id], resume_mode: "tailored",
  });
  await completed(api, run.runId);
  expect(app.external.calls.slice(before).filter((call) => call.path === "/model").map((call) => call.body["operation"]))
    .toEqual(["fit.wording-coverage-grouped", "requirements.extract", "requirements.match_catalog",
      "requirements.extract", "requirements.match_catalog"]);
  expect(await json(api, "get", `/v1/jobs/${posting.job_id}/fit`)).toMatchObject({ current: true, score: fit.score });
  const { resumes } = await json<{ resumes: Resume[] }>(api, "get", `/v1/resumes?jobId=${posting.job_id}`);
  expect(current(resumes[0]!).renders).toHaveLength(1);
});

test("editing, deferring and rejecting alternatives preserve the current wording and accepted PDF", async ({ api, app, page }) => {
  const { library } = await createBaseline(api);
  const achievement = library.roles[0]!.achievements[0]!;
  const original = library.variants.find(row => row.variant_id === achievement.baseline_variant_id)!;
  const job = await createPosting(api, "wording-decisions");
  const accepted = await acceptBaseline(api, job.job_id, library.profileVersion);
  const exportPdf = async () => {
    const response = await api.get(`/v1/resumes/${accepted.resume_id}/export?format=pdf&accepted=true`);
    expect(response.status()).toBe(200);
    return response.body();
  };
  const bytes = await exportPdf();
  const path = "/v1/profile/wording";
  const read = () => json<Library>(api, "get", path);
  const card = (text: string) => page.getByRole("article").filter({ has: page.getByText(text, { exact: true }) });
  for (const [decision, status, draft] of [
    ["Defer", "deferred", "Documented recovery for the workflow service."],
    ["Reject", "rejected", "Implemented a workflow service and documented recovery."],
  ] as const) {
    const proposed = await json<Library>(api, "post", path, {
      expectedProfileVersion: (await read()).profileVersion, achievementId: achievement.achievement_id,
      sourceRefs: achievement.source_refs, text: draft,
    });
    const variant = proposed.variants.find(row => row.text === draft)!;
    const latest = async () => (await read()).variants.find(row => row.variant_id === variant.variant_id);
    await page.goto("/profile");
    let text: string = draft;
    if (decision === "Defer") {
      text = "Documented the recovery process for the durable workflow service.";
      await card(draft).getByRole("button", { name: "Edit draft", exact: true }).click();
      await card(draft).getByLabel("Wording text").fill(text);
      await card(draft).getByRole("button", { name: "Save wording draft" }).click();
      await expect.poll(latest).toMatchObject({
        text, status: "pending", revision: variant.revision + 1, approval_id: null, source_refs: achievement.source_refs,
      });
    }
    await card(text).getByRole("button", { name: decision, exact: true }).click();
    await expect.poll(latest).toMatchObject({ text, status, approval_id: null });
    await page.reload();
    const saved = await read();
    expect(saved.variants.find(row => row.variant_id === original.variant_id)).toEqual(original);
    expect(saved.variants.filter(row => row.achievement_id === achievement.achievement_id && row.status === "approved"))
      .toEqual([original]);
    expect(await exportPdf()).toEqual(bytes);
  }
  expect(app.external.calls.filter(call => call.path === "/model")).toEqual([]);
});

test("a tailored draft uses the relevant approved wording and a failed refresh retains the accepted PDF", async ({
  page,
  api,
  app,
}, testInfo) => {
  const { library } = await createBaseline(api);
  const settings = await json<{ revision: number }>(api, "get", "/v1/settings");
  await json(api, "patch", "/v1/settings", {
    expectedRevision: settings.revision,
    resumeMode: "tailored",
  });
  const achievement = library.roles[0]!.achievements[0]!;
  const evidenceId = `evidence:${achievement.source_refs[0]!.source_id}`;
  const posting = await createPosting(api, "tailoring");
  await page.goto(`/jobs/${posting.job_id}`);
  await page
    .locator("summary")
    .filter({ hasText: /^Posting, availability and requirement details$/ })
    .click();
  await page
    .getByRole("button", { name: "Extract requirements", exact: true })
    .click();
  const extraction = await modelCall(app, "requirements.extract");
  const postingSource = sources(extraction)[0]!;
  extraction.reply(typedExtraction(extraction, { requirements: [{
    localId: "recovery", text: postingSource.text, definition: "Implement durable workflow recovery",
  }] }));
  const matching = await modelCall(app, "requirements.match_catalog");
  matching.reply(catalogMatching(matching, { recovery: { verdict: "new" } }));
  // Wait on the public accepted requirements state rather than a UI delay.
  await expect
    .poll(
      async () =>
        (
          await json<{ revision: number } | null>(
            api,
            "get",
            `/v1/jobs/${posting.job_id}/requirements`,
          )
        )?.revision,
    )
    .toBe(1);

  // Prepare the factual state through its real public owner while keeping
  // wording admission explicit. The primary Prepare resume flow is exercised
  // below once the reviewed wording has current source-bound coverage.
  const scoring = api.post(`/v1/jobs/${posting.job_id}/fit/assess`, {
    data: {
      expected_revision: 0,
      prepare_wording: false,
      prepare_coverage: true,
    },
  });
  const qualification = await modelCall(app, "fit.qualification-batch");
  const fact = sources(qualification).find(
    (source) => source.source_id === evidenceId,
  )!;
  expect(fact).toBeTruthy();
  qualification.reply(qualificationBatchDecision(qualification, () => ({
    achievementIds: [achievement.achievement_id], evidenceSourceIds: [fact.source_id], keywords: ["durable workflows"],
  })));
  const baselineCoverage = await modelCall(app, "fit.wording-coverage-grouped");
  baselineCoverage.reply(
    groupedCoverageDecision(baselineCoverage, {
      evidenceSourceId: evidenceId,
      status: "not_covered",
      action: "propose_wording",
      gapRequirementIds: (
        baselineCoverage.body["context"] as GroupedCoverageContext
      ).binding.requirements.map((row) => row.requirement_id),
    }),
  );
  expect((await scoring).status()).toBe(200);
  await expect(page.getByText("Score 10/10", { exact: true })).toBeVisible();
  const beforeWording = await json<Fit>(
    api,
    "get",
    `/v1/jobs/${posting.job_id}/fit`,
  );
  expect(beforeWording.current).toBe(true);
  expect(beforeWording.score.score).toBe(10);
  expect(beforeWording.coverage.wording_gaps).not.toHaveLength(0);

  // The job-scoped action refreshes numeric Fit. The evidence map owns the
  // explicit Profile-wide wording update, with only this job in the fixture.
  await page.goto("/evidence-map");
  const firstManualAdmission = page.waitForResponse(
    (response) =>
      response.url() === `${app.baseURL}/v1/actions/fit.refresh` &&
      response.request().method() === "POST",
  );
  await page
    .getByRole("region", { name: "Affected matches", exact: true })
    .getByRole("button", { name: "Update affected matches", exact: true })
    .click();
  const firstManualResponse = await firstManualAdmission;
  const wordingAdmittedAt = performance.now();
  expect(firstManualResponse.status()).toBe(202);
  expect(firstManualResponse.request().postDataJSON()).toMatchObject({ job_ids: [posting.job_id], prepare_wording: true });
  const firstManualRun = (await firstManualResponse.json()) as {
    runId: string;
  };
  const authoring = await modelCall(app, "profile.wording_authoring");
  const alternative =
    "Built durable workflow recovery with documented operational ownership.";
  authoring.reply({
    support: "supported",
    text: alternative,
    rationale:
      "The proposed expression stays within the cited authored achievement.",
    citations: citations(sources(authoring)),
  });
  await completed(api, firstManualRun.runId);
  let proposed: Library | undefined;
  await expect
    .poll(async () => {
      proposed = await json<Library>(api, "get", "/v1/profile/wording");
      return proposed.variants.find((variant) => variant.text === alternative)
        ?.status;
    })
    .toBe("pending");
  const proposedVariant = proposed!.variants.find(
    (variant) => variant.text === alternative,
  )!;
  const pendingAt = performance.now();
  expect(proposedVariant.approval_id).toBeNull();
  expect(
    (await json<Fit>(api, "get", `/v1/jobs/${posting.job_id}/fit`)).score.score,
  ).toBe(10);

  await page.goto("/profile");
  const wording = page.getByRole("article").filter({
    has: page.getByText(alternative, { exact: true }),
  });
  await expect(wording.getByText(alternative, { exact: true })).toBeVisible();
  const visibleAt = performance.now();
  await testInfo.attach("wording-preparation-timing", {
    body: JSON.stringify({
      provider: "controlled",
      admissionToPendingMs: Math.round(pendingAt - wordingAdmittedAt),
      admissionToVisibleMs: Math.round(visibleAt - wordingAdmittedAt),
    }),
    contentType: "application/json",
  });
  await wording
    .getByRole("button", { name: "Approve exact wording", exact: true })
    .click();
  let approved: Library | undefined;
  await expect
    .poll(async () => {
      approved = await json<Library>(api, "get", "/v1/profile/wording");
      return approved.variants.find(
        (variant) => variant.variant_id === proposedVariant.variant_id,
      )?.status;
    })
    .toBe("approved");
  expect(
    approved!.variants.find(
      (variant) => variant.variant_id === proposedVariant.variant_id,
    )!.approval_id,
  ).toBeTruthy();

  const beforeRefresh = app.external.calls.length;
  await page.goto("/evidence-map");
  const refreshPanel = page.getByRole("region", {
    name: "Affected matches",
    exact: true,
  });
  await refreshPanel
    .getByRole("button", { name: "Dismiss completed update", exact: true })
    .click();
  const coverageAdmission = page.waitForResponse(
    (response) =>
      response.url() === `${app.baseURL}/v1/actions/fit.refresh` &&
      response.request().method() === "POST",
  );
  await refreshPanel
    .getByRole("button", { name: "Update affected matches", exact: true })
    .click();
  const coverageResponse = await coverageAdmission;
  expect(coverageResponse.status()).toBe(202);
  expect(coverageResponse.request().postDataJSON()).toMatchObject({ job_ids: [posting.job_id], prepare_wording: true });
  const coverageRun = (await coverageResponse.json()) as { runId: string };
  const approvedCoverage = await modelCall(app, "fit.wording-coverage-grouped");
  approvedCoverage.reply(
    groupedCoverageDecision(approvedCoverage, {
      evidenceSourceId: evidenceId,
      status: "covered",
      action: "reuse_approved",
      reusableVariantId: proposedVariant.variant_id,
    }),
  );
  await completed(api, coverageRun.runId);
  await expect
    .poll(
      async () =>
        (await json<Fit>(api, "get", `/v1/jobs/${posting.job_id}/fit`)).coverage
          .wording_gaps.length,
    )
    .toBe(0);
  expect(
    app.external.calls
      .slice(beforeRefresh)
      .filter((call) => call.path === "/model")
      .map((call) => call.body["operation"]),
  ).toEqual(["fit.wording-coverage-grouped"]);
  expect(
    (await json<Fit>(api, "get", `/v1/jobs/${posting.job_id}/fit`)).score.score,
  ).toBe(10);

  await page.goto(`/jobs/${posting.job_id}`);
  await page
    .getByRole("combobox", { name: "Resume to prepare", exact: true })
    .selectOption("tailored");
  const preparationAdmission = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/v1/actions/preparation.run" &&
      response.request().method() === "POST",
  );
  const beforePrepare = app.external.calls.length;
  const prepareStartedAt = performance.now();
  await page
    .getByRole("button", { name: "Prepare resume", exact: true })
    .click();
  const preparationResponse = await preparationAdmission;
  expect(preparationResponse.status()).toBe(202);
  expect(preparationResponse.request().postDataJSON()).toMatchObject({
    recipe: "prepare",
    scope: "selected",
    job_ids: [posting.job_id],
    resume_mode: "tailored",
  });
  const preparation = (await preparationResponse.json()) as { runId: string };
  await completed(api, preparation.runId);
  let resume: Resume = (
    await json<{ resumes: Resume[] }>(
      api,
      "get",
      `/v1/resumes?jobId=${posting.job_id}`,
    )
  ).resumes[0]!;
  const composed = current(resume);
  expect(composed.review.status).toBe("pending");
  expect(composed.renders).toHaveLength(1);
  expect(composed.renders[0]!.layout_conflicts).toEqual([]);
  const draftPdfResponse = await api.get(
    `/v1/resumes/${resume.resume_id}/export?format=pdf&artifact_id=${composed.renders[0]!.artifact_id}`,
  );
  expect(draftPdfResponse.status()).toBe(200);
  const draftPdf = await draftPdfResponse.body();
  const prepareElapsedMs = Math.round(performance.now() - prepareStartedAt);
  expect(draftPdf.subarray(0, 5).toString()).toBe("%PDF-");
  const modelCallsDuringPreparation = app.external.calls
    .slice(beforePrepare)
    .filter((call) => call.path === "/model");
  expect(modelCallsDuringPreparation).toHaveLength(0);
  await testInfo.attach("ready-resume-pdf-timing", {
    body: JSON.stringify({ elapsedMs: prepareElapsedMs, modelCalls: modelCallsDuringPreparation.length }),
    contentType: "application/json",
  });
  await expect(
    page.getByRole("tab", { name: "Resume", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  expect(composed.document.experience.map((role) => role.id)).toEqual(
    baseline.resume.experience_entries.map((role) => role.id),
  );
  expect(composed.selected_variants.map(row => row.variant_id)).toEqual([proposedVariant.variant_id]);
  expect(composed.document.experience[0]!.bullets[0]!.text).toBe(alternative);
  const repeat = (
    await json<{ resume: Resume }>(api, "post", "/v1/resumes", {
      job_id: posting.job_id,
      expected_profile_revision: approved!.profileVersion,
      mode: "tailored",
    })
  ).resume;
  expect(current(repeat).document).toEqual(composed.document);
  expect(current(repeat).selected_variants).toEqual(composed.selected_variants);
  expect(current(repeat).coverage_manifest).toEqual(composed.coverage_manifest);

  await page
    .getByRole("button", { name: "Accept resume", exact: true })
    .click();
  await expect
    .poll(
      async () => (await getResume(api, resume.resume_id)).accepted_revision_id,
    )
    .toBe(composed.revision_id);
  expect((await getResume(api, resume.resume_id)).acceptances.at(-1)).toMatchObject({
    review_status: "not_requested",
    review_override: false,
  });
  const acceptedPdf = await (
    await api.get(
      `/v1/resumes/${resume.resume_id}/export?format=pdf&accepted=true`,
    )
  ).body();
  expect(acceptedPdf).toEqual(draftPdf);
  const acceptedDigest = createHash("sha256").update(acceptedPdf).digest("hex");

  // Refresh the same aggregate. The accepted pointer remains independently
  // readable while a new revision has invalid model output and browser failure.
  resume = await getResume(api, resume.resume_id);
  resume = (
    await json<{ resume: Resume }>(api, "post", "/v1/resumes", {
      job_id: posting.job_id,
      expected_profile_revision: approved!.profileVersion,
      resume_id: resume.resume_id,
      expected_version: resume.version,
      mode: "tailored",
    })
  ).resume;
  await page.reload();
  await page
    .getByRole("combobox", { name: "Saved resume", exact: true })
    .selectOption(resume.resume_id);
  await page
    .locator("summary:visible")
    .filter({ hasText: /^Document validation and recovery tools$/ })
    .click();

  // Keep a genuine read of the review's intermediate claim in flight while
  // the same browser receives its newer mutation result. Deliver its original
  // bytes afterward, reproducing the response ordering observed in hosted CI.
  const reviewingVersion = resume.version + 1;
  const listUrl = new URL("/v1/resumes", app.baseURL);
  listUrl.searchParams.set("jobId", posting.job_id);
  const matchesList = (url: URL) => url.href === listUrl.href;
  let staleListRead:
    { request: Request; body: Buffer; resume: Resume } | undefined;
  let releaseStaleRead!: () => void;
  const staleReadGate = new Promise<void>((resolve) => {
    releaseStaleRead = resolve;
  });
  let releaseLaterReads!: () => void;
  const laterReadGate = new Promise<void>((resolve) => {
    releaseLaterReads = resolve;
  });
  let holdLaterReads = true;
  const forwardingReads: Promise<void>[] = [];
  const forwardList = async (route: Route) => {
    const response = await route.fetch();
    try {
      const body = await response.body();
      const listed = JSON.parse(body.toString("utf8")) as { resumes: Resume[] };
      const selected = listed.resumes.find(
        (item) => item.resume_id === resume.resume_id,
      );
      if (
        selected?.version === reviewingVersion &&
        current(selected).review.status === "running"
      ) {
        staleListRead ??= { request: route.request(), body, resume: selected };
        await staleReadGate;
      } else if (
        holdLaterReads &&
        staleListRead &&
        selected &&
        selected.version > reviewingVersion
      ) {
        // A newer refetch must not conceal whether the older read can undo an
        // already successful own mutation before the next user action.
        await laterReadGate;
      }
      await route.fulfill({ response });
    } finally {
      await response.dispose();
    }
  };
  const delayList = async (route: Route) => {
    const pending = forwardList(route);
    forwardingReads.push(pending);
    await pending;
  };
  await page.route(matchesList, delayList);
  const browserReview = page.waitForResponse(
    (response) =>
      response.url() ===
        `${app.baseURL}/v1/resumes/${resume.resume_id}/review` &&
      response.request().method() === "POST",
  );
  try {
    await page
      .getByRole("button", { name: "Review coherence", exact: true })
      .click();
    const invalidReview = await modelCall(app, "resumes.coherence");
    await expect
      .poll(() => staleListRead?.resume.version, {
        message: "The real list read must observe the in-progress review claim",
      })
      .toBe(reviewingVersion);
    invalidReview.reply({
      verdict: "pass",
      findings: [],
      unauthorizedExtraField: "reject",
    });
    const reviewedResponse = await browserReview;
    expect(reviewedResponse.status()).toBe(200);
    const reviewed: Resume = (await reviewedResponse.json()).resume;
    expect(reviewed.version).toBe(reviewingVersion + 1);
    expect(current(reviewed).review.status).toBe("failed");
    const workspace = page
      .getByRole("region", { name: "Resume", exact: true })
      .filter({
        has: page.getByRole("heading", {
          name: "Advisory coherence review",
          exact: true,
        }),
      });
    await expect(
      workspace.getByText(/^Status: failed(?: \([^)]*\))?\.$/),
    ).toBeVisible();
    const staleDelivery = page.waitForResponse(
      (response) => response.request() === staleListRead!.request,
    );
    releaseStaleRead();
    const delivered = await staleDelivery;
    expect(delivered.status()).toBe(200);
    expect(
      createHash("sha256")
        .update(await delivered.body())
        .digest("hex"),
    ).toBe(createHash("sha256").update(staleListRead!.body).digest("hex"));
    expect(staleListRead!.resume.version).toBeLessThan(reviewed.version);
    await app.failRendering();
    const renderUrl = `${app.baseURL}/v1/resumes/${resume.resume_id}/render`;
    const renderRequested = page.waitForRequest(
      (request) => request.url() === renderUrl && request.method() === "POST",
    );
    const renderResponse = page.waitForResponse(
      (response) =>
        response.url() === renderUrl && response.request().method() === "POST",
    );
    await page
      .getByRole("button", { name: "Render resume", exact: true })
      .click();
    const renderRequest = await renderRequested;
    holdLaterReads = false;
    releaseLaterReads();
    await testInfo.attach("review-render-version-order", {
      contentType: "application/json",
      body: JSON.stringify({
        resumeId: resume.resume_id,
        staleReadVersion: staleListRead!.resume.version,
        completedReviewVersion: reviewed.version,
        renderExpectedVersion: renderRequest.postDataJSON().expected_version,
      }),
    });
    expect(renderRequest.postDataJSON()).toEqual({
      expected_version: reviewed.version,
    });
    const failedRenderResponse = await renderResponse;
    expect(failedRenderResponse.status()).toBe(200);
    const failedRender: Resume = (await failedRenderResponse.json()).resume;
    expect(current(failedRender).render_attempts.at(-1)?.status).toBe("failed");
    await expect(
      page.getByRole("alert").filter({ hasText: "Render failed" }),
    ).toBeVisible();
    expect(
      createHash("sha256")
        .update(
          await (
            await api.get(
              `/v1/resumes/${resume.resume_id}/export?format=pdf&accepted=true`,
            )
          ).body(),
        )
        .digest("hex"),
    ).toBe(acceptedDigest);
    await app.restoreRendering();
    await page
      .getByRole("button", { name: "Render resume", exact: true })
      .click();
    await expect
      .poll(
        async () =>
          current(await getResume(api, resume.resume_id)).renders.length,
        { timeout: 30_000 },
      )
      .toBe(1);
    await page
      .getByRole("button", { name: "Accept with review override", exact: true })
      .click();
    await expect
      .poll(
        async () => (await getResume(api, resume.resume_id)).acceptances.length,
      )
      .toBe(2);
    const overridden = await getResume(api, resume.resume_id);
    expect(overridden.acceptances.at(-1)!.review_status).toBe("failed");
    expect(overridden.acceptances.at(-1)!.review_override).toBe(true);
    expect(current(overridden).selected_variants.map(row => row.achievement_id)).toEqual([achievement.achievement_id]);
    await testInfo.attach("full-baseline-approval", {
      body: await page.screenshot(),
      contentType: "image/png",
    });
  } finally {
    holdLaterReads = false;
    releaseStaleRead();
    releaseLaterReads();
    // Stop admitting callbacks and drain this test's sole route before removing
    // interception; removing it first auto-continues responses still in flight.
    await page.unrouteAll({ behavior: "wait" });
    await Promise.all(forwardingReads);
  }
});


test("advisory review and PDF rendering both complete for the same revision across tabs", async ({ page, api, app }) => {
  const { posting, profile } = await createScoredFit(api, app, "concurrent-resume-review-render");
  const drafted = (await json<{ resume: Resume }>(api, "post", "/v1/resumes", {
    job_id: posting.job_id,
    expected_profile_revision: profile.profileVersion,
    mode: "tailored",
  })).resume;
  const route = `/jobs/${posting.job_id}?jobTab=resume`;
  const reviewPath = `/v1/resumes/${drafted.resume_id}/review`;
  const renderPath = `/v1/resumes/${drafted.resume_id}/render`;
  const openTools = async (tab: typeof page) => {
    await tab.goto(route);
    await tab.locator("summary").filter({ hasText: /^Document validation and recovery tools$/ }).click();
  };
  const waitForWrite = (tab: typeof page, path: string) => tab.waitForResponse(
    (response) => new URL(response.url()).pathname === path && response.request().method() === "POST",
  );
  await openTools(page);
  const providerCallCount = app.external.calls.length;
  const reviewed = waitForWrite(page, reviewPath);
  await page.getByRole("button", { name: "Review coherence", exact: true }).click();
  const proof = await modelCall(app, "resumes.coherence");
  const other = await page.context().newPage();
  try {
    await openTools(other);
    await expect(other.getByText("Status: running.", { exact: true })).toBeVisible();
    const checking = waitForWrite(other, reviewPath);
    await other.getByRole("button", { name: "Check coherence review", exact: true }).click();
    const checked = await checking;
    expect(checked.status()).toBe(200);
    expect(current((await checked.json()).resume as Resume).review.status).toBe("running");

    const rendering = waitForWrite(other, renderPath);
    await other.getByRole("button", { name: "Render resume", exact: true }).click();
    const renderedResponse = await rendering;
    expect(renderedResponse.status()).toBe(200);
    const rendered = (await renderedResponse.json()).resume as Resume;
    const revision = current(rendered);
    expect(revision.revision_id).toBe(drafted.current_revision);
    expect(revision.review.status).toBe("running");
    expect(revision.renders).toHaveLength(1);

    proof.reply({ verdict: "pass", findings: [] });
    const reviewedResponse = await reviewed;
    expect(reviewedResponse.status()).toBe(200);
    const saved = await getResume(api, drafted.resume_id);
    expect(saved.current_revision).toBe(drafted.current_revision);
    expect(saved.version).toBe(rendered.version + 1);
    expect(current(saved).review).toMatchObject({ status: "pass", determination_id: expect.any(String) });
    expect(current(saved).renders).toEqual(revision.renders);
    expect(app.external.calls.slice(providerCallCount).filter((call) => call.path === "/model")
      .map((call) => call.body["operation"])).toEqual(["resumes.coherence"]);

    await expect(other.getByText("Status: pass.", { exact: true })).toBeVisible();
    await other.getByRole("button", { name: "Accept resume", exact: true }).click();
    await expect.poll(async () => (await getResume(api, drafted.resume_id)).accepted_revision_id)
      .toBe(drafted.current_revision);
    const pdf = await api.get(`/v1/resumes/${drafted.resume_id}/export?format=pdf&accepted=true`);
    expect(pdf.status()).toBe(200);
    expect(createHash("sha256").update(await pdf.body()).digest("hex")).toBe(revision.renders[0]!.sha256);
  } finally {
    await other.close();
  }
});
