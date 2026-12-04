import { z } from "zod";

export const prioritySchema = z.enum(["must_have", "nice_to_have", "unspecified"]);
export const postingPriorityFields = {
  priority: prioritySchema.optional(),
  priority_evidence_refs: z.array(z.string()).optional(),
  alternatives: z.array(z.string()).optional(),
  qualification_conditions: z.array(z.string()).optional(),
};
const labels = { must_have: "Must-have", nice_to_have: "Preferred", unspecified: "Priority unspecified" };
type Priority = z.infer<typeof prioritySchema>;
export const priorityLabel = (priority: Priority) => labels[priority];
export interface PostingQuote { evidence_id: string; source_id: string; quote: string }

export function PrioritySources({ refs, quotes }: { refs: readonly string[]; quotes: readonly PostingQuote[] }) {
  if (!refs.length) return null;
  return <details><summary>Employer priority evidence</summary>
    {refs.map((id) => {
      const quote = quotes.find((item) => item.evidence_id === id);
      return quote ? <blockquote key={id}>{quote.quote}<footer>Posting source {quote.source_id}</footer></blockquote>
        : <p key={id}>Source passage {id} is unavailable for this revision.</p>;
    })}
  </details>;
}
