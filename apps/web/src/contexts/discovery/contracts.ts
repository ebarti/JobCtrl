import { z } from "zod";
import { DiscoverySettingsResponseSchema, ModelReceiptSchema } from "@jobctrl/contracts";
export const RoleFeedbackSchema = z.object({ ok: z.literal(true), suggestions: z.array(z.object({
  suggestionId: z.string(), status: z.enum(["pending", "approved", "declined"]),
  ruleKind: z.enum(["exact_title_exclusion", "target_role_review"]), titlePattern: z.string(), titleDisplay: z.string(), reason: z.string(),
  evidence: z.array(z.object({ source_id: z.string(), quote: z.string() }).passthrough()), provenance: ModelReceiptSchema,
  appliedFilter: z.object({ kind: z.literal("exact_title_exclusion"), literal: z.string() }).nullable().optional(),
}).passthrough()) }).passthrough();
export type RoleFeedback = z.infer<typeof RoleFeedbackSchema>;

const PostingRuleFieldSchema = z.enum(["employer", "description"]);
export const PostingRulePolicySchema = z.object({
  version: z.literal(1),
  rules: z.array(z.object({
    field: PostingRuleFieldSchema,
    effect: z.enum(["include", "exclude"]),
    literal: z.string().trim().min(1).max(250),
  })).max(40),
});
export const PostingRulePreviewSchema = z.object({
  ok: z.literal(true),
  revision: z.number().int().nonnegative(),
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  scanned: z.number().int().nonnegative(),
  changed: z.number().int().nonnegative(),
  matching: z.number().int().nonnegative(),
  offset: z.number().int().nonnegative(),
  jobs: z.array(z.object({
    jobId: z.string(), title: z.string(), employer: z.string().nullish(),
    wasFiltered: z.boolean(), wouldFilter: z.boolean(),
    matchedRules: z.array(z.number().int().positive()),
    unmetIncludes: z.array(PostingRuleFieldSchema), missingFields: z.array(PostingRuleFieldSchema),
  })),
});

export const DiscoverySettingsPythonSchema = DiscoverySettingsResponseSchema.extend({
  revision: z.number().int().nonnegative(),
  policyRevision: z.number().int().positive(),
  settings: DiscoverySettingsResponseSchema.shape.settings.extend({
    postingRulePolicy: PostingRulePolicySchema.default({ version: 1, rules: [] }),
  }).passthrough(),
  effectiveSettings: DiscoverySettingsResponseSchema.shape.effectiveSettings.passthrough(),
}).passthrough();

// Preview is a read of saved observations. A stored observation does not imply
// an estimated confidence, so absence remains unknown to the reader.
export const DiscoveryPreviewSchema = z.object({
  ok: z.literal(true), sourceId: z.string(),
  leads: z.array(z.object({
    candidateUrl: z.string(), title: z.string(), company: z.string().nullable(),
    location: z.string().nullable(), observedAt: z.string().nullish(), estimatedConfidence: z.number().nullable().optional(),
  }).passthrough()),
  sampleLimit: z.number().int().positive().optional(), generatedAt: z.string().optional(),
}).passthrough();
export type DiscoveryPreview = z.infer<typeof DiscoveryPreviewSchema>;
