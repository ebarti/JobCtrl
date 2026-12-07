# Local Python API


The optional [saved-jobs MCP bridge](user/normal-flows.md#read-saved-jobs-from-a-local-mcp-client)
is a separate local stdio process. Its input, output and authority are
intentionally narrower than the Jobs HTTP API. The process opens the selected
PostgreSQL workspace using its current database instance identity and a
read-only connection, without initializing the HTTP application or a worker.

The local Python HTTP application is the browser-facing boundary for JobCtrl's
transformed source runtime. This page keeps its existing documentation URL.
Feature routes call the same application services as CLI and durable workers;
there is no Fastify business authority or TypeScript/Python JSON-RPC hop.

## Shared routes

Interviews exposes its installed editorial collections through `GET /v1/interviews/practice-sets` and `GET /v1/interviews/practice-sets/{setId}`. The index contains metadata and counts. A set detail retains ordered source keys, prompt wording, direction, probes and any explicit catalog-card link. Set detail also returns the source instructions. `GET /v1/interviews/practice-playbook` returns the installed edition, introduction and ordered method sections. All three reads work without a job or provider.

| Route | Contract |
| --- | --- |
| `GET /v1/health` | Application/schema/workspace identity, selected features, live dispatch readiness and model accounting. |
| `GET /v1/setup/status` | Public Profile/provider/browser/PostgreSQL/DBOS/worker/policy readiness; configuration and verified readiness are distinct. |
| `GET /v1/settings` | Direct non-secret settings snapshot with integer `revision` and derived read-only `modelAccounting` (selected provider/model, availability, cost source and exact quote). Derivation does not contact providers or inspect credentials. |
| `PATCH /v1/settings` | Partial top-level values plus required `expectedRevision`; returns a new snapshot or 409 for stale input. Nested maps replace the supplied map. |
| `GET /v1/credentials` | Credential configuration/status metadata and shared settings revision; never secret values. |
| `PATCH /v1/credentials` or `/v1/credentials/batch` | Requires `expectedRevision`; stale input performs no native mutation. |
| `DELETE /v1/credentials/{key}` | Requires `?expectedRevision=N`; UI normally uses the batch operation. |
| `/v1/providers/status`, `/v1/providers/models` | Provider readiness and live supported model catalogs. |
| `POST /v1/actions/{action}` | Direct feature payload; optional `Idempotency-Key`; 202 after action acceptance and DBOS enqueue commit. |
| `GET /v1/action-runs` | Newest-first `{runs,nextCursor,hasMore}`; optional `before` run ID and `limit` from 1 to 200. |
| `GET /v1/action-runs/{runId}` | Current admission/execution result and cancellation state. |
| `GET /v1/action-runs/summary` | Recorded status counts, total, active and pending cancellation counts. |
| `GET /v1/action-runs/by-idempotency-key?action=...` | Exact `Idempotency-Key` header lookup without returning its request payload; a missing row is only an observation at read time. |
| `POST /v1/action-runs/{runId}/cancel` | Empty object. Records Stop for the selected run and returns its current receipt. A 202 means delivery is pending. A 200 returns an acknowledged request or a terminal receipt. |
| `GET /v1/events/stream` | Committed SSE, replay cursors, optional database-scoped resume IDs and ordinary-message envelopes. |
| `GET /v1/activity` or `/v1/events` | Newest-first `{events,nextCursor,hasMore}`; optional `before` event ID and bounded `limit`. |
| `GET /v1/activity/{eventId}` | One committed event envelope or 404. |

An action run's `cancellationRequested` records the saved Stop. Its
`cancellationDelivery` is `pending` while delivery remains unconfirmed and
`acknowledged` once DBOS confirms the request. Receipts omit the field
when neither state applies. Retry pending delivery with the same run ID.
An acknowledgement leaves `status` active until the worker or durable execution confirms the outcome.
Terminal receipts from earlier versions may lack delivery evidence.

The health `llmSpend` read model separates `costStatus` and `tokenStatus`, each
`complete`, `unavailable`, `pending` or `unresolved`. A settled native call can
have unavailable monetary cost and complete token usage. `costUsd` is nullable
unless the complete monetary total is known; `knownCostUsd` is only the recorded
subtotal. `costAuthority` describes monetary evidence, while
`accountingComplete` requires both dimensions complete. `activeCalls` counts all
running model receipts with a live owner, including calls admitted on earlier
UTC days. `dailyActiveCalls`, each `lanes[].active` count, both usage statuses,
amounts, `unresolvedCalls`, `unavailableCostCalls` and `unavailableTokenCalls`
relate to calls admitted on the reported UTC day. Predecessor responses omit
`dailyActiveCalls` and count only today's running calls in `activeCalls`.
`unlimited` reflects the current zero-dollar-cap setting. These are
read-only classifications and do not change receipt or admission policy.
`dailyBudgetUsd`, `accountingBlocked`, `monetaryAccountingBlocked` and
`tokenAccountingBlockedLanes` derive from the same settings/receipt snapshot.
The blockers describe historical uncertain or unavailable usage under enabled
limits, not running-call progress or known usage reaching a ceiling. An empty
blocked-lane list means no finite token lane lacks the evidence required for
admission. Digest carries these blockers plus both active counts and the daily unresolved count; unknown
history alone no longer makes its budget status incomplete. Exact amounts and
knowledge statuses remain unchanged even when accounting does not block work.

Feature-owned routes cover Profile, Jobs, Requirements, Fit, Resumes and the
retained optional capabilities. Their owners validate input and publish exact
DTOs. Missing optional features remove their routes; unknown API paths return an
explicit 404, including when static frontend assets are served.

`GET /v1/jobs/{job_id}/neighbors?limit=5` compares the current accepted full
description with visible, accepted postings in the workspace. The limit is 1–20.
Each result gives the job ID, posting revision, title, company, and cosine similarity.
The response includes the source revision, encoder and index versions, document
count, vector-cache hits, and retrieval time in milliseconds. An unavailable
local model returns `model_unavailable`. If it cannot encode every supplied text,
the status is `index_incomplete`. Both return an empty list. A hidden, quarantined,
or incomplete source returns `posting_unavailable`; a deleted source returns 404.
These advisory results grant no identity, assessment, or extraction reuse.

The Jobs URL form submits `POST /v1/actions/jobs.capture_url` with `{ "url": "…" }`,
an `Idempotency-Key` and `Expected-Database-Instance-Id`. The 202 response
identifies the durable run. `GET /v1/jobs/url-imports` returns its source URL,
run ID, current status, cancellation request and delivery state, failure code
and captured job ID.
The mounted Jobs feature advertises `jobs.url_import_queue` in the health
response’s `capabilities` array when it supports this projection. For older
servers the form uses the same action receipt and links to the filtered native
run history at `GET /v1/action-runs?action=jobs.capture_url`.
An active matching URL returns `action_scope_busy` with the existing run ID.
Transient lane or monetary serialization is visible as `waiting_for_capacity`.
The synchronous `POST /v1/jobs/import-url` returns a captured posting or an
immediate error for clients that explicitly use it.

`GET /v1/jobs/{job_id}/requirements/attempts/latest` reads the latest attempt
and any recorded refusal details, even before a job has accepted Requirements.
The snapshot read still returns null until an accepted revision exists.

The reusable requirement library reads `/v1/requirements`,
`/v1/requirements/{id}` and bounded `/v1/requirements/{id}/history` pages
(`kind=revisions|occurrences`, `limit` up to 200, `offset`). Original posting
occurrences remain distinct from canonical meanings and expose accepted-snapshot
and current-source status separately. `/v1/fit/requirement-library` joins the
catalog to recorded achievement assessments and exact approved-wording coverage;
it also lists explicit user associations labeled unassessed. An absent Profile
returns `readiness: "profile_required"` without hiding the catalog.

`POST /v1/fit/associations` requires a stable client association ID, expected
Profile revision, exact requirement revision, achievement source pins and any
optional exact wording binding. The same ID and payload reuse the saved result.
`POST /v1/fit/associations/{id}/state` soft-removes or restores under
`expected_revision`; restoration retains original pins and may remain stale.
Only one active association per achievement/requirement pair is allowed;
`POST /v1/fit/associations/{id}/revisions` changes its optional wording or exact
source pins with a fresh Profile/association revision fence. The bounded
`/{id}/history` reader preserves earlier revisions. These are
user-intent records, never qualification, coverage, wording approval or model
admission. See the [Fit owner reference](../workers/automation/src/jobctrl/features/fit/README.md)
and [Requirements owner reference](../workers/automation/src/jobctrl/features/requirements/README.md)
for exact fields and source-authority boundaries.

`requirements.correct_occurrences` is a version-fenced durable correction of
1–20 selected reusable occurrence meanings; its direct route is
`POST /v1/jobs/{job_id}/requirements/corrections`. It preserves unselected
meaning, binding, evidence and authority, uses a single source-bound revision
batch followed by complete-catalog matching, and records separate correction
provenance. Reasons are guidance rather than evidence. See
[the typed Requirements API](api/jobs-and-materials.md#typed-job-requirements)
for payload, retention and durable call limits.

Maintained wording is separately exposed in the Fit library's `current_wordings`
and `wording_assignments`. `POST /v1/fit/current-wordings` selects an exact
approved variant with a current positive coverage receipt under Profile and
assignment revision fences. Each achievement/requirement pair has one head.
Manual changes cannot introduce multiple maintained alternatives; the existing
manual affected-matches workflow must record a complete grouped justification.
`/{id}/state` removes or source-validates restoration, and bounded `/{id}/history`
retains earlier assignment revisions. Selection changes invalidate their
fingerprint without changing Profile approvals, coverage receipts or accepted
document bytes.

`fit.refresh` declares one active admission per profile. A different idempotency
key for an already pending, queued or running scope receives
`action_scope_busy` with the existing `runId`; an exact retry uses its original
identity. Its required saved-input stamp prevents queued work from absorbing
later edits. Cancellation and transport recovery finalize the feature's
operation receipt in the same transaction as the action transition. See the
[Fit reference](../workers/automation/src/jobctrl/features/fit/README.md) for
scope, progress and limit fields.

`discovery.search` registers its command fingerprint within the workspace.
Distinct searches can run concurrently. A second launch of the same active
command with a different key receives 409 `action_scope_busy` and its existing
`runId`. An exact same-key, same-body retry returns its original run. A lost acknowledgement
retains its key until exact reconciliation. The Jobs launch pins both the saved
Profile revision and the database incarnation used to read its preferences.

`GET /v1/discovery/sources` returns boards from the installed JobStreaming registry and their local state. Change an existing board with `PATCH /v1/discovery/sources/{source_id}/state` and its `expectedRevision`. A preview reads saved observations. Automatic searches run exclusively through JobStreaming. Jobs independently owns the durable `jobs.capture_url` action for a supplied posting URL.

`POST /v1/discovery/posting-rules/preview` accepts
`{ expectedRevision, policy: { version: 1, rules: [...] } }`. Each rule has
`field` (`employer` or `description`), `effect` (`include` or `exclude`)
and `literal`. The response contains a preview fingerprint, the number of saved
postings checked, counts, and up to 50 affected or matching rows with one-based
rule positions. Supply an optional `offset` to see additional rows. The
fingerprint covers the entire preview and is independent of page offset. `POST /v1/discovery/posting-rules/accept` accepts the same
input plus `previewFingerprint`. Acceptance rechecks the settings revision
and result fingerprint inside the settings transaction and returns the saved
settings. Direct settings patches cannot change this policy.

New saved searches use the exact role titles and location/work-arrangement
filters from the pinned Profile revision. `discovery.refresh_targets` records
those literal inputs for inspection. Role matching uses the saved preferences
when a posting is returned.

`GET /v1/discovery/settings` defaults to `boards: ["linkedin"]` when a workspace
has no saved board selection. Saved selections and explicit per-run overrides
can include Indeed and ZipRecruiter.
A cron change or a request to enable the new-job schedule requires a valid
five-field UTC cron expression. An invalid expression returns HTTP 400 with
`invalid_discovery_schedule` and preserves the saved revision. A previously
saved invalid expression is identified by `scheduleIssue: "invalid_cron"` and
can be corrected through the same settings route.

`GET /v1/discovery/runs` includes the canonical run's `failures` list alongside
its counts and status. The latest 100 runs include `createdAt`, `updatedAt`,
the frozen `newJobLimit` when available and `boardCoverage` for selected or
recorded JobStreaming boards. Each row has a `sourceId`, unit counts by
`outcomes`, the run's recorded `rateLimitCount` and, when available,
`lastUnitUpdatedAt`, `sourceStateAtStart` and `postings` by disposition.
An empty outcomes object means no unit was recorded for that board. Count
keys preserve SDK stop reasons such as `source_exhausted`, `page_limit` and
`provider_limit`, the shared `budget_exhaustion` and typed board failures.
When a different SDK stop was recorded for the same unit, optional
`additionalProviderStops` preserves it independently of the final unit outcome.
A historical shared unit without an attributable board result uses
`unattributed`. Source previews return their `sampleLimit` and a saved
`observedAt` per posting. Board failures identify `sourceFamily`, `unitId`, `boards`, `code` and a safe actionable `message`. Historical records retain their original source identifiers. The action result carries the same recorded failures.
New SDK board access failures keep the code `discovery_provider_authentication_configuration`.
Their optional `diagnostic` is `missing_credential`, `provider_access_denied`,
`tls_configuration`, `proxy_configuration`, or `authentication_or_configuration`.
An identified HTTP denial includes `httpStatus` (401 or 403). A committed
`DiscoveryRunUpdated` warning at stage `board_search` includes the same
failure in `payload.sourceFailure` before the SDK acknowledges the event.
Terminal SDK board rate limits use `discovery_provider_rate_limited` and set
`diagnostic` to `rate_limited` in the warning and run result. A terminal board
rate limit stops that board's remaining query and location units for the run.
LinkedIn listing and detail requests share a four-second minimum interval across
runs. Every LinkedIn HTTP 429 pauses that board. JobCtrl honors a positive
`Retry-After` and the minimum request interval. Without a usable header it
uses exponential backoff with jitter and a 120-second ceiling. While the
deadline is outstanding, the run stays active.
Each entry in `cooldowns` includes `retryAtEpochSeconds` (absolute Unix time),
`retryAfterSeconds` (remaining wait), and `retryDelaySource` (`provider` or
`estimated`). `activeCooldowns` provides the current shared deadlines, including
when a search has finished acquiring jobs and is waiting to check its postings.
The worker counts time spent offline
toward that same deadline. The same run automatically
resumes pending acquisition unless cancelled or its job limit is already met.
A user-started `jobs.refresh` pins the saved job and posting revision before
fetching. An observed top-level HTTP 429 for that LinkedIn posting commits the
same board deadline as Discovery and reschedules the owning action. Three
observed throttles end the action and leave the last shared cooldown intact.
A refusal at the local host gate can also defer a saved refresh. The recorded
`JobPostingHostCooldown` event reports the observed gate deadline or the
estimated fallback. This event carries no HTTP status or provider header.
`GET /v1/jobs/{job_id}/refresh` returns `{refresh: null}` or the latest action's
`runId`, `postingRevision`, `status`, `waitReason`, `retryAtEpochSeconds` and
`errorCode`. The synchronous `POST` on that route preserves its snapshot
response and refuses an early request with the shared deadline. Clients that
want the refresh to resume should submit `POST /v1/actions/jobs.refresh`.

Paired extensions can call `POST /v1/extension/posting-capture/claim` with
`{installationId}` and the loopback capability token. It returns
`{ok:true,databaseInstanceId,task}`. A claimable task contains UUIDs
`taskId` and `leaseId`, the owned public LinkedIn posting `url`, and an
ISO 8601 UTC `expiresAt`. An idle installation receives `task:null`.
The first authenticated claim selects the installation until the pairing token
is rotated. Subsequent claims can include the same
`Expected-Database-Instance-Id` header. An active search with a saved detail
receipt or a search-owned assessment authorizes the task. Navigation tasks
queue for the paired installation. The oldest task gets a bounded claim window
once the installation is free and the shared source gate allows it. An eligible
navigation takes priority over an existing-page read and native requests wait
for that claim and dispatch opportunity. Claim returns a lease for staging.
The current reader sends `?existingPage=1&protocol=posting-capture-v3`. A server
that supports capture diagnostics echoes `protocol: "posting-capture-v3"`.
The authenticated heartbeat records this marker in the `posting-capture:reader`
operation and keeps the existing installation protocol. The marker is current
only while its `lastSeen` matches the installation's `last_seen`. A heartbeat
through an earlier reader or server cannot renew the marker.

Immediately before opening the posting, the extension calls
`POST /v1/extension/posting-capture/dispatch` with
`{installationId,taskId,leaseId}` and the matching database header. Dispatch
rechecks the active action, exact posting, current lease and shared pacing.
The one successful response is
`{ok:true,authorized:true,dispatchExpiresAt}` with an ISO 8601 UTC expiry
one second or less in the future. It reserves one pacing slot. Expired,
repeated or refused dispatches do not authorize a navigation.

`POST /v1/extension/posting-capture/complete` takes
`{installationId,taskId,leaseId,outcome}` with the same capability token and
the `Expected-Database-Instance-Id` header from the claim. The `captured`
outcome also supplies `capturedUrl` and `description`. A saved-posting
assessment additionally requires `postingText` with the exact visible
job details, up to 32,000 characters. It must include the submitted
description verbatim and visible context such as the job title. The Jobs parser
interprets that evidence and verifies the exact saved revision before publishing
the refreshed posting. For a fresh navigation, a `captured` or `rate_limited`
completion requires successful dispatch. An undispatched lease can be released with
`unavailable`, and the native retry still honors shared pacing.
When an exact Chrome refresh supplies no employer evidence, the saved company
value is retained with a reference to its previous posting revision.
An authorized assessment report that supplies the exact description without
verified posting context releases its lease as unavailable and lets the native
retry proceed under the same pacing rules. A supplied malformed pane is refused.
An exact `rate_limited` report means Chrome observed HTTP 429 on the posting
document. It renews the shared cooldown and the same pending retry in the
completion transaction. The report carries no headers, so JobCtrl applies
its estimated delay before any native retry. A successful response is
`{ok:true}`. Repeating the exact completion
acknowledges the same receipt. A stale workspace, posting, action, installation,
or lease cannot publish content.

After negotiating diagnostics, a reader can include a `reason` query parameter
on an `unavailable` completion. The fixed values are `no_content_script_reply`, `description_not_ready`,
`modal_open`, `reader_unavailable`, and `navigation_not_started`. A timeout
uses the last loading response if the content script replied. For each
authorized navigation, the v3 server creates a separate
`posting-capture:task:<taskId>` operation and records the reason there if
the task completes with one. Join these operations to task receipts to count
authorized navigations and terminal outcomes for the relevant run. An accepted
receipt and downstream use of its content are separate records. HTTP 429
remains a distinct outcome. The task receipt format stays compatible with
earlier servers. Diagnostic reasons contain only fixed values.

For `description_not_ready`, an optional `stage` query parameter identifies
the last reader observation. `section_missing` means the reader found no supported
description section. `sections_conflict` records competing sections,
`boundary_unrecognized` an unexpected section structure, `content_excluded`
a region the reader declined, and `visible_prose_missing` a recognized region
without readable prose.

For `boundary_unrecognized`, the optional `layout` query parameter identifies
the first failed structural check and the elements involved. Its five fields
are the rule, parent tag, element tag, first four child tags (comma-separated),
and child element count (capped at 31). Colons separate the fields. `none`
denotes a missing element, `other` an unlisted tag, and `-` an empty child
list. For example, `list_child:ul:div:span:1` identifies a list whose child
was a div containing one span. The reader sends only fixed names and counts.
JobCtrl stores the parsed `layout` object (`rule`, `parent`, `node`, `children`,
and `count`) with the reason and stage on the local navigation diagnostic
operation. Earlier v3 servers ignore the extra parameter. Earlier readers omit
it. Replaying a completion preserves its recorded diagnostic.

The run list also explains rate limits from historical records that stored this
code with a generic message.
Historical action receipts and already-published events retain their original fields.
`GET /v1/events?aggregateId={run_id}&type=DiscoverySourceRateLimited` lists
individual LinkedIn HTTP 429 responses, including attempts that the SDK recovered
from. Each HTTP event includes `receivedAt` (UTC), `phase` (`listing`,
`detail`, `other` or `assessment`), `elapsedMs` since the discovery run started,
and cumulative `responses` for that run and board through the reported 429. `retryAfterSeconds`
is the provider's requested delay or `null` when the header is absent or
unusable. New events also record the effective deadline, its source, and the
attempt number for the interrupted acquisition request. A later
`DiscoverySourceRetryResponse` records `retryDispatchWaitSeconds` when the
preceding throttle recorded a receive time.
New LinkedIn HTTP 429 events also include `ordinaryRequestIntervalSeconds`,
the workspace-wide spacing for ordinary requests after this response (4–16 seconds).
The saved retry deadline controls the interrupted request.
On an observed LinkedIn 429, `requestedAt` is the UTC transport dispatch time.
When an earlier request sample is available in that run for the same board,
`previousRunBoardRequest` contains its dispatch time, phase and HTTP status,
and `requestStartIntervalMs` gives the difference between the two dispatches.
The first request and older records can lack a previous sample. Chrome 429
reports include `captureTransport: "paired_chrome"` and the task ID. Their
`receivedAt` is when JobCtrl received the report, and dispatch timing is
omitted. A search that
checks a posting through its initial assessment or a selected assessment retry
also counts observed top-level LinkedIn navigation responses under `assessment`.
An assessment 429 identifies the `jobId` and `postingRevision`. When that
revision matches an intake receipt, the search owns the event and the event
includes the accepted intake `receiptKey`. SDK requests
carry their `unitId` and `leaseEpoch`. The event omits the posting URL and headers.
For targeted posting details, `receiptKey` identifies the saved listing.
`DiscoverySourceRetryResponse` joins the subsequent HTTP response to that
deadline, unit and phase, with the receipt key when available. Its UTC
`requestedAt` and `receivedAt` distinguish dispatch from response time, and
`httpStatus` records the board's reply.
The HTTP event records receipt of the headers. `DiscoverySourceRetryProgressCommitted`
identifies the committed outcome in `progress`. A `page_acknowledged` advances
the SDK checkpoint. A `detail_saved` or `detail_reused` includes
`hasDescription`. Reused details also join the original `sourceReceiptKey`.
`intake_settled` records a terminal `postingStatus` when an identity already
settled the intake. A worker that exits while
reading the body can produce multiple HTTP responses for one committed result.
The source's `politeness.rateLimitedCount`
continues to describe recent runs that settled with a rate-limit failure.
`partial` means at least one source unit completed or reached the new-job limit
while another failed. A completed source may return no jobs. Reaching the limit
records `budget_exhausted`, without asserting upstream provider completion.
If every selected unit fails, the run is `failed`. Per-board request adaptation preserves saved search settings;
see the [Discovery reference](../workers/automation/src/jobctrl/features/discovery/README.md)
for cutoff, checkpoint and restart behavior.

`GET /v1/discovery/runs/{run_id}/jobs/{job_id}/role-target` reads the current
saved job's judgment against that run's frozen role or work-location criteria.
A missing decision is `null`. For searches using `requirements-role-v1`,
both GET and POST read the verdict recorded by Requirements for that run, job
and posting revision. Before a verdict is available the reason is
`role_assessed_with_requirements`. POST requires `expectedPostingRevision`.
Neither route initiates another model call for these searches.
Runs admitted under earlier policies retain their original role-review behavior.

In the complete product, `discovery.search` stays active through initial Fit
assessment. The Jobs launch passes `prepareResumes: true`, which also composes
and renders drafts for eligible postings using approved wording and the saved
résumé mode. Callers may supply `minFitScore` (an integer from 1 through 10)
and `allowBelowThreshold` (boolean). Admission freezes that search's cutoff and
override, and continuation retains both. Two searches can use the same Fit and
reach different draft decisions. Its `preparation.readyResumes` count reflects recorded renders.
Scheduled searches omit this option. Source status remains independent: the composite result exposes `acquisitionStatus` and its own
`status`, with `ok: false` for a partial outcome. If acquisition failed after
committing new jobs, those exact retained jobs are still assessed and the
composite is partial; the canonical source run remains failed. The separate
`preparation` summary and explicit selected-job `assess` recipe are defined in
[Operations and events](api/operations-and-events.md#starting-work).
Cancelled/failed action terminalization seals interrupted preparation in the
same transaction, including recovery without re-entering the feature handler.
It never settles model accounting. Completed failed/blocked stages retain their
original outcome on same-run replay; an explicit new retry admits further work.
Search-origin `preparation.retry` reuses the saved acquisition and dispatches
only the selected posting assessments. Its preparation projection includes the
pending job IDs, posting revisions, and source hashes. A LinkedIn cooldown is
recorded on the retry run's pending `enrich` step, with its deadline in
`result.retryAtEpochSeconds`. `DiscoverySourceRateLimited` belongs to the
original acquisition when its intake receipt matches the posting revision.
For a newer saved revision, the event belongs to the retry and records the
current revision without an intake receipt key. Cancelling the retry stops its
outstanding children and preserves completed stages.

`GET /v1/preparation/runs/{runId}?view=search-progress` adds `currentPreparation`
when a selected job's retry or wording continuation changes its current outcome.
The optional `resumeProgress` object maps job IDs to `awaiting_wording` for an
outstanding choice, `resuming_wording` for its queued continuation, or `retrying`
for an active retry in Compose or Render. A waiting or queued draft must still
qualify for the original cutoff with the current Fit and remain the first draft
for an unapplied job. The current failed-job count includes
each job with a remaining failed stage once. The projection checks the original
search, job, posting revision and source hash, current Fit,
and any delivered PDF. A submitted PDF keeps its delivery status. A valid retry that
skips a draft reports the saved Fit or language outcome and zero PDFs. If the
retry encounters a different failing stage, the summary identifies that stage.
The ordinary run detail and the action receipt retain the original attempts.

Older searches that were admitted with a supplemental wording step retain the
following recovery behavior. After such a search registers a current PDF from fixed approved wording, any
supplemental wording check can remain pending while runnable saved jobs still
need factual Fit. It resumes under the same assessment action and the existing
worker and model limits. Cancelling the action preserves the registered PDF
and settles its pending coverage status.

If related qualifications change before a supplemental check is admitted, the
same action waits and rebuilds its source group. A settled first check keeps
its receipt and the existing bounded wording recheck. If both checks ran and
the group changes again, `fit_wording_scope_changed` flags wording for another
review while the current Fit and registered PDF remain available.

`GET /v1/preparation/runs/{runId}/jobs/{jobId}/fit-reassessment` reports
eligibility for an explicit saved-job reassessment. For an eligible job it
returns `eligible: true`, `runId`, `jobId`, `receiptId` and the reviewed source
pins in `expected`. The `preparation.reassess_fit` action accepts those pins
unchanged with `run_id`, `job_id`, `receipt_id` and
`acknowledge_unresolved_usage: true`. This authorizes a fresh model assessment
under current usage limits. The earlier receipt and its unknown usage remain
in history. Once a replacement action exists for that exact original run and
job, the read includes `latestRun` with `runId`, `status` and `errorCode` even
if the original receipt is no longer eligible for reassessment.

### Interview round workbooks

`GET /v1/jobs/{jobId}/interview-rounds` lists saved rounds. Append an immutable workbook revision with `PUT /v1/jobs/{jobId}/interview-rounds/{roundId}`, including `expectedRevision` (zero for creation), title, ordered stable item IDs, source labels and optional round context. A selection of confirmed evidence binds to the submitted Profile version. Changed source bindings and concurrent saves return 409. The detail GET returns the latest round and its revision numbers. Append `/revisions/{revision}` to read a historical snapshot. The `InterviewRoundSaved` event carries only job, round and revision identity.

Under `/v1/jobs/{jobId}/interview-rounds/{roundId}/revisions/{revision}`, `GET /rehearsals` lists sessions and `PUT /rehearsals/{sessionId}` starts one with an optional stable starting item and mode. GET resumes its saved position. POST applies an `expectedVersion` and an explicit answer, mode change, retry, probe, next, skip, pause or resume. GET/PUT `/debrief` reads or writes a separate versioned post-round record. GET `/debrief/{version}` reads its exact source document.

GET/POST `/rehearsals/{sessionId}/answers/{version}/reviews` and `/debrief/{version}/reviews` read source-bound reviews or explicitly admit the next numbered review. POST returns a 202 durable action receipt. Identical numbered requests reconcile to the same run. The worker fences current subject, source digest, external model receipt, citations and cancellation. Earlier accepted results stay visible after a failure. Events `InterviewRehearsalChanged`, `InterviewDebriefSaved` and `InterviewRoundReviewChanged` carry identifying fields only.

## Action and error semantics

Synchronous operations return 200/201. A durable command returns, for example:

```json
{"runId":"uuid","workflowId":"workspace-scoped-id","status":"queued"}
```

Queued is not completed. Run status is `pending`, `queued`, `running`,
`succeeded`, `failed`, `cancelled` or `start_failed`. A failed start confirmation
may be uncertain. Retry with the same idempotency key and payload, which reuse the
same durable workflow identity. A different payload with that key returns 409.
Recovery clients retain the non-secret `databaseInstanceId` from health and send
`Expected-Database-Instance-Id` on status reads and writes. A mismatch returns
`workspace_changed` 409 before route execution, preventing an uncertain request
from being admitted into a replacement database at the same workspace path.

Errors use `{"error":{"code":"...","message":"...","details":{}}}`;
`details` is optional. Stale saves preserve the accepted version. Provider or
renderer failures preserve the previous accepted artifact and expose the failed
attempt separately. Cancellation can be requested while an external action is
settling; its owner reports a truthful final or ambiguous outcome.

## Settings and security

Settings include explicit provider/model selection, Codex reasoning effort,
lane concurrency/token limits, daily spend policy, worker capacity, Apply limits,
qualification threshold/guidance, resume mode and AI execution policy. Tailored
resume composition is the default. Explicit baseline mode remains available and
requires no resume model call. Automatic approved-Applications execution is off
by default and still requires exact existing approvals when enabled.

`laneConcurrency` entries are explicit positive limits. Unconfigured
`requirements` and `scoring` lanes have no lane cap. Other unconfigured lanes
default to one. In `GET /v1/telemetry/pipeline`, uncapped lane rows have
`capacity: null` and `availableCapacity: null`. A row's `tokenSerialization`
indicates that an uncapped lane waits for explicitly limited token usage to
settle. `defaultCapacity` applies to unlisted lanes, and
`monetarySerialization` describes the separate cross-lane budget policy.

Requests must have a loopback Host and actual loopback peer. Browser mutations
require a configured first-party local origin; native clients use the private
local capability token. Extension routes require the paired token and have
additional task/installation admission. An extension origin cannot read arbitrary
Profile or credential endpoints.

Credential reads serialize with the OS-user mutation lock. Missing mutation
revisions return 428; stale revisions return 409. Native-only writes increment
the shared settings revision without storing secret values in PostgreSQL. Unknown
helper ownership returns `credential_store_unavailable` with
`details.reason=ownership_unverified`, preserving the recovery record.

## Committed events

Each event contains `eventId`, `type`, `feature`, `aggregateId`, `tenantId`,
`occurredAt`, explicit `level`, nullable `stage`, and a bounded identifier/invalidation `payload`. SSE uses the event
ID as `id`. Default `event` is the named event type; `?envelope=1` uses `message`
while retaining the type in the JSON body. Reconnect uses `Last-Event-ID` or the
`after` query parameter. A replaced database emits `workspace_changed` and closes
the subscription.
`after=latest` starts at a snapshot of the current committed cursor; a reconnect's
`Last-Event-ID` takes precedence. HEAD returns finite stream headers without
starting an event loop.

Activity supports literal `feature`, `type`, `level`, `stage`, `aggregateId`,
`since`, `until` and `q` filters. Search does not interpret SQL wildcard characters.
Run lists support literal `status`, `action`, `since` and `until` filters. Health reports storage, DBOS and worker readiness without requiring a workflow
UI link.
Only committed rows are visible. Rollback cannot produce an event for an
uncommitted mutation. The web shell owns one connection and features own their
invalidation rules. Activity is an operational history, not a source of inferred
business or semantic authority.

See [runtime](architecture/runtime.md), [storage](architecture/storage.md), and
[contract ownership](architecture/contracts-types-and-api-boundaries.md).

The local `/v1/health` response reports workspace and database identity, storage,
DBOS and worker readiness. A reachable database alone does not prove a compatible
worker is ready. Stable action and workflow identities allow an idempotent retry
after lost acknowledgement. A different payload with the same key is rejected.
