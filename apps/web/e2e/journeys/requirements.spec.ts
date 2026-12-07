import {
  test,
  expect,
  json,
  modelCall,
  type ApplicationStack,
  type ExternalCall,
} from "../harness/fixtures.js";
import {
  catalogContext,
  catalogMatching,
  EXTRACTION_PROMPT_VERSION,
  qualifiedCatalogContext,
  qualifiedCatalogMatching,
  replyQualifiedCatalogComparison,
  modelSources,
  authoredTypedExtraction,
  typedExtraction,
} from "./requirements-data.js";
import { acceptBaseline, createBaseline } from "./core-data.js";
import { captureReusePosting } from "./reuse-data.js";

type Source = { source_id: string; text: string };
type Posting = { job_id: string; revision: number };
type Requirements = {
  revision: number;
  stale: boolean;
  requirements: {
    requirement_id: string;
    spans: { start: number; end: number; quote: string }[];
    provenance: {
      extraction: { provider: string; receipt_id: string };
      resolution: {
        receipt_id: string;
        provider: string;
        model: string;
        lane: string;
      }[];
      catalog_matching: { candidate_count: number; catalog_revision: number };
    };
  }[];
  latest_attempt: { state: string };
};
const sources = (call: ExternalCall) => call.body["sources"] as Source[];

function extraction(call: ExternalCall, definition: string, support = "supported") {
  return typedExtraction(call, {
    requirements: [{ localId: "leadership", text: sources(call)[0]!.text, name: definition, definition }],
    ...(support === "unsupported" ? { status: "needs_review" as const, classification: "uncertain" as const } : {}),
  });
}

async function novel(app: ApplicationStack) {
  const call = await modelCall(app, "requirements.match_catalog");
  await replyQualifiedCatalogComparison(app, call, { leadership: { verdict: "new" } });
}

