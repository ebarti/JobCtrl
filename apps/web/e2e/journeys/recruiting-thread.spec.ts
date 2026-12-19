import { randomUUID } from "node:crypto";

import { expect, json, workspaceHeaders, modelCall, test, type ExternalCall } from "../harness/fixtures.js";
import { createPosting } from "./core-data.js";

const mailbox = "researcher@example.com";
const alias = "work@example.com";
const startDate = "2026-03-10";
const endDate = "2026-03-11";
const reply = "Please pick a time for the platform architecture interview.";

function message(id: string, subject: string, { to = alias, when = "2026-03-10T12:00:00Z", body = "" } = {}) {
  return {
    id, threadId: "recruiting-thread",
    internalDate: String(Date.parse(when)),
    payload: {
      mimeType: "text/plain",
      headers: [
        { name: "From", value: "Hiring <hiring@example.com>" },
        { name: "To", value: to },
        { name: "Subject", value: subject },
        { name: "Date", value: new Date(when).toUTCString() },
      ],
      body: { data: Buffer.from(body).toString("base64url") },
    },
  };
}

function link(jobId: string, subject: string) {
  return {
    decision: "linked", application_id: jobId, confidence: 0.9,
    citations: [{ source_id: "message_headers", quote: subject }, { source_id: `application:${jobId}`, quote: jobId }],
    rationale: "The supplied recruiting reference is for this exact application.",
  };
}

async function gmail(next: () => Promise<ExternalCall>, path: string, format?: string) {
  const call = await next();
  const url = new URL(call.path, "http://127.0.0.1");
  expect(call.method).toBe("GET");
  expect(url.pathname).toBe(`/gmail/v1/${path}`);
  if (format) expect(url.searchParams.get("format")).toBe(format);
  return { call, url };
}

