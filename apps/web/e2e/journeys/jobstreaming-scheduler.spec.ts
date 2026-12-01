import { expect, json, test } from "../harness/fixtures.js";
import { indeedRequest, pageOf, preferences, settings } from "./discovery-indeed-fixtures.js";

test.use({ discoveryTransport: "jobstreaming", features: "profile,jobs,discovery" });

test("the saved opt-in schedule rejects an invalid edit and runs a new-job search on the next UTC tick", async ({ api, app, page, allowResponseError }) => {
  test.setTimeout(220_000);
  await preferences(api);
  await settings(api, ["indeed"], { queries: ["Synthetic Reliability Engineer"], locations: [{ location: "Madrid", remote: true }] });
  await page.goto("/preferences");
  await page.getByText("Search plans, schedules and source behavior", { exact: true }).click();
  const runtime = page.locator(".discovery-runtime-settings");
  await runtime.getByRole("button", { name: /Source behavior and schedules/ }).click();
  const cron = runtime.getByRole("textbox", { name: "Schedule cron" });
  const enable = runtime.getByRole("checkbox", { name: "Enable scheduled discovery" });
  await expect(enable).not.toBeChecked();
  const before = await json<{ revision: number; settings: { scheduleCron: string } }>(api, "get", "/v1/discovery/settings");
  await cron.fill("99 25 * * *");
  await enable.check();
  const refused = page.waitForResponse((response) => response.request().method() === "PATCH" && new URL(response.url()).pathname === "/v1/discovery/settings");
  await runtime.getByRole("button", { name: "Save changes" }).click();
  await allowResponseError(await refused, { method: "PATCH", status: 400, code: "invalid_discovery_schedule" });
  await expect(runtime).toContainText("Enter a valid five-field cron");
  expect(await json(api, "get", "/v1/discovery/settings")).toMatchObject({ revision: before.revision, settings: { schedulingEnabled: false, scheduleCron: before.settings.scheduleCron } });
  await cron.fill("* * * * *");
  await runtime.getByRole("button", { name: "Save changes" }).click();
  await expect.poll(async () => await json(api, "get", "/v1/discovery/settings")).toMatchObject({ settings: { schedulingEnabled: true, scheduleCron: "* * * * *" } });
  const scheduled = await indeedRequest(app, 95_000);
  scheduled.respond(pageOf([]));
  await expect.poll(async () => await json(api, "get", "/v1/discovery/runs"), { timeout: 15_000 }).toMatchObject({ runs: [{ status: "completed", newJobs: 0 }] });
  await enable.uncheck();
  await runtime.getByRole("button", { name: "Save changes" }).click();
  await expect.poll(async () => await json(api, "get", "/v1/discovery/settings")).toMatchObject({ settings: { schedulingEnabled: false } });
  await page.goto("/jobs");
  await page.getByRole("button", { name: "Start search", exact: true }).click();
  (await indeedRequest(app)).respond(pageOf([]));
  await expect.poll(async () => await json(api, "get", "/v1/discovery/runs")).toMatchObject({ runs: [{ status: "completed" }, { status: "completed" }] });
  // Observe the next scheduled boundary after disabling. The explicit manual search above
  // also proves this worker can still execute a search from the saved criteria.
  const nextTick = (Math.floor(Date.now() / 60_000) + 1) * 60_000;
  await expect(app.external.next({ timeout: nextTick - Date.now() + 12_000 })).rejects.toThrow("No external request arrived");
  expect(await json(api, "get", "/v1/discovery/runs")).toMatchObject({ runs: [{ status: "completed" }, { status: "completed" }] });
});