test("requirement meanings reuse recorded IDs and reject invalid or stale refreshes", async ({
  api,
  app,
}) => {
  async function capture(slug: string, description: string) {
    return json<Posting>(api, "post", "/v1/jobs/capture", {
      url: `https://example.com/jobs/${slug}`,
      title: "Synthetic Engineering Leader",
      company: `Synthetic ${slug}`,
      description,
    });
  }
  const first = await capture(
    "five",
    "Lead engineering teams through service incidents.",
  );
  const pendingFirst = api.post(`/v1/jobs/${first.job_id}/requirements`, {
    data: { expected_posting_revision: first.revision, expected_revision: 0 },
  });
  const initial = await modelCall(app, "requirements.extract");
  initial.reply(extraction(initial, "Lead engineering incident response"));
  await novel(app);
  const firstResponse = await pendingFirst;
  expect(firstResponse.status(), await firstResponse.text()).toBe(200);
  const accepted: Requirements = await firstResponse.json();
  const originalId = accepted.requirements[0]!.requirement_id;
  expect(accepted.revision).toBe(1);
  expect(accepted.stale).toBe(false);
  expect(accepted.requirements[0]!.provenance.extraction.provider).toBe(
    "codex",
  );

  const paraphrase = await capture(
    "five-paraphrase",
    "Lead engineering teams during operational incidents.",
  );
  const beforeReuse = app.external.calls.length;
  const pendingReuse = api.post(`/v1/jobs/${paraphrase.job_id}/requirements`, {
    data: {
      expected_posting_revision: paraphrase.revision,
      expected_revision: 0,
    },
  });
  const same = await modelCall(app, "requirements.extract");
  same.reply(extraction(same, "Lead engineering incident response"));
  const reused = await pendingReuse;
  expect(reused.status(), await reused.text()).toBe(200);
  expect(
    ((await reused.json()) as Requirements).requirements[0]!.requirement_id,
  ).toBe(originalId);
  expect(
    app.external.calls.slice(beforeReuse).map((call) => call.body["operation"]),
  ).toEqual(["requirements.extract"]);

  const qualified = await capture(
    "ten",
    "Design a multi-region service architecture.",
  );
  const pendingQualified = api.post(
    `/v1/jobs/${qualified.job_id}/requirements`,
    {
      data: {
        expected_posting_revision: qualified.revision,
        expected_revision: 0,
      },
    },
  );
  const ten = await modelCall(app, "requirements.extract");
  ten.reply(extraction(ten, "Design multi-region service architecture"));
  await novel(app);
  const qualifiedResponse = await pendingQualified;
  expect(qualifiedResponse.status(), await qualifiedResponse.text()).toBe(200);
  expect(
    ((await qualifiedResponse.json()) as Requirements).requirements[0]!
      .requirement_id,
  ).not.toBe(originalId);
  expect(
    (await json<{ total: number }>(api, "get", "/v1/requirements")).total,
  ).toBe(2);

  // Identical canonical source, opposing explicit support verdict. The model
  // controls admission; there is no lexical substitute on refusal.
  const pendingUnsupported = api.post(`/v1/jobs/${first.job_id}/requirements`, {
    data: {
      expected_posting_revision: first.revision,
      expected_revision: 1,
      force: true,
    },
  });
  const unsupported = await modelCall(app, "requirements.extract");
  unsupported.reply(
    extraction(unsupported, "Lead engineering incident response", "unsupported"),
  );
  expect((await pendingUnsupported).status()).toBe(422);
  let retained = await json<Requirements>(
    api,
    "get",
    `/v1/jobs/${first.job_id}/requirements`,
  );
  expect(retained.requirements).toEqual(accepted.requirements);
  expect(retained.revision).toBe(1);

  const pendingInvalid = api.post(`/v1/jobs/${first.job_id}/requirements`, {
    data: {
      expected_posting_revision: first.revision,
      expected_revision: 1,
      force: true,
    },
  });
  const invalid = await modelCall(app, "requirements.extract");
  invalid.reply({
    ...extraction(invalid, "Lead engineering incident response"),
    unauthorizedExtraField: true,
  });
  expect((await pendingInvalid).status()).toBe(502);
  retained = await json<Requirements>(
    api,
    "get",
    `/v1/jobs/${first.job_id}/requirements`,
  );
  expect(retained.requirements).toEqual(accepted.requirements);
  expect(retained.revision).toBe(1);

  const pendingStale = api.post(`/v1/jobs/${first.job_id}/requirements`, {
    data: {
      expected_posting_revision: first.revision,
      expected_revision: 1,
      force: true,
    },
  });
  const stale = await modelCall(app, "requirements.extract");
  await json(api, "patch", `/v1/jobs/${first.job_id}`, {
    expectedRevision: first.revision,
    description: "Lead engineering teams through incident follow-up reviews.",
  });
  stale.reply(extraction(stale, "Lead engineering incident response"));
  expect((await pendingStale).status()).toBe(409);
  retained = await json<Requirements>(
    api,
    "get",
    `/v1/jobs/${first.job_id}/requirements`,
  );
  expect(retained.requirements).toEqual(accepted.requirements);
  expect(retained.stale).toBe(true);
});

