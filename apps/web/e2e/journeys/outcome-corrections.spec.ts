import { randomUUID } from "node:crypto";
import type { ApplicationOutcome, JobApplicationOutcomeListResponse, OutcomeCorrectionResponse } from "@jobctrl/contracts";

import { expect, json, test, workspaceHeaders } from "../harness/fixtures.js";
import { createPosting } from "./core-data.js";

test("reviewed manual corrections retain immutable history and change effective application facts once", async ({
  api, page, app,
}) => {
  const first = await createPosting(api, "corrected-outcome");
  const other = await json<{ job_id: string }>(api, "post", "/v1/jobs/capture", {
    url: "https://example.com/jobs/other-outcome",
    title: "Synthetic Analytics Engineer",
    company: "Synthetic Analytics Company",
    description: "Maintain the product analytics pipeline.",
    location: "Remote",
  });
  expect(other.job_id).not.toBe(first.job_id);
  const jobPath = `/v1/jobs/${first.job_id}`;
  const outcomesPath = `${jobPath}/outcomes`;
  const occurredAt = "2024-01-03T08:30:00.000Z";
  const originalNote = "Synthetic original detail.";
  const voidReason = "Synthetic correction reason.";
  const replacementNote = "Synthetic replacement detail.";
  const write = { requestId: randomUUID(), kind: "applied_confirmation", occurredAt, note: originalNote };
  const { outcome: original } = await json<{ outcome: ApplicationOutcome }>(api, "post", outcomesPath, write);
  const correctionPath = `${outcomesPath}/${original.outcomeId}/corrections`;
  const read = () => json<JobApplicationOutcomeListResponse>(api, "get", outcomesPath);
  const getRepeat = () => json<{ evidenceSha256: string; status: string }>(api, "get", `${jobPath}/repeat-application`);
  const getSummary = () => json<{ appliedCount: number; followUpJobIds: string[] }>(api, "get", "/v1/applications/summary");
  const getAnalytics = () => json<{ totals: { applied: number; rejection: number } }>(api, "get", "/v1/analytics/outcomes");
  const getEvents = () => json<{ events: { payload: { correctionId: string; action: string } }[] }>(api, "get",
    `/v1/events?aggregateId=${first.job_id}&type=ApplicationOutcomeCorrected`);
  const applied = await getRepeat();
  expect(applied.status).toBe("same_opening");
  expect((await getSummary()).followUpJobIds).toContain(first.job_id);
  expect((await getAnalytics()).totals.applied).toBe(1);

  const reads = page.waitForRequest(`**${outcomesPath}`);
  const headers = await workspaceHeaders(api);
  await page.goto(`/jobs/${first.job_id}?jobTab=application`);
  expect((await reads).headers()["expected-database-instance-id"]).toBe(headers["Expected-Database-Instance-Id"]);
  const review = page.getByRole("region", { name: "Manual outcome corrections" });
  await review.locator("summary").filter({ hasText: "Applied confirmation" }).click();
  await expect(review.getByText(originalNote, { exact: true })).toBeVisible();
  await review.getByRole("textbox", { name: "Correction reason" }).fill(voidReason);
  await review.getByRole("button", { name: "Review correction" }).click();
  const confirmation = review.getByRole("region", { name: "Review outcome correction" });
  await expect(confirmation.getByText("This outcome will become void.")).toBeVisible();
  await expect(confirmation.getByText(`Reason · ${voidReason}`)).toBeVisible();
  expect((await read()).outcomes).toEqual([original]);

  let firstWrite: OutcomeCorrectionResponse | undefined;
  await page.route(`**${correctionPath}`, async (route) => {
    const response = await route.fetch();
    expect(response.status()).toBe(201);
    firstWrite = await response.json() as OutcomeCorrectionResponse;
    await route.fulfill({ json: { ok: true }, status: 201 });
  }, { times: 1 });
  const confirmed = page.waitForRequest(`**${correctionPath}`);
  await confirmation.getByRole("button", { name: "Confirm correction" }).click();
  expect((await confirmed).headers()["expected-database-instance-id"]).toBe(headers["Expected-Database-Instance-Id"]);
  await expect(review.getByRole("button", { name: "Retry reviewed correction" })).toBeVisible();
  const retry = page.waitForRequest(`**${correctionPath}`);
  await review.getByRole("button", { name: "Retry reviewed correction" }).click();
  expect((await retry).headers()["expected-database-instance-id"]).toBe(headers["Expected-Database-Instance-Id"]);
  expect((await retry).postDataJSON()).toEqual((await confirmed).postDataJSON());
  await expect(review.locator("summary")).toContainText("Voided");
  await expect.poll(async () => (await read()).correctionHistory?.[0]?.corrections).toHaveLength(1);
  await expect(review.getByText(voidReason, { exact: true })).toBeVisible();
  await expect(page.getByRole("list", { name: "Application outcome timeline" })).toHaveCount(0);
  const firstCorrection = firstWrite!.correction;
  expect(firstCorrection.previousOutcomeId).toBe(original.outcomeId);
  expect(firstCorrection.replacement).toBeNull();
  expect((await read()).outcomes).toEqual([]);
  expect((await getSummary()).followUpJobIds).not.toContain(first.job_id);
  expect((await getAnalytics()).totals.applied).toBe(0);
  const effective = await getRepeat();
  expect(effective.evidenceSha256).not.toBe(applied.evidenceSha256);
  expect(effective.status).toBe("clear");

  const firstRequest = { requestId: firstCorrection.requestId, expectedHeadId: null, action: "void", reason: voidReason };
  const invalidTarget = await api.post(`/v1/jobs/${other.job_id}/outcomes/${original.outcomeId}/corrections`, { headers, data: firstRequest });
  expect(invalidTarget.status()).toBe(404);
  expect(await invalidTarget.text()).not.toContain(originalNote);
  const invalidHead = await api.post(correctionPath, { headers, data: { ...firstRequest, requestId: randomUUID(), expectedHeadId: randomUUID() } });
  expect(invalidHead.status()).toBe(409);

  const draft = { action: "supersede", expectedHeadId: firstCorrection.correctionId, reason: "Synthetic subsequent review.",
    replacement: { kind: "rejection", occurredAt, note: replacementNote } };
  const responses = await Promise.all([randomUUID(), randomUUID()].map((requestId) =>
    api.post(correctionPath, { headers, data: { ...draft, requestId } }),
  ));
  expect(responses.map((response) => response.status()).sort()).toEqual([201, 409]);
  const accepted = await responses.find((response) => response.status() === 201)!.json() as OutcomeCorrectionResponse;
  expect(accepted.correction.previousOutcomeId).toBeNull();
  expect(accepted.correction.replacement).toMatchObject({ kind: "rejection", note: replacementNote });
  expect((await read()).outcomes).toEqual([accepted.correction.replacement]);

  await page.goto("about:blank");
  await app.restartApi();
  const replay = await json<OutcomeCorrectionResponse>(api, "post", correctionPath, firstRequest, headers);
  expect(replay).toEqual({ ok: true, disposition: "replayed", correction: firstCorrection });
  const conflicting = await api.post(correctionPath, { headers, data: { ...firstRequest, reason: "A conflicting reason." } });
  expect(conflicting.status()).toBe(409);
  const retriedCreate = await json<{ outcome: ApplicationOutcome; disposition: string }>(api, "post", outcomesPath, write);
  expect(retriedCreate).toMatchObject({ outcome: original, disposition: "replayed" });
  expect((await read()).correctionHistory).toEqual([{ original, corrections: [firstCorrection, accepted.correction] }]);
  const { events } = await getEvents();
  expect(events).toHaveLength(2);
  expect(events.map((event) => event.payload.correctionId)).toEqual(expect.arrayContaining([
    firstCorrection.correctionId, accepted.correction.correctionId,
  ]));
  for (const privateText of [originalNote, voidReason, replacementNote, draft.reason, firstCorrection.requestId]) {
    expect(JSON.stringify(events)).not.toContain(privateText);
  }
  await page.goto(`/jobs/${first.job_id}?jobTab=application`);
  await expect(page.getByRole("list", { name: "Application outcome timeline" }).getByText(replacementNote, { exact: true })).toBeVisible();
  await review.locator("summary").click();
  await expect(review.getByRole("list", { name: "Correction history" })).toBeVisible();
  await expect(review.getByText(originalNote, { exact: true })).toBeVisible();
  expect(app.external.calls).toHaveLength(0);
});

