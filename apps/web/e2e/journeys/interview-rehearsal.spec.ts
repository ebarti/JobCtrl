import type { APIRequestContext } from "@playwright/test";
import { test, expect, json, completed, terminal, modelCall } from "../harness/fixtures.js";
import { createPosting } from "./core-data.js";

async function workbook(api: APIRequestContext) {
  const job = await createPosting(api, "practice-recovery");
  const base = `/v1/jobs/${job.job_id}/interview-rounds/panel`;
  const items = [{ itemId: "cost", label: "Q14", prompt: "Who owns the ongoing cost?", probes: ["What would change your recommendation?"] },
    { itemId: "priority", label: "Q15", prompt: "How do you prioritize?" }];
  const draft = { expectedRevision: 0, title: "Synthetic panel rehearsal", items };
  await json(api, "put", base, draft);
  return { job, base, edition: base + "/revisions/1", draft, items };
}
const cite = (source_id: string, quote: string) => ({ source_id, quote });
const observation = (text: string, ...citations: { source_id: string; quote: string }[]) => ({ text, citations });

test.describe("round feedback from the first prompt edition", () => {
  test.use({ sourceRevision: "e54f15b0b1e517c07e202bad5e909dcbd8ebbaae" });
  test("round feedback preserves accepted receipts and finishes an already admitted review through upgrade", async ({ api, app }) => {
    const { job, edition } = await workbook(api);
    const practice = await json<{ edition: string; set: { questions: { prompt: string; probes: string[]; sourceKey: string }[] } }>(
      api, "get", "/v1/interviews/practice-sets/IT");
    const originalQuestion = practice.set.questions[13]!;
    const item = { itemId: "it-q14", label: "Q14", origin: "practice_set", prompt: originalQuestion.prompt,
      probes: originalQuestion.probes, practiceSource: { edition: practice.edition, setId: "IT", sourceKey: originalQuestion.sourceKey } };
    const workbookPath = `/v1/jobs/${job.job_id}/interview-rounds/earlier-library`;
    const saved = await json<{ round: unknown }>(api, "put", workbookPath,
      { expectedRevision: 0, title: "Earlier editorial edition", items: [item] });
    const session = edition + "/rehearsals/upgrade";
    await json(api, "put", session, { mode: "feedback_on_cue" });
    await json(api, "post", session, { expectedVersion: 1, action: "answer", text: "The sponsor owns the cost." });
    const path = session + "/answers/2/reviews";
    const request = async (number: number) => (await json<{ runId: string }>(api, "post", path, { reviewNumber: number })).runId;
    const feedback = async (id: string) => {
      const call = await modelCall(app, "interviews.review_rehearsal");
      const a = cite("answer", "sponsor owns"), q = cite("question", "ongoing cost");
      call.reply({ answered: observation("The sponsor is named.", a), improvement: observation("Describe the recurring cost.", a, q),
        nextQuestion: observation("How is the cost estimated?", q) });
      await completed(api, id);
    };
    const history = async () => (await json<{ reviews: { runId: string; receipt: { prompt_version: string } }[] }>(api, "get", path)).reviews;
    await feedback(await request(1));
    const [first] = await history();
    expect(first!.receipt.prompt_version).toBe("interview-round-review-v1");
    let admitted = "";
    await app.upgradeSource({ whileWorkerSuspended: async () => { admitted = await request(2); } });
    await feedback(admitted);
    await feedback(await request(3));
    const [latest, resumed, original] = await history();
    expect(original).toEqual(first);
    expect(resumed).toMatchObject({ runId: admitted, receipt: { prompt_version: "interview-round-review-v1" } });
    expect(latest!.receipt.prompt_version).toBe("interview-round-review-v2");
    const installed = await json<{ edition: string }>(api, "get", "/v1/interviews/practice-sets/IT");
    expect(installed.edition).not.toBe(practice.edition);
    const edited = { ...item, cue: "Ask who owns the ongoing cost." };
    const updated = await json<{ round: { items: unknown[] } }>(api, "put", workbookPath,
      { expectedRevision: 1, title: "Rehearsed after upgrade", items: [edited] });
    expect(updated.round.items[0]).toMatchObject(edited);
    expect((await json<{ round: unknown }>(api, "get", workbookPath + "/revisions/1")).round).toEqual(saved.round);
    expect(app.external.calls.filter((row) => row.path === "/model")).toHaveLength(3);
  });
});

