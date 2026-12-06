import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import type { PostingInspectionEvidence } from "../../../extension/src/posting-inspection-protocol.js";
import { signedInPostingHeader, withPackagedChrome } from "./linkedin-chrome-browser.js";

const postingId = "917611";
const otherPostingId = "917612";
const postingUrl = `https://www.linkedin.com/jobs/view/${postingId}`;
const otherPostingUrl = `https://www.linkedin.com/jobs/view/${otherPostingId}`;
const title = "Synthetic Reliability Engineer";
const company = "Synthetic Board Company";
const responsibility = "Review workflow recovery drills.";
const unrelated = "UNRELATED-SYNTHETIC-RECOMMENDATION";
const formLabel = "SYNTHETIC-FORM-LABEL";
const formSecret = "SYNTHETIC-FORM-SECRET";
const concealed = "SYNTHETIC-CONCEALED-TEXT";

function postingDocument(content: string) {
  return `<!doctype html><meta charset="utf-8"><title>${title} | ${company} | LinkedIn</title>
    <main>${signedInPostingHeader(title, company)}${content}
      <aside><h2>More jobs</h2><p>${unrelated}</p></aside>
      <form><label>${formLabel} <input type="password" value="${formSecret}"></label></form>
      <p hidden>${concealed}</p>
    </main>`;
}

const acceptedDocument = postingDocument(`
  <div><div><h2>About the job</h2></div><div><p>${responsibility}</p></div></div>`);
const unrecognizedDocument = postingDocument(`
  <section><header><h2>About the job</h2></header><article><p>${responsibility}</p></article></section>`);

async function saveEvidence(page: Page, testInfo: TestInfo, fileName: string): Promise<string> {
  const save = page.getByRole("link", { name: "Save evidence" });
  await expect(save).toBeVisible({ timeout: 20_000 });
  const [download] = await Promise.all([page.waitForEvent("download"), save.click()]);
  const file = testInfo.outputPath(fileName);
  await download.saveAs(file);
  const receipt = await readFile(file, "utf8");
  for (const forbidden of [unrelated, formLabel, formSecret, concealed]) expect(receipt).not.toContain(forbidden);
  return receipt;
}

test("the packaged Chrome inspection exports visible posting evidence with the actual reader stage", async ({ playwright }, testInfo) => {
  await withPackagedChrome(playwright.chromium, testInfo, async (browser, worker) => {
    await browser.route(postingUrl, route => route.fulfill({ contentType: "text/html", body: unrecognizedDocument }));
    const posting = await browser.newPage();
    await posting.goto(postingUrl);
    const visibleParagraph = posting.getByText(responsibility, { exact: true });
    await expect(visibleParagraph).toBeVisible();
    await expect(posting.getByText(unrelated, { exact: true })).toBeVisible();
    await expect(posting.getByLabel(formLabel)).toHaveValue(formSecret);
    const articleBounds = await posting.locator("article").boundingBox();
    expect(articleBounds?.height).toBeGreaterThan(0);
    await posting.bringToFront();
    const tabId = await worker.evaluate(async () => {
      const { chrome } = globalThis as unknown as {
        chrome: { tabs: { query(options: object): Promise<{ id: number }[]> } };
      };
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      return tab?.id;
    });
    expect(tabId).toBeDefined();
    const inspectionUrl = `chrome-extension://${new URL(worker.url()).hostname}/posting-inspection.html`;
    const inspection = await browser.newPage();
    await inspection.goto(`${inspectionUrl}#${tabId}/${postingId}`);
    await inspection.getByRole("button", { name: "Watch selected tab" }).click();
    const contents = await saveEvidence(inspection, testInfo, "unrecognized-posting-evidence.json");
    const receipt = JSON.parse(contents) as PostingInspectionEvidence;
    await expect(inspection.getByRole("status")).toHaveText("Result: unavailable (boundary_unrecognized).");
    const stage = { reason: "description_not_ready", stage: "boundary_unrecognized", layout: "heading_wrapper:section:header:h2:1" };
    expect(receipt).toMatchObject({ version: 1, jobId: postingId, tabId, result: { outcome: "unavailable", ...stage },
      sample: { responseStatus: 200, reader: { outcome: "loading", ...stage }, regions: expect.any(Array) } });
    expect(receipt.sample?.regions).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "description_heading", tag: "h2", visible: true,
        text: [expect.objectContaining({ text: "About the job" })] }),
      expect.objectContaining({ kind: "heading_wrapper", tag: "header", firstChild: true }),
      expect.objectContaining({ kind: "description_group", tag: "section", h2Count: 1 }),
      expect.objectContaining({ kind: "description_candidate", tag: "article", bounds: articleBounds, visible: true }),
    ]));
    expect(JSON.stringify(receipt.sample?.regions)).not.toContain(responsibility);
    expect(posting.isClosed()).toBe(false);
  });
});

