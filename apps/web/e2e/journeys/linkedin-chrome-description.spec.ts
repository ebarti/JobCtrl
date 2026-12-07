import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { signedInPostingHeader, withPackagedChrome, withPackagedChromePostingReader } from "./linkedin-chrome-browser.js";

const postingUrl = "https://www.linkedin.com/jobs/view/917611";
const title = "Synthetic Reliability Engineer";
const company = "Synthetic Board Company";
const documentTitle = `${title} | ${company} | LinkedIn`;
const description = "Maintain the production runbook.";
const requirement = "Review workflow recovery drills.";

test("the packaged Chrome reader captures only the visible exact posting description", async ({ playwright }, testInfo) => {
  await withPackagedChromePostingReader(playwright.chromium, testInfo, async read => {
    const inspect = (markup: string, options: Partial<Parameters<typeof read>[0]> = {}) =>
      read({ markup, url: postingUrl, jobId: "917611", documentTitle, ...options });

      const about = `<div><div><h2>About the job</h2></div><div>
        <p>${description}</p><p hidden>Hidden unrelated content.</p>
        <h3>Responsibilities</h3><ul><li>${requirement}</li></ul></div><p>Unrelated sibling.</p></div>`;
      const header = signedInPostingHeader(title, company);
      const signedIn = `<main>${header}
        <div>${about}<div><h2>More jobs</h2><p>Unrelated recommendation.</p></div></div></main>
        <aside><h2>About the job</h2><p>Unrelated side panel.</p></aside>`;
      const signedInReport = await inspect(signedIn);
      expect(signedInReport).toEqual({ outcome: "captured", capturedUrl: postingUrl,
        description: expect.stringContaining(description), postingText: expect.stringContaining(`${title}\n${company}\n\n${description}`) });
      expect(JSON.stringify(signedInReport)).toContain(requirement);
      expect(JSON.stringify(signedInReport)).not.toMatch(/unrelated|recommendation/i);
      const detailOnly = { outcome: "captured", capturedUrl: postingUrl, description: expect.stringContaining(description) };
      expect(await inspect(signedIn, { documentTitle: "Unrelated Role | Synthetic Board Company | LinkedIn" })).toEqual(detailOnly);
      expect(await inspect(signedIn.replace(header, ""))).toEqual(detailOnly);
      expect(await inspect(signedIn.replace(header, header + header))).toEqual(detailOnly);
      const otherJob = signedInPostingHeader(title, company, `<a href="/jobs/view/917612">${title}</a>`);
      expect(await inspect(signedIn.replace(header, otherJob))).toEqual(detailOnly);
      const exactJob = signedInPostingHeader(title, company, `<a href="${postingUrl}">${title}</a>`);
      expect(await inspect(signedIn.replace(header, exactJob))).toEqual(signedInReport);
      expect(await inspect(signedIn.replace(header, "").replace(description, `<strong>${title}</strong><br>${description}`)))
        .toEqual({ outcome: "captured", capturedUrl: postingUrl, description: expect.stringContaining(description) });
      for (const hidden of ['inert', 'aria-hidden="true"', 'style="opacity: 0"', 'aria-hidden="true" style="display: contents"']) {
        expect(await inspect(signedIn.replace(description, `${description}<span ${hidden}>Concealed text.</span>`)))
          .toEqual({ outcome: "loading", reason: "description_not_ready", stage: "content_excluded" });
      }

      const guest = `<main class="core-rail"><header class="top-card-layout"><h1 class="top-card-layout__title">${title}</h1></header>
        <section class="description__text"><div class="show-more-less-html__markup"><p>${description}</p></div></section></main>`;
      expect(await inspect(guest)).toEqual({ outcome: "captured", capturedUrl: postingUrl, description,
        postingText: `${title}\n\n${description}` });

      expect(await inspect(signedIn, { status: 429 })).toEqual({ outcome: "rate_limited" });
      expect(await inspect(signedIn, { status: 403 })).toEqual({ outcome: "unavailable" });
      expect(await inspect(signedIn, { url: "https://www.linkedin.com/login" })).toEqual({ outcome: "unavailable" });
      expect(await inspect(signedIn, { jobId: "917612" })).toEqual({ outcome: "unavailable" });
      expect(await inspect(signedIn, { url: postingUrl.replace("917611", "917612"), historyUrl: postingUrl }))
        .toEqual({ outcome: "unavailable" });
      expect(await inspect(`${signedIn}<div role="dialog" aria-modal="true">Sign in to continue</div>`))
        .toEqual({ outcome: "loading", reason: "modal_open" });
      const competing = `<main><h1>${title}</h1>${about}<section><h2>About the job</h2><p>Competing description.</p></section></main>`;
      expect(await inspect(competing)).toEqual({ outcome: "loading", reason: "description_not_ready", stage: "sections_conflict" });
      const unbounded = `<main><h1>${title}</h1><h2>About the job</h2><p>Loose text without a description boundary.</p></main>`;
      expect(await inspect(unbounded)).toEqual({ outcome: "loading", reason: "description_not_ready", stage: "boundary_unrecognized" });
      const untrustedSibling = about.replace("<h3>Responsibilities</h3>", "<h2>Other jobs</h2>");
      expect(await inspect(`<main><h1>${title}</h1>${untrustedSibling}</main>`)).toEqual({ outcome: "loading", reason: "description_not_ready", stage: "boundary_unrecognized" });
      const noDescription = `<main><div><div><h2>About the job</h2></div><div><a href="/jobs/view/917612">More jobs</a></div></div></main>`;
      expect(await inspect(noDescription)).toEqual({ outcome: "loading", reason: "description_not_ready", stage: "visible_prose_missing" });
      const loginForm = `<main><div><div><h2>About the job</h2></div><div><p>Sign in to continue</p>
        <form><label>Password <input type="password"></label></form></div></div></main>`;
      expect(await inspect(loginForm)).toEqual({ outcome: "loading", reason: "description_not_ready", stage: "content_excluded" });
  });
});

