import { test, expect, action, completed, json, modelCall, terminal } from "../harness/fixtures.js";
import { createBaseline } from "./core-data.js";
import { qualificationBatchDecision, qualificationBindings } from "./qualification-data.js";
import { acceptReuseRequirements, captureReusePosting } from "./reuse-data.js";

const title = "ordinary Preparation refuses retry of unsettled initial Fit and allows its unaffected sibling";

test(title, async ({ api, app }) => {
  const settings = await json<{ revision: number }>(api, "get", "/v1/settings");
  // Give the fixture an independent paid lane; the per-job fence remains required.
  await json(api, "patch", "/v1/settings", { expectedRevision: settings.revision, dailyBudgetUsd: 0 });
  const { library } = await createBaseline(api);
  const definitions = [
    { localId: "recovery", text: "Implement durable workflow recovery." },
    { localId: "ownership", text: "Establish review ownership for operational changes." },
  ];
  const first = await captureReusePosting(api, "preparation-custody-recovery", definitions[0]!.text);
  const sibling = await captureReusePosting(api, "preparation-custody-ownership", definitions[1]!.text);
  const { snapshot: earlier } = await acceptReuseRequirements(api, app, first, [definitions[0]!], { recovery: { verdict: "new" } });
  const { snapshot: other } = await acceptReuseRequirements(api, app, sibling, [definitions[1]!], { ownership: { verdict: "new" } });
  const parent = await action(api, "preparation.run", {
    recipe: "score", scope: "selected", job_ids: [first.job_id, sibling.job_id], resume_mode: "baseline",
  });
  const awaitingProvider = await modelCall(app, "fit.qualification-batch");
  expect(qualificationBindings(awaitingProvider).map((row) => row.requirement_id)).toEqual([earlier.requirements[0]!.requirement_id]);
  expect(await json(api, "post", `/v1/action-runs/${parent.runId}/cancel`, {})).toMatchObject({ cancellationRequested: true });
  expect(await terminal(api, parent.runId)).toMatchObject({ status: "cancelled" });
  await expect.poll(() => awaitingProvider.closed).toBe(true);
  const paid = await app.fitProviderReceipts();
  expect(paid).toMatchObject([{ status: "uncertain", costUsd: null }]);
  const calls = app.external.calls.length;
  const retries = () => json(api, "get", "/v1/action-runs?action=preparation.retry");
  const before = await retries();

  const refused = await api.post("/v1/actions/preparation.retry", { data: { run_id: parent.runId, job_ids: [first.job_id] } });
  expect(refused.status(), await refused.text()).toBe(409);
  expect(await refused.json()).toMatchObject({ error: { code: "model_operation_unsettled" } });
  expect(await retries()).toEqual(before);
  expect(await app.fitProviderReceipts()).toEqual(paid);
  expect(await json(api, "get", `/v1/jobs/${first.job_id}/requirements`)).toEqual(earlier);
  expect(await json(api, "get", `/v1/jobs/${first.job_id}/fit`)).toMatchObject({ score: null });
  expect(app.external.calls).toHaveLength(calls);

  const allowed = await action(api, "preparation.retry", { run_id: parent.runId, job_ids: [sibling.job_id] });
  const siblingCall = await modelCall(app, "fit.qualification-batch");
  expect(qualificationBindings(siblingCall).map((row) => row.requirement_id)).toEqual([other.requirements[0]!.requirement_id]);
  const achievement = library.roles[0]!.achievements[0]!;
  siblingCall.reply(qualificationBatchDecision(siblingCall, () => ({
    achievementIds: [achievement.achievement_id], evidenceSourceIds: [`evidence:${achievement.source_refs[0]!.source_id}`],
  })));
  await completed(api, allowed.runId);
  expect(await json(api, "get", `/v1/preparation/runs/${allowed.runId}`)).toMatchObject({ parentRunId: parent.runId, jobIds: [sibling.job_id] });
  expect(await json(api, "get", `/v1/jobs/${sibling.job_id}/fit`)).toMatchObject({ current: true, score: { score: expect.any(Number) } });
  expect(await json(api, "get", `/v1/jobs/${first.job_id}/fit`)).toMatchObject({ score: null });
  expect(await app.fitProviderReceipts()).toEqual(expect.arrayContaining(paid));
  expect(app.external.calls).toHaveLength(calls + 1);
});
