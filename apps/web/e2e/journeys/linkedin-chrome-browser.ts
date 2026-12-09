import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { expect, type BrowserContext, type BrowserType, type TestInfo, type Worker } from "@playwright/test";
import { build } from "vite";
import type { PostingCapturePageResponse } from "../../../extension/src/posting-capture-protocol.js";

const extensionRoot = fileURLToPath(new URL("../../../extension/", import.meta.url));

type PostingDocument = {
  url: string;
  jobId: string;
  markup: string;
  documentTitle?: string;
  status?: number;
  historyUrl?: string;
};

export function signedInPostingHeader(title: string, company: string, titleHtml = title, visibleCompany = company) {
  return `<div><div><a href="/company/synthetic-board/life/" aria-label="Company, ${company}.">
    <span aria-hidden="true" style="display:inline-block;width:16px;height:16px"></span></a>
    <a href="/company/synthetic-board/life/">${visibleCompany}</a></div>
    <div><p>${titleHtml}</p></div><div></div><p>Synthetic posting metadata.</p><div></div></div>`;
}

export async function withPackagedChrome<T>(
  chromium: BrowserType,
  testInfo: TestInfo,
  use: (browser: BrowserContext, worker: Worker) => Promise<T>,
  serve: RequestListener = (_request, response) => response.writeHead(403).end(),
): Promise<T> {
  const installedPath = process.env["JOBCTRL_E2E_EXTENSION_DIST"];
  const extensionPath = installedPath ?? testInfo.outputPath("extension");
  if (!installedPath) {
    await build({
      root: extensionRoot, configFile: resolve(extensionRoot, "vite.config.ts"),
      build: { outDir: extensionPath },
    });
  }
  // Fulfill synthetic documents in Chromium and deny all unhandled network traffic.
  const proxy = createServer(serve);
  proxy.on("connect", (_request, socket) => socket.destroy());
  await new Promise<void>((listening, reject) => {
    proxy.once("error", reject);
    proxy.listen(0, "127.0.0.1", listening);
  });
  try {
    const executablePath = process.env["JOBCTRL_E2E_EXTENSION_CHROMIUM"];
    const browser = await chromium.launchPersistentContext(testInfo.outputPath("extension-profile"), {
      channel: "chromium", headless: true,
      ...(executablePath ? { executablePath } : {}),
      proxy: { server: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`, bypass: "<-loopback>" },
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`],
    });
    try {
      const worker = browser.serviceWorkers()[0] ?? await browser.waitForEvent("serviceworker");
      return await use(browser, worker);
    } finally {
      await browser.close();
    }
  } finally {
    proxy.closeAllConnections();
    await new Promise<void>((closed, reject) => proxy.close(error => error ? reject(error) : closed()));
  }
}

export async function withPackagedChromePostingReader<T>(
  chromium: BrowserType,
  testInfo: TestInfo,
  use: (inspect: (fixture: PostingDocument) => Promise<PostingCapturePageResponse>) => Promise<T>,
): Promise<T> {
  return withPackagedChrome(chromium, testInfo, async (browser, worker) => {
    const page = await browser.newPage();
    return use(async ({ url, jobId, markup, status = 200, historyUrl, documentTitle = "Synthetic posting" }) => {
      await page.route(url, route => route.fulfill({
        status, contentType: "text/html",
        body: `<!doctype html><meta charset="utf-8"><title>${documentTitle}</title>${markup}`,
      }), { times: 1 });
      await page.goto(url);
      if (historyUrl) await page.evaluate(location => history.replaceState(null, "", location), historyUrl);
      await page.bringToFront();
      let report: PostingCapturePageResponse | undefined;
      let phase = "not started";
      try {
        await expect.poll(async () => {
          const timer = new AbortController();
          const evaluated = worker.evaluate(async expectedJobId => {
            const { chrome } = globalThis as unknown as {
              chrome: { tabs: {
                query(options: object): Promise<{ id: number }[]>;
                sendMessage(tabId: number, message: object, options: object): Promise<PostingCapturePageResponse>;
              } };
            };
            const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
            if (!tab) return { phase: "no active posting tab", report: undefined };
            return chrome.tabs.sendMessage(tab.id,
              { type: "jobctrl.linkedin.capturePosting", jobId: expectedJobId }, { frameId: 0 }).then(
              report => ({ phase: "posting reply", report }),
              () => ({ phase: "posting message rejected", report: undefined }),
            );
          }, jobId).catch(() => ({ phase: "worker evaluation rejected", report: undefined }));
          // A stuck Chrome call must give the assertion time to poll again.
          ({ phase, report } = await Promise.race([
            evaluated,
            delay(2_000, { phase: "worker evaluation timed out", report: undefined }, { signal: timer.signal }),
          ]).finally(() => timer.abort()));
          return report;
        }).toBeDefined();
      } catch (error) {
        await testInfo.attach("posting-reader-phase", { body: phase, contentType: "text/plain" });
        throw error;
      }
      return report!;
    });
  });
}