test("the packaged Chrome reader skips hidden and empty descriptions and requires agreement on visible text", async ({ playwright }, testInfo) => {
  await withPackagedChromePostingReader(playwright.chromium, testInfo, async read => {
    const inspect = (markup: string) => read({ url: postingUrl, jobId: "917611", documentTitle,
      markup: `<main class="core-rail"><header class="top-card-layout"><h1 class="top-card-layout__title">${title}</h1></header>
        ${markup}</main>` });
    const guest = `<section class="description__text"><div class="show-more-less-html__markup"><p>${description}</p></div></section>`;
    const captured = { outcome: "captured", capturedUrl: postingUrl, description, postingText: `${title}\n\n${description}` };
    const stale = '<div hidden class="jobs-description__content"><div class="jobs-box__html-content">Stale description.</div></div>';
    const emptyGuest = '<section class="description__text"><div class="show-more-less-html__markup"> </div></section>';
    expect(await inspect("")).toEqual({ outcome: "loading", reason: "description_not_ready", stage: "section_missing" });
    expect(await inspect(emptyGuest)).toEqual({ outcome: "loading", reason: "description_not_ready", stage: "visible_prose_missing" });
    expect(await inspect(stale + guest)).toEqual(captured);
    expect(await inspect(emptyGuest + guest)).toEqual(captured);
    expect(await inspect(guest + guest)).toEqual(captured);
    const otherPane = `<section class="core-rail"><header class="top-card-layout">
      <h1 class="top-card-layout__title">Another title</h1></header>${guest}</section>`;
    expect(await inspect(guest + otherPane)).toEqual({ outcome: "captured", capturedUrl: postingUrl, description });
    expect(await inspect(guest + guest.replace(description, "Conflicting description.")))
      .toEqual({ outcome: "loading", reason: "description_not_ready", stage: "sections_conflict" });
    expect(await inspect(guest + `<aside>${guest.replace(description, "Recommendation.")}</aside>`)).toEqual(captured);
    expect(await inspect(stale + guest.replace(description, '<form><input type="password"></form>Sign in to continue')))
      .toEqual({ outcome: "loading", reason: "description_not_ready", stage: "content_excluded" });
  });
});

