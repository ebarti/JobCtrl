import { readFile } from "node:fs/promises";
import { test, expect, json, modelCall } from "../harness/fixtures.js";
import { acceptBaseline, baseline, createBaseline, createPosting, type Profile } from "./core-data.js";
import { qualificationBatchDecision, qualificationBindings } from "./qualification-data.js";
import { typedExtraction } from "./requirements-data.js";
import { captureReusePosting } from "./reuse-data.js";

type Credential = { id: string; name: string; issuer: string; status: string; validity: string };
type CredentialProfile = Profile & { profile: { resume: { credential_entries: Credential[] } } };
const credential = "Synthetic Service Recovery Certification";

test("Profile saves and removes credentials and includes them in Plate and exported resumes", async ({ api, page, app }, testInfo) => {
  await createBaseline(api);
  const saved = () => json<CredentialProfile>(api, "get", "/v1/profile");
  await page.goto("/profile");
  const peers = page.getByRole("navigation", { name: "My profile sections" });
  await peers.getByRole("link", { name: "Certifications and licenses", exact: true }).click();
  await page.getByRole("button", { name: "Add credential" }).click();
  const entry = page.getByRole("group", { name: "Credential 1" });
  await entry.getByRole("textbox", { name: "Credential name" }).fill(credential);
  await expect.poll(async () => (await saved()).profile.resume.credential_entries[0]).toMatchObject({
    name: credential, issuer: "", status: "", validity: "",
  });
  const [{ id }] = (await saved()).profile.resume.credential_entries as [Credential];
  await page.reload();
  await expect(entry.getByRole("textbox", { name: "Credential name" })).toHaveValue(credential);
  await entry.getByRole("textbox", { name: "Issuer" }).fill("Synthetic Recovery Guild");
  await entry.getByRole("textbox", { name: "Status" }).fill("Active");
  await entry.getByRole("textbox", { name: "Validity" }).fill("Valid through December 2028");
  await expect.poll(async () => (await saved()).profile.resume.credential_entries[0]).toEqual({
    id, name: credential, issuer: "Synthetic Recovery Guild", status: "Active", validity: "Valid through December 2028",
  });
  await testInfo.attach("saved-credentials", { contentType: "image/png", body: await page.locator("#profile-credentials").screenshot() });

  await peers.getByRole("link", { name: "Resume", exact: true }).click();
  const editor = page.getByRole("region", { name: "Baseline resume editor", exact: true });
  for (const text of [credential, "Synthetic Recovery Guild", "Active", "Valid through December 2028"]) {
    await expect(editor.getByText(text, { exact: true }).first()).toBeVisible();
  }
  const download = page.waitForEvent("download");
  await editor.getByRole("button", { name: "Export PDF", exact: true }).click();
  const profilePdf = await readFile((await (await download).path())!);
  const job = await createPosting(api, "credential-export");
  const accepted = await acceptBaseline(api, job.job_id, (await saved()).profileVersion);
  const path = `/v1/resumes/${accepted.resume_id}/export`;
  const pdf = await api.get(`${path}?format=pdf&accepted=true`);
  expect(pdf.ok(), await pdf.text()).toBe(true);
  for (const [label, bytes] of [["profile", profilePdf], ["accepted", await pdf.body()]] as const) {
    const inspected = await app.inspectPdf(bytes);
    for (const [index, image] of inspected.images.entries()) {
      await testInfo.attach(`${label}-pdf-page-${index + 1}`, { body: image, contentType: "image/png" });
    }
    expect(inspected.text.replace(/\s+/gu, " ")).toContain(`${credential} — Synthetic Recovery Guild — Active — Valid through December 2028`);
  }
  const html = await api.get(`${path}?format=html&accepted=true`);
  expect(await html.text()).toContain(credential);
  const text = await api.get(`${path}?format=txt&accepted=true`);
  expect(await text.text()).toContain("Valid through December 2028");
  const docx = await api.get(`${path}?format=docx&accepted=true`);
  expect(docx.ok(), await docx.text()).toBe(true);
  const docxText = await app.inspectDocx(await docx.body());
  for (const expected of [credential, "Synthetic Recovery Guild", "Active", "Valid through December 2028"]) {
    expect(docxText).toContain(expected);
  }

  await peers.getByRole("link", { name: "Certifications and licenses", exact: true }).click();
  await entry.getByRole("button", { name: "Remove credential 1", exact: true }).click();
  await expect.poll(async () => (await saved()).profile.resume.credential_entries).toEqual([]);
  await page.reload();
  await expect(entry).toHaveCount(0);
  expect(await (await api.get("/v1/profile/preview.html")).text()).not.toContain(credential);
  expect(await (await api.get(`${path}?format=html&accepted=true`)).text()).toContain(credential);
});

