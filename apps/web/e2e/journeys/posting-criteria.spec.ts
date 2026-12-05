import { createHash } from "node:crypto";
import { expect, json, modelCall, test } from "../harness/fixtures.js";
import { authoredTypedExtraction, EXTRACTION_PROMPT_VERSION, modelSources, typedExtraction } from "./requirements-data.js";

type Posting = { job_id: string; revision: number; source_id: string; source_hash: string; full_description: string };
type Span = { start: number; end: number; quote: string };
type Direct = { requirement_id: string; qualification_fingerprint: string; priority: string; priority_evidence_refs: string[];
  evidence_refs: string[]; spans: Span[]; extraction_determination_id: string };
type Snapshot = { status: string; revision: number; extraction_determination_id: string;
  extraction_provenance: { execution_policy: unknown; source_binding: { destination_posting: unknown } };
  quotes: (Span & { evidence_id: string; job_id: string; source_id: string })[]; education: Direct[]; languages: Direct[];
  unresolved: { name: string; priority: string }[] };

test("posting criteria share the complete source across concurrent vacancies and materialize their own priority evidence", async ({ api, app }) => {
  const title = "Synthetic data analyst";
  const degree = "A completed degree or equivalent professional experience is mandatory.";
  const repeat = "Applicants may substitute equivalent professional experience for the degree.";
  const language = "Portuguese is preferred.";
  const unclear = "The internal ZX designation is required.";
  const full = ["🧭 Qualifications", degree, repeat, language, unclear].join("\n");
  const capture = (slug: string, summary: string, description = full, revision?: number) => json<Posting>(api, "post", "/v1/jobs/capture", {
    url: `https://example.com/jobs/${slug}`, title, company: `Synthetic ${slug}`, source_id: slug, description: summary,
    full_description: description, ...(revision ? { expectedRevision: revision } : {}),
  });
  const a = await capture("first", "French is mandatory.");
  const b = await capture("second", "A degree is optional; German is required.");
  expect(a.job_id).not.toBe(b.job_id);
  const refresh = (job: Posting, previous = 0, force = false) => api.post(`/v1/jobs/${job.job_id}/requirements`, {
    data: { expected_posting_revision: job.revision, expected_revision: previous, force },
  });
  const first = refresh(a);
  const call = await modelCall(app, "requirements.extract");
  const second = refresh(b);
  const digest = createHash("sha256").update(full).digest("hex");
  expect(call.body["prompt_version"]).toBe(EXTRACTION_PROMPT_VERSION);
  expect(modelSources(call)).toEqual([{ source_id: `posting-content:requirements-v14:${digest}`, text: full }]);
  const decision = (current: typeof call, langText: string, priority: "must_have" | "nice_to_have") =>
    authoredTypedExtraction(current, {
      status: "needs_review", education: [{ text: degree, otherPassages: [repeat], qualification: "Completed degree",
        alternative: "Equivalent professional experience", alternatives: ["Equivalent professional experience"],
        acceptsEquivalentExperience: true, priority: "must_have" }],
      languages: [{ text: langText, priority, language: "Portuguese" }],
      undetermined: [{ text: unclear, priority: "must_have", question: "Which designation is ZX?", reason: "ZX is undefined." }],
    });
  call.reply(decision(call, language, "nice_to_have"));
  const [ra, rb] = await Promise.all([first, second]);
  for (const response of [ra, rb]) expect(response.status(), await response.text()).toBe(200);
  const [sa, sb] = await Promise.all([ra.json(), rb.json()]) as [Snapshot, Snapshot];
  expect(app.external.calls.filter(row => row.body["operation"] === "requirements.extract")).toHaveLength(1);
  expect(sa.extraction_determination_id).toBe(sb.extraction_determination_id);
  for (const [posting, snapshot] of [[a, sa], [b, sb]] as const) {
    expect(snapshot).toMatchObject({ status: "partial", unresolved: [{ name: "Which designation is ZX?", priority: "must_have" }],
      extraction_provenance: { source_binding: { destination_posting: { job_id: posting.job_id, source_hash: posting.source_hash } },
        execution_policy: { provider: expect.any(String), model: expect.any(String) } },
      education: [{ priority: "must_have", accepts_equivalent_experience: true, alternatives: ["Equivalent professional experience"] }],
      languages: [{ priority: "nice_to_have" }], requirements: [] });
    expect(snapshot.education[0]!.spans.map(span => span.quote)).toEqual([degree, repeat]);
    const prioritySources = snapshot.quotes.filter(quote => snapshot.education[0]!.priority_evidence_refs.includes(quote.evidence_id));
    expect(prioritySources.map(quote => quote.quote)).toEqual([degree]);
    for (const quote of snapshot.quotes) {
      expect(quote.job_id).toBe(posting.job_id);
      expect(Array.from(full).slice(quote.start, quote.end).join("")).toBe(quote.quote);
    }
  }
  expect(sa.languages[0]!.requirement_id).not.toBe(sb.languages[0]!.requirement_id);
  expect(sa.languages[0]!.qualification_fingerprint).toBe(sb.languages[0]!.qualification_fingerprint);

  const changedLanguage = "Portuguese is mandatory.";
  const edited = await capture("first", "French is mandatory.", full.replace(language, changedLanguage), a.revision);
  const pending = refresh(edited, sa.revision);
  const amended = await modelCall(app, "requirements.extract");
  expect(modelSources(amended)[0]!.text).toBe(edited.full_description);
  expect(modelSources(amended)[0]!.source_id).not.toBe(modelSources(call)[0]!.source_id);
  amended.reply(decision(amended, changedLanguage, "must_have"));
  const rc = await pending;
  expect(rc.status(), await rc.text()).toBe(200);
  const sc = await rc.json() as Snapshot;
  expect(sc.languages[0]).toMatchObject({ priority: "must_have", requirement_id: sa.languages[0]!.requirement_id,
    qualification_fingerprint: sa.languages[0]!.qualification_fingerprint });
  expect(sc.extraction_determination_id).not.toBe(sa.extraction_determination_id);
  const invalid = refresh(edited, sc.revision, true);
  const invalidCall = await modelCall(app, "requirements.extract");
  const rejected = decision(invalidCall, changedLanguage, "must_have");
  invalidCall.reply({ ...rejected, languages: [{ ...rejected.languages[0], priority_evidence_refs: ["unknown-passage"] }] });
  const failure = await invalid;
  expect(failure.status(), await failure.text()).toBe(422);
  const kept = await json<Snapshot>(api, "get", `/v1/jobs/${edited.job_id}/requirements`);
  expect(kept.revision).toBe(sc.revision);
  expect(kept.languages).toEqual(sc.languages);
});

