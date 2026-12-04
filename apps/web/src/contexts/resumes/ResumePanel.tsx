import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useForm } from "@tanstack/react-form";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { Value } from "platejs";
import { z } from "zod";

import { ResumeStandalonePlateEditor } from "../materials/components/ResumeStandalonePlateEditor.js";
import { isPlateValue } from "../materials/lib/resume-document.js";
import type { ResumePlateSemanticTextChange } from "../materials/lib/resume-editor-types.js";
import { Button } from "../../shared/ui/button.js";
import { usePorts } from "../../shared/providers/PortsProvider.js";
import { useTenantId } from "../../shared/providers/TenantProvider.js";
import { getApiCapabilityAvailability } from "../../shared/lib/apiCapabilityAvailability.js";
import { useResumeActions, useResumeHtml, useResumes, type Resume, type ResumeDocument } from "./client.js";
import { AchievementSelection } from "./AchievementSelection.js";
import { AcceptedMaterialHandoff } from "./AcceptedMaterialHandoff.js";
import { resumeEditorDraftKey, useResumeEditorDraftStore } from "./editorDrafts.js";
import "../../styles/resume-workspace.css";

const pdfFailureMessages: Record<string, string> = {
  resume_pdf_source_text_missing: "Some source text is missing or changed in the PDF.",
  resume_pdf_unexpected_text: "The PDF contains extra text or lost a word boundary.",
  resume_pdf_reading_order_changed: "The PDF changed the order of the source text.",
  resume_pdf_unicode_text_changed: "The PDF exposes different text when copied.",
  resume_pdf_hidden_text: "The PDF contains invisible text.",
  resume_renderer_invalid_pdf: "The renderer produced an unreadable PDF.",
  resume_pdf_audit_unavailable: "The exported text could not be verified.",
};

function reviewStatusLabel(status: string) {
  return status === "pending" ? "not requested" : status.replaceAll("_", " ");
}

// Renderer IDs are stable source identities. Never infer a field from text.
function applyTextChanges(document: ResumeDocument, changes: readonly ResumePlateSemanticTextChange[]): ResumeDocument {
  const next = structuredClone(document);
  for (const change of changes) {
    if (change.plateTexts.length > 1) throw new Error("This edit splits a source field. Edit that field in Profile and compose again.");
    const text = change.plateTexts[0] ?? "";
    let matched = false;
    if (change.semanticId === "personal:full_name") { next.personal.full_name = text; matched = true; }
    if (change.semanticId === "personal:address") { next.personal.address = text; matched = true; }
    if (change.semanticId === "executive_profile#0") { next.summary = text; matched = true; }
    for (const role of next.experience) {
      for (const field of ["title", "company", "location", "date_range", "summary"] as const) {
        if (change.semanticId === `experience:${role.id}:${field}`) { role[field] = text; matched = true; }
      }
      for (const bullet of role.bullets) {
        if (change.semanticId === bullet.id) { bullet.text = text; matched = true; }
      }
    }
    for (const row of next.education) {
      for (const field of ["degree", "institution", "location", "date", "details"] as const) {
        if (change.semanticId === `education:${row.id}:${field}`) { row[field] = text; matched = true; }
      }
    }
    for (const row of next.languages ?? []) {
      for (const field of ["language", "proficiency"] as const) {
        if (change.semanticId === `language:${row.id}:${field}`) { row[field] = text; matched = true; }
      }
    }
    if (!matched) throw new Error("This edit changes a combined or unrecognized field. Edit that field in Profile and compose again; your local edits are still here.");
  }
  return next;
}

