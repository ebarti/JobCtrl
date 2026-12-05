import { boardLabel } from "../boards.js";
import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";

import { Button } from "../../../shared/ui/button.js";
import { Progress } from "../../../shared/ui/progress.js";
import { StatusBadge } from "../../../shared/ui/status-badge.js";
import type { DiscoverySearchController } from "../hooks/useDiscoverySearchController.js";
import { DiscoveryBoardCoverage } from "./DiscoveryBoardCoverage.js";
import { useDiscoverySearchFeedback } from "../hooks/useDiscoverySearchFeedback.js";

import "./discovery-search-feedback.css";

export interface DiscoveryAssessmentProgress {
  phase: "acquiring" | "assessing" | "preparing" | null;
  currentPreparation?: DiscoverySearchController["assessment"];
  checkingCurrent?: boolean;
  resumeProgress?: Readonly<Record<string, "awaiting_wording" | "resuming_wording" | "retrying">> | undefined;
  readyResumes: number | null;
  joined?: number; reused?: number; belowCutoff?: number;
  assessedJobs: number | null; failedJobs: number | null; totalJobs: number | null;
  checkpoint: { postingsChecked: number | null; requirementsChecked: number | null; phase: "checking" | "checking_each_job" | "normalizing" | "qualifying" } | null;
  postingRetryAt: number | null;
  skippedJobs: number | null;
  skipped: readonly { jobId: string; reason: string }[];
  failures: readonly { jobId: string; stage: string; code: string | null }[];
  unavailable: boolean;
}
export type DiscoverySearchFeedbackRenderer = (controller: DiscoverySearchController, render: (progress?: DiscoveryAssessmentProgress) => ReactNode) => ReactNode;

const STATUS_LABELS: Readonly<Record<string, string>> = {
  queueing: "Queueing search…", pending: "Search pending", queued: "Search queued", running: "Searching for jobs",
  start_failed: "Search could not be queued", completed: "Search completed", partial: "Search completed · some sources unavailable",
  failed: "Search failed", "cancel-requested": "Stop requested", cancelled: "Search cancelled",
  "status-unavailable": "Search status unavailable", checking: "Checking search status…", unconfirmed: "Search request needs confirmation",
};
const WEEKLY_CODES = new Set(["codex_shared_weekly_limit_reached", "codex_shared_weekly_usage_unavailable", "codex_jobctrl_weekly_usage_unavailable",
  "codex_estimated_jobctrl_weekly_usage_unavailable", "codex_estimated_jobctrl_weekly_limit_reached"]);

function sourceLabel(failure: DiscoverySearchController["sourceFailures"][number]) {
  return failure.boards?.map((board) => boardLabel(board)).join(", ") ?? "Employer source";
}

function retryTime(epochSeconds: number | undefined) {
  if (epochSeconds === undefined) return null;
  const date = new Date(epochSeconds * 1000);
  if (Number.isNaN(date.getTime())) return null;
  return <> (<time dateTime={date.toISOString()}>{date.toLocaleString()}</time>)</>;
}

function groupSourceFailures(failures: DiscoverySearchController["sourceFailures"]) {
  const groups = new Map<string, { key: string; failure: typeof failures[number]; failures: typeof failures }>();
  for (const failure of failures) {
    // Group recorded identities and exact messages, never inferred prose meaning.
    const key = JSON.stringify([failure.sourceFamily ?? null, failure.boards ? [...failure.boards].sort() : null, failure.sourceId ?? null, failure.code, failure.message ?? null]);
    const group = groups.get(key);
    if (group) group.failures.push(failure);
    else groups.set(key, { key, failure, failures: [failure] });
  }
  return [...groups.values()];
}

