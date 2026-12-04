import { action, completed, expect, json, modelCall, terminal, test, type ExternalCall } from "../harness/fixtures.js";
import { baseline, createBaseline } from "./core-data.js";
import { replyRoleTarget } from "./discovery-role-scope-data.js";
import { createScoredFit, type FitState } from "./fit-data.js";
import { linkedinCard } from "./linkedin-data.js";
import { posting, respondProducer } from "./preparation-cohort-data.js";
import { citeSources, modelSources } from "./requirements-data.js";
import { captureReusePosting } from "./reuse-data.js";

test("Jobs explains role analysis stopped by disabled AI and waits for an explicit restart", async ({ api, app, page }) => {
  await createBaseline(api, { ...baseline, experience: { target_role: "Synthetic systems engineer", target_locations: "Madrid" } });
  const discovery = await json<{ revision: number }>(api, "get", "/v1/discovery/settings");
  await json(api, "patch", "/v1/discovery/settings", {
    expectedRevision: discovery.revision, boards: ["linkedin"], hoursOld: 0, newJobLimit: 1,
  });
  const setAI = async (enabled: boolean) => {
    const settings = await json<{ revision: number }>(api, "get", "/v1/settings");
    await json(api, "patch", "/v1/settings", { expectedRevision: settings.revision, aiExecutionPolicy: { enabled } });
  };
  await page.goto("/jobs");
  const admission = page.waitForResponse((response) => new URL(response.url()).pathname === "/v1/actions/discovery.search"
    && response.request().method() === "POST");
  await page.getByRole("button", { name: "Start search", exact: true }).click();
  const admitted = await admission;
  expect(admitted.status()).toBe(202);
  const { runId } = await admitted.json() as { runId: string };
  const listing = await app.external.next();
  expect(listing.path).toContain("/jobstreaming/linkedin/jobs-guest/jobs/api/seeMoreJobPostings/search?");
  listing.raw(linkedinCard(1937));
  const detailRequest = await app.external.next();
  expect(detailRequest.path).toBe("/jobstreaming/linkedin/jobs/view/1937");
  const description = "Maintain durable workflow recovery in Madrid.";
  detailRequest.raw(`<div class="show-more-less-html__markup"><p>${description}</p></div>`);
  const target = await modelCall(app, "discovery.role_target_match");
  await setAI(false);
  replyRoleTarget(target, "match", undefined, "local_match");
  const { newJobIds } = (await completed(api, runId)).result as { newJobIds: string[] };
  expect(newJobIds).toHaveLength(1);
  const [jobId] = newJobIds;
  const jobPath = `/v1/jobs/${jobId}`;
  const runPath = `/v1/preparation/runs/${runId}`;
  const row = page.getByRole("row").filter({ hasText: "Synthetic Systems Engineer" });
  await expect(row.getByRole("link", { name: "Role analysis · AI off", exact: true })).toHaveAttribute("href", `/runs/${runId}`);
  const historical = await json(api, "get", runPath);
  expect(historical).toMatchObject({ status: "partial", steps: expect.arrayContaining([
    expect.objectContaining({ jobId, stage: "role_analysis", status: "failed", errorCode: "ai_disabled" }),
    expect.objectContaining({ jobId, stage: "fit", status: "blocked" }),
  ]) });
  const attempts = async () => (await json<{ attempts: unknown[] }>(api, "get", `${jobPath}/snapshots`)).attempts;
  expect(await attempts()).toContainEqual(expect.objectContaining({ failure_code: "ai_disabled", data: {
    operation: "role_analysis", failures: [expect.objectContaining({ code: "ai_disabled" })],
  } }));
  const modelCalls = () => app.external.calls.filter((call) => call.path === "/model").map((call) => call.body["operation"]);
  expect(modelCalls()).toEqual(["discovery.role_target_match"]);
  await row.getByRole("button", { name: /Open job.*Synthetic Systems Engineer/ }).press("Enter");
  const detail = page.getByRole("main", { name: "Job details" });
  await expect(detail.getByText(/AI actions were turned off\. Enable AI actions in Settings, then retry this job\./)).toBeVisible();
  await detail.getByText("Posting, availability and requirement details", { exact: true }).click();
  await expect(detail.getByText("No role analysis has been accepted.", { exact: true })).toBeVisible();

  await setAI(true);
  expect(await json(api, "get", runPath)).toEqual(historical);
  expect(modelCalls()).toEqual(["discovery.role_target_match"]);
  await detail.getByRole("button", { name: "Analyze role", exact: true }).click();
  respondProducer(await modelCall(app, "jobs.role_analysis"), [{ ...posting(1), description }]);
  await expect(detail.getByRole("heading", { name: "Role framing", exact: true })).toBeVisible();
  const analysisPath = `${jobPath}/analysis`;
  const accepted = await json(api, "get", analysisPath);
  expect(accepted).toMatchObject({ current: true, accepted: { provenance: { receipt_id: expect.any(String) } } });

  const job = await json<{ revision: number }>(api, "get", jobPath);
  const forced = { job_id: jobId, expectedRevision: job.revision, force: true, models: [null, "claude:claude-opus-4-8"] };
  const mixed = await action(api, "jobs.analyze", forced);
  const invalid = await modelCall(app, "jobs.role_analysis");
  await setAI(false);
  invalid.reply({ invalid: true });
  expect(await terminal(api, mixed.runId)).toMatchObject({ status: "failed", errorCode: "role_analysis_failed" });
  expect(await attempts()).toContainEqual(expect.objectContaining({ failure_code: "role_analysis_failed", data: {
    operation: "role_analysis", failures: [expect.objectContaining({ code: "model_schema_violation" }),
      expect.objectContaining({ code: "ai_disabled" })],
  } }));
  const disabled = await action(api, "jobs.analyze", forced);
  expect(await terminal(api, disabled.runId)).toMatchObject({ status: "failed", errorCode: "ai_disabled" });
  expect(await json(api, "get", analysisPath)).toEqual(accepted);
  expect(modelCalls()).toEqual(["discovery.role_target_match", "jobs.role_analysis", "jobs.role_analysis"]);
});

