import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";

import { withPackagedChrome } from "./linkedin-chrome-browser.js";

test("the packaged popup keeps queued captures inspectable after storage or messaging failure", async ({ playwright }, info) => {
  await withPackagedChrome(playwright.chromium, info, async (browser, worker) => {
    const url = "https://example.com/jobs/synthetic-offline";
    const content = "<main>Saved offline job description.</main>";
    const entry = {
      id: randomUUID(), queuedAt: new Date().toISOString(),
      capture: {
        captureId: "capture:" + randomUUID(), originatingUrl: url, capturedUrl: url, captureMode: "saved_html",
        contentHtmlBase64: Buffer.from(content).toString("base64"), futureManualActionRequired: true,
        captureClient: "browser_extension", extensionVersion: "synthetic-e2e",
      },
    };
    type Chrome = { storage: { local: {
      set(values: object): Promise<void>;
      get(key: string): Promise<Record<string, unknown>>;
      remove(key: string): Promise<void>;
    } } };
    const seed = () => worker.evaluate(async item => {
      const { chrome } = globalThis as unknown as { chrome: Chrome };
      await chrome.storage.local.set({ jobctrlCaptureQueue: [item] });
    }, entry);
    await seed();
    const stored = () => worker.evaluate(async () => {
      const { chrome } = globalThis as unknown as { chrome: Chrome };
      return (await chrome.storage.local.get("jobctrlCaptureQueue")).jobctrlCaptureQueue;
    });
    const popup = await browser.newPage();
    const errors: string[] = [];
    popup.on("pageerror", error => errors.push(error.message));
    await popup.setViewportSize({ width: 390, height: 844 });
    await popup.goto(`chrome-extension://${new URL(worker.url()).hostname}/popup.html`);
    await popup.getByRole("button", { name: "Review queued captures" }).click();
    const selection = popup.getByLabel("Queued capture", { exact: true });
    const preview = popup.getByLabel("Saved content");
    const clear = popup.getByRole("button", { name: "Clear queue" });
    const status = popup.locator("#status");
    await selection.selectOption(entry.id);
    await expect(preview).toHaveValue(content);

    // Refuse each external storage operation once. All other calls use
    // Chromium's own service worker and disposable profile.
    await worker.evaluate(() => {
      const { chrome } = globalThis as unknown as { chrome: Chrome };
      const area = chrome.storage.local;
      const set = area.set;
      area.set = async values => {
        if (!("jobctrlCaptureQueue" in values)) return set.call(area, values);
        area.set = set;
        throw new Error("Synthetic private discard failure");
      };
      const remove = area.remove;
      area.remove = async key => {
        if (key !== "jobctrlCaptureQueue") return remove.call(area, key);
        area.remove = remove;
        throw new Error("Synthetic private storage failure");
      };
    });
    const discard = popup.getByRole("button", { name: "Discard selected capture" });
    await discard.click();
    await expect(status).toContainText("Could not confirm discarding the capture");
    await expect(discard).toBeEnabled();
    await expect(preview).toHaveValue(content);
    expect(await stored()).toEqual([entry]);

    await clear.click();
    await expect(status).toContainText("Could not confirm clearing the queue");
    await expect(clear).toBeEnabled();
    await expect(selection).toHaveValue(entry.id);
    await expect(preview).toHaveValue(content);
    expect(await stored()).toEqual([entry]);
    await info.attach("extension-storage-refused", {
      body: await popup.screenshot({ animations: "disabled" }), contentType: "image/png",
    });

    // Lose the browser's reply after the real worker has committed the clear.
    await popup.evaluate(() => {
      const { runtime } = (globalThis as unknown as {
        chrome: { runtime: { sendMessage(message: { type: string }): Promise<unknown> } };
      }).chrome;
      const send = runtime.sendMessage;
      runtime.sendMessage = async message => {
        if (message.type !== "clearQueue") return send.call(runtime, message);
        runtime.sendMessage = send;
        await send.call(runtime, message);
        throw new Error("Synthetic private transport failure");
      };
    });
    await clear.click();
    await expect(status).toContainText("The extension did not confirm the request");
    await expect(clear).toBeDisabled();
    await expect(preview).toHaveValue("");
    expect(await stored()).toBeUndefined();
    await popup.reload();
    await expect(popup.locator("#api-state")).not.toHaveText("Checking");
    await expect(clear).toBeDisabled();
    await seed();
    await popup.reload();
    await expect(clear).toBeEnabled();
    await clear.click();
    await expect(status).toHaveText("Local capture queue cleared.");
    await expect(clear).toBeDisabled();
    expect(await stored()).toBeUndefined();
    expect(errors).toEqual([]);
  });
});
