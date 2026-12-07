import { test, expect, json } from "../harness/fixtures.js";
import { acceptBaseline, createBaseline, createPosting, getResume, type Library, type Posting, type Profile } from "./core-data.js";

// The runtime archives the pinned SQLite predecessor, starts its
// real HTTP server without a workflow worker, and imports into an owned database.
test.use({ sqlitePredecessor: true });

type JobsQuery = {
  query_revision: string;
  rows: {
    job: Posting;
    fit: Record<string, unknown>;
    revisions: { fit: { fingerprint: string } };
  }[];
};

test("current SQLite workspace survives PostgreSQL import and an identical retry", async ({ api, app, page }, testInfo) => {
  const { profile, library } = await createBaseline(api);
  const achievement = library.roles[0]!.achievements[0]!;
  const text = "Documented durable workflow recovery for the service team.";
  const proposed = await json<Library>(api, "post", "/v1/profile/wording", {
    expectedProfileVersion: profile.profileVersion,
    achievementId: achievement.achievement_id,
    text,
    sourceRefs: achievement.source_refs,
  });
  const variant = proposed.variants.find((row) => row.text === text)!;
  expect(variant).toBeTruthy();
  const approved = await json<Library>(api, "post", `/v1/profile/wording/${variant.variant_id}/decision`, {
    expectedProfileVersion: proposed.profileVersion,
    expectedVariantRevision: variant.revision,
    exactText: text,
    decision: "approve",
  });
  expect(approved.variants.find((row) => row.variant_id === variant.variant_id)?.status).toBe("approved");
  const posting = await createPosting(api, "postgres-migration");
  const beforeProfile = await json<Profile>(api, "get", "/v1/profile");
  const beforeWording = await json<Library>(api, "get", "/v1/profile/wording");
  const accepted = await acceptBaseline(api, posting.job_id, beforeProfile.profileVersion);
  expect(accepted.accepted_revision_id).toBeTruthy();
  const beforeResume = await getResume(api, accepted.resume_id);
  const beforePdf = await api.get(`/v1/resumes/${accepted.resume_id}/export?format=pdf&accepted=true`);
  expect(beforePdf.status(), await beforePdf.text()).toBe(200);
  const bytes = await beforePdf.body();
  expect(bytes.length).toBeGreaterThan(0);
  const beforeJobs = await json<JobsQuery>(api, "get", "/v1/jobs/query");
  const calls = app.external.calls.length;

  const result = await app.upgradeSqliteToPostgres();
  expect(result.first.state).toBe("active");
  expect(result.first.rows).toBeGreaterThan(0);
  expect(result.repeated).toEqual(result.first);
  expect(await json(api, "get", "/v1/profile")).toEqual(beforeProfile);
  // The predecessor lacks this projection. Its explicitly approved alternative
  // leaves two choices for the first achievement, while every other one has one
  // approved baseline. Compare the entire library, including the new projection.
  const expectedRoles = beforeWording.roles.map((role) => ({
    ...role,
    achievements: role.achievements.map((item) => {
      const baseline = beforeWording.variants.find((row) => row.variant_id === item.baseline_variant_id);
      expect(baseline?.status).toBe("approved");
      expect(baseline?.approval_id).toBeTruthy();
      return {
        ...item,
        current_wording: item.achievement_id === achievement.achievement_id
          ? { status: "choice_required", approval_id: null, variant_id: null }
          : { status: "current", approval_id: baseline!.approval_id, variant_id: item.baseline_variant_id },
      };
    }),
  }));
  expect(await json(api, "get", "/v1/profile/wording")).toEqual({ ...beforeWording, roles: expectedRoles });
  const afterJobs = await json<JobsQuery>(api, "get", "/v1/jobs/query");
  // These digests bind the read model, so adding the Fit selection projection
  // changes both digests. Check the new pagination token on the actual endpoint.
  expect(afterJobs.query_revision).toMatch(/^[a-f0-9]{64}$/);
  expect(afterJobs.query_revision).not.toBe(beforeJobs.query_revision);
  expect(await json(api, "get", `/v1/jobs/query?query_revision=${afterJobs.query_revision}`)).toEqual(afterJobs);
  expect(beforeJobs.rows).toHaveLength(1);
  expect(afterJobs.rows).toHaveLength(1);
  const oldRow = beforeJobs.rows[0]!;
  const fitFingerprint = afterJobs.rows[0]!.revisions.fit.fingerprint;
  expect(fitFingerprint).toMatch(/^[a-f0-9]{64}$/);
  expect(fitFingerprint).not.toBe(oldRow.revisions.fit.fingerprint);
  expect(afterJobs).toEqual({
    ...beforeJobs,
    query_revision: afterJobs.query_revision,
    rows: [{
      ...oldRow,
      current_role_analysis: null,
      job: { ...oldRow.job, vacancy_id: posting.job_id, vacancy_source_conflict: false },
      fit: {
        ...oldRow.fit,
        selection: {
          min_fit_score: 7,
          ready_for_materials: false,
          score_range: { low: null, high: null },
          status: "unscored",
        },
      },
      revisions: { ...oldRow.revisions, fit: { ...oldRow.revisions.fit, fingerprint: fitFingerprint } },
    }],
  });
  // The legacy artifact has no render-input digest, and its draft selection
  // predates the explicit current-wording choice. The accepted revision stays exact.
  expect(await getResume(api, accepted.resume_id)).toEqual({
    ...beforeResume,
    wording_refresh: null,
    composition_freshness: {
      current: false,
      stale_reasons: ["renderer_changed", "profile_changed"],
      revision_id: beforeResume.current_revision,
    },
  });
  const afterPdf = await api.get(`/v1/resumes/${accepted.resume_id}/export?format=pdf&accepted=true`);
  expect(afterPdf.status(), await afterPdf.text()).toBe(200);
  expect(await afterPdf.body()).toEqual(bytes);
  await page.goto("/profile");
  await expect(page.getByText("Synthetic Example Company", { exact: false }).first()).toBeVisible();
  await page.goto(`/jobs/${posting.job_id}`);
  await expect(page.getByText("Synthetic Reliability Engineer", { exact: false }).first()).toBeVisible();
  expect(app.external.calls).toHaveLength(calls);
  expect(app.external.sends).toHaveLength(0);
  await testInfo.attach("sqlite-postgres-upgrade", { contentType: "application/json", body: JSON.stringify({ predecessor: "db8043d5f86389e1427d5335e3da336dc35437f6", result, acceptedRevision: accepted.accepted_revision_id, pdfBytes: bytes.length }) });
});
