// @ts-expect-error The Node harness inventory is shared with the hosted predecessor fetch.
import { resumeSelectionPredecessor, resumeWordingIdPredecessor } from "../harness/upgrade-revisions.mjs";
import type { APIRequestContext } from "@playwright/test";
import { action, completed, expect, json, modelCall, terminal, test, type ApplicationStack, type ExternalCall } from "../harness/fixtures.js";
import { acceptBaseline, baseline, composeBaseline, createBaseline, current, getResume, type Library, type Resume } from "./core-data.js";
import { qualificationBatchDecision } from "./qualification-data.js";
import { acceptReuseRequirements, captureReusePosting, reusableModelCatalog } from "./reuse-data.js";
import { indeedPage } from "./indeed-data.js";
import { serveSearchAssessment } from "./search-assessment-data.js";
import { catalogMatching, typedExtraction } from "./requirements-data.js";
import { impactPartition, refreshPayload, startRefresh, type PendingRefresh } from "./fit-data.js";

type Achievement = Library["roles"][number]["achievements"][number];
const selectionOperation = "resumes.select_achievements";

async function jobWithRequirements(api: APIRequestContext, app: ApplicationStack, slug: string, lines: string[]) {
  const posting = await captureReusePosting(api, slug, lines.join("\n"));
  const definitions = lines.map((text, index) => ({ localId: "requirement-" + index, text }));
  const { snapshot } = await acceptReuseRequirements(api, app, posting, definitions,
    Object.fromEntries(definitions.map(row => [row.localId, { verdict: "new" as const }])));
  return { jobId: posting.job_id, requirements: snapshot.requirements };
}

async function scoreFor(api: APIRequestContext, app: ApplicationStack, jobId: string, achievement: Achievement) {
  const assessing = api.post("/v1/jobs/" + jobId + "/fit/assess", { data: {
    expected_revision: 0, prepare_wording: false, prepare_coverage: false,
  } });
  const call = await modelCall(app, "fit.qualification-batch");
  call.reply(qualificationBatchDecision(call, () => ({
    achievementIds: [achievement.achievement_id],
    evidenceSourceIds: ["evidence:" + achievement.source_refs[0]!.source_id],
  })));
  expect((await assessing).status()).toBe(200);
}

function tailored(api: APIRequestContext, jobId: string, profileVersion: number, draft?: Resume) {
  return api.post("/v1/resumes", { data: {
    job_id: jobId, expected_profile_revision: profileVersion, mode: "tailored",
    ...(draft && { resume_id: draft.resume_id, expected_version: draft.version }),
  } });
}

async function renderText(api: APIRequestContext, app: ApplicationStack, resume: Resume) {
  const path = "/v1/resumes/" + resume.resume_id;
  const { resume: rendered } = await json<{ resume: Resume }>(api, "post", path + "/render", { expected_version: resume.version });
  const file = current(rendered).renders.at(-1)!;
  const pdf = await api.get(path + "/export?format=pdf&artifact_id=" + file.artifact_id);
  expect(pdf.status()).toBe(200);
  return (await app.inspectPdf(await pdf.body())).text.replace(/\s+/gu, " ");
}

test("two jobs print their own approved Fit evidence and the baseline retains every achievement", async ({ api, app, page }) => {
  const { library, profile } = await createBaseline(api);
  const roles = library.roles;
  const all = roles.flatMap(role => role.achievements);
  const examples = [
    { slug: "service-recovery", requirement: "Document how to recover a workflow service.", achievement: roles[0]!.achievements[0]! },
    { slug: "import-tooling", requirement: "Build versioned data import tools.", achievement: roles[1]!.achievements[0]! },
  ];
  for (const { slug, requirement, achievement } of examples) {
    const job = await jobWithRequirements(api, app, slug, [requirement]);
    await scoreFor(api, app, job.jobId, achievement);
    const before = app.external.calls.length;
    const response = await tailored(api, job.jobId, profile.profileVersion);
    expect(response.status(), await response.text()).toBe(201);
    const { resume } = await response.json() as { resume: Resume };
    const approved = library.variants.find(row => row.variant_id === achievement.baseline_variant_id)!;
    const omitted = all.filter(row => row.achievement_id !== achievement.achievement_id);
    expect(current(resume)).toMatchObject({ achievement_selection: { policy: "job-relevance-v1",
      selected_achievement_ids: [achievement.achievement_id], omitted_achievement_ids: omitted.map(row => row.achievement_id),
      requirements: [{ requirement_id: job.requirements[0]!.requirement_id, achievement_ids: [achievement.achievement_id] }], provenance: null },
      selected_variants: [{ variant_id: approved.variant_id, approval_id: approved.approval_id, text: approved.text }] });
    const printed = await renderText(api, app, resume);
    expect(printed).toContain(approved.text);
    for (const row of omitted) {
      expect(printed).not.toContain(library.variants.find(v => v.variant_id === row.baseline_variant_id)!.text);
    }
    await page.goto("/jobs/" + job.jobId + "?jobTab=resume");
    const summary = page.locator("summary", {hasText: "Achievement selection"});
    await summary.click();
    const selection = summary.locator("..");
    await expect(selection.getByRole("heading", {name: "Included in this résumé"})).toBeVisible();
    await expect(selection.getByRole("listitem").filter({hasText: approved.text})).toContainText("Selected for ");
    const excluded = selection.getByRole("list").nth(1);
    for (const row of omitted) {
      await expect(excluded).toContainText(library.variants.find(v => v.variant_id === row.baseline_variant_id)!.text);
    }
    const full = await composeBaseline(api, job.jobId, profile.profileVersion);
    const allBullets = baseline.resume.experience_entries.flatMap(role => role.bullets);
    expect(current(full).document.experience.flatMap(role => role.bullets.map(bullet => bullet.text))).toEqual(allBullets);
    const printedBaseline = await renderText(api, app, full);
    for (const bullet of allBullets) expect(printedBaseline).toContain(bullet);
    expect(app.external.calls.slice(before).filter(call => call.path === "/model")).toEqual([]);
  }
});

type SelectionContext = {
  requirements: { requirement_id: string; source_id: string; candidate_achievement_ids?: string[] }[];
  achievements: { achievement_id: string; wordings: { variant_id: string; source_id: string }[] }[];
};

