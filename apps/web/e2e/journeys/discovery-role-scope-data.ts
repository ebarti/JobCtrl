import type { APIRequestContext } from "@playwright/test";
import { expect, json, modelCall, type ApplicationStack, type ExternalCall } from "../harness/fixtures.js";
import { citeSources, modelSources } from "./requirements-data.js";
import { reusableModelCatalog } from "./reuse-data.js";

export async function changeRoleReviewEffort(api: APIRequestContext, app: ApplicationStack) {
  reusableModelCatalog(app);
  const settings = await json<{ revision: number; providerModels: { codex: string }; codexReasoningEfforts: Record<string, string> }>(api, "get", "/v1/settings");
  const model = settings.providerModels.codex;
  const effort = settings.codexReasoningEfforts[model] === "low" ? "high" : "low";
  await json(api, "patch", "/v1/settings", { expectedRevision: settings.revision, codexReasoningEfforts: { [model]: effort } });
}

/** The external provider makes an explicit choice over the offered synthetic sources. */
export type InvalidRoleTarget = "missing_field" | "unknown_verdict" | "foreign_source" | "extra_field" | "authored_quote" | "title_only";
export const roleEvidenceSuffix = "-source-passages-v1";

export function roleTargetStream(app: ApplicationStack): ApplicationStack {
  return { ...app, external: { ...app.external, next: (options) => app.external.next({
    ...options, match: (call) => call.path === "/model" && call.body["operation"] === "discovery.role_target_match",
  }) } };
}

export async function serveRoleTarget(app: ApplicationStack, verdict: "match" | "mismatch" | "unknown", invalid?: InvalidRoleTarget) {
  const call = await modelCall(app, "discovery.role_target_match");
  replyRoleTarget(call, verdict, invalid);
}

type WorkLocation = "local_match" | "remote_match" | "mismatch" | "unknown";

export function roleSourceSelections(call: ExternalCall, sourceIds: string[]): { source_id: string; quote?: string }[] {
  if (!String(call.body["prompt_version"]).endsWith(roleEvidenceSuffix)) return citeSources(call, sourceIds);
  const offered = modelSources(call);
  return sourceIds.map(id => {
    const source = offered.find(row => row.source_id === id || row.source_id.startsWith(id + ":passage-"));
    expect(source, `Offered evidence for ${id}`).toBeDefined();
    return { source_id: source!.source_id };
  });
}

export function replyRoleTarget(call: ExternalCall, verdict: "match" | "mismatch" | "unknown", invalid?: InvalidRoleTarget,
  location: WorkLocation = verdict === "match" ? "remote_match" : "unknown", remotePassage = "posting:description") {
  expect(call.path).toBe("/model");
  expect(call.body["operation"]).toBe("discovery.role_target_match");
  expect(call.body["lane"]).toBe("discovery");
  const sourceIds = modelSources(call).map((source) => source.source_id.replace(/:passage-\d+$/u, ""));
  expect(sourceIds).toEqual(expect.arrayContaining(["target:roles", "posting:title"]));
  expect(sourceIds.every((id) => ["target:roles", "target:tracks", "target:seniority", "target:functions", "target:specializations", "target:work_locations", "posting:title", "posting:location", "posting:description"].includes(id))).toBe(true);
  const citations = roleSourceSelections(call, ["target:roles", "posting:description"]);
  if (invalid === "authored_quote") citations[1] = { ...citations[1]!, quote: "A sentence outside the offered description." };
  if (invalid === "foreign_source") citations[1] = { ...citations[1]!, source_id: "another-posting:description" };
  if (invalid === "title_only") citations[1] = roleSourceSelections(call, ["posting:title"])[0]!;
  const decision: Record<string, unknown> = { verdict, citations, rationale: "Explicit source-bound choice for this synthetic role review." };
  if (sourceIds.includes("target:work_locations")) {
    decision["work_location"] = location;
    decision["work_location_citations"] = location === "remote_match" || location === "local_match"
      ? roleSourceSelections(call, ["target:work_locations", location === "local_match" ? "posting:location" : remotePassage])
      : [];
  }
  if (invalid === "missing_field") delete decision["rationale"];
  if (invalid === "unknown_verdict") decision["verdict"] = "outside-the-contract";
  if (invalid === "extra_field") decision["additional_decision"] = true;
  call.reply(decision);
}

export function replyExplicitWorkLocation(call: ExternalCall, work_location: WorkLocation, sourceIds: string[] = []) {
  expect(call.body["prompt_version"]).toBe("explicit-work-location-v1" + roleEvidenceSuffix);
  expect(call.body["lane"]).toBe("discovery");
  expect(modelSources(call).some((source) => source.source_id === "target:roles")).toBe(false);
  call.reply({ work_location, work_location_citations: roleSourceSelections(call, sourceIds),
    rationale: "Explicit source-bound choice for this synthetic work-location review." });
}

export async function serveExplicitRemoteMatch(app: ApplicationStack, count = 1, savedScope = false) {
  for (let index = 0; index < count; index++) {
    const call = await modelCall(roleTargetStream(app), "discovery.role_target_match");
    const sourceIds = ["target:work_locations:1", "posting:description"];
    if (savedScope) sourceIds.push("target:saved_work_locations:1");
    replyExplicitWorkLocation(call, "remote_match", sourceIds);
  }
}
