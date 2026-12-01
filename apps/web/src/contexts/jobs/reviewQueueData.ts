import { z } from "zod";

const rowSchema = z.object({
  jobId: z.string(),
  title: z.string(),
  company: z.string().nullable(),
  location: z.string().nullable(),
  currentPostingRevision: z.number().int().positive(),
  postingRevision: z.number().int().positive(),
  jobStateRevision: z.number().int().positive(),
  reviewVersion: z.number().int().nonnegative(),
  decidedAt: z.string().nullable(),
  sourceId: z.string(),
  observedAt: z.string(),
});
export const pageSchema = z.object({ jobs: z.array(rowSchema), hasMore: z.boolean() });
export type ReviewRow = z.infer<typeof rowSchema>;