function selectionReply(call: ExternalCall, choices: Record<string, Achievement | null>) {
  expect(call.body["lane"]).toBe("resumes");
  const context = call.body["context"] as SelectionContext;
  const sources = call.body["sources"] as { source_id: string; text: string }[];
  expect(context.requirements.map(row => row.requirement_id).sort()).toEqual(Object.keys(choices).sort());
  const quote = (sourceId: string) => {
    const source = sources.find(row => row.source_id === sourceId);
    expect(source).toBeDefined();
    return source!.text;
  };
  return { decisions: context.requirements.map(row => {
    const chosen = choices[row.requirement_id];
    const variant = chosen && context.achievements.find(achievement => achievement.achievement_id === chosen.achievement_id)
      ?.wordings.find(wording => wording.variant_id === chosen.baseline_variant_id);
    if (chosen) expect(variant).toBeDefined();
    return { requirement_id: row.requirement_id, requirement_quote: quote(row.source_id),
      evidence: chosen && variant ? [{ achievement_id: chosen.achievement_id, variant_id: variant.variant_id,
        quote: quote(variant.source_id) }] : [] };
  }) };
}

async function overlappingEvidence(api: APIRequestContext, app: ApplicationStack) {
  const { profile, library } = await createBaseline(api);
  const [workflow, ownership] = library.roles[0]!.achievements;
  const otherRecovery = library.roles[1]!.achievements[0]!;
  const job = await jobWithRequirements(api, app, "operational-recovery", [
    "Implement and document a recoverable workflow service.", "Establish who reviews operational changes.",
  ]);
  const recoveryId = job.requirements.find(row => row.local_id === "requirement-0")!.requirement_id;
  const ownershipId = job.requirements.find(row => row.local_id === "requirement-1")!.requirement_id;
  const assessing = api.post("/v1/jobs/" + job.jobId + "/fit/assess", { data: {
    expected_revision: 0, prepare_wording: false, prepare_coverage: false,
  } });
  const fit = await modelCall(app, "fit.qualification-batch");
  fit.reply(qualificationBatchDecision(fit, requirement => {
    const linked = requirement.requirement_id === recoveryId ? [workflow!, otherRecovery] : [ownership!];
    return { achievementIds: linked.map(row => row.achievement_id),
      evidenceSourceIds: linked.map(row => "evidence:" + row.source_refs[0]!.source_id) };
  }));
  expect((await assessing).status()).toBe(200);
  return { profile, library, job, workflow: workflow!, ownership: ownership!, otherRecovery, recoveryId, ownershipId };
}

function contextAcknowledgement(call: ExternalCall, requirementId: string) {
  const sources = call.body.sources as { source_id: string; text: string }[];
  const row = sources.find(item => item.source_id === "requirement:" + requirementId)!;
  return { requirement_id: requirementId, requirement_quote: row.text, evidence: [] };
}

test("overlapping Fit evidence prints the chosen example and keeps the separate core requirement", async ({ api, app }) => {
  const { profile, library, job, workflow, ownership, otherRecovery, recoveryId, ownershipId } = await overlappingEvidence(api, app);
  const invalid = tailored(api, job.jobId, profile.profileVersion);
  const invalidCall = await modelCall(app, selectionOperation);
  invalidCall.reply(selectionReply(invalidCall, { [recoveryId]: ownership! }));
  const refused = await invalid;
  expect(refused.status()).toBe(422);
  expect((await refused.json()).error.code).toBe("resume_selection_invalid");
  expect((await json<{ resumes: Resume[] }>(api, "get", "/v1/resumes?jobId=" + job.jobId)).resumes).toEqual([]);
  const composing = tailored(api, job.jobId, profile.profileVersion);
  const call = await modelCall(app, selectionOperation);
  const context = call.body["context"] as SelectionContext;
  expect(context.requirements).toHaveLength(1);
  expect(context.requirements[0]!.candidate_achievement_ids?.toSorted())
    .toEqual([workflow!.achievement_id, otherRecovery.achievement_id].sort());
  expect(call.body["context"]).toMatchObject({ resolved_requirements: [{ requirement_id: ownershipId }] });
  expect(call.body.response_schema).toMatchObject({$defs: {Decision: {properties: {requirement_id: {enum: [recoveryId, ownershipId]}}}}});
  expect(call.body.response_schema).toMatchObject({$defs: {Evidence: {properties: {variant_id: {
    enum: context.achievements.flatMap(achievement => achievement.wordings.map(wording => wording.variant_id)),
  }}}}});
  const reply = selectionReply(call, { [recoveryId]: workflow });
  reply.decisions.push(contextAcknowledgement(call, ownershipId));
  call.reply(reply);
  const response = await composing;
  expect(response.status(), await response.text()).toBe(201);
  const { resume } = await response.json() as { resume: Resume };
  expect(current(resume).selected_variants.map(row => row.achievement_id)).toEqual([workflow!.achievement_id, ownership!.achievement_id]);
  const printed = await renderText(api, app, resume);
  for (const achievement of [workflow!, ownership!]) {
    expect(printed).toContain(library.variants.find(row => row.variant_id === achievement.baseline_variant_id)!.text);
  }
  expect(printed).not.toContain(library.variants.find(row => row.variant_id === otherRecovery.baseline_variant_id)!.text);
});

test("a context acknowledgement cannot overwrite fixed evidence or excuse missing and duplicate decisions", async ({api, app}) => {
  const {profile, job, workflow, recoveryId, ownershipId} = await overlappingEvidence(api, app);
  for (const fault of ["replace fixed evidence", "misquote context", "duplicate context", "duplicate requested", "missing requested"]) {
    const composing = tailored(api, job.jobId, profile.profileVersion);
    const call = await modelCall(app, selectionOperation);
    const answer = selectionReply(call, { [recoveryId]: workflow });
    const requested = answer.decisions[0]!;
    const ack = contextAcknowledgement(call, ownershipId);
    answer.decisions.push(ack);
    if (fault === "replace fixed evidence") answer.decisions[1]!.evidence = requested.evidence;
    if (fault === "misquote context") ack.requirement_quote = requested.requirement_quote;
    if (fault === "duplicate context") answer.decisions.push(ack);
    if (fault === "duplicate requested") answer.decisions.push(requested);
    if (fault === "missing requested") answer.decisions.shift();
    call.reply(answer);
    const refused = await composing;
    expect((await refused.json()).error).toMatchObject({code: "resume_selection_invalid"});
  }
  expect((await json<{resumes: Resume[]}>(api, "get", "/v1/resumes?jobId=" + job.jobId)).resumes).toEqual([]);
});