test("round rehearsal waits for a cue, saves an interrupted answer and resumes the exact historical follow-up", async ({ api, app, page }, info) => {
  const { job, base, draft, items } = await workbook(api);
  await page.goto(`${app.baseURL}/interviews?job=${job.job_id}`);
  await page.getByRole("tab", { name: "Rehearsal" }).click();
  await page.getByRole("button", { name: "Start rehearsal", exact: true }).click();
  const panel = page.getByRole("region", { name: "Round rehearsal" });
  await expect(panel.getByRole("heading", { name: items[0]!.prompt })).toBeVisible();
  await panel.getByLabel("Your practice answer").fill("I would ask the sponsor to own the ongoing cost.");
  await panel.getByRole("button", { name: "Save answer", exact: true }).click();
  await expect(panel.getByRole("button", { name: "Request feedback" })).toHaveCount(0);
  await panel.getByRole("button", { name: "Ask the next follow-up" }).click();
  const probe = items[0]!.probes![0]!;
  await expect(panel.getByRole("heading", { name: probe })).toBeVisible();
  await panel.getByLabel("Your practice answer").fill("I would revisit the capacity assumption");
  await panel.getByRole("button", { name: "Pause and save draft" }).click();
  await expect(panel.getByText("Rehearsal paused.")).toBeVisible();
  await json(api, "put", base, { ...draft, expectedRevision: 1, items: [{ ...items[0], prompt: "A different edition of Q14." }, items[1]] });
  await page.reload();
  await expect(panel.getByRole("heading", { name: probe })).toBeVisible();
  await panel.getByRole("button", { name: "Resume rehearsal" }).click();
  await expect(panel.getByLabel("Your practice answer")).toHaveValue("I would revisit the capacity assumption");
  await panel.getByRole("button", { name: "Save answer", exact: true }).click();
  await panel.getByRole("button", { name: "Next question" }).click();
  await expect(panel.getByRole("heading", { name: "How do you prioritize?" })).toBeVisible();
  await info.attach("rehearsal-question", { contentType: "image/png", body: await panel.screenshot() });
  await panel.getByRole("button", { name: "Skip question" }).click();
  await expect(panel.getByRole("heading", { name: "Rehearsal complete" })).toBeVisible();
  expect(app.external.calls.filter((call) => call.path === "/model")).toHaveLength(0);
});

test("round feedback uses the actual attempt with receipt-bound citations and preserves accepted feedback on failures", async ({ api, app, page }) => {
  const { job, edition, items } = await workbook(api);
  const session = edition + "/rehearsals/practice-session";
  await json(api, "put", session, { mode: "questions_only" });
  const answer = "The sponsor decides whether to fund it.";
  await json(api, "post", session, { expectedVersion: 1, action: "answer", text: answer });
  const path = session + "/answers/2/reviews";
  expect((await api.post(path, { data: { reviewNumber: 1 } })).status()).toBe(409);
  await json(api, "post", session, { expectedVersion: 2, action: "mode", mode: "feedback_on_cue" });
  await page.goto(`${app.baseURL}/interviews?job=${job.job_id}&round=panel&edition=1&activity=rehearsal&session=practice-session`);
  await page.getByRole("button", { name: "Request feedback", exact: true }).click();
  const call = await modelCall(app, "interviews.review_rehearsal");
  expect(call.body["lane"]).toBe("interview");
  expect(call.body["sources"]).toEqual([{ source_id: "question", text: items[0]!.prompt }, { source_id: "answer", text: answer }]);
  const read = () => json<{ reviews: { runId: string; status: string; receipt: { receipt_id: string; lane: string }; feedback: unknown }[] }>(api, "get", path);
  const admission = (await read()).reviews[0]!;
  const replay = await json<{ runId: string }>(api, "post", path, { reviewNumber: 1 });
  expect(replay.runId).toBe(admission.runId);
  const q = cite("question", "ongoing cost"), a = cite("answer", "The sponsor decides");
  const reply = { answered: observation("You identify the decision owner.", a), improvement: observation("Explain how the recurring cost is estimated.", q, a),
    nextQuestion: observation("What estimate would you put to the sponsor?", q) };
  call.reply(reply);
  await completed(api, admission.runId);
  await expect(page.getByText("You identify the decision owner.", { exact: true })).toBeVisible();
  const accepted = (await read()).reviews[0]!;
  expect(accepted.receipt).toMatchObject({ lane: "interview", prompt_version: "interview-round-review-v2", input_fingerprint: expect.any(String) });
  expect(accepted.feedback).toEqual(reply);
  for (const [i, invalid] of [
    { ...reply, answered: observation("Invalid citation.", cite("answer", "words never supplied")) },
    { ...reply, answered: observation("Foreign citation.", cite("other-answer", "The sponsor decides")) },
    { ...reply, unsolicitedScore: 99 },
  ].entries()) {
    const run = await json<{ runId: string }>(api, "post", path, { reviewNumber: i + 2 });
    (await modelCall(app, "interviews.review_rehearsal")).reply(invalid);
    expect((await terminal(api, run.runId)).status).toBe("failed");
    expect((await read()).reviews.find((row) => row.status === "accepted")).toEqual(accepted);
  }
  const stale = await json<{ runId: string }>(api, "post", path, { reviewNumber: 5 });
  const late = await modelCall(app, "interviews.review_rehearsal");
  const race = await Promise.all(["next", "skip"].map((action) => api.post(session, { data: { expectedVersion: 3, action } })));
  expect(race.map((response) => response.status()).sort()).toEqual([200, 409]);
  late.reply(reply);
  expect((await terminal(api, stale.runId)).status).toBe("failed");
  expect((await read()).reviews.filter((row) => row.status === "accepted")).toEqual([accepted]);
});

