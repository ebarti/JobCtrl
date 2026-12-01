import { action, expect, json, modelCall, terminal, test } from "../harness/fixtures.js";

type Posting = { job_id: string; revision: number; state_revision: number; source_id: string; observed_at: string };
type ReviewPage = { jobs: { jobId: string; postingRevision: number; sourceId: string; decidedAt: string }[]; hasMore: boolean };

test("saved job review records reversible choices against the posting version the user saw", async ({ api, page }, testInfo) => {
  const first = await json<Posting>(api, "post", "/v1/jobs/capture", {
    url: "https://example.com/jobs/recovery",
    title: "Workflow Recovery Engineer",
    company: "Example Engineering",
    description: "Design workflow recovery and document rollback procedures.",
  });
  const second = await json<Posting>(api, "post", "/v1/jobs/capture", {
    url: "https://example.com/jobs/observability",
    title: "Observability Engineer",
    company: "Example Engineering",
    description: "Build metrics dashboards and operate alerting tools.",
  });
  const settings = await json(api, "get", "/v1/discovery/settings");
  await page.goto("/jobs");
  await page.getByText("Review saved jobs", { exact: true }).press("Enter");
  const queue = page.getByRole("region", { name: "Job review queue" });
  const example = queue.getByRole("article", { name: "Workflow Recovery Engineer", exact: true });
  await expect(example.getByRole("link", { name: "Workflow Recovery Engineer" })).toHaveAttribute("href", new RegExp(first.job_id));
  await expect(example.getByText(new RegExp(`Source ${first.source_id}.*Posting version ${first.revision}`))).toBeVisible();
  await expect(example.locator("time")).toHaveAttribute("datetime", first.observed_at);
  await example.getByRole("button", { name: "Save as example", disabled: false }).press("Enter");
  await expect(queue.getByRole("heading", { name: "Job review queue" })).toBeFocused();
  await expect(example).toHaveCount(0);

  await queue.getByRole("article", { name: "Observability Engineer" })
    .getByRole("button", { name: "Skip", exact: true, disabled: false }).press("Enter");
  await expect(queue.getByText("No jobs to review on this page.")).toBeVisible();
  const staleDecision = await api.put(`/v1/jobs/${second.job_id}/review-decision`, {
    data: { decision: "saved", postingRevision: second.revision, jobStateRevision: second.state_revision, reviewVersion: 0 },
  });
  expect(staleDecision.status()).toBe(409);
  expect((await staleDecision.json()).error.code).toBe("revision_conflict");

  const { jobs: [pinned] } = await json<ReviewPage>(api, "get", "/v1/jobs/review-queue?decision=saved");
  expect(pinned).toMatchObject({ jobId: first.job_id, postingRevision: first.revision, sourceId: first.source_id });
  expect(pinned?.decidedAt).toBeTruthy();
  await json(api, "patch", `/v1/jobs/${first.job_id}`, { expectedRevision: first.revision, title: "Updated Workflow Engineering Role" });

  await page.reload();
  await page.getByText("Review saved jobs", { exact: true }).press("Enter");
  await queue.getByLabel("Show").selectOption("saved");
  await expect(example).toBeVisible();
  await expect(example.getByText(/posting has changed since this decision/)).toBeVisible();
  await expect(example.locator("time").last()).toHaveAttribute("datetime", pinned!.decidedAt);
  await testInfo.attach("reviewed-posting-version", { body: await queue.screenshot(), contentType: "image/png" });
  await example.getByRole("button", { name: "Return to review", disabled: false }).press("Enter");
  await expect(queue.getByText("No saved examples on this page.")).toBeVisible();

  await queue.getByLabel("Show").selectOption("skipped");
  await queue.getByRole("article", { name: "Observability Engineer" })
    .getByRole("button", { name: "Return to review", disabled: false }).press("Enter");
  await expect(queue.getByText("No skipped jobs on this page.")).toBeVisible();
  await queue.getByLabel("Show").selectOption("pending");
  await expect(queue.getByRole("article", { name: "Updated Workflow Engineering Role" })).toBeVisible();
  await expect(queue.getByRole("article", { name: "Observability Engineer" })).toBeVisible();
  expect(await json(api, "get", "/v1/discovery/settings")).toEqual(settings);
  expect((await json<{ total: number }>(api, "get", "/v1/jobs")).total).toBe(2);
});

