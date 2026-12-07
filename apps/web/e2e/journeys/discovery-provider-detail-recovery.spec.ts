import { action, completed, expect, getJsonAfterIdle, json, modelCall, test, type ApplicationStack } from "../harness/fixtures.js";
import { baseline, createBaseline } from "./core-data.js";
import { serveRoleTarget } from "./discovery-role-scope-data.js";
import { indeedPage } from "./indeed-data.js";
import { linkedinLocatedCard } from "./linkedin-data.js";
import { typedExtraction } from "./requirements-data.js";

// This predecessor copied the fetched description during a duplicate search
// but saved it with the original listing provenance.
test.use({ sourceRevision: "e23c0c3ca2d1c6d473a44b54c367ddc16343cbee" });

const title = "Synthetic Systems Engineer";
const description = "Mantener la telemetría del almacén sintético y restaurar las señales interrumpidas.";
const controls = { hoursOld: 0, newJobLimit: 1, resultsPerSite: 1 };
const explicit = { queries: [title], locations: ["Madrid"] };

type Posting = {
  job_id: string;
  title: string;
  revision: number;
  description: string;
  full_description: string;
  content_state: string;
  source_hash: string;
  provenance: { sourceKind: string; detailMethod?: string };
};
type LanguageDecision = {
  status: string;
  revision: number;
  posting_revision: number;
  posting_hash: string;
  stale: boolean;
};
type JobsGrid = {
  rows: { job: Posting; fit: { score: null; current_requirements: { status: string; revision: number } | null }; scalars: { fit_score: null } }[];
};
type History = {
  snapshots: Posting[];
  observations: {
    observation_id: string; posting_revision: number; source_id: string;
    provenance: Posting["provenance"];
  }[];
  attempts: unknown[];
};

async function serveLinkedIn(app: ApplicationStack, id: number, name: string, text: string) {
  const listing = await app.external.next({ match: call => call.path.startsWith("/jobstreaming/linkedin/jobs-guest/jobs/api/seeMoreJobPostings/search?") });
  listing.raw(linkedinLocatedCard(id, "Madrid").replace(title, name));
  const detail = await app.external.next({ match: call => call.path === `/jobstreaming/linkedin/jobs/view/${id}` });
  detail.raw(`<div class="show-more-less-html__markup"><p>${text}</p></div>`);
}

