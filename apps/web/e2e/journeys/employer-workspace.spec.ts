import { randomUUID } from "node:crypto";
import { test, expect, json, workspaceHeaders } from "../harness/fixtures.js";

type EmployerWorkspace = {
  companyId: string;
  linkRevision: number;
  watch: { revision: number; watched: boolean };
  jobs: { jobId: string; sourceId: string; location: string; url: string }[];
};

test("a confirmed employer watch is shared across its saved jobs and leaves discovery and applications alone", async ({ api, app, page }, testInfo) => {
  const capture = (name: string, board: string, location: string) => json<{ job_id: string }>(api, "post", "/v1/jobs/capture", {
    url: `https://${board}.example/jobs/${name}`, source_id: board, title: `Synthetic ${name} engineer`,
    company: "Synthetic Company", description: `Own the ${name} workflows.`, location,
  });
  const first = await capture("Runtime", "board-one", "Barcelona");
  const second = await capture("Payments", "board-two", "Remote");
  const other = await capture("Data", "board-three", "Remote");
  const workspacePath = (jobId: string) => `/v1/jobs/${jobId}/employer-workspace`;
  const configure = async (id: string, base: string) => {
    const result = await app.cli(["company-briefing", "configure", id, "--company-url", base,
      "--source", `${base}about`, "--confirm-identity", "--json"]);
    expect(result.exitCode, result.stderr).toBe(0);
  };
  expect(await json(api, "get", workspacePath(first.job_id))).toBeNull();
  await configure(first.job_id, "https://company.example/");
  await configure(second.job_id, "https://company.example/");
  await configure(other.job_id, "https://company.example/other/");
  const original = await json<EmployerWorkspace>(api, "get", workspacePath(second.job_id));
  expect(original.watch).toEqual({ revision: 0, watched: false });
  expect(original.jobs).toEqual([
    expect.objectContaining({ jobId: second.job_id, sourceId: "board-two", location: "Remote", url: "https://board-two.example/jobs/Payments" }),
    expect.objectContaining({ jobId: first.job_id, sourceId: "board-one", location: "Barcelona", url: "https://board-one.example/jobs/Runtime" }),
  ]);
  const policy = await json(api, "get", "/v1/discovery/settings");
  const application = await json(api, "get", `/v1/jobs/${first.job_id}/application`);

  await page.goto(`/jobs/${first.job_id}`);
  const workspace = page.getByRole("region", { name: "Employer workspace", exact: true });
  await expect(workspace.getByRole("heading", { name: "Synthetic Company" })).toBeVisible();
  await workspace.getByText("Linked saved jobs (2)", { exact: true }).click();
  await expect(workspace.getByText("Barcelona · board-one")).toBeVisible();
  await expect(workspace.getByText("Remote · board-two")).toBeVisible();
  await expect(workspace.getByText("Synthetic Data engineer")).toHaveCount(0);
  await workspace.getByRole("button", { name: "Watch employer", exact: true }).click();
  await expect(workspace.getByRole("button", { name: "Stop watching employer" })).toBeEnabled();
  await testInfo.attach("employer-watch-desktop", { body: await workspace.screenshot(), contentType: "image/png" });

  const stillWatched = await json<EmployerWorkspace>(api, "get", workspacePath(second.job_id));
  expect(stillWatched.watch).toEqual({ revision: 1, watched: true });
  expect((await json<EmployerWorkspace>(api, "get", workspacePath(other.job_id))).watch.watched).toBe(false);
  const stale = await api.patch(workspacePath(second.job_id), { data: {
    expectedLinkRevision: original.linkRevision, expectedRevision: original.watch.revision, watched: false,
  } });
  expect(stale.status()).toBe(409);
  expect(await stale.json()).toMatchObject({ error: { code: "revision_conflict" } });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/jobs/${second.job_id}`);
  await expect(workspace.getByRole("button", { name: "Stop watching employer" })).toBeEnabled();
  await workspace.getByText("Linked saved jobs (2)", { exact: true }).click();
  await expect(workspace.getByRole("link", { name: "Synthetic Runtime engineer" })).toBeVisible();
  await testInfo.attach("employer-watch-narrow", { body: await workspace.screenshot(), contentType: "image/png" });
  await workspace.getByRole("button", { name: "Stop watching employer" }).click();
  await expect(workspace.getByRole("button", { name: "Watch employer", exact: true })).toBeEnabled();

  await configure(second.job_id, "https://company.example/other/");
  const changedLink = await api.patch(workspacePath(second.job_id), { data: {
    expectedLinkRevision: stillWatched.linkRevision, expectedRevision: 2, watched: true,
  } });
  expect(changedLink.status()).toBe(409);
  expect((await json<EmployerWorkspace>(api, "get", workspacePath(first.job_id))).jobs.map(job => job.jobId)).toEqual([first.job_id]);
  expect((await json<EmployerWorkspace>(api, "get", workspacePath(other.job_id))).watch.watched).toBe(false);
  expect(await json(api, "get", "/v1/discovery/settings")).toEqual(policy);
  expect(await json(api, "get", `/v1/jobs/${first.job_id}/application`)).toEqual(application);
  expect(app.external.calls).toHaveLength(0);
});

test("employer responses use only effective outcomes from confirmed linked jobs", async ({ api, app, page }) => {
  async function linkedJob(name: string, companyUrl: string) {
    const { job_id: jobId } = await json<{ job_id: string }>(api, "post", "/v1/jobs/capture", {
      url: `https://example.com/${encodeURIComponent(name)}`, title: name, company: "Synthetic Company",
      description: "Maintain the scheduling service.",
    });
    const result = await app.cli(["company-briefing", "configure", jobId, "--company-url", companyUrl,
      "--source", `${companyUrl}about`, "--confirm-identity", "--json"]);
    expect(result.exitCode, result.stderr).toBe(0);
    return jobId;
  }
  const first = await linkedJob("Synthetic opening A", "https://company.example/");
  const pending = await linkedJob("Synthetic opening B", "https://company.example/");
  const other = await linkedJob("Synthetic opening C", "https://other.example/");
  function record(jobId: string, kind: string, occurredAt: string) {
    return json<{ outcome: { outcomeId: string } }>(api, "post", `/v1/jobs/${jobId}/outcomes`,
      { requestId: randomUUID(), kind, occurredAt });
  }
  const appliedAt = "2024-01-03T08:30:00.000Z";
  const replyAt = "2024-01-04T08:30:00.000Z";
  const { outcome: applied } = await record(first, "applied_confirmation", appliedAt);
  await record(pending, "applied_confirmation", appliedAt);
  await record(other, "applied_confirmation", appliedAt);
  await record(other, "rejection", replyAt);
  await record(first, "recruiter_reply", "2024-01-02T08:30:00.000Z");
  const { outcome: reply } = await record(first, "recruiter_reply", replyAt);
  const read = () => json<{ responseHistory: unknown[] }>(api, "get", `/v1/jobs/${first}/employer-workspace`);
  const noResponse = { firstResponseAt: null, firstResponseOutcomeId: null, responseMinutes: null };
  expect((await read()).responseHistory).toEqual([
    expect.objectContaining({ jobId: pending, appliedAt, ...noResponse }),
    { jobId: first, appliedAt, appliedOutcomeId: applied.outcomeId, firstResponseAt: replyAt,
      firstResponseOutcomeId: reply.outcomeId, responseMinutes: 1440 },
  ]);

  await page.goto(`/jobs/${first}`);
  const workspace = page.getByRole("region", { name: "Employer workspace", exact: true });
  await workspace.getByText("My application responses", { exact: true }).click();
  await expect(workspace.getByText("1 of 2 confirmed applications have a recorded employer response.")).toBeVisible();
  await expect(workspace.getByText("Response unknown", { exact: true })).toHaveCount(1);
  await expect(workspace.getByRole("link", { name: "Synthetic opening C" })).toHaveCount(0);
  await json(api, "post", `/v1/jobs/${first}/outcomes/${reply.outcomeId}/corrections`, {
    requestId: randomUUID(), expectedHeadId: null, action: "void", reason: "Synthetic duplicate correction.",
  }, await workspaceHeaders(api));
  expect((await read()).responseHistory).toEqual([
    expect.objectContaining({ jobId: pending, ...noResponse }),
    expect.objectContaining({ jobId: first, ...noResponse }),
  ]);
  await expect(workspace.getByText("0 of 2 confirmed applications have a recorded employer response.")).toBeVisible();
  await expect(workspace.getByText("Response unknown", { exact: true })).toHaveCount(2);
  expect(app.external.calls).toHaveLength(0);
});
