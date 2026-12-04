import { Link } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { jobFitPreparation, usePreparationRuns } from "../../contexts/pipeline/index.js";
import { PersonFitPanel, useJobFit } from "../../contexts/fit/index.js";
import { EmployerPostingSourcesPanel, RelatedPostings, PostingAvailabilityPanel, RoleAnalysisPanel, useJob, useJobActions, useJobRoleAnalysis } from "../../contexts/jobs/index.js";
import { useProfileQuery, useProfileSources, useWordingLibrary } from "../../contexts/profile/index.js";
import { RequirementsPanel, useJobRequirements } from "../../contexts/requirements/index.js";
import { ResumePanel, useResumeDraftStatus, useResumes } from "../../contexts/resumes/index.js";
import { useApplicationSettings } from "../../contexts/settings/index.js";
import { usePorts } from "../../shared/providers/PortsProvider.js";
import { getApiCapabilityAvailability } from "../../shared/lib/apiCapabilityAvailability.js";
import { Button } from "../../shared/ui/button.js";
import { StatusBadge, type StatusBadgeProps } from "../../shared/ui/status-badge.js";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../../shared/ui/tabs.js";
import { JobDescription } from "./JobDescription.js";

export type JobWorkspaceTab = "fit" | "resume" | "application" | "people" | "offer";

export interface JobDetailOptionalSection {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly content: ReactNode;
}
export interface JobDetailDrawerProps {
  readonly jobId: string;
  readonly onClose: () => void;
  readonly returnLabel?: string;
  readonly optionalSections?: readonly JobDetailOptionalSection[];
  readonly optionalHeaderActions?: ReactNode;
  readonly affectedMatches?: ReactNode;
  readonly activeTab?: JobWorkspaceTab;
  readonly onTabChange?: (tab: JobWorkspaceTab) => void;
  readonly preparationControls?: (input: { defaultMode: "baseline" | "tailored" | null; profileVersion: number | null; blockedByDraft: boolean; onReviewReady: (resumeId?: string, runId?: string) => void }) => ReactNode;
}

const POSTING_AVAILABILITY_LABELS: Readonly<Record<string, string>> = {
  active: "Active",
  closed: "Closed",
  expired: "Expired",
  removed: "Removed",
  location_incompatible: "Location mismatch",
};