test("job review compares exact example versions only on request", async ({ api, app, page }) => {
  const operation = "jobs.compare_example";
  const exampleDescription = "Design workflow recovery and document rollback procedures.";
  const candidateDescription = "Own recovery workflows and exercise rollback plans.";
  const example = await json<Posting>(api, "post", "/v1/jobs/capture", {
    url: "https://example.com/jobs/recovery-example",
    title: "Workflow Recovery Example", description: exampleDescription,
  });
  const candidate = await json<Posting>(api, "post", "/v1/jobs/capture", {
    url: "https://example.com/jobs/recovery-candidate",
    title: "Reliability Candidate", description: candidateDescription,
  });
  const selection = (job: Posting, reviewVersion: number) => ({
    jobId: job.job_id, postingRevision: job.revision, jobStateRevision: job.state_revision, reviewVersion,
  });
  const selectedExample = selection(example, 1);
  const selectedCandidate = selection(candidate, 0);
  await json(api, "put", `/v1/jobs/${example.job_id}/review-decision`, {
    decision: "saved", postingRevision: example.revision, jobStateRevision: example.state_revision, reviewVersion: 0,
  });
  const settings = await json(api, "get", "/v1/discovery/settings");
  const valid = {
    verdict: "similar", explanation: "Both postings require ownership of recovery and attention to rollback.",
    citations: [{ source_id: "candidate:description", quote: candidateDescription, exact_values: [] },
      { source_id: "example:description", quote: exampleDescription, exact_values: [] }],
  };

  await page.goto("/jobs");
  await page.getByText("Review saved jobs", { exact: true }).press("Enter");
  await page.getByRole("article", { name: "Reliability Candidate" })
    .getByRole("button", { name: "Compare with saved example", disabled: false }).press("Enter");
  const panel = page.getByRole("region", { name: "Compare Reliability Candidate" });
  await expect(panel.getByRole("heading", { name: "Compare Reliability Candidate" })).toBeFocused();
  await panel.getByLabel("Saved example").selectOption(example.job_id);
  await panel.getByLabel("Comparison criteria").fill("Compare ownership of recovery and rollback duties.");
  expect(app.external.calls).toHaveLength(0);
  const submitted = page.waitForResponse((response) =>
    response.request().method() === "POST" && response.url().endsWith("/v1/actions/" + operation));
  await panel.getByRole("button", { name: "Compare postings" }).click();
  const response = await submitted;
  expect(response.status()).toBe(202);
  const start = await response.json() as { runId: string; workflowId: string };
  expect(start).toEqual({ runId: expect.any(String), workflowId: expect.any(String), status: "queued" });
  const call = await modelCall(app, operation);
  expect(call.body).toMatchObject({
    lane: "discovery", prompt_version: "job-example-comparison-v1",
    context: { example: selectedExample, candidate: selectedCandidate, profileRevision: null },
    sources: [
      { source_id: "candidate:description", text: candidateDescription },
      { source_id: "example:description", text: exampleDescription },
      { source_id: "criteria", text: "Compare ownership of recovery and rollback duties." },
    ],
  });
  call.reply(valid);
  await expect(panel.getByRole("heading", { name: "Similar for these criteria" })).toBeVisible();
  await expect(panel.getByText(exampleDescription, { exact: true })).toBeVisible();
  const result = await json<{
    result: { candidate: typeof selectedCandidate; example: typeof selectedExample; provenance: { receipt_id: string } }
  }>(api, "get", `/v1/action-runs/${start.runId}`);
  expect(result.result).toMatchObject({ candidate: selectedCandidate, example: selectedExample });
  expect(result.result.provenance.receipt_id).toBeTruthy();
  await expect(panel.getByRole("alert")).toHaveCount(0);

  const payload = { candidate: selectedCandidate, example: selectedExample };
  const invalid = await action(api, operation, { ...payload, criteria: "Compare duties" });
  const refused = await modelCall(app, operation);
  refused.reply({ ...valid, citations: [{ ...valid.citations[0], quote: "A non-verbatim candidate quote" }, valid.citations[1]] });
  expect(await terminal(api, invalid.runId)).toMatchObject({ status: "failed", errorCode: "invalid_job_comparison_evidence", result: null });

  const duringEdit = await action(api, operation, { ...payload, criteria: "Compare ownership" });
  const held = await modelCall(app, operation);
  await json(api, "patch", `/v1/jobs/${example.job_id}`, { expectedRevision: example.revision, title: "Changed after review" });
  held.reply(valid);
  expect(await terminal(api, duringEdit.runId)).toMatchObject({ status: "failed", errorCode: "revision_conflict", result: null });
  const stale = await api.post("/v1/actions/" + operation, { data: { ...payload, criteria: "Compare the old example again" } });
  expect(stale.status()).toBe(409);
  expect(app.external.calls).toHaveLength(3);
  expect(await json(api, "get", "/v1/discovery/settings")).toEqual(settings);
  const retained = await json<ReviewPage>(api, "get", "/v1/jobs/review-queue?decision=saved");
  expect(retained.jobs).toEqual([expect.objectContaining({ jobId: example.job_id, postingRevision: example.revision })]);
});
