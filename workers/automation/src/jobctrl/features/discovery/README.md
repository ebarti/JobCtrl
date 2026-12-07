# Discovery ownership

Discovery is optional. It owns saved search controls, explicit targets/query
plans, the state of SDK boards, historical capture review lifetimes,
literal feedback filters, schedules and durable provider intake. It sends
observations through the public Jobs writer and never reads Jobs private tables.
The Jobs feature independently owns direct posting URL imports and their durable model-capacity queue.

`DiscoveryService` orchestrates application policy through `DiscoveryStore`,
`JobsPort`, `ModelPort` and `ExecutionPort`. The discovery adapter obtains board identities from JobStreaming’s installed registry and uses its native search and detail APIs. Target-plan storage uses semantic repository actions and a
public Profile source guard; application modules contain no SQL or database
escape hatch.

## Retained capabilities

- Saved boards, the shared new-job limit, posting age,
  crawler identity and schedule settings retain optimistic revision fences.
  Board-state writes require the saved board revision. An upgrade retains existing board choices.
- Literal authored role queries remain exact queries. Additional track/function/
  seniority recall queries require source-bound model output and persisted
  receipts. Location/work-model rows remain paired exactly as authored. An
  unspecified location does not silently authorize a location-free Remote row.
- Profile target plans, explicit Discovery query controls and one-run overrides
  are distinct authorities. Model suggestions do not change Profile preferences.
  Unknown or invalid refreshes preserve the previous accepted plan.
- New searches on every board freeze `roleAdmissionPolicy=requirements-role-v1`.
  Each term goes to its selected boards with their supported location, remote
  and age filters. Intake obtains a complete posting and honors explicit operator
  rules. Requirements reads the full description, title and applicable search
  terms in its existing extraction call. A match carries extracted requirements.
  A confirmed mismatch excludes the job from that search. An invalid or
  inconclusive judgment is a separate assessment outcome. Completed role
  judgments can be read by run, job and revision through the role-review API.
  Searches frozen with the old title or description role policies can finish
  and read their historical decisions.
- Under the earlier description-based role and work-location policies, searches with a
  Remote preference use the same determination to check
  the work location against all frozen location rows. A fully remote result
  requires affirmative posting evidence. Local results can cite the posted
  location when the user's scope allows work there.
  Before Jobs admission, Discovery validates a typed `discovery.role_target_match`
  against the exact public posting and authored role, track, seniority, function
  and specialization sources. Only a source-supported match spends new-job
  capacity. A filtered observation retains the source and decision, and an
  accepted job records the receipt and frozen plan identity. A listing without
  a description requires native detail or records a missing source. An explicit
  query can explore other roles. Remote one-run controls freeze work-location
  scope independently of role targets. When saved Profile locations include
  Remote, one-run location overrides also retain that saved scope. A local match
  needs exact evidence from a local row in each applicable scope. A remote match
  needs a permitted workplace in each applicable scope and affirmative evidence
  from the posting description or an authored or source-verified location field
  on the accepted revision. A board listing location field carries no such authority. These searches can reuse the current accepted
  description of an exact known posting and record the result without replacing
  the saved revision. A pending pre-policy Remote run reports that it needs a
  new search before admitting further postings.
  An exact saved card can reuse the complete accepted Jobs revision. The
  intake still checks applicable role and work-location criteria, reusing
  a valid role receipt for the same inputs.
  Gateway admission atomically records the paid receipt for the run, board posting
  and exact posting evidence, targets and prompt. Historical reviews retain a
  receipt for the requested saved revision. A changed listing title or description
  can receive a new assessment. Repeated observations retain the original paid
  receipt, including its provider and model, even if execution settings change.
  If a saved description appears or changes during a check, intake retries
  against the current revision. A verdict on a different listing title stays
  with that observation. Recovery resolves the receipt before any provider call.
  For older workers, an exact full request digest can prove the posting still
  matches a paid reply after a change of model or reasoning effort. A prior
  committed observation can separately prove that the posting evidence changed.
  If neither can be established for a settled receipt, the search reports that
  this posting's previous inputs could not be verified and continues with the
  other postings. A pending legacy receipt still blocks redispatch. Recovered
  older saved-role runs without paid-call custody need a new deliberate search
  for a candidate whose outcome cannot be recovered.
  New runs freeze passage selection with the role policy. The provider selects
  source passage identifiers, and Discovery derives exact quotations from the
  frozen posting and search sources when it publishes or rereads the receipt.
  Durable intake publishes `DiscoveryRoleTargetWaiting` while the
  configured lane or monetary accounting is occupied. Historical reviews return
  current contention or the earlier call's outcome to the requesting client.