test("failed outcome replacement rolls back its event and preserves independent application evidence", async ({ api, app }) => {
  const { job_id: jobId } = await createPosting(api, "correction-rollback");
  const path = `/v1/jobs/${jobId}`;
  const outcomes = path + "/outcomes";
  const history = () => json<JobApplicationOutcomeListResponse>(api, "get", outcomes);
  const repeat = () => json<{ status: string }>(api, "get", path + "/repeat-application");
  const events = () => json<{ events: unknown[] }>(api, "get",
    `/v1/events?aggregateId=${jobId}&type=ApplicationOutcomeCorrected`);
  const record = async (occurredAt: string) => (await json<{ outcome: ApplicationOutcome }>(api, "post", outcomes, {
    requestId: randomUUID(), kind: "applied_confirmation", occurredAt, note: "Identical private text.",
  })).outcome;
  const first = await record("2025-01-03T08:30:00.000Z");
  const second = await record("2025-01-04T08:30:00.000Z");
  const correct = (id: string) => `${outcomes}/${id}/corrections`;
  const command = {
    requestId: randomUUID(), action: "supersede", expectedHeadId: null,
    reason: "Synthetic reason for replacing the first entry.",
    replacement: { kind: "withdrawn", occurredAt: first.occurredAt, note: "Private replacement." },
  };
  const workspace = await workspaceHeaders(api);
  const before = await history();
  expect(before.outcomes).toHaveLength(2);
  const refuse = async (status: number, data: object, headers: Record<string, string> = workspace) => {
    const response = await api.post(correct(first.outcomeId), { data, headers });
    expect(response.status()).toBe(status);
    const text = await response.text();
    for (const secret of [first.note!, command.reason, command.replacement.note]) expect(text).not.toContain(secret);
    return JSON.parse(text);
  };
  expect(await refuse(400, command, {})).toMatchObject({ error: { code: "invalid_database_precondition" } });
  expect(await refuse(409, command, { "Expected-Database-Instance-Id": "0".repeat(64) }))
    .toMatchObject({ error: { code: "workspace_changed" } });
  await refuse(400, { ...command, tenantId: "foreign" });
  await refuse(400, { ...command, reason: "  " });
  await app.withCommitConstraint("correct", async () => {
    expect(await refuse(500, command)).toMatchObject({ error: { code: "internal_error" } });
  });
  await app.restartApi();
  expect(await history()).toEqual(before);
  expect((await events()).events).toEqual([]);
  expect((await repeat()).status).toBe("same_opening");

  const accepted = await json<OutcomeCorrectionResponse>(api, "post", correct(first.outcomeId), command, workspace);
  expect(accepted.disposition).toBe("applied");
  expect(accepted.correction.replacement).toMatchObject(command.replacement);
  expect((await history()).outcomes).toEqual([second, accepted.correction.replacement]);
  expect((await repeat()).status).toBe("same_opening");
  const conflict = await api.post(correct(second.outcomeId), { data: command, headers: workspace });
  expect(conflict.status()).toBe(409);
  await refuse(409, { ...command, replacement: { ...command.replacement, note: "Changed after review." } });
  await json(api, "post", correct(first.outcomeId), {
    requestId: randomUUID(), expectedHeadId: accepted.correction.correctionId, action: "void", reason: "Withdraw first entry.",
  }, workspace);
  await app.restartApi();
  expect(await json(api, "post", correct(first.outcomeId), command, workspace)).toEqual({ ...accepted, disposition: "replayed" });
  expect((await history()).outcomes).toEqual([second]);
  expect((await repeat()).status).toBe("same_opening");
  const published = (await events()).events;
  expect(published).toHaveLength(2);
  for (const secret of [first.note!, command.reason, command.replacement.note, command.requestId]) {
    expect(JSON.stringify(published)).not.toContain(secret);
  }
  expect(app.external.calls).toHaveLength(0);
});
