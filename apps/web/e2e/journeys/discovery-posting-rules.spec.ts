import { createHash } from "node:crypto";
import { test, expect, action, completed, json } from "../harness/fixtures.js";
import { indeedRequest, pageOf, posting, settings } from "./discovery-indeed-fixtures.js";
import { replyExplicitWorkLocation, roleTargetStream } from "./discovery-role-scope-data.js";
import { modelSources } from "./requirements-data.js";

test.use({ discoveryTransport: "jobstreaming", features: "profile,jobs,discovery" });

const previewPath = "/v1/discovery/posting-rules/preview";
const acceptPath = "/v1/discovery/posting-rules/accept";
const policy = {
  version: 1,
  rules: [
    { field: "employer", effect: "exclude", literal: "ACMÉ, LLC" },
    { field: "description", effect: "include", literal: "durable services" },
    { field: "description", effect: "exclude", literal: "paid.*" },
  ],
};

test("Discovery reviews literal posting rules before applying a frozen search policy", async ({ api, app, page }, testInfo) => {
  await settings(api, ["indeed"], { hoursOld: 0 });
  const a = await json<{ job_id: string }>(api, "post", "/v1/jobs/capture", {
    url: "https://example.com/jobs/reviewed-employer", title: "Known matching company",
    company: "Acme\u0301, LLC", description: "Maintain Durable\n  SERVICES.",
  });
  const old = await json(api, "get", `/v1/jobs/${a.job_id}`);
  const base = await json<{ revision: number }>(api, "get", "/v1/discovery/settings");
  const rules = { expectedRevision: base.revision, policy };
  const reviewed = await json<{ fingerprint: string; changed: number }>(api, "post", previewPath, rules);
  expect(reviewed.changed).toBe(1);
  expect((await api.patch("/v1/discovery/settings", { data: { expectedRevision: base.revision, postingRulePolicy: policy } })).status()).toBe(409);
  expect((await api.post(acceptPath, { data: { ...rules, previewFingerprint: "a".repeat(64) } })).status()).toBe(409);
  await json(api, "post", "/v1/jobs/capture", {
    url: "https://example.com/jobs/independent-subsidiary", title: "Known similarly named company",
    company: "Acmé, LLC Markets", description: "Maintain durable services for existing customers.",
  });
  expect((await api.post(acceptPath, { data: { ...rules, previewFingerprint: reviewed.fingerprint } })).status()).toBe(409);
  expect(await json(api, "get", `/v1/jobs/${a.job_id}`)).toEqual(old);

  await json(api, "post", "/v1/jobs/capture", {
    url: "https://example.com/jobs/no-description", title: "Known posting without a description",
    company: "Unknown Duties Company",
  });
  const firstPage = await json<{ fingerprint: string; changed: number; jobs: { title: string }[] }>(api, "post", previewPath, rules);
  const laterPage = await json<{ fingerprint: string; offset: number; jobs: { title: string }[] }>(api, "post", previewPath, { ...rules, offset: 1 });
  expect(firstPage.changed).toBe(2);
  expect(laterPage).toMatchObject({ fingerprint: firstPage.fingerprint, offset: 1, jobs: firstPage.jobs.slice(1) });

  await page.goto("/discovery");
  await page.getByText("Search plans, schedules and source behavior", { exact: true }).click();
  await page.getByText("Posting rules", { exact: true }).click();
  await page.getByRole("textbox", { name: "Exclude employer names" }).fill("ACMÉ, LLC");
  await page.getByRole("textbox", { name: "Include description phrases" }).fill("durable services");
  await page.getByRole("textbox", { name: "Exclude description phrases" }).fill("paid.*");
  await expect(page.getByRole("button", { name: "Accept posting rules" })).toHaveCount(0);
  await page.getByRole("button", { name: "Preview posting rules" }).click();
  const review = page.getByRole("region", { name: "Posting rules preview" });
  await expect(review.getByText("Known matching company", { exact: true })).toBeVisible();
  await expect(review.getByText("Exclude employer: ACMÉ, LLC", { exact: true })).toBeVisible();
  await expect(review.getByText("Known similarly named company", { exact: true })).toBeVisible();
  await expect(review.getByText("Eligible under these rules", { exact: false })).toBeVisible();
  await expect(review.getByText("Missing description", { exact: true })).toBeVisible();
  expect(await json(api, "get", "/v1/discovery/settings")).toMatchObject({ revision: base.revision, settings: { postingRulePolicy: { version: 1, rules: [] } } });
  await testInfo.attach("reviewed-posting-rules", { contentType: "image/png", body: await review.screenshot() });
  await review.getByRole("button", { name: "Accept posting rules" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Posting rules saved for the next search." })).toBeVisible();
  expect(await json(api, "get", `/v1/jobs/${a.job_id}`)).toEqual(old);

  const search = await action(api, "discovery.search", {
    queries: ["Synthetic Reliability Engineer"], locations: [{ location: "Madrid", remote: true }],
  });
  const call = await indeedRequest(app);
  const next = { expectedRevision: base.revision + 1, policy: { version: 1, rules: [] } };
  const remove = await json<{ fingerprint: string }>(api, "post", previewPath, next);
  await json(api, "post", acceptPath, { ...next, previewFingerprint: remove.fingerprint });
  const row = (key: string, company: string, html: string) => {
    const item = posting(key, Date.now());
    return { job: { ...item.job, employer: { name: company }, description: { html } } };
  };
  call.respond(pageOf([
    row("EmployerExcluded", "Acme\u0301, LLC", "<p>Maintain durable services.</p>"),
    row("SubsidiaryAllowed", "Acmé, LLC Markets", "<p>Maintain durable services. This position is fully remote from anywhere in Spain.</p>"),
    row("MetaLiteralExcluded", "New Company", "<p>Maintain durable services. paid.*</p>"),
    row("MetaLiteralAllowed", "Second Company", "<p>Maintain durable services. paid training in infra_core. This position is fully remote from anywhere in Spain.</p>"),
    row("MissingIncludeMatch", "Third Company", "<p>Operate cloud systems.</p>"),
  ]));
  for (const key of ["SubsidiaryAllowed", "MetaLiteralAllowed"]) {
    const qualification = await roleTargetStream(app).external.next();
    expect(modelSources(qualification)).toContainEqual({ source_id: "posting:title", text: `Synthetic ${key} Engineer` });
    replyExplicitWorkLocation(qualification, "remote_match", ["target:work_locations:1", "posting:description"]);
  }
  const result = (await completed(api, search.runId)).result;
  expect(result).toMatchObject({ status: "completed", newJobs: 2, postings: { excluded: 3 } });
  expect(await json(api, "get", `/v1/jobs/${a.job_id}`)).toEqual(old);
  const checkpoint = await app.discoveryCheckpoint(search.runId);
  // Canonical key order matches the persisted policy digest without exposing rule text in the checkpoint probe.
  const encoded = JSON.stringify({
    rules: policy.rules.map(({ effect, field, literal }) => ({ effect, field, literal })),
    version: policy.version,
  });
  const policyFingerprint = createHash("sha256").update(encoded).digest("hex");
  expect(checkpoint.request.postingRulePolicyFingerprint).toBe(policyFingerprint);
  expect(checkpoint.receipts).toEqual({ accepted: 2, filtered: 3 });
  const decisions = checkpoint.receiptKeys.map(({ postingRuleDecision }) => postingRuleDecision);
  expect(decisions).toEqual(expect.arrayContaining([
    { policyFingerprint, excludedByRules: [1], unmetIncludes: [] },
    { policyFingerprint, excludedByRules: [3], unmetIncludes: [] },
    { policyFingerprint, excludedByRules: [], unmetIncludes: ["description"] },
  ]));
  expect(decisions).toHaveLength(5);
  expect(decisions.every((decision) => decision?.policyFingerprint === policyFingerprint)).toBe(true);
  const providerPreview = await json(api, "post", previewPath, {
    expectedRevision: base.revision + 2,
    policy: { version: 1, rules: [{ field: "description", effect: "exclude", literal: "infra_core" }] },
  });
  expect(providerPreview).toMatchObject({
    changed: 1,
    jobs: [{ title: "Synthetic MetaLiteralAllowed Engineer", excludedByRules: [1], wouldFilter: true }],
  });
  expect(app.external.calls).toHaveLength(3);
});
