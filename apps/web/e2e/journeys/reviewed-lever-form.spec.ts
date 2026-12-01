import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";
import { test, expect, action, completed, json, modelCall } from "../harness/fixtures.js";
import { acceptBaseline, createBaseline, qualifyPosting, type Posting } from "./core-data.js";
import { inspectWithPackagedExtension } from "./reviewed-lever-browser.js";

test.use({ atsRehearsalFixture: true });

type Application = {
  version: number;
  payload: { payloadId: string; payloadSha256: string };
  intent: object | null;
  receipt: object | null;
};

const pageUrl = "https://jobs.lever.co/synthetic-employer/11111111-2222-4333-8444-555555555555/apply";

test("the Lever extension reads only the current approved packet without submitting", async ({ api, app, page, playwright }, testInfo) => {
  const extensionPath = process.env["JOBCTRL_E2E_EXTENSION_DIST"];
  if (extensionPath) test.setTimeout(150_000);
  const { profile, library } = await createBaseline(api);
  const posting = await json<Posting>(api, "post", "/v1/jobs/capture", {
    url: "https://example.com/jobs/reviewed-lever",
    application_url: pageUrl,
    title: "Synthetic Reliability Engineer",
    company: "Synthetic Hiring Company",
    description: "Implement and maintain durable workflow recovery.",
    location: "Remote",
  });
  await qualifyPosting(api, app, posting, library);
  const resume = await acceptBaseline(api, posting.job_id, profile.profileVersion);
  const pdf = await (await api.get(`/v1/resumes/${resume.resume_id}/export?format=pdf&accepted=true`)).body();
  const expectedPdf = { sha256: createHash("sha256").update(pdf).digest("hex"), sizeBytes: pdf.length };

  const pairing = await api.get("/v1/extension/pairing-token", { headers: { "Sec-Fetch-Site": "same-origin" } });
  expect(pairing.status(), await pairing.text()).toBe(200);
  const paired = await pairing.json() as { token: string };
  const extension = await playwright.request.newContext({
    baseURL: app.baseURL,
    extraHTTPHeaders: {
      Origin: "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "Sec-Fetch-Site": "cross-site",
    },
  });
  const path = "/v1/extension/reviewed-form";
  const request = { jobId: posting.job_id, pageUrl };
  const authorized = { Authorization: `Bearer ${paired.token}` };
  try {
    const withoutToken = await extension.post(path, { data: request });
    expect(withoutToken.status()).toBe(403);
    expect(await withoutToken.json()).toMatchObject({ error: { code: "cross_site_request" } });
    const firstPartyWithoutToken = await api.post(path, { data: request });
    expect(firstPartyWithoutToken.status()).toBe(401);
    expect(await firstPartyWithoutToken.json()).toMatchObject({ error: { code: "invalid_extension_capability_token" } });
    const notApproved = await extension.post(path, { data: request, headers: authorized });
    expect(notApproved.status()).toBe(409);
    expect(await notApproved.json()).toMatchObject({ error: { code: "application_current_browser_approval_required" } });

    const { application } = await json<{ application: Application }>(api, "post",
      `/v1/jobs/${posting.job_id}/application/preparation`, {
        expectedVersion: 0,
        idempotencyKey: "prepare-reviewed-lever",
        mode: "browser",
      });
    const admission = await action(api, "applications.rehearse", {
      jobId: posting.job_id, payloadId: application.payload.payloadId,
    });
    const document = await app.external.next({ match: call => call.path === "/ats-document" });
    expect(document.method).toBe("GET");
    expect(document.headers["x-jobctrl-source-url"]).toBe(pageUrl);
    document.raw("<!doctype html><title>Synthetic application</title><form><label>Name <input name='name'></label><label>Resume <input type='file'></label><button>Apply</button></form>");
    const inspection = await modelCall(app, "applications.rehearsal_inspection");
    const pageSource = (inspection.body.sources as { source_id: string; text: string }[]).find(source => source.source_id === "page");
    expect(pageSource?.text).toContain("Synthetic application");
    inspection.reply({
      status: "ready",
      findings: ["The synthetic page has a form."],
      emailCandidate: null,
      rationale: "The captured synthetic document shows the job application form.",
      citations: [{ source_id: "page", quote: "Synthetic application" }],
    });
    const rehearsed = await completed(api, admission.runId);
    expect(rehearsed.result).toMatchObject({ rehearsal: { coverage: "partial" } });
    const endpoint = `/v1/jobs/${posting.job_id}/application`;
    const beforeApproval = (await json<{ application: Application }>(api, "get", endpoint)).application;
    const { decision } = await json<{ decision: { decisionId: string } }>(api, "post", `/v1/jobs/${posting.job_id}/apply-review`, {
      expectedVersion: beforeApproval.version,
      idempotencyKey: "approve-reviewed-lever",
      decision: "approve_submit",
      payloadId: application.payload.payloadId,
      payloadSha256: application.payload.payloadSha256,
      partialOverrideRunId: admission.runId,
    });
    const beforeRead = await json(api, "get", endpoint);
    const read = await extension.post(path, { data: request, headers: authorized });
    expect(read.status(), await read.text()).toBe(200);
    expect(read.headers()["cache-control"]).toContain("no-store");
    expect(await read.json()).toMatchObject({
      ...request, approvalId: decision.decisionId, payloadSha256: application.payload.payloadSha256,
      resume: { pdf: expectedPdf },
    });
    const otherDestination = await extension.post(path, {
      data: { ...request, pageUrl: pageUrl.replace("synthetic-employer", "other-employer") }, headers: authorized,
    });
    expect(otherDestination.status()).toBe(409);
    expect(await otherDestination.json()).toMatchObject({ error: { code: "application_approved_destination_changed" } });
    if (extensionPath) {
      expect(isAbsolute(extensionPath)).toBe(true);
      await inspectWithPackagedExtension({
        chromium: playwright.chromium, api: extension, extensionPath,
        profilePath: testInfo.outputPath("lever-extension-profile"),
        pageUrl, jobId: posting.job_id, token: paired.token, pdf,
      });
    }
    expect(await json(api, "get", endpoint)).toEqual(beforeRead);
    expect(app.external.sends).toHaveLength(0);

    const recordOtherApplication = async (slug: string, title: string) => {
      const other = await json<Posting>(api, "post", "/v1/jobs/capture", {
        url: `https://example.com/jobs/${slug}`, title, company: "Synthetic Hiring Company",
        description: `Maintain the ${slug} service.`, location: "Remote",
      });
      expect(other.job_id).not.toBe(posting.job_id);
      await json(api, "post", `/v1/jobs/${other.job_id}/outcomes`, {
        kind: "applied_confirmation", idempotencyKey: slug,
      });
      return other.job_id;
    };
    const packet = () => extension.post(path, { data: request, headers: authorized });
    const expectRepeatRefusal = async () => {
      const response = await packet();
      expect(response.status()).toBe(409);
      expect(await response.json()).toMatchObject({ error: { code: "application_repeat_check_required" } });
    };
    const otherId = await recordOtherApplication("prior-platform", "Platform Reliability Engineer");
    await expectRepeatRefusal();
    const repeatPath = `/v1/jobs/${posting.job_id}/repeat-application`;
    const assess = await action(api, "applications.repeat_check", { jobId: posting.job_id });
    const judgment = await modelCall(app, "applications.repeat_check");
    judgment.reply({
      status: "same_employer_equivalent_role", matchedJobIds: [otherId], rationale: "Both hiring records concern reliability work for the same employer.",
      citations: [{ source_id: "current", quote: posting.job_id }, { source_id: `application:${otherId}`, quote: otherId }],
    });
    await completed(api, assess.runId);
    const assessment = await json<{ checkId: string; evidenceSha256: string }>(api, "get", repeatPath);
    await json(api, "post", `${repeatPath}/override`, {
      expectedCheckId: assessment.checkId, evidenceSha256: assessment.evidenceSha256,
      reason: "I reviewed the different openings.", idempotencyKey: "lever-repeat-consent",
    });
    expect((await packet()).status()).toBe(200);
    expect(await json(api, "get", repeatPath)).toMatchObject({ override: { usedByRunId: null } });

    const handoff = await action(api, "applications.execute", {
      jobId: posting.job_id, payloadId: application.payload.payloadId, approvalId: decision.decisionId,
    });
    await completed(api, handoff.runId);
    expect((await packet()).status()).toBe(200);
    expect(await json(api, "get", repeatPath)).toMatchObject({ override: { usedByRunId: handoff.runId } });
    await page.goto(`/jobs/${posting.job_id}?jobTab=application`);
    const summary = page.getByRole("region", { name: "Application status and next action" });
    await expect(summary.getByText("Complete and submit the application on the employer’s website.")).toBeVisible();
    await expect(page.getByRole("link", { name: "Open application destination" })).toBeVisible();

    const laterId = await recordOtherApplication("later-infrastructure", "Infrastructure Engineer");
    expect(laterId).not.toBe(otherId);
    await expectRepeatRefusal();
    await page.reload();
    await expect(summary.getByText("Review the repeat-application check before continuing.")).toBeVisible();
    await expect(page.getByRole("link", { name: "Open application destination" })).toHaveCount(0);
    expect(await json(api, "get", endpoint)).toMatchObject({
      application: { status: "manual_required", runId: handoff.runId, intent: null, receipt: null,
        handoffRepeatBlockReason: "application_repeat_check_required" },
    });

    await json(api, "patch", "/v1/profile", {
      expectedProfileVersion: profile.profileVersion,
      profile: { ...profile.profile, personal: { ...profile.profile.personal, city: "Updated Test City" } },
    });
    const stale = await extension.post(path, { data: request, headers: authorized });
    expect(stale.status()).toBe(409);
    expect(await app.external.calls.filter(call => call.path === "/ats-document").length).toBe(1);
    expect(app.external.sends).toHaveLength(0);
  } finally {
    await extension.dispose();
  }
});
