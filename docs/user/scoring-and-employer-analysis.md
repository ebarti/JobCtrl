---
description: "See how JobCtrl scores job fit from versioned profile evidence, requirement-level assessments, blockers, confidence, and correction history."
---

# Scoring

Fit compares typed, evidence-linked posting demands with a versioned Candidate
Profile. It produces an applicant-side fit score, confidence, blockers, gaps,
and requirement-level evidence for your own triage.
Requirements owns reusable Skills/Professional Experience meanings, direct
Education, language and credential demands and posting occurrences; Fit owns how those demands
and saved candidate evidence become a fit decision. Discovery's
employer analysis supplies separate role and company context.
For a shorter conceptual introduction, read
[Evidence-based Job Fit Scoring](../guides/evidence-based-job-fit-scoring.md).

This page describes the Python source build. The
[published release](https://github.com/ebarti/JobCtrl/releases/latest) determines
installed-version availability; a synthetic walkthrough or source verification
does not establish what has been released or deployed.

Before a new scoring attempt, JobCtrl reuses a posting observation or a
trustworthy, source-bound canonical capture from the last six hours. Missing,
changed or older evidence uses the normal availability check. Usable content can
proceed while availability stays unknown; confirmed unavailable postings stop
new provider work while preserving the accepted score and evidence. Use Job
Detail’s **Check availability** to retry; see
[saved posting availability](enrichment-and-extraction.md#saved-posting-availability).

Scoring also uses your saved exact-title exclusions as part of its source
context. If those saved settings cannot be read or the exclusions are damaged,
the attempt stops before checking the posting or starting model work. Your
previous score and evidence remain available. Check workspace access and retry;
if data is damaged, preserve the workspace and consult
[Back Up And Restore](data-and-safety.md#back-up-and-restore).
Reusing an existing score does not need to read those settings; posting
availability and work ownership are still checked.

## Shared requirement meanings

The reusable catalog contains **Skills** and **Professional Experience**.
Requirements preserves each occurrence's extracted meaning, source excerpts and
source-bound notes while linking it to a reusable qualified meaning.
**Education**, **Languages**, and **Certifications and licenses** stay direct
job-local demands with their own posting and source revisions. They never enter
catalog matching or achievement wording generation. Personal traits, job
conditions and detailed years-of-experience analysis are excluded.

Before extraction, a source-bound model decision identifies non-English
postings. They are skipped rather than translated or assigned zero fit. An
invalid or unavailable language decision leaves the accepted state unchanged.
If an older accepted score exists, a new unsupported-language outcome retains
that history with a visible language-refresh status; it does not produce a
replacement or make that score current.

Requirements first checks for a validated mapping of the same qualified
standard. For new input it compares a batch of extracted Skills and
Professional Experience requirements with candidate catalog definitions.
Accepting a new standard requires checking the complete current catalog.
The match accounts for allowed alternatives and qualification conditions.
Each employer’s priority and supporting quotations stay on its posting.
Repeated mentions count once and retain their original passages.

An ordinary refresh updates the selected job and preserves other jobs’ accepted
scores. A clear requirement whose catalog identity remains uncertain can still
receive a job-local factual assessment. An unclear demand keeps its source and
question for review. Catalog consolidation separately reviews existing bindings.
See [Requirements catalog matching](../architecture/scoring.md#requirements-catalog-matching).

Two vacancies can reuse a validated extraction of identical complete text and
a still-current qualified mapping. Each vacancy keeps its accepted source
revision and quotations. The lookup also binds the configured extraction policy
and execution settings. Related wording can suggest a comparison candidate.

In the Original source candidate, **Jobs → Requirements** opens the independent
canonical library; achievement tags in **My profile → Experience** open the same
meaning. Inspect category, name, definition, linked achievements, exact
wording and posting history. Your explicit associations remain **unassessed** and
cannot change fit or coverage. Current maintained wording, proposed revisions
and earlier approval history are separate; a new maintained expression requires
recorded distinct coverage that cannot reuse or consolidate the existing one.
See [Requirements Library](requirements-library.md) and the
[current-wording decision](../decisions.md#_2026-11-11-requirement-led-current-wording-and-proposed-revisions).

## Person Fit And Approved Wording

**Person fit** answers what your saved factual evidence supports. **Approved
wording coverage** answers whether exact approved text expresses a supported
requirement. A missing or unapproved expression does not lower factual fit. A
supported section-backed match does not create an achievement-wording gap.
Approving a better expression creates no new capability.

Job Detail leads with the saved score, fit band, confidence and eligibility.
Each requirement keeps its full source text, recorded outcome and point
contribution visible. Open **Assessment details** for its complete rationale,
**Evidence and provenance**, and **Correct this requirement assessment**. Source
versions and score corrections remain available beside the result.

When the accepted requirements change scope, priority, identity or revision,
Job Detail keeps the previous score and evidence as history. Regrouping
requirements can make the score historical even when the posting text stays
the same. A new search or **Update affected matches** can calculate a replacement
using any factual judgments that remain valid.

When current approved-wording coverage is not recorded, the panel keeps that
state explicit. **Wording gap details** retains every requirement's exact status
and proposal state; **Recorded wording relations** retains the saved identities
when relations exist. This presentation does not change qualification or the
saved score. During a multi-job assessment, a completed job is identified
separately while assessment of the selected jobs remains active. Search can
make one new model request when it receives evidence from an ineligible Profile
section or an achievement without its own citation. It retains verified
assessments and requests only unresolved requirements. A score becomes current
after every resolved requirement passes validation.

Fit reassessment is explicit after a Profile save, source review or requirement
edit. Approving a new current wording can queue a refresh of an affected
unapplied draft. Choose **Update affected matches** on Profile, Evidence Map or
beside Person fit in Job Detail, or select
scored jobs in Jobs and open **Update affected matches for selected jobs**.
Updates from Job Detail and the Jobs selection use the current Requirements
for those jobs. They retain each score's exact current assessments and review
the remaining demands. The preview identifies jobs whose posting or Requirements
need attention before their scores can update. Profile and Evidence Map use a
fixed complete catalog and can also update wording coverage and prepare proposals
for review. Proposals require your approval. The
[Profile update guide](candidate-profile.md#update-affected-matches) owns
selection, work limits, the monetary-cost caveat, partial results and explicit
retry/cancellation behavior.

## How The Score Is Calculated

JobCtrl does not ask a model for one opaque number and save it. The model
classifies the evidence for each posting requirement; versioned, deterministic
code turns those classifications into the persisted 1–10 score.

Each saved job retains its occurrences, direct demands and score. Jobs that
reference the same capability may reuse a current person assessment only when
the normalized job demand, capability revision, saved facts and qualification
policy are also current. One skill can serve jobs with different genuine demands;
those assessments remain separate. Similar text alone does not establish shared
identity. Consolidation groups ordinary facets before acceptance and counts a
capability once per job; it does not select the most favorable earlier assessment.
Each direct education, language or credential row retains its own posting evidence.
Fit may rebind a prior factual judgment when the complete versioned specification
and its permitted Profile evidence agree. The new row records the original assessment.

Before requesting qualification, Fit checks every category for current
accepted support and sends the entire missing set in one model request, with
the complete permitted factual inventory supplied once. Each item keeps its
own citations and assessment identity. If a single job's Fit check includes an
inaccurate quotation, JobCtrl saves the requirements whose evidence passed
validation. It keeps any previous score visible. Retry the failed Fit check
from Jobs to assess the requirements that still need evidence. If another job
has already supplied all of them, the retry needs no model call. A reply
with missing, duplicate or unrequested requirements fails the whole check.

Each new eligible job can reach Fit as soon as its accepted Requirements are
ready, including while the search waits for another page. Fit reuses a saved
qualification when the capability revision, normalized demand and permitted
Profile facts agree. The job's own posting and Requirements are checked again
before publishing its score. A source change or a refused decision appears on
that job. Two jobs waiting on exactly the same request share its result,
including a refusal, until an explicit retry. A job that needs a different
set of requirements can reuse the verified ones and assess those still
missing. If the provider may still be processing a request, JobCtrl keeps
track of it before starting more paid work for the same requirement.

Evidence stays within the category's permitted sources:

| Posting demand | Permitted Profile evidence |
| --- | --- |
| Skills | Structured Skills, factual roles and achievements |
| Professional Experience | Factual roles and achievements |
| Education | Education records; professional experience only if the posting explicitly offers that alternative |
| Languages | Structured Language / Proficiency records only |
| Certifications and licenses | One directly supporting saved credential record with the facts required by the posting |

A direct credential match links to its saved Profile record and exact source
revision. Related skills, roles and achievements cannot establish possession.
Unknown facts required by the posting remain unknown. JobCtrl uses the facts
you record and performs no issuer verification. Requirements extracted before
credential support show that this check was omitted. Refresh requirements to
include explicitly stated credential demands.

An accepted equivalent-experience route records that route without claiming a
degree. A language named in a Skills group or achievement does not prove
proficiency. The model judges degree equivalence, language proficiency and
support; code checks the source categories, identities, revisions and citations.

A job with no prior score can receive its first assessment during explicitly
started preparation, including current qualification when earlier shared
assessments predate saved Profile changes. It resolves only that job's fixed
requirements and direct demands and preserves other jobs' scores and history.
A new search can update the job from current requirements and Profile evidence.
Use **Update affected matches** to request a manual update. Saving a Profile starts neither action.

That explicit update keeps exact current qualifications and reassesses items whose
recorded dependencies require it. Only uncertain changes need an impact decision;
the complete catalog remains accounted for. Accepted results and operation limits
survive failures and worker upgrades, and an interrupted model call cannot silently
start another paid attempt. A score-only update can finish without preparing
wording or resumes.

The current formula is **`requirement-fit-v5-weighted`**. Each distinct
requirement counts once. Fit keeps the employer’s priority label and the
passages supporting it alongside the evidence for your qualification.

| Employer priority | Weight in the score |
| --- | --- |
| Must-have or unspecified | 1 per requirement. An unlabelled requirement receives full weight and keeps the label **Priority unspecified**. |
| Explicitly preferred | 0.5 per requirement. When full-weight requirements exist, all preferences together can weigh at most half their total. Fit reduces each preference’s weight equally if needed. |
| Only explicit preferences | The preferences share the whole score equally. |

A direct or strong match earns the requirement’s full weight. An expressly
permitted alternative earns full credit when the evidence satisfies it.
Transferable support earns 60% of the weight. A confirmed gap earns zero.
Fit divides earned credit by the weight of the assessed requirements, multiplies
by nine, adds one, and rounds once to the nearest integer, with halves rounded
up. If no demand has a determinate assessment, Fit shows **No score**.

For example, meeting two of three full-weight requirements earns **7/10**.
At a cutoff of **7**, this qualifies for automatic résumé preparation. With one
matched full-weight requirement and one unassessed preference, the displayed
score is **10/10** and the calculated range is **7–10**. A cutoff of 8 still
qualifies. The range shows what the unknown evidence could change. A hard
eligibility blocker holds preparation regardless of score. A current manual
correction supplies the displayed score used for this decision.

### Earlier Scoring Policies

With the earlier `requirement-fit-v4-priority` policy, meeting every confirmed
must-have started the score at 7, and a confirmed gap capped it at 6. That policy
also varied unspecified priority in its range and used the range to decide
résumé readiness. The older `requirement-fit-v3-equal` policy gave all demands
the same weight. At startup, current v4 judgments can be reweighted locally
into a new score revision without another model call.

Historical results retain their original formula and evidence. The
`requirements-v2` generation starts with an empty active catalog and never
promotes an old meaning merely because its fields resemble the new contract.
Older accepted scores and resumes remain available with a contract-change
refresh status; they do not establish current ranking or composition readiness.
Only a successful explicit refresh publishes replacement accepted pointers.
Failure, cancellation or incompatible operation replay cannot replace that
accepted history. See the [upgrade boundary](data-and-safety.md#typed-requirements-upgrade).

### When Requirement Rows Are Unavailable

The current Python source does not create a replacement score from missing,
stale or incoherent qualified requirements. Job Detail keeps the prior accepted
score with its stale status, or shows that no assessment is recorded yet. There
is no word-overlap or opaque dimension-score fallback. Historical reports retain
their recorded policy and evidence until an explicit refresh successfully
publishes a current requirement-led score.

When a Profile edit changes the evidence for language requirements only, Person
fit identifies the language evidence as the reason the assessment is out of
date. The saved number stays the same until an update succeeds. Updating
affected matches reuses the other qualifications whose evidence is still current.

### Score, Confidence, And Eligibility Are Different

A **Provisional** score retains undetermined requirements, exact posting
excerpts and the range they could produce. Known evidence supports the point
estimate. If every demand remains undetermined, the job has no numeric score.
The displayed score is compared with the requester’s cutoff, including equality.
Explicit wording preparation still requires a complete accepted scope.

- **Confidence** records the model’s assessment of its evidence. The score uses
  the recorded type and strength of support.
- **Eligibility** is a separate gate. A factual mismatch earns zero credit for
  its requirement. A blocked eligibility outcome holds the draft at any cutoff.
- **Compensation preferences never block tailoring.** A posted salary below
  your preferred range remains visible as an auditable warning, including the
  parsed amount and source, while the job continues through materials.
- **The minimum-fit threshold does not change the saved score.** It decides
  whether an existing score is eligible for materials. Changing it does not
  call the model or recalculate the score. A below-threshold decision is shown
  on Tailor and Apply as `skipped` with `MIN_SCORE` and the exact
  score/threshold pair; it is not pending work or a generation failure.
- **A correction retains its own authority.** Your correction creates a new
  reviewed score version and a calibration anchor. An explicit re-score runs
  the current policy again against the current canonical inputs.

### Indexed Scoring Keywords

Each score version stores its keywords in a normalized, indexed relation keyed
by tenant, job, and score version. Historical versions remain auditable, but
Jobs filtering and `GET /v1/scoring/keywords` use only the score version that
the current projection renders. The aggregation returns both the canonical
normalized key and a display spelling with its score version and job count.

`GET /v1/jobs?normalizedScoreKeyword=...` accepts the exact canonical key from
that aggregation. Normalization is owned by persistence, including Unicode
case-folding; clients do not guess or re-normalize display text.

## What You Can See And Control

Scoring runs inside Discover preparation. **Start search** keeps the same run
open through enrichment, role analysis, Requirements and Fit. Eligible new jobs
then receive a draft PDF using approved wording. The run reports source results,
Fit and résumé preparation separately. An assessment or render failure is a
per-job outcome. Earlier accepted records remain available.
When role analysis is blocked before any model call because AI is off, Jobs
shows **Role analysis · AI off**. Enable **AI actions** in Settings, then retry
the job to continue. When a multi-model role analysis cannot combine the
completed observations, the attempt records the observation receipts and
the reason synthesis stopped.
The explicit `assess` preparation recipe applies those same prerequisites and
person-fit work to selected saved Job IDs without another search. Existing scores
that need updating require the manual affected-matches decision. Fit checks the
Profile evidence allowed for the scored criteria and the job's accepted demands.
Renaming or revising a shared capability leaves the score current when those
demands and the relevant evidence are still the same. Combining or splitting
internal groups also keeps the score current when the same saved posting
criteria are preserved. Preparing tailored materials uses qualifications for
the latest grouping. A newer posting can await analysis while the score
continues to describe the last analyzed requirements.

Review the recorded results on the current product surfaces:

- `/jobs` exposes fit-score filters, sorting, bands, and stage state.
- `/jobs/:jobId` shows the saved score, confidence, and the outcome for each
  demand. The question mark next to the score links to the calculation guide.
  Each card labels the posting’s **Requirement** separately from the
  **Assessment**, which shows its outcome, support credit, and rationale.
  Open **Evidence and assessment details** to see the evidence excerpts and
  recorded source identities for that card. **Assessment source versions**
  shows the version used for the score.
  Resume coverage must separately match the requirement recorded when that
  resume was generated. If that source identity is unavailable or changed,
  coverage is marked **not recorded** while the accepted resume remains available.
- `/evidence-map` works in the opposite direction: it shows where a profile
  achievement or skill was used by requirement-fit and generated materials.
- `/settings` owns scoring and target guidance. Guidance influences subsequent
  scoring work but is not candidate evidence.
- `/settings/models` selects employer-analysis perspectives. Their execution,
  failure, and fallback behavior belongs to
  [Discovery](discovery.md#employer-analysis-perspectives).
- `/discovery` owns the minimum-fit eligibility threshold. Changing that
  threshold can make persisted scores eligible or ineligible for materials; it
  does not rewrite the score or call the scoring model again.

From the Job Detail workspace you can record a corrected score with a rationale
or ask for an explicit re-score against the current policy. The Jobs toolbar also
offers bounded current-policy maintenance for selected or outdated scores.
A correction and a re-score are different: correction records your reviewed
decision; re-score runs the current scoring pipeline and creates a new model-
derived version.
Manual corrections carry the existing requirement evidence forward to the new
score version, preserving its original profile and employer-analysis provenance.
They do not reassess that evidence. Post-edit preparation for a previously
scored job that needs updated qualification asks for **Update affected matches**
first; it cannot bypass the manual boundary by silently refreshing from a
tailoring request. Existing
accepted resumes remain available, and opening their editor does not start a
score refresh.
Resetting stale scores prepares their stages for another run; it does not run
scoring. The suggested `jobctrl score --rescore` command starts the scoring
queue for eligible enriched jobs, including jobs with existing scores; it is not
limited to the selected reset jobs. It uses the normal provider and budget checks.
If employer analysis changes after the last assessment, Job Detail labels the
requirement fit outdated and offers a per-job re-score. The earlier score and
accepted materials stay available while the new assessment runs. Jobs with an
analysis but no saved requirement assessment are labeled not assessed instead.


The ideal-candidate narrative describes the candidate's capabilities and the
role's needs directly. Explanations of expert agreement or how the profile was
determined belong in the analysis audit metadata. Generation rejects such
process commentary and re-asks before accepting a new record. Old analyses
remain readable; a supported analysis refresh replaces invalid prose only after
its replacement passes validation, preserving the previous generation on failure.

Low confidence means the evidence needs review, not that the fit is necessarily
low. A high score with evidence you cannot personally support is likewise a
reason to correct or investigate it.

### Scoring priorities {#runtime-setting-scoring-priorities}

**Settings → General → Scoring guidance → Scoring priorities** adds user
guidance describing what strong-fit jobs should demonstrate. It is consumed by
newly started scoring work. It is policy input, not candidate evidence, and it
does not rewrite historical score versions.

### Target role guidance {#runtime-setting-target-role-guidance}

**Target role guidance** adds role or company preferences to newly started
scoring work. It supplements the target-search titles owned by Discovery; it
does not add, remove, or rename those search targets.

A profile change records pending work without starting preparation. Use
**Update affected matches** after saving the changes you want included. The
action reviews the saved requirement catalog, updates only affected person
assessments and recomputes scores for the selected jobs. New evidence is also
considered for requirements previously missing support. A wording proposal
requires your explicit approval and does not lower your factual fit score.

The action displays its work limits, progress and cancellation control. Edits
made while it is queued or running remain pending for another deliberate update.
It does not restart itself when it saves results or when you approve wording.
Previously accepted records remain available on failure. If factual updates
completed but wording preparation did not, the result reports that boundary.

## Source Of Truth And Ownership

- **The posting snapshot owns employer claims.** Analysis evidence spans must
  match the captured posting text after formatting-only normalization. A model
  paraphrase is not source evidence.
- **The Candidate Profile owns candidate claims.** Scoring receives an immutable
  profile snapshot; neither analysis nor scoring can add experience or skills.
- **Requirements owns typed posting demands.** It records reusable
  Skills/Professional Experience meanings, job-local Education, language and credential demands,
  occurrences and generation identity. Discovery supplies separate role and
  employer analysis; [its perspectives](discovery.md#employer-analysis-perspectives)
  do not create source importance weights or candidate facts.
- **Scoring owns the decision record.** Versioned `job_scores` rows hold the
  resolved score, criteria snapshot, requirement-fit evidence, and non-sensitive
  trace. `scoring_policies` owns rubric/policy versions and calibration anchors;
  stale markers record when an older score awaits deliberate adoption of a
  newer policy.
- **Resumes owns document composition.** It consumes current recorded canonical
  coverage for approved achievement wording. Direct Education, language and credential demands
  do not enter wording generation, and current section-backed support creates
  no achievement-wording gap. Other baseline sections remain intact.
- **Operations owns display projections.** Jobs reads expose persisted analysis
  and score evidence. They do not call a model or recompute a score on request.
- **Explicit feedback remains history until an owning policy says otherwise.**
  Score corrections and their anchors are auditable inputs, but Apply candidate
  acquisition does not apply a second feedback-based rank adjustment or let an
  unaccepted learning recommendation reorder jobs.

The model may extract structured evidence and propose fit. The final persisted
decision is resolved through the versioned scoring policy, so a raw model
opinion is not the sole authority. Scores are for a job seeker ranking jobs,
not for an employer ranking people.

## Lifecycle

1. **Start with an enriched posting.** Scoring only consumes the usable job
   record and its captured content.
2. **Order work.** A bounded scoring pool uses recency and stable IDs. Vocabulary
   overlap does not decide which jobs are scored.
3. **Consume accepted typed demands.** Requirements supplies reusable meanings,
   job-local demands and exact posting evidence. Fit does not create a parallel
   interpretation of the posting.
4. **Resolve fit.** The scorer combines that analysis, the profile snapshot,
   user guidance, and current policy into structured fit evidence and a policy-
   resolved score.
5. **Persist and project.** The score version, criteria, trace, requirement-fit
   rows, analysis generation, and events are saved before Jobs and Evidence
   projections expose them.
6. **Correct or evolve deliberately.** A user correction creates a new score
   version and a calibration anchor. A new scoring policy can mark comparable
   older scores stale, but it does not silently replace them; an explicit
   re-score adopts the current policy. Resetting stale work keeps the saved
   score visible and marked stale until a matching replacement is committed.
   Failed or canceled work, or reuse of the saved score, does not clear the
   warning. A later policy change remains visible if an older assessment finishes.
   Reset leaves queued or running scoring alone. Wait for it to finish, then
   retry the reset if the score is still stale; an already-pending score is
   ready for scoring. Reset only targets active jobs: hidden, deleted, or
   inactive postings retain their saved scores and warnings. Unhide or restore
   a job, or wait until the posting is active again, before retrying its reset.
   A manual correction also retains any existing warning.
7. **Review profile edits on request.** Saving your profile does not update scores
   or regenerate materials. **Update affected matches** uses one impact decision
   across the requirement catalog when saved factual inputs changed. Shared
   requirements are not reassessed separately for every job. Current decisions
   and approved-wording bindings are reused; actual expression gaps are grouped
   by achievement for reviewable wording preparation. A failed or stale operation
   retains accepted records and reports the remaining work. Initial assessment
   of a newly captured job remains part of its explicitly started preparation.

## Implementation And API Pointers

| Layer | Pointer |
| --- | --- |
| User workflow | [Daily Workflow → Review Jobs](normal-flows.md) and [Discovery → Employer Analysis Perspectives](discovery.md#employer-analysis-perspectives). |
| HTTP contract | Jobs list/detail reads, `GET /v1/scoring/keywords`, `POST /v1/jobs/:key/score-correction`, per-job current-policy re-score, and bulk/stale-score actions; see [Jobs & Materials API](../api/jobs-and-materials.md#jobs-and-evidence) and the [complete lifecycle contract](../api/complete-contract.md#jobs-read-model-and-lifecycle). |
| Worker implementation | `workers/automation/src/jobctrl/features/fit/` owns qualification, coverage and manual refresh. `features/requirements/` owns qualified meanings and occurrences; `features/profile/` owns facts and wording approval. |
| Product components | `apps/web/src/contexts/scoring/`, `apps/web/src/contexts/materials/components/EmployerAnalysisPanel.tsx`, and the Jobs detail/triage views. |
| Deep architecture | [Scoring](../architecture/scoring.md), [Materials → Canonical Employer Analysis](../architecture/materials.md#canonical-employer-analysis), and [Stage Walkthrough → Score](../architecture/pipeline/stages.md#score). |


## Semantic Determination Authority

Scoring work limits use recency and stable IDs. The model supplies source-bound
verdicts for exact canonical or job-local demand IDs, using only the permitted
Profile sections. Code validates structure and calculates weighted coverage, score bounds and bands. No prose reclassification or lexical retrieval decides
support, degree equivalence, language proficiency or eligibility.

See [the decision](../decisions.md#_2026-10-07-semantic-judgments-are-llm-determinations) for caching, provenance and failure contracts.

## Optional company context

[Company briefings](company-briefings.md) add separately dated public context beside Role Analysis. They are explicitly configured and refreshed, shared across confirmed company/job links, and do not change fit scores or posting requirements.

## Selected-job demand and learning milestones

Open **Selected-job demand and learning milestones** on `/evidence-map`. Name a
cohort, choose its selection date, select up to 30 saved jobs and optionally
record aspirations. **Review selected cohort** makes no model call. It shows
unique selected identities, descriptions available for analysis, missing
descriptions, exact duplicate application-identity groups (shared URL and identical posting content) and usable confirmed
achievement sources. Repeated selections and shared recorded application URLs plus exact title/employer/description content
count once; duplicates with different identities may remain. The selection date
labels your cohort, not the publication dates of its postings.

**Compare reviewed postings** sends the reviewed descriptions and unique,
confirmed, supported/verified achievement evidence to the configured model in
the Profile accounting lane. The saved comparison identifies its profile
version, source snapshots, verbatim posting and achievement citations,
provider/model, prompt/schema versions and determination fingerprint. Counts
refer only to distinct analyzed postings in this cohort. Missing evidence means
no confirmed support was found in these sources; it does not establish inability
or a market-wide skills statistic. Declared skills and aspirations cannot serve
as confirmed evidence.

Choose each proposed learning or evidence-building milestone explicitly. Its
origin retains the exact cohort revision, comparison, citations, completion
criterion and selection time. Save progress and a completion-evidence statement
or artifact reference; completion requires a nonempty statement. Status changes
retain a revision history. These statements remain user-attested activity, never
a readiness score or an automatic skill, Profile, fit, materials or Apply update.
Confirm any new achievement through the existing Candidate Profile review flow.

Profile/posting changes mark historical comparisons for review. Refreshing a
cohort can change its selected jobs and aspirations; previously chosen milestones
retain their original sources and show that the cohort changed. A failed
refresh or stale revision preserves the last accepted comparison and your draft.
The interface shows up to 20 recent cohorts, 100 milestones and 50 recent
activity revisions per milestone; older records remain in local storage.
The browser-only demo explains that this capability requires a local workspace.
