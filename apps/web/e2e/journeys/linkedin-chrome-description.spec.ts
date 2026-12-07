import { createHash, randomUUID } from "node:crypto";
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

test("the packaged Chrome worker expands only the exact posting description and requires new prose", async ({ playwright }, testInfo) => {
  const origin = "http://127.0.0.1:8766";
  const token = `synthetic-pairing-token-${randomUUID()}`;
  const databaseInstanceId = "a".repeat(64);
  const lastLine = "Keep the release checklist current.";
  const fullDescription = [description, requirement, lastLine].join("\n");
  const claimed = { task: null as { taskId: string; leaseId: string; url: string; expiresAt: string } | null };
  const completions: { query: string; body: Record<string, unknown> }[] = [];
  const captured = { outcome: "captured", capturedUrl: postingUrl, description: fullDescription,
    postingText: `${title}\n${company}\n\n${fullDescription}` };
  const fixtures = [
    { name: "painted aria-hidden disclosure reveals clipped prose", status: 200,
      behavior: "unclip", clicked: ["description-more"], query: "", result: captured },
    { name: "concealed prose remains excluded beside the painted disclosure", status: 200,
      behavior: "unclip-with-hidden-prose", clicked: [],
      query: "?reason=description_not_ready&stage=content_excluded", result: { outcome: "unavailable" } },
    { name: "confirmed expansion", status: 200, behavior: "replace", clicked: ["description-more"], query: "", result: captured },
    { name: "control state changes without new prose", status: 200, behavior: "none", clicked: ["description-more"],
      query: "?reason=description_not_ready&stage=visible_prose_missing", result: { outcome: "unavailable" } },
    { name: "HTTP 429", status: 429, behavior: "replace", clicked: [], query: "", result: { outcome: "rate_limited" } },
  ] as const;

  await withPackagedChrome(playwright.chromium, testInfo, async (browser, worker) => {
    const clicked: string[] = [];
    await browser.exposeBinding("noteSyntheticDisclosureClick", (_source, control: string) => { clicked.push(control); });
    const popup = await browser.newPage();
    await popup.goto(`chrome-extension://${new URL(worker.url()).hostname}/popup.html`);
    await popup.getByLabel("Local API address").fill(origin);

    const routePosting = (status: number, behavior: typeof fixtures[number]["behavior"]) => {
      const clip = behavior === "unclip" || behavior === "unclip-with-hidden-prose";
      const wrapper = clip ? ' tabindex="-1" data-testid="expandable-text-box"' : "";
      const disclosure = clip ? 'aria-hidden="true" data-testid="expandable-text-button"' : 'aria-expanded="false"';
      const more = clip ? "<span>more</span>" : "more";
      const concealed = behavior === "unclip-with-hidden-prose" ? '<span aria-hidden="true">Concealed unrelated prose.</span>' : "";
      const prose = `${description}<br>${requirement}<br>${lastLine}`;
      const preview = clip
        ? `<span id="preview" style="display:block;max-height:20px;overflow:hidden">${prose}</span>`
        : `<span id="preview">${description}...</span>`;
      const less = '<button id="description-less" type="button" aria-expanded="true">less</button>';
      const expanded = clip ? `<span id="expanded" hidden>${less}</span>` : `<span id="expanded" hidden>${prose} ${less}</span>`;
      return browser.route(postingUrl, route => route.fulfill({ status, contentType: "text/html", body: `
        <!doctype html><meta charset="utf-8"><title>${documentTitle}</title>
        <main>${signedInPostingHeader(title, company)}
          <div><div></div><div><h2>About the job</h2></div>
            <p><span${wrapper}>${preview}${expanded}${concealed} <button id="description-more" type="button" ${disclosure}>${more}</button></span></p>
          </div>
          <div><h2>Other jobs</h2><p>Unrelated recommendation.</p><button id="unrelated-more" type="button" aria-expanded="false">more</button></div>
        </main>
        <script>
          const more = document.getElementById("description-more");
          const preview = document.getElementById("preview");
          for (const button of document.querySelectorAll("button")) {
            button.addEventListener("click", () => { void window.noteSyntheticDisclosureClick(button.id); });
          }
          more.addEventListener("click", () => {
            more.setAttribute("aria-expanded", "true");
            more.hidden = true;
            if (${JSON.stringify(behavior)} !== "none") setTimeout(() => {
              if (${clip}) {
                preview.style.removeProperty("max-height");
                preview.style.removeProperty("overflow");
              } else {
                preview.hidden = true;
              }
              document.getElementById("expanded").hidden = false;
            }, 150);
          });
        </script>` }), { times: 1 });
    };

    for (const fixture of fixtures) {
      await test.step(fixture.name, async () => {
        clicked.length = 0;
        await routePosting(fixture.status, fixture.behavior);
        await popup.getByLabel("Pairing token").fill(token);
        const taskId = randomUUID();
        const leaseId = randomUUID();
        claimed.task = { taskId, leaseId, url: postingUrl, expiresAt: new Date(Date.now() + 60_000).toISOString() };
        await popup.getByRole("button", { name: "Save", exact: true }).click();
        const completion = () => completions.find(row => row.body["taskId"] === taskId);
        await expect.poll(completion, { timeout: 20_000 }).toBeDefined();
        expect(completion()).toEqual({ query: fixture.query,
          body: { taskId, leaseId, installationId: expect.any(String), ...fixture.result } });
        expect(clicked).toEqual(fixture.clicked);
      });
    }

    await test.step("read-only inspection and explicit opt-in", async () => {
      clicked.length = 0;
      await routePosting(200, "replace");
      const posting = await browser.newPage();
      await posting.goto(postingUrl);
      await posting.bringToFront();
      await expect(posting.locator("#description-more")).toBeVisible();
      const tabId = await worker.evaluate(async () => {
        const { chrome } = globalThis as unknown as {
          chrome: { tabs: { query(options: object): Promise<{ id: number }[]> } };
        };
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        return tab?.id;
      });
      expect(tabId).toBeDefined();
      const inspection = await browser.newPage();
      await inspection.goto(`chrome-extension://${new URL(worker.url()).hostname}/posting-inspection.html#${tabId}/917611`);
      await inspection.getByRole("button", { name: "Watch selected tab" }).click();
      await expect(inspection.getByRole("status")).toHaveText("Result: unavailable (visible_prose_missing).", { timeout: 20_000 });
      expect(clicked).toEqual([]);
      await expect(posting.locator("#description-more")).toBeVisible();
      await expect(posting.locator("#expanded")).toBeHidden();

      await inspection.reload();
      await inspection.getByRole("button", { name: "Read and expand selected posting" }).click();
      await expect(inspection.getByRole("status")).toHaveText("Result: captured.");
      const evidence = JSON.parse(await inspection.getByLabel("Captured evidence").inputValue());
      expect(evidence).toMatchObject({ jobId: "917611", tabId, result: {
        outcome: "captured", capturedUrl: postingUrl,
        descriptionLength: fullDescription.length,
        descriptionSha256: createHash("sha256").update(fullDescription).digest("hex"),
        expansion: { beforeLength: description.length, afterLength: fullDescription.length, clicks: 1 },
      } });
      await expect(posting.locator("#expanded")).toContainText(lastLine);
      expect(clicked).toEqual(["description-more"]);
      expect(posting.isClosed()).toBe(false);
      expect(completions).toHaveLength(fixtures.length);
    });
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
      reply({ ok: true, databaseInstanceId, task: claimed.task, protocol: "posting-capture-v3" });
      claimed.task = null;
    } else if (url.pathname === "/v1/extension/posting-capture/dispatch") {
      reply({ ok: true, authorized: true, dispatchExpiresAt: new Date(Date.now() + 5_000).toISOString() });
    } else if (url.pathname === "/v1/extension/posting-capture/complete") {
      const chunks = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      completions.push({ query: url.search, body: JSON.parse(Buffer.concat(chunks).toString()) });
      reply({ ok: true });
    } else {
      response.writeHead(403).end();
    }
  });
});