test("Fit binds a posting credential only to its saved Profile record", async ({ api, app }) => {
  const authored = structuredClone(baseline) as typeof baseline & { resume: { credential_entries: Credential[] } };
  authored.resume.skill_categories[0]!.items.push(credential);
  authored.resume.experience_entries[0]!.summary = `Work related to ${credential}.`;
  authored.resume.credential_entries = [{ id: "synthetic-credential", name: credential, issuer: "Synthetic Recovery Guild", status: "Active", validity: "" }];
  await createBaseline(api, authored);
  const { sources } = await json<{ sources: { source_id: string; kind: string; path?: string[] }[] }>(api, "get", "/v1/profile/sources");
  const source = sources.find((row) => row.kind === "credential")!;
  const skill = sources.find((row) => row.path?.[1] === "skill_categories")!;
  expect(source.path).toEqual(["resume", "credential_entries", "synthetic-credential"]);
  const clause = `Hold an active ${credential} issued by Synthetic Recovery Guild.`;
  const job = await captureReusePosting(api, "credential-demand", clause);
  const extracting = api.post(`/v1/jobs/${job.job_id}/requirements`, { data: { expected_posting_revision: job.revision, expected_revision: 0 } });
  const extraction = await modelCall(app, "requirements.extract");
  extraction.reply(typedExtraction(extraction, { credentials: [{ text: clause, credential, conditions: "Active and issued by Synthetic Recovery Guild" }] }));
  const extracted = await extracting;
  expect(extracted.ok(), await extracted.text()).toBe(true);
  expect(await extracted.json()).toMatchObject({ requirements: [], credentials: [{ category: "credential", credential }] });

  const assess = () => api.post(`/v1/jobs/${job.job_id}/fit/assess`, { data: { expected_revision: 0, prepare_wording: true, prepare_coverage: true } });
  const attempt = assess();
  const denied = await modelCall(app, "fit.qualification-batch");
  const allowed = qualificationBindings(denied);
  expect(allowed).toHaveLength(1);
  expect(allowed[0]).toMatchObject({ category: "credential", permitted_evidence_ids: [`evidence:${source.source_id}`] });
  denied.reply(qualificationBatchDecision(denied, () => ({ evidenceSourceIds: [`evidence:${skill.source_id}`] })));
  const refusal = await attempt;
  expect(refusal.status(), await refusal.text()).toBe(422);
  expect(await refusal.json()).toMatchObject({ error: { code: "fit_evidence_category_invalid" } });
  expect(await json(api, "get", `/v1/jobs/${job.job_id}/fit`)).toMatchObject({ score: null });

  const retry = assess();
  const verified = await modelCall(app, "fit.qualification-batch");
  verified.reply(qualificationBatchDecision(verified, () => ({ evidenceSourceIds: [`evidence:${source.source_id}`] })));
  const result = await retry;
  expect(result.ok(), await result.text()).toBe(true);
  expect(await result.json()).toMatchObject({
    current: true,
    score: { assessments: [{
      category: "credential", kind: "matched", achievement_ids: [], wording_support: "section",
      evidence_refs: [{ source_id: source.source_id }], determination_id: expect.any(String),
      contribution: { max_points: 1, awarded_points: 1 },
    }] },
    coverage: { wording_gaps: [] },
  });
});