test("round debrief revisions keep source turns, competing readings and the limits of feedback inspectable", async ({ api, app, page }, info) => {
  const { job, edition } = await workbook(api);
  await page.goto(`${app.baseURL}/interviews?job=${job.job_id}&round=panel&edition=1&activity=debrief`);
  const panel = page.getByRole("region", { name: "Post-interview debrief" });
  await panel.getByRole("button", { name: "Create debrief" }).click();
  await panel.getByLabel("Paste timestamped speaker turns").fill("08:12 | Panel | How do you prioritize?\n08:20 | Candidate | I compare urgency and the cost of delay.");
  await panel.getByRole("button", { name: "Import speaker turns" }).click();
  await panel.getByLabel("Feedback received", { exact: true }).fill("The example needed more detail.");
  await panel.getByLabel("Panel reading", { exact: true }).fill("The panel wanted a concrete illustration.");
  await panel.getByRole("group", { name: "Turns supporting the panel reading" }).getByRole("checkbox").first().check();
  await panel.getByLabel("Candidate reading", { exact: true }).fill("The question asked for a method.");
  await panel.getByRole("group", { name: "Turns supporting the candidate reading" }).getByRole("checkbox").last().check();
  await panel.getByLabel("Still uncertain", { exact: true }).fill("We cannot establish the hiring decision.");
  await panel.getByLabel("Change for the next round").fill("Offer an example after the method.");
  await panel.getByRole("button", { name: "Save debrief revision" }).click();
  await expect(panel.getByRole("list", { name: "Saved speaker turns" }).getByRole("listitem")).toHaveCount(2);
  expect(app.external.calls.filter((call) => call.path === "/model")).toHaveLength(0);
  const path = edition + "/debrief";
  type Doc = { version: number; turns: { id: string; speaker: string; text: string }[]; feedbackClaim: string; workbookRevision: number; updatedAt: string };
  const original = (await json<{ debrief: Doc }>(api, "get", path)).debrief;
  const { version, workbookRevision: _book, updatedAt: _time, ...content } = original;
  expect((await api.put(path, { data: { ...content, expectedVersion: version, candidateTurnIds: ["elsewhere"] } })).status()).toBe(400);
  expect((await api.put(path, { data: { ...content, expectedVersion: version, preparationGeneration: 999 } })).status()).toBe(404);
  await panel.getByRole("button", { name: "Request feedback", exact: true }).click();
  const call = await modelCall(app, "interviews.review_debrief");
  const first = cite("turn:" + content.turns[0]!.id, "How do you prioritize?");
  const last = cite("turn:" + content.turns[1]!.id, "cost of delay");
  const claim = cite("feedback", "needed more detail");
  call.reply({ panelReading: observation("The feedback requests more detail.", claim, first), candidateReading: observation("A method was offered.", first, last),
    unresolved: observation("The panel did not say what outcome it preferred.", first), nextChange: observation("Offer a short example after the method.", last) });
  await expect(panel.getByText("A method was offered.", { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 1400 });
  await panel.scrollIntoViewIfNeeded();
  await info.attach("debrief-sources", { body: await panel.screenshot(), contentType: "image/png" });
  const replies = await Promise.all(["A", "B"].map((sourceNote) => api.put(path, { data: { ...content, expectedVersion: 1, sourceNote } })));
  expect(replies.map((reply) => reply.status()).sort()).toEqual([200, 409]);
  expect((await json<{ debrief: Doc }>(api, "get", path + "/1")).debrief).toEqual(original);
  await page.reload();
  await expect(panel.getByRole("combobox", { name: "Debrief revision" })).toContainText("Revision 2");
  await panel.getByRole("combobox", { name: "Debrief revision" }).click();
  await page.getByRole("option", { name: "Revision 1", exact: true }).click();
  await expect(panel.getByText("A method was offered.", { exact: true })).toBeVisible();
});

test("round feedback honors opposing source-bound reviews, spending limits, cancellation and reviewed job deletion", async ({ api, app }) => {
  const { job, base, edition } = await workbook(api);
  const path = edition + "/rehearsals/limits";
  await json(api, "put", path, { mode: "pressure" });
  const answer = "The sponsor decides, and operations estimates ongoing support.";
  await json(api, "post", path, { action: "answer", expectedVersion: 1, text: answer });
  const target = path + "/answers/2/reviews";
  const request = (n: number) => json<{ runId: string }>(api, "post", target, { reviewNumber: n });
  const patchSettings = async (values: Record<string, unknown>) => {
    const settings = await json<{ revision: number }>(api, "get", "/v1/settings");
    await json(api, "patch", "/v1/settings", { ...values, expectedRevision: settings.revision });
  };
  const full = cite("answer", answer), prompt = cite("question", "ongoing cost");
  for (const [i, point] of ["The candidate names who decides.", "The estimate is described, but the budget owner is still ambiguous."].entries()) {
    const run = await request(i + 1);
    const call = await modelCall(app, "interviews.review_rehearsal");
    call.reply({ answered: observation(point, full), improvement: observation("Specify the recurring obligation.", prompt, full),
      nextQuestion: observation("Who owns the recurring budget?", prompt) });
    await completed(api, run.runId);
  }
  const history = async () => (await json<{ reviews: { status: string; receipt: { receipt_id: string } | null; feedback: { answered: { text: string } } | null }[] }>(api, "get", target)).reviews;
  const accepted = (await history()).filter((row) => row.status === "accepted");
  expect(accepted).toHaveLength(2);
  expect(accepted[0]!.receipt!.receipt_id).not.toBe(accepted[1]!.receipt!.receipt_id);
  expect(accepted[0]!.feedback!.answered.text).not.toEqual(accepted[1]!.feedback!.answered.text);
  await patchSettings({ dailyBudgetUsd: 0, laneTokenLimits: { interview: 1 } });
  const calls = app.external.calls.filter((row) => row.path === "/model").length;
  const blocked = await request(3);
  expect(await terminal(api, blocked.runId)).toMatchObject({ status: "failed", errorCode: "spend_limit_reached" });
  expect(app.external.calls.filter((row) => row.path === "/model")).toHaveLength(calls);
  expect((await history()).filter((row) => row.status === "accepted")).toEqual(accepted);
  await patchSettings({ laneTokenLimits: {}, aiExecutionPolicy: { enabled: false } });
  const off = await request(4);
  expect(await terminal(api, off.runId)).toMatchObject({ status: "failed", errorCode: "ai_disabled" });
  expect(app.external.calls.filter((row) => row.path === "/model")).toHaveLength(calls);
  await patchSettings({ aiExecutionPolicy: { enabled: true } });
  const stopped = await request(5);
  const inflight = await modelCall(app, "interviews.review_rehearsal");
  await json(api, "post", `/v1/action-runs/${stopped.runId}/cancel`, {});
  inflight.reply({ answered: observation("A late result.", full), improvement: observation("A late refinement.", prompt),
    nextQuestion: observation("What changes?", prompt) });
  expect((await terminal(api, stopped.runId)).status).toBe("cancelled");
  expect((await history()).filter((row) => row.status === "accepted")).toEqual(accepted);
  await json(api, "put", edition + "/debrief", { expectedVersion: 0, turns: [{ id: "t1", speaker: "Reviewer",
    source: "recollection", text: "We discussed support.", uncertain: true, itemId: "cost" }] });
  expect(await app.interviewPracticeCounts(job.job_id)).toEqual({ rounds: 1, sessions: 1, turns: 2, debriefs: 1, reviews: 5 });
  await json(api, "post", `/v1/jobs/${job.job_id}/delete`, {});
  const selection = await json<{ selectionId: string }>(api, "post", "/v1/jobs/permanent-delete-selection", { jobIds: [job.job_id] });
  await json(api, "post", "/v1/jobs/bulk-delete-permanent", { jobIds: [job.job_id], selectionId: selection.selectionId });
  expect((await api.get(base)).status()).toBe(404);
  expect((await api.get(path)).status()).toBe(404);
  expect(await app.interviewPracticeCounts(job.job_id)).toEqual({ rounds: 0, sessions: 0, turns: 0, debriefs: 0, reviews: 0 });
});