test("retained LinkedIn provider detail survives later listing receipts and a workspace upgrade", async ({ api, app, page }, testInfo) => {
  test.setTimeout(120_000);
  const { profile } = await createBaseline(api, { ...baseline, experience: {
    target_role: title, target_locations: "Madrid",
  } });
  const history = async (job: Posting): Promise<History> => {
    const { snapshots, observations, attempts } = await getJsonAfterIdle<History>(api, `/v1/jobs/${job.job_id}/snapshots`);
    return { snapshots, observations, attempts };
  };
  const requirements = (job: Posting) => getJsonAfterIdle<LanguageDecision>(api, `/v1/jobs/${job.job_id}/requirements`);
  const search = (inputs: { queries: string[]; locations: string[]; expectedProfileVersion?: number }, board = "linkedin") =>
    json<{ status: string; newJobs: number; observedJobs: number; newJobIds: string[] }>(api, "post", "/v1/discovery/search",
      { ...controls, ...inputs, boards: [board] });

  const histories: { job: Posting; before: History; accepted: LanguageDecision; runId: string }[] = [];
  for (const [id, name, original, repeated] of [
    [917871, title, description, description],
    [917872, `${title} II`, "Operar la flota de sensores sintéticos.", "Write firmware for the synthetic sensor fleet."],
  ] as const) {
    const first = search({ queries: [], locations: [], expectedProfileVersion: profile.profileVersion });
    await serveLinkedIn(app, id, name, original);
    await serveRoleTarget(app, "match");
    expect(await first).toMatchObject({ status: "completed", newJobs: 1 });
    const { jobs } = await json<{ jobs: Posting[] }>(api, "get", "/v1/jobs");
    const job = jobs.find(posting => posting.title === name)!;
    expect(job).toMatchObject({
      revision: 1, description: original, full_description: original, content_state: "provider_detail",
      provenance: { sourceKind: "provider_detail", detailMethod: "jobstreaming.fetch_job_detail" },
    });

    const preparation = await action(api, "preparation.run", { recipe: "score", scope: "selected", job_ids: [job.job_id] });
    const extraction = await modelCall(app, "requirements.extract");
    extraction.reply(typedExtraction(extraction, { classification: "non_english", status: "unsupported_language" }));
    await completed(api, preparation.runId);
    const accepted = await requirements(job);
    expect(accepted).toMatchObject({
      status: "unsupported_language", posting_revision: 1, posting_hash: job.source_hash, stale: false,
    });
    const attempt = await json(api, "get", `/v1/preparation/runs/${preparation.runId}`);
    expect(attempt.steps).toContainEqual(expect.objectContaining({
      jobId: job.job_id, stage: "fit", status: "skipped",
      result: expect.objectContaining({ skip: "unsupported_posting_language", requirements_revision: accepted.revision }),
    }));

    const duplicate = search(explicit);
    await serveLinkedIn(app, id, name, repeated);
    expect(await duplicate).toMatchObject({ status: "completed", newJobs: 0, observedJobs: 1 });
    const before = await history(job);
    expect(before.snapshots).toMatchObject([
      { revision: 2, description: repeated, full_description: "", content_state: "listing_only" },
      { revision: 1, description: original, full_description: original, content_state: "provider_detail" },
    ]);
    expect(before.observations).toMatchObject([
      { posting_revision: 2, provenance: { sourceKind: "search_result" } },
      { posting_revision: 1, provenance: { sourceKind: "provider_detail" } },
    ]);
    expect(before.snapshots[0]!.source_hash).not.toBe(job.source_hash);
    expect(await requirements(job)).toMatchObject({ revision: accepted.revision, posting_hash: job.source_hash, stale: true });
    histories.push({ job, before, accepted, runId: preparation.runId });
  }
  const unchanged = histories[0]!;
  const revised = histories[1]!;

  const modelCallsBeforeUpgrade = app.external.calls.filter((call) => call.path === "/model").length;
  await app.upgradeSource();
  const recovered = await history(unchanged.job);
  expect(recovered.snapshots[0]).toMatchObject({
    ...unchanged.before.snapshots[1], revision: 3, source_revision: 3,
  });
  expect(recovered.snapshots.slice(1)).toEqual(unchanged.before.snapshots);
  expect(recovered.observations).toEqual(unchanged.before.observations);
  expect(recovered.attempts).toEqual(unchanged.before.attempts);
  expect(await history(revised.job)).toEqual(revised.before);

  expect(await requirements(unchanged.job)).toEqual(unchanged.accepted);
  expect(await requirements(revised.job)).toMatchObject({
    status: "unsupported_language", posting_revision: 1, posting_hash: revised.job.source_hash, stale: true,
  });
  const { rows } = await json<JobsGrid>(api, "get", "/v1/jobs/query?fit_state=unassessed");
  const restoredRow = rows.find((row) => row.job.job_id === unchanged.job.job_id);
  expect(restoredRow).toMatchObject({
    job: { source_hash: unchanged.job.source_hash, revision: 3 },
    fit: { score: null, current_requirements: { status: "unsupported_language", revision: unchanged.accepted.revision } },
    scalars: { fit_score: null },
  });
  expect(rows.find((row) => row.job.job_id === revised.job.job_id)).toMatchObject({
    job: { source_hash: revised.before.snapshots[0]!.source_hash, revision: 2 },
    fit: { score: null, current_requirements: null },
    scalars: { fit_score: null },
  });
  const recoveryEvents = () => json<{ events: { payload: Record<string, unknown> }[] }>(api, "get",
    `/v1/events?aggregateId=${unchanged.job.job_id}&type=JobPostingDetailRecovered`);
  const committedRecovery = await recoveryEvents();
  expect(committedRecovery.events).toMatchObject([{ payload: {
    jobId: unchanged.job.job_id, revision: 3, detailRevision: 1, observedListingRevision: 2,
    detailObservationId: unchanged.before.observations[1]!.observation_id,
  } }]);

  const restarted = await app.restartWorker();
  expect(restarted.current).not.toBe(restarted.previous);
  expect(await history(unchanged.job)).toEqual(recovered);
  expect(await recoveryEvents()).toEqual(committedRecovery);

  const copy = search(explicit, "indeed");
  (await app.external.next({ match: call => call.path === "/jobstreaming/indeed" })).respond(indeedPage({
    jobs: [{ job_key: "synthetic-provider-listing", title, company: "Synthetic Board Company", description, location: "Madrid" }],
    cursor: null, complete: true,
  }));
  const independent = await copy;
  expect(independent).toMatchObject({ status: "completed", newJobs: 1, observedJobs: 1 });
  expect(independent.newJobIds[0]).not.toBe(unchanged.job.job_id);
  expect(await history(unchanged.job)).toEqual(recovered);
  expect(await json(api, "get", `/v1/jobs/${independent.newJobIds[0]}`)).toMatchObject({
    revision: 1, source_id: "jobstreaming:indeed", content_state: "provider_detail", full_description: description,
    provenance: { sourceKind: "provider_detail", descriptionField: "job.description.html" },
  });

  await page.goto("/jobs?grid=v1&fit_state=unassessed");
  const jobRow = (job: Posting) => page.getByRole("row").filter({ has: page.locator(`a[href^="/jobs/${job.job_id}"]`) });
  await expect(jobRow(unchanged.job).getByRole("link", { name: "Skipped · non-English posting", exact: true }))
    .toHaveAttribute("href", `/runs/${unchanged.runId}`);
  await expect(jobRow(revised.job).getByRole("link", { name: "Not assessed · posting changed", exact: true }))
    .toHaveAttribute("href", `/runs/${revised.runId}`);
  await expect(jobRow(revised.job).getByRole("link", { name: "Skipped · non-English posting", exact: true })).toHaveCount(0);
  await jobRow(unchanged.job).scrollIntoViewIfNeeded();
  await page.screenshot({ animations: "disabled", path: testInfo.outputPath("restored-posting-fit-grid.png") });

  await jobRow(unchanged.job).getByRole("link", { name: unchanged.job.title, exact: true }).click();
  const fit = page.getByRole("region", { name: "Person fit", exact: true });
  await expect(fit).toContainText("Person fit was skipped because this posting was identified as non-English.");
  await expect(fit.getByRole("link", { name: "View preparation run", exact: true })).toHaveAttribute("href", `/runs/${unchanged.runId}`);
  await page.getByText("Posting, availability and requirement details", { exact: true }).click();
  await expect(page.getByText(description, { exact: true })).toBeVisible();
  await expect(page.getByText("Posting revision 3 · source jobstreaming:linkedin, revision 3", { exact: true })).toBeVisible();
  expect(app.external.calls.filter((call) => call.path === "/model")).toHaveLength(modelCallsBeforeUpgrade);
});
