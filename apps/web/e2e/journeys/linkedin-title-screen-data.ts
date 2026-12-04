import { expect, type ApplicationStack, type ExternalCall } from "../harness/fixtures.js";
import { modelSources } from "./requirements-data.js";

type Verdict = "match" | "mismatch" | "ambiguous";
type TitleItem = { item_id: string; title_source_id: string };

export function nextTitleBatch(app: ApplicationStack) {
  return app.external.next({ match: call => call.body?.["operation"] === "discovery.title_screen" });
}

export function offeredTitles(call: ExternalCall) {
  expect(call.body).toMatchObject({ operation: "discovery.title_screen", prompt_version: "linkedin-title-screen-v1", lane: "discovery" });
  const { items, target_source_ids } = call.body["context"] as { items: TitleItem[]; target_source_ids: string[] };
  const sources = modelSources(call);
  expect(target_source_ids).toContain("target:roles");
  expect(target_source_ids.every(id => ["target:roles", "target:tracks", "target:seniority", "target:functions", "target:specializations"].includes(id))).toBe(true);
  expect(sources.map(source => source.source_id).sort()).toEqual([...target_source_ids, ...items.map(item => item.title_source_id)].sort());
  return items.map(item => {
    expect(item.title_source_id).toBe("title:" + item.item_id);
    return { ...item, title: sources.find(source => source.source_id === item.title_source_id)!.text };
  });
}

export function titleResponse(call: ExternalCall, choices: Verdict | ReadonlyMap<string, Verdict>) {
  return { decisions: offeredTitles(call).map(({ item_id, title_source_id, title }) => {
    const verdict = typeof choices === "string" ? choices : choices.get(title);
    expect(verdict, "A controlled decision was provided for " + title).toBeDefined();
    return { item_id, verdict, citations: [{ source_id: title_source_id }, { source_id: "target:roles" }],
      rationale: "Source-bound decision for the offered synthetic title." };
  }) };
}

export async function serveTitleBatch(app: ApplicationStack, decision: Verdict) {
  const call = await nextTitleBatch(app);
  call.reply(titleResponse(call, decision));
}
