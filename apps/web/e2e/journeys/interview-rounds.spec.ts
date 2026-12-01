import { test, expect, json } from "../harness/fixtures.js";
import { baseline, createBaseline, createPosting } from "./core-data.js";

type Row = { itemId: string; label: string; prompt: string; probes: string[]; cue: string; evidenceIds: string[];
  evidence: { sourceId: string; excerpt: string }[]; card: unknown };
type Read = { round: { roundId: string; revision: number; title: string; items: Row[] }; revisions: number[] };
const editable = ({ evidence: _evidence, card: _card, ...source }: Row) => source;

test("round workbooks add one staged case and preserve editorial links only for the original question", async ({ api, app, page }) => {
  await createBaseline(api);
  const job = await createPosting(api, "single-case");
  await page.goto(`${app.baseURL}/interviews?job=${job.job_id}`);
  const panel = page.getByRole("region", { name: "Round workbooks" });
  await panel.getByRole("button", { name: "New round workbook" }).click();
  await panel.getByLabel("Round title", { exact: true }).fill("One case and one decision");
  await panel.getByLabel("Confirmed criteria").fill("Decision authority and operating cost");
  const choose = async (label: string, option: RegExp) => {
    await panel.getByRole("combobox", { name: label }).click();
    await page.getByRole("option", { name: option }).click();
  };
  await choose("Workbook practice set", /Eighteen three-stage panel cases/);
  await expect(panel.getByText(/Ask the opening, wait/)).toBeVisible();
  await choose("Questions to add from this set", /^siem-1 ·/);
  await panel.getByRole("button", { name: "Add selected practice question" }).click();
  await choose("Workbook practice set", /Revised IT list/);
  await choose("Questions to add from this set", /^14 ·/);
  await panel.getByRole("button", { name: "Add selected practice question" }).click();
  await panel.getByRole("button", { name: "Save workbook revision" }).click();
  await expect(panel.getByRole("heading", { name: "One case and one decision" })).toBeVisible();
  const root = `/v1/jobs/${job.job_id}/interview-rounds`;
  const { rounds } = await json<{ rounds: { roundId: string }[] }>(api, "get", root);
  const path = root + "/" + rounds[0]!.roundId;
  const first = (await json<Read>(api, "get", path)).round.items;
  expect(first).toHaveLength(2);
  expect(first[0]).toMatchObject({ practiceSource: { setId: "DR", sourceKey: "siem-1" } });
  expect(first[0]!.probes).toHaveLength(2);
  expect(first[1]).toMatchObject({ cardId: "TS01", practiceSource: { setId: "IT", sourceKey: "14" } });
  await panel.getByText("Use linked cards in preparation", { exact: true }).click();
  await panel.getByRole("checkbox", { name: /^TS01 ·/ }).check();
  await panel.getByRole("button", { name: "Use selected cards" }).click();
  const preparation = page.getByRole("region", { name: "Question selection and interview context" });
  await expect(preparation.getByRole("list", { name: "Selected question order" }).getByRole("listitem")).toHaveCount(1);
  await expect(preparation.getByText("Evidence for TS01: 0 explicitly selected")).toBeVisible();
  await expect(preparation.getByLabel("Known interview criteria (one per line)")).toHaveValue("Decision authority and operating cost");
  await expect(preparation.getByLabel("Why these questions?")).toHaveValue(/One case and one decision.*revision 1/);
  await panel.getByRole("button", { name: "Edit current revision" }).click();
  await choose("Edit question (2)", /^14 ·/);
  await panel.getByLabel("Question wording").fill("What service would you retire?");
  await panel.getByRole("button", { name: "Save workbook revision" }).click();
  await expect(panel.getByText(/What service would you retire/).first()).toBeVisible();
  expect((await json<Read>(api, "get", path)).round.items[1]).toMatchObject({ origin: "authored", cardId: null, practiceSource: null, evidenceIds: [] });
  expect((await json<Read>(api, "get", path + "/revisions/1")).round.items).toEqual(first);
  expect(app.external.calls.filter((call) => call.path === "/model")).toHaveLength(0);
});

