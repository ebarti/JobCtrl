import { test, expect, json } from "../harness/fixtures.js";

test("editorial interview sets retain source order, follow-ups and direction without a job", async ({ api, app, page }) => {
  const index = await json<{ sets: { id: string; count: number }[] }>(api, "get", "/v1/interviews/practice-sets");
  expect(index.sets).toHaveLength(37);
  expect(index.sets.reduce((sum, set) => sum + set.count, 0)).toBe(826);
  const reads = await Promise.all(index.sets.map((set) => json<{ set: { questions: { prompt: string; probes: string[] }[] } }>(
    api, "get", `/v1/interviews/practice-sets/${set.id}`)));
  const all = reads.flatMap((read) => read.set.questions);
  expect(new Set(all.map((item) => item.prompt)).size).toBe(781);
  expect(all.reduce((sum, item) => sum + item.probes.length, 0)).toBe(374);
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
  expect(app.external.calls.filter((call) => call.path === "/model")).toHaveLength(0);
});