test("the packaged Chrome worker saves one armed posting evidence before closing its owned tab", async ({ playwright }, testInfo) => {
  const origin = "http://127.0.0.1:8766";
  const token = `synthetic-pairing-token-${randomUUID()}`;
  const databaseInstanceId = "a".repeat(64);
  let task: { taskId: string; leaseId: string; url: string; expiresAt: string } | null = null;
  const completions: { query: string; body: Record<string, unknown> }[] = [];
  await withPackagedChrome(playwright.chromium, testInfo, async (browser, worker) => {
    await browser.route(`https://www.linkedin.com/jobs/view/{${postingId},${otherPostingId}}`, route => route.fulfill({
      contentType: "text/html", body: acceptedDocument,
    }));
    const extensionOrigin = `chrome-extension://${new URL(worker.url()).hostname}`;
    const popup = await browser.newPage();
    await popup.goto(`${extensionOrigin}/popup.html`);
    await popup.getByLabel("Local API address").fill(origin);

    async function runCapture(url: string) {
      await popup.getByLabel("Pairing token").fill(token);
      const lease = { taskId: randomUUID(), leaseId: randomUUID(), url, expiresAt: new Date(Date.now() + 60_000).toISOString() };
      task = lease;
      const ownedTab = browser.waitForEvent("page");
      await popup.getByRole("button", { name: "Save", exact: true }).click();
      const tab = await ownedTab;
      await expect.poll(() => completions.find(row => row.body["taskId"] === lease.taskId)).toBeDefined();
      await expect.poll(() => tab.isClosed()).toBe(true);
      const { query, body } = completions.find(row => row.body["taskId"] === lease.taskId)!;
      const { taskId, leaseId, installationId, ...outcome } = body;
      expect({ taskId, leaseId, installationId }).toEqual({ taskId: lease.taskId, leaseId: lease.leaseId, installationId: expect.any(String) });
      return { query, outcome };
    }

    const plain = await runCapture(postingUrl);
    expect(plain).toEqual({ query: "", outcome: { outcome: "captured", capturedUrl: postingUrl,
      description: responsibility, postingText: `${title}\n${company}\n\n${responsibility}` } });
    const inspection = await browser.newPage();
    await inspection.goto(`${extensionOrigin}/posting-inspection.html#${postingId}`);
    const transitions = await inspection.evaluateHandle(() => {
      const events: { kind: "saved" | "closed"; tabId: number }[] = [];
      type Changes = Record<string, { newValue?: { status: string; evidence?: { tabId: number } } }>;
      const { storage, tabs } = (globalThis as unknown as {
        chrome: {
          storage: { onChanged: { addListener(listener: (changes: Changes, area: string) => void): void } };
          tabs: { onRemoved: { addListener(listener: (tabId: number) => void): void } };
        };
      }).chrome;
      storage.onChanged.addListener((changes, area) => {
        const value = changes["jobctrlPostingInspection"]?.newValue;
        if (area === "session" && value?.status === "ready" && typeof value.evidence?.tabId === "number") {
          events.push({ kind: "saved", tabId: value.evidence.tabId });
        }
      });
      tabs.onRemoved.addListener(tabId => events.push({ kind: "closed", tabId }));
      return events;
    });
    await inspection.getByRole("button", { name: "Arm next capture" }).click();
    const armedStatus = `Armed for the next owned capture of posting ${postingId}.`;
    await expect(inspection.getByRole("status")).toHaveText(armedStatus);

    expect(await runCapture(otherPostingUrl)).toMatchObject({ outcome: { outcome: "captured", capturedUrl: otherPostingUrl } });
    await expect(inspection.getByRole("status")).toHaveText(armedStatus);
    await expect(inspection.getByRole("link", { name: "Save evidence" })).toBeHidden();
    expect(await runCapture(postingUrl)).toEqual(plain);
    const armed = await saveEvidence(inspection, testInfo, "armed-posting-evidence.json");
    const receipt = JSON.parse(armed) as PostingInspectionEvidence;
    expect(receipt).toMatchObject({ version: 1, jobId: postingId,
      result: { outcome: "captured", capturedUrl: postingUrl },
      sample: { responseStatus: 200, reader: { outcome: "captured" }, regions: expect.any(Array) } });
    expect(receipt.sample?.regions).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "description", visible: true,
        text: [expect.objectContaining({ text: responsibility })] }),
    ]));
    await expect.poll(async () => (await transitions.jsonValue()).filter(event => event.tabId === receipt.tabId))
      .toEqual([{ kind: "saved", tabId: receipt.tabId }, { kind: "closed", tabId: receipt.tabId }]);
    expect(armed).not.toContain(token);
    expect(await runCapture(postingUrl)).toEqual(plain);
    await inspection.reload();
    expect(await saveEvidence(inspection, testInfo, "same-armed-posting-evidence.json")).toBe(armed);
  }, async (request, response) => {
    const url = new URL(request.url ?? "/", origin);
    if (url.origin !== origin || request.headers.authorization !== `Bearer ${token}`) {
      response.writeHead(403).end();
      return;
    }
    const reply = (value: object) => response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(value));
    if (url.pathname === "/v1/extension/auth/status") {
      reply({ ok: true, authenticated: true, capabilities: ["capture", "posting_capture"] });
    } else if (url.pathname === "/v1/extension/posting-capture/claim") {
      reply({ ok: true, databaseInstanceId, task, protocol: "posting-capture-v3" });
      task = null;
    } else if (url.pathname === "/v1/extension/posting-capture/dispatch") {
      reply({ ok: true, authorized: true, dispatchExpiresAt: new Date(Date.now() + 5_000).toISOString() });
    } else if (url.pathname === "/v1/extension/posting-capture/complete") {
      const chunks = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      completions.push({ query: url.search, body: JSON.parse(Buffer.concat(chunks).toString()) });
      reply({ ok: true });
    } else {
      response.writeHead(403).end();
    }
  });
});