test.describe("retained resume selection receipt", () => {
  test.use({ sourceRevision: resumeSelectionPredecessor });

  test("retry after upgrade publishes the original paid selection with a harmless context acknowledgement", async ({api, app}) => {
    const {profile, job, workflow, ownership, recoveryId, ownershipId} = await overlappingEvidence(api, app);
    const start = (owner: string) => api.post("/v1/resumes", {data: {job_id: job.jobId, mode: "tailored",
      operation_id: owner, expected_profile_revision: profile.profileVersion}});
    const paid = start("original-compose");
    const call = await modelCall(app, selectionOperation);
    expect(call.body.prompt_version).toBe("job-relevance-v1");
    const answer = selectionReply(call, { [recoveryId]: workflow });
    answer.decisions.push(contextAcknowledgement(call, ownershipId));
    call.reply(answer);
    expect((await (await paid).json()).error).toMatchObject({code: "resume_selection_invalid"});

    await app.upgradeSource();
    // A user retry can have a new operation ID. The owner replay must also keep the exact provider receipt.
    let retained: string | undefined;
    for (const owner of ["manual-retry", "original-compose"]) {
      const response = await start(owner);
      expect(response.status(), await response.text()).toBe(201);
      const resume = (await response.json() as {resume: Resume}).resume;
      const selection = current(resume).achievement_selection!;
      expect(selection.provenance).toMatchObject({receipt_id: expect.any(String), prompt_version: "job-relevance-v1"});
      expect(current(resume)).toMatchObject({achievement_selection: {requirements: expect.arrayContaining([
        expect.objectContaining({requirement_id: recoveryId, authority: "supplemental", achievement_ids: [workflow.achievement_id]}),
        expect.objectContaining({requirement_id: ownershipId, authority: "fit_or_approved_coverage", achievement_ids: [ownership.achievement_id]}),
      ])}});
      expect(current(resume).selected_variants.map(row => row.achievement_id)).toEqual([workflow.achievement_id, ownership.achievement_id]);
      if (retained) expect(selection.provenance!.receipt_id).toBe(retained);
      retained = selection.provenance!.receipt_id;
    }
    expect(app.external.calls.filter(row => row.body.operation === selectionOperation)).toHaveLength(1);
  });
});

test.describe("retained Search wording citations", () => {
  test.use({ sourceRevision: resumeWordingIdPredecessor, cohortBoundaryDebugger: true });

  const incompleteId = (id: string) => id.slice(0, -18) + id.slice(-7);

  test("selected-job retry recovers an incomplete paid wording ID without another model call", async ({api, app, page}) => {
    const {library} = await createBaseline(api);
    const chosen = library.roles[0]!.achievements[0]!;
    const approved = library.variants.find(row => row.variant_id === chosen.baseline_variant_id)!;
    const search = await action(api, "discovery.search", {boards: ["indeed"], queries: ["Synthetic engineer"],
      locations: ["Madrid"], newJobLimit: 1, hoursOld: 0, prepareResumes: true});
    const posting = {job_key: "retained-wording", title: "Synthetic engineer", company: "Synthetic Company",
      description: "Maintain recoverable workflow services.", location: "Madrid"};
    (await app.external.next({match: row => row.path === "/jobstreaming/indeed"}))
      .respond(indeedPage({jobs: [posting], complete: true, cursor: null}));
    await serveSearchAssessment(app, library, posting.description, {achievementCount: 2});
    const paid = await modelCall(app, selectionOperation);
    expect(paid.body.prompt_version).toBe("job-relevance-selection-v2");
    const requirement = (paid.body.context as SelectionContext).requirements[0]!.requirement_id;
    const answer = selectionReply(paid, {[requirement]: chosen});
    answer.decisions[0]!.evidence[0]!.variant_id = incompleteId(approved.variant_id);
    paid.reply(answer);
    const outcome = await completed(api, search.runId);
    expect(outcome.result).toMatchObject({preparation: {readyResumes: 0, failures: [
      expect.objectContaining({stage: "compose", code: "resume_selection_invalid"}),
    ]}});
    const job = (outcome.result as {newJobIds: string[]}).newJobIds[0]!;
    const modelCount = app.external.calls.filter(row => row.path === "/model").length;

    await app.upgradeSource();
    await app.armCohortBoundaryPause("compose-before-publication");
    const retry = await action(api, "preparation.retry", {run_id: search.runId, job_ids: [job]});
    await app.waitForCohortBoundaryPause("compose-before-publication");
    const progress = page.getByRole("region", {name: "Job search progress", exact: true});
    try {
      const currentAttempt = await json<{steps: {stage: string; status: string}[]}>(api, "get", "/v1/preparation/runs/" + retry.runId);
      expect(currentAttempt.steps).toContainEqual(expect.objectContaining({stage: "compose", status: "running"}));
      expect(currentAttempt.steps.some(step => step.stage === "render")).toBe(false);
      await page.goto("/jobs");
      await expect(progress.getByText("1 résumé retrying", {exact: true})).toBeVisible();
      await expect(progress.getByText("1 résumé stopped", {exact: true})).toHaveCount(0);
    } finally {
      await app.resumeCohortBoundary();
    }
    await completed(api, retry.runId);
    await expect(progress.getByText("1 résumé ready", {exact: true})).toBeVisible();
    const {resumes} = await json<{resumes: Resume[]}>(api, "get", "/v1/resumes?jobId=" + job);
    expect(app.external.calls.filter(row => row.path === "/model")).toHaveLength(modelCount);
    expect(app.external.calls.filter(row => row.body.operation === selectionOperation)).toHaveLength(1);
    expect(resumes).toHaveLength(1);
    const revision = current(resumes[0]!);
    expect(revision).toMatchObject({achievement_selection: {
      selected_achievement_ids: [chosen.achievement_id], provenance: {receipt_id: expect.any(String), prompt_version: paid.body.prompt_version},
      requirements: [{requirement_id: requirement, citations: {evidence: [{
        achievement_id: chosen.achievement_id, variant_id: approved.variant_id, quote: approved.text,
      }]}, citation_bindings: [{method: "unique_full_approved_wording_v1", achievement_id: chosen.achievement_id,
        returned_variant_id: incompleteId(approved.variant_id), variant_id: approved.variant_id, revision: approved.revision, approval_id: approved.approval_id}]}],
    }, selected_variants: [{variant_id: approved.variant_id, approval_id: approved.approval_id}]});
    expect(revision.renders).toHaveLength(1);
    const pdf = await api.get("/v1/resumes/" + resumes[0]!.resume_id + "/export?format=pdf");
    expect(pdf.ok()).toBe(true);
    expect((await app.inspectPdf(await pdf.body())).text.replace(/\s+/gu, " ")).toContain(approved.text);
  });

  for (const fault of ["ambiguous full wording", "another achievement's ID", "partial quote"] as const) {
    test("a paid wording citation with " + fault + " cannot replace the accepted PDF on replay", async ({api, app}) => {
      const authored = structuredClone(baseline);
      const bullets = authored.resume.experience_entries[0]!.bullets;
      if (fault === "ambiguous full wording") bullets[1] = bullets[0]!;
      const {library, profile} = await createBaseline(api, authored);
      const [chosen, other] = library.roles[0]!.achievements;
      const job = await jobWithRequirements(api, app, "preserve-wording", ["Document workflow recovery."]);
      const previous = await acceptBaseline(api, job.jobId, profile.profileVersion);
      const exportPath = "/v1/resumes/" + previous.resume_id + "/export?format=pdf&accepted=true";
      const before = await api.get(exportPath);
      expect(before.ok()).toBe(true);
      const compose = () => api.post("/v1/resumes", {data: {job_id: job.jobId, mode: "tailored", operation_id: "same-compose",
        expected_profile_revision: profile.profileVersion, resume_id: previous.resume_id, expected_version: previous.version}});
      const first = compose();
      const call = await modelCall(app, selectionOperation);
      const reply = selectionReply(call, {[job.requirements[0]!.requirement_id]: chosen!});
      const evidence = reply.decisions[0]!.evidence[0]!;
      evidence.variant_id = fault === "another achievement's ID" ? other!.baseline_variant_id : incompleteId(evidence.variant_id);
      if (fault === "partial quote") evidence.quote = evidence.quote.slice(0, -1);
      call.reply(reply);
      expect((await (await first).json()).error.code).toBe("resume_selection_invalid");
      await app.upgradeSource();
      expect((await (await compose()).json()).error.code).toBe("resume_selection_invalid");
      expect(app.external.calls.filter(row => row.body.operation === selectionOperation)).toHaveLength(1);
      const after = await getResume(api, previous.resume_id);
      expect(after.revisions).toEqual(previous.revisions);
      expect(after.accepted_revision_id).toBe(previous.accepted_revision_id);
      expect(await (await api.get(exportPath)).body()).toEqual(await before.body());
    });
  }
});

