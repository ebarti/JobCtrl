import { z } from "zod";

export const interviewsSearchSchema = z.object({
  q: z.string().max(200).catch(""),
  topic: z.string().max(100).catch(""),
  role: z.string().max(100).catch(""),
  source: z.string().max(100).catch(""),
  format: z.string().max(100).catch(""),
  mode: z.enum(["graph", "list"]).catch("list"),
  card: z.string().max(100).catch(""),
  job: z.string().max(200).catch(""),
  round: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/).optional().catch(undefined),
  edition: z.coerce.number().int().positive().optional().catch(undefined),
  activity: z.enum(["workbook", "rehearsal", "debrief"]).optional().catch(undefined),
  session: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/).optional().catch(undefined),
});

export type InterviewsSearch = z.infer<typeof interviewsSearchSchema>;
