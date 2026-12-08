import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { APIRequestContext, BrowserType } from "@playwright/test";
import { expect } from "../harness/fixtures.js";

const localOrigins = ["http://127.0.0.1:8766", "http://localhost:8766"];

// The packaged extension keeps its real loopback URL. This fixture forwards
// only its health and packet reads to the disposable JobCtrl instance.
async function ownedExtensionProxy(api: APIRequestContext) {
  const unexpected: string[] = [];
  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? "");
      const allowed = localOrigins.includes(url.origin) && !url.search && (
        request.method === "GET" && url.pathname === "/v1/health" ||
        ["OPTIONS", "POST"].includes(request.method ?? "") && url.pathname === "/v1/extension/reviewed-form"
      );
      if (!allowed) {
        unexpected.push(`${request.method} ${url.host}${url.pathname}`);
        response.writeHead(403).end();
        return;
      }
      const headers = Object.fromEntries(Object.entries(request.headers).filter(
        ([name, value]) => typeof value === "string" && [
          "authorization", "origin", "sec-fetch-site", "content-type",
          "access-control-request-method", "access-control-request-headers",
        ].includes(name),
      )) as Record<string, string>;
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of request) {
        size += Buffer.byteLength(chunk);
        if (size > 8_192) {
          response.writeHead(413).end();
          return;
        }
        chunks.push(Buffer.from(chunk));
      }
      const forwarded = await api.fetch(url.pathname, {
        method: request.method!,
        headers,
        ...(chunks.length ? { data: Buffer.concat(chunks) } : {}),
        maxRedirects: 0,
      });
      const responseHeaders = Object.fromEntries(Object.entries(forwarded.headers()).filter(
        ([name]) => name.startsWith("access-control-") || ["content-type", "cache-control"].includes(name),
      ));
      response.writeHead(forwarded.status(), responseHeaders).end(await forwarded.body());
    } catch {
      response.writeHead(502).end();
    }
  });
  server.on("connect", (_request, socket) => socket.destroy());
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    address: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    unexpected,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    },
  };
}

export async function inspectWithPackagedExtension(options: {
  chromium: BrowserType;
  api: APIRequestContext;
  extensionPath: string;
  profilePath: string;
  pageUrl: string;
  jobId: string;
  token: string;
  pdf: Buffer;
}) {
  const proxy = await ownedExtensionProxy(options.api);
  try {
    const executablePath = process.env["JOBCTRL_E2E_EXTENSION_CHROMIUM"];
    const browser = await options.chromium.launchPersistentContext(options.profilePath, {
      channel: "chromium",
      headless: true,
      ...(executablePath ? { executablePath } : {}),
      proxy: { server: proxy.address, bypass: "<-loopback>" },
      args: [`--disable-extensions-except=${options.extensionPath}`, `--load-extension=${options.extensionPath}`],
    });
    try {
      const worker = browser.serviceWorkers()[0] ?? await browser.waitForEvent("serviceworker");
      const popup = await browser.newPage();
      await popup.goto(`chrome-extension://${new URL(worker.url()).hostname}/popup.html`);
      // Seed only the disposable pairing key. The subsequent interactions use
      // the actual packaged popup, content script, messages and capability.
      await popup.evaluate(async token => {
        const chrome = (globalThis as unknown as {
          chrome: { storage: { local: { set(value: object): Promise<void> } } };
        }).chrome;
        await chrome.storage.local.set({ jobctrlExtensionCapabilityToken: token });
      }, options.token);
      await popup.getByText("Check a Lever application", { exact: true }).click();
      await popup.getByLabel("Job ID from the JobCtrl job URL").fill(options.jobId);

      const ats = await browser.newPage();
      const confirmationUrl = options.pageUrl.replace(/\/apply$/, "/thanks");
      const pageRequests: string[] = [];
      const servePage = (url: string, body: string) => ats.route(url, route => {
        pageRequests.push(route.request().method());
        return route.fulfill({ contentType: "text/html", body });
      });
      await servePage(options.pageUrl, `<!doctype html><title>Synthetic Lever form</title><form>
        <label for="city">City</label><select id="city">
          <option value="city-key">Synthetic City</option><option value="other">Other City</option>
        </select>
        <label for="resume">Resume</label><input id="resume" type="file">
        <label for="manual">Manual consent</label><input id="manual" type="checkbox">
        <button type="submit">Apply</button>
      </form>`);
      await servePage(confirmationUrl, '<!doctype html><title>Synthetic confirmation</title><p>Thank you for applying.</p>');
      await ats.goto(options.pageUrl);
      const resume = ats.getByLabel("Resume");
      const choosePdf = (buffer: Buffer) => resume.setInputFiles({ name: "resume.pdf", mimeType: "application/pdf", buffer });
      await choosePdf(options.pdf);
      const summary = popup.locator("#lever-status");
      const controls = popup.getByLabel("Visible control");
      // The toolbar popup normally leaves the ATS tab active. In headless
      // Chromium the same packaged popup is a background tab.
      const clickPopup = async (name: string) => {
        await ats.bringToFront();
        const button = popup.getByRole("button", { name, exact: true });
        await expect(button).toBeEnabled();
        await button.evaluate(element => (element as HTMLButtonElement).click());
      };
      const check = () => clickPopup("Check selected control");
      const inspect = async () => {
        await clickPopup("Inspect approved form");
        await expect(summary).toContainText("visible control(s) inspected");
      };

      await inspect();
      await expect(controls.locator("option", { hasText: "Manual consent" })).toBeDisabled();
      await controls.selectOption({ label: "City (select-one)" });
      await popup.getByLabel("Approved value").selectOption({ label: "City — Synthetic City" });
      await check();
      await expect(summary).toContainText("City: exact match with the selected approved value");
      await controls.selectOption({ label: "Resume (file)" });
      await check();
      await expect(summary).toContainText("Resume: exact match with the accepted PDF bytes");
      await expect(ats.getByLabel("City")).toHaveValue("city-key");

      const wrongPdf = Buffer.from(options.pdf);
      wrongPdf[0] = wrongPdf[0]! ^ 1;
      await choosePdf(wrongPdf);
      await check();
      await expect(summary).toContainText("The form changed. Inspect the form again.");
      await inspect();
      await controls.selectOption({ label: "Resume (file)" });
      await check();
      await expect(summary).toContainText("Resume: does not match with the accepted PDF bytes");

      await ats.goto(confirmationUrl);
      await ats.locator("p").evaluate(element => {
        const range = document.createRange();
        range.selectNodeContents(element);
        document.getSelection()?.addRange(range);
      });
      await clickPopup("Save selected page text");
      await expect(summary).toContainText("Thank you for applying.");
      await expect(summary).toContainText("Submission unverified.");
      await expect(ats).toHaveURL(confirmationUrl);
      expect(pageRequests).toEqual(["GET", "GET"]);
      expect(proxy.unexpected.filter(url => url.includes("/apply") || url.includes("/thanks"))).toEqual([]);
    } finally {
      await browser.close();
    }
  } finally {
    await proxy.close();
  }
}