async function searchDraft(api: APIRequestContext, app: ApplicationStack, library: Library) {
  const search = await action(api, "discovery.search", { boards: ["indeed"], queries: ["Synthetic recovery engineer"],
    locations: ["Madrid"], newJobLimit: 1, hoursOld: 0, prepareResumes: true });
  const posting = {job_key: "recover-service", title: "Synthetic Recovery Engineer", company: "Synthetic Company",
    description: "Maintain recoverable workflow services.", location: "Madrid"};
  const page = await app.external.next({ match: row => row.path === "/jobstreaming/indeed" });
  page.respond(indeedPage({jobs: [posting], complete: true, cursor: null}));
  await serveSearchAssessment(app, library, posting.description);
  const result = await completed(api, search.runId);
  expect(result.result).toMatchObject({preparation: {readyResumes: 1, failedJobs: 0}});
  const jobId = (result.result as {newJobIds: string[]}).newJobIds[0]!;
  const {resumes} = await json<{resumes: Resume[]}>(api, "get", "/v1/resumes?jobId=" + jobId);
  expect(resumes).toHaveLength(1);
  return {jobId, resume: resumes[0]!};
}

const pauseBeforePublication = test.extend({cohortBoundaryDebugger: true});

for (const change of ["unrelated", "selected", "renew approval", "reuse another Search receipt", "stop search", "record application"] as const) {
  const searchTest = change === "reuse another Search receipt" ? pauseBeforePublication : test;
  searchTest("Search rechecks the first draft after an approved wording changes during selection (" + change + ")", async ({api, app}) => {
    const {library} = await createBaseline(api);
    const reusePeer = change === "reuse another Search receipt";
    const renewApproval = change === "renew approval" || reusePeer;
    if (renewApproval) reusableModelCatalog(app);
    const chosen = library.roles[0]!.achievements[0]!;
    const changed = change === "unrelated" ? library.roles[1]!.achievements[0]! : chosen;
    const original = library.variants.find(row => row.variant_id === changed.baseline_variant_id)!;
    const wordingPath = "/v1/profile/wording";
    const written = await json<Library>(api, "post", wordingPath, { expectedProfileVersion: library.profileVersion,
      achievementId: changed.achievement_id, sourceRefs: changed.source_refs, text: "Recorded decisions for the synthetic workflow." });
    const alt = written.variants.find(row => row.text === "Recorded decisions for the synthetic workflow.")!;
    const selectWording = (lib: Library, variant: typeof original, decision = "approve") => json<Library>(api, "post",
      wordingPath + "/" + variant.variant_id + "/decision", { expectedProfileVersion: lib.profileVersion,
        expectedVariantRevision: variant.revision, exactText: variant.text, decision });
    const updated = await selectWording(written, alt);
    const startSearch = () => action(api, "discovery.search", { boards: ["indeed"], queries: ["Synthetic recovery engineer"],
      locations: ["Madrid"], newJobLimit: 1, hoursOld: 0, prepareResumes: true });
    let search = await startSearch();
    const posting = {job_key: "wording-change", title: "Synthetic Recovery Engineer", company: "Synthetic Company",
      description: "Maintain recoverable workflow services.", location: "Madrid"};
    (await app.external.next({ match: row => row.path === "/jobstreaming/indeed" }))
      .respond(indeedPage({jobs: [posting], complete: true, cursor: null}));
    await serveSearchAssessment(app, updated, posting.description, {achievementCount: 2});
    const held = await modelCall(app, selectionOperation);
    const requirementId = (held.body["context"] as SelectionContext).requirements[0]!.requirement_id;
    const answer = selectionReply(held, {[requirementId]: change === "unrelated" ? chosen : {...chosen, baseline_variant_id: alt.variant_id}});
    if (reusePeer) {
      // The first Search paid and settled its selection, then stopped before any document was published.
      await app.armCohortBoundaryPause("compose-before-publication");
      held.reply(answer);
      await app.waitForCohortBoundaryPause("compose-before-publication");
      await json(api, "post", "/v1/action-runs/" + search.runId + "/cancel", {});
      await app.resumeCohortBoundary();
      expect((await terminal(api, search.runId)).status).toBe("cancelled");
      expect(await json(api, "get", "/v1/resumes")).toMatchObject({resumes: []});
      // A different Search must keep the original receipt across a subsequent approval and settings change.
      await app.armCohortBoundaryPause("compose-before-publication");
      search = await startSearch();
      (await app.external.next({match: row => row.path === "/jobstreaming/indeed"}))
        .respond(indeedPage({jobs: [posting], complete: true, cursor: null}));
      await app.waitForCohortBoundaryPause("compose-before-publication");
    }
    let chosenProfile: Library;
    if (renewApproval) {
      const prior = updated.variants.find(row => row.variant_id === alt.variant_id)!;
      const withdrawn = await selectWording(updated, prior, "reject");
      chosenProfile = await selectWording(withdrawn, withdrawn.variants.find(row => row.variant_id === alt.variant_id)!);
      expect(chosenProfile.variants.find(row => row.variant_id === alt.variant_id)!.approval_id).not.toBe(prior.approval_id);
      const settings = await json<{revision: number; providerModels: {codex: string}; codexReasoningEfforts: Record<string, string>}>(api, "get", "/v1/settings");
      const model = settings.providerModels.codex;
      await json(api, "patch", "/v1/settings", {expectedRevision: settings.revision,
        codexReasoningEfforts: {[model]: settings.codexReasoningEfforts[model] === "low" ? "high" : "low"}});
    } else {
      chosenProfile = await selectWording(updated, original);
    }
    if (change === "stop search" || change === "record application") {
      const {jobs} = await json<{jobs: {job_id: string}[]}>(api, "get", "/v1/jobs");
      expect(jobs).toHaveLength(1);
      const job = jobs[0]!.job_id;
      if (change === "stop search") {
        await json(api, "post", "/v1/action-runs/" + search.runId + "/cancel", {});
      } else {
        await json(api, "post", "/v1/jobs/" + job + "/outcomes", {kind: "applied_confirmation", idempotencyKey: "applied-before-draft"});
      }
      if (!held.closed) held.reply(answer);
      if (change === "stop search") {
        expect((await terminal(api, search.runId)).status).toBe("cancelled");
      } else {
        const outcome = await completed(api, search.runId);
        expect(outcome.result).toMatchObject({preparation: {readyResumes: 0, failedJobs: 1,
          failures: expect.arrayContaining([expect.objectContaining({stage: "compose", code: "application_submission_frozen"})])}});
      }
      expect(await json(api, "get", "/v1/resumes?jobId=" + job)).toMatchObject({resumes: []});
      expect(app.external.calls.filter(row => row.body["operation"] === selectionOperation)).toHaveLength(1);
      return;
    }
    if (reusePeer) await app.resumeCohortBoundary();
    else held.reply(answer);
    if (renewApproval) {
      // The Search assesses the posting once with the newly selected model policy.
      // Its accepted résumé decision can still cross that generation if its offered inputs are identical.
      const refreshed = await modelCall(app, "requirements.extract");
      refreshed.reply(typedExtraction(refreshed, {requirements: [{localId: "capability", text: posting.description}]}));
    }
    if (change === "selected") {
      const currentSelection = await modelCall(app, selectionOperation);
      currentSelection.reply(selectionReply(currentSelection, {[requirementId]: chosen}));
    }
    const result = await completed(api, search.runId);
    expect(result.result).toMatchObject({preparation: {readyResumes: 1, failedJobs: 0}});
    const {jobs} = await json<{jobs: {job_id: string}[]}>(api, "get", "/v1/jobs");
    expect(jobs).toHaveLength(1);
    const jobId = jobs[0]!.job_id;
    const {resumes} = await json<{resumes: Resume[]}>(api, "get", "/v1/resumes?jobId=" + jobId);
    expect(resumes).toHaveLength(1);
    expect(resumes[0]!.revisions).toHaveLength(1);
    const revision = current(resumes[0]!);
    const finalVariant = renewApproval ? alt : library.variants.find(row => row.variant_id === chosen.baseline_variant_id)!;
    expect(revision).toMatchObject({profile_snapshot: {profile_revision: change === "unrelated" ? updated.profileVersion : chosenProfile.profileVersion}});
    expect(revision.selected_variants.map(row => row.approval_id)).toEqual([chosenProfile.variants.find(row => row.variant_id === finalVariant.variant_id)!.approval_id]);
    expect(revision.renders).toHaveLength(1);
    const pdf = await api.get("/v1/resumes/" + resumes[0]!.resume_id + "/export?format=pdf");
    expect(pdf.ok()).toBe(true);
    const text = (await app.inspectPdf(await pdf.body())).text.replace(/\s+/g, " ");
    expect(text).toContain(finalVariant.text);
    if (!renewApproval) expect(text).not.toContain(alt.text);
    expect(app.external.calls.filter(row => row.path === "/model" && row.body["operation"] === selectionOperation))
      .toHaveLength(change === "selected" ? 2 : 1);
  });
}

