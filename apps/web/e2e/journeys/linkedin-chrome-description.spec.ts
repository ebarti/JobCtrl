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
      const signedInReport = await inspect(signedIn, { status: 200 });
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

      expect(await inspect(signedIn, { status: 206 })).toEqual({ outcome: "unavailable" });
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
      const invalidBoundary = (layout: string) => ({
        outcome: "loading", reason: "description_not_ready", stage: "boundary_unrecognized", layout,
      });
      expect(await inspect(unbounded)).toEqual(invalidBoundary("heading_wrapper:other:main:h1,h2,p:3"));
      const markedBox = (body: string, outside = "", attributes = "") => `<main><div><div><h2>About the job</h2></div><div>
        <span tabindex="-1" data-testid="expandable-text-box" ${attributes}>${body}</span>${outside}</div></div></main>`;
      expect(await inspect(markedBox(`<p>${description}</p>`, "Unrelated wrapper text.")))
        .toEqual(invalidBoundary("container_text:div:div:span:1"));
      expect(await inspect(markedBox(`<div><span>${description}</span><div role="navigation">Recommendations</div></div>`)))
        .toEqual(invalidBoundary("prose_role:div:div:-:0"));
      const nested = `<div><x-private-shape class="private-layout-attribute"><p>Private layout prose.</p>
        <em>Emphasis.</em><ul><li>List.</li></ul><strong>Strong.</strong>${"<p>More prose.</p>".repeat(32)}</x-private-shape></div>`;
      expect(await inspect(markedBox(nested))).toEqual(invalidBoundary("prose_tag:div:other:p,em,ul,strong:31"));
      expect(await inspect(markedBox(`<p>${description}</p><ul><div>${requirement}</div></ul>`)))
        .toEqual(invalidBoundary("list_child:ul:div:-:0"));
      for (const invalidSpacer of ["<span>Unbound text.</span>", '<span tabindex="0"> </span>']) {
        expect(await inspect(markedBox(`<ul>${invalidSpacer}<li>${requirement}</li></ul>`)))
          .toEqual(invalidBoundary("list_child:ul:span:-:0"));
      }
      for (const invalidList of ["<br><br>", `<br><li>${requirement}</li>`, `<li>${requirement}</li><br tabindex="0">`]) {
        expect(await inspect(markedBox(`<ul>${invalidList}</ul>`))).toEqual(invalidBoundary("list_child:ul:br:-:0"));
      }
      const disclosure = '<button type="button" aria-hidden="true" data-testid="expandable-text-button">more</button>';
      expect(await inspect(markedBox(`<p>${description}</p>${disclosure} Unbound trailing text.`)))
        .toEqual(invalidBoundary("toggle_trailing_text:span:button:-:0"));

      const incomplete = { outcome: "loading", reason: "description_not_ready", stage: "visible_prose_missing" };
      const hiddenDisclosure = (attributes = "") => disclosure.replace(">more", ` hidden ${attributes}>more`);
      expect(await inspect(markedBox(`Visible preview…${hiddenDisclosure('aria-expanded="false"')}`))).toEqual(incomplete);
      expect(await inspect(markedBox(`Visible preview...${hiddenDisclosure()}`))).toEqual(incomplete);
      const fullVisible = `${description} ${requirement}`;
      const capturedMarked = { outcome: "captured", capturedUrl: postingUrl, description: fullVisible };
      expect(await inspect(markedBox(`<p>${description} <span hidden>${description}</span>${requirement}</p>`)))
        .toEqual(capturedMarked);
      expect(await inspect(markedBox(`<p>${description} <span hidden>Unverified omitted prose.</span>${requirement}</p>`)))
        .toEqual(incomplete);
      expect(await inspect(markedBox(`<span style="display:contents">${fullVisible}</span>`))).toEqual(capturedMarked);
      expect(await inspect(markedBox(`${description} <span hidden>${description}</span>${requirement}`, "", 'style="display:contents"')))
        .toEqual(capturedMarked);
      const untrustedSibling = about.replace("<h3>Responsibilities</h3>", "<h2>Other jobs</h2>");
      expect(await inspect(`<main><h1>${title}</h1>${untrustedSibling}</main>`))
        .toEqual(invalidBoundary("group_headings:main:div:div,div,p:3"));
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
  const completions: { taskId: unknown; leaseId: unknown; outcome: unknown; reason: string | null; stage: string | null; bodyHasDiagnostics: boolean }[] = [];
  let task: { taskId: string; leaseId: string; url: string; expiresAt: string } | null = null;
  let negotiate = true;
  await withPackagedChrome(playwright.chromium, testInfo, async (browser, worker) => {
    const popup = await browser.newPage();
    await popup.goto(`chrome-extension://${new URL(worker.url()).hostname}/popup.html`);
    const navigationResponses: { url: string; status: number }[] = [];
    browser.on("response", response => {
      if (response.request().isNavigationRequest()) {
        navigationResponses.push({ url: response.url(), status: response.status() });
      }
    });
    const cases = [
      { status: 0, outcome: "unavailable", reason: "no_content_script_reply", negotiate: true },
      { status: 200, outcome: "unavailable", reason: "description_not_ready", negotiate: true },
      { status: 403, outcome: "unavailable", reason: "reader_unavailable", negotiate: true },
      { status: 429, outcome: "rate_limited", reason: null, negotiate: true },
      { status: 200, outcome: "unavailable", reason: null, negotiate: false },
    ];
    for (const [index, fixture] of cases.entries()) {
      await test.step(`Navigation status ${fixture.status} with diagnostics ${fixture.negotiate}`, async () => {
        const url = new URL(`./${917611 + index}`, postingUrl).href;
        const taskId = randomUUID();
        const leaseId = randomUUID();
        let navigations = 0;
        await browser.route(url, route => {
          expect(route.request().isNavigationRequest()).toBe(true);
          navigations += 1;
          return fixture.status === 0 ? route.abort("failed") : route.fulfill({
            status: fixture.status, contentType: "text/html", body: "<!doctype html><title>Synthetic document</title><p>Placeholder.</p>",
          });
        }, { times: 1 });
        negotiate = fixture.negotiate;
        task = { taskId, leaseId, url, expiresAt: new Date(Date.now() + 60_000).toISOString() };
        await popup.getByLabel("Local API address").fill(origin);
        await popup.getByLabel("Pairing token").fill(token);
        await popup.getByRole("button", { name: "Save", exact: true }).click();
        const completion = () => completions.find(row => row.taskId === taskId);
        await expect.poll(completion, { timeout: 20_000 }).toBeDefined();
        expect(navigations).toBe(1);
        expect(navigationResponses.filter(response => response.url === url).map(response => response.status))
          .toEqual(fixture.status === 0 ? [] : [fixture.status]);
        expect(completion()).toEqual({ taskId, leaseId, outcome: fixture.outcome, reason: fixture.reason,
          stage: fixture.reason === "description_not_ready" ? "section_missing" : null, bodyHasDiagnostics: false });
      });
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
      completions.push({ taskId: body["taskId"], leaseId: body["leaseId"], outcome: body["outcome"],
        reason: url.searchParams.get("reason"), stage: url.searchParams.get("stage"),
        bodyHasDiagnostics: "reason" in body || "stage" in body });
      reply({ ok: true });
    } else {
      response.writeHead(403).end();
    }
  });
});

