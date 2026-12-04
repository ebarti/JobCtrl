import { expect, json, test, type ExternalCall } from "../harness/fixtures.js";
import { createBaseline } from "./core-data.js";
import { posting } from "./preparation-cohort-data.js";

const id = "00000000-0000-4000-8000-000000000311";
const otherId = "00000000-0000-4000-8000-000000000312";
const board = "synthetic-hardware";
const official = (boardName = board, post = id) => `https://jobs.ashbyhq.com/${boardName}/${post}`;

function sendPage(call: ExternalCall, url: string, { finalUrl = url, postId = id, hidden = false,
  structuredUrl, baseHref, applyHref = `${finalUrl}/application`, details }: {
  finalUrl?: string; postId?: string; hidden?: boolean; structuredUrl?: string; baseHref?: string; applyHref?: string;
  details?: "closed" | "open" | "summary";
} = {}) {
  expect(call.body).toEqual({ url });
  const anchor = `<a ${hidden ? "hidden" : ""} href="${applyHref}">Apply for this Job</a>`;
  const rendered = details === "summary" ? `<details><summary>${anchor}</summary></details>` : details
    ? `<details ${details === "open" ? "open" : ""}><summary>Application information</summary>${anchor}</details>` : anchor;
  call.respond({ finalUrl, statusCode: 200, evidenceComplete: true, visibilityVerified: true,
    html: `<html><head hidden>${baseHref ? `<base href="${baseHref}">` : ""}</head><body><main><h1>Synthetic Hardware Director</h1>${rendered}</main></body></html>`,
    jsonLd: [{ "@context": "https://schema.org", "@type": "JobPosting", identifier: { "@type": "PropertyValue", value: postId },
      ...(structuredUrl ? { url: structuredUrl } : {}) }],
  });
}