test("recruiting mail verifies the account and bounds its review to the selected job", async ({ api, app, page }) => {
  test.setTimeout(75_000);
  const selected = await createPosting(api, "recruiting-mail-selected");
  const competitor = await json<{ job_id: string }>(api, "post", "/v1/jobs/capture", {
    url: "https://example.com/jobs/recruiting-mail-other-opening",
    title: "Synthetic Product Engineer",
    company: "Synthetic Hiring Company",
    description: "Maintain product workflows and build integrations.",
    location: "Remote",
  });
  const unrelated = await json<{ job_id: string }>(api, "post", "/v1/jobs/capture", {
    url: "https://example.com/jobs/recruiting-mail-voided-opening",
    title: "Synthetic Analytics Engineer",
    company: "Synthetic Hiring Company",
    description: "Maintain the product analytics pipeline.",
    location: "Remote",
  });
  expect(new Set([selected.job_id, competitor.job_id, unrelated.job_id]).size).toBe(3);
  const appliedAt = "2025-08-01T09:00:00.000Z";
  const recentInterview = "2026-03-09T09:00:00.000Z";
  for (const posting of [selected, competitor, unrelated]) {
    const path = `/v1/jobs/${posting.job_id}/outcomes`;
    await json(api, "post", path, { kind: "applied_confirmation", occurredAt: appliedAt, requestId: randomUUID() });
    const { outcome } = await json<{ outcome: { outcomeId: string } }>(api, "post", path, {
      kind: "interview", occurredAt: recentInterview, requestId: randomUUID(),
    });
    if (posting === unrelated) {
      await json(api, "post", `${path}/${outcome.outcomeId}/corrections`, {
        requestId: randomUUID(), expectedHeadId: null, action: "void", reason: "Synthetic mistaken interview record.",
      }, await workspaceHeaders(api));
    }
  }
  // This anchor overlaps the scan's first morning but expires before the
  // messages arrive at noon. The more recent interview still qualifies.
  await json(api, "post", `/v1/jobs/${competitor.job_id}/outcomes`, {
    kind: "recruiter_reply", occurredAt: "2025-09-11T08:30:00Z", requestId: randomUUID(),
  });
  const next = () => app.external.next();
  const selectedPath = `/v1/jobs/${selected.job_id}/recruiting-mail`;
  const otherPath = `/v1/jobs/${competitor.job_id}/recruiting-mail`;

  const rejected = await api.post("/v1/actions/applications.recruiting_mail_scan", {
    data: { jobId: selected.job_id, mailboxEmail: mailbox, startDate, endDate: "2026-05-01" },
  });
  expect(rejected.status()).toBe(400);

  await page.goto(`/jobs/${selected.job_id}?jobTab=application`);
  await page.getByText("Recruiting mail", { exact: true }).click();
  const panel = page.getByRole("region", { name: "Recruiting mail review" });
  await expect(panel.getByText("Recruiting mail unscanned.")).toBeVisible();
  await panel.getByLabel("Connected Gmail address").fill(mailbox);
  await panel.getByLabel("Recipient alias (optional)").fill(alias);
  await panel.getByLabel("Start date (UTC)").fill(startDate);
  await panel.getByLabel("End date (UTC)").fill(endDate);
  expect(app.external.calls.filter((call) => call.path.includes("/gmail/"))).toHaveLength(0);

  const start = () => panel.getByRole("button", { name: "Scan recruiting mail" }).click();
  await start();
  (await gmail(next, "profile")).call.respond({ emailAddress: "wrong-mailbox@example.com" });
  await expect(panel.getByText(/connected Gmail mailbox differs/)).toBeVisible();
  expect(app.external.calls.filter((call) => call.path.includes("/gmail/"))).toHaveLength(1);

  await start();
  (await gmail(next, "profile")).call.respond({ emailAddress: mailbox });
  const search = await gmail(next, "messages");
  expect(search.url.searchParams.get("maxResults")).toBe("10");
  expect(search.url.searchParams.get("q")).toBe(`to:"${alias}" after:${Date.parse(startDate) / 1000 - 1} before:${Date.parse("2026-03-12") / 1000 + 1}`);
  search.call.respond({
    messages: ["one", "other", "out-of-window", "wrong-recipient"].map((id) => ({ id })),
    nextPageToken: "unused-page-token",
  });
  const subject = "Interview for the selected opening";
  const otherSubject = "Reply for the other opening";
  (await gmail(next, "messages/one", "metadata")).call.respond(message("one", subject));
  (await gmail(next, "messages/other", "metadata")).call.respond(message("other", otherSubject));
  (await gmail(next, "messages/out-of-window", "metadata")).call.respond(message("out-of-window", "Outside date range", { when: "2026-03-12T00:00:00Z" }));
  (await gmail(next, "messages/wrong-recipient", "metadata")).call.respond(message("wrong-recipient", "Outside recipient scope", { to: mailbox }));

  const firstLinked = await modelCall(app, "applications.message_link");
  const sources = firstLinked.body["sources"] as { source_id: string; text: string }[];
  expect(sources.map((source) => source.source_id)).toEqual([
    "message_headers", ...[selected.job_id, competitor.job_id].sort().map((id) => `application:${id}`),
  ]);
  for (const source of sources.slice(1)) {
    expect(JSON.parse(source.text)).toMatchObject({
      applied_at: appliedAt, anchor_at: recentInterview, anchor_kind: "interview",
    });
  }
  expect(JSON.stringify(sources)).not.toContain(reply);
  firstLinked.reply(link(selected.job_id, subject));
  (await gmail(next, "messages/one", "full")).call.respond(message("one", subject, {
    body: `${reply}\nPrivate unrelated content <img src="/private-probe">.`,
  }));
  const classified = await modelCall(app, "applications.message_outcome");
  classified.reply({ kind: "interview", confidence: 0.9, citations: [{ source_id: "message", quote: reply }], rationale: "The message explicitly invites the applicant to interview." });
  (await modelCall(app, "applications.message_link")).reply(link(competitor.job_id, otherSubject));

  await expect(panel.getByText(/Additional messages exist outside the first page/)).toBeVisible();
  await expect(panel.getByText(/1 new suggestions, 1 messages skipped/)).toBeVisible();
  await panel.getByText(`${subject} · 1 message`, { exact: true }).click();
  await expect(panel.getByText(reply, { exact: true })).toBeVisible();
  await expect(panel.getByText("Private unrelated content", { exact: false })).toHaveCount(0);
  const saved = await json<{ messages: { kind: string; reviewStatus: string; excerpt: string }[] }>(api, "get", selectedPath);
  expect(saved.messages).toEqual([expect.objectContaining({ kind: "interview", reviewStatus: "pending", excerpt: reply })]);
  expect((await json<{ messages: unknown[] }>(api, "get", otherPath)).messages).toEqual([]);
  expect(app.external.calls).not.toContainEqual(expect.objectContaining({ path: expect.stringMatching(/messages\/other\?format=full/) }));

  await start();
  (await gmail(next, "profile")).call.respond({ emailAddress: mailbox });
  (await gmail(next, "messages")).call.respond({ messages: [{ id: "interrupted" }] });
  const interrupted = "New recruiting reply";
  (await gmail(next, "messages/interrupted", "metadata")).call.respond(message("interrupted", interrupted));
  (await modelCall(app, "applications.message_link")).reply(link(selected.job_id, interrupted));
  (await gmail(next, "messages/interrupted", "full")).call.respond({ error: "fixture outage" }, 503);
  await expect(panel.getByText(/Earlier verified messages remain available/)).toBeVisible();
  await expect(panel.getByText(reply, { exact: true })).toBeVisible();
  expect((await json<{ messages: unknown[] }>(api, "get", selectedPath)).messages).toEqual(saved.messages);
  const outcomes = await json<{ outcomes: { kind: string; occurredAt: string }[]; suggestions: { status: string }[] }>(
    api, "get", `/v1/jobs/${selected.job_id}/outcomes`,
  );
  expect(outcomes.outcomes).toMatchObject([
    { kind: "interview", occurredAt: recentInterview },
    { kind: "applied_confirmation", occurredAt: appliedAt },
  ]);
  expect(outcomes.suggestions.map((item) => item.status)).toEqual(["pending"]);
  expect(app.external.calls.filter((call) => call.path.includes("/gmail/")).every((call) => call.method === "GET")).toBe(true);

  await page.reload();
  await page.getByText("Recruiting mail", { exact: true }).click();
  await expect(panel.getByText(/Earlier verified messages remain available/)).toBeVisible();
  await expect(panel.getByText(`${subject} · 1 message`, { exact: true })).toBeVisible();
});
