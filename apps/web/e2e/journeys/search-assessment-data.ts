import {
  action,
  test,
  expect,
  modelCall,
  type ApplicationStack,
  type ExternalCall,
} from "../harness/fixtures.js";
import type { Library } from "./core-data.js";
import { qualificationBatchDecision } from "./qualification-data.js";
import { catalogMatching, citeSources, modelSources, typedExtraction } from "./requirements-data.js";

// A predecessor-admitted Search can still own supplemental wording and posting checks.
export const previousSearchTest = test.extend({ sourceRevision: "34a953268a20a8c1e01a1897a166d9647b3d0ac2" });

export async function admitPreviousSearch(api: Parameters<typeof action>[0], app: ApplicationStack, payload: unknown) {
  let admitted!: Awaited<ReturnType<typeof action>>;
  const upgraded = await app.upgradeSource({ whileWorkerSuspended: async () => {
    admitted = await action(api, "discovery.search", payload);
  } });
  expect(upgraded.current).not.toBe(upgraded.previous);
  return admitted;
}

type Achievement = Library["roles"][number]["achievements"][number];

type SearchPosting = {
  url: string;
  title: string;
  company: string;
  description: string;
};

/** Current journey choices bound to the actual request's sources and IDs.
 * These external responses never replace a JobCtrl action or infer meaning. */
export async function servePostingAssessment(
  app: ApplicationStack,
  library: Library,
  posting: SearchPosting,
  {
    kind = "matched",
    qualificationAchievement,
    beforeFirstModel,
    beforeQualification,
    pageRequest,
    invalidEvidence = false,
    analysisExpected = true,
    extractionExpected = true,
    matchingExpected = true,
    qualificationExpected = true,
    achievementCount = 1,
    catalogDecision,
  }: {
    kind?: "matched" | "missing";
    qualificationAchievement?: Achievement;
    beforeFirstModel?: () => Promise<void>;
    beforeQualification?: (call: ExternalCall) => Promise<void>;
    pageRequest?: ExternalCall;
    invalidEvidence?: boolean;
    analysisExpected?: boolean;
    extractionExpected?: boolean;
    matchingExpected?: boolean;
    qualificationExpected?: boolean;
    achievementCount?: number;
    catalogDecision?: (call: ExternalCall) => unknown;
  } = {},
) {
  const page = pageRequest ?? await app.external.next();
  expect(page.path).toBe("/posting-page");
  expect(page.body).toEqual({ url: posting.url });
  const structured = {
    "@context": "https://schema.org",
    "@type": "JobPosting",
    url: posting.url,
    title: posting.title,
    description: posting.description,
    hiringOrganization: { "@type": "Organization", name: posting.company },
    jobLocationType: "TELECOMMUTE",
  };
  page.respond({
    finalUrl: posting.url,
    html: `<html><body><h1>${posting.title}</h1><p>${posting.company}</p><p>${posting.description}</p><a href="${posting.url}/apply">Apply</a></body></html>`,
    jsonLd: [structured],
    statusCode: 200,
    evidenceComplete: true,
    visibilityVerified: true,
  });

  const interpretation = await modelCall(app, "page_interpretation");
  await beforeFirstModel?.();
  const field = (value: string) => ({ value, citations: citeSources(interpretation, ["rendered_page"]), rationale: "Explicit interpretation of this authored current page." });
  interpretation.reply({ availability: field("active"), page_kind: field("posting"), access_state: field("clear"), apply_control: field("available") });

  const extraction = await modelCall(app, "posting_extraction");
  const inventory = (extraction.body["context"] as {
    line_inventory: { source_id: string; lines: { line_id: string }[] }[];
  }).line_inventory.find((row) => row.source_id === "posting:0:description")!;
  expect(inventory).toBeTruthy();
  const copied = (id: string, value: string) => ({ value, citations: citeSources(extraction, [id]), rationale: "Copy the exact current captured field." });
  extraction.reply({
    title: copied("posting:0:title", posting.title),
    employer: copied("posting:0:employer", posting.company),
    description: { source_id: inventory.source_id, first_line_id: inventory.lines[0]!.line_id, last_line_id: inventory.lines.at(-1)!.line_id, rationale: "Select this complete authored description.", value: null, citations: [] },
    location: copied("posting:0:location", "Remote"),
    salary: { value: "", citations: [], rationale: "No salary was authored." },
    application_url: copied("link:0:url", `${posting.url}/apply`),
    source_origins: [],
  });
  const quality = await modelCall(app, "description_quality");
  quality.reply({ verdict: "sufficient", confidence: "high", citations: citeSources(quality, ["description"]), rationale: "This authored source describes one complete role." });
  return serveSavedAssessment(app, library, { kind, invalidEvidence, analysisExpected, extractionExpected, matchingExpected, qualificationExpected, achievementCount,
    ...(qualificationAchievement ? { qualificationAchievement } : {}),
    ...(catalogDecision ? { catalogDecision } : {}), ...(beforeQualification ? { beforeQualification } : {}) });
}

