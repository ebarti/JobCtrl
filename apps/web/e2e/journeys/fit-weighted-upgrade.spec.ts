import { action, completed, expect, json, modelCall, terminal, test } from "../harness/fixtures.js";
import { acceptBaseline, baseline, createBaseline, current, type Resume } from "./core-data.js";
import { qualificationBatchDecision } from "./qualification-data.js";
import { typedExtraction } from "./requirements-data.js";
import { captureReusePosting } from "./reuse-data.js";

test.use({ sourceRevision: "1ff35ec1048e3b47906c9c5c2c75d77a83ef94a2" });

test("Weighted Fit upgrades current judgments once, preserves manual and submitted history and prepares a saved seven", async ({ api, app }) => {
  const profile = structuredClone(baseline);
  profile.resume.language_entries = ["English", "French"].map(language => ({ id: language.toLowerCase(), language, proficiency: "Fluent" }));
  const { profile: savedProfile } = await createBaseline(api, profile);
  // The predecessor's PDF audit verifies this built-in font on both CI platforms.
  const { template } = await json<{ template: { templateId: string; activeVersion: { versionId: string } } }>(
    api, "post", "/v1/resume-templates", { displayName: "Historical serif résumé", theme: { fontFamily: "serif" } },
  );
  await json(api, "post", "/v1/resume-templates/default", {
    templateId: template.templateId, versionId: template.activeVersion.versionId, expectedRevision: 0,
  });
  const { sources } = await json<{ sources: { source_id: string; path?: string[]; text: string }[] }>(api, "get", "/v1/profile/sources");
  const languages = ["English", "French", "Spanish"].map(language => ({
    language, proficiency: "Fluent", priority: "must_have" as const, text: "Required: fluent " + language + ".",
  }));
  type Score = { revision: number; score: number; computed_score: number; formula_version: string;
    source_binding: { assessment_ids: string[] }; correction: { correction_id: string } | null };
  type Fit = { current: boolean; score: Score; selection: { status: string; ready_for_materials: boolean; min_fit_score: number } };
  const fit = (id: string) => json<Fit>(api, "get", "/v1/jobs/" + id + "/fit");
  async function savedJob(slug: string, initial = false) {
    const unclear = "Additional qualifications to be agreed.";
    const description = [slug, ...languages.map(row => row.text), unclear].join("\n");
    const job = await captureReusePosting(api, slug, description);
    const path = "/v1/jobs/" + job.job_id;
    const pending = api.post(path + "/requirements", { data: { expected_revision: 0, expected_posting_revision: job.revision } });
    const extracted = await modelCall(app, "requirements.extract");
    extracted.reply(typedExtraction(extracted, { languages, status: "needs_review", undetermined: [
      { text: unclear, question: "Which other qualifications are required?", reason: "The employer leaves the qualification unnamed." },
    ] }));
    const response = await pending;
    expect(response.status(), await response.text()).toBe(200);
    const req = await response.json() as { status: string; languages: { requirement_id: string; language: string }[] };
    expect(req.status).toBe("partial");
    const assessed = api.post(path + "/fit/assess", { data: { expected_revision: 0, prepare_wording: false, prepare_coverage: false } });
    if (initial) {
      const qualification = await modelCall(app, "fit.qualification-batch");
      qualification.reply(qualificationBatchDecision(qualification, row => {
        const name = req.languages.find(item => item.requirement_id === row.requirement_id)!.language;
        if (name === "Spanish") return { kind: "missing" };
        const source = sources.find(item => item.path?.[1] === "language_entries" && item.text.includes(name))!;
        return { evidenceSourceIds: ["evidence:" + source.source_id] };
      }));
    }
    const accepted = await assessed;
    expect(accepted.status(), await accepted.text()).toBe(200);
    const old = await fit(job.job_id);
    expect(old).toMatchObject({ current: true, score: { formula_version: "requirement-fit-v4-priority", score: 4 } });
    return { job, old };
  }
  const ordinary = await savedJob("ordinary-weighted", true);
  const corrected = await savedJob("corrected-weighted");
  const stale = await savedJob("stale-weighted");
  const correctedFit = await json<Fit>(api, "post", "/v1/jobs/" + corrected.job.job_id + "/fit/correct", {
    expected_revision: corrected.old.score.revision, score: 8, rationale: "The owner chose eight for this job and these qualifications.",
  });
  const retained = await acceptBaseline(api, corrected.job.job_id, savedProfile.profileVersion);
  const artifact = current(retained).renders[0]!;
  const attachment = { resumeId: retained.resume_id, revisionId: retained.current_revision, artifactId: artifact.artifact_id, sha256: artifact.sha256! };
  await json(api, "post", "/v1/jobs/" + corrected.job.job_id + "/outcomes", {
    idempotencyKey: "weighted-upgrade-applied", kind: "applied_confirmation", submittedAttachment: attachment,
  });
  const pdfPath = "/v1/resumes/" + retained.resume_id + "/export?format=pdf&accepted=true";
  const originalBytes = await (await api.get(pdfPath)).body();
  await json(api, "patch", "/v1/jobs/" + stale.job.job_id, {
    expectedRevision: stale.job.revision, description: "An edited posting that replaces its original language demands.",
  });
  expect((await fit(stale.job.job_id)).current).toBe(false);
  const paid = app.external.calls.filter(call => call.path === "/model").length;
  await app.upgradeSource();
  const upgraded = await fit(ordinary.job.job_id);
  expect(upgraded).toMatchObject({ current: true, selection: { status: "eligible", min_fit_score: 7, ready_for_materials: true }, score: {
    formula_version: "requirement-fit-v5-weighted", revision: ordinary.old.score.revision + 1, computed_score: 7, score: 7,
    score_range: { low: 6, high: 8 }, source_binding: { assessment_ids: ordinary.old.score.source_binding.assessment_ids },
  } });
  expect(await fit(corrected.job.job_id)).toMatchObject({ current: true, score: { computed_score: 7, score: 8,
    correction: correctedFit.score.correction, revision: correctedFit.score.revision + 1 } });
  expect(await fit(stale.job.job_id)).toMatchObject({ current: false, score: stale.old.score });
  const history = () => json<{ versions: Score[] }>(api, "get", "/v1/jobs/" + ordinary.job.job_id + "/fit/history");
  expect((await history()).versions).toEqual([upgraded.score, ordinary.old.score]);
  const summaries = await json<{ summaries: Record<string, Fit> }>(api, "post", "/v1/fit/summaries", { job_ids: [ordinary.job.job_id] });
  expect(summaries.summaries[ordinary.job.job_id]).toMatchObject({ selection: upgraded.selection, score: { score: 7 } });
  const prepare = await action(api, "preparation.run", { recipe: "prepare", scope: "selected", job_ids: [ordinary.job.job_id] });
  await completed(api, prepare.runId);
  const { resumes } = await json<{ resumes: Resume[] }>(api, "get", "/v1/resumes?jobId=" + ordinary.job.job_id);
  expect(resumes).toHaveLength(1);
  expect(current(resumes[0]!)).toMatchObject({ mode: "tailored", draft_fit_binding: { minimum: 7, override: false, revision: upgraded.score.revision } });
  const generated = current(resumes[0]!).renders[0]!;
  const pdf = await api.get("/v1/resumes/" + resumes[0]!.resume_id + "/export?format=pdf&artifact_id=" + generated.artifact_id);
  expect((await pdf.body()).subarray(0, 5).toString()).toBe("%PDF-");
  const prepared = resumes[0]!, resumePath = "/v1/resumes/" + prepared.resume_id;
  const accepted = await json<{ resume: Resume }>(api, "post", resumePath + "/accept", { expected_version: prepared.version, override_review: true });
  const authored = structuredClone(current(accepted.resume).document);
  const role = authored.experience[0]!;
  const savedBullet = current(retained).document.experience.find(entry => entry.id === role.id)!.bullets[0]!;
  role.bullets.unshift({ ...savedBullet, text: "Pending user wording that has not been approved." });
  const { resume: edited } = await json<{ resume: Resume }>(api, "post", resumePath + "/edit", { expected_version: accepted.resume.version, document: authored });
  expect(current(edited).mechanical.status).not.toBe("valid");
  expect(current(edited).renders).toHaveLength(0);
  const retry = await action(api, "preparation.run", { recipe: "prepare", scope: "selected", job_ids: [ordinary.job.job_id] });
  expect(await terminal(api, retry.runId)).toMatchObject({ status: "failed", errorCode: "preparation_partial" });
  expect(await json(api, "get", "/v1/preparation/runs/" + retry.runId)).toMatchObject({ steps: expect.arrayContaining([
    expect.objectContaining({ stage: "compose", status: "failed", errorCode: "search_resume_not_current" }),
  ]) });
  const { resume: unchanged } = await json<{ resume: Resume }>(api, "get", resumePath);
  expect(unchanged.version).toBe(edited.version);
  expect(unchanged.current_revision).toBe(edited.current_revision);
  expect(current(unchanged)).toMatchObject({ document: authored, renders: [], render_attempts: [] });
  const previouslyAccepted = await api.get(resumePath + "/export?format=pdf&accepted=true");
  expect(await previouslyAccepted.body()).toEqual(await pdf.body());
  await app.restartWorker();
  expect((await history()).versions).toEqual([upgraded.score, ordinary.old.score]);
  const { events } = await json<{ events: { payload: { reason?: string } }[] }>(api, "get",
    "/v1/events?aggregateId=" + ordinary.job.job_id + "&type=FitAssessed");
  expect(events.filter(event => event.payload.reason === "formula_updated")).toMatchObject([{ payload: {
    jobId: ordinary.job.job_id, revision: upgraded.score.revision, previousRevision: ordinary.old.score.revision, formulaVersion: upgraded.score.formula_version,
  } }]);
  expect(await json(api, "get", "/v1/jobs/" + corrected.job.job_id + "/application"))
    .toMatchObject({ application: { submittedAttachment: { status: "known", ...attachment } } });
  expect(await (await api.get(pdfPath)).body()).toEqual(originalBytes);
  expect(app.external.calls.filter(call => call.path === "/model")).toHaveLength(paid);
});
