import type { Page } from "@playwright/test";
import { expect, test } from "../harness/fixtures.js";

// Fill the actual disposable Chromium origin. No replacements for browser
// storage or the product's preference adapter are installed.
async function exhaustQuota(page: Page) {
  await page.evaluate(() => {
    const key = "jobctrl-synthetic-capacity";
    if (localStorage.getItem(key) !== null) throw new Error("Quota fixture already active");
    let stored = 0;
    for (let step = 8 * 1024 * 1024; step >= 1; step /= 2) {
      try {
        localStorage.setItem(key, "x".repeat(stored + step));
        stored += step;
      } catch (error) {
        if (!(error instanceof DOMException && error.name === "QuotaExceededError")) throw error;
      }
    }
    if (!stored || stored >= 8 * 1024 * 1024) throw new Error("Unexpected browser storage capacity");
  });
}

async function releaseQuota(page: Page) {
  await page.evaluate(() => localStorage.removeItem("jobctrl-synthetic-capacity"));
}

test("full browser storage keeps the named Jobs view and table choices available for retry", async ({ page }, info) => {
  await page.goto("/jobs?grid=v1");
  const save = page.getByRole("button", { name: "Save as view", exact: true });
  await expect(save).toBeVisible();
  await exhaustQuota(page);
  await save.click();
  const dialog = page.getByRole("dialog", { name: "Save view", exact: true });
  const name = "Synthetic narrow review";
  await dialog.getByLabel("Name", { exact: true }).fill(name);
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const view = page.getByRole("combobox", { name: "Saved table view", exact: true });
  await expect(view).toContainText(name);
  const alert = page.getByRole("alert").filter({ hasText: "Jobs views" });
  await expect(alert).toContainText("only in this tab");
  const columns = page.getByRole("button", { name: "Configure table columns", exact: true });
  await columns.click();
  const panel = page.getByRole("dialog", { name: "Columns", exact: true });
  const compact = panel.getByRole("button", { name: "Compact", exact: true });
  await compact.click();
  const location = panel.getByRole("checkbox", { name: "Location", exact: true });
  await location.uncheck();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Save current view", exact: true }).click();
  const persisted = () => page.evaluate(() => localStorage.getItem("jh:python-jobs-table-views:v1") ?? "");
  expect(await persisted()).not.toContain(name);
  await alert.getByRole("button", { name: "Retry save" }).click();
  await expect(alert).toBeVisible();
  await info.attach("jobs-storage-refused", { contentType: "image/png", body: await page.screenshot({ animations: "disabled" }) });
  await releaseQuota(page);
  await alert.getByRole("button", { name: "Retry save" }).click();
  await expect(alert).toHaveCount(0);
  expect(await persisted()).toContain(name);
  await page.goto("/jobs");
  await expect(view).toContainText(name);
  await columns.click();
  await expect(compact).toHaveAttribute("aria-pressed", "true");
  await expect(location).not.toBeChecked();
});

test("full browser storage retains theme and sidebar changes until the latest preference save succeeds", async ({ page }, info) => {
  await page.goto("/settings");
  await page.getByRole("link", { name: "Appearance", exact: true }).click();
  const mode = page.getByRole("combobox", { name: "Mode", exact: true });
  await expect(mode).toContainText("Light");
  await exhaustQuota(page);
  await mode.click();
  await page.getByRole("option", { name: "Dark", exact: true }).click();
  await expect(mode).toContainText("Dark");
  await page.getByTitle("Collapse or expand navigation").click();
  const shell = page.locator(".app-shell");
  await expect(shell).toHaveAttribute("data-sidebar-open", "false");
  const alert = page.getByRole("alert").filter({ hasText: "Appearance and navigation" });
  await expect(alert).toContainText("only in this tab");
  await page.setViewportSize({ width: 390, height: 844 });
  await info.attach("appearance-storage-refused", { contentType: "image/png", body: await page.screenshot({ animations: "disabled" }) });
  await releaseQuota(page);
  await alert.getByRole("button", { name: "Retry save" }).click();
  await expect(alert).toHaveCount(0);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.reload();
  await expect(mode).toContainText("Dark");
  await expect(shell).toHaveAttribute("data-sidebar-open", "false");
});

test("a preference retry cannot overwrite a newer save made by another tab", async ({ page, context }) => {
  const other = await context.newPage();
  const open = async (target: Page) => {
    await target.goto("/settings/appearance");
    await expect(target.getByRole("combobox", { name: "Mode", exact: true })).toContainText("Light");
  };
  await open(page);
  await open(other);
  await exhaustQuota(page);
  await page.getByTitle("Collapse or expand navigation").click();
  const alert = page.getByRole("alert").filter({ hasText: "Appearance and navigation" });
  await expect(alert).toContainText("only in this tab");
  await releaseQuota(page);
  await other.getByRole("combobox", { name: "Mode", exact: true }).click();
  await other.getByRole("option", { name: "Dark", exact: true }).click();
  await expect(other.getByRole("combobox", { name: "Mode", exact: true })).toContainText("Dark");
  await alert.getByRole("button", { name: "Retry save" }).click();
  await expect(alert).toContainText("Saved settings could not be verified");
  await expect(alert.getByRole("button")).toHaveCount(0);
  await other.close();
  await page.reload();
  await expect(page.getByRole("combobox", { name: "Mode", exact: true })).toContainText("Dark");
  await expect(page.locator(".app-shell")).toHaveAttribute("data-sidebar-open", "true");
  await expect(alert).toHaveCount(0);
});