/** Shared factual feedback for the Jobs header and the independent run panel. */
export function DiscoverySearchFeedback({ controller, spendingAction, assessmentProgress }: { readonly controller: DiscoverySearchController; readonly spendingAction?: ReactNode; readonly assessmentProgress?: DiscoveryAssessmentProgress | undefined }) {
  const { action, recovery, counts } = controller;
  const current = assessmentProgress?.unavailable ? undefined : assessmentProgress?.currentPreparation;
  const assessment = current ?? controller.assessment;
  const resumeProgress = (current && assessmentProgress?.resumeProgress) || {};
  const status = controller.status === "partial" && current?.status === "succeeded" && !Object.keys(resumeProgress).length &&
    controller.acquisitionStatus === "completed" && !controller.sourceFailures.length ? "completed" : controller.status;
  const feedback = useDiscoverySearchFeedback(controller);
  const active = ["queueing", "pending", "queued", "running", "cancel-requested"].includes(status);
  const needsReconciliation = Boolean(recovery.record && (["unconfirmed", "status-unavailable", "start_failed"].includes(status) || controller.hasUnconfirmedRequest));
  const accountingFailure = status === "failed" && action?.errorCode === "cost_accounting_unavailable";
  const assessedJobs = assessment?.assessedJobs ?? assessmentProgress?.assessedJobs ?? null;
  const readyResumes = assessment?.readyResumes ?? assessmentProgress?.readyResumes ?? null;
  const wordingProposals = controller.assessment?.wordingProposals ?? 0;
  const wordingIssues = controller.assessment?.wordingIssues ?? 0;
  const failedJobs = assessment?.failedJobs ?? assessmentProgress?.failedJobs ?? null;
  const skippedJobs = assessment?.skippedJobs ?? assessmentProgress?.skippedJobs ?? null;
  const checkpoint = active && !action?.cancellationRequested && !controller.assessment && !assessmentProgress?.unavailable ? assessmentProgress?.checkpoint : null;
  const postingRetryAt = active && !action?.cancellationRequested ? assessmentProgress?.postingRetryAt : null;
  const postingCooldown = postingRetryAt != null ? controller.activeCooldowns.find((wait) => wait.board === "linkedin") : undefined;
  const postingDeadline = Math.max(postingRetryAt ?? 0, postingCooldown?.retryAtEpochSeconds ?? 0);
  const timeNow = Date.now() / 1000;
  const acquisitionWaits = controller.cooldowns.filter((wait) => {
    const deadline = wait.retryAtEpochSeconds;
    return (deadline === undefined || deadline > timeNow) &&
      (wait.board !== "linkedin" || postingDeadline <= (deadline ?? timeNow));
  });
  const acquisitionCooling = acquisitionWaits.some((wait) => wait.board === "linkedin");
  const postingWaitEstimated = postingCooldown?.retryAtEpochSeconds === postingDeadline &&
    postingCooldown.retryDelaySource === "estimated";
  const skipped = assessment?.skipped ?? assessmentProgress?.skipped ?? [];
  const unsupportedLanguages = skipped.filter((item) => item.reason === "unsupported_posting_language").length;
  const noRequirements = skipped.filter((item) => item.reason === "no_extractable_requirements").length;
  const assessmentFailures = assessment?.failures ?? assessmentProgress?.failures ?? [];
  const pending = Object.values(resumeProgress);
  const awaiting = pending.filter(state => state === "awaiting_wording").length;
  const resuming = pending.filter(state => state === "resuming_wording").length;
  const retrying = pending.filter(state => state === "retrying").length;
  const checkingRecovery = assessmentProgress?.checkingCurrent && assessmentFailures.some(failure => ["compose", "render"].includes(failure.stage));
  const onlyStoppedDrafts = assessmentFailures.length > 0 && assessmentFailures.every(({stage}) => stage === "compose" || stage === "render");
  const onlyWordingFailures = assessmentFailures.length > 0 && assessmentFailures.every(({stage}) => stage === "wording");
  const failureLabel = onlyStoppedDrafts ? `${failedJobs} ${failedJobs === 1 ? "résumé" : "résumés"} stopped`
    : onlyWordingFailures ? `${failedJobs} wording ${failedJobs === 1 ? "check" : "checks"} failed` : `${failedJobs} failed`;
  const retryingLabel = `${retrying} ${retrying === 1 ? "résumé" : "résumés"} retrying`;
  const waitingLabel = `${awaiting} awaiting a wording choice`;
  const resumingLabel = `${resuming} ${resuming === 1 ? "résumé" : "résumés"} in progress`;
  const wordingOnlyRecheck = controller.sourceFailures.length === 0 && assessmentFailures.length > 0 &&
    assessmentFailures.every(({ stage, code }) => stage === "wording" && code === "fit_wording_scope_changed");
  const outcomes = [
    { count: awaiting, label: waitingLabel, tone: "warn" },
    { count: resuming, label: resumingLabel, tone: "info" },
    { count: retrying, label: retryingLabel, tone: "info" },
    { count: wordingOnlyRecheck || checkingRecovery ? 0 : failedJobs, label: failureLabel, tone: "danger" },
    { count: skippedJobs, label: `${skippedJobs} skipped`, tone: "muted" },
  ] as const;
  const visibleOutcomes = outcomes.filter(outcome => outcome.count !== null && outcome.count > 0);
  const weeklyBlock = [action?.errorCode, ...assessmentFailures.map((failure) => failure.code), ...controller.sourceFailures.map((failure) => failure.code)]
    .some((code) => code != null && WEEKLY_CODES.has(code));
  const resumeFailures = assessmentFailures.some(({stage}) => ["wording", "compose", "render"].includes(stage));
  const label = accountingFailure ? "Search stopped for missing cost tracking"
    : active && assessmentProgress?.phase === "preparing" ? "Preparing résumés"
    : active && assessmentProgress?.phase === "assessing" ? "Assessing saved jobs"
    : status === "partial" && checkingRecovery ? "Search completed · checking preparation"
    : status === "partial" && wordingOnlyRecheck ? "Search completed · wording needs another review"
    : status === "partial" && resumeFailures ? "Search completed with résumé preparation issues"
    : status === "partial" && failedJobs !== null && failedJobs > 0 ? controller.sourceFailures.length ? "Search completed · source and fit assessment issues" : "Search completed · some fit assessments unavailable"
    : status === "partial" && awaiting && !controller.sourceFailures.length ? "Search completed · wording choice needed"
    : status === "partial" && (resuming || retrying) && !controller.sourceFailures.length ? "Search completed · preparing résumés"
    : status === "partial" && !controller.sourceFailures.length ? "Search completed with issues"
    : STATUS_LABELS[status] ?? (controller.blockedReason ? "Search needs attention" : "Ready to search");
  const sourceFailureGroups = groupSourceFailures(controller.sourceFailures);
  const displayedFailures = feedback.terminal ? sourceFailureGroups.filter(({ failure }) => feedback.sourceState(failure) === "enabled") : sourceFailureGroups;
  const disabledFailures = feedback.terminal && sourceFailureGroups.some(({ failure }) => feedback.sourceState(failure) === "disabled");
  const unknownSources = feedback.terminal && sourceFailureGroups.some(({ failure }) => feedback.sourceState(failure) === "unknown");
  const sourceOnly = feedback.terminal && controller.assessmentAvailable === false;
  const assessmentCount = assessedJobs === null ? null : assessmentProgress?.totalJobs != null
    ? `${assessedJobs} of ${assessmentProgress.totalJobs} jobs assessed`
    : `${assessedJobs} jobs assessed`;
  const staleCounts = controller.countsStale || assessmentProgress?.unavailable;
  return <section className="discovery-search-feedback" aria-label="Job search progress" data-search-state={status}>
    {!feedback.dismissed && !feedback.loading ? <>
    <div className="discovery-search-status">
      <div className="discovery-search-status-row" role="status" aria-atomic="true">
        <h2 data-typography="strong-body">{label}</h2>
        {(counts || assessmentCount || readyResumes !== null || wordingProposals > 0 || wordingIssues > 0) ? <div className="discovery-search-counts">
          {staleCounts ? <span>Last recorded</span> : null}
          {counts ? <StatusBadge tone={counts.newJobs > 0 ? "ok" : "muted"}>{counts.newJobs} new jobs</StatusBadge> : null}
          {assessmentCount ? <StatusBadge>{assessmentCount}</StatusBadge> : null}
          {readyResumes !== null ? <StatusBadge tone={readyResumes > 0 ? "ok" : "muted"}>{readyResumes} {readyResumes === 1 ? "résumé" : "résumés"} ready</StatusBadge> : null}
          {wordingProposals > 0 ? <StatusBadge>{wordingProposals} wording {wordingProposals === 1 ? "proposal" : "proposals"} prepared for review</StatusBadge> : null}
          {wordingIssues > 0 ? <StatusBadge tone="danger">{wordingIssues} wording {wordingIssues === 1 ? "proposal needs" : "proposals need"} attention</StatusBadge> : null}
          {visibleOutcomes.map(({ label, tone }) => <StatusBadge key={label} tone={tone}>{label}</StatusBadge>)}
        </div> : null}
      </div>
      {active ? <Progress value={null} aria-label="Job search progress" className="discovery-search-progress" /> : null}
    </div>
    {acquisitionWaits.map((wait) => <p key={wait.board}>{boardLabel(wait.board)} paused this search. {controller.linkedInPaused
      ? "You can continue in" : "JobCtrl will retry automatically. Earliest retry in"} {Math.ceil(wait.retryAtEpochSeconds === undefined
        ? wait.retryAfterSeconds : wait.retryAtEpochSeconds - timeNow)} seconds
      {retryTime(wait.retryAtEpochSeconds)}{wait.retryDelaySource === "estimated" ? " (estimated)" : ""}.</p>)}
    {postingRetryAt != null && !acquisitionCooling ? <p role="status">LinkedIn paused posting checks. JobCtrl will retry automatically.
      {postingDeadline > timeNow ? <> Earliest retry{retryTime(postingDeadline)}{postingWaitEstimated ? " (estimated)" : ""}.</> : null}</p> : null}
    {checkpoint && assessmentProgress?.totalJobs != null ? <p aria-label="Fit preparation progress">
      {checkpoint.postingsChecked !== null ? `${checkpoint.postingsChecked} of ${assessmentProgress.totalJobs} postings checked. ` : ""}
      {checkpoint.requirementsChecked !== null ? `Requirements checked for ${checkpoint.requirementsChecked} of ${assessmentProgress.totalJobs} jobs. ` : ""}
      {checkpoint.phase === "checking_each_job" ? "Scoring eligible jobs as checks finish." :
        checkpoint.phase === "qualifying" ? "Checking Profile evidence." : checkpoint.phase === "normalizing" ? "Reconciling requirements." : "Checking postings and requirements."}
    </p> : null}
    {sourceOnly ? <p>Initial fit assessment is unavailable in this application.</p> : null}
    {assessmentProgress?.unavailable && !controller.assessment ? <p role="alert">Fit assessment progress could not be checked. Recorded search status remains visible.</p> : null}
    {!active && assessmentFailures.some(({ stage, code }) => stage === "fit" && code === "fit_non_verbatim_quote") ? <p>
      A Fit quote did not match its source. Retry the unfinished jobs to assess the remaining requirements.
      {action ? <> <Link to="/runs/$runId" params={{ runId: action.runId }}>View search outcomes</Link></> : null}
    </p> : null}
    {controller.linkedInPaused ? <p>Saved jobs can still be assessed while LinkedIn is paused.</p> : null}
    {weeklyBlock ? <div><p>A Codex weekly limit paused model work. Check the limit in Budgets, then retry the unfinished work.</p>{spendingAction}</div>
      : accountingFailure ? <div><p>Search stopped because the selected model needs monetary cost tracking. {counts ? "" : "Job sources were not searched. "}Review the daily limit and billing mode in Budgets, then start again.</p>{spendingAction}</div> : status === "failed" ? <p>The search did not complete. Any jobs already saved remain available.</p> : null}
    </> : null}
    {status === "cancel-requested" ? <p>{action?.cancellationDelivery === "pending"
      ? "The workflow service has not confirmed receipt. Retry stop when it is available."
      : "Waiting for this search to settle."}</p> : null}
    {status === "status-unavailable" ? <p role="alert">Current search status could not be checked. Any counts shown are the last recorded values; another search remains blocked.</p> : null}
    {controller.historyError && !controller.statusUnavailable ? <p role="alert">Search history could not be refreshed.{counts ? " The last recorded counts remain visible." : " Job counts are unavailable."}</p> : null}
    {!active && controller.blockedReason && status !== "status-unavailable" ? <p>{controller.blockedReason}</p> : null}
    {needsReconciliation ? <div className="discovery-search-recovery" role="alert"><p>The earlier request keeps its original identity. Check that request before starting another search.</p><Button type="button" size="sm" variant="outline" disabled={recovery.checking} onClick={() => { void controller.checkPrevious(); }}>Check previous search</Button></div> : null}
    {!recovery.ready && recovery.error ? <p role="alert">Session recovery storage is unavailable or invalid. Restore it before starting a search.</p> : null}
    {controller.startError ? <p role="alert">Search could not be confirmed: {controller.startError.message}</p> : null}
    {controller.startMessage ? <p role="status">{controller.startMessage}</p> : null}
    <div className="discovery-search-actions">
      {controller.resumeFromRunId ? <Button type="button" size="sm" variant="outline" disabled={!controller.canContinue} onClick={controller.continueSearch}>Continue LinkedIn search</Button> : null}
      {feedback.canDismiss ? <Button type="button" size="sm" variant="ghost" aria-label={feedback.dismissed ? "Show last search result" : "Dismiss last search result"} onClick={feedback.dismissed ? feedback.show : feedback.dismiss}>{feedback.dismissed ? "Show last search result" : "Dismiss result"}</Button> : null}
      {controller.canStop ? <Button type="button" size="sm" variant="outline" disabled={controller.isStopping} onClick={() => controller.requestStop()}>{controller.isStopping ? "Requesting stop…" : action?.cancellationDelivery === "pending" ? "Retry stop" : "Request stop"}</Button> : null}
      {controller.statusUnavailable || controller.historyError ? <Button type="button" size="sm" variant="outline" onClick={controller.refresh}>Check search status</Button> : null}
      {action || controller.sourceFailures.length ? <details className="discovery-search-details"><summary>Search details</summary>
        {assessmentProgress?.joined ? <p>Joined an assessment already in progress for {assessmentProgress.joined} {assessmentProgress.joined === 1 ? "job" : "jobs"}.</p> : null}
        {assessmentProgress?.reused ? <p>Reused a saved assessment for {assessmentProgress.reused} {assessmentProgress.reused === 1 ? "job" : "jobs"}.</p> : null}
        {assessmentProgress?.belowCutoff ? <p>{assessmentProgress.belowCutoff} {assessmentProgress.belowCutoff === 1 ? "job fell" : "jobs fell"} below this search’s résumé cutoff.</p> : null}
        {action ? <p>Run {action.runId}{action.errorCode ? ` · ${action.errorCode}` : ""}</p> : null}
        {feedback.dismissed ? <p>{label}{counts ? ` · ${counts.newJobs} new jobs` : ""}</p> : null}
        {feedback.dismissed && assessmentCount ? <p>{[assessmentCount, ...visibleOutcomes.map(outcome => outcome.label)].join(" · ")}</p> : null}
        {feedback.dismissed && sourceOnly ? <p>Initial fit assessment is unavailable in this application.</p> : null}
        {counts ? <p>{counts.observedJobs} observed</p> : null}
        {controller.recorded ? <DiscoveryBoardCoverage run={controller.recorded} /> : null}
        {controller.postings && controller.postings.received > 0 ? <p>{controller.postings.received} received · {controller.postings.duplicate} already saved · {controller.postings.excluded} excluded · {controller.postings.pending} pending</p> : null}
        {unsupportedLanguages > 0 ? <p>{unsupportedLanguages} {unsupportedLanguages === 1 ? "posting was" : "postings were"} skipped because only English postings are supported.</p> : null}
        {noRequirements > 0 ? <p>{noRequirements} {noRequirements === 1 ? "posting had" : "postings had"} no in-scope requirements to assess.</p> : null}
        {displayedFailures.length > 0 ? <ul aria-label="Search source failures">{displayedFailures.map(({ key, failure, failures }) => {
          const unitCount = failures.every((item) => item.unitId) ? new Set(failures.map((item) => item.unitId)).size : null;
          return <li key={key}><strong>{sourceLabel(failure)}</strong>: {failure.message ?? failure.code}<span> · {unitCount === null ? `${failures.length} recorded ${failures.length === 1 ? "failure" : "failures"}` : `${unitCount} ${unitCount === 1 ? "query/location combination" : "query/location combinations"} affected`}</span></li>;
        })}</ul> : null}
        {disabledFailures ? <p>Includes recorded failures from sources no longer enabled.</p> : null}
        {unknownSources ? <p>Current source selection could not be verified.</p> : null}
        {controller.sourceFailures.length ? <ol aria-label="Recorded source failures">{controller.sourceFailures.map((failure, index) => <li key={`${failure.unitId ?? failure.sourceId ?? "source"}:${index}`}>
          {feedback.terminal ? <p>{feedback.sourceState(failure) === "disabled" ? "Currently not selected or disabled" : feedback.sourceState(failure) === "enabled" ? "Currently enabled" : "Current source selection unknown"}</p> : null}
          <p><strong>{sourceLabel(failure)}</strong>: {failure.message ?? failure.code}</p>
          <p>Code: {failure.code}{failure.boards ? ` · Boards: ${failure.boards.join(", ")}` : ""}{failure.sourceFamily ? ` · Family: ${failure.sourceFamily}` : ""}{failure.sourceId ? ` · Source: ${failure.sourceId}` : ""}{failure.unitId ? ` · Search unit: ${failure.unitId}` : ""}</p>
        </li>)}</ol> : null}
        {assessmentFailures.length ? <ol aria-label="Recorded preparation failures">{assessmentFailures.map((failure, index) => <li key={`${failure.jobId}:${failure.stage}:${index}`}><p>Job: {failure.jobId} · Stage: {failure.stage} · Code: {failure.code ?? "Not recorded"}</p></li>)}</ol> : null}
        {skipped.length ? <ol aria-label="Skipped fit assessments">{skipped.map((item) => <li key={item.jobId}>Job: {item.jobId} · {item.reason === "off_target_role" ? "Outside this search’s target roles" : item.reason === "unsupported_posting_language" ? "English postings only" : item.reason === "no_extractable_requirements" ? "No in-scope requirements" : item.reason === "posting_language_undetermined" ? "Posting language uncertain" : item.reason === "requirements_undetermined" ? "All requirements undetermined" : "Skipped"}</li>)}</ol> : null}
      </details> : null}
    </div>
    {feedback.error ? <p role="alert">{feedback.error}</p> : null}
    {controller.stopError ? <p role="alert">Could not confirm stop: {controller.stopError.message}. Check search status before retrying.</p> : null}
  </section>;
}
