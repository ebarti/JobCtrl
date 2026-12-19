# Local Python API Contract

The accepted [Python transformation](../plans/2026-11-06-python-transformation.md)
is **in progress**. This is the target contract and a route-family index, not an
exhaustive declaration that every former endpoint, field or journey has been
ported. Feature adapters in `workers/automation/src/jobctrl/features/` own
their actual routes and DTOs; the composed candidate and integrated E2E proof
establish what works. The legacy TypeScript API and JSON-RPC bridge are removed
at cutover, without a forwarding bridge or a second business writer.

## Cross-cutting HTTP contract

The foundation reserves `/v1/health`, `/v1/settings`, `/v1/credentials`,
`/v1/events/stream`, `/v1/actions/{action}` and `/v1/action-runs/{run_id}`.
Feature-owned `/v1/...` routes register explicitly. The intended error envelope
is `{ "error": { "code": "...", "message": "...", "details": {} } }`;
`details` is optional. Unexpected errors use a generic message and request ID,
not exception text or secrets. Ordinary reads/writes use 200/201; a durable
submission returns 202 after the action and DBOS enqueue commit together. Completion is a separate
state. A revision conflict is a conflict, not permission to overwrite newer data.
See [foundation contract](../plans/2026-11-06-python-contracts.md) and
[operations](operations-and-events.md).

## Profile and preferences

<a id="candidate-profile"></a>
Profile owns facts, sources, evidence, confirmations, preferences, authored
baseline and wording approval. Reads and writes must preserve source/version
identity and reject stale edits. See [Profile and Settings](profile-and-settings.md).

The Original candidate adds pending wording edits/history, explicit proposed
revision lineage and targeted removed-role/achievement recovery. Search place
bindings retain row identity, selected provider/place metadata and exact text;
typing invalidates an earlier selection. These writes do not assess meaning or
start model work. Exact fields remain owned by the focused API reference.

## Jobs read model and lifecycle