- New runs isolate each selected board into a stable query/location/board unit;
  each owns its provider checkpoint and outcome. Terminal board failures are
  reused on same-run worker recovery; a new explicit run is required to retry
  them after the SDK exhausts its bounded attempts. Auth/unsupported-scope failures
  never label healthy boards failed or cancel their work. Older persisted runs
  retain their original unit identities; a missing age reference refuses an
  adapted request before network work and requires a new explicitly started run.
  A successful response for the exact LinkedIn listing request ends that query
  when its body is empty or consists only of the HTML doctype and empty comments.
  That response supplies the termination reason when JobStreaming leaves it
  unset. An unrecognized response remains an incomplete source.
- New multi-query board searches freeze `boardQueryScheduling=fair-new-jobs-v1`.
  Discovery distributes the remaining slots across distinct query strings.
  Among equally represented queries, LinkedIn work goes first to those with
  fewer committed listings across their location variants. The frozen plan
  order resolves equal listing counts for allocation. All locations and boards
  for a query spend its share. When a query exhausts its units, Discovery
  redistributes its unused slots before opening the next query's stream.
  Only a committed new Jobs identity spends a slot. On restart, intake receipts
  restore each query's count and the provider checkpoint restores its position.
  Backfill can revisit a partial page, preserving its acknowledged receipts.
  On LinkedIn, a 429 pauses that board until its saved retry time. Other boards
  can end their remaining units for the run when they supply no retry time.
  A streamed error and a directly raised detail error use the same safe
  rate-limit diagnostic. The run list explains older generic messages from
  their recorded board rate-limit code, including after an upgrade.
  Previously admitted board requests retain their search scope, limit and
  checkpoints. The next uncommitted LinkedIn turn uses the current rotation.
- The board adapter translates SDK authentication/configuration errors using
  the reported exception type and known SDK messages. It commits a safe
  diagnostic, the failed unit, source outcome and warning event together
  before acknowledging the SDK. Provider response prose stays private.
- Newly admitted requests freeze `sourceFetchPolicy=source-native-v1`. Their
  units carry `results_per_site=None`, translated to actual SDK
  `results_wanted=None`; native page sizes and the SDK's 50-page safety bound
  remain. Legacy saved/API/CLI result counts cannot affect new acquisition.
  Unmarked admitted requests retain their finite units, exact SDK fingerprints
  and resume semantics. Missing SDK support fails explicitly without a numeric
  substitute. `SiteCompleteEvent.reason` is persisted before acknowledgement;
  only `source_exhausted` establishes upstream exhaustion. Page/provider limits
  and unknown termination remain explicit source failures with accepted jobs
  retained, including recovery after the completion acknowledgement.
- Final settlement reads fulfilled units and failed source IDs/codes from
  canonical storage for each selected board. Recovery cannot
  forget a failure when another source has already filled the shared budget.
  At that limit, existing running units become `budget_exhausted`; failed units
  remain failed and unstarted/scoped-out sources do not count as completed.
  The quota-filling admission transaction returns its committed budget state.
  At capacity, Discovery inspects received cards for exact saved postings,
  records their eligible observations and marks the remaining cards
  `beyond_limit`. Paging pauses at capacity. If Requirements then confirms
  that a new job is outside the search, active acquisition can use its freed
  place and continue from the saved checkpoint.
  A completed empty source still constitutes completed acquisition. `partial`
  requires both fulfilled bounded work and a failed source; all-source failure
  remains `failed`, independently of how many jobs were accepted.