test("round workbooks preserve Q14 across editions, ordered prompts, cues and reviews through the browser", async ({ api, app, page }, info) => {
  const job = await createPosting(api, "round-workbook");
  await page.goto(`${app.baseURL}/interviews?job=${job.job_id}`);
  const panel = page.getByRole("region", { name: "Round workbooks" });
  await panel.getByRole("button", { name: "New round workbook" }).click();
  await panel.getByLabel("Round title", { exact: true }).fill("Synthetic stakeholder panel");
  await panel.getByLabel("Panel or audience").fill("Service owners");
  await panel.getByLabel("Paste one question per line").fill("Q14. Who approves an exception?\nQ15. What trade-off follows?");
  await panel.getByRole("button", { name: "Add pasted questions" }).click();
  await panel.getByLabel("Answer cue", { exact: true }).fill("Name who accepts the risk.");
  await panel.getByLabel("Situation title").fill("An exception to a shared standard");
  await panel.getByRole("button", { name: "Save workbook revision" }).click();
  await expect(panel.getByText("Who approves an exception?", { exact: false }).first()).toBeVisible();
  await panel.getByRole("button", { name: "Edit current revision" }).click();
  await panel.getByLabel("Question wording").fill("Who carries the continuing cost and risk?");
  await panel.getByRole("button", { name: "Save workbook revision" }).click();
  await expect(panel.getByText(/Who carries the continuing cost and risk/).first()).toBeVisible();
  await page.reload();
  await panel.getByRole("combobox", { name: "Workbook revision" }).click();
  await page.getByRole("option", { name: "Revision 1", exact: true }).click();
  await expect(panel.getByText(/Who approves an exception/).first()).toBeVisible();
  await panel.getByRole("combobox", { name: "Workbook view" }).click();
  await page.getByRole("option", { name: "Situations and examples" }).click();
  await expect(panel.getByRole("heading", { name: "An exception to a shared standard" })).toBeVisible();
  const pending = page.waitForEvent("download");
  await panel.getByRole("button", { name: "Download this sheet" }).click();
  const download = await pending;
  const stream = await download.createReadStream();
  const chunks: Buffer[] = []; for await (const chunk of stream!) chunks.push(Buffer.from(chunk));
  const sheet = Buffer.concat(chunks).toString();
  expect(sheet).toContain("Who approves an exception?");
  expect(sheet).toContain("Name who accepts the risk.");
  expect(sheet).not.toContain("continuing cost");
  await info.attach("workbook-sheet", { body: await panel.screenshot(), contentType: "image/png" });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(panel.getByRole("heading", { name: "Synthetic stakeholder panel" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await info.attach("workbook-mobile", { body: await panel.screenshot(), contentType: "image/png" });
  expect(app.external.calls.filter((call) => call.path === "/model")).toHaveLength(0);
});

test("round workbooks bind confirmed evidence to each question, reject conflicting revisions and isolate jobs", async ({ api, app }) => {
  const role = baseline.resume.experience_entries[0]!;
  const authored = { ...baseline, resume: { ...baseline.resume, experience_entries: [{ ...role,
    achievement_evidence: [{ id: "round-fact", source_text: role.bullets[0], claim_confidence: 1,
      evidence_strength: "verified", user_confirmed: true }] }, ...baseline.resume.experience_entries.slice(1)] } };
  const { profile } = await createBaseline(api, authored);
  const sources = await json<{ sources: { source_id: string; kind: string; text: string; revision: number; confirmation: string; record?: { source_text?: string } }[] }>(api, "get", "/v1/profile/sources");
  const fact = sources.sources.find((row) => row.kind === "evidence")!;
  expect(fact.confirmation).toBe("unconfirmed");
  const confirmed = await json<{ profileVersion: number }>(api, "post", `/v1/profile/sources/${encodeURIComponent(fact.source_id)}/confirmation`, {
    expectedProfileVersion: profile.profileVersion, expectedSourceRevision: fact.revision, exactText: fact.text, decision: "confirm",
  });
  const job = await createPosting(api, "workbook-conflict");
  const other = await json<{ job_id: string }>(api, "post", "/v1/jobs/capture", { url: "https://example.org/jobs/other-round",
    title: "Synthetic Program Director", company: "Another Synthetic Company", description: "A distinct program leadership role." });
  expect(other.job_id).not.toBe(job.job_id);
  const path = `/v1/jobs/${job.job_id}/interview-rounds/test-round`;
  const source = await json<{ edition: string; set: { questions: { sourceKey: string; prompt: string; probes: string[]; cardId: string | null; cue: string }[] } }>(
    api, "get", "/v1/interviews/practice-sets/IT");
  const items = source.set.questions.map((row, i) => ({ itemId: `q${i + 1}`, label: row.sourceKey,
    origin: "practice_set", practiceSource: { edition: source.edition, setId: "IT", sourceKey: row.sourceKey },
    prompt: row.prompt, probes: row.probes, cardId: row.cardId, cue: row.cue, evidenceIds: i === 13 ? [fact.source_id] : [] }));
  const base = { expectedRevision: 0, title: "Synthetic workbook", evidenceProfileVersion: confirmed.profileVersion, items };
  const first = await json<Read>(api, "put", path, base);
  expect(first.round.items).toHaveLength(31);
  expect(first.round.items[13]!.evidence).toMatchObject([{ sourceId: fact.source_id, excerpt: fact.record!.source_text }]);
  expect(first.round.items[12]!.evidence).toEqual([]);
  const updated = { ...base, expectedRevision: 1, items: first.round.items.map(editable) };
  const race = await Promise.all(["Panel A", "Panel B"].map((title) => api.put(path, { data: { ...updated, title } })));
  expect(race.map((reply) => reply.status()).sort()).toEqual([200, 409]);
  const current = await json<Read>(api, "get", path);
  expect(current.revisions).toEqual([2, 1]);
  for (const changed of [{ ...items[0], prompt: "A different prompt" }, { ...items[0], evidenceIds: ["unknown-evidence"] }]) {
    const invalid = await api.put(path, { data: { ...updated, expectedRevision: 2, items: [changed] } });
    expect(invalid.status()).toBe(409);
  }
  expect((await json<Read>(api, "get", path)).round).toEqual(current.round);
  expect((await api.get(`/v1/jobs/${other.job_id}/interview-rounds/test-round`)).status()).toBe(404);
  expect(app.external.calls.filter((call) => call.path === "/model")).toHaveLength(0);
});
