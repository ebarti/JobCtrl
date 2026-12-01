import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

import { test, expect, json } from "../harness/fixtures.js";
import { baseline, createBaseline } from "./core-data.js";

type Source = { source_id: string; revision: number; text: string; evidence_id?: string; confirmation: string };
type Sources = { profileVersion: number; sources: Source[] };
const action = "Led ALPHA COMPANY internal rollout.";
const outcome = "Improved latency and documented recovery.";
const privateSourceText = "Attachment contains a private source-note marker.";
const selected = { id: "proof-confirmed-evidence", source_text: privateSourceText,
  scope: "Private scope not selected.", action, outcome, metrics: ["Latency fell 17%"], evidence_strength: "supported" };
const unconfirmed = { ...selected, id: "proof-unconfirmed-evidence", action: "Unconfirmed client statement." };
const inferred = { ...selected, id: "proof-inferred-evidence", action: "Inferred candidate statement.", evidence_strength: "inferred" };

test("Evidence Map downloads only the exact redacted preview and refuses stale evidence", async ({ api, page }, testInfo) => {
  await createBaseline(api, { ...baseline, resume: { ...baseline.resume, experience_entries: baseline.resume.experience_entries.map(
    (role, index) => index === 0 ? { ...role, achievement_evidence: [selected, unconfirmed, inferred] } : role,
  ) } });
  const sources = () => json<Sources>(api, "get", "/v1/profile/sources");
  async function decide(id: string, decision: "confirm" | "reject") {
    const snapshot = await sources();
    const source = snapshot.sources.find((row) => row.evidence_id === id)!;
    return json<Sources>(api, "post", `/v1/profile/sources/${encodeURIComponent(source.source_id)}/confirmation`, {
      expectedProfileVersion: snapshot.profileVersion, expectedSourceRevision: source.revision, exactText: source.text, decision,
    });
  }
  await decide(inferred.id, "confirm");
  const attached = await json<Sources>(api, "post", "/v1/profile/sources", {
    expectedProfileVersion: (await sources()).profileVersion,
    source: { kind: "evidence", text: privateSourceText, evidence_id: "proof-attached-note",
      record: { evidence_strength: "supported", action: privateSourceText } },
  });
  const attachedRef = attached.sources.find((row) => row.evidence_id === "proof-attached-note")!;
  await decide(attachedRef.evidence_id!, "confirm");
  const reviewed = await decide(selected.id, "confirm");
  const source = reviewed.sources.find((row) => row.evidence_id === selected.id)!;
  const waiting = reviewed.sources.find((row) => row.evidence_id === unconfirmed.id)!;
  const request = { expectedProfileVersion: reviewed.profileVersion, redact: ["Alpha Company", "Company internal", "17%"],
    facts: ["action", "outcome", "metrics"].map((field) => ({ sourceId: source.source_id, sourceRevision: source.revision, field })) };
  const previewPath = "/v1/profile/proof-export/preview";
  const downloadPath = "/v1/profile/proof-export/download";

  await page.goto("/evidence-map");
  const panel = page.getByRole("region", { name: "Career proof export" });
  await panel.getByText("Choose and redact facts", { exact: true }).click();
  await expect(panel.getByRole("checkbox", { name: /unconfirmed|inferred/iu })).toHaveCount(0);
  await expect(panel.getByText(privateSourceText)).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Download reviewed text" })).toHaveCount(0);
  await panel.getByRole("checkbox", { name: `Action ${action}`, exact: true }).check();
  await panel.getByRole("checkbox", { name: `Outcome ${outcome}`, exact: true }).check();
  await panel.getByRole("checkbox", { name: "Metrics Latency fell 17%", exact: true }).check();
  await panel.getByRole("textbox", { name: "Phrases to redact (one per line)" }).fill(request.redact.join("\n"));
  await panel.getByRole("button", { name: "Preview export" }).click();
  const preview = panel.getByLabel("Export preview");
  await expect(preview).toContainText("Action: Led [redacted] rollout.");
  const expected = `Career proof\n\nAction: Led [redacted] rollout.\n\nOutcome: ${outcome}\n\nMetrics: Latency fell [redacted]\n`;
  expect(await preview.textContent()).toBe(expected);
  await expect(panel.getByText("2 redactions applied.")).toBeVisible();
  await testInfo.attach("career-proof-preview", { contentType: "image/png", body: await panel.screenshot() });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await preview.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);

  const downloading = page.waitForEvent("download");
  await panel.getByRole("button", { name: "Download reviewed text" }).click();
  const file = await downloading;
  expect(file.suggestedFilename()).toBe("career-proof.txt");
  expect(await readFile((await file.path())!, "utf8")).toBe(expected);

  const issued = await json<{ previewToken: string }>(api, "post", previewPath, request);
  expect((await api.post(downloadPath, { data: request })).status()).toBe(400);
  const tampered = await api.post(downloadPath, { data: { ...request, previewToken: issued.previewToken, text: "Unreviewed text" } });
  expect(tampered.status()).toBe(400);
  const changedSelection = await api.post(downloadPath, { data: { ...request, redact: [], previewToken: issued.previewToken } });
  expect(changedSelection.status()).toBe(409);
  expect(await changedSelection.json()).toMatchObject({ error: { details: { reason: "proof_preview_changed" } } });
  const withUnconfirmed = { ...request, facts: [{ sourceId: waiting.source_id, sourceRevision: waiting.revision, field: "action" }] };
  expect((await api.post(previewPath, { data: withUnconfirmed })).status()).toBe(409);
  const withAttachment = { ...request, facts: [{ sourceId: attachedRef.source_id, sourceRevision: attachedRef.revision + 1, field: "action" }] };
  expect((await api.post(previewPath, { data: withAttachment })).status()).toBe(409);
  const rejected = await decide(selected.id, "reject");
  expect((await api.post(downloadPath, { data: { ...request, previewToken: issued.previewToken } })).status()).toBe(409);
  expect((await api.post(previewPath, { data: { ...request, expectedProfileVersion: rejected.profileVersion } })).status()).toBe(409);

  const digest = createHash("sha256").update(expected).digest("hex");
  const activity = await json<{ events: { payload: unknown }[] }>(api, "get", "/v1/activity?type=ProfileProofExportPrepared");
  expect(activity.events).toHaveLength(1);
  expect(activity.events[0]?.payload).toMatchObject({ textSha256: digest, redactionCount: 2,
    sourceRefs: request.facts.map((fact) => ({ ...fact, confirmationId: expect.any(String) })) });
  expect(JSON.stringify(activity)).not.toContain(privateSourceText);
});