test("Search uses a missing approval supplied while another requirement is being selected", async ({api, app}) => {
  const {library} = await createBaseline(api);
  const [unapproved, firstOption] = library.roles[0]!.achievements;
  const secondOption = library.roles[1]!.achievements[0]!;
  const original = library.variants.find(row => row.variant_id === unapproved!.baseline_variant_id)!;
  const path = "/v1/profile/wording/" + original.variant_id + "/decision";
  const withdrawn = await json<Library>(api, "post", path, {expectedProfileVersion: library.profileVersion,
    expectedVariantRevision: original.revision, exactText: original.text, decision: "reject"});
  const criteria = [{localId: "recovery", text: "Maintain the workflow service."},
    {localId: "review", text: "Review delivery changes before release."}];
  const search = await action(api, "discovery.search", {boards: ["indeed"], queries: ["Synthetic engineer"],
    locations: ["Madrid"], newJobLimit: 1, hoursOld: 0, prepareResumes: true});
  (await app.external.next({match: call => call.path === "/jobstreaming/indeed"})).respond(indeedPage({jobs: [{
    job_key: "missing-approval", title: "Synthetic engineer", company: "Synthetic company", location: "Madrid",
    description: criteria.map(row => row.text).join(" "),
  }], cursor: null, complete: true}));
  const extract = await modelCall(app, "requirements.extract");
  extract.reply(typedExtraction(extract, {requirements: criteria}));
  const compare = await modelCall(app, "requirements.match_catalog");
  compare.reply(catalogMatching(compare, {recovery: {verdict: "new"}, review: {verdict: "new"}}));
  const fit = await modelCall(app, "fit.qualification-batch");
  const {jobs} = await json<{jobs: {job_id: string}[]}>(api, "get", "/v1/jobs");
  const assessment = await json<{requirements: {local_id: string; requirement_id: string}[]}>(
    api, "get", "/v1/jobs/" + jobs[0]!.job_id + "/requirements");
  const first = assessment.requirements.find(row => row.local_id === "recovery")!.requirement_id;
  const second = assessment.requirements.find(row => row.local_id === "review")!.requirement_id;
  fit.reply(qualificationBatchDecision(fit, requirement => {
    const linked = requirement.requirement_id === first ? [unapproved!] : [firstOption!, secondOption];
    return {achievementIds: linked.map(row => row.achievement_id), evidenceSourceIds: linked.map(row => "evidence:" + row.source_refs[0]!.source_id)};
  }));
  const held = await modelCall(app, selectionOperation);
  const unapprovedVariant = withdrawn.variants.find(row => row.variant_id === original.variant_id)!;
  await json(api, "post", path, {expectedProfileVersion: withdrawn.profileVersion, exactText: original.text,
    expectedVariantRevision: unapprovedVariant.revision, decision: "approve"});
  held.reply(selectionReply(held, {[second]: firstOption!}));
  const fresh = await modelCall(app, selectionOperation);
  fresh.reply(selectionReply(fresh, {[second]: firstOption!}));
  expect((await completed(api, search.runId)).result).toMatchObject({preparation: {readyResumes: 1, failedJobs: 0}});
  const {resumes} = await json<{resumes: Resume[]}>(api, "get", "/v1/resumes?jobId=" + jobs[0]!.job_id);
  expect(current(resumes[0]!).selected_variants.map(row => row.variant_id)).toEqual([original.variant_id, firstOption!.baseline_variant_id]);
  const pdf = await api.get("/v1/resumes/" + resumes[0]!.resume_id + "/export?format=pdf");
  expect(pdf.ok()).toBe(true);
  expect((await app.inspectPdf(await pdf.body())).text.replace(/\s+/g, " ")).toContain(original.text);
  expect(await json(api, "get", "/v1/preparation/runs/" + search.runId)).toMatchObject({wordingChoiceDrafts: []});
  expect(app.external.calls.filter(row => row.body["operation"] === selectionOperation)).toHaveLength(2);
});

