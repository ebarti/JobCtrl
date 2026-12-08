import { execFile as execFileCallback } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { jsPDF } from "jspdf";
import { test, expect, json } from "../harness/fixtures.js";
import { acceptBaseline, baseline, composeBaseline, createBaseline, createPosting, current, getResume, type Profile, type Resume } from "./core-data.js";

const execFile = promisify(execFileCallback);
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

test("Profile and accepted PDF exports preserve whole lines for extraction and selection", async ({ page, api, app }, testInfo) => {
  const paragraph = [
    "Led platform engineers in Łódź and Barcelona.",
    "Café teams prepared step-by-step handover guides for long-running projects.",
    "Reviewed milestones and documented the recovery process.",
  ].join(" ");
  const { profile } = await createBaseline(api, {
    ...baseline,
    resume: { ...baseline.resume, executive_profile: { baseline_text: paragraph } },
  });
  await page.goto("/profile?section=resume");
  const editor = page.getByRole("region", { name: "Baseline resume editor", exact: true });
  await expect(editor.getByText(paragraph, { exact: true }).first()).toBeVisible();
  const downloaded = page.waitForEvent("download");
  await editor.getByRole("button", { name: "Export PDF", exact: true }).click();
  const profileBytes = await readFile((await (await downloaded).path())!);
  const job = await createPosting(api, "clipboard");
  const accepted = await acceptBaseline(api, job.job_id, profile.profileVersion);
  const response = await api.get(`/v1/resumes/${accepted.resume_id}/export?format=pdf&accepted=true`);
  expect(response.status()).toBe(200);
  const pasteFromPreview = process.env.JOBCTRL_E2E_PREVIEW_CLIPBOARD === "1";
  async function expectSelectableText(name: string, bytes: Buffer, authoredText: string) {
    await testInfo.attach(name, { body: bytes, contentType: "application/pdf" });
    const result = await app.inspectPdf(bytes, { selectWithPdfKit: true, pasteFromPreview });
    const texts = [result.text];
    if (process.platform === "darwin") texts.push(result.pdfKitSelection!);
    if (pasteFromPreview) texts.push(result.previewPaste!);
    for (const text of texts) {
      const normalized = text.normalize("NFC").replace(/\s+/gu, " ");
      expect(normalized, name).toContain(authoredText);
      expect(normalized, name).toContain("Synthetic Candidate");
    }
  }
  await expectSelectableText("profile", profileBytes, paragraph);
  await expectSelectableText("accepted", await response.body(), paragraph);

  // Deliberately exceed a printable row so Chromium wraps inside this one
  // authored token. No part of the authored identifier contains whitespace.
  const parts = Array.from({ length: 14 }, (_, index) => `releaseTrace${index}`);
  const compound = parts.join("-");
  const bullet = `Reviewed the ${compound} checklist before release.`;
  const savedProfile = profile.profile;
  const [firstRole, ...rest] = savedProfile.resume.experience_entries;
  const [, ...unchangedBullets] = firstRole!.bullets;
  await json<Profile>(api, "patch", "/v1/profile", {
    expectedProfileVersion: profile.profileVersion,
    profile: {
      ...savedProfile,
      resume: {
        ...savedProfile.resume,
        experience_entries: [{ ...firstRole!, bullets: [bullet, ...unchangedBullets] }, ...rest],
      },
    },
  });
  await page.reload();
  const wrappedBullet = editor.locator(".resume-bullets li").filter({ hasText: bullet });
  await expect(wrappedBullet).toBeVisible();
  expect(await wrappedBullet.evaluate((element, word) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const start = node.textContent?.indexOf(word) ?? -1;
      if (start < 0) continue;
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, start + word.length);
      return new Set(Array.from(range.getClientRects(), (rect) => rect.top)).size;
    }
    return 0;
  }, compound)).toBeGreaterThan(1);
  const wrappedDownload = page.waitForEvent("download");
  await editor.getByRole("button", { name: "Export PDF", exact: true }).click();
  const wrappedBytes = await readFile((await (await wrappedDownload).path())!);
  await expectSelectableText("profile-wrapped-compound", wrappedBytes, bullet);

  // Force the same token to outgrow a physical page without relying on where
  // earlier content ends or on small differences in host font metrics.
  await wrappedBullet.evaluate((element) => {
    element.style.cssText += "; width: 130px; font: 16px/125px Arial; text-align: left;";
  });
  const crossPageDownload = page.waitForEvent("download");
  await editor.getByRole("button", { name: "Export PDF", exact: true }).click();
  const crossPagePath = (await (await crossPageDownload).path())!;
  const { stdout } = await execFile("pdftotext", ["-layout", crossPagePath, "-"]);
  const partsByPage = stdout.split("\f")
    .map((text) => text.match(/\breleaseTrace[0-9]+\b/gu) ?? [])
    .filter((pageParts) => pageParts.length > 0);
  expect(partsByPage.length).toBeGreaterThan(1);
  expect(partsByPage.flat()).toEqual(parts);
  await testInfo.attach("profile-page-break-compound", { path: crossPagePath, contentType: "application/pdf" });
});

