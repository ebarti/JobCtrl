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
  catalogSource,
  EXTRACTION_PROMPT_VERSION,
  memberRoots,
  modelSources,
  REFRESH_NORMALIZATION_PROMPT_VERSION,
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
    requirements: [{ localId: "leadership", text: sources(call)[0]!.text, definition }],
    ...(support === "unsupported" ? { status: "needs_review" as const, classification: "uncertain" as const } : {}),
  });
}

async function novel(app: ApplicationStack) {
  const call = await modelCall(app, "requirements.match_catalog");
  call.reply(catalogMatching(call, { leadership: { verdict: "new" } }));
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
  const compare = await modelCall(app, "requirements.match_catalog");
  compare.reply(
    catalogMatching(compare, {
      leadership: { verdict: "equivalent", requirementId: originalId },
    }),
  );
  const reused = await pendingReuse;
  expect(reused.status(), await reused.text()).toBe(200);
  expect(
    ((await reused.json()) as Requirements).requirements[0]!.requirement_id,
  ).toBe(originalId);
  expect(
    app.external.calls.slice(beforeReuse).map((call) => call.body["operation"]),
  ).toEqual(["requirements.extract", "requirements.match_catalog"]);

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
  uncertain.reply(catalogMatching(uncertain, { leadership: { verdict: "uncertain" } }));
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
  const initialChoice = typedExtraction(initialCall, { requirements: [{ localId: "leadership", text: quote }] });
  const passages = (initialCall.body["context"] as { posting_evidence_passages: Record<string, { start: number }> }).posting_evidence_passages;
  expect(Object.keys(passages).length).toBeGreaterThan(240);
  const secondOffset = description.lastIndexOf(quote);
  const second = Object.entries(passages).find(([, span]) => span.start === secondOffset);
  expect(second).toBeDefined();
  initialChoice.requirements[0]!.evidence_refs = [second![0]];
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
    const choice = typedExtraction(call, { requirements: [{ localId: "leadership", text: quote }] });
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
  expect(catalogContext(seedMatching).members.some((row) => row.member_id === "incoming:" + localIds[0]!)).toBe(true);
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
  const matching = await modelCall(app, "requirements.match_catalog");
  const context = catalogContext(matching);
  expect(context.candidates).toHaveLength(15);
  expect(context.incoming).toHaveLength(3);
  for (const candidate of context.candidates) {
    const member = context.members.find((row) => row.requirement_id === candidate.requirement_id && row.revision === candidate.revision);
    expect(member).toBeTruthy();
    expect(
      sources(matching).find(
        (row) => row.source_id === member!.source_id,
      ),
    ).toBeTruthy();
  }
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
    accepted.requirements[1]!.requirement_id,
  ]);
  expect(accepted.requirements[1]!.requirement_id).not.toBe(targetId);
  const receiptIds = accepted.requirements.flatMap((row) =>
    row.provenance.resolution.map((receipt) => receipt.receipt_id),
  );
  expect(receiptIds).toHaveLength(3);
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
  ).toEqual(["requirements.extract", "requirements.match_catalog"]);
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
  test(`catalog ${defect} preserves the accepted requirement IDs without fallback`, async ({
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
    const value = catalogMatching(matching, {
      leadership: {
        verdict: "equivalent",
        requirementId: accepted.requirements[0]!.requirement_id,
      },
    });
    const { groupId, slot: capability } = memberRoots(value)[0]!;
    if (defect === "incoming reuse ID") {
      const input = catalogContext(matching);
      const incoming = input.incoming[0]!.model_source_id;
      const retained = input.members.find(row => row.member_id === accepted.requirements[0]!.requirement_id)!.source_id;
      const schema = matching.body["response_schema"] as { $defs: {
        MemberSlots: { properties: Record<string, unknown> };
        RetainedCapabilitySource: { enum: string[] };
      } };
      expect(schema.$defs.MemberSlots.properties).toEqual({ [incoming]: { $ref: "#/$defs/MemberSlotsValue" } });
      expect(schema.$defs.RetainedCapabilitySource.enum).toEqual([retained]);
      expect(capability).toMatchObject({ kind: "reuse", retained_source_id: retained });
      matching.reply({ ...value, capability_groups: { ...value.capability_groups,
        [groupId]: { ...capability, retained_source_id: incoming } } });
    }
    if (defect === "unknown field")
      matching.reply({ ...value, unrequested: true });
    if (defect === "unknown category")
      matching.reply({
        ...value,
        capability_groups: { ...value.capability_groups, [groupId]: { ...capability, category: "approximately_skill" } },
      });
    if (defect === "foreign source")
      matching.reply({
        ...value,
        capability_groups: { ...value.capability_groups, [groupId]: {
            ...capability,
            citations: [
              { ...capability.citations[0]!, source_id: "unrecorded:foreign" },
              ...capability.citations.slice(1),
            ],
          } },
      });
    if (defect === "foreign segment") {
      const [inventory, incoming] = capability.citations;
      if (!inventory || !incoming || !("path_id" in incoming)) throw new Error("Expected source-local citation paths");
      expect(incoming.source_id).not.toBe(inventory.source_id);
      matching.reply({
        ...value,
        capability_groups: { ...value.capability_groups, [groupId]: {
            ...capability,
            citations: [{ source_id: inventory.source_id, path_id: incoming.path_id }, ...capability.citations.slice(1)],
          } },
      });
    }
    if (defect === "uncertain")
      matching.reply(catalogMatching(matching, { leadership: { verdict: "uncertain" } }));
    if (defect === "stale revision")
      matching.reply({
        ...value,
        catalog_revision: value.catalog_revision - 1,
      });
    if (defect === "provider unavailable")
      matching.respond({ error: "synthetic_provider_unavailable" }, 503);
    const result = await refresh;
    expect(result.status(), await result.text()).toBe(
      defect === "unknown field" ||
        defect === "unknown category" ||
        defect === "incoming reuse ID" ||
        defect === "foreign source" ||
        defect === "provider unavailable"
        ? 502
        : defect === "stale revision"
          ? 409
          : 422,
    );
    if (defect === "provider unavailable") {
      const error = (await result.json()).error;
      expect(error).toMatchObject({ code: "model_provider_failed", details: { receiptId: expect.any(String) } });
      expect(await json(api, "get", `/v1/jobs/${posting.job_id}/requirements/attempts/latest`)).toMatchObject({
        state: "blocked", failure_code: error.code, failure_details: { receiptId: error.details.receiptId },
      });
    }
    if (defect === "incoming reuse ID") {
      expect(await result.json()).toMatchObject({ error: { code: "model_schema_violation" } });
    }
    if (defect === "foreign segment") {
      expect(await result.json()).toMatchObject({ error: { code: "foreign_citation_segment_id" } });
    }
    if (defect === "uncertain") {
      expect(await result.json()).toMatchObject({ error: { code: "requirements_consolidation_uncertain" } });
    }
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
    ).toEqual(["requirements.extract", "requirements.match_catalog"]);
  });
}

