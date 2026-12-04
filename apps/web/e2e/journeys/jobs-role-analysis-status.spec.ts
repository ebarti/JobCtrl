import { action, completed, expect, json, modelCall, terminal, test } from "../harness/fixtures.js";
import { createBaseline } from "./core-data.js";
import { posting, respondProducer } from "./preparation-cohort-data.js";
import { captureReusePosting } from "./reuse-data.js";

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
    expect.objectContaining({ jobId: job.job_id, stage: "role_analysis", status: "failed" }),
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