test("baseline PDF preserves unspaced typographic dashes at a wrap", async ({ api, app }) => {
  const phrase = "the inbound signal";
  // Vary the prefix so at least one pair reaches the edge of a printable line.
  const paragraphs = ["NorthboundQueue–SouthboundQueue", "SamplingWindow—ReportingWindow"]
    .map((pair) => Array.from({ length: 8 }, (_, index) =>
      `${Array(index + 1).fill(phrase).join(" ")} ${pair}`,
    ).join(". ") + ".");
  const summary = paragraphs.join(" ");
  await createBaseline(api, {
    ...baseline,
    resume: { ...baseline.resume, executive_profile: { baseline_text: summary } },
  });
  const download = await api.get("/v1/profile/preview.pdf");
  expect(download.status()).toBe(200);
  const { text, pdfKitSelection } = await app.inspectPdf(await download.body(), { selectWithPdfKit: true });
  for (const extracted of [text, ...(process.platform === "darwin" ? [pdfKitSelection!] : [])]) {
    expect(extracted.replace(/\s+/gu, " ")).toContain(summary);
  }
});

test("exported PDFs split long roles across pages and keep headings with their content", async ({ api, app }, testInfo) => {
  const bullets = Array.from({ length: 15 }, (_, index) =>
    `Survey milestone ${index + 1} covered sampling at two field stations, measurement handover and the processing of field reports. The team reviewed instrument settings and checked the calibration records before moving to the next site.`);
  const overview = Array(6).fill("This synthetic programme compared three field reports and documented the observations for the next fieldwork season.").join(" ");
  const longSummary = [
    "Laboratory work began.",
    ...Array(50).fill("Laboratory teams reviewed samples and recorded temperature and pressure during each procedure."),
    "Laboratory work concluded.",
  ].join(" ");
  const firstRole = baseline.resume.experience_entries[0]!;
  const roles = [
    { ...firstRole, company: "Fieldwork Group", title: "Survey Steward", summary: "Organised field teams.", bullets },
    { ...firstRole, id: "research", company: "Laboratory Group", title: "Research Coordinator",
      summary: longSummary, bullets: ["Prepared the laboratory report."] },
    { ...firstRole, id: "planning", company: "Planning Group", title: "Planning Officer",
      summary: "", bullets: ["Coordinated the fieldwork schedule."] },
  ];
  await createBaseline(api, { ...baseline, resume: {
    ...baseline.resume, executive_profile: { baseline_text: overview }, experience_entries: roles,
  } });
  const response = await api.get("/v1/profile/preview.pdf");
  expect(response.status()).toBe(200);
  const bytes = await response.body();
  const path = testInfo.outputPath("long-roles.pdf");
  await writeFile(path, bytes);
  const { stdout } = await execFile("pdftotext", ["-raw", path, "-"]);
  const pages = stdout.split("\f").map((text) => text.replace(/\s+/gu, " ").trim()).filter(Boolean);
  expect(pages[0]).toContain("EXPERIENCE");
  expect(pages[0]).toContain(bullets[0]!);
  expect(pages.slice(1).some((text) => text.includes(bullets.at(-1)!))).toBe(true);
  const pageOf = (text: string) => {
    const index = pages.findIndex((page) => page.includes(text));
    expect(index, text).toBeGreaterThanOrEqual(0);
    return index;
  };
  for (const role of roles) {
    const headingPage = pageOf(role.company);
    expect(pageOf(role.title)).toBe(headingPage);
    expect(pageOf(role.summary.split(".")[0] || role.bullets[0]!)).toBe(headingPage);
  }
  expect(pageOf("Laboratory work concluded.")).toBeGreaterThan(pageOf("Laboratory work began."));
  const copied = await app.inspectPdf(bytes, { selectWithPdfKit: true });
  for (const text of [copied.text, ...(copied.pdfKitSelection ? [copied.pdfKitSelection] : [])]) {
    const normalized = text.replace(/\s+/gu, " ");
    for (const paragraph of [overview, longSummary, ...roles.flatMap((role) => role.bullets)])
      expect(normalized).toContain(paragraph);
  }
});

