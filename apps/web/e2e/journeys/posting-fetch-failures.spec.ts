import { test, expect, json, action, completed, terminal, modelCall } from "../harness/fixtures.js";
import { posting, respondProducer } from "./preparation-cohort-data.js";
import { citeSources } from "./requirements-data.js";

test.use({ features: "jobs" });

test("URL imports wait for occupied model capacity and survive closing Jobs and restarting its worker", async ({ api, app, page }, testInfo) => {
  test.setTimeout(120_000);
  const [holder, target, abandoned] = [901, 902, 903].map(posting);
  const heldRequest = api.post("/v1/jobs/import-url", { data: { url: holder!.url }, timeout: 110_000 });
  respondProducer(await app.external.next(), [holder!]);
  const held = await modelCall(app, "page_interpretation");
  try {
    await page.goto("/jobs");
    await page.getByText("Add a job by URL or text", { exact: true }).click();
    await page.getByText("Import posting URL", { exact: true }).click();
    const form = page.locator("form.jobs-capture__url");
    await form.locator("input").fill(target!.url);
    await form.getByRole("button", { name: "Import job", exact: true }).click();
    respondProducer(await app.external.next(), [target!]);
    const queue = page.getByRole("region", { name: "Recent URL imports" });
    await expect(queue).toContainText("Queued for model capacity", { timeout: 6000 });
    await queue.scrollIntoViewIfNeeded();
    const screenshot = testInfo.outputPath("queued-for-model-capacity.png");
    await page.screenshot({ path: screenshot, animations: "disabled" });
    await testInfo.attach("jobs-import-queued-under-load", { contentType: "image/png", path: screenshot });
    type Import = { runId: string; url: string; status: string; errorCode: string | null; jobId: string | null };
    const read = async () => (await json<{ imports: Import[] }>(api, "get", "/v1/jobs/url-imports")).imports;
    const original = (await read()).find((item) => item.url === target!.url)!;
    const duplicate = await api.post("/v1/actions/jobs.capture_url", { data: { url: target!.url } });
    expect(duplicate.status()).toBe(409);
    expect((await duplicate.json()).error.details.runId).toBe(original.runId);
    const other = await action(api, "jobs.capture_url", { url: abandoned!.url });
    respondProducer(await app.external.next(), [abandoned!]);
    await expect.poll(async () => (await read()).find((item) => item.runId === other.runId)?.status).toBe("waiting_for_capacity");
    await api.post(`/v1/action-runs/${other.runId}/cancel`, { data: {} });
    expect(await terminal(api, other.runId)).toMatchObject({ status: "cancelled" });
    const browser = page.context();
    await page.close();
    await app.restartWorker();
    const recoveredFetch = await app.external.next({ timeout: 50_000 });
    respondProducer(recoveredFetch, [target!]);
    const reopened = await browser.newPage();
    await reopened.goto("/jobs");
    await reopened.getByText("Add a job by URL or text", { exact: true }).click();
    const recoveredQueue = reopened.getByRole("region", { name: "Recent URL imports" });
    await expect(recoveredQueue).toContainText("Queued for model capacity");
    const field = (value: string) => ({ value, citations: citeSources(held, ["rendered_page"]), rationale: "Explicit source-bound classification for the held request." });
    held.reply({ availability: field("unknown"), page_kind: field("listing"), access_state: field("clear"), apply_control: field("unknown") });
    expect((await (await heldRequest).json()).error.code).toBe("manual_capture_required");
    for (const op of ["page_interpretation", "posting_extraction", "description_quality"])
      respondProducer(await modelCall(app, op), [target!]);
    const finished = await terminal(api, original.runId);
    expect(finished).toMatchObject({ status: "succeeded", result: { url: target!.url, title: target!.title } });
    const saved = (finished.result as { job_id: string }).job_id;
    await expect(recoveredQueue.getByRole("link", { name: "Open job" })).toHaveAttribute("href", new RegExp(saved));
    const history = await json<{ observations: unknown[] }>(api, "get", `/v1/jobs/${saved}/snapshots`);
    expect(history.observations).toHaveLength(1);
    expect(app.external.calls.filter((call) => call.path === "/model")).toHaveLength(4);
  } finally {
    if (!held.closed) held.disconnect();
    await heldRequest.catch(() => {});
  }
});