test("the packaged Chrome worker reports why authorized navigation ended", async ({ playwright }, testInfo) => {
  const origin = "http://127.0.0.1:8766";
  const token = "synthetic-pairing-token-" + randomUUID();
  const databaseInstanceId = "a".repeat(64);
  const observedProtocols: (string | null)[] = [];
  const completions: { outcome: unknown; reason: string | null; stage: string | null; bodyHasDiagnostics: boolean }[] = [];
  let task: { taskId: string; leaseId: string; url: string; expiresAt: string } | null = null;
  let negotiate = true;
  await withPackagedChrome(playwright.chromium, testInfo, async (browser, worker) => {
    const popup = await browser.newPage();
    await popup.goto(`chrome-extension://${new URL(worker.url()).hostname}/popup.html`);
    const cases = [
      { status: 0, outcome: "unavailable", reason: "no_content_script_reply", negotiate: true },
      { status: 200, outcome: "unavailable", reason: "description_not_ready", negotiate: true },
      { status: 403, outcome: "unavailable", reason: "reader_unavailable", negotiate: true },
      { status: 429, outcome: "rate_limited", reason: null, negotiate: true },
      { status: 200, outcome: "unavailable", reason: null, negotiate: false },
    ];
    for (const [index, fixture] of cases.entries()) {
      negotiate = fixture.negotiate;
      task = { taskId: randomUUID(), leaseId: randomUUID(), url: postingUrl,
        expiresAt: new Date(Date.now() + 60_000).toISOString() };
      await browser.route(postingUrl, route => fixture.status === 0 ? route.abort("failed") : route.fulfill({
        status: fixture.status, contentType: "text/html", body: "<!doctype html><title>Synthetic document</title><p>Placeholder.</p>",
      }), { times: 1 });
      await popup.getByLabel("Local API address").fill(origin);
      await popup.getByLabel("Pairing token").fill(token);
      await popup.getByRole("button", { name: "Save", exact: true }).click();
      await expect.poll(() => completions[index], { timeout: 20_000 })
        .toEqual({ outcome: fixture.outcome, reason: fixture.reason,
          stage: fixture.reason === "description_not_ready" ? "section_missing" : null, bodyHasDiagnostics: false });
    }
    expect(observedProtocols).toEqual(cases.map(() => "posting-capture-v3"));
  }, async (request, response) => {
    const url = new URL(request.url ?? "/", origin);
    if (url.origin !== origin || request.headers.authorization !== `Bearer ${token}`) {
      response.writeHead(403).end();
      return;
    }
    const reply = (value: object) => response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(value));
    if (url.pathname === "/v1/extension/auth/status") {
      reply({ ok: true, authenticated: true, capabilities: ["capture", "posting_capture"] });
    } else if (url.pathname === "/v1/extension/posting-capture/claim") {
      if (task) observedProtocols.push(url.searchParams.get("protocol"));
      reply({ ok: true, databaseInstanceId, task, ...(negotiate ? { protocol: "posting-capture-v3" } : {}) });
      task = null;
    } else if (url.pathname === "/v1/extension/posting-capture/dispatch") {
      reply({ ok: true, authorized: true, dispatchExpiresAt: new Date(Date.now() + 1_000).toISOString() });
    } else if (url.pathname === "/v1/extension/posting-capture/complete") {
      const chunks = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>;
      completions.push({ outcome: body["outcome"], reason: url.searchParams.get("reason"), stage: url.searchParams.get("stage"),
        bodyHasDiagnostics: "reason" in body || "stage" in body });
      reply({ ok: true });
    } else {
      response.writeHead(403).end();
    }
  });
});
