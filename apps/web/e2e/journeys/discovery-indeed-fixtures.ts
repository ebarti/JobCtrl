import type { APIRequestContext } from "@playwright/test";
import { expect, json, type ApplicationStack } from "../harness/fixtures.js";
import { baseline, createBaseline } from "./core-data.js";

export async function settings(api: APIRequestContext, boards: string[], overrides: Record<string, unknown> = {}) {
  const before = await json<{ revision: number }>(api, "get", "/v1/discovery/settings");
  return json(api, "patch", "/v1/discovery/settings", { expectedRevision: before.revision, boards, hoursOld: 73, newJobLimit: 5, resultsPerSite: 5, ...overrides });
}
export async function preferences(api: APIRequestContext) {
  return createBaseline(api, { ...baseline, experience: { target_role: "Synthetic Reliability Engineer", target_locations: "Madrid", target_work_models: "remote" } });
}
export function posting(key: string, datePublished: number | null) {
  return { job: { key, title: `Synthetic ${key} Engineer`, description: { html: "<p>Maintain durable services. This position is fully remote from anywhere in Spain.</p>" },
    employer: { name: "Synthetic Hiring Company" }, location: { city: "Madrid", countryCode: "ES" },
    ...(datePublished === null ? {} : { datePublished }), attributes: [{ key: "DSQF7", label: "Remote" }] } };
}
export function pageOf(results: ReturnType<typeof posting>[], nextCursor: string | null = null) {
  return { data: { jobSearch: { results, pageInfo: { nextCursor } } } };
}
export async function indeedRequest(app: ApplicationStack, timeout?: number) {
  const call = await app.external.next(timeout ? { timeout } : undefined);
  expect(call.path).toBe("/jobstreaming/indeed");
  const query = String(call.body["query"]);
  expect(query).toContain('what: "Synthetic Reliability Engineer"');
  expect(query).toContain('where: "Madrid"');
  expect(query).toContain('keys: ["DSQF7"]');
  expect(query).not.toContain('field: "dateOnIndeed"');
  return call;
}