for (const stage of ["observation", "synthesis"] as const) {
  test(`role analysis retains verified receipts when ${stage} is rejected for a nonverbatim quote`, async ({ api, app }) => {
    const { posting: job, fit } = await createScoredFit(api, app, `invalid-role-${stage}`);
    const description = job.description;
    const jobPath = `/v1/jobs/${job.job_id}`;
    const analysisPath = `${jobPath}/analysis`;
    const initial = await action(api, "jobs.analyze", { job_id: job.job_id, expectedRevision: job.revision });
    respondProducer(await modelCall(app, "jobs.role_analysis"), [{ ...posting(1), description }]);
    await completed(api, initial.runId);
    const saved = await json<{ current: boolean; accepted: { provenance: { receipt_id: string } } }>(api, "get", analysisPath);
    expect(saved.current).toBe(true);
    expect(fit.current).toBe(true);
    const quote = "This sentence is not part of the posting.";
    const replyWithInvalidQuote = (call: ExternalCall) => {
      const source = modelSources(call)[0]!;
      const citations = citeSources(call, [source.source_id]);
      const statement = { text: source.text, citations, uncertainty: "Only this authored posting is considered." };
      call.reply({
        role_framing: { ...statement, citations: [{ source_id: source.source_id, quote }] },
        inferred_seniority: { value: "unknown", citations, rationale: "No level is described." },
        ideal_candidate_narrative: statement, keywords: [],
      });
    };
    const before = app.external.calls.length;
    const models = stage === "observation"
      ? [null, "claude:claude-opus-4-8", "google:gemini-3.1-pro-preview"]
      : [null, "claude:claude-opus-4-8"];
    const refresh = api.post(analysisPath, { data: { expectedRevision: job.revision, force: true, models } });
    const first = await modelCall(app, "jobs.role_analysis");
    if (stage === "observation") {
      replyWithInvalidQuote(first);
      respondProducer(await modelCall(app, "jobs.role_analysis"), [{ ...posting(1), description }]);
    } else {
      respondProducer(first, [{ ...posting(1), description }]);
    }
    const last = await modelCall(app, "jobs.role_analysis");
    if (stage === "observation") {
      const settings = await json<{ revision: number }>(api, "get", "/v1/settings");
      await json(api, "patch", "/v1/settings", { expectedRevision: settings.revision, aiExecutionPolicy: { enabled: false } });
    }
    respondProducer(last, [{ ...posting(1), description }]);
    if (stage === "synthesis") replyWithInvalidQuote(await modelCall(app, "jobs.role_analysis_synthesis"));

    const result = await refresh;
    expect(result.status(), await result.text()).toBe(503);
    const { error } = await result.json() as { error: { code: string; details: {
      observation_receipts: { receipt_id: string; accepted: boolean }[];
      synthesis_failure: { code: string; receipt_id?: string };
    } } };
    const observations = (await app.roleAnalysisReceipts()).filter((row) => row.receiptId !== saved.accepted.provenance.receipt_id);
    const synthesis = await app.roleAnalysisReceipts(true);
    expect(observations).toHaveLength(models.length);
    expect(synthesis).toHaveLength(stage === "synthesis" ? 1 : 0);
    expect([...observations, ...synthesis].map((row) => row.status)).toEqual(Array(3).fill("succeeded"));
    expect(error).toMatchObject({ code: "role_analysis_failed", details: {
      failures: stage === "observation" ? [{ code: "non_verbatim_quote", provider: first.body["provider"], model: first.body["model"] }] : [],
      synthesis_failure: stage === "observation" ? { code: "ai_disabled" } : { code: "non_verbatim_quote", receipt_id: synthesis[0]!.receiptId },
    } });
    expect(error.details.observation_receipts.map((row) => row.receipt_id).sort()).toEqual(observations.map((row) => row.receiptId).sort());
    expect(error.details.observation_receipts.map((row) => row.accepted)).toEqual(stage === "observation" ? [true, true, false] : [true, true]);
    expect(JSON.stringify(error.details)).not.toContain(quote);
    expect(JSON.stringify(error.details)).not.toContain(description);

    const history = await json<{ attempts: { failure_code: string; data: { synthesis_failure: unknown; observation_receipts: unknown } }[] }>(api, "get", `${jobPath}/snapshots`);
    const refused = history.attempts.find((attempt) => attempt.failure_code === "role_analysis_failed");
    expect(refused?.data.synthesis_failure).toEqual(error.details.synthesis_failure);
    expect(refused?.data.observation_receipts).toEqual(error.details.observation_receipts);
    expect(await json(api, "get", analysisPath)).toEqual(saved);
    expect(await json<FitState>(api, "get", `${jobPath}/fit`)).toMatchObject({ current: true, score: fit.score });
    expect(app.external.calls.slice(before).filter((call) => call.path === "/model").map((call) => call.body["operation"]))
      .toEqual(["jobs.role_analysis", "jobs.role_analysis", stage === "observation" ? "jobs.role_analysis" : "jobs.role_analysis_synthesis"]);
  });
}