test.describe("upgrading a complete tailored document", () => {
  test.use({ sourceRevision: "1ff35ec1048e3b47906c9c5c2c75d77a83ef94a2" });
  test("Prepare replaces an old all-bullet draft while retaining its accepted PDF", async ({api, app}) => {
    const {library} = await createBaseline(api);
    // The historical Linux renderer can verify this entire profile in its serif template.
    const {template} = await json<{template: {templateId: string; activeVersion: {versionId: string}}}>(
      api, "post", "/v1/resume-templates", {displayName: "Archived serif résumé", theme: {fontFamily: "serif"}},
    );
    await json(api, "post", "/v1/resume-templates/default", {
      templateId: template.templateId, versionId: template.activeVersion.versionId, expectedRevision: 0,
    });
    const {jobId, resume} = await searchDraft(api, app, library);
    const original = current(resume);
    const all = library.roles.flatMap(role => role.achievements);
    expect(original.selected_variants.map(row => row.achievement_id)).toEqual(all.map(a => a.achievement_id));
    const path = "/v1/resumes/" + resume.resume_id;
    await json(api, "post", path + "/accept", {expected_version: resume.version});
    const exportPath = path + "/export?format=pdf&accepted=true";
    const before = await api.get(exportPath);
    expect(before.status()).toBe(200);
    await app.upgradeSource();
    const prepare = await action(api, "preparation.run", {recipe: "prepare", scope: "selected", job_ids: [jobId], resume_mode: "tailored"});
    await completed(api, prepare.runId);
    const updated = await getResume(api, resume.resume_id);
    expect(current(updated).selected_variants.map(row => row.achievement_id)).toEqual([all[0]!.achievement_id]);
    expect(current(updated).renders).toHaveLength(1);
    expect(updated.accepted_revision_id).toBe(original.revision_id);
    expect(await (await api.get(exportPath)).body()).toEqual(await before.body());
  });
});