test("posting passage selections preserve Unicode ranges and reuse the exact raw extraction receipt", async ({ api, app }) => {
  const quote = "Implement durable workflow recovery.";
  const prefix = "🧭 Authored source context.\n";
  const description = `${prefix}${quote}\nRetain this final source context.`;
  const posting = await json<Posting>(api, "post", "/v1/jobs/capture", {
    url: "https://example.com/jobs/unique-quote-binding",
    title: "Synthetic Quote Binding Engineer", company: "Synthetic Source Company", description,
  });
  const request = { expected_posting_revision: posting.revision, expected_revision: 0 };
  const first = api.post(`/v1/jobs/${posting.job_id}/requirements`, { data: request });
  const extractionCall = await modelCall(app, "requirements.extract");
  expect(extractionCall.body["prompt_version"]).toBe(EXTRACTION_PROMPT_VERSION);
  expect(extractionCall.body["instructions"]).toContain("A topic mentioned only as something an interviewer will ask about does not establish a separate role demand");
  expect(extractionCall.body["instructions"]).toContain("Extract an independently stated responsibility or candidate qualification wherever it appears");
  expect(extractionCall.body["instructions"]).toContain("return separate capabilities with their own definitions and direct evidence");
  const schema = extractionCall.body["response_schema"] as { properties: Record<string, unknown> };
  expect(schema.properties).not.toHaveProperty("quotes");
  expect(schema.properties).toHaveProperty("language");
  expect(extractionCall.body["instructions"]).toContain("context.posting_evidence_passages");
  const rationale = "The stated implementation work requires the capability to build recovery into workflows.";
  const selected = typedExtraction(extractionCall, { requirements: [{ localId: "leadership", text: quote, basis: "explicit_and_inferred", rationale }] });
  extractionCall.reply(selected);
  const uncertain = await modelCall(app, "requirements.match_catalog");
  const invalidBinding = qualifiedCatalogMatching(uncertain, { leadership: { verdict: "uncertain" } });
  invalidBinding.decisions[0]!.evidence_ref = "unowned-passage";
  uncertain.reply(invalidBinding);
  expect((await first).status()).toBe(422);

  // Repeat the exact public command after the explicit refusal. The accepted
  // extraction is reused through its raw gateway receipt; matching is fresh.
  const retried = api.post(`/v1/jobs/${posting.job_id}/requirements`, { data: request });
  const matching = await modelCall(app, "requirements.match_catalog");
  matching.reply(catalogMatching(matching, { leadership: { verdict: "new" } }));
  const response = await retried;
  expect(response.status(), await response.text()).toBe(200);
  const accepted = await response.json() as Requirements;
  expect(accepted.requirements[0]).toMatchObject({ basis: "explicit_and_inferred", rationale });
  expect(accepted.requirements[0]!.spans).toEqual([{ start: Array.from(prefix).length, end: Array.from(prefix).length + quote.length, quote }]);
  expect(app.external.calls.filter((call) => call.path === "/model").map((call) => call.body["operation"])).toEqual([
    "requirements.extract", "requirements.match_catalog", "requirements.match_catalog",
  ]);

  // Each explicitly forced refresh receives the same source and its own receipt.
  // The gateway must refuse both missing rationales before they reach normalization.
  for (const basis of ["inferred", "explicit_and_inferred"] as const) {
    const before = app.external.calls.length;
    const refresh = api.post(`/v1/jobs/${posting.job_id}/requirements`, { data: { ...request, expected_revision: accepted.revision, force: true } });
    const call = await modelCall(app, "requirements.extract");
    call.reply(typedExtraction(call, { requirements: [{ localId: "leadership", text: quote, basis, rationale: null }] }));
    const refused = await refresh;
    expect(refused.status()).toBe(502);
    expect(await refused.json()).toMatchObject({ error: { code: "model_schema_violation" } });
    const preserved = await json<Requirements>(api, "get", `/v1/jobs/${posting.job_id}/requirements`);
    expect(preserved.requirements).toEqual(accepted.requirements);
    expect(app.external.calls.slice(before).map((entry) => entry.body["operation"])).toEqual(["requirements.extract"]);
  }
});