- Provider request normalization retains authored criteria in the run. Indeed
  Remote removes only the conflicting acquisition age parameter. Whole-day
  providers round acquisition hours up. Before intake, the exact local cutoff
  uses persisted run time and provider date metadata: Indeed dates have UTC-day
  precision, while other date-only providers retain a conservative 38-hour lower
  margin for discarded timezone/relative-day precision. Unknown, future or
  cutoff-overlapping dates become filtered receipts with reason/provenance.
  Glassdoor Remote+location is a board-local unsupported scope because returned
  location text cannot establish eligibility. Exclusions consume no new-job
  quota; traversal follows the frozen native or legacy finite source policy.
  No lexical inference changes the authored criteria.
- The pinned JobStreaming explicit-ack stream saves provider cursor headers,
  ordered seen keys and each received posting in PostgreSQL. A listing and
  its acknowledgement commit together. The adapter drains pending postings
  before opening the next page. On the earlier LinkedIn role policy, one targeted
  detail read may overlap the preceding card's role review within that page.
  The read uses the same source pacing and persists to its own receipt. The
  worker settles the current intake before acting on a later detail failure
  and joins the read within its lease. Accepting a new job, its intake receipt, the
  new-job count and subscription to the vacancy assessment share a transaction.
  A later eligible sighting subscribes to the same work without spending a
  place. Already received known sightings can still settle at the limit.
  Cursor schema/fingerprint errors fail explicitly. Epoch checks fence stale writers.
- When LinkedIn returns the same native posting ID to overlapping queries in one run,
  Discovery reuses the first nonblank targeted description recorded in PostgreSQL,
  including after worker replacement. Each unit retains its own intake receipt.
  A missing description or failed request leaves the next unit free to fetch it.
- Discovery seeds state only for boards provided by the installed JobStreaming registry. Selection limits a search to the saved board IDs. Reopening an existing database retains its job and run history. An unfinished search with a retired active source records `discovery_source_retired` and requires a fresh launch.
- Authored company and description rules are reviewed against saved Jobs
  snapshots before activation. Approval rechecks the reviewed policy and preview
  fingerprint in the settings transaction. New searches freeze the policy.
  Intake records literal rule positions and a policy fingerprint, preserving
  the separate authority of role matching and application records.
- Capture prepare/supersede creates a new 64-character review lifetime. Import
  claims, input fingerprints, canonical posting writes and acknowledgement
  fences preserve ambiguity honestly. Exact receipt replay performs no model
  work. A changed submitted body needs a new lifetime.
- Content quarantine is owned by Jobs. Discovery composes its public review
  data. Literal whole-title exclusions run only after user approval; approving a
  source-bound exclusion proposal persists the exact literal filter atomically.
- Source health reports recorded counts and failures. Unknown rates remain
  null. Accepted jobs survive later board failures. All boards share the transactional new-job limit.

Application automation/fit thresholds are composed from the canonical runtime
policy owner. Changing those shared values requires `expectedPolicyRevision`;
ordinary Discovery changes use `expectedRevision`. Exact application approval
cannot be disabled. Discovery stores no competing application-policy authority.

## Public entry points

Settings, board states, saved observation previews, historical capture review, quarantine, feedback, target plans and run/cancel routes live under `/v1/discovery`. `GET /v1/discovery/sources` lists SDK boards and `PATCH /v1/discovery/sources/{source_id}/state` updates an existing board with its expected revision. Durable actions include `discovery.search`, `discovery.refresh_targets` and `discovery.refresh_feedback`. Search results include committed
`jobIds` and `newJobIds` for the preparation owner. `schedule_definition()`
publishes an explicit `discovery.search` schedule to the foundation worker.
Schedule edits use the same cron parser as DBOS. A refused edit preserves the
saved revision. An older invalid definition is left editable and withdrawn from
the worker's schedule set until corrected.

