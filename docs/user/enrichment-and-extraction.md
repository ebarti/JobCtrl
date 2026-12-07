# Enrichment & Extraction

Enrichment turns an accepted job lead into a usable, auditable posting by
capturing its full description, application URL, detail-page metadata, active
state, and a provenance-bearing content snapshot. Extraction is the controlled
work used to obtain those facts from an API, posting page, browser render, or
user-mediated capture.

Every accepted job receives one system-generated `JobId` inside its tenant.
Posting and application URLs remain external locators: changing a URL does not
change identity or detach the job's score, materials, stages, outcomes, events,
or workflow references. URL resolution happens only at explicit API, import,
capture, or migration boundaries.

## Compare saved descriptions

Open a saved job’s **Fit & overview** tab and expand **Similar saved postings** to compare
descriptions. JobCtrl reads
the complete current description of each visible, accepted posting and returns
links by job ID and posting revision. On macOS, JobCtrl uses the installed
English sentence embedding. Hosts without that language asset report that
comparison is unavailable. The comparison runs on-device and keeps its vector
cache in process memory. Vacancy identity, requirement bindings and Fit each
use their own recorded evidence.

## How A Lead Becomes A Usable Snapshot

Enrichment separates “we found a listing” from “we have enough trustworthy
posting detail to use it.” The current decision path is:

1. **Fetch once, then walk the configured extraction cascade.** JSON-LD, CSS
   selectors, and optional LLM-assisted extraction are tried in order. The first
   result with a usable full description wins; an application URL found by an
   earlier attempt can be retained for that result.
2. **Verify active state independently.** Extraction quality and whether the job
   still appears active are separate findings, so a well-extracted but
   unverifiable posting is not silently treated as active.
   Availability requires current evidence bound to the exact posting. Historical
   description text cannot prove closure. Login/challenge pages, HTTP access
   failures, lost posting identity, invalid deadlines and conflicting current
   signals remain unknown. A nonempty body alone cannot prove availability.
3. **Determine content quality from the captured sources.** A model records
   whether the description is sufficient, insufficient or uncertain. It cites
   verbatim captured text and gives its confidence in that verdict. A verdict of
   insufficient stops the capture and preserves the last accepted snapshot,
   including when the model has high confidence. Code validates the citations and
   posting identity. An absent provider, denied budget or invalid response also
   blocks acceptance.
4. **Quarantine uncertain or low-confidence content.** Uncertain descriptions
   and low-confidence positive verdicts are held for review. An explicit operator
   override can admit a low-confidence snapshot and is persisted with the audit
   trail. Availability-only uncertainty does not create a content-review entry
   or claim a tailoring quarantine; readable, trusted content can feed preparation. Application-target readiness
   is a separate fact, so a missing external application URL cannot quarantine
   readable posting content or block Tailor. A posting verified as closed,
   expired, or removed is recorded separately as `posting_inactive` rather than
   mislabeled as a low-confidence extraction.
5. **Resolve the opening.** A repeat listing uses its observed URL or its
   board-scoped native ID. Two listings can share a vacancy when Jobs verifies
   the same Ashby board and opening UUID or the same Greenhouse board and
   internal job ID. Listings with identical descriptions can remain separate.

A failed fetch or exhausted cascade records a retryable attempt without
manufacturing a snapshot. Failure remains isolated to that job, so useful
results from the rest of the source batch survive.

For a saved job advertised on Greenhouse or Ashby, open **Posting, availability
and requirement details → Employer posting sources**. Paste the exact employer
posting URL for that job and choose **Verify and link**. Greenhouse verification
uses the public record's internal job ID. Ashby verification checks the hosted
opening's structured ID and its application link. Use the same verified Ashby
opening URL on each saved copy to see them together, including location variants.
Each saved job keeps its posting revisions, Fit, and materials. Job details
show the verified employer source and the locations of related saved jobs.

When a captured listing has a specific employer application link, Jobs can
verify the opening and join the same vacancy in either capture order. Generic
application forms, asserted canonical links, and shared prose leave listings
separate. Unknown query parameters remain part of a listing URL.
A newer complete verified employer posting can replace an older syndicated
description. If complete sources disagree and neither has precedence, the
Employer posting sources panel shows the conflict and the accepted source.
Each observation keeps the complete incoming posting it supplied.

