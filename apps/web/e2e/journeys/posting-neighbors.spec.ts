import { expect, json, test } from "../harness/fixtures.js";
import { createBaseline } from "./core-data.js";

type Saved = { job_id: string; revision: number; source_hash: string };
type Neighbors = {
  status: string;
  neighbors: { job_id: string; posting_revision: number; similarity: number }[];
  document_count: number;
  index_version: string;
  encoder_version: string | null;
  retrieval_ms: number;
  cache_hits: number;
};

test("advisory description neighbors follow current posting revisions and visibility", async ({ api, app, page }) => {
  await createBaseline(api);
  const capture = (id: string, description: string) => json<Saved>(api, "post", "/v1/jobs/capture", {
    url: `https://example.com/jobs/${id}`, title: `Synthetic ${id}`, company: "Synthetic company", description,
  });
  const a = await capture("first", "Maintain the service and document its recovery procedure.");
  const b = await capture("second", "Write operating guides and service recovery procedures.");
  const path = `/v1/jobs/${a.job_id}/neighbors`;
  const inspect = () => json<Neighbors>(api, "get", path);
  const first = await inspect();
  expect(first).toMatchObject({ job_id: a.job_id, posting_revision: a.revision, document_count: 2 });
  const warm = await inspect();
  test.info().annotations.push({
    type: "local retrieval",
    description: JSON.stringify({ status: first.status, encoder: first.encoder_version,
      coldMs: first.retrieval_ms, warmMs: warm.retrieval_ms, coldHits: first.cache_hits, warmHits: warm.cache_hits }),
  });
  expect(warm.index_version).toBe(first.index_version);
  expect(warm.neighbors).toEqual(first.neighbors);
  if (process.platform !== "darwin") {
    expect(first).toMatchObject({ status: "model_unavailable", neighbors: [] });
  } else if (first.status === "available") {
    expect(first.neighbors).toMatchObject([{ job_id: b.job_id, posting_revision: b.revision }]);
    expect(Math.abs(first.neighbors[0]!.similarity)).toBeLessThanOrEqual(1);
    expect(warm.cache_hits).toBeGreaterThan(first.cache_hits);
  } else {
    expect(first).toMatchObject({ status: "model_unavailable", neighbors: [] });
  }

  const lookups: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === path) lookups.push(request.method());
  });
  await page.goto(`/jobs/${a.job_id}`);
  const disclosure = page.getByText("Similar saved postings", { exact: true });
  await expect(disclosure).toBeVisible();
  expect(lookups).toEqual([]);
  await disclosure.click();
  if (first.status === "available") {
    const peer = page.getByRole("link", { name: "Synthetic second · Synthetic company" });
    await expect(peer).toBeVisible();
    await page.screenshot({ path: test.info().outputPath("similar-saved-postings.png") });
    await peer.click();
    await expect(page).toHaveURL((url) => url.pathname === `/jobs/${b.job_id}`);
  } else {
    await expect(page.getByText("Posting similarity is unavailable.", { exact: true })).toBeVisible();
  }
  expect(lookups.length).toBeGreaterThan(0);
  expect(new Set(lookups)).toEqual(new Set(["GET"]));

  const edited = await json<Saved>(api, "patch", `/v1/jobs/${b.job_id}`, {
    expectedRevision: b.revision, description: "Maintain the service and prepare a test report.",
  });
  const changed = await inspect();
  expect(changed.index_version).not.toBe(first.index_version);
  if (first.status === "available") {
    expect(changed.neighbors).toMatchObject([{ job_id: b.job_id, posting_revision: edited.revision }]);
  }
  await json(api, "post", `/v1/jobs/${b.job_id}/hide`);
  expect(await inspect()).toMatchObject({ document_count: 1, neighbors: [] });
  expect(await json(api, "get", `/v1/jobs/${b.job_id}/neighbors`)).toMatchObject({ status: "posting_unavailable", neighbors: [] });
  expect((await api.get(`${path}?limit=21`)).status()).toBe(400);
  expect(await json(api, "get", `/v1/jobs/${a.job_id}`)).toMatchObject({ revision: a.revision, source_hash: a.source_hash });
  expect(app.external.calls).toHaveLength(0);
});
