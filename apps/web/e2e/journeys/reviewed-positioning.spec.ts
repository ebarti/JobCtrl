import { action, completed, expect, json, modelCall, terminal, test } from "../harness/fixtures.js";
import { baseline, createBaseline, createPosting } from "./core-data.js";

type Source = { source_id: string; revision: number; text: string; kind: string };
type Draft = {
  draft_id: string; status: string; content_hash: string; text: string; stale_reason: string | null;
  generation: { receipt_id: string; model: string; lane: string };
  verification: { receipt_id: string; lane: string };
  decision: { choice: string; content_hash: string };
};

test("reviewed positioning binds every copied claim to selected evidence and preserves accepted history on refusal and source changes", async ({ api, app }) => {
  test.setTimeout(150_000);
  const metricSource = "Measured a −12.5% change in queue latency.";
  const authored = structuredClone(baseline);
  authored.resume.experience_entries[0]!.bullets.push(metricSource);
  const { profile } = await createBaseline(api, authored);
  const posting = await createPosting(api);
  const inventory = await json<{ sources: Source[] }>(api, "get", "/v1/profile/sources");
  const source = inventory.sources.find(row => row.kind === "authored_achievement" && row.text === metricSource)!;
  expect(source).toBeTruthy();
  const base = { job_id: posting.job_id, expected_target_revision: posting.revision, expected_profile_revision: profile.profileVersion,
    source_refs: [{ source_id: source.source_id, revision: source.revision }] };
  const path = `/v1/jobs/${posting.job_id}/positioning`;
  const history = async () => (await json<{ drafts: Draft[] }>(api, "get", path)).drafts;
  const start = (format: string, variant = 1) => action(api, "resumes.positioning_generate", { ...base, format, variant });
  const replyDraft = async (text: string) => {
    const draft = await modelCall(app, "resumes.positioning_draft");
    expect(draft.body.sources).toEqual([{ source_id: source.source_id, text: source.text }]);
    expect(draft.body.context).toMatchObject({ target: { job_id: posting.job_id, revision: posting.revision } });
    draft.reply({ claims: [text] });
    const check = await modelCall(app, "resumes.positioning_verify");
    expect(check.body.context).not.toHaveProperty("target");
    expect(check.body.context).toMatchObject({ claims: [text] });
    return check;
  };
  const supported = (text: string) => ({ claims: [{ text, verdict: "supported", reason: "Exact authored achievement.",
    citations: [{ source_id: source.source_id, quote: source.text }] }] });
  for (const format of ["headline", "about", "pitch"]) {
    const generation = await start(format);
    (await replyDraft(source.text)).reply(supported(source.text));
    await completed(api, generation.runId);
  }
  const proposals = await history();
  expect(proposals).toHaveLength(3);
  const [accepted, rejected, pending] = proposals as [Draft, Draft, Draft];
  const endpoint = (draft: Draft, suffix: string) => `/v1/positioning/${draft.draft_id}/${suffix}`;
  expect(accepted.generation).toMatchObject({ receipt_id: expect.any(String), model: expect.any(String), lane: "resumes" });
  expect(accepted.verification.receipt_id).not.toBe(accepted.generation.receipt_id);
  expect((await api.get(endpoint(accepted, "export"))).status()).toBe(409);
  expect((await api.post(endpoint(accepted, "decision"), { data: { decision: "accept", content_hash: "a".repeat(64) } })).status()).toBe(409);
  const review = async (draft: Draft, decision: string) => json<Draft>(api, "post", endpoint(draft, "decision"),
    { decision, content_hash: draft.content_hash });
  expect((await review(accepted, "accept")).decision).toMatchObject({ choice: "accept", content_hash: accepted.content_hash });
  expect((await review(rejected, "reject")).status).toBe("rejected");
  expect((await api.get(endpoint(rejected, "export"))).status()).toBe(409);
  const exported = await app.cli(["request", "GET", endpoint(accepted, "export")]);
  expect(exported.exitCode, exported.stderr).toBe(0);
  expect(exported.stdout.trimEnd()).toBe(source.text);
  const calls = app.external.calls.length;
  await completed(api, (await start("headline")).runId);
  expect(app.external.calls).toHaveLength(calls);

  const failed = await start("about", 2);
  const exaggeration = "Directed 80 engineering teams.";
  (await replyDraft(exaggeration)).reply({ claims: [{ text: exaggeration, verdict: "unsupported",
    reason: "Neither ownership, scope nor this metric appears in the supplied evidence.", citations: [] }] });
  expect(await terminal(api, failed.runId)).toMatchObject({ status: "failed", errorCode: "positioning_unsupported_claim" });
  const blocked = (await history()).find(draft => draft.status === "blocked")!;
  expect((await api.post(endpoint(blocked, "decision"), { data: { decision: "accept", content_hash: blocked.content_hash } })).status()).toBe(409);
  expect(await (await api.get(endpoint(accepted, "export"))).text()).toBe(source.text);

  for (const [variant, mode, error] of [
    [2, "foreign", "foreign_source_id"], [3, "quote", "non_verbatim_quote"],
  ] as const) {
    const attempt = await start("headline", variant);
    const checked = await replyDraft(source.text);
    const output = supported(source.text);
    output.claims[0]!.citations = [{ source_id: mode === "foreign" ? posting.job_id : source.source_id,
      quote: mode === "quote" ? "A fabricated excerpt." : source.text }];
    checked.reply(output);
    expect(await terminal(api, attempt.runId)).toMatchObject({ status: "failed", errorCode: error });
  }

  for (const [format, claim, quote] of [
    ["about", "Measured a 2.5% change in queue latency.", "2.5% change in queue latency."],
    ["pitch", "Measured a −12.5 change in queue latency.", metricSource],
  ] as const) {
    const attempt = await start(format, 3);
    const checked = await replyDraft(claim);
    checked.reply({ claims: [{ text: claim, verdict: "supported", reason: "The reviewer accepted the metric.",
      citations: [{ source_id: source.source_id, quote }] }] });
    expect(await terminal(api, attempt.runId)).toMatchObject({ status: "failed", errorCode: "positioning_metric_unbound" });
    expect(await (await api.get(endpoint(accepted, "export"))).text()).toBe(metricSource);
  }

  const outdated = await start("pitch", 2);
  const verifier = await replyDraft(source.text);
  const edited = structuredClone(profile.profile);
  const selectedRole = edited.resume.experience_entries.find(role => role.bullets.includes(source.text))!;
  selectedRole.bullets[selectedRole.bullets.indexOf(source.text)] += " This record has changed.";
  await json(api, "patch", "/v1/profile", { expectedProfileVersion: profile.profileVersion, profile: edited });
  verifier.reply(supported(source.text));
  expect(await terminal(api, outdated.runId)).toMatchObject({ status: "failed", errorCode: "positioning_profile_changed" });
  const after = await history();
  expect(after).toHaveLength(4);
  expect(after.find(row => row.draft_id === accepted.draft_id)).toMatchObject({ status: "accepted", text: source.text, stale_reason: "positioning_profile_changed" });
  expect((await api.get(endpoint(accepted, "export"))).status()).toBe(409);
  expect((await api.post(endpoint(pending, "decision"), { data: { decision: "accept", content_hash: pending.content_hash } })).status()).toBe(409);
  expect(await json(api, "get", "/v1/resumes")).toMatchObject({ resumes: [] });
});
