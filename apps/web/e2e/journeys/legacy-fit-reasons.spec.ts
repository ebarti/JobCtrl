import { indeedPage } from "./indeed-data.js";
import { action, completed, expect, json, modelCall, test } from "../harness/fixtures.js";
import { createBaseline } from "./core-data.js";
import { posting, respondProducer } from "./preparation-cohort-data.js";
import { EXTRACTION_PROMPT_VERSION, modelSources, typedExtraction } from "./requirements-data.js";

test("the Jobs grid follows the accepted source-bound language decision across Fit skip and reassessment", async ({ api, app, page }) => {
  await createBaseline(api);
  const capacity = await json<{ revision: number }>(api, "get", "/v1/settings");
  await json(api, "patch", "/v1/settings", { expectedRevision: capacity.revision, workerActivitySlots: 2 });
  await app.restartWorker();
  const settings = await json<{ revision: number }>(api, "get", "/v1/discovery/settings");
  await json(api, "patch", "/v1/discovery/settings", { expectedRevision: settings.revision, boards: ["indeed"], hoursOld: 0, newJobLimit: 11, resultsPerSite: 11 });
  const started = await action(api, "discovery.search", { queries: ["Synthetic engineer"], locations: ["Madrid"] });
  const target = { ...posting(1200), description: "Maintain durable workflows. Mantener la recuperación de los flujos de trabajo." };
  const siblings = Array.from({ length: 10 }, (_, i) => ({ ...posting(1201 + i),
    description: `Maintain durable workflow recovery. Document synthetic handover ${1201 + i}.`, foreignExtractionSource: true }));
  const source = await app.external.next();
  expect(source.path).toBe("/jobstreaming/indeed");
  // Keep the board continuation open while the first complete posting gets its own assessment.
  source.respond(indeedPage({ jobs: [target], complete: false, cursor: "language-siblings" }));
  const decision = await app.external.next({ match: (call) => call.path === "/model" && call.body.operation === "requirements.extract" });
  expect(decision.body["prompt_version"]).toBe(EXTRACTION_PROMPT_VERSION);
  expect(modelSources(decision).map(row => row.text)).toEqual([target.description]);
  decision.reply(typedExtraction(decision, { status: "unsupported_language", classification: "non_english" }));
  const runPath = `/v1/preparation/runs/${started.runId}`;
  type Step = { jobId: string; stage: string; status: string; result: Record<string, unknown> | null };
  type Run = { targetRoute: string; jobIds: string[]; steps: Step[] };
  const snapshot = await json<Run>(api, "get", runPath);
  expect(snapshot.targetRoute).toBe("per_job");
  const candidates = await Promise.all(snapshot.jobIds.map(async (jobId) => ({
    jobId, job: await json<{ url: string; revision: number; source_hash: string }>(api, "get", `/v1/jobs/${jobId}`),
  })));
  const selected = candidates.find(({ job }) => job.url === target.url);
  expect(selected, "the discovered target must be present in the run").toBeDefined();
  const { jobId: id, job: saved } = selected!;
  await expect.poll(async () => {
    const value = await json<Run>(api, "get", runPath);
    return value.steps.find((step) => step.jobId === id && step.stage === "requirements")?.status;
  }, { message: "the target's source-bound requirements must commit", timeout: 30_000 }).toBe("succeeded");
  const run = await json<Run>(api, "get", runPath);
  const requirements = await json<{ revision: number }>(api, "get", `/v1/jobs/${id}/requirements`);
  expect(requirements).toMatchObject({ status: "unsupported_language", posting_revision: saved.revision, posting_hash: saved.source_hash, stale: false });
  expect(run.steps).toContainEqual(expect.objectContaining({ jobId: id, stage: "requirements", status: "succeeded", result: expect.objectContaining({
    revision: requirements.revision, postingRevision: saved.revision, postingHash: saved.source_hash, status: "unsupported_language",
  }) }));
  const initialFit = run.steps.find((step) => step.jobId === id && step.stage === "fit");
  if (initialFit) expect(["pending", "skipped"]).toContain(initialFit.status);
  expect(await json(api, "get", `/v1/jobs/${id}/fit`)).toMatchObject({ score: null });
  let gridRequirementsReads = 0;
  const countRead = (request: { url(): string }) => { if (/^\/v1\/jobs\/[^/]+\/requirements$/.test(new URL(request.url()).pathname)) gridRequirementsReads++; };
  page.on("request", countRead);
  await page.goto("/jobs?fit_state=unassessed");
  const row = page.getByRole("row").filter({ hasText: target.title });
  await expect(row.getByRole("link", { name: "Skipped · non-English posting", exact: true })).toHaveAttribute("href", `/runs/${started.runId}`);
  const continuation = await app.external.next({ match: (call) => call.path === "/jobstreaming/indeed" });
  expect(continuation.body["query"]).toContain('cursor: "language-siblings"');
  continuation.respond(indeedPage({ jobs: siblings, complete: true, cursor: null }));
  const remaining = new Set(siblings.map(({ description }) => description));
  while (remaining.size > 0) {
    const sibling = await modelCall(app, "requirements.extract");
    expect(remaining.delete(modelSources(sibling)[0]!.text)).toBe(true);
    respondProducer(sibling, siblings);
  }
  expect((await completed(api, started.runId)).result).toMatchObject({ preparation: { assessedJobs: 0, skippedJobs: 1, failedJobs: 10 } });
  const terminal = await json<{ steps: Step[] }>(api, "get", runPath);
  expect(terminal.steps).toContainEqual(expect.objectContaining({ stage: "fit", status: "skipped", jobId: id, result: expect.objectContaining({ skip: "unsupported_posting_language", requirements_revision: requirements.revision }) }));
  await expect(row.getByRole("link", { name: "Skipped · non-English posting", exact: true })).toHaveAttribute("href", `/runs/${started.runId}`);
  expect(gridRequirementsReads).toBe(0);
  page.off("request", countRead);
  await row.getByRole("link", { name: target.title, exact: true }).click();
  const fitPanel = page.getByRole("region", { name: "Person fit", exact: true });
  await expect(fitPanel).toContainText("Person fit was skipped because this posting was identified as non-English. No zero score was assigned.");
  await expect(fitPanel.getByText("Score 0/10", { exact: true })).toHaveCount(0);
  await expect(fitPanel.getByRole("link", { name: "View preparation run" })).toHaveAttribute("href", `/runs/${started.runId}`);

  const reassessment = json<{ revision: number }>(api, "post", `/v1/jobs/${id}/requirements`, {
    expected_posting_revision: saved.revision, expected_revision: requirements.revision, force: true,
  });
  const extraction = await modelCall(app, "requirements.extract");
  extraction.reply(typedExtraction(extraction, { classification: "english" }));
  const current = await reassessment;
  expect(current).toMatchObject({ status: "complete", posting_revision: saved.revision, posting_hash: saved.source_hash, stale: false });
  expect(current.revision).toBeGreaterThan(requirements.revision);
  await page.reload();
  await expect(fitPanel).toContainText("No person-fit assessment has been recorded yet.");
  await page.goto("/jobs?fit_state=unassessed");
  await expect(row.getByRole("cell", { name: "Not assessed", exact: true })).toBeVisible();

  const updated = { ...target, description: "A new source describes a different job." };
  const refresh = await action(api, "jobs.refresh", { job_id: id, expectedRevision: saved.revision });
  respondProducer(await app.external.next(), [updated]);
  for (const operation of ["page_interpretation", "posting_extraction", "description_quality"]) respondProducer(await modelCall(app, operation), [updated]);
  await completed(api, refresh.runId);
  const updatedPosting = await json<{ revision: number }>(api, "get", `/v1/jobs/${id}`);
  expect(updatedPosting.revision).toBeGreaterThan(saved.revision);
  await expect(row.getByRole("link", { name: "Not assessed · posting changed", exact: true })).toHaveAttribute("href", `/runs/${started.runId}`);
  await expect(row.getByRole("link", { name: "Skipped · non-English posting", exact: true })).toHaveCount(0);
  await row.getByRole("link", { name: target.title, exact: true }).click();
  await expect(fitPanel).toContainText("This preparation run checked an earlier posting revision. The current posting has no saved Fit score.");
  await expect(fitPanel.getByRole("link", { name: "View preparation run" })).toHaveAttribute("href", `/runs/${started.runId}`);
  expect(await json(api, "get", `/v1/jobs/${id}/fit`)).toMatchObject({ score: null });

  // Close the old page before the intentional listener gap, then open the new workspace.
  await page.goto("about:blank");
  await app.restartApi({ freshWorkspace: true });
  expect((await api.get(`/v1/jobs/${id}`)).status()).toBe(404);
  expect((await api.get(`/v1/action-runs/${started.runId}`)).status()).toBe(404);
  await page.goto("/jobs");
  await expect(page.getByRole("link", { name: target.title, exact: true })).toHaveCount(0);
});