When a search rediscovers a saved job, JobCtrl records the new observation and
keeps the accepted full posting. A search card can contain description text
without establishing a new accepted detail capture. For older jobs demoted by
search ingestion, the upgrade restores the original accepted detail as a new
revision and keeps the complete history. An exact restored posting keeps its
accepted Requirements and language decision current in the Jobs table and job
details. Changed posting content needs a fresh check for the new source.

Downstream role analysis and requirement extraction can reuse a verified model
result when their complete source text, context and execution settings are
exactly identical. This is separate from deciding whether two leads are the
same opening. A reused result is bound to the destination job's actual posting
revision and source history before publication; it does not create a new
observation or borrow another job's score. Changed content or execution settings
cannot use a result from different inputs. [Scoring](scoring-and-employer-analysis.md#shared-requirement-meanings)
explains how canonical requirement identity then permits reuse of current
person assessments.

An accepted standalone role analysis applies to its saved posting revision.
If it recovers a failed role check from an earlier preparation run, Jobs
shows the accepted analysis and that Fit is still unassessed. The original run
remains available to inspect.

JobCtrl reads the complete saved description in its first requirements call.
That call identifies the posting language and, for English postings, returns
each distinct criterion, the passages supporting it, its employer-stated
priority and any allowed alternatives. A listing excerpt alone cannot start
extraction. Vacancies with identical full text can share the validated decision
under the same extraction version and model settings. Each vacancy keeps its
own source references. Changing a preference to a requirement changes the
source and triggers a new extraction.

A non-English posting is skipped. When the posting language cannot be
determined, the result records the uncertainty and leaves Fit unscored.
For an English posting with a mix of clear and ambiguous criteria, the clear
items remain available for Fit and the ambiguous ones retain their passages
and questions. An invalid provider response preserves the last accepted
snapshot. See
[typed requirements and evidence](scoring-and-employer-analysis.md#shared-requirement-meanings)
for reusable Skills/Professional Experience and direct education, language and credential demands.

An explicit enrichment retry from the web app or CLI keeps the last accepted
description, application URL and attempt history while reopening extraction.
It clears the failed stage's error and execution fields. The attempt counter
is retained unless you request a reset or its budget was exhausted. Saved
scores, approved materials and approvals remain intact; downstream preparation
waits for enrichment to succeed again.

On a public LinkedIn job-view page, anonymous acquisition can close the site's
optional contextual sign-in dialog through its offered dismiss button before
capturing. This is scoped to that known control and route. It does not sign in
or submit a form; a required wall without that control remains captured as-is.
Only an enabled, rendered control that cannot submit or reset a form is admitted.
An unexpected navigation during dismissal or the remaining capture reads fails
acquisition instead of retaining the original posting identity.

LinkedIn's public guest description and authenticated job-detail layouts both
have deterministic extraction rules. When the public description is present in
the captured content, anonymous enrichment can save it without an LLM or an
external application URL. Guest extraction selects the description's nested
text block, excluding unrelated expandable content and show-more controls.
Anonymous page collection removes page chrome, comments, noisy attributes and
non-visible DOM subtrees before applying its 50,000-character HTML limit. Hidden
sign-in dialogs therefore cannot crowd out a readable posting or its application
links. Computed visibility comes from a copied DOM; collection does not change
the page. Visible descendants that override an ancestor's `visibility: hidden`
and visible inert content remain readable. JSON-LD and the full status evidence
are collected separately; meaningful content beyond the HTML limit remains
outside CSS and LLM extraction input.

Anonymous browser acquisition bounds each public document or data response to
2 MB. Browser-identified JavaScript and stylesheet dependencies have a separate
16 MB limit so large career-site bundles can render. Public-address pinning,
redirect validation, credential stripping, timeouts and read-only request
restrictions apply to both limits. An oversized resource remains an acquisition
failure and cannot establish a posting or availability verdict.

**Jobs → Add a job by URL or text → Import posting URL** queues the import in
your workspace. You can leave Jobs or close the browser after it is queued.
Open **Recent URL imports** in the same workspace to follow progress, cancel a
pending import, or open the saved job. **Queued for model capacity** means
another model operation holds the required slot. The worker continues
automatically when capacity becomes available. A worker restart recovers
settled stages from their exact receipts. A changed source or an interrupted
provider call with an unconfirmed result leaves a recorded failure for review.

When connected to an older server, the form offers **View import run** after
submission. **View URL import runs** also shows earlier receipts after a reload.
Those server versions can end the import with `model_lane_busy` when another
operation holds the lane. The run records that failure.

Direct URL imports interpret the complete visible page capture, including
posting details and current controls outside its main-content panel. For the
description, the model selects a recorded source and contiguous line range;
the application copies that span exactly and saves the selection, copied text
and citation in the extraction receipt. Declared rich-text descriptions are
normalized before selection, including an extra escaping layer. Literal technical
angle brackets and code examples remain text; the original structured capture
and source URL remain available as provenance. Capture includes up to eight visible
public embedded pages, such as an employer's hosted application frame. Each
source keeps its observed URL in the receipt, and relative links resolve against
that source. Short fields retain verbatim-value and citation validation.
On a public LinkedIn posting, closing the site's optional guest dialog can
leave its visually rendered posting panel marked hidden for accessibility.
JobCtrl can copy that visible content after the dialog closes. Controls and
subtrees that are still hidden are excluded, and availability stays unknown.

A retryable subresource timeout or DNS failure can retain readable posting
content for interpretation and quality review in both manual intake and
anonymous batch enrichment. Both wait for the document's DOM content rather
than the full asset load. Its availability evidence is
explicitly incomplete, so the saved availability remains **unknown** with the
acquisition reason. Main-document failures, unsafe destinations and resource
size violations still prevent this partial capture from being accepted.
Missing or incomplete embedded-page evidence also keeps availability unknown.
Public structured posting data can also feed extraction and quality review
when the model identifies the individual posting but cannot verify visual
access. Its unknown access and availability remain in the audit. Explicit
login/challenge pages and unidentified postings continue to require capture.

A posting server's HTTP 429 or 503 response is recorded as a retryable
acquisition deferral, including its HTTP status and cooldown, instead of an empty
posting or extraction error. The batch continues with other targets under shared
host pacing; a failed refresh preserves previously accepted content. The
[crawl policy](discovery.md#crawl-politeness) defines server-directed waits.

**Refresh posting** in Jobs starts a single saved-job action. If LinkedIn
returns HTTP 429 for that exact public posting, the action shows the earliest
retry time and honours the same cooldown used by Discovery. A worker restart
keeps the wait. You can stop the action from its run details. The refresh also
stops if the bound posting changes while it waits or the source repeatedly
refuses the request. Each refresh begins with an explicit request.

While the worker is running, unfinished enrichment and retryable failures are
picked up automatically without a new discovery search. Recovery waits for
existing preparation to finish, keeps each job's attempt history, and retries
with increasing delays within its existing attempt limit. Once a description
is available, scoring and eligible material generation follow through the same
saved-job recovery path. A score cannot be produced from an empty description.

Canceled jobs, unsafe destinations, blocked work, deleted or closed postings,
and exhausted retries remain stopped. Recovery preserves saved scores and
approved materials and never starts Apply. If a source still requires manual
capture or authenticated access, retries cannot substitute for that access;
the stage's failure or block remains visible.

A later Discovery listing can add source history while the saved job keeps its
full posting detail. Workspace upgrades also restore retained LinkedIn detail
when a later listing had replaced the detail classification for the same
unchanged posting. The Jobs history keeps both observations and the recovery.

Application-target discovery has its own explicit outcome and retry policy:

| Outcome | What it means | Automatic retry |
| --- | --- | --- |
| External URL recovered | A public external application destination was verified and stored. | No |
| LinkedIn on-site apply | LinkedIn owns the application flow, so no external ATS URL exists. | No |
| Application control missing | No visible application control was found on the authenticated posting page. | Yes |
| External target missing | An application control was visible, but no external destination could be verified. | Yes |
| Navigation failed | The authenticated posting page could not be inspected. | Yes |
| Unsafe target rejected | The discovered destination failed the public-URL safety check. | No |

These outcomes describe application readiness; they do not change the posting
snapshot's content confidence. LinkedIn on-site apply is a successful terminal
discovery, while transient inspection failures remain eligible for recovery.
When an older snapshot was quarantined only because it lacked an application
URL, the next Enrich maintenance pass appends a corrected snapshot for any
source and resumes Tailor without requiring browser access. Resolver exception
details remain local diagnostics; the product surfaces only the stable outcome
code, message, method, and retry policy.

## Saved Posting Availability

Open Job Detail to see **Posting availability** and the time of the last
confirmed observation for that posting URL. After 24 hours the view shows a
stale warning. An unverified posting offers the same **Check availability**
button. Opening Jobs, starting JobCtrl and reconnecting read saved information
without contacting the employer. Use the button or the CLI below to recheck.

A successful observation refreshes the verification time, including when the
verdict is unchanged. An inconclusive or failed manual check is shown separately
from the last confirmed state and can be retried explicitly. Closed postings
remain available to inspect. Scheduled searches for new jobs have their own
setting in [Discovery](discovery.md).

Greenhouse and Lever (including Lever EU) are checked through exact posting
APIs. Ashby contributes only a matching positive posting, including unlisted
direct links; absence from a board cannot prove closure. Other supported pages
use guarded public HTTP and a bounded anonymous browser fallback. Pairing the
extension does not enable authenticated availability capture. Login,
challenge, access-limited, malformed or identity-lost pages remain unknown;
ordinary Discovery/Enrich extension selection keeps its own behavior.
CSS-dependent status must be verified by the guarded renderer; hidden templates
cannot close a posting. Blocked subresources and incomplete rendering remain
unknown. Each outbound request has a 20-second total deadline and a full check
has a cumulative 120-second posting-acquisition budget. Time spent in the
independent page-interpretation model does not consume that network/browser
budget. The original five-minute crash lease still caps the remaining deadline;
model work cannot extend ownership, and cancellation or a changed posting stops
fallback before a browser starts. Browser cleanup and all resource limits remain
inside the acquisition deadline.

The anonymous fallback checks popup and frame requests through the same host
limits and URL checks. It blocks service workers and unsupported socket or
worker connections; an attempted unsupported connection or a failed or unfollowed
redirect on a document, job-data fetch, script, stylesheet or frame keeps availability
unknown. Only passive assets such as images tolerate HTTP errors or local admission
refusals without invalidating the status capture.
Each check permits 12 posting/API requests and 64 browser resources, at most one
million bytes per response and 12 million bytes in total.

Scoring and tailoring reuse a posting observation from the
preceding six hours. They also reuse a trustworthy canonical posting capture
from that window when its saved page interpretation and description-quality
judgments match the current tenant, job, posting URL and exact description.
This avoids fetching and interpreting the same posting again immediately after
enrichment. Stale, quarantined, changed or unbound captures use the normal check;
known closure and deletion still prevent preparation. Capture freshness uses its
actual capture time, never a later metadata update.
An unknown observation or captured availability verdict can be reused for
preparation without another foreground request. It stays unknown. Capture reuse creates no new
availability observation and does not satisfy unattended Apply's separate gate.
Preparation can proceed with usable content while availability stays unknown. Unknown is shown honestly and remains retryable; confirmed
unavailable postings stop preparation. Dry-run rehearsals and human-reviewed
Apply can also proceed when availability stays unknown, using the existing exact
approval, material, profile, application-URL and rehearsal bindings, with the
approval recorded within the preceding 15 minutes. Older approvals cannot accept
a newly uncertain posting. Inspect the
employer posting when evidence is uncertain; manual browser submission remains
user-controlled. Unattended Apply requires active evidence within 15 minutes.
Owned email submit intent rechecks the original posting and, for unknown
availability, a bound human approval from the preceding 15 minutes. Checking availability grants no
submission authority. A changed posting or confirmed closure stops every path.
Failed checks preserve accepted content, scores, material
generations, approvals and outcomes. Availability never hides/deletes a job or
starts an application.

```bash
jobctrl check-availability 10000000-0000-4000-8000-000000000123
```

This checks one saved canonical job through the local worker and prints its
recorded availability result. Replace the example ID with the selected JobId.

## What You Can See And Control

Enrichment is internal work under the user-facing **Discover** stage, not a
separate primary page or pipeline stage. Its results remain inspectable:

- `/jobs` shows source provenance, durable stage state, and whether a posting is
  active, closed, failed, or awaiting further work.
- `/jobs/:jobId` opens the Job Detail route workspace with the full posting,
  source and enrichment evidence, snapshot confidence or quarantine state,
  application URL, an explicit application-target outcome even when Enrich
  succeeded, and allow-listed audit history.
  For an enriched canonical LinkedIn `/jobs/view/:id` posting with no verified application target, its
  **Refresh application target** action checks the current page through the
  connected extension. A successful check stores the validated public URL;
  an unavailable browser or missing control records a separate outcome and
  keeps the saved description, score, and materials intact. It never opens or
  submits an application form.
  The captured page must still identify the selected posting. The extension
  checks browser-computed visibility and binds a control to the selected job
  header; an unbound, hidden, or ambiguous control cannot supply its target.
- `/discovery` owns source review, quarantined leads, locator candidates, and
  manual-capture decisions.
- `/runs` shows the durable Discover and preparation workflows. A failed
  enrichment can be retried per job or in bulk without resetting unrelated
  completed stages.

When a useful posting cannot be fetched safely, use manual capture rather than
evading a site's controls. The current capture boundary accepts user-mediated
URLs or content, including browser-extension captures, and preserves that
origin as provenance. In Discovery, a connected Chrome extension can capture
the exact LinkedIn posting on a saved detail retry. That retry uses the current
Chrome profile and its ordinary site session. On a matching posting that
loaded successfully, an owned capture can press the visible **More** control
inside **About the job** once and then verify the expanded prose. The reader
preserves visible text, paragraph breaks, and lists inside the marked job
description, including text split across formatting elements. If the page
still shows a clipped preview or hides the control needed to expand it,
JobCtrl leaves the description unavailable. A partial HTTP response also
leaves it unavailable. Automatic reads of existing tabs remain read-only. See
[Discovery](discovery.md#crawl-politeness).

While an import is being checked, its capture remains read-only. If its outcome
cannot be confirmed, refresh the queue before editing or retrying that capture;
other captures remain available for review.
Submitted content is retained before the import starts. If you reload while an
earlier attempt may still finish, the capture remains read-only until you choose
the recovery action below.
To review and retry a failed, conflicting, or unconfirmed submission, choose
**Prevent earlier imports from saving**. This prevents earlier imports for that
capture from saving, including any that are still running. A running workflow
may still prevent a new import from starting until it finishes.
If another import prevents your submission from starting and the capture leaves
the queue, JobCtrl keeps an in-memory copy of your unsubmitted text for review.
It is not retained across a full reload.
If a request's outcome is unconfirmed and the reviewed capture disappears or is
reopened, the local copy is labelled unconfirmed; the queue change alone does
not prove that the request started or succeeded.
If the capture changes or disappears while you have unsent edits, those edits
remain available as a labelled local copy while this page stays open.

If a submitted capture cannot be extracted or saved, it stays in Manual Capture
with its submitted content and details available for review and retry. Correct
the content and import again; a failed attempt does not report an imported job.
The pending draft is stored locally and removed from the queue when imported or
dismissed. A local database failure can prevent saving the draft, so keep the
form open until the retry data is available. Older imported captures with no
matching saved snapshot and an identifiable original observation appear as
**unverified**. JobCtrl cannot attribute every historical failure to a particular
capture, so review requires the user to provide the page again; it does not
invent missing content or replace older accepted evidence.

Manual capture uses the cited page interpretation to check that the content is
an individual posting and does not report a login or challenge. A cited model
selection then chooses the requested posting's fields and description from the
captured sources. An unverified page or invalid selection stays available for
review; JobCtrl does not substitute a neighboring posting or a word-list guess.

The Jobs page's **Import job** action applies the same boundary to one explicit
public URL. It acknowledges the import promptly and follows its progress without
holding one browser request open until all interpretation work finishes. Once
an import is accepted, you can enter another URL in the same dialog; each import
continues independently and has its own **View import run** link. A finished
import offers **View job** without interrupting another entry. You can also
close the dialog while imports run and find their progress in **Runs**. If a
progress check is temporarily unavailable, the dialog keeps the accepted import
pending and checks again; it does not submit another import or claim the work
failed because the browser request timed out. A readable page is ingested immediately with its extracted title,
employer, description, location, and posted salary evidence. A blocked or
ambiguous page creates a pending Manual Capture item and never a fabricated
"imported" job. Credential-bearing, private, loopback, and otherwise
non-public destinations are rejected before worker dispatch or browser
navigation. When the captured posting is active and clears snapshot policy,
the import records completed intake and enrichment, then starts the same
durable per-job preparation used by Discover: score, tailor, and PDF rendering.
A missing separate application URL does not block that
preparation. Quarantined or inactive captures do not start it, and URL import
never starts Apply.

The Chrome fallback belongs to the search or assessment that received a
LinkedIn posting 429. JobCtrl keeps the original posting identity and records
the browser as the source. When the posting is already saved in Jobs, the
existing capture parser interprets the visible job details and saves them
against the exact posting revision.

If the extension cannot identify the description because the page layout has
changed, it records which check failed and the nearby HTML element types.
These diagnostics stay with the local capture task after its tab closes.
They contain no posting text or screenshots and require no open inspector.

Legacy snapshots that coupled readable content to
a missing application URL are repaired by appending a new immutable snapshot
version and releasing only the stale `ENRICHMENT_QUARANTINED` Tailor blocker.
This content-trust repair does not need a browser navigation and does not invent
an application URL. A successfully recovered external URL also creates a new
immutable snapshot version.

Authenticated Apply-URL inspection records one explicit outcome instead of a
generic “unresolved” message:

| Outcome | Meaning | Automatic retry |
| --- | --- | --- |
| External URL recovered | LinkedIn points to a verified public company or ATS URL. | No further lookup needed |
| LinkedIn on-site apply | LinkedIn owns the application flow, so no external URL exists. | No |
| Apply control missing | The authenticated page did not expose an application control. | Yes, within the bounded recovery budget |
| External target missing | A control was visible, but no external URL could be verified. | Yes, within the bounded recovery budget |
| Navigation failed | The authenticated page could not be inspected. | Yes, within the bounded recovery budget |
| Unsafe target | The discovered target failed JobCtrl's public-URL safety policy. | No |

The outcome code, plain-language reason, resolver method, and retryability are
kept in Enrich stage metadata and append-only job events. “LinkedIn on-site
apply” is a successful terminal discovery about target readiness, not an
Enrichment or Tailor failure. JobCtrl still stops before any application form or
submission.

## Source Of Truth And Ownership

Several records participate, but they do not own the same fact:

- **Discovery owns intake and identity:** source observations, canonical job
  identity, deduplication, source-native identifiers, manual capture, and the
  source registry.
- **Employer and source are independent facts:** Employer identifies the
  hiring organization; Source identifies where JobCtrl observed the posting.
  Neither is guessed from the other or from a URL during projection reads.
- **Enrichment owns posting detail:** fetch attempts, full description,
  application URL, content snapshots, extraction provenance, confidence, and
  active-state verification.
- **Requirements owns typed demands:** reusable Skills/Professional Experience
  meanings and direct education, language and credential demands come from the accepted posting
  snapshot. Fit owns their evidence assessments and score. These are later
  decisions, not enrichment facts.
- **Operations owns the read projection:** list/detail pages read projection
  rows. A `GET` does not fetch the posting again or repair missing enrichment.

Canonical job/enrichment rows are keyed by `(tenant_id, job_id)` in
`jobctrl.db`; posting URLs are unique locators rather than primary or foreign
keys. `posting_snapshot_sets` and source observations retain their own
provenance. Events explain what changed, while projections make the latest
accepted state efficient to read. Raw captured content is not copied into broad
event payloads.

### The Quality Gate

A low-confidence snapshot that remains quarantined is still visible and may be
scored for cheap triage, but it is excluded from tailoring and Apply preparation.
Confirming an operator override removes that quarantine
block. A snapshot whose only recoverable omission is the application URL is not
automatically treated as low-confidence.

This gate protects downstream claims without hiding imperfect leads from the
user. The exact selector rules are owned by the
[System Overview](../architecture/index.md#bounded-context-composition).

## Lifecycle

1. **Accept a lead.** Discovery validates search intent, records source
   observations, and resolves or creates the canonical job.
2. **Select missing work.** Discover selects jobs that do not yet have usable
   posting details; “pending” means that usable detail is absent, not that a
   speculative placeholder result exists.
3. **Acquire content safely.** Fetchers use public-destination validation,
   crawl politeness, and per-source limits. Integrated Discovery prefers the
   connected extension and its current Chrome user agent; when unavailable at
   setup, it uses anonymous acquisition with JobCtrl's crawler identity and
   same no-robots acquisition policy. Copied profiles remain outside integrated Discovery.
   Manual capture handles access that still requires the user.
4. **Persist detail and snapshot.** The worker stores description, URLs,
   attempts, active state, provenance, confidence, and snapshot audit records
   before later stages consume them.
5. **Gate and hand off.** Usable records move into per-job preparation. A
   quarantined low-confidence record remains visible but is stopped before
   employer-facing materials or Apply.
6. **Recover locally.** One failed job does not fail healthy jobs in the same
   site batch. Site-level partial results remain inspectable, and retry resumes
   the failed work rather than rerunning the whole lifecycle.
7. **Recheck active state.** Later hygiene can move a verified unavailable,
   expired, removed, or location-incompatible posting to the Closed view while
   preserving its evidence.

## Implementation And API Pointers

| Layer | Pointer |
| --- | --- |
| User workflow | [Discovery](discovery.md) and [Daily Workflow → Run Discover](normal-flows.md). |
| HTTP contract | `GET /v1/jobs`, `GET /v1/jobs/:jobKey`, Discovery queue/capture routes, and per-job or bulk retry actions; see [Jobs & Materials API](../api/jobs-and-materials.md) and the [complete contract](../api/complete-contract.md#discovery-controls). |
| Workflow entry | Discover starts through the pipeline action routes documented in [Operations & Events API](../api/operations-and-events.md#starting-work). |
| Live worker path | `workers/automation/src/jobctrl/pipeline/runner.py` and `workers/automation/src/jobctrl/enrichment/detail.py`, with fetch adapters under `workers/automation/src/jobctrl/infrastructure/enrichment/`. |
| Deep architecture | [Stage Walkthrough → Detail Enrichment](../architecture/pipeline/stages.md#detail-enrichment), [Crawl Politeness](discovery.md#crawl-politeness), and [Storage](../architecture/storage.md). |


## Semantic Determination Authority

Page availability, individual-posting state and description quality use cited model determinations over the bound rendered page. HTTP status, exact ATS identity, URL safety and DOM visibility remain code. Cross-source vacancy identity requires a verified employer opening. Failed semantic checks preserve accepted snapshots and materials.

See [the decision](../decisions.md#_2026-10-07-semantic-judgments-are-llm-determinations) for caching, provenance and failure contracts.

### Importing a known posting URL

**Jobs → Import job → Import posting URL** fetches the supplied public posting, extracts its job facts and preserves the source snapshot. Importing during an active search queues the request if model capacity is occupied. A retry uses the same receipt. JobStreaming owns the separate board search path. [Discovery](discovery.md#capture-a-known-posting).

## When a recruiter posts for a client

The **Company** column and its filter currently use the company supplied with the posting. A staffing agency may appear there even when the description names a separate hiring employer. The discovery source identifies the board or capture channel. A posting from a recruiting agency on a board does not establish who ultimately employs the candidate. Treat an undisclosed client as unknown.

### Agency-posting investigation

On source revision `875b5886b`, a controlled Indeed response handed the installed JobStreaming adapter two distinct openings advertised by Synthetic North Staffing. The first description named Synthetic Atlas Manufacturing as its client. The second explicitly withheld the client's name. Both descriptions survived Discovery intact under separate Job IDs. Both rows displayed Synthetic North Staffing in the Jobs table. Filtering Company by that agency returned two jobs. Filtering it by the named hiring employer returned zero. This exercised the board adapter, durable search, saved projection, query API and Chromium Jobs table without contacting an actual board.

The capture path has a related limitation. `posting_sources.py` supplies the JSON-LD `hiringOrganization` as one candidate source. The extraction contract in `domain/page_interpretation.py` records a single `employer` field with a quote and source ID. `adapters/acquisition.py` copies that value to `company`. It cannot preserve two different organization roles even when the posting names both. The Jobs read model and Company column read the resulting string. Stable URL and board-native identities are independent of these semantic roles.

The minimal proposed change for [#953](https://github.com/ebarti/JobCtrl/issues/953) is to keep the listed company and its existing identity keys, and attach two optional, source-cited roles to a posting snapshot. One identifies the recruiting intermediary and the other identifies the hiring employer. Each known role needs a verbatim name and a citation that establishes the relationship. An unnamed client leaves the hiring employer empty. Existing snapshots without a role determination remain unchecked. A board hostname, advertiser label or URL slug cannot establish either relationship on its own. Show available roles alongside the listed company, name filters by the field they query, and use only a supported hiring-employer claim when preparing an employer-specific briefing. This proposal needs no organization registry or rewrite of saved job identities.
