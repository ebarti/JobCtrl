import { action, completed, expect, json, modelCall, test } from "../harness/fixtures.js";
import { baseline, createBaseline, current, type Resume } from "./core-data.js";
import type { FitAssessment, FitState } from "./fit-data.js";
import { indeedPage } from "./indeed-data.js";
import { qualificationBatchDecision, qualificationBindings } from "./qualification-data.js";
import { catalogMatching, modelSources, typedExtraction } from "./requirements-data.js";

const skill = { localId: "workflow", text: "Demonstrate durable workflow recovery.", category: "skill" } as const;
const experience = { localId: "ownership", text: "Establish review ownership for operational changes.", category: "professional_experience" } as const;
const language = { text: "Use English at professional working proficiency.", language: "English", proficiency: "Professional working proficiency" };
const education = { text: "Hold an engineering degree.", qualification: "Engineering degree", subjects: ["Engineering"] };

test.use({ modelReceiptDebugger: true });

for (const [mode, title] of [
  ["category", "qualifies and renders after a narrowed Fit evidence-category repair"],
  ["refused", "stops after one refused Fit evidence-category repair"],
  ["uncited", "repairs an existing Fit achievement selected without its own citation"],
] as const) {
  test(`Search ${title}`, async ({ api, app }) => {
    const refusedAgain = mode === "refused";
    const uncitedAchievement = mode === "uncited";
    const authored = structuredClone(baseline);
    authored.resume.language_entries = [{ id: "english", language: language.language, proficiency: language.proficiency }];
    // The same word appears in Skills, which remains ineligible as Language evidence.
    authored.resume.skill_categories[0]!.items.push("English");
    const { library } = await createBaseline(api, authored);
    const achievement = library.roles[0]!.achievements[0]!;
    const achievementSourceId = `evidence:${achievement.source_refs[0]!.source_id}`;
    const ownership = library.roles[0]!.achievements[1]!;
    const ownershipSourceId = `evidence:${ownership.source_refs[0]!.source_id}`;
    const settings = await json<{ revision: number }>(api, "get", "/v1/settings");
    await json(api, "patch", "/v1/settings", { expectedRevision: settings.revision, dailyBudgetUsd: 0 });
    const { sources } = await json<{ sources: { source_id: string; path?: string[] }[] }>(api, "get", "/v1/profile/sources");
    const source = (section: string) => `evidence:${sources.find(row => row.path?.[1] === section)!.source_id}`;
    const skillId = source("skill_categories");
    const languageId = source("language_entries");
    const educationId = source("education_entries");
    const reusable = uncitedAchievement ? [skill, experience] : [skill];
    const posting = {
      job_key: "synthetic-fit-category", url: "https://www.indeed.com/viewjob?jk=synthetic-fit-category",
      title: "Synthetic Engineer", company: "Synthetic Company", location: "Madrid",
      description: [...reusable.map(row => row.text), language.text, ...(refusedAgain ? [education.text] : [])].join("\n"),
    };
    const run = await action(api, "discovery.search", {
      boards: ["indeed"], queries: ["Synthetic Engineer"], locations: ["Madrid"], newJobLimit: 1, hoursOld: 0,
      prepareResumes: true,
    });
    const board = await app.external.next({ match: call => call.path === "/jobstreaming/indeed" });
    board.respond(indeedPage({ jobs: [posting], cursor: null, complete: true }));
    const extraction = await modelCall(app, "requirements.extract");
    extraction.reply(typedExtraction(extraction, { requirements: reusable, languages: [language], education: refusedAgain ? [education] : [] }));
    const matching = await modelCall(app, "requirements.match_catalog");
    matching.reply(catalogMatching(matching, Object.fromEntries(reusable.map(row => [row.localId, { verdict: "new" as const }]))));
    const initial = await modelCall(app, "fit.qualification-batch");
    const initialBindings = qualificationBindings(initial);
    const savedSkill = initialBindings.find(row => row.category === "skill")!;
    const savedLanguage = initialBindings.find(row => row.category === "language")!;
    expect(savedSkill.permitted_evidence_ids).toContain(achievementSourceId);
    expect(savedLanguage.permitted_evidence_ids).toEqual([languageId]);
    expect(modelSources(initial).map(row => row.source_id)).toContain(skillId);
    initial.reply(qualificationBatchDecision(initial, row => {
      if (row.category === "skill") return { evidenceSourceIds: [achievementSourceId], achievementIds: [achievement.achievement_id] };
      if (row.category === "professional_experience") {
        expect(row.permitted_evidence_ids).toEqual(expect.arrayContaining([achievementSourceId, ownershipSourceId]));
        // Both the ID and the quoted fact are individually offered. The fact belongs to a different achievement.
        return { kind: "transferable", evidenceSourceIds: [achievementSourceId], achievementIds: [ownership.achievement_id] };
      }
      return { evidenceSourceIds: [uncitedAchievement ? languageId : skillId], evidenceRoute: row.category === "education" ? "education" : null };
    }));

    const retry = await modelCall(app, "fit.qualification-batch");
    const retried = qualificationBindings(retry);
    const rejected = initialBindings.filter(row => uncitedAchievement ? row.category === "professional_experience" : row.category !== "skill");
    expect(retried).toEqual(rejected.map((row, index) => ({ ...row, requirement_index: index + 1 })));
    const initialReceipt = (await app.fitProviderReceipts()).find(row => row.status === "succeeded")!;
    expect(initialReceipt).toMatchObject({ costUsd: 0.0001, ownerKey: expect.any(String) });
    const retryContext = retry.body["context"] as { qualification_repair: unknown; qualification_achievement_version?: string;
      achievements: { achievement_id: string; evidence_citation_indices?: number[] }[] };
    expect(retryContext.qualification_repair).toEqual({
      prior_receipt_id: initialReceipt.receiptId,
      failures: retried.map(row => ({ source_id: row.source_id,
        code: uncitedAchievement ? "fit_achievement_binding_invalid" : "fit_evidence_category_invalid" })),
    });
    const retrySourceIds = modelSources(retry).map(row => row.source_id);
    expect(retrySourceIds).not.toContain(skillId);
    if (uncitedAchievement) {
      expect(retrySourceIds).not.toContain(languageId);
      expect(retryContext.qualification_achievement_version).toBe("fit-qualification-achievement-indices-v1");
      const offeredOwnership = retryContext.achievements.find(row => row.achievement_id === ownership.achievement_id)!;
      expect(offeredOwnership.evidence_citation_indices?.map(index => retrySourceIds[index - 1])).toEqual([ownershipSourceId]);
    } else {
      expect(retrySourceIds).toContain(languageId);
    }
    expect(retry.body["provider"]).toBe(initial.body["provider"]);
    expect(retry.body["model"]).toBe(initial.body["model"]);
    expect(retry.body["lane"]).toBe("scoring");
    const { jobs } = await json<{ jobs: { job_id: string; url: string }[] }>(api, "get", "/v1/jobs");
    const job = jobs.find(row => row.url === posting.url)!.job_id;
    const readFit = () => json<Omit<FitState, "score"> & { score: FitState["score"] | null }>(api, "get", `/v1/jobs/${job}/fit`);
    const requirementLibrary = await json<{ requirements: { requirement_id: string; assessment: FitAssessment }[] }>(api, "get", "/v1/fit/requirement-library");
    const acceptedSkill = requirementLibrary.requirements.find(row => row.requirement_id === savedSkill.requirement_id)!.assessment;
    expect(acceptedSkill).toMatchObject({ determination_id: initialReceipt.receiptId, kind: "matched" });
    expect(await readFit()).toMatchObject({ score: null });

    if (mode === "category") await app.armModelReceiptPause();
    retry.reply(qualificationBatchDecision(retry, row => uncitedAchievement
      ? { achievementIds: [ownership.achievement_id], evidenceSourceIds: [ownershipSourceId] }
      : { evidenceRoute: row.category === "education" ? "education" : null, evidenceSourceIds: [refusedAgain ? educationId : languageId] }));
    if (mode === "category") {
      const paid = await app.waitForModelReceiptPause();
      expect(await app.fitProviderReceipts()).toContainEqual(expect.objectContaining({ receiptId: paid, status: "succeeded" }));
      expect(await readFit()).toMatchObject({ score: null });
      await app.restartWorker();
      await expect.poll(async () => (await readFit()).current, { timeout: 15_000 }).toBe(true);
    }
    const outcome = await completed(api, run.runId);
    const receipts = await app.fitProviderReceipts();
    expect(receipts).toHaveLength(2);
    expect(receipts).toContainEqual(initialReceipt);
    const repairReceipt = receipts.find(row => row.receiptId !== initialReceipt.receiptId)!;
    expect(repairReceipt).toMatchObject({ status: "succeeded", costUsd: 0.0001,
      ownerKey: `${initialReceipt.ownerKey}:evidence-${uncitedAchievement ? "achievement" : "category"}-repair` });
    expect(repairReceipt.inputFingerprint).not.toBe(initialReceipt.inputFingerprint);
    const { resumes } = await json<{ resumes: Resume[] }>(api, "get", `/v1/resumes?jobId=${job}`);
    if (refusedAgain) {
      expect(outcome.result).toMatchObject({ preparation: { assessedJobs: 0, failedJobs: 1,
        failures: [{ jobId: job, stage: "fit", code: "fit_evidence_category_invalid" }] } });
      expect(await readFit()).toMatchObject({ score: null });
      expect(resumes).toHaveLength(0);
      return;
    }
    expect(outcome.result).toMatchObject({ preparation: { assessedJobs: 1, readyResumes: 1, failedJobs: 0 } });
    expect(await readFit()).toMatchObject({ current: true, score: { revision: 1, assessments: expect.arrayContaining([
      expect.objectContaining({ requirement_id: savedSkill.requirement_id, assessment_id: acceptedSkill.assessment_id,
        determination_id: initialReceipt.receiptId }),
      expect.objectContaining({ requirement_id: savedLanguage.requirement_id, kind: "matched",
        determination_id: uncitedAchievement ? initialReceipt.receiptId : repairReceipt.receiptId,
        evidence_refs: [expect.objectContaining({ source_id: languageId.slice("evidence:".length) })] }),
      ...(uncitedAchievement ? [expect.objectContaining({ requirement_id: rejected[0]!.requirement_id, kind: "matched",
        determination_id: repairReceipt.receiptId, achievement_ids: [ownership.achievement_id],
        evidence_refs: [expect.objectContaining({ source_id: ownershipSourceId.slice("evidence:".length) })] })] : []),
    ]) } });
    expect(resumes).toHaveLength(1);
    const resume = resumes[0]!;
    const artifact = current(resume).renders[0]!.artifact_id;
    const pdf = await api.get(`/v1/resumes/${resume.resume_id}/export?format=pdf&artifact_id=${artifact}`);
    expect(pdf.status()).toBe(200);
    const bytes = await pdf.body();
    expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");
    const rendered = await app.inspectPdf(bytes);
    expect(rendered.pages).toBeGreaterThan(0);
    expect(rendered.text.replace(/\s+/g, " ")).toContain("Synthetic Candidate");
  });
}
