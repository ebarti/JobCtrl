<script setup lang="ts">
import DiscoveryPipeline from "../.vitepress/theme/DiscoveryPipeline.vue";
</script>

# Discovery & Sources

Use **Jobs → Start search** to run your saved preferences directly beside the
comparison table. The inline progress strip shows the actual search state, new
jobs and observed jobs; your filters and selected table context stay in place.
Use the secondary **Search preferences** action to edit criteria, then
**Back to jobs** to return to the same comparison-table context.
**My profile → Search preferences** keeps roles, career
tracks/levels, locations/work arrangements, boards and limits together.
**Filter saved jobs** filters existing records. JobStreaming supplies every board available to **Start search**. To save one posting you already know, use **Jobs → Import job → Import posting URL**.

This guide describes the Original redesign source candidate. The
[redesign ledger](../plans/2026-11-11-original-app-redesign.md) records actual
implementation and verification, while the
[published release](https://github.com/ebarti/JobCtrl/releases/latest) establishes
installed availability. Source changes and the offline demo do not establish a
release or hosted deployment. Start with [Daily Workflow](normal-flows.md) for the
complete task sequence; use [Configuration](configuration.md) for providers and
shared spend policy.

<DiscoveryPipeline />

## Saved Search Preferences

Add target roles as independent repeatable inputs; Enter adds a row and moves
focus to it. Choose career tracks and levels explicitly. Each location row keeps
its own work-arrangement selections. These are current search choices, not
preferences inferred from past employment or a suggestion accepted silently.
Target-role coaching uses your selected sources and requires an explicit request.
Open **Search preference suggestions** to review proposed roles and locations.
Edit your saved roles, locations and other criteria in the main preferences form.

**Search map** sends only that location query to Photon and shows real results.
Select a result to bind its place identity, display name, coordinates, selection
time and user-selection provenance. Editing the label clears the binding;
existing free text stays unverified. Opening the page or typing makes no lookup
request. A selected place is not work authorization and does not establish that
a posting fits your location constraints.

Profile owns target facts/preferences and their optimistic Profile version.
Discovery owns boards, lookback, the new-job limit, sources, schedules and
execution settings in its own PostgreSQL rows. The connected screen composes those
public owners rather than creating another settings store. An incomplete or
conflicting save retains the draft; check saved state before retrying.

### Review posting rules

Open **Search plans, schedules and source behavior** → **Posting rules**. Enter
one employer name or phrase per line, then preview and explicitly accept the
policy. The preview checks saved postings and puts changed decisions first.
Use **Show more jobs** to review additional matches after the first 50.

- Employer names match the posting's listed company as a whole. Matching ignores
  case, surrounding spaces and Unicode composition differences. Punctuation and
  legal suffixes still matter. A similarly named company needs its own entry.
  Two postings with the same listed name get the same employer-rule result.
- Description phrases match literal substrings. Whitespace, case and Unicode
  composition are normalized. Punctuation has its literal meaning.
- An exclusion wins if it matches. If a field has inclusion rules, one must match
  in that field. A missing company or description blocks a required inclusion.
  A missing value leaves exclusion-only rules unmatched. A description rule
  may request available posting detail
  during search when the listing lacks a description.

The accepted rules apply to new searches. A running search keeps the rules it
started with. Saved jobs, application records and accepted materials stay in
place. Role assessment and candidate work authorization have separate evidence.

### How target search controls are used

Each saved role title becomes a search query. The saved locations and work
arrangements supply the source filters. The role terms used across the selected boards define which jobs belong in this
search. If two boards list the same opening, the role criteria stay the same.

The ordinary **Start search** path uses the current Profile Search preferences
and saved Discovery board/limit policy. It explicitly sets empty one-run
query/location overrides so older explicit Discovery target rows do not take
precedence in that path. Existing explicit targets are retained for their
supported contextual/CLI uses, not rewritten. **Search-only overrides** can
supply literal queries and locations for one request without replacing saved
preferences. The effective search summary shows which inputs the run used.

JobCtrl sends your search terms and supported location and remote filters to
each selected board. On LinkedIn, the role is the keyword query and Remote is a
provider filter. A different location in the listing can still appear in Jobs.

Each search captures the full posting. During Requirements, one model call
reads its title, description and the role terms used in the search. If
the work matches any term, the same response supplies its requirements and the
job can proceed to Fit. If the work falls outside the terms, JobCtrl excludes
it from that search and skips Fit and résumé preparation. An inconclusive or
failed check is recorded separately so it can be reviewed or retried.
A one-run query uses the terms you entered for that search.

Your explicit employer, title and description rules still apply. The search
can reuse the complete description of a previously saved opening. Existing
searches keep the assessment policy they started with.

When multiple board queries share a finite new-job limit, each query gets a
share of the remaining places. Previously saved jobs, duplicates and exclusions
leave places available. A query that exhausts its results releases its unused
places for the other queries. Discovery uses committed admissions and received
LinkedIn listings to give competing queries a turn. LinkedIn location variants
of one query share the same count of received listings.

The run's `newJobs` counts distinct new openings kept by the search. A new
opening provisionally takes a place while Requirements checks it. A confirmed
role mismatch frees that place so an active search can take another result.
`observedJobs` also includes previously saved jobs seen in this search.
`roleTargetObservations` groups sightings by recorded verdict. Search details
keep the counts of received and excluded listings separately.

A later search can return a job to Active if Search hid it for a role
mismatch and the job now matches. You can still delete it and restore it
without losing that behavior. If you choose **Hide** yourself, even on an
already hidden job, it stays hidden until you unhide it. A search cannot
restore a deleted job for you.

Open **Search details** on Jobs or expand a run in **Recent searches** to see
what each board returned. The run shows its start, last update and new-job limit.
Each board shows the last update to its recorded search units and how many
query/location combinations reached each outcome. **Provider confirmed
exhaustion** with zero received means that board finished that particular
search empty. A missing unit means JobCtrl has no board result for that search.
An SDK page or result limit, a provider cap and a filled new-job limit each have
their own outcome. If the board finished listing postings on the same page that
filled the new-job limit, both the listing outcome and the intake limit appear.
A partial search can show jobs from one board alongside
another board's failure or rate limit. Listing counts distinguish newly saved,
already saved, excluded, pending and beyond-limit postings.

The board registry summarizes up to 100 recorded searches per board. Its
preview reads up to ten saved postings and shows their observation times.
JobCtrl reuses eligible saved posting details and records role decisions against
the search terms and posting used for Requirements.
Each search keeps its own
observation. Search details identifies listings whose full description was
missing, unsupported or returned for a different posting. Retry the search
when the complete source is available, or import the employer’s posting URL.
When several queries in one search return the same LinkedIn posting, JobCtrl
reuses a description it already fetched for that posting, even after a worker
restart. Each query still records its result. A new search can fetch fresh details.

Each model call uses your selected provider and budget. If a positive daily
budget requires a missing price quote, open **Budgets** from the assessment
feedback, save the quote and retry the affected job.

Remote and posting age remain valid search preferences. Each board runs with
its own supported request and checkpoint. Indeed Remote requests retain Remote
and apply the age cutoff locally using the provider's reported publication date;
Glassdoor and ZipRecruiter whole-day requests are rounded up for acquisition,
then locally checked against the exact authored cutoff. Missing dates, ambiguous
cutoff dates and future dates are excluded rather than invented. Date-only
metadata can therefore reduce results, especially for short windows. The cutoff
reference is frozen for the run and retained after worker restart.

Glassdoor cannot verify a location together with Remote, so that board reports
an unsupported scope while compatible boards continue. This does not infer
remote-work eligibility from a location label. Missing credentials and other
provider failures are also recorded per board, with source-specific remedies in
the progress strip. Repeated failures with the same source identity, error code
and recorded message appear once with the number of affected query/location
combinations.

New workspaces start with LinkedIn selected. To use Indeed or ZipRecruiter,
select them under **Search preferences → Job boards**.
Indeed uses the worker environment variable `JOBSTREAMING_INDEED_API_KEY`.
ZipRecruiter uses `JOBSTREAMING_ZIPRECRUITER_AUTHORIZATION`. If Search reports
a missing credential, configure that variable and restart the worker. An HTTP
401 or 403 means the board denied the request. Check that the configured
credential has access to its search API. A TLS or proxy diagnostic points to
the worker’s connection settings. Older runs may show a general access error.
A board that rate-limits a search appears by name in the progress strip and
Search details. A board that supplies a retry time pauses its own queries until
that time. LinkedIn searches also resume automatically when LinkedIn omits the
retry time. Other boards and assessments of saved jobs can continue during the
wait, which survives a worker or app restart. Other boards that omit a retry
time record a rate-limit failure and defer their remaining queries.

**Search details** retains every recorded failure and its query-unit identity;
different boards, codes or messages remain separate notices.
Source acquisition is partial when a source completes or the new-job limit ends
acquisition, and another source fails. If no source completes or fulfils bounded
work, acquisition is failed. Accepted jobs remain available in
either case. New searches use each connector's native page size and continue
past known or excluded listings until the shared new-job limit, confirmed source
exhaustion or an explicit provider/safety stop. A page safety limit or unknown
termination is recorded as an incomplete source, never as proof of exhaustion.
The new-job limit is not a promise that enough new or suitable postings exist.

The primary launch also binds the saved `expectedProfileVersion`. Queued or
replayed planning refuses a changed Profile instead of silently absorbing new
criteria. A current literal query plan can be reused. Model and spending checks apply when
a posting needs a role decision or assessment. Unsaved search drafts survive Preferences ↔ Search within
the same session, tenant and database incarnation; saved values persist through
reload. The offline demo clears those transient drafts on reset.

## Launch And Observe Discovery

![Synthetic Jobs workspace showing a running search, committed new-job counts and Request stop](../assets/screenshots/original-jobs-search-progress.png)

Choose **Start search** directly in **Jobs**. It uses the last confirmed saved
roles/locations, board/source scope and limits. Pending preference edits block
launch until confirmed. **Search preferences** opens the connected editor when
you want to change those criteria. A specific blocker appears beside the search
when it cannot start; connection remedies return you to the same Jobs context.

The progress strip distinguishes queueing, queued/planning, running, completed,
partial, failed and stopped searches. An indeterminate indicator shows ongoing
work; the app does not invent a percentage or ETA when source totals are unknown.
Canonical counts and newly saved jobs update as work proceeds. Progress is
restored after navigation or reload, and another tab detects the active search
before offering another launch. An unavailable status check stays explicit and
blocks another launch until reconciled.
The finished summary shows the outcome, saved jobs, and assessment counts.
Open **Search details** for observed and excluded counts, skip reasons, and
source failures. **Dismiss result** hides that exact outcome in this browser
and workspace across navigation and reload. **Show last search result** restores
the summary. New searches and changed outcomes appear again. Acquisition, ongoing assessment and unresolved request recovery remain
visible until the outer search action settles.

Historical source remedies use the current saved board selection and source
registry for context. A deselected or disabled source's old setup error stays in
Search details with its current-disabled status, without a primary instruction
to configure that source. An unavailable current-source read remains unknown.
Dismissal changes presentation only; canonical outcomes and accepted jobs stay
recorded.
Discovery has no dry-run mode; the CLI rejects Discover with
`--dry-run` before admission.

The contextual **Search plans, schedules and source behavior** section keeps
independent targets, query-plan review, one-off searches, automation and source
execution controls available as separate disclosures. Job boards, posting age
and the maximum number of new jobs have one ordinary editor in **Search settings**.
Source fetch limits are automatic; there is no per-board results control.
Opening a disclosure preserves its draft and starts no search or model work.

A search receives one action ID. The progress strip records the listings received,
already saved, excluded or still pending. A listing needs a complete posting
description before it can enter assessment. Open **Search details** to inspect
source outcomes. Discovery can continue finding postings while Fit runs.

When two searches find the same verified vacancy, they can join the same
assessment or reuse a current result. Each search keeps its own role decision.
If a verified link redirects work to another saved copy of the vacancy, JobCtrl
can carry the recorded match across when both postings have the same title and
full description. It checks the destination posting again before saving results.
If the posting changed, that search item stops for review while other jobs
can continue.

**Search details** counts joined and reused assessments. In **Activity → Runs**,
open that search to see its résumé cutoff and per-job outcomes. **Technical
details** shows whether it started, joined or reused each assessment. Verified
employer-opening evidence establishes vacancy identity. In **Jobs → Fit &
overview**, open **Similar saved postings** to compare descriptions.

**Start search** checks the saved Fit against this search’s résumé cutoff. A
later search with a lower cutoff can prepare the same vacancy from the saved
Fit. A displayed 7/10 qualifies at a cutoff of 7. A range that crosses the
cutoff shows how further evidence could change the score. A recorded eligibility
blocker holds preparation regardless of a threshold exception. Each qualifying
draft uses the selected achievements’ current approved wording. Open the
**Resume** tab to review it. To request a wording improvement, open that
achievement in **My profile → Experience**.

The standard button uses the saved minimum score. API callers can provide
`minFitScore` (1–10) and `allowBelowThreshold` for one search. Continuing that
search uses the cutoff and exception recorded at admission.

The ordinary search assesses requirements from the accepted description and
uses the existing Profile judgments whose inputs still match. Open the posting
details to request a separate role analysis.

If a Codex weekly limit pauses an assessment, open **Settings → Budgets** to
check the account reading or change the limit. Then retry the unfinished
assessment from the job. Saved postings and earlier accepted assessments stay
available. Switching accounts and returning to the same weekly
window preserves any earlier refusal of included usage.
[Codex weekly limits](configuration.md#codex-weekly-limits).

The Jobs table and job details show when Fit is queued, when the worker is
checking the posting and requirements, and when it is assessing Fit. These
statuses appear while the search is still finding jobs. Select a job in **Jobs**
to see its current assessment and any failure code. **Retry fit assessment for this job** retries its unfinished stages, even
while the source is waiting. Its completed stages and other jobs keep their
records. A LinkedIn pause during the retry shows **Posting check paused**.
If the failed stage shows **AI off**, enable AI actions in **Settings** and
select the job’s retry button. Searches that prepare résumés show **Retry
preparation for this job**.
JobCtrl resumes the selected posting check after the shared cooldown, including
after a worker restart. Use **Request stop** to cancel the retry. Reconcile any
unresolved paid request before attempting it again. If JobCtrl confirms that
an earlier Fit request used a retired format, the job may offer **Review new
Fit assessment**. Review the earlier attempt and confirm to start a new
assessment for this job with your saved model and limits. Provider usage for
the earlier request remains unknown.

The Fit column links a recorded cancellation to its preparation run. A classified non-English posting
shows its recorded skip. When the run's stop, failure or language skip belongs to
an earlier revision, **Not assessed · posting changed** links to that history.
The **Not assessed** filter includes jobs without an accepted score.

The search stays active until acquisition and the admitted assessments settle.
It verifies each score against the current posting, requirements and Profile.
The search banner shows drafts awaiting a wording choice, drafts resuming preparation, and stopped drafts separately. A stopped draft can still have a current Fit score. When a retry or a
wording choice delivers the missing result for the same posting, its failure
drops out of the banner. Preparation history retains the original attempt.
Source failures and failed assessments are reported separately. Even if every
source subsequently fails, jobs already admitted still receive assessment.
Use **Request stop** to stop this search. An assessment another search still needs can continue. Accepted jobs, checks and scores
remain available. A reduced installation with only Discovery reports
`preparationAvailable: false` in its acquisition result.
[How Fit scores are calculated](scoring-and-employer-analysis.md#how-the-score-is-calculated).

For already saved jobs that need initial assessment, deliberately submit
`preparation.run` with `recipe: "assess"`, `scope: "selected"` and the exact
`job_ids` (up to 1,000), or use `jobctrl assess --job-id JOB_ID --wait` with a
repeated `--job-id` for the reviewed selection. This runs the same enrichment,
role-context, requirements and Fit owners without another Discovery search,
wording preparation or resume generation. The receipt's run ID joins
`GET /v1/preparation/runs/{run_id}` for every stage outcome. A failed refresh
preserves earlier accepted posting, requirements and score records.
Recorded failed job stages also survive same-run worker recovery. A worker
restart does not silently retry them; use an explicit preparation retry. A
cancelled or failed action seals interrupted preparation status without altering
completed stages or inventing a receipt for uncertain model usage.

If a start reply is uncertain, choose **Check previous search** or **Retry the
same request** with the same inputs. A missing row is an observation at read
time, not permission to discard an unresolved request. A workspace identity
change refuses recovery into the replacement database.

### Stop Or Recover A Discover Run

**Request stop** records cancellation for the exact run. **Stop requested** is
separate from settled cancellation; source work may still be finishing. Accepted
jobs, source receipts/checkpoints and earlier materials remain available after
failure or cancellation. Use **Recent searches** for retained outcomes. Technical
inspection is available from **Settings → Data & diagnostics → Task history**
without making it part of ordinary search.

Unknown provider or worker state remains unknown. An event stream connection,
fresh wrapper process or unavailable probe does not prove provider readiness or
that all earlier work has stopped. Read the action's actual blocker and remedy.

### Resumable Broad-Board Searches

Provider cursor/checkpoint state and the exact saved search fingerprint belong
to the durable search. Accepted or intentionally filtered receipts commit before
provider acknowledgement. A retry reuses valid checkpoints; a changed fingerprint
or invalid cursor/schema fails explicitly. Epoch-fenced writes prevent an
abandoned activity from publishing after cancellation or retry. Unknown provider
totals remain unknown rather than becoming an invented completion percentage.

## Capture A Known Posting

Open **Jobs → Import job → Import posting URL**, paste the public posting URL, and start the import. Jobs stores the request and extracts that particular posting. You can start an import while a search is running. If its model lane is occupied, the import waits. After capacity returns, the worker resumes the same request. Reloading the app or replaying its receipt preserves the job identity.

If a posting is inaccessible, the import reports the underlying problem. The extension's **Save job** and the historical capture review queue are separate, user-initiated controls. [Enrichment & Extraction](enrichment-and-extraction.md) describes posting availability and capture provenance.

## Saved Source Review Views

Source controls show JobStreaming boards, their saved states, and the outcomes of their recent runs. A preview reads previously saved observations for the board. A disabled or quarantined board retains its historical results. Changing its state requires the current saved revision.

## Runtime, Sources, And Schedule

Normal search starts from saved preferences and bounded source policy. Open
contextual **Source management**, **Search plan**, runtime or schedule detail
when needed; none requires a separate ordinary Pipelines visit.

| Control | Authority and effect |
| --- | --- |
| Roles, tracks/levels, locations/work arrangements and optional place bindings | Profile's versioned saved preferences; next explicitly started search. |
| Boards, lookback and new-job limit | Discovery settings with `expectedRevision`; captured for the admitted search. |
| Board availability and capture review | Discovery stores board states, run history and existing capture reviews. JobStreaming defines the list of boards. |
| Schedule | Explicitly enabled Discovery definition, reconciled by the worker; saving a schedule is not a manual search and does not normally require a restart. Saved and effective acknowledgement remain distinct. |
| Shared automation/fit policy | Canonical runtime policy with `expectedPolicyRevision`; Discovery has no competing application-approval authority. |

Only the applicable owner's settings may change. Shared provider/model, spend
and credential controls are in [Configuration](configuration.md). Normal forms
do not ask you to tune lane JSON, worker slots or inspect queues to decide
whether to search.

### Runtime setting reference

These retained anchors support field help and existing deep links. Exact values
and editability come from the current feature-owned settings response.

<a id="runtime-setting-job-boards"></a>
**Job boards.** Selected providers run under their supported query/location/age
capabilities and saved source policy. Saving a choice does not fetch a page.

<a id="runtime-setting-results-per-board"></a>
**Automatic source limits.** New searches use each connector's native page size
and bounded pagination, without a separate total-emitted-results ceiling.
Search preferences and advanced settings have no per-board results control.
Legacy saved `resultsPerSite` values, API overrides and CLI `--results-per-site`
remain readable for compatibility but do not limit new searches. Already admitted
older searches retain their frozen finite request and checkpoint semantics.
The shared maximum-new-jobs setting counts canonical new admissions across all
selected boards. The worker saves received listings with their provider
acknowledgements. Admitting the final job consumes the last place and stops
acquisition. Additional listings already received on the page stay recorded. Budget
exhaustion, user cancellation and confirmed provider exhaustion remain distinct.
Authentication, native source limits, pacing and cancellation remain enforced.

<a id="runtime-setting-posting-lookback-hours"></a>
**Posting lookback hours.** Requested age window where the provider supports it;
unsupported combinations are reported explicitly.

<a id="runtime-setting-crawler-product-name"></a>
<a id="runtime-setting-crawler-contact"></a>
<a id="runtime-setting-use-browser-headers"></a>
**Crawler identity and browser headers.** These settings supply the request identity for JobCtrl features that use its public posting transport. JobStreaming owns board sessions.

<a id="runtime-setting-enable-scheduled-discovery"></a>
<a id="runtime-setting-schedule-cron"></a>
**Scheduled discovery.** Enable this control to search for new jobs on a
five-field UTC cron schedule. For example, `0 7 * * *` runs daily at 07:00 UTC.
The running worker picks up saved changes. If an expression is invalid, the
form keeps your draft and the previous schedule stays in effect. An invalid
expression saved by an older version appears in the same control for correction.
Turn off scheduled discovery to stop future triggers. Use **Start search** on
Jobs for a manual search. Refresh a saved posting through its **Check availability**
control when you want to check its availability.

### Canonical identity and repeat applications

Canonical posting/source identities and accepted duplicate decisions identify
openings; a similar title or employer does not merge them. Identity alone does
not prove an application happened. Repeat protection joins confirmed application
facts and current exact approval. See
[Apply → Repeat-Application Protection](apply.md#repeat-application-protection).

## Employer Analysis Perspectives

Employer analysis uses shared provider/model policy under **Settings →
Connections** and retains source-bound selected posting spans, its recorded
perspectives and determination provenance. A ready provider is not a
promise that every operation or model is usable. [Scoring](scoring-and-employer-analysis.md)
owns how the accepted analysis supplies qualified requirements and person fit.

## Crawl Politeness

JobStreaming performs board searches and retrieves supported posting details. Each board has its own access requirements, supported search filters, native page sizes and safety limits. JobCtrl records board-specific authentication failures and rate limits alongside accepted jobs. LinkedIn listing requests and targeted detail requests share a four-second
minimum interval between request starts across searches and worker restarts.
Each LinkedIn HTTP 429 adds four seconds to ordinary request spacing, up to
16 seconds. Each successful LinkedIn search HTTP response reduces the spacing
by one second until it reaches four again. JobCtrl remembers the interval
across searches and restarts. The interrupted request can retry at its saved
deadline once the four-second minimum has passed.

When LinkedIn rate-limits a known posting detail or a search-owned posting
check, a connected, paired Chrome extension can capture that exact posting on
the existing retry turn. It can read a matching page that is already loaded
in the paired profile during the cooldown without navigating or reloading it.
If a fresh page is needed, JobCtrl gives the paired Chrome extension a turn
after the shared cooldown and request spacing allow navigation. Chrome gets
its claim window when it can take the turn, even if other captures were already
queued. The readable details return to the same search or assessment. For an assessment,
JobCtrl checks the captured details against the saved posting revision before
updating it. If Chrome is offline or reports the posting unavailable, the
normal retry continues under the shared pacing rules. If Chrome observes
HTTP 429 on the posting, JobCtrl saves a new cooldown before continuing.
Listing pages use their normal automatic retry.

In **Settings → Browser → Chrome extension pairing**, copy this workspace’s
capability token and enter its local API address in the JobCtrl extension.
The default address is `http://127.0.0.1:8766`. A workspace on another local
API port can use the same extension in a separate Chrome profile.

The activity log records when LinkedIn returns HTTP 429 to a listing, a
targeted detail, or a search-owned posting-page check, including a selected
assessment retry. It shows
separate response counts and the requested delay. A LinkedIn 429 on a posting
page keeps the saved job and pauses its search assessment. The same assessment
automatically resumes the posting check when the shared cooldown allows another
request. LinkedIn board requests and other search-owned checks honor that
deadline. The Jobs page
shows the earliest retry in your local time and labels estimated waits. Other
requests and work already in progress can delay the actual retry. JobCtrl honors a positive
`Retry-After`, including waits longer than two minutes. When the header is
missing, invalid or zero on a listing or targeted detail request, JobCtrl
estimates a wait of 4–8 seconds. Repeated refusals of that same request grow to
8–16, 16–32, 32–64 and finally 60–120 seconds. A different page or posting
starts a new estimate. The active cooldown is shared across all requests to
the board. A posting-page check via the browser uses its 60-second fallback
when the board supplies no usable wait. Closing the Jobs browser tab leaves the search running.
If you quit JobCtrl or turn off the computer, that time counts toward the wait.
When the worker starts again, it waits only until the saved deadline. If the
deadline has passed, it resumes the same search as soon as it is ready, with
the original criteria and remaining job allowance. **Request stop** cancels it.
Jobs already assessed keep their scores. For an older search that already
ended because of a rate limit, **Continue LinkedIn search** resumes its saved
position under the current retry behavior.

After the wait, the interrupted LinkedIn page or posting detail gets this
search's next available LinkedIn turn. If the same request is throttled again,
another ready query can take a turn. A different location for the same query
can take that turn when no other query is ready. Other
boards continue while LinkedIn waits. When other queries are ready, a retry
can use one remaining new-job slot, including the last one.
If the worker stops while reading the retry response, it resumes the same page
or posting until its progress is saved.

For a user-supplied posting URL, Jobs validates the public destination and redirects. The posting transport respects host cooldowns following server deferrals. A failed refresh retains the last accepted posting snapshot. See [Enrichment & Extraction](enrichment-and-extraction.md).

## Contact Research

Supervised contact research has no configuration keys and no schedule — it runs
only when you start a run from the UI. Its posture is conservative by design:

- **No public source is auto-fetched.** A public page is fetched only when you
  supply its URL for that run (per-source opt-in); with no URL, the run fetches
  nothing and just records the source-attempt audit.
- **Login-walled / paywalled / bot-protected pages are never auto-fetched** — they
  are routed to the manual-capture path instead.
- **Fetching reuses the crawl-politeness gateway above** (per-host
  rate limit + per-run budget + the selected request identity).
- **LLM spend reuses the daily budget** (`dailyBudgetUsd`) and the same preflight
  as every other spendful workflow — there is no separate research budget.