test("Jobs shows a recovered role analysis separately from the failed historical Fit run", async ({ api, app, page }) => {
  await createBaseline(api);
  const description = "Lead the installation and quality testing of control circuits for warehouse lifts.";
  const job = await captureReusePosting(api, "role-analysis-recovery", description);
  const started = await action(api, "preparation.run", {
    recipe: "assess", scope: "selected", job_ids: [job.job_id], resume_mode: "baseline",
  });
  const refused = await modelCall(app, "jobs.role_analysis");
  refused.reply({ invalid: true });
  expect(await terminal(api, started.runId)).toMatchObject({ status: "failed" });
  const historicalPath = `/v1/preparation/runs/${started.runId}`;
  const historical = await json(api, "get", historicalPath);
  expect(historical).toMatchObject({ steps: expect.arrayContaining([
    expect.objectContaining({ jobId: job.job_id, stage: "role_analysis", status: "failed", errorCode: "role_analysis_failed" }),
    expect.objectContaining({ jobId: job.job_id, stage: "fit", status: "blocked" }),
  ]) });

  await page.goto("/jobs");
  const row = page.getByRole("row").filter({ hasText: "Synthetic role-analysis-recovery engineer" });
  const runLink = `/runs/${started.runId}`;
  await expect(row.getByRole("link", { name: "Role analysis failed", exact: true })).toHaveAttribute("href", runLink);
  await row.getByRole("button", { name: /Open job.*role-analysis-recovery engineer/ }).press("Enter");
  const detail = page.getByRole("main", { name: "Job details" });
  await detail.getByText("Posting, availability and requirement details", { exact: true }).click();
  await expect(detail.getByText("No role analysis has been accepted.", { exact: true })).toBeVisible();

  const retry = await action(api, "jobs.analyze", { job_id: job.job_id, expectedRevision: job.revision });
  respondProducer(await modelCall(app, "jobs.role_analysis"), [{ ...posting(1), description }]);
  await completed(api, retry.runId);
  await expect(detail.getByRole("heading", { name: "Role framing", exact: true })).toBeVisible();
  await expect(detail.getByText("Role analysis saved · Fit not assessed", { exact: true })).toBeVisible();
  await expect(detail.getByRole("link", { name: "View preparation run", exact: true })).toHaveAttribute("href", runLink);
  await page.getByRole("button", { name: "Back to jobs", exact: true }).click();
  await expect(row.getByRole("link", { name: "Role analysis saved · Fit not assessed", exact: true })).toHaveAttribute("href", runLink);
  expect(await json(api, "get", historicalPath)).toEqual(historical);
  expect(await json(api, "get", `/v1/jobs/${job.job_id}/fit`)).toMatchObject({ score: null });
  expect(app.external.calls.map(call => call.body["operation"])).toEqual(["jobs.role_analysis", "jobs.role_analysis"]);
});