test("posting passage selections bind repeated text to the chosen occurrence and preserve accepted requirements on invalid references", async ({ api, app }) => {
  const quote = "Maintain exact workflow recovery.";
  const denseLines = Array.from({ length: 260 }, (_, index) => `Separate posting line ${index + 1}.`).join("\r");
  const description = `${quote}\u2028A separate sentence.${"\n".repeat(257)}${quote}\r${denseLines}`;
  const posting = await json<Posting>(api, "post", "/v1/jobs/capture", {
    url: "https://example.com/jobs/quote-selection-refusal",
    title: "Synthetic Quote Refusal Engineer", company: "Synthetic Source Company",
    description,
  });
  const initial = api.post(`/v1/jobs/${posting.job_id}/requirements`, { data: { expected_posting_revision: posting.revision, expected_revision: 0 } });
  const initialCall = await modelCall(app, "requirements.extract");
  const initialChoice = authoredTypedExtraction(initialCall, { requirements: [{ localId: "leadership", text: quote }] });
  const passages = (initialCall.body["context"] as { posting_evidence_passages: Record<string, { start: number }> }).posting_evidence_passages;
  expect(Object.keys(passages).length).toBeGreaterThan(240);
  const secondOffset = description.lastIndexOf(quote);
  const second = Object.entries(passages).find(([, span]) => span.start === secondOffset);
  expect(second).toBeDefined();
  Object.assign(initialChoice.requirements[0]!, { evidence_refs: [second![0]], priority_evidence_refs: [second![0]] });
  initialCall.reply(initialChoice);
  await novel(app);
  const initialResponse = await initial;
  expect(initialResponse.status(), await initialResponse.text()).toBe(200);
  const accepted = await initialResponse.json() as Requirements;
  expect(accepted.requirements[0]!.spans).toEqual([{ start: secondOffset, end: secondOffset + quote.length, quote }]);
  const failures = [
    { fault: "foreign", status: 422, code: "foreign_or_duplicate_evidence_id" },
    { fault: "duplicate", status: 422, code: "foreign_or_duplicate_evidence_id" },
    { fault: "authored quote", status: 502, code: "model_schema_violation" },
  ] as const;
  for (const { fault, status, code } of failures) {
    const before = app.external.calls.length;
    const refreshing = api.post(`/v1/jobs/${posting.job_id}/requirements`, {
      data: { expected_posting_revision: posting.revision, expected_revision: accepted.revision, force: true },
    });
    const call = await modelCall(app, "requirements.extract");
    const choice = authoredTypedExtraction(call, { requirements: [{ localId: "leadership", text: quote }] });
    const demand = choice.requirements[0]!;
    if (fault === "foreign") demand.evidence_refs = ["foreign-unowned-passage"];
    if (fault === "duplicate") demand.evidence_refs = [...demand.evidence_refs, ...demand.evidence_refs];
    call.reply(fault === "authored quote" ? { ...choice, quotes: [{ quote, start: 0, end: quote.length }] } : choice);
    const response = await refreshing;
    expect(response.status(), await response.text()).toBe(status);
    expect(await response.json()).toMatchObject({ error: { code } });
    const retained = await json<Requirements>(api, "get", `/v1/jobs/${posting.job_id}/requirements`);
    expect(retained.revision).toBe(accepted.revision);
    expect(retained.requirements).toEqual(accepted.requirements);
    expect(app.external.calls.slice(before).map((entry) => entry.body["operation"])).toEqual(["requirements.extract"]);
  }
});