<a id="saved-posting-availability"></a>
Jobs owns manual capture, identity and posting snapshots, independently of
optional Discovery. Reads must distinguish unavailable checks from confirmed
closed postings and preserve the last accepted source evidence on failure.
The Python composer declares `GET /v1/jobs/query`, which applies literal filters
and sorting before pagination and composes feature-owned summaries in a shared
read snapshot. Its query revision fences continuation; exact DTOs and integrated
browser verification remain subject to the current candidate.
See [Jobs and Materials](jobs-and-materials.md#jobs-and-evidence).

## Discovery controls

<a id="discovery-target-search"></a>
Discovery owns search configuration, sources, schedules and execution; a
schedule is explicitly enabled and off by default. Source policy, budgets,
run ownership, retry and cancellation remain binding. Exact migrated controls
must be checked in the Discovery adapter and real product journey.

## Requirements and Fit

Requirements exposes reusable Skills/Professional Experience meanings, direct
job-local Education/Languages demands, source occurrences and corrections;
Fit exposes person qualification and approved-wording coverage as distinct
records. One model determination compares the full incoming reusable batch with
the complete current-generation catalog and retains source versions and
provenance. All four categories use one missing-qualification batch with
section-specific evidence. Education's explicit equivalent-experience route is
recorded without asserting a degree; Languages use structured Language /
Proficiency records only. A current section-backed match creates no
achievement-wording gap and wording does not lower person fit. The
`/v1/jobs/{job_id}/fit` read compares the score's original evidence inputs
with the current evidence and compares the accepted demands independently.
For saved scores, `requirements_current` reports whether the accepted
requirements still bind the posting source for new work. A verified regrouping
of unchanged source demands keeps `current` true. `qualifications_current`
also requires the saved score's exact item IDs, revisions and demand fingerprints
to match current Requirements authority for preparation. The adapter also
declares assessment, correction, history and coverage routes. Post-edit
reassessment uses the durable `fit.refresh` action,
an expected saved-input stamp, explicit job scope and finite work limits.
Read-only pending and operation routes never start model work. Exact methods,
DTOs and failure boundaries live in the [Fit reference](../../workers/automation/src/jobctrl/features/fit/README.md).
Route declarations alone do not establish integrated E2E or released behavior.

New documents carry `contract_version: requirements-v2`; missing versions are
legacy. Old accepted rows and bytes remain history with contract-change refresh
status and cannot establish current ranking/composition readiness. A
source-bound English-language gate precedes extraction; non-English postings
are skipped without translation or a zero score. `requirement-fit-v5-weighted`
gives full weight to must-have and unlabelled requirements and reduced weight to
explicit preferences. A current displayed score at or above the requester’s cutoff
qualifies for preparation unless a recorded eligibility blocker applies. The
range reflects unresolved evidence. See
[typed job requirements](jobs-and-materials.md#typed-job-requirements) and the
[score formula](../user/scoring-and-employer-analysis.md#how-the-score-is-calculated).

The independent library also reads canonical meaning/occurrence history and
Profile-scoped requirement relationships. Manual association creation/removal/
restore is revision-fenced, history-preserving and always unassessed. It cannot
change qualification, coverage, score, approval, current semantic authority or
an accepted document. See
[Requirements library and associations](jobs-and-materials.md#requirements-library-and-associations)
for routes and DTO boundaries.

## Artifacts and tailoring audit

<a id="accepted-material-docx-exports"></a>
<a id="material-locale-variants"></a>
Resumes owns composition, edits, advisory review, acceptance, rendering and
locale exports. The manifest identifies the approved wording and requirements
used in the document; accepted exports are bound to the accepted source
revision. A failed replacement preserves the prior artifact and bytes. Format
and route details require integrated verification; see
[tailoring](../architecture/tailoring.md) and [locale variants](../architecture/material-locale-variants.md).

## Apply review and outcomes

<a id="manual-action-retry-contract"></a>
Applications owns screening answers, payload approval, assisted execution and
outcomes. Approval binds the exact payload and current inputs; durable intent and
receipt checks prevent duplicate external effects. If acknowledgement is lost,
report an ambiguous outcome and require verification before retry. Resumes owns
its own artifact acceptance. See [apply containment](../developer/security.md#apply-path-containment).

The job-scoped `GET /v1/jobs/{job_id}/outcomes` returns effective `outcomes`,
the manual roots eligible for correction in `correctableOutcomeIds`, and
originals with their full correction chains in `correctionHistory`.
`POST /v1/jobs/{job_id}/outcomes/{outcome_id}/corrections` takes a stable
`requestId`, the reviewed `expectedHeadId` (null for the first correction),
a reason and action `void` or `supersede`. Supersession includes the full
replacement kind, UTC time and note. Its preparation link comes from the
original reflection. HTTP 201 confirms an accepted correction and HTTP 200
replays the same saved result. A stale head or conflicting payload returns
409. A missing, foreign, or ineligible outcome returns 404.

For a correction, capture `databaseInstanceId` from `GET /v1/health` before
review. Send it as `Expected-Database-Instance-Id` on the outcome read,
confirmation and every retry. The correction POST now requires this header.
A missing or malformed value returns 400 (`invalid_database_precondition`).
A different database returns 409 (`workspace_changed`) before history lookup.
A client must not refresh the identity on behalf of an old review.

The correction, optional replacement and `ApplicationOutcomeCorrected` event
commit together. Private reason and outcome text are available in the scoped
history and correction receipt. The event carries job and outcome IDs,
correction identity and action only.

`POST /v1/actions/applications.recruiting_mail_scan` queues a job-scoped action
with `jobId`, `mailboxEmail`, `startDate`, `endDate` and optional
`recipientEmail`. Dates are inclusive UTC calendar dates spanning at most 45
days. Reuse the same action key and input after an uncertain admission.
`GET /v1/jobs/{id}/recruiting-mail` returns the latest scan run ID and up to
20 locally retained message previews, grouped by the saved thread key where
available. Preview text is limited to cited excerpts with evidence references.
Check scan coverage and suggestion decisions independently.

## Contacts

<a id="outreach-drafts"></a>
Contacts owns contact facts, import and research. Outreach separately owns
reviewed drafts, communication state and receipts. Drafting is not send
authority; stale approval, conflicting edits or uncertain outcomes must be
handled explicitly. See [Jobs and Materials](jobs-and-materials.md#contacts-and-outreach) for import, research, [reviewed employer connections and pasted replies](jobs-and-materials.md#reviewed-employer-connections).

## Compensation

<a id="actual-offer-terms-and-decisions"></a>
Compensation provides source-bound pay evidence and neutral calculations.
Offers owns actual terms, scenarios, decisions and correction history. Unknown
terms remain unknown and no offer decision creates an application submission.

## Interview catalog, preparation, and notes

Interviews owns catalog, preparation and independently revisioned notes. Bind
selected accepted evidence to the exact question and source; an explicit empty
selection stays empty. Failed replacement preserves accepted preparation and
notes. Learning and Digest are separate owners; completing an activity does not
establish Profile evidence or change Fit.

## Company briefings

Companies owns optional research and explicit identity. Consumers use public
snapshots. Manual job capture works independently.

`GET /v1/jobs/{job_id}/employer-workspace` reads the current confirmed company
link, its workspace-local watch state, and visible postings from the 100 most
recent links. Each posting keeps its canonical job ID, title, source ID,
location and posting URL. An unconfirmed or stale company link returns
`null`. `PATCH` sets the desired `watched` boolean with
`expectedLinkRevision` and `expectedRevision`. Both versions must match the
accepted company link and watch state. A successful response returns the
company ID, link revision and current watch state. An unchanged desired state
retains its revision. Watch updates emit an `EmployerWatchUpdated` event
containing the company ID.

`responseHistory` is null in a composition without Applications. Otherwise it
lists one row per linked job with an effective confirmed-application outcome.
Each row retains that outcome's timestamp and ID. The first effective response
on or after that date contributes its timestamp, outcome ID and elapsed minutes.
A missing response leaves those fields null.

`contacts` is null in a composition without Contacts. Otherwise it lists
current reviewed connections scoped to the employer and the listed jobs. Each
entry returns the contact ID and display name, the review ID and time, and the
reviewed job, contact revision and company link revision. A stale, removed or
unreviewed connection is omitted.

## Feedback learning and policy history

<a id="selected-cohort-demand-and-milestones"></a>
User corrections, feedback and learning activity retain their own authority and
history. Personalization requires explicit user action where it changes saved
policy; it cannot silently change facts, existing scores, approvals or accepted
artifacts. Selected demand and milestone activity are not evidence of skill.

## Dashboard, analytics, and operational metrics

<a id="pipeline-and-preparation-actions"></a>
The shell composes feature-owned reads and commands. Metrics distinguish
execution identity, current versus global work and known versus uncertain
status. See [operations and events](operations-and-events.md).

## Server-Sent Events

<a id="server-sent-events-—-get-v1eventsstream"></a>
<a id="dry-run-completion"></a>
<a id="database-failures"></a>
Events are bounded invalidations committed with the canonical mutation; SSE
reads only committed events. Consumers re-read feature-owned data. A stream or
storage failure must be reported honestly rather than fabricating completion.
Payloads exclude raw Profile evidence, credentials and generated documents.
See [operations and events](operations-and-events.md#server-sent-events).

<a id="cover-letter-pdf-review"></a>
The earlier letter review endpoint is retired; it is not a target API.