test("URL import reuses settled model stages and refuses to repeat an interrupted paid call", async ({ api, app }) => {
  test.setTimeout(110_000);
  const target = posting(904);
  const request = { data: { url: target.url }, headers: { "Idempotency-Key": "synthetic-interrupted-import" } };
  const submitted = await api.post("/v1/actions/jobs.capture_url", request);
  expect(submitted.status()).toBe(202);
  const { runId } = await submitted.json() as { runId: string };
  respondProducer(await app.external.next(), [target]);
  respondProducer(await modelCall(app, "page_interpretation"), [target]);
  const interrupted = await modelCall(app, "posting_extraction");
  try {
    await app.restartWorker();
    respondProducer(await app.external.next({ timeout: 50_000 }), [target]);
    expect(await terminal(api, runId)).toMatchObject({ status: "failed", errorCode: "import_call_unsettled" });
    expect(await (await api.post("/v1/actions/jobs.capture_url", request)).json()).toMatchObject({ runId, status: "failed" });
    expect(app.external.calls.filter((call) => call.path === "/model").map((call) => call.body["operation"]))
      .toEqual(["page_interpretation", "posting_extraction"]);
    expect((await json<{ total: number }>(api, "get", "/v1/jobs")).total).toBe(0);
  } finally {
    if (!interrupted.closed) interrupted.disconnect();
  }
});

test("posting fetch refusals retain safe typed evidence and accepted sources without model calls or implicit retries", async ({ api, app }, testInfo) => {
  const posting = await json<{ job_id: string; revision: number }>(api, "post", "/v1/jobs/capture", {
    url: "https://example.com/jobs/source-fetch-evidence",
    title: "Synthetic Source Recovery Engineer",
    company: "Synthetic Source Company",
    description: "Retain the accepted operational source while a later fetch needs review.",
  });
  type History = { snapshots: unknown[]; observations: unknown[]; attempts: { failure_code: string; data: Record<string, unknown> }[] };
  const accepted = await json<History>(api, "get", `/v1/jobs/${posting.job_id}/snapshots`);
  const remoteBody = "Private remote diagnostic text must not be copied into acquisition evidence.";
  const cases = [
    { status: 429, code: "posting_fetch_blocked", kind: "blocked", reason_code: "rate_limited" },
    { status: 503, code: "posting_fetch_unavailable", kind: "unavailable", reason_code: "unknown" },
    { status: null, code: "posting_fetch_failed", kind: "unknown", reason_code: "unknown" },
  ] as const;
  const evidence: Record<string, unknown>[] = [];
  for (const [index, expected] of cases.entries()) {
    const started = await action(api, "jobs.refresh", { job_id: posting.job_id, expectedRevision: posting.revision });
    const fetch = await app.external.next();
    expect(fetch.path).toBe("/posting-page");
    expect(fetch.body).toEqual({ url: "https://example.com/jobs/source-fetch-evidence" });
    if (expected.status === null) fetch.disconnect();
    else fetch.respond({ error: remoteBody }, expected.status);
    expect(await terminal(api, started.runId)).toMatchObject({ status: "failed", errorCode: expected.code });
    const retained = await json<History>(api, "get", `/v1/jobs/${posting.job_id}/snapshots`);
    expect(retained.snapshots).toEqual(accepted.snapshots);
    expect(retained.observations).toEqual(accepted.observations);
    expect(retained.attempts).toHaveLength(index + 1);
    const attempt = retained.attempts[0]!;
    expect(attempt.failure_code).toBe(expected.code);
    expect(attempt.data).toEqual({ captureEvidence: null, captureFailure: {
      stage: "posting_fetch", kind: expected.kind, reason_code: expected.reason_code,
    } });
    expect(JSON.stringify(attempt.data)).not.toContain(remoteBody);
    expect(app.external.calls.filter((call) => call.path === "/posting-page")).toHaveLength(index + 1);
    expect(app.external.calls.filter((call) => call.path === "/model")).toHaveLength(0);
    evidence.push({ runId: started.runId, code: attempt.failure_code, data: attempt.data });
  }
  const beforeReads = app.external.calls.length;
  await json(api, "get", `/v1/jobs/${posting.job_id}`);
  await json(api, "get", `/v1/jobs/${posting.job_id}/snapshots`);
  expect(app.external.calls).toHaveLength(beforeReads);
  await testInfo.attach("posting-fetch-failure-evidence", { contentType: "application/json",
    body: Buffer.from(JSON.stringify({ jobId: posting.job_id, modelCalls: 0, attempts: evidence }, null, 2)) });
});