export function JobDetailDrawer({ jobId, onClose, returnLabel = "Back to jobs", optionalSections = [], optionalHeaderActions, affectedMatches, activeTab, onTabChange, preparationControls }: JobDetailDrawerProps) {
  const [localTab, setLocalTab] = useState<JobWorkspaceTab>("fit");
  const [reviewSelection, setReviewSelection] = useState<{ resumeId: string; requestId: string } | null>(null);
  const selectTab = useCallback((tab: JobWorkspaceTab) => { setLocalTab(tab); onTabChange?.(tab); }, [onTabChange]);
  const openResume = useCallback((resumeId?: string, runId?: string) => {
    if (resumeId && runId) setReviewSelection({ resumeId, requestId: runId });
    selectTab("resume");
  }, [selectTab]);
  const { featureFlags } = usePorts();
  const postingRefresh = getApiCapabilityAvailability(featureFlags, "importJobUrl");
  const job = useJob(jobId);
  const profile = useProfileQuery();
  const sources = useProfileSources();
  const wording = useWordingLibrary();
  const settings = useApplicationSettings();
  const fit = useJobFit(jobId);
  const roleAnalysis = useJobRoleAnalysis(jobId, Boolean(job.data));
  const requirements = useJobRequirements(jobId);
  const resumes = useResumes(jobId);
  const resumeDirty = useResumeDraftStatus(jobId);
  const { refresh, latestRefresh } = useJobActions(jobId, postingRefresh.available);
  const refreshRun = latestRefresh.data;
  const refreshing = Boolean(refreshRun && ["pending", "queued", "running", "start_failed"].includes(refreshRun.status));
  const retryDate = refreshRun?.retryAtEpochSeconds ? new Date(refreshRun.retryAtEpochSeconds * 1000) : null;
  const formatRetryDate = retryDate && Number.isFinite(retryDate.getTime()) ? retryDate : null;
  const posting = job.data;
  const runs = usePreparationRuns({ enabled: Boolean(preparationControls && posting && fit.data?.score === null) });
  const currentRequirements = requirements.data && !requirements.data.stale && posting &&
    requirements.data.posting_hash === posting.source_hash ? requirements.data : null;
  const reason = useMemo(() => {
    if (!posting || fit.data?.score !== null) return null;
    const role = roleAnalysis.data;
    return jobFitPreparation([{ job: posting, currentRequirements: currentRequirements?.status
      ? { status: currentRequirements.status, revision: currentRequirements.revision } : null,
    currentRoleAnalysis: role?.current && role.accepted && role.posting_revision && role.source_hash
      ? { posting_revision: role.posting_revision, source_hash: role.source_hash } : null }],
    preparationControls && !runs.isError ? runs.data ?? [] : []).get(posting.job_id);
  }, [posting, fit.data, roleAnalysis.data, currentRequirements, preparationControls, runs.data, runs.isError]);
  const latestResume = resumes.data?.at(-1);
  const acceptedResumeAvailable = resumes.data?.some((resume) => resume.accepted_revision_id);
  const resumeState = latestResume
    ? `${latestResume.accepted_revision_id === latestResume.current_revision ? "Accepted copy available" : acceptedResumeAvailable ? "Draft available · accepted copy retained" : "Draft available"}${latestResume.composition_freshness?.current === false ? " · update needed" : ""}`
    : resumes.error ? "State unavailable" : resumes.isPending ? "Loading…" : "Not prepared";
  const score = fit.data?.score;
  const undeterminedCount = score?.summary?.undetermined_count ?? score?.undetermined_requirements?.length ?? 0;
  const bounds = score?.score_range;
  const provisional = (score?.summary?.unknown_count ?? undeterminedCount) > 0 || (bounds?.low != null && bounds.high != null && bounds.low !== bounds.high);
  const ambiguousLanguage = currentRequirements?.status === "language_undetermined";
  const unsupportedLanguage = ambiguousLanguage || currentRequirements?.status === "unsupported_language";
  const availability = posting?.active_state ?? "unknown";
  const availabilityLabel = POSTING_AVAILABILITY_LABELS[availability] ?? "Unverified";
  const availabilityTone = availability === "active" ? "ok" : availabilityLabel === "Unverified" ? "warn" : "danger";
  let fitTone: StatusBadgeProps["tone"] = "muted";
  if (!unsupportedLanguage) {
    if (fit.error || reason?.state === "failed") fitTone = "danger";
    else if (reason?.state === "progress") fitTone = "info";
    else if (provisional || (score && (!fit.data?.current || fit.data.requirements_current === false))) fitTone = "warn";
    else if (score?.fit_band === "excellent" || score?.fit_band === "strong") fitTone = "ok";
    else if (score?.fit_band === "poor") fitTone = "danger";
    else if (score?.fit_band === "stretch") fitTone = "warn";
  }
  const fitFreshness = fit.data?.stale_reasons.includes("contract_changed") ? " · historical" : " · stale";
  const savedScoreLabel = score?.score == null ? provisional ? "No score" : "No score · no eligible demands" : `${score.score}/10`;
  const fitLabel = ambiguousLanguage ? "On hold · posting language uncertain" : unsupportedLanguage ? "Skipped · non-English posting" : score
    ? savedScoreLabel + (score.correction ? " · corrected" : provisional ? " · Provisional" : "")
      + (fit.data?.current && fit.data.requirements_current !== false ? "" : fitFreshness) + (fit.error ? " · last saved" : "")
    : fit.error ? "Unavailable" : fit.isPending ? "Loading…" : reason?.label ?? "Not assessed";
  const resumeTone = resumes.error ? "warn" : !latestResume ? "muted"
    : latestResume.composition_freshness?.current === false ? "warn"
    : latestResume.accepted_revision_id === latestResume.current_revision ? "ok" : "info";
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (posting) headingRef.current?.focus(); }, [posting?.job_id]);
  const sections = (ids: readonly string[]) => optionalSections.filter((section) => ids.includes(section.id));
  const application = sections(["application", "screening", "outcomes"]);
  const people = sections(["contacts", "interviews"]);
  const offer = sections(["offers"]);
  const overview = optionalSections.filter((section) => !["application", "screening", "outcomes", "contacts", "interviews", "offers"].includes(section.id));
  const visibleTabs: Array<{ id: JobWorkspaceTab; label: string }> = [{ id: "fit", label: "Fit & overview" }, { id: "resume", label: "Resume" },
    ...(application.length ? [{ id: "application" as const, label: "Application" }] : []),
    ...(people.length ? [{ id: "people" as const, label: "People & interviews" }] : []),
    ...(offer.length ? [{ id: "offer" as const, label: "Offer" }] : [])];
  const requestedTab = activeTab ?? localTab;
  const tab = visibleTabs.some((item) => item.id === requestedTab) ? requestedTab : "fit";
  const renderSection = (section: JobDetailOptionalSection) => <section className="job-workspace-section" key={section.id} aria-label={section.title}><h2>{section.title}</h2>{section.content}</section>;
  return <main className="route-page route-page--job-detail" aria-label="Job details">
    {job.isPending ? <p>Loading job…</p> : null}
    {job.error ? <p role="alert">{job.error.message} {posting ? "The last saved posting remains below." : ""}</p> : null}
    {!posting ? <Button type="button" variant="ghost" onClick={onClose}>{returnLabel}</Button> : null}
    {posting ? <Tabs value={tab} onValueChange={(value) => { const next = visibleTabs.find((item) => item.id === value); if (next) selectTab(next.id); }} className="job-workspace-tabs">
        <header className="job-workspace-header">
          <div className="job-workspace-header__return"><Button type="button" variant="ghost" onClick={onClose}>{returnLabel}</Button><a href={posting.url} target="_blank" rel="noreferrer">Original posting ↗</a></div>
          <h1 data-typography="page-title" tabIndex={-1} ref={headingRef}>{posting.title}</h1><p data-typography="body" className="job-workspace-header__company">{[posting.company, posting.location].filter(Boolean).join(" · ") || "Employer and location not recorded"}</p>
          <TabsList aria-label="Job workspace" className="job-workspace-tabs__list">{visibleTabs.map((item) => <TabsTrigger key={item.id} value={item.id}>{item.label}</TabsTrigger>)}</TabsList>
          <dl className="job-workspace-state">
            <div><dt data-typography="metadata">Availability</dt><dd><StatusBadge tone={availabilityTone}>{availabilityLabel}</StatusBadge></dd></div>
            <div><dt data-typography="metadata">Person fit</dt><dd><StatusBadge tone={fitTone}>{fitLabel}</StatusBadge></dd></div>
            <div><dt data-typography="metadata">Latest resume</dt><dd><StatusBadge tone={resumeTone}>{resumeState}</StatusBadge></dd></div>
          </dl>
          {preparationControls?.({ defaultMode: settings.data?.resumeMode ?? null, profileVersion: profile.error ? null : profile.data?.profileVersion ?? null, blockedByDraft: resumeDirty, onReviewReady: openResume })}
          {optionalHeaderActions}
          {refresh.error ? <p role="alert">{refresh.error.message} The saved posting remains available.</p> : null}
          {profile.error ? <p role="alert">Profile unavailable: {profile.error.message}</p> : null}
          {settings.error ? <p role="alert">Saved resume preference unavailable. Choose a resume type explicitly above.</p> : null}
        </header>
        <TabsContent value="fit" forceMount>
          {currentRequirements?.status === "complete" && currentRequirements.credentials === undefined
            ? <p>Credential demands were unchecked in the saved extraction. Refresh requirements to include certifications and licenses in Fit.</p>
            : null}
          <PersonFitPanel jobId={jobId} sources={sources.data?.sources ?? []} achievements={wording.data?.roles.flatMap((role) => role.achievements) ?? []} defaultMode={settings.data?.resumeMode ?? null} managedPreparation={Boolean(preparationControls)} requirementsStatus={currentRequirements?.status} requirementSources={requirements.data ?? null}
            preparationNotice={reason && (!unsupportedLanguage || reason.runId) ? <p role="status">
              {!unsupportedLanguage ? reason.detail + " " : null}
              {reason.runId ? <Link to="/runs/$runId" params={{ runId: reason.runId }}>View preparation run</Link> : null}
            </p> : null} />
          {overview.map(renderSection)}
          <PostingAvailabilityPanel posting={posting} />
          <RelatedPostings key={jobId} jobId={jobId} postingRevision={posting.revision} />
          <details className="job-workspace-inspection"><summary>Posting, availability and requirement details</summary>
            <JobDescription text={posting.description} />
            <RoleAnalysisPanel jobId={jobId} postingRevision={posting.revision} />
            <RequirementsPanel jobId={jobId} postingRevision={posting.revision} />
            <p>Posting revision {posting.revision} · source {posting.source_id}, revision {posting.source_revision}</p>
            <EmployerPostingSourcesPanel key={jobId} jobId={jobId} postingRevision={posting.revision} />
            <Button type="button" variant="outline" disabled={!postingRefresh.available || refresh.isPending || refreshing} onClick={() => refresh.mutate(posting.revision)}>Refresh posting</Button>
            {refreshRun && refreshing ? <p role="status">{refreshRun.waitReason === "source_cooldown"
              ? <>The source asked JobCtrl to wait. Refresh resumes {formatRetryDate
                ? <>after <time dateTime={formatRetryDate.toISOString()}>{formatRetryDate.toLocaleString()}</time></>
                : "when the source is available"}. </>
              : "Posting refresh queued. "}<Link to="/runs/$runId" params={{ runId: refreshRun.runId }}>View or stop refresh</Link></p> : null}
            {refreshRun?.status === "failed" ? <p role="status">The refresh could not finish. The saved posting remains available. <Link to="/runs/$runId" params={{ runId: refreshRun.runId }}>View refresh details</Link></p> : null}
            {!postingRefresh.available ? <p>{postingRefresh.reason}</p> : null}
          </details>
          {affectedMatches ? <details className="job-workspace-inspection"><summary>Update affected matches</summary>{affectedMatches}</details> : null}
        </TabsContent>
        <TabsContent value="resume" forceMount>
          <ResumePanel jobId={jobId} profileVersion={profile.data?.profileVersion ?? null} defaultMode={settings.data?.resumeMode ?? null} managedPreparation={Boolean(preparationControls)} reviewSelection={reviewSelection} onProfileChanged={() => { void profile.refetch(); void wording.refetch(); }} />
        </TabsContent>
        {application.length ? <TabsContent value="application" forceMount>{application.map(renderSection)}</TabsContent> : null}
        {people.length ? <TabsContent value="people" forceMount>{people.map(renderSection)}</TabsContent> : null}
        {offer.length ? <TabsContent value="offer" forceMount>{offer.map(renderSection)}</TabsContent> : null}
    </Tabs> : null}
  </main>;
}
