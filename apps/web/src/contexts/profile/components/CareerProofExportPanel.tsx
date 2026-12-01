import { useForm } from "@tanstack/react-form";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { z } from "zod";

import { usePorts } from "../../../shared/providers/PortsProvider.js";
import { Button } from "../../../shared/ui/button.js";
import { Textarea } from "../../../shared/ui/textarea.js";
import { type ProfileSource, useProfileSources } from "../hooks/useProfileSources.js";

const factLabels = { scope: "Scope", action: "Action", outcome: "Outcome", metrics: "Metrics" } as const;
const factFields = ["scope", "action", "outcome", "metrics"] as const;
const evidenceSchema = z.object({
  evidence_strength: z.enum(["verified", "supported"]),
  scope: z.string().optional(),
  action: z.string().optional(),
  outcome: z.string().optional(),
  metrics: z.array(z.string()).optional(),
});
const requestSchema = z.object({
  expectedProfileVersion: z.number().int().positive(),
  facts: z.array(z.object({
    sourceId: z.string(), sourceRevision: z.number().int().positive(), field: z.enum(factFields),
  })).min(1).max(20),
  redact: z.array(z.string().min(1).refine((term) => Array.from(term).length <= 120)).max(10),
});
const outputSchema = z.object({ ok: z.literal(true), text: z.string(), redactionCount: z.number().int().nonnegative() });
const previewSchema = outputSchema.extend({ previewToken: z.string().regex(/^[0-9a-f]{64}$/u) });
type ProofRequest = z.infer<typeof requestSchema>;
type ReviewedPreview = z.infer<typeof previewSchema> & { request: ProofRequest };

function factOptions(source: ProfileSource) {
  if (source.kind !== "evidence" || source.origin !== "profile"
      || source.confirmation !== "confirmed" || typeof source.confirmation_id !== "string") return [];
  const parsed = evidenceSchema.safeParse(source.record);
  if (!parsed.success) return [];
  return factFields.flatMap((field) => {
    const raw = parsed.data[field];
    const text = Array.isArray(raw) ? raw.join("; ") : raw;
    if (!text?.trim() || Array.from(text).length > 2_000) return [];
    return [{ key: `${source.source_id}:${source.revision}:${field}`, text,
      reference: { sourceId: source.source_id, sourceRevision: source.revision, field } }];
  });
}

function CareerProofForm() {
  const sources = useProfileSources();
  const { http, blobDownload } = usePorts();
  const [preview, setPreview] = useState<ReviewedPreview | null>(null);
  const [validation, setValidation] = useState("");
  const options = sources.data?.sources.flatMap(factOptions) ?? [];
  const version = sources.data?.profileVersion;
  const prepare = useMutation({ mutationFn: async (request: ProofRequest) => {
    const result = previewSchema.safeParse(await http.json<unknown>("POST", "/v1/profile/proof-export/preview", { body: request }));
    if (!result.success) throw new Error("The export preview could not be verified.");
    return { ...result.data, request };
  }, meta: { suppressGlobalErrorToast: true }, onSuccess: setPreview });
  const download = useMutation({ mutationFn: async (reviewed: ReviewedPreview) => {
    const body = { ...reviewed.request, previewToken: reviewed.previewToken };
    const result = outputSchema.safeParse(await http.json<unknown>("POST", "/v1/profile/proof-export/download", { body }));
    if (!result.success || result.data.text !== reviewed.text) {
      throw new Error("The download differs from the preview. Preview the export again.");
    }
    blobDownload.save(new Blob([result.data.text], { type: "text/plain;charset=utf-8" }), "career-proof.txt");
  }, meta: { suppressGlobalErrorToast: true } });
  const resetReview = () => {
    setPreview(null);
    setValidation("");
    prepare.reset();
    download.reset();
  };
  const form = useForm({ defaultValues: { fields: [] as string[], redact: "" }, onSubmit: async ({ value }) => {
    resetReview();
    const facts = options.filter((option) => value.fields.includes(option.key)).map((option) => option.reference);
    if (facts.length !== value.fields.length) {
      setValidation("Some selected facts changed. Clear the selection and choose the current facts.");
      return;
    }
    const result = requestSchema.safeParse({
      expectedProfileVersion: version,
      facts,
      redact: value.redact.split(/\r?\n/u).map((term) => term.trim()).filter(Boolean),
    });
    if (!result.success) {
      setValidation("Choose 1–20 facts and enter up to ten phrases of at most 120 characters each.");
      return;
    }
    await prepare.mutateAsync(result.data).catch(() => undefined);
  } });
  const busy = prepare.isPending || download.isPending;

  if (sources.isPending) return <p>Loading confirmed evidence…</p>;
  if (sources.error) return <p role="alert">{sources.error.message}</p>;
  if (options.length === 0) return <p>Confirm supported or verified achievement evidence to export its facts.</p>;

  return <form className="career-proof-export" onSubmit={(event) => { event.preventDefault(); void form.handleSubmit(); }}>
    <form.Field name="fields">{(field) => <fieldset disabled={busy}>
      <legend>Facts to include</legend>
      {options.map((option) => <label key={option.key}>
        <input type="checkbox" checked={field.state.value.includes(option.key)} onChange={(event) => {
          resetReview();
          field.handleChange(event.currentTarget.checked ? [...field.state.value, option.key] : field.state.value.filter((key) => key !== option.key));
        }} />
        <span><strong>{factLabels[option.reference.field]}</strong> {option.text}</span>
      </label>)}
      {field.state.value.length ? <Button type="button" variant="outline" onClick={() => {
        field.handleChange([]);
        resetReview();
      }}>Clear selection</Button> : null}
    </fieldset>}</form.Field>
    <form.Field name="redact">{(field) => <label>
      Phrases to redact (one per line)
      <Textarea value={field.state.value} maxLength={2420} disabled={busy} rows={3} onBlur={field.handleBlur} onChange={(event) => {
        resetReview();
        field.handleChange(event.currentTarget.value);
      }} />
    </label>}</form.Field>
    <p>Redactions match literal phrases, ignoring case. Review names and metrics in the preview.</p>
    <Button type="submit" variant="outline" disabled={busy}>{prepare.isPending ? "Preparing preview…" : "Preview export"}</Button>
    {preview && preview.request.expectedProfileVersion === version ? <div>
      <h3>Text to download</h3>
      <pre aria-label="Export preview">{preview.text}</pre>
      <p>{preview.redactionCount} {preview.redactionCount === 1 ? "redaction" : "redactions"} applied.</p>
      <Button type="button" disabled={busy} onClick={() => download.mutate(preview)}>Download reviewed text</Button>
      {download.isSuccess ? <p role="status">Download started.</p> : null}
    </div> : null}
    {preview && preview.request.expectedProfileVersion !== version ? <p role="status">Profile changed. Review the current facts and preview again.</p> : null}
    {validation || prepare.error || download.error ? <p role="alert">{validation || prepare.error?.message || download.error?.message}</p> : null}
  </form>;
}

export function CareerProofExportPanel() {
  const [expanded, setExpanded] = useState(false);
  return <section className="card evidence-map-panel panel-inset" aria-labelledby="career-proof-export-title">
    <h2 id="career-proof-export-title">Career proof export</h2>
    <details onToggle={(event) => setExpanded(event.currentTarget.open)}>
      <summary>Choose and redact facts</summary>
      {expanded ? <CareerProofForm /> : null}
    </details>
  </section>;
}