test("extraction distinguishes undetermined posting language from a listing without full detail", async ({ api, app }) => {
  const listing = await json<Posting>(api, "post", "/v1/jobs/capture", {
    url: "https://example.com/jobs/long-listing", title: "Synthetic listing", company: "Synthetic example",
    provenance: { authority: "provider" }, description: "Long summary of the opening. ".repeat(120),
  });
  const request = (job: Posting) => api.post(`/v1/jobs/${job.job_id}/requirements`, {
    data: { expected_posting_revision: job.revision, expected_revision: 0 },
  });
  const missing = await request(listing);
  expect(missing.status(), await missing.text()).toBe(422);
  expect(app.external.calls.filter(row => row.path === "/model")).toHaveLength(0);
  const complete = await json<Posting>(api, "post", "/v1/jobs/capture", {
    url: "https://example.com/jobs/uncertain-language", title: "Synthetic mixed-language opening", company: "Synthetic example",
    description: "Un idioma. Another language.",
  });
  const pending = request(complete);
  const call = await modelCall(app, "requirements.extract");
  call.reply(typedExtraction(call, { status: "needs_review", classification: "uncertain" }));
  const outcome = await pending;
  expect(outcome.status(), await outcome.text()).toBe(200);
  expect(await outcome.json()).toMatchObject({ status: "language_undetermined", requirements: [], unresolved: [],
    language: { classification: "uncertain", evidence_refs: [expect.any(String)] } });
  expect(app.external.calls.filter(row => row.path === "/model")).toHaveLength(1);
});
