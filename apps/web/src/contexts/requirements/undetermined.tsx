import { z } from "zod";

export const undeterminedRequirementsSchema = z.array(z.object({
  name: z.string(),
  reason: z.string(),
  stage: z.enum(["extraction", "catalog"]),
  spans: z.array(z.object({ start: z.number(), end: z.number(), quote: z.string() }).passthrough()),
}).passthrough());

export function UndeterminedRequirementsList({ items }: { items: z.infer<typeof undeterminedRequirementsSchema> }) {
  return <ul>{items.map((item, index) => <li key={`${item.stage}:${item.name}:${index}`}>
    <strong>{item.name}</strong>
    <p>{item.reason}</p>
    {item.spans.map((span) => <blockquote key={`${span.start}:${span.end}`}>{span.quote}</blockquote>)}
  </li>)}</ul>;
}