function ResumeWorkspace({ latest, onDirtyChange, onProfileChanged, managedPreparation = false }: { latest: Resume; onDirtyChange: (dirty: boolean) => void; onProfileChanged?: () => void; managedPreparation?: boolean }) {
  const { featureFlags, session: owner } = usePorts();
  const tenant = useTenantId();
  const draftKey = resumeEditorDraftKey(tenant, latest.resume_id);
  const resetVersion = useResumeEditorDraftStore((state) => state.resetVersions.get(owner)?.get(tenant) ?? 0);
  const [editGeneration, setEditGeneration] = useState(resetVersion);
  const restoredGeneration = useRef(resetVersion);
  const [retained] = useState(() => {
    const draft = useResumeEditorDraftStore.getState().drafts.get(draftKey);
    return draft?.owner === owner && draft.tenant === tenant ? draft : null;
  });
  const tailoring = getApiCapabilityAvailability(featureFlags, "tailorJob");
  const translation = getApiCapabilityAvailability(featureFlags, "materialLocaleVariants");
  const docx = getApiCapabilityAvailability(featureFlags, "downloadMaterialDocx");
  const [session, setSession] = useState(retained?.resume ?? latest);
  const [dirty, setDirty] = useState(Boolean(retained));
  const [plate, setPlate] = useState<Value | null>(retained?.plate ?? null);
  const [changes, setChanges] = useState<readonly ResumePlateSemanticTextChange[]>(retained?.changes ?? []);
  const [restoredPlate, setRestoredPlate] = useState<Value | null>(retained?.plate ?? null);
  const [editError, setEditError] = useState("");
  const { action, exportFile } = useResumeActions(latest.job_id);
  const revision = session.revisions.find((item) => item.revision_id === session.current_revision);
  const html = useResumeHtml(session);
  const busy = action.isPending || exportFile.isPending;
  const savedPlate = useMemo(() => {
    const value = revision?.edit_draft?.plate_document;
    return isPlateValue(value) ? value : null;
  }, [revision?.edit_draft?.plate_document]);
  const updateDirty = useCallback((value: boolean) => { setDirty(value); onDirtyChange(value); }, [onDirtyChange]);
  useEffect(() => {
    if (!dirty && !busy && latest.version > session.version) {
      setSession(latest); setPlate(null); setChanges([]); setRestoredPlate(null); setEditError("");
    }
  }, [busy, dirty, latest, session.version]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);
  useEffect(() => {
    if (editGeneration === resetVersion) return;
    setSession(latest); setPlate(null); setChanges([]); setRestoredPlate(null); setDirty(false); setEditError("");
    setEditGeneration(resetVersion);
  }, [editGeneration, resetVersion, latest]);
  useEffect(() => {
    if (editGeneration !== resetVersion) return;
    onDirtyChange(dirty);
    useResumeEditorDraftStore.getState().save(draftKey, dirty ? { owner, tenant, resume: session, plate, changes } : null);
  }, [draftKey, dirty, owner, tenant, session, plate, changes, onDirtyChange, editGeneration, resetVersion]);
  if (!revision) return <p role="alert">The current resume revision was not found.</p>;
  const latestChanged = latest.version > session.version;
  const rendered = revision.renders.at(-1);
  const freshness = latest.current_revision === session.current_revision ? latest.composition_freshness : session.composition_freshness;
  const sourcesChanged = Boolean(freshness && (!freshness.current || freshness.revision_id !== session.current_revision));
  const fixedCoverage = (latest.revisions.find((item) => item.revision_id === revision.revision_id) ?? revision).fixed_wording_coverage;
  const coverageManifest = fixedCoverage ? fixedCoverage.status === "checked" ? fixedCoverage.manifest : undefined : revision.coverage_manifest;
  const coverageLabel = fixedCoverage ? {
    pending: "Wording coverage pending", checked: "Wording coverage checked", failed: "Wording coverage check failed",
    cancelled: "Wording coverage stopped", stale: "Wording coverage changed since the check",
    not_recorded: "Wording coverage has not been recorded",
  }[fixedCoverage.status] : null;
  const readyToAccept = !sourcesChanged && revision.mechanical.status === "valid" && Boolean(rendered) && !(rendered?.layout_conflicts?.length);
  const changedBullets = revision.document.experience.flatMap((role) => role.bullets.filter((bullet) => {
    const selected = revision.selected_variants.find((variant) => variant.achievement_id === (bullet.achievement_id ?? bullet.id));
    return !selected || selected.text !== bullet.text;
  }));
  const actionError = action.error?.message ?? exportFile.error?.message ?? editError;
  const run = (name: string, body: Record<string, unknown>) => {
    action.mutate({ resumeId: session.resume_id, action: name, body: { expected_version: session.version, ...body } }, {
      onSuccess: (next) => { setSession((current) => current.version > next.version ? current : next); setPlate(null); setChanges([]); setRestoredPlate(null); updateDirty(false); setEditError(""); if (name === "approve-edits") onProfileChanged?.(); },
    });
  };
  const save = () => {
    if (!plate) return;
    try {
      const document = applyTextChanges(revision.document, changes);
      setEditError("");
      run("edit", { document, plate_document: plate });
    } catch (error) { setEditError(error instanceof Error ? error.message : "The edit could not be mapped to its source."); }
  };
  const acceptance = session.acceptances.findLast((item) => item.revision_id === session.accepted_revision_id);
  const acceptedSource = latest.acceptances.findLast((item) => item.revision_id === latest.accepted_revision_id);
  const renderFailure = revision.render_attempts.at(-1);
  const refresh = latest.wording_refresh;
  const verifiedRevision = revision.edit_draft?.verified_revision_id
    ? latest.revisions.find((item) => item.revision_id === revision.edit_draft?.verified_revision_id)
    : revision;
  const verifiedPdf = verifiedRevision?.renders.findLast((file) => file.format === "pdf" && file.text_verified && !file.layout_conflicts?.length);
  const refreshLabel = refresh ? {
    pending: "Approved wording update queued.", rendering: "Rendering the approved wording update.",
    waiting_fit: "Waiting for a current Fit that qualifies for this résumé.", failed: "Wording update failed. The last saved PDF is retained.",
    conflict: "Wording update paused to preserve manual edits.", frozen: "The submitted résumé is frozen.",
    current: "Approved wording update complete.", superseded: "A newer wording update replaced this request.",
  }[refresh.status] : null;
  return <div>
    <p>{fixedCoverage ? revision.mechanical.status === "valid" ? "Approved-text draft" : "Resume edit" : revision.mode === "baseline_copy" ? "Full baseline" : "Tailored resume"} · revision {revision.number}</p>
    {refresh && refreshLabel ? <div role={refresh.status === "failed" || refresh.status === "conflict" ? "alert" : "status"}>
      <p>{refreshLabel}{refresh.failure_code ? ` (${refresh.failure_code.replaceAll("_", " ")})` : ""}</p>
      {verifiedRevision && verifiedPdf?.artifact_id && verifiedRevision.revision_id !== latest.accepted_revision_id ? <Button type="button" variant="outline"
        disabled={exportFile.isPending} onClick={() => exportFile.mutate({ resumeId: latest.resume_id, revisionId: verifiedRevision.revision_id, artifactId: verifiedPdf.artifact_id!, format: "pdf" })}>Download verified draft PDF</Button> : null}
      {refresh.status === "failed" || refresh.status === "conflict" ? <Button type="button" variant="outline" disabled={busy || dirty || latestChanged} onClick={() => run("wording-refresh", {})}>Retry wording update</Button> : null}
      {refresh.status === "conflict" && refresh.achievement_ids.length > 0 ? <ul>{refresh.achievement_ids.map((id) => {
        const role = revision.document.experience.find((item) => item.bullets.some((bullet) => (bullet.achievement_id ?? bullet.id) === id));
        const text = role?.bullets.find((bullet) => (bullet.achievement_id ?? bullet.id) === id)?.text;
        return <li key={id}>{role ? `${role.title} · ${text}` : `Achievement ${id}`}</li>;
      })}</ul> : null}
    </div> : null}
    {coverageLabel ? <p role="status">{coverageLabel}</p> : null}
    {session.accepted_revision_id ? <p role="status">Accepted copy {session.accepted_revision_id === session.current_revision ? "matches this document" : "is retained separately"}{acceptance ? `; review ${reviewStatusLabel(acceptance.review_status)}${acceptance.review_override ? " with explicit override" : ""}` : ""}.</p> : <p>No resume has been accepted yet.</p>}
    {sourcesChanged && !refreshLabel ? <p role="status">{fixedCoverage ? "The Profile or job inputs changed." : "Recorded profile, coverage or current wording changed."} Prepare again when ready. Your saved edits and accepted resume remain available.</p> : null}
    <ResumeTemplateAssignment disabled={busy || dirty || latestChanged} run={run} />
    {latestChanged ? <div role="alert"><p>The saved resume changed while this editor was open. Your local edits remain here; saving against the older version will be rejected.</p><Button type="button" variant="outline" onClick={() => { setSession(latest); setPlate(null); setChanges([]); setRestoredPlate(null); updateDirty(false); setEditError(""); }}>Discard local edits and load saved version</Button></div> : null}
    {retained && dirty && restoredGeneration.current === resetVersion ? <p role="status">Your unsaved resume edits were restored.</p> : null}
    <div inert={busy} aria-busy={busy}>
      {html.isPending ? <p>Loading the saved resume editor…</p> : null}
      {html.error ? <p role="alert">{html.error.message}</p> : null}
      {html.data ? <ResumeStandalonePlateEditor key={`${revision.revision_id}:${resetVersion}`}
        html={html.data} htmlUrl={null} savedPlateValue={savedPlate} initialDraftValue={restoredPlate} enableLocalPdfExport={false}
        pdfFilename="resume.pdf" title="Resume" onDirtyChange={updateDirty}
        onPlateValueChange={setPlate} onSemanticTextChange={setChanges} /> : null}
    </div>
    <p className="muted">Text edits save as a draft. Changed achievement wording needs explicit approval before acceptance; change other profile facts in Profile. Formatting stays with the saved draft.</p>
    <div className="toolbar"><Button type="button" disabled={!dirty || !plate || busy || latestChanged} onClick={save}>Save resume</Button></div>
    <p>Mechanical check: {revision.mechanical.status}{revision.mechanical.failures.length ? ` — ${revision.mechanical.failures.join(", ")}` : ""}</p>
    {revision.mechanical.status === "invalid" && changedBullets.length ? <section aria-label="Approve edited wording">
      <h4>Review edited wording</h4><p>Approve these exact changes for their original achievements before reuse or acceptance:</p>
      <ul>{changedBullets.map((bullet) => <li key={bullet.id}>{bullet.text}</li>)}</ul>
      <Button type="button" disabled={busy || dirty || latestChanged} onClick={() => run("approve-edits", { user_confirmed: true })}>Approve these exact edits</Button>
    </section> : null}
    <AchievementSelection revision={revision} />
    <details><summary>Document coverage and source version</summary><p>Profile revision {revision.profile_revision}. Coverage: {coverageManifest?.status ?? fixedCoverage?.status ?? "recorded"}. This describes document wording, separately from person fit.</p>
    {coverageManifest?.requirements?.length ? <ul>{coverageManifest.requirements.map((item, index) => {
      const row = item as { requirement_id?: string; covered?: boolean; wording_eligible?: boolean };
      return <li key={`${row.requirement_id ?? "requirement"}:${index}`}>{row.requirement_id ?? "Requirement"}: {row.wording_eligible === false ? "supported by Profile section; achievement wording not required" : row.covered ? "covered" : "not covered"}</li>;
    })}</ul> : null}</details>
    <h4>Advisory coherence review</h4><p>Status: {reviewStatusLabel(revision.review.status)}{revision.review.failure_code ? ` (${revision.review.failure_code})` : ""}.</p>
    {revision.review.findings.length ? <ul>{revision.review.findings.map((finding, index) => <li key={index}>{finding.detail}</li>)}</ul> : null}
    {managedPreparation && revision.mechanical.status === "valid" && !rendered ? <p role="status">Select Prepare resume above to carry this saved revision through its checks and rendering.</p> : null}
    <details open={!managedPreparation}><summary>Document validation and recovery tools</summary>
      {revision.mode !== "baseline_copy" && revision.review.status === "running" ? (
        <Button type="button" variant="outline" disabled={busy || dirty || latestChanged} onClick={() => run("review", {})}>Check coherence review</Button>
      ) : revision.mode !== "baseline_copy" ? (
        <><Button type="button" variant="outline" disabled={!tailoring.available || busy || dirty || latestChanged || revision.mechanical.status !== "valid" || revision.review.status !== "pending"} onClick={() => run("review", {})}>Review coherence</Button>{!tailoring.available ? <p>{tailoring.reason}</p> : null}</>
      ) : null}
      <Button type="button" variant="outline" disabled={busy || dirty || latestChanged || revision.mechanical.status !== "valid"} onClick={() => run("render", {})}>Render resume</Button>
    </details>
    <div className="toolbar">
      <Button type="button" disabled={busy || dirty || latestChanged || !readyToAccept || !["pending", "pass", "not_applicable"].includes(revision.review.status)} onClick={() => run("accept", { override_review: false })}>Accept resume</Button>
      {["findings", "timeout", "failed"].includes(revision.review.status) ? <Button type="button" variant="outline" disabled={busy || dirty || latestChanged || !readyToAccept} onClick={() => run("accept", { override_review: true })}>Accept with review override</Button> : null}
      {rendered ? <Link to="/artifacts/$artifactId" params={{ artifactId: rendered.artifact_id }}>Open PDF preview</Link> : null}
      <Button type="button" variant="outline" disabled={busy || !session.accepted_revision_id} onClick={() => { if (session.accepted_revision_id) exportFile.mutate({ resumeId: session.resume_id, revisionId: session.accepted_revision_id, format: "pdf" }); }}>Export accepted PDF</Button>
      <Button type="button" variant="outline" disabled={!docx.available || busy || !session.accepted_revision_id} onClick={() => { if (session.accepted_revision_id) exportFile.mutate({ resumeId: session.resume_id, revisionId: session.accepted_revision_id, format: "docx" }); }}>Export accepted DOCX</Button>
    </div>
    {!docx.available ? <p>{docx.reason}</p> : null}
    {acceptedSource?.acceptance_id ? <AcceptedMaterialHandoff
      key={acceptedSource.acceptance_id} identity={{ jobId: latest.job_id, resumeId: latest.resume_id,
        revisionId: acceptedSource.revision_id, acceptanceId: acceptedSource.acceptance_id }} /> : null}
    {renderFailure?.status === "failed" ? <p role="alert">Render failed. {renderFailure.failure_code ? (pdfFailureMessages[renderFailure.failure_code] ?? renderFailure.failure_code) : ""} The accepted resume is unchanged.</p> : null}
    {rendered?.layout_conflicts?.length ? <p role="alert">The rendered document has {rendered.layout_conflicts.length} layout conflict(s). Resolve them before acceptance.</p> : null}
    <ResumeLocales resume={session} disabled={busy || dirty || latestChanged} translationAvailable={translation.available} translationReason={translation.reason} docxAvailable={docx.available} run={run} exportLocale={(localeId, format) => exportFile.mutate({ resumeId: session.resume_id, localeId, format })} />
    {actionError ? <p role="alert">{actionError} Your existing accepted resume remains available.</p> : null}
  </div>;
}