test("one catalog determination resolves the full posting batch and more than twelve canonical meanings", async ({
  api,
  app,
}) => {
  const clauses = [
    "Design network routing.", "Manage database recovery.", "Operate container clusters.",
    "Build deployment pipelines.", "Implement access controls.", "Lead incident response.",
    "Review service architecture.", "Manage cloud capacity.", "Build data ingestion.",
    "Implement payment processing.", "Develop mobile applications.", "Design API contracts.",
    "Operate search infrastructure.", "Lead engineering hiring.", "Maintain workflow recovery.",
  ];
  const localIds = clauses.map((_, index) => index === 0 ? "x".repeat(120) : `capability-${index + 1}`);
  const seed = await json<Posting>(api, "post", "/v1/jobs/capture", {
    url: "https://example.com/jobs/full-catalog",
    title: "Synthetic Engineering Leader",
    company: "Synthetic Catalog Company",
    description: clauses.join("\n"),
  });
  const pending = api.post(`/v1/jobs/${seed.job_id}/requirements`, {
    data: { expected_posting_revision: seed.revision, expected_revision: 0 },
  });
  const extracting = await modelCall(app, "requirements.extract");
  extracting.reply(typedExtraction(extracting, { requirements: clauses.map((text, index) => ({
    localId: localIds[index]!, text,
  })) }));
  const seedMatching = await modelCall(app, "requirements.match_catalog");
  expect(
    catalogContext(seedMatching).incoming,
  ).toHaveLength(15);
  expect(catalogContext(seedMatching).incoming[0]!.model_source_id).toBe("incoming:" + localIds[0]!);
  seedMatching.reply(
    catalogMatching(
      seedMatching,
      Object.fromEntries(
        clauses.map((_, index) => [
          localIds[index]!,
          { verdict: "new" as const },
        ]),
      ),
    ),
  );
  const seedResponse = await pending;
  expect(seedResponse.status(), await seedResponse.text()).toBe(200);
  const initial: Requirements = await seedResponse.json();
  expect(initial.requirements).toHaveLength(15);
  const targetId = initial.requirements[14]!.requirement_id;
  const catalog = await json<{ total: number; requirements: unknown[] }>(
    api,
    "get",
    "/v1/requirements?limit=5&offset=10",
  );
  expect(catalog.total).toBe(15);
  expect(catalog.requirements).toHaveLength(5);

  const descriptions = [
    "Maintain durable workflow recovery.",
    "Own the incident recovery program for a global service.",
    "Be accountable for the same global service incident recovery program.",
  ];
  const posting = await json<Posting>(api, "post", "/v1/jobs/capture", {
    url: "https://example.com/jobs/full-batch-reuse",
    title: "Synthetic Engineering Leader",
    company: "Synthetic Batch Company",
    description: descriptions.join("\n"),
  });
  const before = app.external.calls.length;
  const updating = api.post(`/v1/jobs/${posting.job_id}/requirements`, {
    data: { expected_posting_revision: posting.revision, expected_revision: 0 },
  });
  const batch = await modelCall(app, "requirements.extract");
  batch.reply(typedExtraction(batch, { requirements: descriptions.map((text, index) => ({
    localId: ["existing", "new-primary", "new-paraphrase"][index]!, text,
    definition: index === 0 ? "Maintain workflow recovery" : "Own global service incident recovery",
  })) }));
  const firstComparison = await modelCall(app, "requirements.match_catalog");
  const shortlist = (firstComparison.body.context as { scope: string }).scope === "shortlist";
  if (shortlist) firstComparison.reply(qualifiedCatalogMatching(firstComparison, {
    existing: { verdict: "uncertain" }, "new-primary": { verdict: "new" }, "new-paraphrase": { verdict: "equivalent", incomingLocalId: "new-primary" },
  }));
  const matching = shortlist ? await modelCall(app, "requirements.match_catalog") : firstComparison;
  const context = catalogContext(matching);
  expect(context.candidates).toHaveLength(15);
  expect(context.incoming).toHaveLength(3);
  const sourceIds = new Set(sources(matching).map(source => source.source_id));
  for (const candidate of context.candidates)
    expect(sourceIds.has(`requirement:${candidate.requirement_id}:${candidate.revision}`)).toBe(true);
  matching.reply(
    catalogMatching(matching, {
      existing: { verdict: "equivalent", requirementId: targetId },
      "new-primary": { verdict: "new" },
      "new-paraphrase": {
        verdict: "equivalent",
        incomingLocalId: "new-primary",
      },
    }),
  );
  const response = await updating;
  expect(response.status(), await response.text()).toBe(200);
  const accepted: Requirements = await response.json();
  expect(accepted.requirements.map((row) => row.requirement_id)).toEqual([
    targetId,
    accepted.requirements[1]!.requirement_id,
  ]);
  expect(accepted.requirements[1]!.requirement_id).not.toBe(targetId);
  const receiptIds = accepted.requirements.flatMap((row) =>
    row.provenance.resolution.map((receipt) => receipt.receipt_id),
  );
  expect(receiptIds).toHaveLength(2);
  expect(accepted.requirements[1]!.spans.map(span => span.quote)).toEqual(descriptions.slice(1));
  expect(new Set(receiptIds).size).toBe(1);
  expect(receiptIds[0]).toBeTruthy();
  for (const row of accepted.requirements) {
    expect(row.provenance.catalog_matching).toMatchObject({
      candidate_count: 15,
      catalog_revision: context.catalog_revision,
    });
    expect(row.provenance.resolution[0]).toMatchObject({
      provider: matching.body["provider"],
      model: matching.body["model"],
      lane: matching.body["lane"],
    });
  }
  expect(
    (await json<{ total: number }>(api, "get", "/v1/requirements")).total,
  ).toBe(16);
  expect(
    app.external.calls.slice(before).map((call) => call.body["operation"]),
  ).toEqual(["requirements.extract", "requirements.match_catalog", ...(shortlist ? ["requirements.match_catalog"] : [])]);
  const beforeRetry = app.external.calls.length;
  const unchanged = await json<Requirements>(
    api,
    "post",
    `/v1/jobs/${posting.job_id}/requirements`,
    {
      expected_posting_revision: posting.revision,
      expected_revision: accepted.revision,
    },
  );
  expect(unchanged.requirements).toEqual(accepted.requirements);
  expect(app.external.calls).toHaveLength(beforeRetry);
});

