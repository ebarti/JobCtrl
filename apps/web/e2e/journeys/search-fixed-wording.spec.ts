import { test, expect, action, completed, json, modelCall } from "../harness/fixtures.js";
import { createBaseline, current, type Library, type Resume } from "./core-data.js";
import { groupedCoverageDecision, type FitState, type GroupedCoverageContext } from "./fit-data.js";
import { indeedPage } from "./indeed-data.js";
import { catalogMatching, citeSources, typedExtraction } from "./requirements-data.js";
import { qualificationBatchDecision } from "./qualification-data.js";
import { acceptReuseRequirements, captureReusePosting } from "./reuse-data.js";
import { admitPreviousSearch, previousSearchTest, servePostingAssessment, serveQualification } from "./search-assessment-data.js";

const ownDemand = "Maintain durable workflow recovery.";
const peerDemand = "Document rollback procedures for a workflow service.";

test.use({ modelReceiptDebugger: true });

function context(call: Awaited<ReturnType<typeof modelCall>>) {
  return call.body["context"] as GroupedCoverageContext & { scope?: string };
}

for (const mode of ["covered", "no gap", "protected incumbent", "promoted", "promoted pending restart",
  "promoted approval restart", "promoted failed restart", "promoted refused restart", "borrowed authoring"] as const) {
  previousSearchTest(`previously admitted fixed Search wording checks only the current job before ${mode}`, async ({ api, app, page }) => {
    test.setTimeout(60_000);
    const { library } = await createBaseline(api);
    // The frozen predecessor renders the real PDF with its original audit.
    const { template } = await json<{ template: { templateId: string; activeVersion: { versionId: string } } }>(
      api, "post", "/v1/resume-templates", { displayName: "Historical serif résumé", theme: { fontFamily: "serif" } },
    );
    await json(api, "post", "/v1/resume-templates/default", {
      templateId: template.templateId, versionId: template.activeVersion.versionId, expectedRevision: 0,
    });
    const wantsProposal = mode.startsWith("promoted");
    const borrowed = mode === "borrowed authoring";
    const refusedBeforeAdmission = mode === "promoted refused restart";
    const failedProposal = mode === "promoted failed restart" || refusedBeforeAdmission;
    const configureAI = async (enabled: boolean) => {
      const settings = await json<{ revision: number; aiExecutionPolicy: Record<string, unknown> }>(api, "get", "/v1/settings");
      await json(api, "patch", "/v1/settings", { expectedRevision: settings.revision,
        aiExecutionPolicy: { ...settings.aiExecutionPolicy, enabled } });
    };
    if (mode === "protected incumbent" || borrowed) {
      const settings = await json<{ revision: number }>(api, "get", "/v1/settings");
      await json(api, "patch", "/v1/settings", { expectedRevision: settings.revision, dailyBudgetUsd: 0, laneConcurrency: { scoring: 2 } });
    }
    const achievement = library.roles[0]!.achievements[0]!;
    const evidence = `evidence:${achievement.source_refs[0]!.source_id}`;
    const peer = await captureReusePosting(api, "fixed-wording-unsolicited-peer", peerDemand);
    const { snapshot: peerRequirements } = await acceptReuseRequirements(api, app, peer,
      [{ localId: "rollback", text: peerDemand }], { rollback: { verdict: "new" } });
    const peerFit = api.post(`/v1/jobs/${peer.job_id}/fit/assess`, {
      data: { expected_revision: 0, prepare_wording: false, prepare_coverage: false },
    });
    await serveQualification(app, library);
    const acceptedPeer = await peerFit;
    expect(acceptedPeer.status(), await acceptedPeer.text()).toBe(200);
    const peerRequirement = peerRequirements.requirements[0]!.requirement_id;
    const options = { prepareResumes: true, boards: ["indeed"], queries: ["Synthetic systems engineer"],
      locations: ["Madrid"], newJobLimit: 1, hoursOld: 0 };
    const search = await admitPreviousSearch(api, app, options);
    const posting = { job_key: "fixed-wording-primary", url: "https://www.indeed.com/viewjob?jk=fixed-wording-primary",
      title: "Synthetic Systems Engineer", company: "Synthetic Workflow", description: ownDemand, location: "Madrid" };
    (await app.external.next({ match: call => call.path === "/jobstreaming/indeed" }))
      .respond(indeedPage({ jobs: [posting], cursor: null, complete: true }));
    await servePostingAssessment(app, library, posting);
    const first = await modelCall(app, "fit.wording-coverage-grouped");
    const local = context(first);
    expect(local.scope).toBe("fixed_job");
    expect(first.body["prompt_version"]).toBe("fit-fixed-job-wording-v1");
    expect(first.body["context"]).not.toHaveProperty("accepted_qualifications");
    expect(local.binding.requirements).toHaveLength(1);
    expect(local.binding.requirements[0]!.requirement_id).not.toBe(peerRequirement);
    expect(local.missing_relations).toHaveLength(1);
    const ownRequirement = local.binding.requirements[0]!.requirement_id;
    const { jobIds } = await json<{ jobIds: string[] }>(api, "get", `/v1/preparation/runs/${search.runId}`);
    const jobId = jobIds[0]!;
    const drafts = async () => (await json<{ resumes: Resume[] }>(api, "get", `/v1/resumes?jobId=${jobId}`)).resumes;
    const early = (await drafts())[0]!;
    const artifact = current(early).renders[0]!.artifact_id;
    const pdf = `/v1/resumes/${early.resume_id}/export?format=pdf&artifact_id=${artifact}`;
    const original = await api.get(pdf);
    expect(original.ok()).toBe(true);
    const bytes = await original.body();
    let incumbentCoverage: unknown;
    let promotedApproval: { variantId: string; text: string } | undefined;
    let manual: Awaited<ReturnType<typeof action>> | undefined;
    let borrowedCall: Awaited<ReturnType<typeof modelCall>> | undefined;
    if (mode === "protected incumbent" || borrowed) {
      manual = await action(api, "fit.refresh_coverage", { job_id: jobId, prepare_wording: borrowed });
      const protectedCall = await modelCall(app, "fit.wording-coverage-grouped");
      expect(protectedCall.body["prompt_version"]).toBe("fit-wording-coverage-demand-v1");
      protectedCall.reply(groupedCoverageDecision(protectedCall, borrowed ? {
        evidenceSourceId: evidence, status: "partial", action: "propose_wording", gapRequirementIds: [ownRequirement],
      } : {
        evidenceSourceId: evidence, status: "covered", action: "reuse_approved", reusableVariantId: achievement.baseline_variant_id,
      }));
      if (borrowed) borrowedCall = await modelCall(app, "profile.wording_authoring");
      else {
        await completed(api, manual.runId);
        incumbentCoverage = (await json<FitState>(api, "get", `/v1/jobs/${jobId}/fit`)).coverage;
        expect(incumbentCoverage).toMatchObject({ current_wordings: [expect.objectContaining({ current: true })],
          relations: [expect.objectContaining({ covered: true, determination_id: expect.any(String) })] });
      }
    }
    if (mode === "covered") await app.armModelReceiptPause("fit.wording-coverage-grouped");
    first.reply(groupedCoverageDecision(first, mode === "covered" ? {
      evidenceSourceId: evidence, status: "covered", action: "reuse_approved", reusableVariantId: achievement.baseline_variant_id,
    } : wantsProposal || borrowed ? {
      evidenceSourceId: evidence, status: "partial", action: "propose_wording", gapRequirementIds: [ownRequirement],
    } : { evidenceSourceId: evidence, status: "partial", action: "no_meaningful_gap" }));

    if (mode === "covered") {
      const receiptId = await app.waitForModelReceiptPause();
      const settled = await app.wordingCoverageReceipts();
      expect(settled).toMatchObject([{ receiptId, status: "succeeded" }]);
      const restarted = await app.restartWorker();
      expect(restarted.current).not.toBe(restarted.previous);
    }
    if (wantsProposal) {
      const global = await modelCall(app, "fit.wording-coverage-grouped");
      expect(global.body["prompt_version"]).toBe("fit-wording-coverage-demand-v1");
      expect(context(global).binding.requirements.map((row) => row.requirement_id).sort()).toEqual([ownRequirement, peerRequirement].sort());
      expect(context(global).missing_relations.map((row) => row.requirement_id)).toEqual([peerRequirement]);
      if (mode.endsWith("restart")) await app.armModelReceiptPause("fit.wording-proposal-published");
      if (refusedBeforeAdmission) await configureAI(false);
      global.reply(groupedCoverageDecision(global, {
        evidenceSourceId: evidence, status: "partial", action: "propose_wording", gapRequirementIds: [ownRequirement, peerRequirement],
      }));
      const approvedText = "Documented workflow recovery for the service I implemented.";
      if (!refusedBeforeAdmission) {
        const authoring = await modelCall(app, "profile.wording_authoring");
        authoring.reply(failedProposal ? {} : { support: "supported", text: approvedText,
          rationale: "Account for the current job’s supported recovery demand.", citations: citeSources(authoring, [achievement.source_refs[0]!.source_id]) });
      }
      if (mode.endsWith("restart")) {
        const proposalId = await app.waitForModelReceiptPause();
        expect(proposalId).toBeTruthy();
        if (mode === "promoted approval restart") {
          const review = await json<Library>(api, "get", "/v1/profile/wording");
          const variant = review.variants.find((row) => row.text === approvedText)!;
          expect(variant.status).toBe("pending");
          await json(api, "post", `/v1/profile/wording/${encodeURIComponent(variant.variant_id)}/decision`, {
            expectedProfileVersion: review.profileVersion, expectedVariantRevision: variant.revision,
            exactText: approvedText, decision: "approve",
          });
          promotedApproval = { variantId: variant.variant_id, text: approvedText };
        }
        if (refusedBeforeAdmission) await configureAI(true);
        await app.restartWorker();
        if (mode === "promoted approval restart") {
          const currentChoices = await modelCall(app, "fit.wording-coverage-grouped");
          expect(context(currentChoices).binding.approved_variants).toHaveLength(2);
          try {
            // Let the independent wording refresh publish while this Search still holds its recheck.
            await expect.poll(async () => current((await drafts())[0]!)).toMatchObject({
              selected_variants: expect.arrayContaining([expect.objectContaining({ variant_id: promotedApproval!.variantId })]),
              renders: [expect.objectContaining({ artifact_id: expect.any(String) })],
            });
          } finally {
            currentChoices.reply(groupedCoverageDecision(currentChoices, {
              evidenceSourceId: evidence, status: "partial", action: "no_meaningful_gap",
            }));
          }
        }
      }
    }
    const result = (await completed(api, search.runId)).result;
    if (mode === "promoted approval restart") {
      // The exact rendered bytes stay available after restart. Approval also
      // changes the maintained wording, so this earlier PDF is no longer ready.
      expect(result).toMatchObject({ status: "partial", preparation: {
        readyResumes: 0, assessedJobs: 1,
        failures: expect.arrayContaining([expect.objectContaining({ jobId, stage: "render", code: "search_resume_not_current" })]),
      } });
      const maintained = current((await drafts())[0]!);
      expect(maintained.revision_id).not.toBe(current(early).revision_id);
      const refreshed = await api.get(`/v1/resumes/${early.resume_id}/export?format=pdf&artifact_id=${maintained.renders[0]!.artifact_id}`);
      expect(refreshed.ok()).toBe(true);
      expect((await app.inspectPdf(await refreshed.body())).text.replace(/\s+/g, " ")).toContain(promotedApproval!.text);
    } else {
      expect(result).toMatchObject({ status: "completed", preparation: {
        readyResumes: 1, assessedJobs: 1, wordingProposals: wantsProposal && !failedProposal ? 1 : 0,
        wordingIssues: failedProposal ? 1 : 0,
      } });
    }
    expect(await app.wordingCoverageReceipts()).toHaveLength(mode === "promoted approval restart" ? 3 : wantsProposal || incumbentCoverage || borrowed ? 2 : 1);
    if (borrowedCall) {
      borrowedCall.reply({ support: "supported", text: "Documented workflow recovery for the service I implemented.",
        rationale: "Use the existing recovery facts.", citations: citeSources(borrowedCall, [achievement.source_refs[0]!.source_id]) });
      await completed(api, manual!.runId);
    }
    const savedDraft = (await drafts())[0]!;
    const saved = savedDraft.revisions.find(row => row.revision_id === current(early).revision_id)!;
    expect(saved).toMatchObject({ revision_id: current(early).revision_id, selected_variants: current(early).selected_variants,
      renders: current(early).renders });
    if (mode !== "promoted approval restart") {
      expect(savedDraft.current_revision).toBe(saved.revision_id);
      expect(saved).toMatchObject({ fixed_wording_coverage: { status: "checked", manifest: {
        requirements: [expect.objectContaining({ requirement_id: ownRequirement, covered: mode === "covered" || mode === "protected incumbent" })],
      } } });
    }
    const fit = await json<FitState>(api, "get", `/v1/jobs/${jobId}/fit`);
    // The local positive is in this exact PDF's manifest, not a catalog selection.
    if (incumbentCoverage) expect(fit.coverage).toEqual(incumbentCoverage);
    else expect(fit.coverage).toMatchObject({ current_wordings: [], relations: [] });
    if (mode === "covered") {
      expect(fit.coverage).toMatchObject({ fixed_job_relations: [expect.objectContaining({ status: "covered", requirement_id: ownRequirement })] });
      await page.goto(`/jobs/${jobId}?jobTab=fit`);
      const wording = page.getByRole("region", { name: "Approved wording coverage", exact: true });
      await expect(wording.getByText("Approved-text check for this job · 1 requirement covered", { exact: true })).toBeVisible();
      await expect(wording.getByText(/1 requirement has no maintained wording/)).toBeVisible();
    }
    if (refusedBeforeAdmission) expect(app.external.calls.filter(row => row.body?.["operation"] === "profile.wording_authoring")).toHaveLength(0);
    const recorded = await api.get(pdf);
    expect(recorded.ok()).toBe(true);
    expect(await recorded.body()).toEqual(bytes);

    if (mode === "no gap") {
      // The next admission has no automatic wording stage, even in this upgraded workspace.
      const later = await action(api, "discovery.search", options);
      const listing = await app.external.next({ match: call => call.path === "/jobstreaming/indeed" });
      const equivalent = { ...posting, job_key: "fixed-wording-equivalent", url: "https://www.indeed.com/viewjob?jk=fixed-wording-equivalent" };
      listing.respond(indeedPage({ jobs: [equivalent], cursor: null, complete: true }));
      const extract = await modelCall(app, "requirements.extract");
      extract.reply(typedExtraction(extract, { requirements: [{ localId: "capability", text: ownDemand }] }));
      const match = await modelCall(app, "requirements.match_catalog");
      match.reply(catalogMatching(match, { capability: { verdict: "equivalent", requirementId: ownRequirement } }));
      // Upgrading contracts may require requalification. The receipt belongs to this new Fit.
      const settled = completed(api, later.runId);
      const call = await Promise.race([settled.then(() => null),
        app.external.next({ match: row => row.path === "/model" })]);
      if (call) {
        expect(call.body?.["operation"]).toBe("fit.qualification-batch");
        call.reply(qualificationBatchDecision(call, () => ({ achievementIds: [achievement.achievement_id], evidenceSourceIds: [evidence] })));
      }
      expect((await settled).result).toMatchObject({ status: "completed", newJobs: 1, preparation: { readyResumes: 1 } });
      expect(await app.wordingCoverageReceipts()).toHaveLength(1);
    }
  });
}