const templateVersionSchema = z.object({ templateId: z.string(), versionId: z.string(), versionNumber: z.number(), displayName: z.string() }).passthrough();
const templatesSchema = z.object({ templates: z.array(z.object({ templateId: z.string(), displayName: z.string(), activeVersion: templateVersionSchema,
  versions: z.array(templateVersionSchema).optional() }).passthrough()) }).passthrough();
function ResumeTemplateAssignment({ disabled, run }: { disabled: boolean; run: (name: string, body: Record<string, unknown>) => void }) {
  const { http } = usePorts(); const tenantId = useTenantId(); const [versionId, setVersionId] = useState("");
  const query = useQuery({ queryKey: ["tenant", tenantId, "resumes", "templates"], queryFn: async () => {
    const parsed = templatesSchema.safeParse(await http.json<unknown>("GET", "/v1/resume-templates"));
    if (!parsed.success) throw new Error("The resume templates response is invalid.");
    return parsed.data;
  }, meta: { suppressGlobalErrorToast: true } });
  const versions = query.data?.templates.flatMap((template) => template.versions?.length ? template.versions : [template.activeVersion]) ?? [];
  const selected = versions.find((version) => version.versionId === versionId);
  return <details className="resume-controls-disclosure"><summary>Resume template</summary>
    <div className="resume-controls-body">
      <p>Choose a saved template version. It changes the layout without replacing the resume content or the accepted copy.</p>
      {query.error ? <p role="alert">{query.error.message}</p> : null}
      {versions.length ? <div className="resume-template-assignment-controls">
        <label className="resume-control-field"><span>Template version</span><select value={versionId} onChange={(event) => setVersionId(event.currentTarget.value)}><option value="">Select a template</option>
          {versions.map((version) => <option key={version.versionId} value={version.versionId}>{version.displayName} · version {version.versionNumber}</option>)}
        </select></label>
        <Button type="button" variant="outline" disabled={disabled || !selected} onClick={() => { if (selected) run("template", { template_id: selected.templateId, template_version: selected.versionId }); }}>Apply template</Button>
      </div> : !query.isPending && !query.error ? <p>No saved templates are available.</p> : null}
    </div>
  </details>;
}

