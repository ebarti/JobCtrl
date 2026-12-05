import { expect, test } from "@playwright/test";
import { signedInPostingHeader, withPackagedChromePostingReader } from "./linkedin-chrome-browser.js";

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
          .toEqual({ outcome: "loading" });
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
      expect(await inspect(`${signedIn}<div role="dialog" aria-modal="true">Sign in to continue</div>`)).toEqual({ outcome: "loading" });
      const competing = `<main><h1>${title}</h1>${about}<section><h2>About the job</h2><p>Competing description.</p></section></main>`;
      expect(await inspect(competing)).toEqual({ outcome: "loading" });
      const unbounded = `<main><h1>${title}</h1><h2>About the job</h2><p>Loose text without a description boundary.</p></main>`;
      expect(await inspect(unbounded)).toEqual({ outcome: "loading" });
      const untrustedSibling = about.replace("<h3>Responsibilities</h3>", "<h2>Other jobs</h2>");
      expect(await inspect(`<main><h1>${title}</h1>${untrustedSibling}</main>`)).toEqual({ outcome: "loading" });
      const noDescription = `<main><div><div><h2>About the job</h2></div><div><a href="/jobs/view/917612">More jobs</a></div></div></main>`;
      expect(await inspect(noDescription)).toEqual({ outcome: "loading" });
      const loginForm = `<main><div><div><h2>About the job</h2></div><div><p>Sign in to continue</p>
        <form><label>Password <input type="password"></label></form></div></div></main>`;
      expect(await inspect(loginForm)).toEqual({ outcome: "loading" });
  });
});
