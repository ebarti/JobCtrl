# Operations and Events API

The Python foundation and feature adapters are being integrated. This page
states target semantics, not a completed API inventory or product verification.
HTTP, CLI and the DBOS worker invoke the same Python application actions;
no JSON-RPC bridge or TypeScript business writer remains at cutover.

## Starting Work

The foundation reserves `/v1/actions/{action}` for registered durable feature
actions and `/v1/action-runs/{run_id}` for their runs. A durable submission
returns 202 after the action and DBOS enqueue commit together. The receipt identifies accepted
work; it does not imply completion, external submission or approval. Features
own validation, idempotency, source fences and external-effect authority.

The complete application's `discovery.search` action records an execution of
Discovery and its interest in each eligible complete vacancy. Its source run
may finish while the enclosing action is still `running`. Source counts,
`failures` and `acquisitionStatus` describe Discovery. The separate `preparation`
result reports `status`, `assessedJobs`, `failedJobs`, and `{jobId, stage, code}`
for each preparation failure. A source or preparation failure makes the result
`partial` when the search retained work. An all-source failure without retained
jobs fails the action. Discovery-only installations return `preparationAvailable: false`.

`prepareResumes: true` requests a verified draft PDF and adds `readyResumes` to
the result. Search admission freezes `minFitScore` (defaulting to the setting)
and `allowBelowThreshold` (default `false`). The override applies only to the
numeric cutoff. Each requester uses the current effective Fit, including its
applicable manual correction, and records its own eligibility or hold. Automatic
composition uses approved wording from Profile. Wording review and role analysis
are available as separate actions.

`GET /v1/preparation/runs/{run_id}` includes `executionPolicy`, `stagePlan` and
`sharedAssessments` for new searches. Each link records the observed job and
posting revision, the vacancy, Profile, generation and `assessmentRunId`.
`disposition` is `started`, `joined` or `reused`. `assessmentStatus` and `stage`
describe the assessment worker. The link's `status` describes delivery to this
search. Accepted Requirements and Fit appear as search steps with the shared
owner and generation. A search can finish below its cutoff while another search
receives a PDF from the same score. Stopping one search leaves an owner needed
by another search active. Worker replacement resumes the admitted missing stage
and keeps its provider accounting. Predecessor runs retain their recorded plan.

New `discovery.search` requests freeze automatic source pagination. Legacy
`resultsPerSite` settings/action fields and CLI `--results-per-site` are accepted
for compatibility but cannot impose a provider-emission limit on a new search.
The CLI option is hidden from help. Settings retain its saved numeric value,
while both metadata views mark it `activation: inactive`, `editable: false`
and `locked: true`; it is not an effective control for a new search.
`newJobLimit` bounds committed canonical new jobs across source families. Known
and filtered provider emissions do not consume that quota. Pending cards
received before the limit may still record an exact known sighting. Distinct
search controls can run concurrently. Duplicate active launch payloads
return `action_scope_busy` with the admitted run ID.

An incomplete posting stays in Discovery. The result’s `detailUnavailable`
maps source-detail reasons to listing counts. Per-board coverage exposes those
counts and `assessmentHeld.vacancy_source_conflict` for conflicting complete
sources. An accepted complete sighting can subscribe to the vacancy’s assessment.

Previously admitted finite requests resume unchanged. The recorded unit termination distinguishes
`budget_exhaustion`, confirmed `source_exhausted` and provider safety stops;
page/provider limits or unknown termination cannot report source exhaustion.