test("a complete catalog above one MiB reaches the provider and a refusal preserves acceptance", async ({
  api,
  app,
}, info) => {
  const { profile } = await createBaseline(api);
  // This synthetic transport refusal leaves usage unknown. The follow-up tests
  // catalog admission independently of workspace spend enforcement.
  const settings = await json<{ revision: number }>(api, "get", "/v1/settings");
  await json(api, "patch", "/v1/settings", { expectedRevision: settings.revision, dailyBudgetUsd: 0 });
  const posting = await json<Posting>(api, "post", "/v1/jobs/capture", {
    url: "https://example.com/jobs/full-input-refusal",
    title: "Synthetic Engineering Leader",
    company: "Synthetic Payload Company",
    description: "Lead engineering teams through service incidents.",
  });
  const first = api.post(`/v1/jobs/${posting.job_id}/requirements`, {
    data: { expected_posting_revision: posting.revision, expected_revision: 0 },
  });
  const initial = await modelCall(app, "requirements.extract");
  initial.reply(extraction(initial, "Lead engineering incident response"));
  await novel(app);
  const initialResponse = await first;
  expect(initialResponse.status(), await initialResponse.text()).toBe(200);
  const accepted: Requirements = await initialResponse.json();

  const resume = await acceptBaseline(api, posting.job_id, profile.profileVersion);
  const pdfPath = `/v1/resumes/${resume.resume_id}/export?format=pdf&accepted=true`;
  const originalPdf = await api.get(pdfPath);
  expect(originalPdf.status(), await originalPdf.text()).toBe(200);
  const acceptedPdfBytes = await originalPdf.body();

  // Every condition is part of the posting, and the complete catalog
  // comparison must carry those qualifications for each relevant demand.
  const qualifiers = Array.from({ length: 24 }, (_, index) => ({
    dimension: `operating-condition-${index + 1}`,
    value: `Condition ${index + 1}: ${"Maintain documented ownership, reviewed recovery procedures, explicit source records and supervised operational changes. ".repeat(2)}`,
  }));
  const clauses = Array.from(
    { length: 100 },
    (_, index) =>
      `Own operational responsibility ${index + 1} under every stated operating condition.`,
  );
  const revisedDescription = [
    "Every responsibility below requires all of these conditions:",
    ...qualifiers.map((row) => row.value), ...clauses,
  ].join("\n");
  const revised = await json<Posting>(
    api,
    "patch",
    `/v1/jobs/${posting.job_id}`,
    {
      expectedRevision: posting.revision,
      description: revisedDescription,
    },
  );
  const refresh = () => api.post(`/v1/jobs/${posting.job_id}/requirements`, {
    data: {
      expected_posting_revision: revised.revision,
      expected_revision: accepted.revision,
      force: true,
    },
  });
  const conditions = qualifiers.map((row) => row.value).join(" ");
  const extracted = (call: ExternalCall, includeClause: boolean) => typedExtraction(call, { requirements: clauses.map((text, index) => ({
    localId: `responsibility-${index + 1}`, text,
    definition: `${text} ${conditions}`.slice(0, 2500),
    rationale: includeClause ? `${text} ${conditions}`.slice(0, 1990) : conditions.slice(0, 1900),
    sourceNote: includeClause ? `${text} ${conditions.slice(-1900)}` : conditions.slice(-1900),
  })) });
  const repeatedRequest = refresh();
  const repeated = await modelCall(app, "requirements.extract");
  repeated.reply(extracted(repeated, false));
  const packed = await modelCall(app, "requirements.match_catalog");
  expect(packed.body["prompt_version"]).toBe(REFRESH_NORMALIZATION_PROMPT_VERSION);
  const context = catalogContext(packed);
  expect(context.members).toHaveLength(101);
  expect(context.incoming).toHaveLength(100);
  const sentBytes = Buffer.byteLength(JSON.stringify(packed.body));
  expect(modelSources(packed).every((source) => typeof source.text === "object")).toBe(true);
  const offered = (packed.body["context"] as { citation_segments: Record<string, [number, number]> }).citation_segments;
  expect(Object.values(offered).every(([, first]) => Number.isSafeInteger(first) && first > 0)).toBe(true);
  const originalSourceBytes = modelSources(packed).reduce((total, source) =>
    total + Buffer.byteLength(JSON.stringify(catalogSource(packed, source.source_id))), 0);
  expect(sentBytes).toBeLessThan(1024 * 1024);
  expect(originalSourceBytes).toBeGreaterThan(1024 * 1024);
  await info.attach("complete-catalog-size", { contentType: "application/json", body: JSON.stringify({ sentBytes, originalSourceBytes }) });
  // A settled, incomplete partition cannot publish these requirements.
  packed.reply({ status: "needs_review", catalog_revision: context.catalog_revision });
  expect(await (await repeatedRequest).json()).toMatchObject({ error: { code: "model_schema_violation" } });

  const distinctRequest = refresh();
  const distinct = await modelCall(app, "requirements.extract");
  distinct.reply(extracted(distinct, true));
  const distinctComparison = await modelCall(app, "requirements.match_catalog");
  const distinctContext = catalogContext(distinctComparison);
  expect(distinctContext.incoming).toHaveLength(100);
  const distinctBytes = Buffer.byteLength(JSON.stringify(distinctComparison.body));
  expect(distinctBytes).toBeLessThan(1024 * 1024);
  await info.attach("distinct-complete-catalog-size", { contentType: "application/json", body: JSON.stringify({ distinctBytes }) });
  distinctComparison.reply({ status: "needs_review", catalog_revision: distinctContext.catalog_revision });
  expect(await (await distinctRequest).json()).toMatchObject({ error: { code: "model_schema_violation" } });

  // Build enough distinct accepted meanings to cross the previous local
  // one MiB cutoff without relying on unrelated historical posting bodies.
  for (let batch = 1; batch <= 4; batch++) {
    const rows = Array.from({ length: 50 }, (_, index) => {
      const fixture = `Synthetic fixture ${batch}-${index + 1}`;
      const text = `Lead and verify ${fixture}. ${Array.from({ length: 21 }, (_, step) =>
        `For ${fixture}, independently verify checkpoint ${step + 1} and record the specified handover owner.`).join(" ")}`.slice(0, 1180);
      return { localId: `fixture-${index + 1}`, text, name: fixture,
        definition: `${text} The authored scope retains these checkpoints: ${text}` };
    });
    const retainedPosting = await captureReusePosting(api, `full-input-retained-${batch}`, rows.map(row => row.text).join("\n"));
    const pending = api.post(`/v1/jobs/${retainedPosting.job_id}/requirements`, {
      data: { expected_posting_revision: retainedPosting.revision, expected_revision: 0 },
    });
    const seedExtraction = await modelCall(app, "requirements.extract");
    seedExtraction.reply(typedExtraction(seedExtraction, { requirements: rows }));
    const seedMatching = await modelCall(app, "requirements.match_catalog");
    seedMatching.reply(catalogMatching(seedMatching, Object.fromEntries(rows.map(row => [row.localId, { verdict: "new" }]))));
    const seeded = await pending;
    expect(seeded.status(), await seeded.text()).toBe(200);
  }
  const retainedCandidateCount = 201;
  const before = app.external.calls.length;
  const uniqueRequest = refresh();
  const extracting = await modelCall(app, "requirements.extract");
  const result = extracted(extracting, true);
  expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(1024 * 1024);
  extracting.reply(result);
  const largeComparison = await modelCall(app, "requirements.match_catalog");
  const completeContext = catalogContext(largeComparison);
  expect(completeContext.candidates).toHaveLength(retainedCandidateCount);
  expect(completeContext.incoming).toHaveLength(100);
  const completeBytes = Buffer.byteLength(JSON.stringify(largeComparison.body));
  expect(completeBytes).toBeGreaterThan(1024 * 1024);
  await info.attach("large-complete-catalog-size", { contentType: "application/json", body: JSON.stringify({ completeBytes }) });
  largeComparison.respond({ error: "Synthetic provider refusal" }, 503);
  const response = await uniqueRequest;
  expect(response.status(), await response.text()).toBe(502);
  const error = (await response.json()).error;
  expect(error).toMatchObject({ code: "model_provider_failed", details: { receiptId: expect.any(String) } });
  const latest = (id: string) => json(api, "get", `/v1/jobs/${id}/requirements/attempts/latest`);
  expect(await latest(posting.job_id)).toMatchObject({ state: "blocked", failure_code: error.code, failure_details: error.details });
  const retained = await json<Requirements>(
    api,
    "get",
    `/v1/jobs/${posting.job_id}/requirements`,
  );
  expect(retained.requirements).toEqual(accepted.requirements);
  const retainedPdf = await api.get(pdfPath);
  expect(retainedPdf.status(), await retainedPdf.text()).toBe(200);
  expect(await retainedPdf.body()).toEqual(acceptedPdfBytes);
  expect(retained.revision).toBe(accepted.revision);
  expect(retained.stale).toBe(true);
  expect(
    (await json<{ total: number }>(api, "get", "/v1/requirements")).total,
  ).toBe(retainedCandidateCount);
  expect(
    app.external.calls.slice(before).map((call) => call.body["operation"]),
  ).toEqual(["requirements.extract", "requirements.match_catalog"]);

  const fresh = await captureReusePosting(api, "full-input-first-attempt", revisedDescription);
  expect(await latest(fresh.job_id)).toBeNull();
  const beforeFirst = app.external.calls.length;
  const attempt = () => api.post(`/v1/jobs/${fresh.job_id}/requirements`, {
    data: { expected_posting_revision: fresh.revision, expected_revision: 0, force: true },
  });
  const blocked = await attempt();
  expect(blocked.status(), await blocked.text()).toBe(409);
  expect(await blocked.json()).toMatchObject({ error: { code: "spend_accounting_unresolved" } });
  expect(app.external.calls).toHaveLength(beforeFirst);
  // The earlier provider refusal did not settle spending. Explicitly select
  // unlimited monetary policy to exercise fresh work without inventing usage.
  const settings = await json<{ revision: number }>(api, "get", "/v1/settings");
  await json(api, "patch", "/v1/settings", { expectedRevision: settings.revision, dailyBudgetUsd: 0 });
  const attempting = attempt();
  const firstExtraction = await modelCall(app, "requirements.extract");
  firstExtraction.reply(extracted(firstExtraction, true));
  const firstMatching = await modelCall(app, "requirements.match_catalog");
  expect(Buffer.byteLength(JSON.stringify(firstMatching.body))).toBeGreaterThan(1024 * 1024);
  expect(catalogContext(firstMatching).incoming).toHaveLength(100);
  firstMatching.reply(catalogMatching(firstMatching, Object.fromEntries(clauses.map((_, index) =>
    [`responsibility-${index + 1}`, { verdict: "new" }]))));
  const firstAccepted = await attempting;
  expect(firstAccepted.status(), await firstAccepted.text()).toBe(200);
  expect((await firstAccepted.json() as Requirements).requirements).toHaveLength(100);
  expect(await latest(fresh.job_id)).toMatchObject({ job_id: fresh.job_id, state: "accepted", failure_code: null });
  expect(app.external.calls.slice(beforeFirst).map(call => call.body["operation"])).toEqual(["requirements.extract", "requirements.match_catalog"]);
});
