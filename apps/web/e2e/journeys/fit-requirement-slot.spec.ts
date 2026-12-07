import type { APIRequestContext } from "@playwright/test";
import { action, completed, expect, json, modelCall, test, type ApplicationStack } from "../harness/fixtures.js";
import { createBaseline } from "./core-data.js";
import type { FitState } from "./fit-data.js";
import { qualificationBatchDecision, qualificationBindings, qualificationKey } from "./qualification-data.js";
import { acceptReuseRequirements, captureReusePosting } from "./reuse-data.js";

async function seed(api: APIRequestContext, app: ApplicationStack, count: number) {
  const { library } = await createBaseline(api);
  const demands = Array.from({ length: count }, (_, index) => ({
    localId: `demand-${index + 1}`,
    text: index === 0 ? "Implement durable workflow recovery." : `Audit the written release checklist for subsystem ${index}.`,
  }));
  const job = await captureReusePosting(api, "qualification-slot", demands.map(({ text }) => text).join("\n"));
  const { snapshot } = await acceptReuseRequirements(api, app, job, demands,
    Object.fromEntries(demands.map(({ localId }) => [localId, { verdict: "new" as const }])));
  const recoveryId = snapshot.requirements.find((row) => row.local_id === demands[0]!.localId)!.requirement_id;
  return { job, recoveryId, achievement: library.roles[0]!.achievements[0]! };
}

test("new direct Fit binds all 27 demand slots without echoing identity hashes", async ({ api, app }) => {
  const { job, recoveryId, achievement } = await seed(api, app, 27);
  const run = await action(api, "fit.assess", {
    job_id: job.job_id, expected_revision: 0, prepare_wording: false, prepare_coverage: false,
  });
  const call = await modelCall(app, "fit.qualification-batch");
  const offered = qualificationBindings(call);
  expect(offered.map((row) => row.requirement_index)).toEqual(Array.from({ length: 27 }, (_, index) => index + 1));
  expect(offered.every((row) => /^[\da-f]{64}$/.test(row.demand_fingerprint ?? ""))).toBe(true);
  const schema = call.body["response_schema"] as { properties: { requirements: { minItems: number; maxItems: number } } };
  expect(schema.properties.requirements).toMatchObject({ minItems: 27, maxItems: 27 });
  const response = qualificationBatchDecision(call, (binding) => binding.requirement_id === recoveryId
    ? { achievementIds: [achievement.achievement_id], evidenceSourceIds: [`evidence:${achievement.source_refs[0]!.source_id}`] }
    : { kind: "missing" });
  for (const row of response.requirements) {
    expect(row).not.toHaveProperty("demand_fingerprint");
    expect(row).not.toHaveProperty("requirement_id");
    expect(row).not.toHaveProperty("requirement_revision");
  }
  // A genuinely complete reordering binds the same exact rows and citations.
  response.requirements.reverse();
  call.reply(response);
  await completed(api, run.runId);
  const fit = await json<FitState>(api, "get", `/v1/jobs/${job.job_id}/fit`);
  expect(fit.current).toBe(true);
  const rows = fit.score.assessments as (typeof fit.score.assessments[number] & {
    demand_fingerprint: string; requirement_revision: string;
  })[];
  expect(rows.map(qualificationKey).sort()).toEqual(offered.map(qualificationKey).sort());
  const receipts = await app.fitProviderReceipts();
  expect(receipts).toHaveLength(1);
  expect(receipts[0]).toMatchObject({ status: "succeeded" });
  expect([...new Set(rows.map((row) => row.provenance.receipt_id))]).toEqual([receipts[0]!.receiptId]);
});

for (const fault of ["duplicate slot", "cross-slot citation"] as const) {
  test(`direct Fit refuses a ${fault} with no partial score or replay`, async ({ api, app }) => {
    const { job } = await seed(api, app, 2);
    const pending = api.post(`/v1/jobs/${job.job_id}/fit/assess`, {
      data: { expected_revision: 0, prepare_wording: false, prepare_coverage: false },
    });
    const call = await modelCall(app, "fit.qualification-batch");
    const response = qualificationBatchDecision(call, () => ({ kind: "missing" }));
    expect(qualificationBindings(call).map((row) => row.requirement_index)).toEqual([1, 2]);
    if (fault === "duplicate slot") Object.assign(response.requirements[1]!, { requirement_index: 1 });
    else response.requirements[1]!.requirement_citations = structuredClone(response.requirements[0]!.requirement_citations);
    call.reply(response);
    const rejected = await pending;
    expect(rejected.status()).toBe(422);
    expect(await rejected.json()).toMatchObject({ error: {
      code: fault === "duplicate slot" ? "fit_qualification_partition_invalid" : "fit_foreign_source_id",
    } });
    expect(await json(api, "get", `/v1/jobs/${job.job_id}/fit`)).toMatchObject({ score: null });
    expect(await app.fitProviderReceipts()).toEqual([expect.objectContaining({ status: "succeeded" })]);
    expect(app.external.calls.filter((event) => event.body["operation"] === "fit.qualification-batch")).toHaveLength(1);
  });
}