`POST /v1/actions/preparation.run` also accepts the explicit saved-job recovery
body `{"recipe":"assess","scope":"selected","job_ids":["JOB_ID"],"limit":100}`.
It requires one to 1,000 exact saved IDs and performs enrichment, role analysis,
Requirements and Fit without acquisition, wording or resume work. The receipt's
run joins `GET /v1/preparation/runs/{run_id}` for the frozen cohort and stage
outcomes. A job step exposes `postingRevision` when it recorded the posting
revision in its own input. While independent assessments are queued or
running, the public preparation run includes their job ID, posting revision,
source hash and action status in `pendingSearchAssessments`. The Jobs UI joins
that binding to the current posting or to the accepted posting revision from
the same run. It also checks the recorded revision before showing a failure. For a job with no Fit
score, the composed Jobs query also exposes the accepted Requirements status
and revision when they are current for that posting. This initial-assessment recipe cannot bypass Fit's manual-refresh fence
for previously accepted qualification. Failed work preserves accepted artifacts.
The `requirements-v2` operation stamp includes the generation, frozen catalog
and the selected jobs' direct Education/Languages demands. An operation from an
incompatible generation cannot resume or replay under the new writer. Ordinary
reads, Profile saves and wording decisions admit no refresh. A non-English
posting's accepted language-gate outcome stops preparation before Fit and
creates no zero-score substitute.
Same-run worker replay retains terminal failed/blocked stages; only an explicit
new preparation retry can reattempt them. A failed initial composition with
`wording_choice_required` can also record a separate delivery in
`wordingChoiceDrafts` on the preparation run. This records the job, remaining
achievement choices, status, reason and the later action and PDF identifiers.
Selecting the last outstanding approved version in Profile admits
`preparation.resume_after_wording_choice` for eligible requests. That action
uses accepted Requirements and Fit, checks the request's original cutoff and
publishes the first verified PDF. The original run and steps keep their
recorded outcome.

The registered preparation finalizer
seals interrupted run/step status when the action is cancelled or fails,
including workflow recovery without a live feature handler. This changes no
model receipt, uncertain usage or accepted score.

## Workflow Runs

Reads should expose execution identity, progress, cancellation and truthful
terminal or ambiguous state without leaking sensitive payloads. Cancellation is
a request until actual execution settles. Retries preserve committed work and
must not renew stale approval or repeat an uncertain external effect.

## Pipeline Operations Snapshot

Operational reads distinguish current-run work, explicitly admitted backlog,
global state, source progress, capacity, freshness and uncertainty. A source
finishing is not equivalent to all downstream work finishing.

## Capacity, Active Work, and Task Queue

Capacity and queue details are operational observations, not proof a workflow
completed. Preserve run identity and do not combine independently owned work
into a misleading completion percentage. Exact fields remain subject to the
integrated feature contract.

## Server-Sent Events

The reserved `/v1/events/stream` carries bounded invalidations committed in the
same transaction as the owning mutation. A rolled-back mutation emits no
visible event. Payloads omit credentials, raw Profile evidence and generated
documents. The shell owns one connection; feature handlers re-read or invalidate
their public queries. Errors and reconnection must not manufacture events or
completion. Exact framing and reconnect details require integrated verification.

<a id="health-and-json-rpc"></a>
## Health and Readiness

`/v1/health` is reserved for local readiness. Health must distinguish API,
worker and durable-execution availability where relevant; a blocked probe alone
does not prove a service is down. The earlier JSON-RPC health contract is
retired at cutover. Inspect the integrated implementation and independent
listener/process evidence before changing runtime state.

The health response reports the serving `apiPid` and distinguishes the
path-scoped workspace identity from the actual PostgreSQL `databaseInstanceId`.
The lookup `GET /v1/action-runs/by-idempotency-key?action={action}` takes the
key in the `Idempotency-Key` header and can find an accepted action; a 404 is
an observation, not proof that an in-flight admission can never complete.

## Implementation Map

The provisional composition, HTTP, event and durable-action interfaces are in
the [foundation contract](../plans/2026-11-06-python-contracts.md). Feature
adapters are in `workers/automation/src/jobctrl/features/`; shared infrastructure
is in `workers/automation/src/jobctrl/app/`. The
[pipeline reference](../architecture/pipeline/index.md) owns operational
invariants. Real integrated journeys are required before declaring parity.

The detail read for `GET /v1/action-runs/{runId}` adds `modelUsage` when the
run owns a model attempt that may have reached the provider. Runs without
such attempts omit the field. The detail-only expansion includes
`inputTokens`, `outputTokens`, whether Codex subscription usage was observed,
and optional `codexWeeklyEstimate` with `estimatedPercent`,
`sampleMinPercent`, `sampleMaxPercent`, `sampleCount`, `resetsAt` and
`source`. The sample spread reflects observations of shared account usage
and can be affected by other clients. This read only uses local receipts.