export async function serveSavedAssessment(
  app: ApplicationStack,
  library: Library,
  { kind = "matched", invalidEvidence = false, beforeQualification, requirementId, analysisExpected = true, extractionExpected = true, matchingExpected = true, qualificationExpected = true,
    achievementCount = 1, catalogDecision, qualificationAchievement }: {
    kind?: "matched" | "missing";
    qualificationAchievement?: Achievement;
    invalidEvidence?: boolean;
    beforeQualification?: (call: ExternalCall) => Promise<void>;
    requirementId?: string;
    analysisExpected?: boolean;
    extractionExpected?: boolean;
    matchingExpected?: boolean;
    qualificationExpected?: boolean;
    achievementCount?: number;
    catalogDecision?: (call: ExternalCall) => unknown;
  } = {},
) {
  if (analysisExpected) {
    const analysis = await modelCall(app, "jobs.role_analysis");
    const posting = modelSources(analysis)[0]!;
    const statement = { text: posting.text, citations: citeSources(analysis, [posting.source_id]), uncertainty: "Only this current authored posting is considered." };
    analysis.reply({ role_framing: statement, inferred_seniority: { value: "unknown", citations: citeSources(analysis, [posting.source_id]), rationale: "The supplied source does not establish a level." }, ideal_candidate_narrative: statement, keywords: [] });
  }

  if (extractionExpected) {
    const extraction = await modelCall(app, "requirements.extract");
    const source = modelSources(extraction)[0]!;
    extraction.reply(typedExtraction(extraction, { requirements: [{ localId: "capability", text: source.text }] }));
  }
  if (matchingExpected) {
    const matching = await modelCall(app, "requirements.match_catalog");
    matching.reply(catalogDecision ? catalogDecision(matching) : catalogMatching(matching, { capability: requirementId
      ? { verdict: "equivalent", requirementId }
      : { verdict: "new" } }));
  }
  if (!qualificationExpected) return;

  return serveQualification(app, library, { kind, invalidEvidence, achievementCount,
    ...(qualificationAchievement ? { qualificationAchievement } : {}), ...(beforeQualification ? { beforeQualification } : {}) });
}

/** Discovery has already persisted the exact full description on current Search admissions. */
export async function serveSearchAssessment(app: ApplicationStack, library: Library, description: string,
  options: Omit<NonNullable<Parameters<typeof serveSavedAssessment>[2]>, "analysisExpected" | "extractionExpected"> = {}) {
  const extraction = await modelCall(app, "requirements.extract");
  expect(modelSources(extraction)[0]!.text).toBe(description);
  extraction.reply(typedExtraction(extraction, { requirements: [{ localId: "capability", text: description }] }));
  return serveSavedAssessment(app, library, { ...options, analysisExpected: false, extractionExpected: false });
}

export async function serveQualification(app: ApplicationStack, library: Library,
  { kind = "matched", invalidEvidence = false, beforeQualification, achievementCount = 1, qualificationAchievement }: {
    kind?: "matched" | "missing";
    qualificationAchievement?: Achievement;
    invalidEvidence?: boolean;
    beforeQualification?: (call: ExternalCall) => Promise<void>;
    achievementCount?: number;
  } = {}) {
  const qualification = await modelCall(app, "fit.qualification-batch");
  await beforeQualification?.(qualification);
  if (qualification.closed) return;
  const achievements = qualificationAchievement ? [qualificationAchievement] : library.roles[0]!.achievements.slice(0, achievementCount);
  expect(achievements).toHaveLength(achievementCount);
  const choice = qualificationBatchDecision(qualification, () => kind === "matched"
    ? { achievementIds: achievements.map((row) => row.achievement_id),
      evidenceSourceIds: achievements.map((row) => `evidence:${row.source_refs[0]!.source_id}`) }
    : { kind: "missing" });
  if (invalidEvidence) choice.requirements[0]!.evidence = [{ source_id: "foreign-unowned-evidence", quote: "A source that was never supplied." }];
  qualification.reply(choice);
}