test("a tailored draft keeps an editor formatting change when the Profile name changes", async ({api, app, page}) => {
  const {library, profile} = await createBaseline(api);
  const job = await jobWithRequirements(api, app, "formatted-refresh", ["Maintain durable workflow recovery."]);
  const evidence = library.roles[0]!.achievements[0]!;
  await scoreFor(api, app, job.jobId, evidence);
  const response = await tailored(api, job.jobId, profile.profileVersion);
  expect(response.status()).toBe(201);
  const path = "/v1/resumes/" + ((await response.json()) as {resume: Resume}).resume.resume_id;
  const read = async () => (await json<{resume: Resume}>(api, "get", path)).resume;
  const first = await read();
  await renderText(api, app, first);
  const accepted = (await json<{resume: Resume}>(api, "post", path + "/accept", {expected_version: (await read()).version})).resume;
  const original = await (await api.get(path + "/export?format=pdf&accepted=true")).body();
  await page.goto("/jobs/" + job.jobId + "?jobTab=resume");
  const editor = page.getByRole("textbox", {name: "Resume editor", exact: true});
  await editor.getByText(current(accepted).selected_variants[0]!.text, {exact: true}).dblclick();
  await page.getByRole("button", {name: "Bold", exact: true}).click();
  await page.getByRole("button", {name: "Save resume", exact: true}).click();
  await expect.poll(async () => (await read()).current_revision).not.toBe(accepted.current_revision);
  type Plate = {semanticId?: string; text?: string; bold?: boolean; children?: Plate[]};
  const bullet = (resume: Resume) => {
    const revision = current(resume) as ReturnType<typeof current> & {edit_draft: {plate_document: Plate[]}};
    const find = (rows: Plate[]): Plate | undefined => rows.map(row =>
      row.semanticId === evidence.achievement_id ? row : find(row.children ?? [])).find(Boolean);
    return find(revision.edit_draft.plate_document)?.children;
  };
  const formatted = await read();
  const savedMarks = bullet(formatted);
  expect(savedMarks).toEqual(expect.arrayContaining([expect.objectContaining({bold: true, text: expect.any(String)})]));
  const name = "Renamed Synthetic Candidate";
  const updated = await json<typeof profile>(api, "patch", "/v1/profile", {expectedProfileVersion: profile.profileVersion,
    profile: {...profile.profile, personal: {...profile.profile.personal, full_name: name}}});
  const refresh = await tailored(api, job.jobId, updated.profileVersion, formatted);
  expect(refresh.status(), await refresh.text()).toBe(201);
  const refreshed = await read();
  expect(bullet(refreshed)).toEqual(savedMarks);
  expect(current(refreshed).document.personal.full_name).toBe(name);
  expect(await renderText(api, app, refreshed)).toContain(name);
  // A rename across separately styled fragments has no unambiguous mapping.
  await page.reload();
  await editor.getByText(name, {exact: true}).dblclick();
  await page.getByRole("button", {name: "Italic", exact: true}).click();
  await page.getByRole("button", {name: "Save resume", exact: true}).click();
  await expect.poll(async () => (await read()).current_revision).not.toBe(refreshed.current_revision);
  const partlyStyled = await read();
  const next = await json<typeof profile>(api, "patch", "/v1/profile", {expectedProfileVersion: updated.profileVersion,
    profile: {...updated.profile, personal: {...updated.profile.personal, full_name: "Another Candidate Name"}}});
  const refused = await tailored(api, job.jobId, next.profileVersion, partlyStyled);
  expect(refused.ok()).toBe(false);
  expect((await refused.json()).error.code).toBe("manual_edit_conflict");
  expect((await read()).current_revision).toBe(partlyStyled.current_revision);
  expect(await (await api.get(path + "/export?format=pdf&accepted=true")).body()).toEqual(original);
});

test("a new authored achievement waits for current Fit and refreshes the same Search PDF", async ({api, app}) => {
  const {library, profile} = await createBaseline(api);
  const {jobId, resume} = await searchDraft(api, app, library);
  const original = current(resume);
  const printed = "Implemented a tested workflow recovery procedure across all services.";
  await json(api, "patch", "/v1/profile", {
    expectedProfileVersion: profile.profileVersion, profile: { ...profile.profile, resume: { ...profile.profile.resume,
      experience_entries: profile.profile.resume.experience_entries.map((role, index) => index ? role : {...role,
        achievement_ids: [...library.roles[0]!.achievements.map(a => a.achievement_id), "achievement:added-recovery"], bullets: [...role.bullets, printed]})}},
  });
  const read = async () => await getResume(api, resume.resume_id) as Resume & {wording_refresh?: {status: string}};
  await expect.poll(async () => (await read()).wording_refresh?.status).toBe("waiting_fit");
  expect(current(await read())).toEqual(original);
  const updatedLibrary = await json<Library>(api, "get", "/v1/profile/wording");
  const added = updatedLibrary.roles[0]!.achievements.at(-1)!;
  expect(updatedLibrary.variants.find(row => row.variant_id === added.baseline_variant_id)?.text).toBe(printed);
  const before = await json<{score: {assessments: {requirement_id: string}[]}; qualifications_current: boolean}>(api, "get", "/v1/jobs/" + jobId + "/fit");
  expect(before.qualifications_current).toBe(false);
  const pending = await json<PendingRefresh>(api, "get", "/v1/fit/refresh/pending");
  const refresh = await startRefresh(api, {...refreshPayload(pending, [jobId]), prepare_wording: false, prepare_coverage: false}, "new-recovery-evidence");
  const impact = await modelCall(app, "fit.catalog-impact");
  impact.reply(impactPartition(impact, {[before.score.assessments[0]!.requirement_id]: "affected"}));
  const qualifier = await modelCall(app, "fit.qualification-batch");
  qualifier.reply(qualificationBatchDecision(qualifier, () => ({achievementIds: [added.achievement_id],
    evidenceSourceIds: ["evidence:" + added.source_refs[0]!.source_id]})));
  await completed(api, refresh.runId);
  await expect.poll(async () => current(await read()).selected_variants.map(row => row.achievement_id), {timeout: 60_000}).toEqual([added.achievement_id]);
  const regenerated = current(await read());
  expect(regenerated.renders).toHaveLength(1);
  const pdf = await api.get("/v1/resumes/" + resume.resume_id + "/export?format=pdf&artifact_id=" + regenerated.renders[0]!.artifact_id);
  expect(pdf.status()).toBe(200);
  expect((await app.inspectPdf(await pdf.body())).text.replace(/\s+/gu, " ")).toContain(printed);
});

