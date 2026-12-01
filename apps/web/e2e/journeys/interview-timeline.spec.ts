import { test, expect, json } from "../harness/fixtures.js";
import { createPosting } from "./core-data.js";

type Scheduled = {
  round: { roundId: string; revision: number; status: string; startsAt: string; workbook: { roundId: string; revision: number };
    interviewers: { contactId: string; contactRevision: number; displayName: string; role: string }[] };
  revisions: number[];
  questions: { occurrenceId: string; question: string; sourceExcerpt: string; scheduleRevision: number; interviewer: { contactId: string } | null }[];
};

test("interview schedule retains pinned workbook and contact context independently of reviewed actual questions", async ({ api, app, page }) => {
  const job = await createPosting(api, "interview-schedule");
  const other = await json<{ job_id: string }>(api, "post", "/v1/jobs/capture", {
    url: "https://example.org/jobs/neighboring-interview", title: "Synthetic unrelated job", company: "Synthetic other employer",
    description: "An unrelated job used to check interview ownership.",
  });
  const jobPath = `/v1/jobs/${job.job_id}`;
  const timeline = `${jobPath}/interview-timeline`;
  const { contact } = await json<{ contact: { contactId: string; revision: number } }>(api, "post", "/v1/contacts", {
    jobId: job.job_id, employer: "Synthetic employer", role: "hiring_manager",
    attributes: [{ kind: "name", value: "Synthetic Panelist" }],
  });
  const { contact: unrelated } = await json<{ contact: { contactId: string; revision: number } }>(api, "post", "/v1/contacts", {
    jobId: other.job_id, employer: "Synthetic other employer", role: "hiring_manager",
    attributes: [{ kind: "name", value: "Unrelated Panelist" }],
  });
  const options = await json<{ contacts: { contactId: string }[] }>(api, "get", `${timeline}/options/contacts`);
  expect(options.contacts.map((choice) => choice.contactId)).toEqual([contact.contactId]);
  const item = { itemId: "practice", label: "Q1", prompt: "This was a practice question only." };
  const draft = { expectedRevision: 0, title: "Synthetic workbook", items: [item] };
  await json(api, "put", `${jobPath}/interview-rounds/workbook`, draft);
  const started = { title: "Uncommitted round", startsLocal: "2031-02-13T10:00", timeZone: "Europe/Madrid",
    format: "video", status: "scheduled", expectedRevision: 0 };
  expect((await api.put(`${timeline}/bad-time`, { data: { ...started, startsLocal: "2026-10-25T02:30" } })).status()).toBe(400);
  expect((await api.put(`${timeline}/bad-time`, { data: { ...started, startsLocal: "2026-03-29T02:30" } })).status()).toBe(400);
  expect((await api.put(`${timeline}/bad-contact`, { data: {
    ...started, interviewers: [{ contactId: unrelated.contactId, contactRevision: unrelated.revision, role: "Panel chair" }],
  } })).status()).toBe(409);
  expect((await api.put(`${timeline}/bad-prep`, { data: { ...started, preparationGeneration: 999 } })).status()).toBe(404);

  await page.goto(`${app.baseURL}/interviews?job=${job.job_id}`);
  const panel = page.getByRole("region", { name: "Interview schedule" });
  async function choose(label: string, value: string) {
    await panel.getByRole("combobox", { name: label }).click();
    await page.getByRole("option", { name: value, exact: true }).click();
  }
  await panel.getByRole("button", { name: "Schedule interview round" }).click();
  await panel.getByLabel("Interview round title").fill("Technical panel");
  await panel.getByLabel("Local date and time").fill(started.startsLocal);
  await panel.getByLabel("Time zone", { exact: true }).fill(started.timeZone);
  await panel.getByLabel("Agenda").fill("Discuss service ownership and operating trade-offs.");
  await choose("Link a saved workbook", "Synthetic workbook · revision 1");
  await choose("Saved interviewer contact", "Synthetic Panelist");
  await panel.getByRole("button", { name: "Add interviewer" }).click();
  await panel.getByLabel("Synthetic Panelist · role in this round").fill("Panel chair");
  await panel.getByRole("button", { name: "Save interview round" }).click();
  await expect(panel.getByRole("heading", { name: "Technical panel" })).toBeVisible();
  await expect(panel.getByText("No reviewed questions recorded.")).toBeVisible();
  const index = await json<{ rounds: { roundId: string }[] }>(api, "get", timeline);
  expect(index.rounds).toHaveLength(1);
  const id = index.rounds[0]!.roundId;
  const path = `${timeline}/${id}`;
  const saved = await json<Scheduled>(api, "get", path);
  expect(saved).toMatchObject({
    round: {
      revision: 1, status: "scheduled", startsAt: "2031-02-13T09:00:00+00:00", workbook: { roundId: "workbook", revision: 1 },
      interviewers: [{ contactId: contact.contactId, contactRevision: contact.revision, displayName: "Synthetic Panelist", role: "Panel chair" }],
    }, questions: [],
  });
  const question = "Which decision would you document first?";
  const asked = { expectedRevision: 1, reviewed: true, direction: "to_candidate", sourceKind: "notes", question,
    sourceExcerpt: `Panel chair: ${question}`, interviewerId: contact.contactId };
  expect((await api.put(`${path}/questions/too-early`, { data: asked })).status()).toBe(409);
  expect((await api.get(`/v1/jobs/${other.job_id}/interview-timeline/${id}`)).status()).toBe(404);

  // Editing the linked workbook never promotes practice prompts into question history or changes the pinned revision.
  await json(api, "put", `${jobPath}/interview-rounds/workbook`, {
    ...draft, expectedRevision: 1, items: [{ ...item, prompt: "Later practice question." }],
  });
  await panel.getByRole("button", { name: "Edit round schedule" }).click();
  await choose("Round status", "Completed");
  await panel.getByRole("button", { name: "Save interview round" }).click();
  await expect(panel.getByRole("button", { name: "Record an actual question" })).toBeVisible();
  const bad = `${path}/questions/bad-source`;
  expect((await api.put(bad, { data: { ...asked, expectedRevision: 1 } })).status()).toBe(409);
  expect((await api.put(bad, { data: { ...asked, expectedRevision: 2, reviewed: false } })).status()).toBe(400);
  expect((await api.put(bad, { data: { ...asked, expectedRevision: 2, sourceExcerpt: "Different wording" } })).status()).toBe(400);
  expect((await api.put(bad, { data: { ...asked, expectedRevision: 2, interviewerId: unrelated.contactId } })).status()).toBe(409);
  await panel.getByRole("button", { name: "Record an actual question" }).click();
  await panel.getByLabel("Exact question wording").fill(question);
  await panel.getByLabel("Source excerpt containing the exact question").fill(asked.sourceExcerpt);
  await choose("Interviewer for this question", "Synthetic Panelist");
  await choose("Source for this occurrence", "Interview notes");
  await panel.getByRole("checkbox", { name: "I confirm this question was asked in this round." }).check();
  await panel.getByRole("button", { name: "Save reviewed question" }).click();
  await expect(panel.getByText(question, { exact: true })).toBeVisible();
  const after = await json<Scheduled>(api, "get", path);
  expect(after.revisions).toEqual([2, 1]);
  expect(after.round.workbook).toEqual(saved.round.workbook);
  expect(after.questions).toHaveLength(1);
  expect(after.questions[0]).toMatchObject({
    scheduleRevision: 2, question, sourceExcerpt: asked.sourceExcerpt, interviewer: { contactId: contact.contactId },
  });
  const target = `${path}/questions/${after.questions[0]!.occurrenceId}`;
  expect((await api.put(target, { data: { ...asked, expectedRevision: 2 } })).status()).toBe(200);
  expect((await api.put(target, { data: { ...asked, expectedRevision: 2, sourceExcerpt: question } })).status()).toBe(409);
  expect((await json<Scheduled>(api, "get", path)).questions).toEqual(after.questions);
  expect((await json<Scheduled>(api, "get", `${path}/revisions/1`)).round).toEqual(saved.round);
  expect(app.external.calls.filter((call) => call.path === "/model")).toHaveLength(0);
});