const languages = ["en", "es", "fr", "de", "it", "pt", "ca"] as const;
const localeInput = z.object({ source: z.enum(languages), target: z.enum(languages) }).refine((value) => value.source !== value.target);
function ResumeLocales({ resume, disabled, translationAvailable, translationReason, docxAvailable, run, exportLocale }: {
  resume: Resume; disabled: boolean; run: (name: string, body: Record<string, unknown>) => void;
  translationAvailable: boolean; translationReason: string | null; docxAvailable: boolean;
  exportLocale: (localeId: string, format: "pdf" | "docx") => void;
}) {
  const [validation, setValidation] = useState("");
  const form = useForm({ defaultValues: { source: "en", target: "es" }, onSubmit: ({ value }) => {
    const parsed = localeInput.safeParse(value);
    if (!parsed.success) { setValidation("Choose two different supported languages."); return; }
    setValidation(""); run("locales/generate", { source_locale: parsed.data.source, target_locale: parsed.data.target });
  } });
  return <details className="resume-controls-disclosure"><summary>Resume translations</summary>
    <div className="resume-controls-body">
      <p>Translate an accepted resume, review the result independently, then accept and export the translation separately.</p>
      <form className="resume-translation-controls" onSubmit={(event) => { event.preventDefault(); event.stopPropagation(); void form.handleSubmit(); }}>
        <div className="resume-translation-fields">
          <form.Field name="source">{(field) => <label className="resume-control-field"><span>Source language</span><select value={field.state.value} onChange={(event) => field.handleChange(event.currentTarget.value)}>{languages.map((lang) => <option key={lang} value={lang}>{lang}</option>)}</select></label>}</form.Field>
          <form.Field name="target">{(field) => <label className="resume-control-field"><span>Target language</span><select value={field.state.value} onChange={(event) => field.handleChange(event.currentTarget.value)}>{languages.map((lang) => <option key={lang} value={lang}>{lang}</option>)}</select></label>}</form.Field>
        </div>
        <div className="resume-control-actions">
          <Button type="submit" variant="outline" disabled={!translationAvailable || disabled || !resume.accepted_revision_id}>Translate resume</Button>
        </div>
      </form>
      {!translationAvailable ? <p>{translationReason}</p> : null}
      {validation ? <p role="alert">{validation}</p> : null}
      {resume.locales.map((item) => <section key={item.locale_id} aria-label={`Translation ${item.locale_id}`}>
        <h4>{item.source_locale} → {item.target_locale}: {item.status}</h4>
        <p>Independent review: {item.review.status}{item.failure_code ? `; ${item.failure_code}` : ""}{item.review.failure_code ? `; ${item.review.failure_code}` : ""}</p>
        {[...item.findings, ...item.review.findings].map((finding, index) => <p key={index}>{finding.detail}</p>)}
        {item.document ? <details><summary>Review translated resume</summary><TranslatedResume document={item.document} /></details> : null}
        <div className="toolbar">
          <Button type="button" variant="outline" disabled={!translationAvailable || disabled || item.status !== "generated" || item.review.status !== "pending"} onClick={() => run(`locales/${encodeURIComponent(item.locale_id)}/review`, {})}>Review translation</Button>
          <Button type="button" disabled={disabled || item.status !== "generated" || item.review.status !== "pass" || item.findings.length > 0} onClick={() => run(`locales/${encodeURIComponent(item.locale_id)}/accept`, { user_confirmed: true })}>Accept translation</Button>
          <Button type="button" variant="outline" disabled={disabled || item.status !== "accepted"} onClick={() => exportLocale(item.locale_id, "pdf")}>Export translation PDF</Button>
          <Button type="button" variant="outline" disabled={!docxAvailable || disabled || item.status !== "accepted"} onClick={() => exportLocale(item.locale_id, "docx")}>Export translation DOCX</Button>
        </div>
      </section>)}
    </div>
  </details>;
}