test("a high-confidence incomplete description cannot replace the saved posting", async ({ api, app }) => {
  const url = "https://example.com/jobs/source-heading-only";
  const title = "Synthetic Workshop Coordinator";
  const description = "Coordinate equipment inspections and document maintenance handovers.";
  const saved = await json<{ job_id: string; revision: number }>(api, "post", "/v1/jobs/capture", {
    url, title, company: "Synthetic Workshop", description,
  });
  const historyPath = `/v1/jobs/${saved.job_id}/snapshots`;
  type History = { snapshots: unknown[]; observations: unknown[]; attempts: unknown[] };
  const before = await json<History>(api, "get", historyPath);
  const submitted = await action(api, "jobs.refresh", { job_id: saved.job_id, expectedRevision: saved.revision });
  const page = await app.external.next();
  expect(page.path).toBe("/posting-page");
  expect(page.body).toEqual({ url });
  page.respond({ finalUrl: url, html: `<html><body><h1>${title}</h1></body></html>`, statusCode: 200,
    evidenceComplete: true, visibilityVerified: true });

  const interpreting = await modelCall(app, "page_interpretation");
  const field = (value: string) => ({ value, citations: citeSources(interpreting, ["rendered_page"]),
    rationale: "The heading identifies one opening. The captured page does not establish its current availability." });
  interpreting.reply({ availability: field("unknown"), page_kind: field("posting"),
    access_state: field("unknown"), apply_control: field("unknown") });
  const extracting = await modelCall(app, "posting_extraction");
  const { line_inventory } = extracting.body["context"] as {
    line_inventory: { source_id: string; lines: { line_id: string; text: string }[] }[];
  };
  const rendered = line_inventory.find(item => item.source_id === "rendered_page")!;
  const heading = rendered.lines.find(line => line.text.trim() === title)!;
  expect(heading).toBeTruthy();
  const absent = { value: "", citations: [], rationale: "This field was absent from the capture." };
  extracting.reply({
    title: { value: title, citations: citeSources(extracting, ["rendered_page"]), rationale: "Copy the heading." },
    employer: absent, location: absent, salary: absent, application_url: absent,
    description: { source_id: rendered.source_id, first_line_id: heading.line_id,
      last_line_id: heading.line_id, rationale: "The capture includes only the heading.", value: null, citations: [] },
    source_origins: [],
  });
  const quality = await modelCall(app, "description_quality");
  quality.reply({ verdict: "insufficient", confidence: "high", citations: citeSources(quality, ["description"]),
    rationale: "The captured heading establishes the job title. It omits responsibilities and qualifications." });

  expect(await terminal(api, submitted.runId)).toMatchObject({ status: "failed", errorCode: "posting_description_incomplete" });
  const after = await json<History>(api, "get", historyPath);
  expect(after.snapshots).toEqual(before.snapshots);
  expect(after.observations).toEqual(before.observations);
  expect(after.attempts[0]).toMatchObject({ failure_code: "posting_description_incomplete",
    data: { captureEvidence: { quality: { verdict: "insufficient", confidence: "high" },
      provenance: { receipt_id: expect.any(String) } } } });
});

