import { test, expect, json, modelCall } from "../harness/fixtures.js";
import { acceptBaseline, baseline, createBaseline, createPosting, getResume, type Profile } from "./core-data.js";

type Source = { source_id: string; revision: number; text: string; confirmation: string; evidence_id?: string };
type Sources = { profileVersion: number; sources: Source[] };
type ReviewHistory = { reviews: { review_id: string; reviewed_revision: number; decision: string; exact_text: string }[] };

test("unresolved evidence reviews survive revision and restart without authorizing wording", async ({ api, app, page }, testInfo) => {
  const role = baseline.resume.experience_entries[0]!;
  const disputed = "Synthetic conflicting metric: 47 deployments.";
  const cannotConfirm = "Synthetic missing confirmation for a claimed incident result.";
  const blockedEvidence = [
    { id: "disputed-metric", source_text: disputed, evidence_strength: "verified" },
    { id: "unconfirmed-result", source_text: cannotConfirm, evidence_strength: "supported" },
  ];
  const authored = {
    ...baseline,
    resume: {
      ...baseline.resume,
      experience_entries: [{ ...role, achievement_evidence: blockedEvidence }, ...baseline.resume.experience_entries.slice(1)],
      tailoring_rules: { required_bullets_by_experience_id: { [role.id]: [role.bullets[0]] } },
    },
  };
  const { library } = await createBaseline(api, authored);
  const readSources = () => json<Sources>(api, "get", "/v1/profile/sources");
  const sourceFor = async (id: string) => (await readSources()).sources.find((source) => source.evidence_id === id)!;
  const decide = (source: Source, profileVersion: number, decision: string) => api.post(
    `/v1/profile/sources/${encodeURIComponent(source.source_id)}/confirmation`,
    { data: { expectedProfileVersion: profileVersion, expectedSourceRevision: source.revision, exactText: source.text, decision } },
  );
  const first = await sourceFor("disputed-metric");
  expect(first.confirmation).toBe("unconfirmed");
  const confirmed = await decide(first, library.profileVersion, "confirm");
  expect(confirmed.ok(), await confirmed.text()).toBe(true);
  const review = await sourceFor("disputed-metric");
  const job = await createPosting(api, "evidence-review");
  const accepted = await acceptBaseline(api, job.job_id, (await readSources()).profileVersion);

  await page.goto("/evidence-map");
  const evidencePanel = page.getByRole("region", { name: "Profile sources", exact: true });
  const firstRow = evidencePanel.getByRole("listitem").filter({ hasText: disputed });
  await expect(firstRow.getByRole("heading", { name: /evidence · confirmed/i })).toBeVisible();
  await firstRow.getByRole("button", { name: "Mark disputed", exact: true }).click();
  await expect(firstRow.getByRole("heading", { name: "evidence · Disputed" })).toBeVisible();
  const secondRow = evidencePanel.getByRole("listitem").filter({ hasText: cannotConfirm });
  await secondRow.getByRole("button", { name: "Cannot confirm", exact: true }).click();
  await expect(secondRow.getByRole("heading", { name: "evidence · Cannot confirm" })).toBeVisible();
  await testInfo.attach("evidence-review-blocks", { contentType: "image/png", body: await firstRow.screenshot() });

  const profile = await json<Profile>(api, "get", "/v1/profile");
  const revisedMetric = "Synthetic conflicting metric offered again: 49 deployments.";
  const newEvidence = [
    { ...blockedEvidence[0]!, source_text: revisedMetric, user_confirmed: true },
    { ...blockedEvidence[1]!, source_text: "Synthetic follow-up mentions the same result.", user_confirmed: true },
  ];
  const saveEvidence = (previous: Profile, evidence: typeof newEvidence) =>
    json<Profile>(api, "patch", "/v1/profile", {
      expectedProfileVersion: previous.profileVersion,
      profile: {
        ...previous.profile,
        resume: {
          ...previous.profile.resume,
          experience_entries: [{ ...previous.profile.resume.experience_entries[0]!, achievement_evidence: evidence },
            ...previous.profile.resume.experience_entries.slice(1)],
        },
      },
    });
  const removed = await saveEvidence(profile, newEvidence.slice(0, 1));
  expect(await sourceFor("unconfirmed-result")).toBeUndefined();
  const updated = await saveEvidence(removed, newEvidence);
  await app.restartWorker();
  await page.reload();
  await expect(evidencePanel.getByRole("listitem").filter({ hasText: revisedMetric })
    .getByRole("heading", { name: "evidence · Disputed" })).toBeVisible();
  const revisedRow = evidencePanel.getByRole("listitem").filter({ hasText: revisedMetric });
  await revisedRow.getByText("Review history", { exact: true }).click();
  await expect(revisedRow.getByText(`Disputed · Revision ${review.revision}`, { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 900 });
  await expect(revisedRow.getByRole("button", { name: "Confirm exact source" })).toBeVisible();
  await testInfo.attach("evidence-review-history-mobile", { contentType: "image/png", body: await revisedRow.screenshot() });
  const current = await sourceFor("disputed-metric");
  const currentSecond = await sourceFor("unconfirmed-result");
  expect(current).toMatchObject({ source_id: first.source_id, revision: review.revision + 2, confirmation: "disputed" });
  expect(currentSecond.confirmation).toBe("cannot_confirm");
  expect((await decide(review, updated.profileVersion, "confirm")).status()).toBe(409);
  expect((await decide(current, updated.profileVersion, "defer")).status()).toBe(409);

  const repeated = await decide(current, updated.profileVersion, "dispute");
  expect(repeated.ok(), await repeated.text()).toBe(true);
  expect((await repeated.json() as Sources).profileVersion).toBe(updated.profileVersion);
  const achievement = library.roles[0]!.achievements[0]!;
  const excluded = await api.post("/v1/profile/wording", { data: {
    expectedProfileVersion: updated.profileVersion,
    achievementId: achievement.achievement_id,
    text: revisedMetric,
    sourceRefs: [{ source_id: current.source_id, revision: current.revision }],
  } });
  expect(excluded.status()).toBe(409);

  const inspecting = api.post("/v1/profile/required-bullet-suggestions", {
    data: { expectedProfileVersion: updated.profileVersion },
  });
  const requested = await modelCall(app, "profile.required_bullet_coaching");
  const prompt = requested.body["sources"] as { source_id: string; text: string }[];
  expect(prompt).toHaveLength(1);
  expect(JSON.parse(prompt[0]!.text)).toMatchObject({
    evidence: [],
    unresolved_evidence: [
      { source_id: current.source_id, confirmation: "disputed" },
      { source_id: currentSecond.source_id, confirmation: "cannot_confirm" },
    ].sort((a, b) => a.source_id < b.source_id ? -1 : 1),
  });
  expect(JSON.stringify(prompt)).not.toContain(revisedMetric);
  requested.reply({ suggestions: [], rationale: "No further editorial changes suggested.",
    citations: [{ source_id: prompt[0]!.source_id, quote: prompt[0]!.text }] });
  const coaching = await inspecting;
  expect(coaching.ok(), await coaching.text()).toBe(true);

  const corrected = await decide(current, updated.profileVersion, "confirm");
  expect(corrected.ok(), await corrected.text()).toBe(true);
  const latest = await sourceFor("disputed-metric");
  expect(latest).toMatchObject({ source_id: first.source_id, confirmation: "confirmed", revision: current.revision + 1 });
  expect((await sourceFor("unconfirmed-result")).confirmation).toBe("cannot_confirm");
  const history = await json<ReviewHistory>(api, "get",
    `/v1/profile/sources/${encodeURIComponent(first.source_id)}/history`);
  expect(history.reviews.map((item) => [item.reviewed_revision, item.decision, item.exact_text])).toEqual([
    [first.revision, "confirm", first.text],
    [review.revision, "dispute", review.text],
    [current.revision, "confirm", current.text],
  ]);
  expect(new Set(history.reviews.map((item) => item.review_id)).size).toBe(3);
  const retained = await getResume(api, accepted.resume_id);
  expect(retained.accepted_revision_id).toBe(accepted.accepted_revision_id);
  expect(retained.acceptances).toEqual(accepted.acceptances);
});