for (const defect of [
  "unknown field",
  "unknown category",
  "incoming reuse ID",
  "foreign source",
  "foreign segment",
  "uncertain",
  "stale revision",
  "provider unavailable",
] as const) {
  test(`catalog ${defect} preserves the accepted requirement IDs`, async ({
    api,
    app,
  }) => {
    const posting = await json<Posting>(api, "post", "/v1/jobs/capture", {
      url: `https://example.com/jobs/catalog-${defect.replaceAll(" ", "-")}`,
      title: "Synthetic Engineering Leader",
      company: "Synthetic Validation Company",
      description: "Lead engineering teams through service incidents.",
    });
    const first = api.post(`/v1/jobs/${posting.job_id}/requirements`, {
      data: {
        expected_posting_revision: posting.revision,
        expected_revision: 0,
      },
    });
    const initial = await modelCall(app, "requirements.extract");
    initial.reply(extraction(initial, "Lead engineering incident response"));
    await novel(app);
    const initialResponse = await first;
    expect(initialResponse.status(), await initialResponse.text()).toBe(200);
    const accepted: Requirements = await initialResponse.json();
    const before = app.external.calls.length;
    const refresh = api.post(`/v1/jobs/${posting.job_id}/requirements`, {
      data: {
        expected_posting_revision: posting.revision,
        expected_revision: accepted.revision,
        force: true,
      },
    });
    const refreshed = await modelCall(app, "requirements.extract");
    refreshed.reply(extraction(refreshed, "Lead engineering incident response"));
    const matching = await modelCall(app, "requirements.match_catalog");
    const value = qualifiedCatalogMatching(matching, {
      leadership: { verdict: "equivalent", requirementId: accepted.requirements[0]!.requirement_id },
    });
    const decision = value.decisions[0]!;
    if (defect === "unknown field") matching.reply({ ...value, unrequested: true });
    if (defect === "unknown category") matching.reply({ decisions: [{ ...decision, verdict: "approximately_skill" }] });
    if (defect === "incoming reuse ID") matching.reply({ decisions: [{ ...decision, target: "incoming:leadership" }] });
    if (defect === "foreign source") matching.reply({ decisions: [{ ...decision, local_id: "unrecorded" }] });
    if (defect === "foreign segment") matching.reply({ decisions: [{ ...decision, evidence_ref: "foreign" }] });
    if (defect === "uncertain") matching.reply(qualifiedCatalogMatching(matching, { leadership: { verdict: "uncertain" } }));
    if (defect === "stale revision") matching.reply({ decisions: [{ ...decision, target: decision.target!.replace(/:1$/, ":2") }] });
    if (defect === "provider unavailable") matching.respond({ error: "synthetic_provider_unavailable" }, 503);
    const repairsTarget = defect === "incoming reuse ID" || defect === "stale revision";
    if (repairsTarget) {
      const repair = await modelCall(app, "requirements.match_catalog");
      expect(repair.body.prompt_version).toBe("requirements-qualified-target-repair-v1");
      expect(qualifiedCatalogContext(repair, ["requirements-qualified-target-repair-v1"]).incoming.map(row => row.local_id)).toEqual(["leadership"]);
      const repeated = qualifiedCatalogMatching(repair, { leadership: { verdict: "uncertain" } }).decisions[0]!;
      repair.reply({ decisions: [{ ...repeated, verdict: "equivalent", target: defect === "incoming reuse ID"
        ? "incoming:leadership" : decision.target!.replace(/:1$/, ":2") }] });
    }
    const result = await refresh;
    expect(result.status(), await result.text()).toBe(
      ["unknown field", "unknown category", "provider unavailable"].includes(defect) ? 502 : 422,
    );
    if (defect === "provider unavailable") {
      const error = (await result.json()).error;
      expect(error).toMatchObject({ code: "model_provider_failed", details: { receiptId: expect.any(String) } });
      expect(await json(api, "get", `/v1/jobs/${posting.job_id}/requirements/attempts/latest`)).toMatchObject({
        state: "blocked", failure_code: error.code, failure_details: { receiptId: error.details.receiptId },
      });
    }
    if (defect === "foreign segment")
      expect(await result.json()).toMatchObject({ error: { code: "missing_source_citation" } });
    if (defect === "uncertain" || repairsTarget)
      expect(await result.json()).toMatchObject({ error: { code: "requirements_partial_preserves_complete" } });
    const retained = await json<Requirements>(
      api,
      "get",
      `/v1/jobs/${posting.job_id}/requirements`,
    );
    expect(retained.requirements).toEqual(accepted.requirements);
    expect(retained.revision).toBe(accepted.revision);
    expect(
      (await json<{ total: number }>(api, "get", "/v1/requirements")).total,
    ).toBe(1);
    expect(
      app.external.calls.slice(before).map((call) => call.body["operation"]),
    ).toEqual(["requirements.extract", "requirements.match_catalog", ...(repairsTarget ? ["requirements.match_catalog"] : [])]);
  });
}