test("accepted PDFs preserve contact spacing and reading order across pages", async ({ api, app }, testInfo) => {
  const roleSummary = 'Led the reviewed rollout of the service "Relay". Documented ownership and staged handover checks across three synthetic teams.';
  const location = "West Harbor";
  const phone = "+34 555 014 928";
  const email = "copy-check@example.com";
  const companies = Array.from({ length: 5 }, (_, index) => ({
    ...baseline.resume.experience_entries[0]!,
    id: `selection-role-${index}`, company: `Synthetic Monitoring Lab ${index}`,
    title: `Operations Steward ${index}`, location, summary: roleSummary,
    bullets: Array.from({ length: 5 }, (unused, bullet) =>
      `Documented phase ${index + 1} of recovery checkpoint ${bullet + 1} with independent service ownership, rollout records, and a reviewed transfer plan. Maintained the shared registration process and verified the restoration exercise.`),
  }));
  const education = [
    { ...baseline.resume.education_entries[0]!, id: "reading-order-education-1", institution: "Synthetic Science College",
      location: "East Harbor", date: "2016 – 2020", degree: "Synthetic Electronics Degree" },
    { ...baseline.resume.education_entries[0]!, id: "reading-order-education-2", institution: "Synthetic Applied College",
      location: "South Harbor", date: "2013 – 2015", degree: "Synthetic Mechanics Degree" },
  ];
  const { profile } = await createBaseline(api, {
    ...baseline,
    personal: { ...baseline.personal, phone, email, website_url: "https://example.org/copy-check", linkedin_url: "https://www.linkedin.com/in/synthetic-copy-check" },
    resume: { ...baseline.resume, experience_entries: companies, education_entries: education },
  });
  const job = await createPosting(api, "reading-order-copied");
  const saved = await acceptBaseline(api, job.job_id, profile.profileVersion);
  const bytes = await api.get(`/v1/resumes/${saved.resume_id}/export?format=pdf&accepted=true`);
  expect(bytes.status()).toBe(200);
  const pdf = await bytes.body();
  await testInfo.attach("tagged-reading-order.pdf", { body: pdf, contentType: "application/pdf" });
  const usePreview = process.env.JOBCTRL_E2E_PREVIEW_CLIPBOARD === "1";
  const inspected = await app.inspectPdf(pdf, { selectWithPdfKit: true, pasteFromPreview: usePreview });
  expect(inspected.pages).toBeGreaterThan(1);
  expect(inspected.images).toHaveLength(inspected.pages);
  if (process.platform === "darwin") expect(inspected.pdfKitSelection).toBeTruthy();
  if (usePreview) expect(inspected.previewPaste).toBeTruthy();
  const entries = [
    ...companies.map((entry) => ({
      anchor: entry.company, body: [entry.title, entry.summary, ...entry.bullets],
      metadata: [entry.location, "2023 - 2026"],
      tagged: [entry.location, entry.title, "2023 - 2026", entry.summary, ...entry.bullets],
    })),
    ...education.map((entry) => ({
      anchor: entry.institution, body: [entry.degree], metadata: [entry.location, entry.date],
      tagged: [entry.location, entry.date, entry.degree],
    })),
  ];
  const readers = [
    { name: "bundled PDF reader", text: inspected.text },
    { name: "PDFKit selection", text: inspected.pdfKitSelection },
    { name: "Preview clipboard", text: inspected.previewPaste },
  ];
  for (const { name, text } of readers) {
    if (!text) continue;
    const plain = text.normalize("NFC").replace(/\s+/gu, " ");
    try {
      expect(plain, name).toContain(`${phone} •`);
      expect(plain, name).toContain(`${email} •`);
      expect(plain.split(roleSummary), name).toHaveLength(companies.length + 1);
      for (const [index, entry] of entries.entries()) {
        const start = plain.indexOf(entry.anchor);
        expect(start, `${name}: entry ${entry.anchor}`).toBeGreaterThanOrEqual(0);
        const nextAnchor = entries[index + 1]?.anchor;
        const end = nextAnchor ? plain.indexOf(nextAnchor) : plain.length;
        expect(end, `${name}: boundary after ${entry.anchor}`).toBeGreaterThan(start);
        const copiedEntry = plain.slice(start + entry.anchor.length, end);
        // Native selection may group the right-aligned fields differently.
        // All the fields must still be copied intact with their own entry.
        for (const field of entry.metadata) expect(copiedEntry, name).toContain(field);
        const ordered = name === "bundled PDF reader" ? entry.tagged : entry.body;
        let offset = 0;
        for (const field of ordered) {
          const match = copiedEntry.indexOf(field, offset);
          expect(match, `${name}: source field follows the preceding field: ${field}`).toBeGreaterThanOrEqual(offset);
          offset = match + field.length;
        }
      }
    } catch (error) {
      await testInfo.attach(name, { body: text, contentType: "text/plain" });
      throw error;
    }
  }
});

