import { test, expect, json } from "../harness/fixtures.js";

test("editorial interview sets retain source order, follow-ups, methods and direction without a job", async ({ api, app, page }, info) => {
  const index = await json<{ sets: { id: string; count: number; direction: string }[] }>(api, "get", "/v1/interviews/practice-sets");
  expect(index.sets).toHaveLength(42);
  expect(index.sets.reduce((sum, set) => sum + set.count, 0)).toBe(875);
  expect(Object.fromEntries(index.sets.map((set) => [set.id, set.direction]))).toMatchObject({
    RI: "to_candidate", RA: "candidate_to_panel", TW: "to_candidate", DP: "to_candidate", DA: "candidate_to_panel",
  });
  const reads = await Promise.all(index.sets.map((set) => json<{ set: { instructions: string; questions: { prompt: string; probes: string[] }[] } }>(
    api, "get", `/v1/interviews/practice-sets/${set.id}`)));
  const all = reads.flatMap((read) => read.set.questions);
  expect(reads.every((read) => read.set.instructions.trim().length > 0)).toBe(true);
  expect(new Set(all.map((item) => item.prompt)).size).toBe(827);
  expect(all.reduce((sum, item) => sum + item.probes.length, 0)).toBe(409);
  await page.goto(`${app.baseURL}/interviews`);
  await page.getByText("Browse practice sets", { exact: true }).click();
  const picker = page.getByRole("combobox", { name: "Practice set" });
  await picker.click();
  await page.getByRole("option", { name: /Managing-managers workbook/ }).click();
  const questions = page.getByRole("list", { name: "Practice set questions" });
  await expect(questions.locator(":scope > li")).toHaveCount(42);
  await questions.locator(":scope > li").first().getByText("Follow-ups (2)").click();
  await expect(questions.locator(":scope > li").first().getByRole("listitem").first()).toBeVisible();
  await picker.click();
  await page.getByRole("option", { name: /Questions for a recruiter/ }).click();
  await expect(page.getByText(/Questions to ask the panel ·/)).toBeVisible();
  await picker.click();
  await page.getByRole("option", { name: /Ten-question technical rehearsal/ }).click();
  await expect(questions.locator(":scope > li")).toHaveCount(10);
  const second = questions.locator(":scope > li").nth(1);
  await expect(second).toContainText("A SIEM rule has stopped alerting.");
  await second.getByText("Follow-ups (1)").click();
  await expect(second.getByText("The connector is green and the log volume is unchanged.")).toBeVisible();
  await page.getByText("Preparation playbook", { exact: true }).click();
  const methods = page.getByRole("region", { name: "Preparation methods" });
  await expect(methods.getByRole("listitem")).toHaveCount(6);
  const section = methods.getByRole("combobox", { name: "Playbook section" });
  await section.click();
  await expect(page.getByRole("option")).toHaveCount(6);
  await page.getByRole("option", { name: "Match the answer to the ask" }).click();
  await expect(methods.getByText(/Compare consequence, effort, delay, dependency and capacity/)).toBeVisible();
  await section.click();
  await page.getByRole("option", { name: "Conduct the mock" }).click();
  await expect(methods.getByText(/A pause, restart or mid-answer correction/)).toBeVisible();
  await info.attach("preparation-playbook", { body: await methods.screenshot(), contentType: "image/png" });
  expect(app.external.calls.filter((call) => call.path === "/model")).toHaveLength(0);
});
