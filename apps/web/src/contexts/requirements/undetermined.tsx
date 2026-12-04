import { z } from "zod";

import { postingPriorityFields, PrioritySources, priorityLabel, type PostingQuote } from "./priority.js";

export const undeterminedRequirementsSchema = z.array(z.object({
  ...postingPriorityFields,
  name: z.string(),
  reason: z.string(),
  stage: z.enum(["extraction", "catalog"]),
  spans: z.array(z.object({ start: z.number(), end: z.number(), quote: z.string() }).passthrough()),
}).passthrough());

export function UndeterminedRequirementsList({ items, quotes = [] }: { items: z.infer<typeof undeterminedRequirementsSchema>; quotes?: readonly PostingQuote[] }) {
  return <ul>{items.map((item, index) => <li key={`${item.stage}:${item.name}:${index}`}>
    <strong>{item.name}</strong>{item.priority ? <span> · {priorityLabel(item.priority)}</span> : null}
    <p>{item.stage === "extraction" ? "Posting interpretation unresolved" : "Catalog match unresolved"}</p>
    <PrioritySources refs={item.priority_evidence_refs ?? []} quotes={quotes} />
    <p>{item.reason}</p>
    {item.spans.map((span) => <blockquote key={`${span.start}:${span.end}`}>{span.quote}</blockquote>)}
  </li>)}</ul>;
}