The recent-runs projection joins committed unit outcomes, posting dispositions
and rate-limit events by run and JobStreaming board. Each selected board
remains visible even when it has no recorded unit. The run and last-unit
timestamps describe JobCtrl's recorded work. Provider exhaustion, SDK caps and
the shared intake quota retain distinct reasons. If the last page exhausts
listings but later intake stops at its quota, the unit counts once with both
its intake outcome and its independent SDK stop. Previously stored shared
units expose a provider outcome only when the receipt identifies the board.
Saved posting previews disclose their ten-observation bound and the observation
time of each returned posting.

The complete application composes that existing action with Preparation's
`search` recipe, using the same public run ID for source progress, checkpointed
job stages and cancellation. For new searches, Requirements checks the role
against the search terms while extracting requirements from a complete
posting. Confirmed matches can then share the vacancy assessment. The Jobs
launch requests `prepareResumes: true`, which adds
composition and rendering for eligible jobs at the saved Fit threshold.
Tailored draft admissions also run job-scoped wording preparation after factual
Fit. Profile keeps any new proposal pending and composition uses approved wording.
The result adds `preparationAvailable: true` and `preparation` with `status`,
`assessedJobs`, `failedJobs`, `readyResumes` for draft-enabled runs, recorded
`wordingProposals` and `wordingIssues` when wording preparation settles, and
per-job `{jobId, stage, code}` failures. Existing `failures`
contains source failures only. Either kind makes the overall result `partial`.
The composite's `ok` is true only on complete success; `acquisitionStatus` retains
the independent source status. `search_outcome(run_id)` returns that exact
committed acquisition outcome for application recovery, including failed sources
that already saved jobs. Preparation uses the committed subscriptions to
recover without repeating acquisition. Source failure with no admitted observations
remains failed. Its action finalizer seals interrupted preparation, and worker
replay preserves failed job stages until an explicit retry.
An assessment and its explicit search retries can reuse a complete targeted
LinkedIn detail from the original acquisition when its accepted intake receipt
matches the current posting revision. This applies to details fetched for
saved-role review or duplicate detection. Reuse makes no new availability
observation. A search-owned check that needs to fetch during a cooldown retains
its pending enrichment checkpoint and its absolute retry time. Its DBOS
workflow releases the activity slot and can resume the same posting revision
after the shared cooldown.
The LinkedIn transport records each observed HTTP 429 and its effective Unix
retry timestamp together. The `DiscoverySourceRateLimited` activity event and
the run's `cooldowns` expose the same deadline.
An initial assessment can observe a 429 on the top-level LinkedIn posting
itself. Its accepted intake receipt binds the response to the search, job and
posting revision even after acquisition has finished. Discovery counts these
responses under `assessment` and applies the shared board cooldown and spacing.
Jobs records the failed fetch attempt. A receipt-bound LinkedIn 429 leaves the
assessment active for automatic retry. An unrelated host, transport throttle or
policy refusal keeps its ordinary Jobs refresh outcome.
If the posting response lacks a usable `Retry-After`, the shared deadline also
honors the browser's 60-second host cooldown fallback.
SDK listing and detail retry turns continue to belong to their interrupted unit.
A raw LinkedIn detail 429 on an active search may offer that exact pending
listing receipt to the authenticated paired Chrome installation after the
persisted source deadline. The extension requests one-use dispatch
authorization just before navigation. The server rechecks the exact posting,
active action, lease, and latest shared cooldown before reserving the request
slot. Discovery consumes an accepted description through the same detail
checkpoint and records Chrome provenance. A raw assessment 429 can use the
same lease broker when the still-active preparation handoff pins the same
saved posting revision and source hash. The existing Jobs parser receives the
exact visible detail text and publishes under that handoff's refresh receipt.
Missing, expired, or unavailable Chrome capture leads back to the native retry.
An observed Chrome document 429 renews the shared and exact pending cooldowns
in the receipt transaction. Chrome provides no Retry-After or dispatch timing.
Listing cooldowns use their normal transport.
Standalone Discovery remains acquisition-only and reports
`preparationAvailable: false`. The separate explicit `assess` preparation recipe
recovers selected saved jobs without another acquisition.