test("the packaged Chrome worker expands only the exact posting description and requires new prose", async ({ playwright }, testInfo) => {
  // Several negative cases exercise the full reader deadline before the final inspection.
  test.setTimeout(120_000);
  const origin = "http://127.0.0.1:8766";
  const token = `synthetic-pairing-token-${randomUUID()}`;
  const databaseInstanceId = "a".repeat(64);
  const lastLine = "Keep the release checklist current.";
  const firstItem = "Record incidents for the next handoff.";
  const lastSection = "Before publishing a release:";
  const mixedIntro = "Maintain a shared checklist.";
  const ellipsisPreview = "Maintain the production runbook";
  const ellipsisDescription = `${ellipsisPreview} and document recovery procedures before each release. ${lastLine}`;
  const mixedDescription = [`${description} ${mixedIntro}`, requirement, firstItem, lastLine].join("\n");
  const fullDescription = [description, requirement, lastLine].join("\n");
  const richDescription = [description, requirement, firstItem, lastSection, lastLine].join("\n");
  const claimed = { task: null as { taskId: string; leaseId: string; url: string; expiresAt: string } | null };
  const completions: { query: string; body: Record<string, unknown> }[] = [];
  let coolingDown = false;
  const captured = { outcome: "captured", capturedUrl: postingUrl, description: fullDescription,
    postingText: `${title}\n${company}\n\n${fullDescription}` };
  const fixtures = [
    { name: "marked rich prose keeps direct text, inline spacing and nested list breaks", status: 200,
      behavior: "wrapped-mixed", clicked: ["description-more"], query: "", result: { outcome: "captured",
        capturedUrl: postingUrl, description: mixedDescription, postingText: `${title}\n${company}\n\n${mixedDescription}` } },
    { name: "a literal ellipsis beside the marked disclosure is not part of the expansion prefix", status: 200,
      behavior: "wrapped-ellipsis", clicked: ["description-more"], query: "", result: { outcome: "captured",
        capturedUrl: postingUrl, description: ellipsisDescription, postingText: `${title}\n${company}\n\n${ellipsisDescription}` } },
    { name: "wrapped description preserves emphasized paragraphs and the last list item", status: 200,
      behavior: "wrapped-rich", clicked: ["description-more"], query: "", result: { outcome: "captured",
        capturedUrl: postingUrl, description: richDescription, postingText: `${title}\n${company}\n\n${richDescription}` } },
    { name: "removing the wrapped disclosure without unclipping is insufficient", status: 200,
      behavior: "wrapped-rich-clipped", clicked: ["description-more"],
      query: "?reason=description_not_ready&stage=visible_prose_missing", result: { outcome: "unavailable" } },
    { name: "wrapped prose expands even when hiding the in-flow button shrinks its outer DIV", status: 200,
      behavior: "wrapped", clicked: ["description-more"], query: "", result: captured },
    { name: "the outer DIV unclamps and the wrapped disclosure is removed", status: 200,
      behavior: "wrapped-remove", clicked: ["description-more"], query: "", result: captured },
    { name: "an unrelated branch beside the wrapped paragraph prevents any click", status: 200,
      behavior: "wrapped-unsafe", clicked: [], query: `?${new URLSearchParams({
        reason: "description_not_ready", stage: "boundary_unrecognized", layout: "prose_tag:span:form:p,button:2",
      })}`, result: { outcome: "unavailable" } },
    { name: "HTTP 403 on a wrapped posting", status: 403, behavior: "wrapped-rich",
      clicked: [], query: "?reason=reader_unavailable", result: { outcome: "unavailable" } },
    { name: "painted aria-hidden disclosure reveals clipped prose", status: 200,
      behavior: "unclip", clicked: ["description-more"], query: "", result: captured },
    { name: "concealed prose remains excluded beside the painted disclosure", status: 200,
      behavior: "unclip-with-hidden-prose", clicked: [],
      query: "?reason=description_not_ready&stage=content_excluded", result: { outcome: "unavailable" } },
    { name: "confirmed expansion", status: 200, behavior: "replace", clicked: ["description-more"], query: "", result: captured },
    { name: "control state changes without new prose", status: 200, behavior: "none", clicked: ["description-more"],
      query: "?reason=description_not_ready&stage=visible_prose_missing", result: { outcome: "unavailable" } },
    { name: "HTTP 429", status: 429, behavior: "replace", clicked: [], query: "", result: { outcome: "rate_limited" } },
    { name: "cooldown refusal prevents posting navigation", status: 200, behavior: "cooldown",
      clicked: [], query: "", result: { outcome: "unavailable" } },
  ] as const;

  await withPackagedChrome(playwright.chromium, testInfo, async (browser, worker) => {
    const clicked: string[] = [];
    type Geometry = { outerHeight: number; proseHeight: number; tailVisible: boolean };
    const geometry: { before: Geometry; after: Geometry }[] = [];
    let navigations = 0;
    await browser.exposeBinding("noteSyntheticDisclosureClick", (_source, control: string) => { clicked.push(control); });
    await browser.exposeBinding("noteSyntheticDisclosureGeometry", (_source, sample: typeof geometry[number]) => { geometry.push(sample); });
    const popup = await browser.newPage();
    await popup.goto(`chrome-extension://${new URL(worker.url()).hostname}/popup.html`);
    await popup.getByLabel("Local API address").fill(origin);

    const routePosting = (status: number, behavior: typeof fixtures[number]["behavior"]) => {
      const rich = behavior === "wrapped-rich" || behavior === "wrapped-rich-clipped" ||
        behavior === "wrapped-unsafe" || behavior === "cooldown";
      const revealsProse = behavior !== "none" && behavior !== "wrapped-rich-clipped";
      const mixed = behavior === "wrapped-mixed";
      const textEllipsis = behavior === "wrapped-ellipsis";
      const clipOuter = rich || mixed || behavior === "wrapped-remove";
      const wrapped = clipOuter || textEllipsis || behavior === "wrapped";
      const clip = wrapped || behavior === "unclip" || behavior === "unclip-with-hidden-prose";
      const wrapper = clip ? ' tabindex="-1" data-testid="expandable-text-box"' : "";
      const disclosure = clip ? 'aria-hidden="true" data-testid="expandable-text-button"' : 'aria-expanded="false"';
      const more = clip ? "<span>more</span>" : "more";
      const concealed = behavior === "unclip-with-hidden-prose" ? '<span aria-hidden="true">Concealed unrelated prose.</span>' : "";
      const prose = `${description}<br>${requirement}<br>${lastLine}`;
      const clippedStyle = "max-height:20px;overflow:hidden";
      const preview = clip
        ? `<span id="preview" style="display:block;${clipOuter ? "" : clippedStyle}">${prose}</span>`
        : `<span id="preview">${description}...</span>`;
      const less = '<button id="description-less" type="button" aria-expanded="true">less</button>';
      const expanded = clip ? `<span id="expanded" hidden>${less}</span>` : `<span id="expanded" hidden>${prose} ${less}</span>`;
      const buttonPosition = clipOuter ? 'style="position:absolute;top:0;right:0"' : "";
      const moreButton = `<button id="description-more" type="button" ${disclosure} ${buttonPosition}>${more}</button>`;
      const unrelatedBranch = behavior === "wrapped-unsafe"
        ? '<form><p>Unrelated form prose.</p><button id="form-more" type="button">more</button></form>'
        : "";
      const outerPosition = clipOuter ? 'style="position:relative;max-height:24px;overflow:hidden"' :
        textEllipsis ? 'style="width:180px"' : "";
      const content = textEllipsis ? `${ellipsisPreview}… ` : mixed ? `${description} <em>${mixedIntro}</em><div><span><strong>${requirement}</strong></span>
        <ul><li>${firstItem}<ol><li><span>${lastLine}</span></li></ol></li></ul></div>` :
        rich ? `<p><strong>${description}</strong></p><p><em>${requirement}</em></p>
        <ul><span class="list-spacing"> </span><li>${firstItem}</li><br><br></ul><p>${lastSection}</p>
        <ul><span class="list-spacing"> </span><li>${lastLine}</li><br><br></ul>
        <p><br></p>` : `<p>${preview}</p>`;
      const about = wrapped
        ? `<div id="about-description" ${outerPosition}><span${wrapper}>${content}${unrelatedBranch}${moreButton}</span></div>`
        : `<p><span${wrapper}>${preview}${expanded}${concealed} ${moreButton}</span></p>`;
      return browser.route(postingUrl, route => {
        expect(route.request().isNavigationRequest()).toBe(true);
        navigations += 1;
        return route.fulfill({ status, contentType: "text/html", body: `
        <!doctype html><meta charset="utf-8"><title>${documentTitle}</title>
        <main>${signedInPostingHeader(title, company)}
          <div><div></div><div><h2>About the job</h2></div>
            ${about}
          </div>
          <div><h2>Other jobs</h2><p>Unrelated recommendation.</p><button id="unrelated-more" type="button" aria-expanded="false">more</button></div>
        </main>
        <script>
          const more = document.getElementById("description-more");
          const preview = document.getElementById("preview");
          const layout = document.getElementById("about-description");
          const measure = () => {
            const prose = preview.getBoundingClientRect();
            const range = document.createRange();
            const tail = preview.lastChild;
            range.setStart(tail, tail.textContent.length - 1);
            range.setEnd(tail, tail.textContent.length);
            const glyph = range.getBoundingClientRect();
            return { outerHeight: layout.getBoundingClientRect().height, proseHeight: prose.height,
              tailVisible: glyph.width > 0 && glyph.height > 0 && glyph.bottom <= prose.bottom + 1 };
          };
          for (const button of document.querySelectorAll("button")) {
            button.addEventListener("click", () => { void window.noteSyntheticDisclosureClick(button.id); });
          }
          more.addEventListener("click", () => {
            const before = ${behavior === "wrapped"} ? measure() : null;
            more.setAttribute("aria-expanded", "true");
            if (${behavior === "wrapped-remove"}) more.remove();
            else more.hidden = true;
            if (${textEllipsis}) {
              layout.firstElementChild.firstChild.data = ${JSON.stringify(ellipsisDescription)};
              return;
            }
            if (${revealsProse}) setTimeout(() => {
              if (${clip}) {
                const clipTarget = ${clipOuter} ? document.getElementById("about-description") : preview;
                clipTarget.style.removeProperty("max-height");
                clipTarget.style.removeProperty("overflow");
              } else {
                preview.hidden = true;
              }
              const expanded = document.getElementById("expanded");
              if (expanded) expanded.hidden = false;
              if (before) void window.noteSyntheticDisclosureGeometry({ before, after: measure() });
            }, 150);
          });
        </script>` });
      }, { times: 1 });
    };

    for (const fixture of fixtures) {
      await test.step(fixture.name, async () => {
        clicked.length = 0;
        geometry.length = 0;
        navigations = 0;
        coolingDown = fixture.behavior === "cooldown";
        await routePosting(fixture.status, fixture.behavior);
        await popup.getByLabel("Pairing token").fill(token);
        const taskId = randomUUID();
        const leaseId = randomUUID();
        claimed.task = { taskId, leaseId, url: postingUrl, expiresAt: new Date(Date.now() + 60_000).toISOString() };
        await popup.getByRole("button", { name: "Save", exact: true }).click();
        if (fixture.behavior === "wrapped") {
          await expect.poll(() => geometry.length).toBe(1);
          const { before, after } = geometry[0]!;
          expect(before.tailVisible).toBe(false);
          expect(after.tailVisible).toBe(true);
          expect(after.outerHeight).toBeLessThan(before.outerHeight);
          expect(after.proseHeight).toBeGreaterThan(before.proseHeight);
        }
        const completion = () => completions.find(row => row.body["taskId"] === taskId);
        await expect.poll(completion, { timeout: 20_000 }).toBeDefined();
        expect(completion()).toEqual({ query: fixture.query,
          body: { taskId, leaseId, installationId: expect.any(String), ...fixture.result } });
        expect(clicked).toEqual(fixture.clicked);
        expect(navigations).toBe(coolingDown ? 0 : 1);
        await browser.unroute(postingUrl);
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
      if (coolingDown) {
        response.writeHead(409, { "content-type": "application/json" })
          .end(JSON.stringify({ error: { code: "revision_conflict", message: "The source is cooling down." } }));
      } else {
        reply({ ok: true, authorized: true, dispatchExpiresAt: new Date(Date.now() + 5_000).toISOString() });
      }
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