test("LinkedIn guest dismissal retains the rendered posting while keeping hidden controls and availability fenced", async ({ api, app }) => {
  const url = "https://www.linkedin.com/jobs/view/901000111";
  const title = "Synthetic Workshop Coordinator";
  const description = "Coordinate inspections, develop documented service procedures and maintain equipment records across overnight operations. Review weekly incident response plans with maintenance leaders and publish verified handovers before each shift.";
  const fixture = (anotherDialog: boolean) => `<!doctype html><title>${title}</title>
    <main id="main-content" aria-hidden="true">
      <h1>${title}</h1><p>${description}</p>
      <div aria-hidden="true"><a href="/hidden">Hidden application control</a></div>
      <div inert><a href="/inert">Inert application control</a></div>
      <div style="opacity:0"><a href="/opaque">Transparent application control</a></div>
    </main>
    <section class="modal__overlay--visible" role="dialog">
      <button type="button" class="contextual-sign-in-modal__modal-dismiss"
        onclick="this.parentElement.hidden = true">Dismiss guest dialog</button>
    </section>
    ${anotherDialog ? '<section role="dialog" aria-modal="true">Guest access still restricted</section>' : ''}`;

  const blocked = await app.renderLinkedInGuestFixture(url, fixture(true));
  expect(blocked.staleRootUnchanged).toBe(true);
  expect(blocked.evidenceComplete).toBe(true);
  const { staleRootUnchanged, ...captured } = await app.renderLinkedInGuestFixture(url, fixture(false));
  expect(staleRootUnchanged).toBe(true);
  expect(captured).toMatchObject({ finalUrl: url, statusCode: 200, evidenceComplete: false, visibilityVerified: true });
  expect(captured.html).toContain(description);
  expect(captured.html).not.toContain("application control");

  const saved = await json<{ job_id: string; revision: number }>(api, "post", "/v1/jobs/capture", {
    url, title, description: "Prior accepted source kept until the new description is validated.",
  });
  const submitted = await action(api, "jobs.refresh", { job_id: saved.job_id, expectedRevision: saved.revision });
  const page = await app.external.next();
  expect(page.path).toBe("/posting-page");
  page.respond(captured);

  const interpreting = await modelCall(app, "page_interpretation");
  const field = (value: string) => ({ value, citations: citeSources(interpreting, ["rendered_page"]), rationale: "Use the supplied posting evidence." });
  const metadata = (interpreting.body["sources"] as { source_id: string; text: string }[])
    .find(source => source.source_id === "page_metadata")!;
  expect(JSON.parse(metadata.text).evidence_complete).toBe(false);
  interpreting.reply({ availability: field("active"), page_kind: field("posting"), access_state: field("clear"), apply_control: field("unknown") });

  const extracting = await modelCall(app, "posting_extraction");
  const { line_inventory } = extracting.body["context"] as {
    line_inventory: { source_id: string; lines: { line_id: string; text: string }[] }[];
  };
  const rendered = line_inventory.find(row => row.source_id === "rendered_page")!;
  const selected = rendered.lines.find(line => line.text.trim() === description)!;
  expect(selected).toBeTruthy();
  expect(JSON.stringify(extracting.body)).not.toContain("application control");
  const absent = { value: "", citations: [], rationale: "The current capture does not establish this field." };
  extracting.reply({
    title: { value: title, citations: [{ source_id: rendered.source_id, quote: title }], rationale: "Copy the heading." },
    employer: absent, location: absent, salary: absent, application_url: absent,
    description: { source_id: rendered.source_id, first_line_id: selected.line_id,
      last_line_id: selected.line_id, rationale: "Select the supplied job description.", value: null, citations: [] },
    source_origins: [],
  });
  const quality = await modelCall(app, "description_quality");
  quality.reply({ verdict: "sufficient", confidence: "high", citations: citeSources(quality, ["description"]),
    rationale: "The selected source establishes actual responsibilities." });
  await completed(api, submitted.runId);
  expect(await json(api, "get", `/v1/jobs/${saved.job_id}`)).toMatchObject({
    revision: saved.revision + 1, description, active_state: "unknown", application_url: "",
    provenance: { descriptionSelection: { source_id: rendered.source_id, first_line_id: selected.line_id } },
  });
});