test("the exported PDF audit binds ordered Unicode source text and refuses faulty prints without replacing the accepted file", async ({
  app, api, browser, page,
}, testInfo) => {
  const { profile } = await createBaseline(api, {
    ...baseline,
    personal: { ...baseline.personal, city: "Málaga", phone: "+34 555 000 123" },
    resume: {
      ...baseline.resume,
      executive_profile: { baseline_text: "Cafe\u0301 systems keep word boundaries intact." },
      education_entries: [...baseline.resume.education_entries, {
        id: "prior-course", institution: "Synthetic College", degree: "Systems course", date: "2018–2019",
      }],
      experience_entries: [...baseline.resume.experience_entries, ...Array.from({ length: 9 }, (_, index) => ({
        ...baseline.resume.experience_entries[1]!, id: `history-${index}`, company: `Synthetic team ${index}`,
        date_range: "2000–2001", bullets: ["Documented the same source wording for this role."],
      }))],
    },
  });
  const job = await createPosting(api, "pdf-audit");
  const theme = { sectionOrder: ["education", "skills", "summary", "experience"], pageSize: "letter" };
  let resume = (await json<{ resume: Resume }>(api, "post", "/v1/resumes", {
    job_id: job.job_id, expected_profile_revision: profile.profileVersion, mode: "baseline_copy", theme,
  })).resume;
  const path = `/v1/resumes/${resume.resume_id}`;
  async function action(name: string) {
    resume = (await json<{ resume: Resume }>(api, "post", `${path}/${name}`, { expected_version: resume.version })).resume;
    return current(resume);
  }
  const good = (await action("render")).renders.at(-1)!;
  expect(good, JSON.stringify(current(resume).render_attempts)).toBeDefined();
  await action("accept");
  const download = async () => {
    const response = await api.get(`${path}/export?format=pdf&accepted=true`);
    expect(response.status()).toBe(200);
    return response.body();
  };
  const accepted = await download();
  const html = await (await api.get(`${path}/export?format=html&accepted=true`)).text();
  const inspected = await app.inspectPdf(accepted);
  expect(inspected.pages).toBeGreaterThan(1);
  expect(inspected.text.normalize("NFC")).toContain("Café systems keep word boundaries intact.");
  expect(inspected.text.indexOf("EDUCATION")).toBeLessThan(inspected.text.indexOf("EXECUTIVE PROFILE"));
  expect(good.pdf_audit).toMatchObject({
    status: "checked", resume_id: resume.resume_id, revision_id: resume.current_revision,
    sha256: sha(accepted), html_sha256: sha(Buffer.from(html)),
    document_sha256: resume.acceptances.at(-1)!.document_sha256,
    extractor: { name: "pypdf", version: expect.stringMatching(/^\d+\./) },
    checks: { extraction: "checked", source_text: "checked", reading_order: "checked", unicode: "checked",
      sections: "checked", contacts: "checked", dates: "checked", text_visibility: "checked" },
  });
  const priorAcceptance = resume.acceptances.at(-1);
  for (const [index, image] of inspected.images.entries())
    await testInfo.attach(`approved-audit-letter-${index + 1}`, { body: image, contentType: "image/png" });
  await page.goto(`/artifacts/${good.artifact_id}`);
  await expect(page.getByText(/Source text and reading order verified/)).toBeVisible();
  await page.getByText("Recorded layout and file audit", { exact: true }).click();
  await expect(page.locator("details").filter({ has: page.getByText("Recorded layout and file audit", { exact: true }) }).locator("pre"))
    .toContainText(good.sha256!);

  const printer = await browser.newPage();
  try {
    const cases = [
      ["order", "resume_pdf_reading_order_changed", "reading_order"],
      ["columns", "resume_pdf_reading_order_changed", "reading_order"],
      ["repeated", "resume_pdf_source_text_missing", "source_text"],
      ["heading", "resume_pdf_source_text_missing", "sections"],
      ["contact", "resume_pdf_source_text_missing", "contacts"],
      ["date", "resume_pdf_source_text_missing", "dates"],
      ["unicode", "resume_pdf_source_text_missing", "unicode"],
      ["year", "resume_pdf_source_text_missing", "unicode"],
      ["spacing", "resume_pdf_source_text_missing", "source_text"],
      ["extra", "resume_pdf_unexpected_text", "source_text"],
      ["white", "resume_pdf_hidden_text", "text_visibility"],
      ["invisible", "resume_pdf_hidden_text", "text_visibility"],
      ["alternate", "resume_pdf_unicode_text_changed", "unicode"],
      ["corrupt", "resume_renderer_invalid_pdf", "extraction"],
      ["encrypted", "resume_pdf_audit_unavailable", "extraction"],
    ] as const;
    for (const [fault, code, check] of cases) {
      let bytes: Buffer;
      if (fault === "corrupt") {
        bytes = Buffer.from("%PDF-1.7\nmissing cross-reference and trailer");
      } else if (fault === "invisible" || fault === "alternate" || fault === "encrypted") {
        const fixture = new jsPDF(fault === "encrypted" ? { encryption: { userPassword: "synthetic-fixture" } } : {});
        if (fault === "alternate") {
          const stream = fixture.internal;
          if (!("write" in stream) || typeof stream.write !== "function") throw new Error("PDF fixture cannot write marked content");
          stream.write("/Span << /ActualText (different) >> BDC");
          fixture.text("Synthetic text", 20, 20);
          stream.write("EMC");
        } else {
          fixture.text("Synthetic text", 20, 20, { renderingMode: fault === "invisible" ? "invisible" : "fill" });
        }
        bytes = Buffer.from(fixture.output("arraybuffer"));
      } else {
        await printer.setContent(html);
        await printer.evaluate(async (kind) => {
          await document.fonts.ready;
          const summary = document.querySelector<HTMLElement>(".resume-summary")!;
          if (kind === "order") {
            const list = document.querySelector(".resume-bullets")!;
            list.append(list.firstElementChild!);
          } else if (kind === "columns") {
            const row = document.querySelector(".resume-entry-company-row")!;
            row.prepend(row.lastElementChild!);
          } else if (kind === "repeated") document.querySelectorAll(".resume-bullets")[2]!.firstElementChild!.remove();
          else if (kind === "heading") document.querySelector(".resume-section-title")!.remove();
          else if (kind === "contact") document.querySelector(".resume-contact-email")!.remove();
          else if (kind === "date") document.querySelector(".resume-entry-date")!.remove();
          else if (kind === "unicode") summary.textContent = summary.textContent.normalize("NFC").replace("Café", "Cafe");
          else if (kind === "year") document.querySelectorAll(".resume-entry-education-row .resume-entry-date")[1]!.textContent = "2018-2019";
          else if (kind === "spacing") summary.textContent = summary.textContent.replace("word boundaries", "wordboundaries");
          else if (kind === "extra") document.body.append("An unapproved extra line.");
          else if (kind === "white") summary.style.color = "white";
        }, fault);
        bytes = await printer.pdf({ preferCSSPageSize: true, printBackground: true });
      }
      await app.supplyPrintedPdf(bytes);
      try {
        const attempt = (await action("render")).render_attempts.at(-1)!;
        const status = fault === "encrypted" ? "unavailable" : "failed";
        expect(attempt, fault).toMatchObject({
          status: "failed", failure_code: code, details: { pdf_audit: {
            sha256: sha(bytes), revision_id: resume.current_revision, status, checks: { [check]: status },
          } },
        });
        expect(current(resume).renders).toEqual([good]);
        expect(resume.acceptances.at(-1)).toEqual(priorAcceptance);
        expect(sha(await download())).toBe(sha(accepted));
      } finally {
        await app.supplyPrintedPdf(null);
      }
    }
    expect((await action("render")).render_attempts.at(-1)?.status).toBe("rendered");
  } finally {
    await printer.close();
  }
});

