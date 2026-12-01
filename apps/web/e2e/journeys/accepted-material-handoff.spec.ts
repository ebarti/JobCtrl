import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { rename } from "node:fs/promises";
import { join } from "node:path";
import { test, expect, json } from "../harness/fixtures.js";
import { acceptBaseline, baseline, createBaseline, createPosting, current, getResume, type Profile, type Resume } from "./core-data.js";

const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

test("manual ATS handoff copies and exports only the selected accepted resume generation", async ({ page, context, api, app }, testInfo) => {
  const summary = "Café systems supported teams in Łódź. Kept manual review available.";
  const { profile } = await createBaseline(api, {
    ...baseline,
    resume: { ...baseline.resume, executive_profile: { baseline_text: summary } },
  });
  const job = await createPosting(api, "accepted-handoff");
  const accepted = await acceptBaseline(api, job.job_id, profile.profileVersion);
  const receipt = accepted.acceptances.at(-1)!;
  const artifact = current(accepted).renders.at(-1)!;
  const path = `/v1/resumes/${accepted.resume_id}`;
  const materials = `${path}/accepted-materials`;
  const pin = new URLSearchParams({ revision_id: accepted.accepted_revision_id!, acceptance_id: receipt.acceptance_id });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: app.baseURL });
  await page.goto(`/jobs/${job.job_id}`);
  await page.getByRole("tab", { name: "Resume", exact: true }).click();
  await page.getByText("Copy sections or download application packet", { exact: true }).click();
  const copy = page.getByRole("button", { name: "Copy Executive Profile", exact: true });
  await expect(copy).toBeEnabled();
  const verification = page.waitForResponse((response) => {
    const target = new URL(response.url());
    return response.request().method() === "GET" && target.pathname === materials && target.searchParams.toString() === pin.toString();
  });
  await copy.click();
  expect((await verification).status()).toBe(200);
  await expect(page.getByText("Copied Executive Profile.", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(summary);
  await testInfo.attach("accepted-materials", { body: await page.screenshot(), contentType: "image/png" });

  async function downloadPacket() {
    const downloaded = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download application packet", exact: true }).click();
    const download = await downloaded;
    expect(download.suggestedFilename()).toBe("application-packet.zip");
    return (await download.path())!;
  }
  const both = await downloadPacket();
  expect(sha256(execFileSync("unzip", ["-p", both, "resume.pdf"]))).toBe(artifact.sha256);
  await page.getByRole("checkbox", { name: "Accepted PDF", exact: true }).uncheck();
  const archive = await downloadPacket();
  const entries = execFileSync("unzip", ["-Z1", archive], { encoding: "utf8" }).trim().split("\n");
  expect(entries).toEqual(["manifest.json", "resume.txt"]);
  const bytes = execFileSync("unzip", ["-p", archive, "resume.txt"]);
  const manifest = JSON.parse(execFileSync("unzip", ["-p", archive, "manifest.json"], { encoding: "utf8" }));
  expect(bytes.toString()).toContain(summary);
  expect(manifest).toMatchObject({
    jobId: job.job_id, resumeId: accepted.resume_id, revisionId: accepted.accepted_revision_id,
    acceptanceId: receipt.acceptance_id, documentSha256: receipt.document_sha256,
    acceptedPdfArtifactId: artifact.artifact_id, acceptedPdfSha256: artifact.sha256,
    files: [{ path: "resume.txt", sha256: sha256(bytes) }],
  });

  const { resume: draft } = await json<{ resume: Resume }>(api, "post", `${path}/edit`, {
    expected_version: accepted.version,
    document: {
      ...current(accepted).document,
      experience: current(accepted).document.experience.map((role, index) => index === 0
        ? { ...role, bullets: role.bullets.map((bullet) => ({ ...bullet, text: "Unapproved draft wording." })) }
        : role),
    },
  });
  expect(draft.current_revision).not.toBe(accepted.accepted_revision_id);
  const wrongRevision = new URLSearchParams(pin);
  wrongRevision.set("revision_id", draft.current_revision);
  const mixed = await api.get(`${materials}?${wrongRevision}`);
  expect(mixed.status()).toBe(409);
  expect(await mixed.json()).toMatchObject({ error: { code: "accepted_resume_changed" } });
  const original = await api.get(`${materials}?${pin}`);
  expect(original.status()).toBe(200);
  expect(await original.text()).not.toContain("Unapproved draft wording.");

  const pdfPath = join(app.workspace, "resumes-artifacts", `${artifact.artifact_id}.pdf`);
  const originalPath = `${pdfPath}.held`;
  await rename(pdfPath, originalPath);
  try {
    const unavailable = await api.get(`${materials}?${pin}&format=zip&include=txt`);
    expect(unavailable.status()).toBe(422);
    expect(await unavailable.json()).toMatchObject({ error: { code: "resume_artifact_unavailable" } });
  } finally {
    await rename(originalPath, pdfPath);
  }
  const restored = await api.get(`${path}/export?format=pdf&accepted=true`);
  expect(restored.status()).toBe(200);
  expect(sha256(await restored.body())).toBe(artifact.sha256);
  expect((await getResume(api, accepted.resume_id)).accepted_revision_id).toBe(accepted.accepted_revision_id);

  await json<Profile>(api, "patch", "/v1/profile", {
    expectedProfileVersion: profile.profileVersion,
    profile: { ...profile.profile, resume: { ...profile.profile.resume, executive_profile: { baseline_text: "Updated source." } } },
  });
  await expect(page.getByText("Sources have changed.", { exact: false })).toBeVisible();
  await expect(copy).toBeDisabled();
});