function TranslatedResume({ document }: { document: ResumeDocument }) {
  return <article aria-label="Translated resume text">
    <h5>{document.personal.full_name}</h5><p>{document.personal.address}</p>
    {document.personal.contact_items.map((item, index) => {
      const contact = item as { label?: unknown };
      return typeof contact.label === "string" ? <p key={index}>{contact.label}</p> : null;
    })}
    <p>{document.summary}</p>
    {document.experience.map((role) => <section key={role.id}><h6>{role.title} · {role.company}</h6><p>{role.location} {role.date_range}</p><p>{role.summary}</p><ul>{role.bullets.map((bullet) => <li key={bullet.id}>{bullet.text}</li>)}</ul></section>)}
    {document.certifications?.map((entry) => <p key={entry.id}>{[entry.name, entry.issuer, entry.status, entry.validity].filter(Boolean).join(" · ")}</p>)}
    {document.education.map((entry) => <p key={entry.id}>{[entry.degree, entry.institution, entry.location, entry.date, entry.details].filter(Boolean).join(" · ")}</p>)}
    {document.skills.map((item, index) => { const category = item as { label?: unknown; items?: unknown };
      return <p key={index}>{typeof category.label === "string" ? category.label : ""}: {Array.isArray(category.items) ? category.items.filter((value): value is string => typeof value === "string").join(", ") : ""}</p>;
    })}
  </article>;
}

