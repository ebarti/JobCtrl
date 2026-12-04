import type { APIRequestContext } from "@playwright/test";
import { action, expect, json, modelCall, terminal, test, type ApplicationStack, type ExternalCall } from "../harness/fixtures.js";
import { createBaseline, current, type Resume } from "./core-data.js";
import { acceptReuseRequirements, captureReusePosting, reusableModelCatalog } from "./reuse-data.js";

const operation = "resumes.select_achievements";

function answer(call: ExternalCall) {
  const sources = call.body.sources as { source_id: string; text: string }[];
  const context = call.body.context as {
    requirements: { requirement_id: string; source_id: string }[];
    achievements: { achievement_id: string; wordings: { variant_id: string; source_id: string }[] }[];
  };
  const achievement = context.achievements[0]!;
  const wording = achievement.wordings[0]!;
  const quote = (key: string) => sources.find(source => source.source_id === key)!.text;
  return { decisions: context.requirements.map(req => ({ requirement_id: req.requirement_id,
    requirement_quote: quote(req.source_id), evidence: [{ achievement_id: achievement.achievement_id,
      variant_id: wording.variant_id, quote: quote(wording.source_id) }] })) };
}

async function setupJob(api: APIRequestContext, app: ApplicationStack, slug: string, text: string, equivalent?: string) {
  const job = await captureReusePosting(api, slug, text);
  const { snapshot } = await acceptReuseRequirements(api, app, job, [{ localId: "skill", text }], {
    skill: equivalent ? { verdict: "equivalent", requirementId: equivalent } : { verdict: "new" },
  }, equivalent ? { extract: false, match: false } : {});
  return { id: job.job_id, revision: job.revision, requirement: snapshot.requirements[0]!.requirement_id };
}

function compose(api: APIRequestContext, jobId: string, revision: number, owner: string) {
  return api.post("/v1/resumes", { data: {
    job_id: jobId, mode: "tailored", expected_profile_revision: revision, operation_id: owner,
  } });
}

test("independent resume selections wait for a busy lane and equivalent jobs reuse a decision", async ({ api, app }) => {
  const { profile } = await createBaseline(api);
  const firstText = "Document recovery procedures for production services.";
  const first = await setupJob(api, app, "selection-recovery", firstText);
  const second = await setupJob(api, app, "selection-import", "Build automated integration tooling.");
  const changing = await setupJob(api, app, "selection-updated", "Review database migrations.");
  const twin = await setupJob(api, app, "selection-recovery-peer", firstText, first.requirement);
  const settings = await json<{ revision: number }>(api, "get", "/v1/settings");
  await json(api, "patch", "/v1/settings", { expectedRevision: settings.revision, dailyBudgetUsd: 0, laneConcurrency: { resumes: 1 } });

  const firstRequest = compose(api, first.id, profile.profileVersion, "compose-first");
  const held = await modelCall(app, operation);
  const secondAction = await action(api, "resumes.compose", {
    job_id: second.id, mode: "tailored", expected_profile_revision: profile.profileVersion,
  });
  const actionPath = "/v1/action-runs/" + secondAction.runId;
  await expect.poll(async () => (await json<{ status: string }>(api, "get", actionPath)).status).toBe("running");

  // A second waiting action may be cancelled while the first call still owns the slot.
  const cancelled = await action(api, "resumes.compose", {
    job_id: twin.id, mode: "tailored", expected_profile_revision: profile.profileVersion,
  });
  await expect.poll(async () => (await json<{ status: string }>(api, "get", "/v1/action-runs/" + cancelled.runId)).status).toBe("running");
  await json(api, "post", "/v1/action-runs/" + cancelled.runId + "/cancel", {});
  expect(await terminal(api, cancelled.runId)).toMatchObject({ status: "cancelled" });
  const outOfDate = await action(api, "resumes.compose", {
    job_id: changing.id, mode: "tailored", expected_profile_revision: profile.profileVersion,
  });
  await expect.poll(async () => (await json<{ status: string }>(api, "get", "/v1/action-runs/" + outOfDate.runId)).status).toBe("running");
  await json(api, "patch", "/v1/jobs/" + changing.id, {
    expectedRevision: changing.revision, description: "Design a monthly financial forecast.",
  });
  const stale = await terminal(api, outOfDate.runId);
  expect(stale.status).toBe("failed");
  expect(["revision_conflict", "requirements_source_changed"]).toContain(stale.errorCode);
  expect(app.external.calls.filter(row => row.body.operation === operation)).toHaveLength(1);
  held.reply(answer(held));
  const firstResponse = await firstRequest;
  expect(firstResponse.status(), await firstResponse.text()).toBe(201);
  const later = await modelCall(app, operation);
  later.reply(answer(later));
  expect(await terminal(api, secondAction.runId)).toMatchObject({ status: "succeeded" });
  const twinResponse = await compose(api, twin.id, profile.profileVersion, "compose-peer");
  expect(twinResponse.status(), await twinResponse.text()).toBe(201);
  const firstSelection = current((await firstResponse.json() as { resume: Resume }).resume).achievement_selection!;
  const twinSelection = current((await twinResponse.json() as { resume: Resume }).resume).achievement_selection!;
  expect(twinSelection.provenance).toEqual(firstSelection.provenance);
  expect(twinSelection.provenance).toMatchObject({ receipt_id: expect.any(String) });
  expect(app.external.calls.filter(row => row.body.operation === operation)).toHaveLength(2);
});

for (const fault of ["invalid decision", "schema failure", "uncertain provider result"] as const) {
  test("replaying a resume selection with an earlier " + fault + " cannot charge twice", async ({ api, app }) => {
    reusableModelCatalog(app);
    const { profile } = await createBaseline(api);
    const job = await setupJob(api, app, "selection-replay", "Document reliable service recovery.");
    const start = (owner: string) => compose(api, job.id, profile.profileVersion, owner);
    const pending = start("same-command");
    const paid = await modelCall(app, operation);
    if (fault === "uncertain provider result") paid.respond({ error: "synthetic_transport_lost" }, 503);
    else if (fault === "schema failure") paid.reply({ decisions: "invalid" });
    else paid.reply({ decisions: [] });
    const first = await pending;
    const failure = await first.json();
    expect(first.ok()).toBe(false);
    const replay = await start("same-command");
    expect((await replay.json()).error).toMatchObject({ code:
      fault === "uncertain provider result" ? "model_operation_unsettled" : failure.error.code });
    const settings = await json<{ revision: number; providerModels: { codex: string }; codexReasoningEfforts: Record<string, string> }>(
      api, "get", "/v1/settings");
    const model = settings.providerModels.codex;
    await json(api, "patch", "/v1/settings", { expectedRevision: settings.revision,
      codexReasoningEfforts: { [model]: settings.codexReasoningEfforts[model] === "low" ? "high" : "low" } });
    const changed = await start("same-command");
    expect(changed.ok()).toBe(false);
    expect((await changed.json()).error).toMatchObject({ code: fault === "uncertain provider result" ? "model_operation_unsettled" :
      fault === "schema failure" ? failure.error.code : "model_operation_changed" });
    if (fault === "uncertain provider result") {
      const fresh = await start("new-command");
      expect((await fresh.json()).error).toMatchObject({ code: "model_shared_publication_pending",
        details: { receiptId: failure.error.details.receiptId } });
    }
    expect(app.external.calls.filter(row => row.body.operation === operation)).toHaveLength(1);
  });
}