test("one source-bound selection resolves unmapped requirements and survives a worker restart", async ({ api, app }) => {
  const { library, profile } = await createBaseline(api);
  const chosen = library.roles[1]!.achievements[0]!;
  const lines = ["Build traceable tools for data ingest.", "Lead a physics laboratory."];
  const job = await jobWithRequirements(api, app, "batch-evidence", lines);
  const bySlot = new Map(job.requirements.map(row => [row.local_id, row.requirement_id]));
  const composing = tailored(api, job.jobId, profile.profileVersion);
  const call = await modelCall(app, selectionOperation);
  call.reply(selectionReply(call, { [bySlot.get("requirement-0")!]: chosen, [bySlot.get("requirement-1")!]: null }));
  const response = await composing;
  expect(response.status(), await response.text()).toBe(201);
  const { resume } = await response.json() as { resume: Resume };
  expect(current(resume)).toMatchObject({ achievement_selection: { selected_achievement_ids: [chosen.achievement_id],
    provenance: { receipt_id: expect.any(String) } }, selected_variants: [{ variant_id: chosen.baseline_variant_id }] });
  await app.restartWorker();
  const again = await tailored(api, job.jobId, profile.profileVersion, resume);
  expect(again.status(), await again.text()).toBe(201);
  const saved = (await again.json() as { resume: Resume }).resume;
  expect(current(saved).selected_variants).toEqual(current(resume).selected_variants);
  expect(app.external.calls.filter(row => row.body?.["operation"] === selectionOperation)).toHaveLength(1);

  const previouslyOmitted = library.roles[0]!.achievements[0]!;
  const variantText = "Documented the recovery workflow for an ingestion service.";
  const proposed = await json<Library>(api, "post", "/v1/profile/wording", {
    expectedProfileVersion: profile.profileVersion, achievementId: previouslyOmitted.achievement_id,
    sourceRefs: previouslyOmitted.source_refs, text: variantText,
  });
  const variant = proposed.variants.find(row => row.text === variantText)!;
  await json(api, "post", "/v1/profile/wording/" + encodeURIComponent(variant.variant_id) + "/decision", {
    expectedProfileVersion: proposed.profileVersion, expectedVariantRevision: variant.revision,
    exactText: variantText, decision: "approve",
  });
  const rechecking = await modelCall(app, selectionOperation);
  rechecking.reply(selectionReply(rechecking, {
    [bySlot.get("requirement-0")!]: { ...previouslyOmitted, baseline_variant_id: variant.variant_id },
    [bySlot.get("requirement-1")!]: null,
  }));
  await expect.poll(async () => current(await getResume(api, saved.resume_id)).selected_variants.map(row => row.variant_id),
    { timeout: 60_000 }).toEqual([variant.variant_id]);
  const refreshed = current(await getResume(api, saved.resume_id));
  expect(refreshed.renders).toHaveLength(1);
  expect(refreshed.document.experience.flatMap(role => role.bullets.map(row => row.text))).toEqual([variantText]);
});

test("manual wording approval rechecks its relevance against the exact replacement text", async ({api, app}) => {
  const {library, profile} = await createBaseline(api);
  const job = await jobWithRequirements(api, app, "manual-selection", ["Document workflow service recovery."]);
  const requirementId = job.requirements[0]!.requirement_id;
  const chosen = library.roles[0]!.achievements[0]!;
  const composing = tailored(api, job.jobId, profile.profileVersion);
  const call = await modelCall(app, selectionOperation);
  call.reply(selectionReply(call, { [requirementId]: chosen }));
  const result = await composing;
  expect(result.status()).toBe(201);
  const {resume} = await result.json() as {resume: Resume};
  await renderText(api, app, resume);
  const path = "/v1/resumes/" + resume.resume_id;
  const accepted = (await json<{resume: Resume}>(api, "post", path + "/accept",
    {expected_version: (await getResume(api, resume.resume_id)).version})).resume;
  const oldPdf = await api.get(path + "/export?format=pdf&accepted=true");
  expect(oldPdf.status()).toBe(200);
  const edited = structuredClone(current(accepted).document);
  const changed = "Documented the recovery procedure for the workflow service I implemented.";
  edited.experience[0]!.bullets[0]!.text = changed;
  const staged = (await json<{resume: Resume}>(api, "post", path + "/edit", {expected_version: accepted.version, document: edited})).resume;
  const approved = (await json<{resume: Resume}>(api, "post", path + "/approve-edits",
    {expected_version: staged.version, user_confirmed: true})).resume;
  expect(current(approved)).toMatchObject({achievement_selection: {status: "needs_refresh", requirements: [], provenance: null}});
  const variant = current(approved).selected_variants[0]!;
  expect(variant.text).toBe(changed);
  expect(variant.variant_id).not.toBe(chosen.baseline_variant_id);
  const verifying = await modelCall(app, selectionOperation);
  verifying.reply(selectionReply(verifying, { [requirementId]: {...chosen, baseline_variant_id: variant.variant_id} }));
  await expect.poll(async () => current(await getResume(api, resume.resume_id)), {timeout: 60_000}).toMatchObject({
    achievement_selection: {requirements: [{citations: {evidence: [{variant_id: variant.variant_id, quote: changed}]}}]},
    selected_variants: [{variant_id: variant.variant_id, text: changed}], renders: [expect.objectContaining({artifact_id: expect.any(String)})],
  });
  const final = await getResume(api, resume.resume_id);
  expect(final.accepted_revision_id).toBe(accepted.accepted_revision_id);
  expect(await (await api.get(path + "/export?format=pdf&accepted=true")).body()).toEqual(await oldPdf.body());
});

for (const fault of ["foreign requirement", "altered approved quote"] as const) {
  test("a selection with a " + fault + " cannot replace the accepted PDF", async ({ api, app }) => {
    const { library, profile } = await createBaseline(api);
    const foreign = await jobWithRequirements(api, app, "other-vacancy", ["Design agricultural sensors."]);
    const job = await jobWithRequirements(api, app, "preserve-selection", ["Document workflow recovery."]);
    const original = await acceptBaseline(api, job.jobId, profile.profileVersion);
    const exportPath = "/v1/resumes/" + original.resume_id + "/export?format=pdf&accepted=true";
    const before = await api.get(exportPath);
    expect(before.status()).toBe(200);
    const composing = tailored(api, job.jobId, profile.profileVersion, original);
    const call = await modelCall(app, selectionOperation);
    const answer = selectionReply(call, { [job.requirements[0]!.requirement_id]: library.roles[0]!.achievements[0]! });
    if (fault === "foreign requirement") answer.decisions[0]!.requirement_id = foreign.requirements[0]!.requirement_id;
    else answer.decisions[0]!.evidence[0]!.quote = "A claim absent from the approved wording.";
    call.reply(answer);
    const refused = await composing;
    expect(refused.ok()).toBe(false);
    expect((await refused.json()).error.code).toBe(fault === "foreign requirement" ? "model_schema_violation" : "resume_selection_invalid");
    const after = await getResume(api, original.resume_id);
    expect(after.current_revision).toBe(original.current_revision);
    expect(after.accepted_revision_id).toBe(original.accepted_revision_id);
    expect(after.revisions).toEqual(original.revisions);
    expect(await (await api.get(exportPath)).body()).toEqual(await before.body());
  });
}