test("full fallback transports 595 versioned candidates once for 23 outstanding criteria and preserves prior artifacts on refusal", async ({
  api, app,
}, info) => {
  test.setTimeout(240_000);
  const { profile } = await createBaseline(api);
  const first = await captureReusePosting(api, "large-target", "Lead service restoration.");
  const path = `/v1/jobs/${first.job_id}/requirements`;
  const refreshing = api.post(path, { data: { expected_posting_revision: first.revision, expected_revision: 0 } });
  const initial = await modelCall(app, "requirements.extract");
  initial.reply(extraction(initial, "Lead service restoration."));
  await novel(app);
  const original = await refreshing;
  expect(original.status(), await original.text()).toBe(200);
  const accepted: Requirements = await original.json();
  const resume = await acceptBaseline(api, first.job_id, profile.profileVersion);
  const pdfPath = `/v1/resumes/${resume.resume_id}/export?format=pdf&accepted=true`;
  const pdf = await api.get(pdfPath);
  expect(pdf.ok()).toBe(true);
  const acceptedPdf = await pdf.body();

  // Each inventory entry originates from a real accepted posting, through the public matching operation.
  for (let group = 0; group < 6; group++) {
    const rows = Array.from({ length: 99 }, (_, i) => ({
      localId: `fixture-${group}-${i}`, text: `Operate fixture ${group}-${i} in a controlled environment and verify its recorded service history.`,
    }));
    const job = await captureReusePosting(api, "catalog-seed-" + group, rows.map(row => row.text).join("\n"));
    const pending = api.post(`/v1/jobs/${job.job_id}/requirements`, { data: { expected_posting_revision: job.revision, expected_revision: 0 } });
    const extracted = await modelCall(app, "requirements.extract");
    extracted.reply(typedExtraction(extracted, { requirements: rows }));
    const replies = Object.fromEntries(rows.map(row => [row.localId, { verdict: "new" as const }]));
    const matching = await modelCall(app, "requirements.match_catalog");
    matching.reply(qualifiedCatalogMatching(matching, replies));
    if ((matching.body.context as { scope: string }).scope === "shortlist") {
      const fallback = await modelCall(app, "requirements.match_catalog");
      fallback.reply(qualifiedCatalogMatching(fallback, replies));
    }
    const result = await pending;
    expect(result.status(), await result.text()).toBe(200);
  }
  expect(await json(api, "get", "/v1/requirements")).toMatchObject({ total: 595 });
  const rows = Array.from({ length: 23 }, (_, i) => ({
    localId: "outstanding-" + i, text: `Prepare the service audit for procedure ${i} and document the responsible owner.`,
  }));
  const changed = await json<Posting>(api, "patch", `/v1/jobs/${first.job_id}`, {
    expectedRevision: first.revision, description: rows.map(row => row.text).join("\n"),
  });
  const refreshingAgain = api.post(path, { data: { expected_posting_revision: changed.revision, expected_revision: accepted.revision } });
  const extracted = await modelCall(app, "requirements.extract");
  extracted.reply(typedExtraction(extracted, { requirements: rows }));
  const attempt = await modelCall(app, "requirements.match_catalog");
  const shortlist = (attempt.body.context as { scope: string }).scope === "shortlist";
  if (shortlist) attempt.reply(qualifiedCatalogMatching(attempt, Object.fromEntries(rows.map(row => [row.localId, { verdict: "uncertain" }]))));
  const full = shortlist ? await modelCall(app, "requirements.match_catalog") : attempt;
  const context = full.body.context as { candidate_scope: string; candidates: { source_id: string }[]; incoming: Record<string, unknown>[] };
  expect(context.candidate_scope).toBe("all_supplied_candidates");
  expect(context.candidates).toHaveLength(595);
  expect(context.incoming).toHaveLength(23);
  expect(context.incoming.every(row => !Object.hasOwn(row, "candidate_source_ids"))).toBe(true);
  const supplied = new Set(modelSources(full).map(source => source.source_id));
  expect(context.candidates.every(row => supplied.has(row.source_id))).toBe(true);
  const bytes = Buffer.byteLength(JSON.stringify(full.body));
  expect(bytes).toBeLessThan(1024 * 1024);
  await info.attach("full-catalog-transport", { contentType: "application/json", body: JSON.stringify({ bytes, candidates: 595, inputs: 23 }) });
  full.respond({ error: "Synthetic refusal" }, 503);
  const refused = await refreshingAgain;
  expect(refused.status(), await refused.text()).toBe(502);
  const error = (await refused.json()).error;
  expect(error).toMatchObject({ code: "model_provider_failed", details: { receiptId: expect.any(String) } });
  expect(await json(api, "get", path)).toMatchObject({ revision: accepted.revision, requirements: accepted.requirements, stale: true });
  const retained = await api.get(pdfPath);
  expect(retained.ok()).toBe(true);
  expect(await retained.body()).toEqual(acceptedPdf);

  const callsBefore = app.external.calls.length;
  const blocked = await api.post(path, { data: { expected_posting_revision: changed.revision, expected_revision: accepted.revision, force: true } });
  expect(blocked.status(), await blocked.text()).toBe(409);
  expect(await blocked.json()).toMatchObject({ error: { code: "spend_accounting_unresolved" } });
  expect(app.external.calls).toHaveLength(callsBefore);
});
