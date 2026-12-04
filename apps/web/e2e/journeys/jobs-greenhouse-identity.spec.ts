import { expect, json, modelCall, test, type ExternalCall } from "../harness/fixtures.js";
import { createBaseline } from "./core-data.js";
import { posting, respondProducer } from "./preparation-cohort-data.js";

const boardUrl = (board: string, id: number) => `https://job-boards.greenhouse.io/${board}/jobs/${id}`;
const recordUrl = (board: string, id: number) => `https://boards-api.greenhouse.io/v1/boards/${board}/jobs/${id}`;

function sendRecord(call: ExternalCall, board: string, post: number, vacancy: number, { id = post, finalUrl = recordUrl(board, post) } = {}) {
  expect(call.body).toEqual({ url: recordUrl(board, post) });
  call.respond({ finalUrl, statusCode: 200, html: JSON.stringify({ id, internal_job_id: vacancy, requisition_id: "SYNTHETIC-REQ" }) });
}

test("verified Greenhouse employer postings preserve both saved histories and group exact vacancies", async ({ api, app, page }) => {
  await createBaseline(api);
  const capture = (index: number, company: string) => json<{ job_id: string; revision: number; source_hash: string }>(api, "post", "/v1/jobs/capture", {
    ...posting(index), title: "Synthetic shared-title engineer", company,
  });
  const first = await capture(1, "Synthetic first brand");
  const second = await capture(2, "Synthetic second brand");
  const separate = await capture(3, "Synthetic unrelated employer");
  const history = (id: string) => json<{ snapshots: unknown[]; observations: { observed_url: string }[]; employer_postings: {
    sources: { post_id: string; internal_job_id: string }[]; related_jobs: { job_id: string }[];
  } }>(api, "get", `/v1/jobs/${id}/snapshots`);
  const [firstHistory, secondHistory] = await Promise.all([history(first.job_id), history(second.job_id)]);
  const providerCall = () => app.external.next({ match: call => call.path === "/posting-page" });

  async function attachInJobs(jobId: string, board: string, post: number) {
    await page.goto(`/jobs/${jobId}`);
    await page.getByText("Posting, availability and requirement details", { exact: true }).click();
    await page.getByText("Employer posting sources", { exact: true }).click();
    await page.getByRole("textbox", { name: "Greenhouse posting URL" }).fill(boardUrl(board, post));
    await page.getByRole("button", { name: "Verify and link", exact: true }).click();
    sendRecord(await providerCall(), board, post, 19301);
    await expect(page.getByRole("link", { name: `${board} · post ${post}` })).toHaveAttribute("href", boardUrl(board, post));
  }

  await attachInJobs(first.job_id, "synthetic-first", 12001);
  const alias = { ...posting(4), url: boardUrl("synthetic-alternate", 12004) };
  const imported = json<{ job_id: string; revision: number; source_hash: string; capture_created: boolean }>(
    api, "post", "/v1/jobs/import-url", { url: alias.url },
  );
  respondProducer(await providerCall(), [alias]);
  for (const operation of ["page_interpretation", "posting_extraction", "description_quality"])
    respondProducer(await modelCall(app, operation), [alias]);
  sendRecord(await providerCall(), "synthetic-alternate", 12004, 19301);
  expect(await imported).toMatchObject({ job_id: first.job_id, revision: first.revision, source_hash: first.source_hash, capture_created: false });

  await attachInJobs(second.job_id, "synthetic-second", 12002);
  const peer = page.getByRole("link", { name: "Synthetic first brand · Synthetic shared-title engineer" });
  await expect(peer).toHaveAttribute("href", `/jobs/${first.job_id}`);
  await expect(page.getByText("Greenhouse vacancy 19301", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Verify and link", exact: true }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath("verified-greenhouse-sources.png") });
  await peer.click();
  await expect(page).toHaveURL((url) => url.pathname === `/jobs/${first.job_id}`);

  const linkPath = (id: string) => `/v1/jobs/${id}/employer-postings`;
  const attachSeparate = api.post(linkPath(separate.job_id), { data: { expectedRevision: separate.revision, url: boardUrl("synthetic-separate", 12003) } });
  sendRecord(await providerCall(), "synthetic-separate", 12003, 19302);
  const distinct = await attachSeparate;
  expect(distinct.ok()).toBe(true);
  expect(await distinct.json()).toMatchObject({ sources: [{ internal_job_id: "19302", requisition_id: "SYNTHETIC-REQ" }], related_jobs: [] });

  const attachDifferent = api.post(linkPath(second.job_id), { data: { expectedRevision: second.revision, url: boardUrl("synthetic-separate", 12003) } });
  sendRecord(await providerCall(), "synthetic-separate", 12003, 19302);
  const conflicting = await attachDifferent;
  expect(conflicting.status()).toBe(409);
  expect(await conflicting.json()).toMatchObject({ error: { code: "employer_posting_identity_conflict" } });

  const foreign = await api.post(linkPath(second.job_id), { data: { expectedRevision: second.revision, url: "https://job-boards.greenhouse.io.example.com/synthetic-second/jobs/12002" } });
  expect(foreign.status()).toBe(400);
  expect(await foreign.json()).toMatchObject({ error: { code: "unsupported_employer_posting" } });
  const wrongResponse = api.post(linkPath(second.job_id), { data: { expectedRevision: second.revision, url: boardUrl("synthetic-wrong", 12005) } });
  sendRecord(await providerCall(), "synthetic-wrong", 12005, 19301, { id: 12002 });
  const unverified = await wrongResponse;
  expect(unverified.status()).toBe(409);
  expect(await unverified.json()).toMatchObject({ error: { code: "employer_posting_unverified" } });

  const [savedFirst, savedSecond] = await Promise.all([history(first.job_id), history(second.job_id)]);
  expect(savedFirst.snapshots).toEqual(firstHistory.snapshots);
  expect(savedSecond.snapshots).toEqual(secondHistory.snapshots);
  expect(savedSecond.observations).toEqual(secondHistory.observations);
  expect(savedFirst.observations.map((observation) => observation.observed_url)).toEqual([alias.url, ...firstHistory.observations.map((observation) => observation.observed_url)]);
  expect(savedFirst.employer_postings.sources.map(source => source.post_id).sort()).toEqual(["12001", "12004"]);
  expect(savedSecond.employer_postings).toMatchObject({ sources: [{ post_id: "12002", internal_job_id: "19301" }], related_jobs: [{ job_id: first.job_id }] });
  expect(savedFirst.employer_postings.related_jobs).toMatchObject([{ job_id: second.job_id }]);
  expect((await json<{ total: number }>(api, "get", "/v1/jobs")).total).toBe(3);
  expect(app.external.calls.filter(call => call.path === "/posting-page").map(call => call.body.url)).toEqual([
    recordUrl("synthetic-first", 12001), alias.url, recordUrl("synthetic-alternate", 12004), recordUrl("synthetic-second", 12002),
    recordUrl("synthetic-separate", 12003), recordUrl("synthetic-separate", 12003), recordUrl("synthetic-wrong", 12005),
  ]);
});

test.describe("Greenhouse identity upgrade", () => {
  test.use({ sourceRevision: "bc1b7f432cf869c9ed81e6aa86a6189d1d58761e" });

  test("verified Greenhouse import ignores unverified canonical aliases", async ({ api, app }) => {
    type SavedPosting = { job_id: string; revision: number; source_hash: string; description: string };
    const official = { ...posting(11), url: boardUrl("synthetic-verified", 12011) };
    const primary = { ...posting(14), url: boardUrl("synthetic-primary", 12014) };
    const asserted = { ...posting(12), canonical_url: official.url };
    const capture = (body: object) => json<SavedPosting>(api, "post", "/v1/jobs/capture", body);
    const history = (id: string) => json<{ snapshots: SavedPosting[]; observations: { observed_url: string }[] }>(
      api, "get", `/v1/jobs/${id}/snapshots`,
    );
    const thirdParty = await capture(asserted);
    const owner = await capture(posting(13));
    const direct = await capture({ ...primary, url: "https://boards.greenhouse.io/synthetic-primary/jobs/12014?source=legacy-export",
      description: "Previously saved synthetic employer posting." });
    const thirdPartyBefore = await history(thirdParty.job_id);
    const ownerBefore = await history(owner.job_id);
    expect(await app.inspectPredecessorJobHistory(thirdParty.job_id)).toMatchObject({
      ...thirdPartyBefore, employer_postings: { sources: [], related_jobs: [] },
    });
    await app.upgradeSource();

    const providerCall = () => app.external.next({ match: call => call.path === "/posting-page" });
    const attach = api.post(`/v1/jobs/${owner.job_id}/employer-postings`, {
      data: { expectedRevision: owner.revision, url: official.url },
    });
    sendRecord(await providerCall(), "synthetic-verified", 12011, 19311);
    expect((await attach).ok()).toBe(true);

    async function importOfficial(postingPage: typeof official, board: string, postId: number, vacancyId: number) {
      const imported = json<SavedPosting & { capture_created: boolean }>(api, "post", "/v1/jobs/import-url", { url: postingPage.url });
      respondProducer(await providerCall(), [postingPage]);
      for (const operation of ["page_interpretation", "posting_extraction", "description_quality"])
        respondProducer(await modelCall(app, operation), [postingPage]);
      sendRecord(await providerCall(), board, postId, vacancyId);
      return imported;
    }
    expect(await importOfficial(official, "synthetic-verified", 12011, 19311)).toMatchObject({ job_id: owner.job_id, revision: owner.revision,
      source_hash: owner.source_hash, description: owner.description, capture_created: false });
    const newAssertion = await capture({ ...posting(15), canonical_url: official.url });
    expect([owner.job_id, thirdParty.job_id]).not.toContain(newAssertion.job_id);
    expect(await importOfficial(primary, "synthetic-primary", 12014, 19314)).toMatchObject({ job_id: direct.job_id,
      revision: direct.revision + 1, description: primary.description, capture_created: false });

    const thirdPartyAfter = await history(thirdParty.job_id);
    const ownerAfter = await history(owner.job_id);
    expect(thirdPartyAfter.snapshots).toEqual(thirdPartyBefore.snapshots);
    expect(thirdPartyAfter.observations).toEqual(thirdPartyBefore.observations);
    expect(ownerAfter.snapshots).toEqual(ownerBefore.snapshots);
    expect(ownerAfter.observations.map((observation) => observation.observed_url)).toEqual([official.url, ...ownerBefore.observations.map((observation) => observation.observed_url)]);
  });
});