test.describe("existing PDF history", () => {
  test.use({ sourceRevision: "cdc0d78160826a9ad166ec07e15a3793ad80e93b" });

  test("an upgrade preserves the original accepted export and catches previously accepted reordered PDF text", async ({ api, app, browser }) => {
    const { profile } = await createBaseline(api);
    const job = await createPosting(api, "legacy-pdf");
    const original = await acceptBaseline(api, job.job_id, profile.profileVersion);
    const otherJob = await createPosting(api, "legacy-valid-pdf");
    const draft = await composeBaseline(api, otherJob.job_id, profile.profileVersion);
    const draftPath = `/v1/resumes/${draft.resume_id}`;
    const renderedDraft = (await json<{ resume: Resume }>(api, "post", `${draftPath}/render`, { expected_version: draft.version })).resume;
    const oldFile = current(renderedDraft).renders.at(-1)!;
    expect(oldFile.pdf_audit).toBeUndefined();
    const path = `/v1/resumes/${original.resume_id}`;
    const accepted = await (await api.get(`${path}/export?format=pdf&accepted=true`)).body();
    const html = await (await api.get(`${path}/export?format=html&accepted=true`)).text();
    const printer = await browser.newPage();
    let reordered: Buffer;
    try {
      await printer.setContent(html);
      await printer.evaluate(async () => {
        await document.fonts.ready;
        const list = document.querySelector(".resume-bullets")!;
        list.append(list.firstElementChild!);
      });
      reordered = await printer.pdf({ preferCSSPageSize: true, printBackground: true });
    } finally {
      await printer.close();
    }
    await app.supplyPrintedPdf(reordered);
    let legacy: Resume;
    try {
      legacy = (await json<{ resume: Resume }>(api, "post", `${path}/render`, { expected_version: original.version })).resume;
      expect(current(legacy).renders.at(-1)).toMatchObject({ sha256: sha(reordered), text_verified: true });
    } finally {
      await app.supplyPrintedPdf(null);
    }
    const { previous, current: worker } = await app.upgradeSource();
    expect(worker).not.toBe(previous);
    expect(await (await api.get(`${path}/export?format=pdf&accepted=true`)).body()).toEqual(accepted);
    expect((await getResume(api, original.resume_id)).acceptances).toEqual(original.acceptances);
    const qualified = (await json<{ resume: Resume }>(api, "post", `${draftPath}/accept`, { expected_version: renderedDraft.version })).resume;
    expect(current(qualified).renders.at(-1)).toMatchObject({
      artifact_id: oldFile.artifact_id, pdf_audit: { status: "checked", sha256: oldFile.sha256, revision_id: draft.current_revision },
    });
    expect(sha(await (await api.get(`${draftPath}/export?format=pdf&accepted=true`)).body())).toBe(oldFile.sha256);
    const refusal = await api.post(`${path}/accept`, { data: { expected_version: legacy.version } });
    expect(refusal.ok()).toBe(false);
    expect(await refusal.text()).toContain("resume_pdf_reading_order_changed");
    expect(await (await api.get(`${path}/export?format=pdf&accepted=true`)).body()).toEqual(accepted);
    expect((await getResume(api, original.resume_id)).acceptances).toEqual(original.acceptances);
  });
});