test("verified Ashby openings link regional saved jobs without changing either posting", async ({ api, app, page }) => {
  await createBaseline(api);
  const capture = (index: number, location: string) => json<{ job_id: string; revision: number }>(api, "post", "/v1/jobs/capture", {
    ...posting(index), title: "Synthetic Hardware Director", company: "Synthetic Hardware", location,
  });
  const north = await capture(31, "North City");
  const south = await capture(32, "South City");
  const other = await capture(33, "West City");
  const primaryUrl = official(board, otherId);
  const primary = await json<typeof north>(api, "post", "/v1/jobs/capture", { ...posting(34), url: primaryUrl });
  const history = (id: string) => json<{ snapshots: unknown[]; observations: unknown[]; employer_postings: {
    sources: unknown[]; related_jobs: { job_id: string }[];
  } }>(api, "get", `/v1/jobs/${id}/snapshots`);
  const savedJobs = [north, south, other, primary];
  const before = await Promise.all(savedJobs.map(job => history(job.job_id)));
  const providerCall = () => app.external.next({ match: call => call.path === "/posting-page" });
  const linkPath = (id: string) => `/v1/jobs/${id}/employer-postings`;

  async function attachInJobs(jobId: string, inputUrl: string, details?: "open") {
    await page.goto(`/jobs/${jobId}`);
    await page.getByText("Posting, availability and requirement details", { exact: true }).click();
    await page.getByText("Employer posting sources", { exact: true }).click();
    await page.getByRole("textbox", { name: "Employer posting URL" }).fill(inputUrl);
    await page.getByRole("button", { name: "Verify and link", exact: true }).click();
    sendPage(await providerCall(), official(), details ? { details } : {});
    await expect(page.getByRole("link", { name: `${board} · post ${id}` })).toHaveAttribute("href", official());
  }

  await attachInJobs(north.job_id, official());
  expect((await history(north.job_id)).employer_postings.related_jobs).toEqual([]);
  await attachInJobs(south.job_id, `${official()}/application?utm_source=synthetic`, "open");
  const peer = page.getByRole("link", { name: "Synthetic Hardware · Synthetic Hardware Director · North City", exact: true });
  await expect(peer).toHaveAttribute("href", `/jobs/${north.job_id}`);
  await peer.scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath("verified-ashby-saved-job-links.png") });

  const attach = (job: typeof north, url: string) => api.post(linkPath(job.job_id), { data: { expectedRevision: job.revision, url } });
  const otherBoard = official("synthetic-other-board");
  const contradictoryRecord = attach(other, official());
  sendPage(await providerCall(), official(), { structuredUrl: otherBoard });
  expect(await (await contradictoryRecord).json()).toMatchObject({ error: { code: "employer_posting_unverified" } });
  const transferredLink = attach(other, official());
  sendPage(await providerCall(), official(), { baseHref: "https://jobs.ashbyhq.com/synthetic-other-board/", applyHref: `${id}/application` });
  expect(await (await transferredLink).json()).toMatchObject({ error: { code: "employer_posting_unverified" } });
  for (const applyHref of [`${id}//application`, `%2E/../${id}/application`]) {
    const ambiguousLink = attach(other, official());
    sendPage(await providerCall(), official(), { applyHref });
    expect(await (await ambiguousLink).json()).toMatchObject({ error: { code: "employer_posting_unverified" } });
  }
  const collapsed = attach(other, official());
  sendPage(await providerCall(), official(), { details: "closed" });
  expect(await (await collapsed).json()).toMatchObject({ error: { code: "employer_posting_unverified" } });
  expect((await history(other.job_id)).employer_postings).toEqual({ sources: [], related_jobs: [] });
  const differentBoard = attach(other, otherBoard);
  sendPage(await providerCall(), otherBoard);
  expect(await (await differentBoard).json()).toMatchObject({ sources: [{ provider: "ashby", post_id: id }], related_jobs: [] });
  const mismatch = attach(south, official(undefined, otherId));
  sendPage(await providerCall(), official(undefined, otherId));
  expect(await (await mismatch).json()).toMatchObject({ error: { code: "employer_posting_unverified" } });
  const hidden = attach(south, official(undefined, otherId));
  sendPage(await providerCall(), official(undefined, otherId), { postId: otherId, hidden: true });
  expect(await (await hidden).json()).toMatchObject({ error: { code: "employer_posting_unverified" } });
  const redirect = attach(south, official(undefined, otherId));
  sendPage(await providerCall(), official(undefined, otherId), { finalUrl: otherBoard, postId: otherId });
  expect(await (await redirect).json()).toMatchObject({ error: { code: "employer_posting_unverified" } });
  const foreign = await attach(south, `https://jobs.ashbyhq.com.example.test/${board}/${id}`);
  expect(foreign.status()).toBe(400);
  expect(await foreign.json()).toMatchObject({ error: { code: "unsupported_employer_posting" } });
  const foreignRedirect = attach(south, official(undefined, otherId));
  sendPage(await providerCall(), official(undefined, otherId), { finalUrl: `https://example.test/${board}/${otherId}`, postId: otherId });
  expect(await (await foreignRedirect).json()).toMatchObject({ error: { code: "employer_posting_unverified" } });

  const sameUuidOtherBoard = official("synthetic-other-board", otherId);
  for (const [url, providerId] of [[sameUuidOtherBoard, otherId], [official(), id]] as const) {
    const conflictingPrimary = attach(primary, url);
    sendPage(await providerCall(), url, { postId: providerId });
    expect(await (await conflictingPrimary).json()).toMatchObject({ error: { code: "employer_posting_identity_conflict" } });
  }
  expect((await history(primary.job_id)).employer_postings).toEqual({ sources: [], related_jobs: [] });
  const confirmPrimary = attach(primary, primaryUrl);
  sendPage(await providerCall(), primaryUrl, { postId: otherId, structuredUrl: primaryUrl,
    baseHref: `https://jobs.ashbyhq.com/${board}/`, applyHref: `${otherId}/application`, details: "summary" });
  expect(await (await confirmPrimary).json()).toMatchObject({ sources: [{ provider: "ashby", post_id: otherId }], related_jobs: [] });

  const after = await Promise.all(savedJobs.map(job => history(job.job_id)));
  after.forEach((value, index) => {
    expect(value.snapshots).toEqual(before[index]?.snapshots);
    expect(value.observations).toEqual(before[index]?.observations);
  });
  const [northAfter, southAfter, otherAfter] = after;
  expect(northAfter && southAfter && otherAfter).toBeTruthy();
  expect(northAfter?.employer_postings).toMatchObject({ sources: [{ provider: "ashby", board, post_id: id, url: official(),
    record_url: official(), application_url: `${official()}/application`, posting_revision: north.revision,
    evidence_hash: expect.stringMatching(/^[a-f0-9]{64}$/) }], related_jobs: [{ job_id: south.job_id, location: "South City" }] });
  expect(southAfter?.employer_postings.sources).toMatchObject([{ provider: "ashby", board, post_id: id, url: `${official()}/application` }]);
  expect(otherAfter?.employer_postings.related_jobs).toEqual([]);
  expect((await json<{ total: number }>(api, "get", "/v1/jobs")).total).toBe(4);
  expect(app.external.calls.filter(call => call.path === "/posting-page" || call.path === "/model").map(call => call.body.url)).toEqual([
    official(), official(), official(), official(), official(), official(), official(), otherBoard, primaryUrl, primaryUrl, primaryUrl,
    primaryUrl,
    sameUuidOtherBoard, official(), primaryUrl,
  ]);
});