Search registers its exact request fingerprint as the admission scope. The
foundation admits one active search per set of controls across tabs, CLI and
schedules before planning or acquisition. It includes pending, dispatch-failed, queued and running
states; competing new keys receive `action_scope_busy` with the existing run ID.
Exact-key retries retain their original identity. The admitted search owns the shared new-job budget.

Public `get_crawler_settings()` returns the exact neutral request-identity input
for independently removable consumers. `digest_summary()` returns read-only
source/run summaries. Cross-feature consumers use those services, never private
tables.

`JOBCTRL_JOBSTREAMING_PROVIDER_ENDPOINT` confines registered SDK board traffic to the authenticated loopback boundary of an owned synthetic workspace. Journeys exercise native Indeed responses, LinkedIn listing and detail pages, and the SDK's missing-credential refusal. The installed SDK owns parsing, checkpointing, limits and cancellation throughout these journeys.

Saved searches freeze literal role titles and location/work-arrangement filters.
Model admission and accounting apply to source-bound role matching and Fit.
A new saved-role search checks the selected model's monetary accounting before
creating an acquisition run. The gateway checks the live policy again before
dispatching each model call.
LinkedIn listings and targeted details share a persisted four-second request
interval across runs. A server-supplied retry time stays in PostgreSQL, including
delays longer than the SDK's internal sleep limit. A DBOS timer releases the
acquisition step until that deadline. Other ready boards advance before a search
sleeps. Independent job assessment workflows and the shared provider/model
accounting remain available. The search can be stopped during its wait.
A LinkedIn 429 without a positive server deadline uses the same durable wait
as other throttles. An observed HTTP 429 raises the board's ordinary request
spacing by four seconds, capped at 16. Each HTTP 2xx returned to the search
transport reduces it by one second, down to four. The shared reservation gate
applies this interval to listing, detail and search-assessment requests using
the persisted source request clock. Only the interrupted unit, phase and
available detail receipt may resume at the saved retry deadline with the
original minimum interval. A headerless acquisition 429 chooses its retry delay
with exponential backoff and equal jitter. The first wait for a request is
4–8 seconds and each fallback is at most 120 seconds. A new page or detail
starts its own backoff and still honors the shared cooldown. Search passes the absolute deadline to
DBOS so offline time counts even when the worker exits before registering the
timer. Each new 429 can defer another turn. The original run owns
its unfinished work, criteria, budget and accepted postings across retries.
The board-response record commits the interrupted unit, phase, detail receipt
when available, attempt number, effective deadline and delay source alongside the 429. Once eligible, the
oldest interrupted unit takes the next LinkedIn turn. A repeat throttle allows
one different ready unit a turn. The worker records the actual retry response
with its original deadline, request start time and elapsed wait when known.
The retry stays eligible after successful headers until the SDK page
acknowledgement or the posting-detail write commits. That transaction records
`DiscoverySourceRetryProgressCommitted`. A replacement worker can repeat the
GET while the body or checkpoint is still outstanding.

An explicit `discovery.search` with only `resumeFromRunId` can continue unfinished
LinkedIn units from an older terminal rate-limit outcome. Admission verifies the
prior outcome, source state and persisted cooldown. The new run freezes the original criteria
and remaining budget. Each interrupted unit seeds its own SDK checkpoint with
the acknowledged cursor and seen keys, including excluded postings. A transactional
parent-to-child link prevents two successors from spending the same remaining
budget. Completed jobs retain their original assessment history.