export function ResumePanel({ jobId, profileVersion, defaultMode, onProfileChanged, managedPreparation = false, reviewSelection }: { jobId: string; profileVersion: number | null; defaultMode: "baseline" | "tailored" | null; onProfileChanged?: () => void; managedPreparation?: boolean; reviewSelection?: { resumeId: string; requestId: string } | null }) {
  const { featureFlags, session: owner } = usePorts();
  const tenant = useTenantId();
  const restoredDraft = useResumeEditorDraftStore((state) => [...state.drafts.values()].find((draft) => draft.owner === owner && draft.tenant === tenant && draft.resume.job_id === jobId));
  const tailoring = getApiCapabilityAvailability(featureFlags, "tailorJob");
  const list = useResumes(jobId);
  const { compose } = useResumeActions(jobId);
  const [creationMode, setCreationMode] = useState<"baseline" | "tailored" | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const selectedRequest = useRef<string | null>(null);
  useEffect(() => {
    if (!reviewSelection || selectedRequest.current === reviewSelection.requestId || dirty) return;
    selectedRequest.current = reviewSelection.requestId;
    setSelectedId(reviewSelection.resumeId);
  }, [reviewSelection, dirty]);
  const selected = list.data?.find((item) => item.resume_id === selectedId)
    ?? list.data?.find((item) => item.resume_id === restoredDraft?.resume.resume_id) ?? list.data?.at(-1) ?? null;
  const onDirtyChange = useCallback((value: boolean) => setDirty(value), []);
  const mode = creationMode ?? defaultMode;
  const creationBlockedByDraft = dirty || Boolean(restoredDraft);
  const start = (mode: "tailored" | "baseline_copy") => {
    if (profileVersion === null || (mode === "tailored" && !tailoring.available)) return;
    compose.mutate({ job_id: jobId, profile_id: "default", expected_profile_revision: profileVersion, mode }, { onSuccess: (saved) => setSelectedId(saved.resume_id) });
  };
  return <section className="section" aria-labelledby="resume-title">
    <h3 id="resume-title">Resume</h3>
    {!managedPreparation ? <><p>Create an editable draft, then complete its checks and rendering below before acceptance.</p>
    <div className="toolbar">
      <label data-typography="label" className="grid gap-1">Resume type<select data-typography="body" aria-label="Resume type" value={mode ?? ""} disabled={compose.isPending} onChange={(event) => setCreationMode(event.currentTarget.value === "baseline" ? "baseline" : "tailored")}>
        {mode === null ? <option value="" disabled>Choose a resume type</option> : null}
        <option value="tailored" disabled={!tailoring.available}>Tailored resume</option><option value="baseline">Full baseline</option>
      </select></label>
      <Button type="button" disabled={profileVersion === null || mode === null || (mode === "tailored" && !tailoring.available) || compose.isPending || creationBlockedByDraft} onClick={() => { if (mode) start(mode === "baseline" ? "baseline_copy" : "tailored"); }}>{compose.isPending ? "Creating resume…" : "Create resume"}</Button>
    </div>
    {creationBlockedByDraft ? <p role="status">Save your unsaved resume edits before creating another draft.</p> : null}</> : null}
    {!tailoring.available ? <p>{tailoring.reason}</p> : null}
    {profileVersion === null ? <p>Save a profile before composing a resume.</p> : null}
    {compose.error ? <p role="alert">{compose.error.message} Previously accepted resumes remain available.</p> : null}
    {list.isPending ? <p>Loading resumes…</p> : null}
    {list.error ? <p role="alert">{list.error.message}</p> : null}
    {list.data && list.data.length > 1 ? <label>Saved resume<select disabled={dirty} value={selected?.resume_id ?? ""} onChange={(event) => setSelectedId(event.currentTarget.value)}>
      {list.data.map((item) => { const current = item.revisions.find((revision) => revision.revision_id === item.current_revision);
        return <option value={item.resume_id} key={item.resume_id}>{current?.fixed_wording_coverage ? current.mechanical.status === "valid" ? "Approved-text draft" : "Resume edit" : current?.mode === "baseline_copy" ? "Full baseline" : "Tailored resume"} · revision {current?.number ?? "unknown"}{item.accepted_revision_id ? " · accepted copy available" : " · draft"}</option>;
      })}
    </select></label> : null}
    {selected ? <ResumeWorkspace key={selected.resume_id} latest={selected} managedPreparation={managedPreparation} onDirtyChange={onDirtyChange} {...(onProfileChanged ? { onProfileChanged } : {})} /> : !list.isPending && !list.error ? <p>{managedPreparation ? "Choose a resume type above and select Prepare resume. Your document will open here for review." : "No resume has been composed for this job."}</p> : null}
  </section>;
}
