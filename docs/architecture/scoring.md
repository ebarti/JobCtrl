# Person Fit and Scoring Policy

Fit assesses the person against qualified job requirements. Requirements owns
the meanings and occurrences, Profile owns facts and evidence, and Resumes
owns document choice. This page describes the Python source contract. The
[journey ledger](../developer/qa/python-journeys.md) records observed integration
evidence; source behavior does not establish an installed release or
real-provider judgment quality.

Fit treats certifications and licenses as direct job-local demands. Only a
saved structured credential source can support that demand, and a positive
match binds one record by its source ID and revision. Credential support uses
the section evidence route and creates no achievement wording work.

## Typed requirements and permitted evidence

The current source contract is `requirements-v2`. Requirements separates five
categories before Fit or wording work.

| Category | Identity and reuse | Permitted factual evidence |
| --- | --- | --- |
| Skills | Reusable canonical catalog meaning | Structured Profile Skills, factual roles and achievements |
| Professional Experience | Reusable canonical catalog meaning | Factual roles and achievements |
| Education | Direct job-local demand with exact posting revision | Structured Education records; professional experience only for an explicitly offered equivalent-experience alternative |
| Languages | Direct job-local demand with exact posting revision | Structured Language / Proficiency records only |
| Certifications and licenses | Direct job-local demand with exact posting revision | One directly supporting saved credential record |

The model determines support, degree equivalence and proficiency from permitted
sources. Code validates evidence categories, IDs, revisions and exact citations.
An education alternative records the experience route without asserting a
degree. General skills, an achievement, prose in an attachment or a language
named in a Skills group cannot prove language proficiency. Personal traits,
working arrangements and inferred tenure remain outside person fit. A
source-stated experience threshold is part of the relevant evidence standard.

New ordinary refreshes classify language and extract typed criteria in one call
over the exact accepted complete posting. A non-English result skips assessment.
An unclear language result records the unanswered classification. For English
postings, the extraction binds employer priority, material alternatives and
qualification conditions to selected verbatim passages. Each distinct criterion
can cite several passages.

## Requirements catalog matching

New ordinary refreshes use `requirements-qualified-catalog-v1`. A versioned
catalog definition describes the full candidate evidence standard. Each job
owns its priority, extraction interpretation, source revision and quoted
passages. Direct Education, Languages and credentials retain their job-local
identity. A reusable Skills or Professional Experience standard can be shared
across postings with different priorities.

The matcher first checks accepted mappings of the complete extracted standards.
It validates their canonical heads and revisions before reuse. An identical
posting at another vacancy can bind its own source to the same extraction and
matching receipts. For each missing standard, semantic retrieval proposes current
catalog candidates. One source-bound determination checks those candidates and
the incoming batch. A proposed new standard or uncertain link requires a
complete catalog comparison when the shortlist omitted any current definition.
The full comparison supplies each versioned candidate once. A missing or
incomplete index selects the complete catalog. A positive link must name a
supplied current definition. Posting-local standards preserve clear criteria
whose catalog equivalence remains uncertain. An unclear employer criterion
carries its own reason and evidence in the unresolved list.

Independent comparisons can proceed concurrently. Matching reservations bind
each input in a batch to its provider receipt. Publication rechecks the
destination posting, expected snapshot revision and competing catalog heads.
When a peer adds or revises a definition, only the affected proposed creations
compare the newly offered heads. The incremental verdict retains the original
complete-catalog receipt. Continued catalog churn keeps those criteria job-local.
When a selected target is incompatible, a scoped repair asks about just the
affected criteria. A second invalid selection retains the posting-local standard
and both receipts. Fit uses the job's source-bound qualifications in either case. The previous accepted job snapshot remains
available after a refused or stale refresh. Reads perform no inference.

**Historical transports and manual repair.** Previously admitted operations
retain their original extraction and catalog versions. The partition transports
compared the full retained catalog, grouped broader capabilities separately from
each job's normalized demand, and recorded the complete partition and citation
bindings. Historical accepted definitions, scores and source revisions remain
available under those IDs. Newly admitted manual consolidations receive the
versioned qualification fields. A group that contains a qualified standard must
preserve its conditions, alternatives and equivalent-experience route, and use
the same complete definition for every job demand. An incompatible partition
leaves the accepted catalog and job snapshots intact. New mapping entries require a current
qualified match. See the [Requirements feature reference](../../workers/automation/src/jobctrl/features/requirements/README.md).

Manual Fit work captures Requirements' public `catalog_snapshot(connection)`
inside its source-read transaction. The snapshot contains the complete sorted
canonical ID/revision inventory, categories, names, definitions, catalog epoch
and semantic fingerprint. Its publication transaction calls the public
`assert_current_catalog(snapshot, connection)` guard; any catalog change refuses
the captured operation instead of expanding its work. Fit never reads
Requirements' private tables to assemble or validate that inventory.

## Inputs and semantic authority

Fit first resolves accepted person qualifications for the complete job
requirement set, including direct Education and Languages demands. Reuse of
catalog qualification is keyed by Profile ID, canonical capability ID/revision,
the normalized job-demand fingerprint, permitted factual sources and the
qualification semantic/prompt version. The canonical capability definition alone
cannot substitute for the demand being assessed. Identical current demands can
reuse accepted authority across jobs; genuinely different demands cannot reuse
one another's assessment. Changing only model selection does not manufacture
new authority. If every qualification is current, this stage makes zero model
calls. A job with no prior score may resolve its fixed requirement set during
explicitly authorized initial preparation, including new current authority where
older shared qualifications predate saved changes. Publication compares the
captured current-source and historical heads, rechecks that the job has no
score and preserves history; it rewrites no other
job's score. Updating qualification for a previously scored job after saved-input
changes still requires explicit manual refresh. Saves start neither operation.

Normalization's separately versioned response transport does not itself change
capability/demand semantics or these qualification pins. Required member and
occurrence slots record explicit root/same-as/unresolved choices for every input.
Raw slot authority, the grouping derived from recorded identity joins and exact
source-reference quote display keep distinct versioned bindings and fingerprints.
A projection cannot replace the model's recorded decision or resolve uncertainty.

The entire missing set across all requirement categories enters one
`fit.qualification-batch` request in the scoring lane, with the complete factual inventory supplied once and a distinct
source for each exact capability/demand binding. There is no per-requirement call
loop, chunking, truncation or lexical fallback. The response must partition the
exact requested IDs, revisions and demand fingerprints once each. Each row must cite its own
requirement; no requirement can prove a candidate fact or substitute for another
row's meaning. For a single job, Fit verifies the immutable gateway receipt
and complete requirement partition before validating each row's evidence. If
the only validation failures are non-verbatim quotations, verified siblings
can publish in one transaction under the original source and assessment-head
checks. Rejected rows keep their original receipt for inspection. Publishing a
new job score still requires a validated assessment for every resolved
requirement. A later admitted retry uses the current accepted rows and requests
only the missing ones. During Search, Fit also isolates rows with an invalid
evidence category or an offered achievement missing its own factual citation
after verifying the complete batch and its receipt. A durable checkpoint records
the first receipt and refused rows in the same transaction as the valid sibling
rows. Search can make one fresh scoring-lane request for the remaining refused
rows, with their permission scopes, the prior receipt and validation codes, and
the union of permitted candidate facts. When an achievement citation is missing,
the request also lists the allowed source positions linked to each offered
achievement. Every selected achievement still needs its own citation in the
same row. A worker restart retains the recovery scope and paid-call identity.
Fixed-cohort and manual affected-match
refreshes keep their whole-batch publication contracts.
New qualification requests use bounded one-based positions for citations in
the complete source inventory. The same source order governs direct citations
and cohort whole-source or line references. This wire has passed native
Codex validation for source inventories whose literal citation schemas were
rejected. The response schema offers the exact saved achievement IDs. If those
IDs exceed the schema budget, they also use positions in the ordered achievement
list. Receipts retain the raw response and fingerprints of the mappings back to
canonical sources and achievements. Every selected achievement still needs its
own cited evidence, and Fit validates each demand's exact source, allowed
evidence and verbatim quotations. Previously admitted operations retain their
original request schema and custody, including the earlier literal citation wire.
Standalone durable `fit.assess` records its qualification response schema at
admission. Earlier unpinned actions with a gateway receipt recover the original
schema only from the exact digest for that action's receipt owner. A mismatch
refuses recovery before another call. Operations that already published their
score return the retained result through the existing action and Fit receipts.
Direct demands also bind their job-local identities, exact posting source and
revision. They cannot reuse another job's qualification or gain reusable catalog
identity from similar fields.

The `fit-permission-scopes-v1` context transport shares only identical ordered
permission-ID lists. Each row references a defined scope; inverse expansion must
reproduce its canonical context exactly, with every factual source, category and
alternative retained. Opaque provenance records the transport version,
context/source/scope hashes and counts. The encoded-context hash excludes its own
binding. This version changes model request identity, while the v4 qualification
prompt policy, source fingerprints, output schema and currentness checks remain
unchanged. Accepted v4 authority stays reusable without a refresh.

Each accepted row keeps its own assessment identity and canonical revision.
Its demand fingerprint and qualification policy remain explicit. All lookup,
head, replay and publication guards use that same demand binding; adding a hash
only to the initial cache lookup would not establish safe reuse.
Rows share the batch determination/receipt ID and
`provenance.accepted_result_fingerprint` for the complete raw result;
`provenance.qualification_result_fingerprint` separately identifies the exact
row. Publication rechecks sources, accepted heads and cancellation. The score's
existing final guards remain separate. Invalid, stale, refused or cancelled
work preserves accepted assessments and scores. Batching does not change the
configured provider/model/effort policy.

Person qualification is separate from Fit's recorded requirement-to-approved-
wording coverage relations. An unexpressed or unapproved wording is a document
gap and does not reduce factual fit. Profile alone owns the words and approval;
Resumes consumes the recorded coverage for composition.
A current match backed by Profile Skills, Education or Languages is not an
achievement-wording gap. Reuse existing approved expression. New achievement
wording requires an actual unsupported expression need and factual achievement
support; stylistic variation alone cannot authorize a rewrite.

## Requirements Library And User Intent

The independent library composes Requirements' current canonical Skills and
Professional Experience meanings, Profile's immutable achievement/wording snapshots and Fit's recorded assessments
and exact coverage. It groups by achievement identity and shows original posting
occurrences separately. Missing or stale relationships remain explicit.
One capability can have several source-established demands. The library exposes
their assessments separately. **Profile match** reports assessment currentness
before outcomes: Not assessed, Needs update for earlier-only assessments, or
Partially assessed for mixed currentness. When all demands have current
assessments, it reports the shared outcome or **Varies by job** for different
outcomes, without choosing the strongest/latest assessment. Demand count is
separate context. Recorded achievement relationships include retained historical
records, with earlier-only contributions marked for review; they grant no current
support or approval. A missing or stale demand remains visible. Exact
wording coverage binds its demand and assessment, not merely their shared model
batch receipt. A common maintained variant may retain multiple demand bindings;
uncovered demands stay explicit gaps without automatic editorial alternatives.

Fit also owns revisioned manual associations between a requirement, achievement
and optional exact wording. They retain their original meaning/source/wording
pins and `origin: user`, `assessment_status: unassessed`. Remove/restore retains
history and staleness. These records never become qualification, coverage,
approval or a score and never dispatch a refresh. A stale binding is not repaired
by matching labels or text. Readers join recorded IDs through the public
[library/association API](../api/jobs-and-materials.md#requirements-library-and-associations).

The 11 November owner correction keeps one maintained current wording for an
achievement serving one requirement. Proposed revisions and historical wording
are separate from current maintained assignments. Additional maintained wording
requires distinct coverage that cannot reuse/consolidate existing wording;
canonical requirement names provide its label. Only recorded source-bound
coverage authority can establish that distinction. Manual intended-requirement
metadata and exact wording approval do not manufacture it. See the
[decision](../decisions.md#_2026-11-11-requirement-led-current-wording-and-proposed-revisions)
and [redesign acceptance](../plans/2026-11-11-original-app-redesign.md).

## Profile Edits And Explicit Refresh

Saving Profile facts, sources, wording, approvals or requirement definitions
does not schedule assessment, authoring or resume regeneration. The manual
`fit.refresh` action uses the last saved inputs. A read-only pending summary
supplies the expected input fingerprint; the action refuses if those reviewed
inputs change while it is queued. Before a Profile exists, that passive read
returns `readiness: profile_required` without a fingerprint or currentness
claim. Jobs remain usable, and refreshing matches requires saving a Profile.
It freezes the complete catalog, factual and
approved-wording inventories, guidance, prior assessments, selected scored jobs
and operation limits. Pending proposal bookkeeping is separate from the
approved inventory, so the operation does not invalidate itself.
The frozen inputs and checkpoints also include the selected jobs' direct
Education and Languages demands. They remain job-local throughout impact,
qualification, score publication and recovery.

When factual qualification needs review, the complete frozen inventory first
retains exact current qualifications and records enforced mandatory reassessments.
One source-bound `fit.catalog-impact` determination partitions only the unresolved
changed-fact items. It sees all current facts and each included prior assessment's
own before-sources; exact current rows are not retransmitted. Newly added evidence
can support requirements previously missing or unlinked. Missing exact dependencies
require reassessment; literal unchanged dependencies alone cannot prove that new
evidence is irrelevant. The original model-subset result and receipt remain
distinct from the composed complete partition and its structural authority/hash.
There are no per-requirement impact calls. The affected set without completed qualification
checkpoints receives one complete qualification batch. Exact-current rows retain
their existing assessment unchanged and acquire no new impact receipt. Only a
source-changed row judged unchanged by the model retains its original semantic
judgment with the impact receipt and explicit current-source revalidation lineage.
The complete batch map is checkpointed before its
individual requirement checkpoints. One batch consumes one model-call
reservation; affected-item and deadline limits remain unchanged. Batching
cannot expand the admitted operation or grant a new allowance on retry.

Fresh operations freeze independent impact-scope and qualification-transport wire
pins. Pre-pin operations keep the original full impact request. Qualification
call-only recovery reconstructs both exact historical inline and shared-scope
argument keys from frozen inputs and requires one retained match. A completed call
replays its raw result; an unsettled, foreign or conflicting call refuses without
new work. No missing binding is guessed, no call counter resets, and recovered
inline authority receives no fabricated scope provenance. Existing batch
checkpoints and qualification/currentness versions remain compatible.

Candidates publish atomically after checking Profile, guidance, the complete
catalog, selected job/posting snapshots and prior assessment/score heads.
Concurrent input changes refuse the captured operation instead of widening it.
One active admission per profile includes queued work. Durable call reservations,
completed checkpoints, item counts and a deadline survive worker retries; an
external call with an uncertain result does not silently receive a fresh budget.
Cancellation also seals the feature receipt through the application lifecycle.
Lane and workspace spend admission remains in the model gateway; these work
limits do not guarantee a hard external monetary charge ceiling.

Coverage directly reuses exact current maintained assignments. An absent mapping,
explicit approved revision or consolidation need still requires bounded grouped
selection during admitted work, even if historical coverage relations exist for
every requirement. The group joins supported retained catalog bindings with the
affected subset; it cannot drop an already served requirement merely because
that requirement was outside the new affected subset.

One source-bound group decision can reuse approved text for the group, choose
separate exact relations with cited distinct-coverage rationale, propose new
wording or propose consolidation. Consolidation names at least two explicit
existing replacements and preserves the full group until exact approval,
positive coverage and atomic activation are recorded. Approval alone changes no
Fit assignment. A new proposal never approves itself or triggers another refresh.
If expression preparation fails after factual publication, the operation reports
that partial boundary explicitly; the factual result remains independent of
wording. User corrections retain history and exact source/revision authority.

Manual refresh also freezes maintained assignment heads and their fingerprint
at admission. Its own accepted writes advance that captured fingerprint;
unrelated concurrent edits refuse rather than silently widening the operation.
An unchanged choice revalidated through a recorded literal ancestor can be
repinned without another grouped semantic call. Such structural reuse does not
infer equivalent meaning from new text.

## Deterministic Score Resolution

Fit publishes `requirement-fit-v5-weighted`. The score binds the ordered set of
distinct qualified requirements, their posting-specific priorities, unresolved
items and the accepted assessment IDs. Citation IDs and extraction revisions
remain in each posting’s evidence. Publication rechecks the accepted requirement
snapshot, current Profile facts, assessment heads and expected score revision.

Let `C` count must-have and unspecified requirements, and `P` explicit
preferences, including unresolved items. Each full-weight requirement weighs 1.
Each preference weighs 0.5, reduced to `C / (2 × P)` when both groups exist
and preferences would exceed half of the full-weight total. When all items
are preferences their equal weights normalize across the whole score.

Matched evidence earns 1 of the item’s weight, transferable evidence 0.6,
and missing or blocked evidence 0. Unassessed evidence has null earned credit.
An expressly permitted alternative earns full credit when the factual judgment
confirms it satisfies the demand. Multiply each known credit by its weight,
divide their sum by the sum of known weights, then apply
`round_half_up(1 + 9 × weighted_coverage)`. No known weight produces a null
point estimate. The range assigns all unknown credits zero for the lower bound
and full credit for the upper bound. An unspecified priority always has weight 1.

`core_status` describes the full-weight group, including unlabelled demands.
The selection compares the effective displayed integer with the requester’s
inclusive cutoff. An override may waive the cutoff. Stale and unscored results
and recorded eligibility blockers hold preparation. The range explains possible
changes in evidence. It does not impose another cutoff. A current correction
retains the computed score and range and supplies the effective score. At
startup, current v4 judgments can be reweighted locally into a new revision.
Corrections remain effective only for the same requirements and judgment IDs.
Earlier computed scores and accepted materials remain available in history.

## Generation, history and rollout

`contract_version: requirements-v2` travels through snapshots, occurrences,
assessments, scores, operations, model identities, publication guards and
currentness checks. A missing version denotes legacy state. Existing SQL schema
strings stay byte-identical; the application checks their digest. Current
canonical IDs are namespaced, the active catalog starts empty, and current
readers do not promote legacy meanings because their fields look compatible.

Historical accepted rows, job revision ordering and accepted resume bytes remain
available. Older results require refresh for the changed contract and cannot
prove current ranking or composition readiness. Incompatible operation
resumption/replay is refused. A replacement moves accepted pointers only after
successful publication; failure, cancellation or stale inputs preserve the last
accepted state.

An operational rollout must stop old writers and back up the workspace before
new-generation writes. Rollback after such writes restores that backup; merely
installing an older binary is unsafe. This implementation work establishes no
live rollout. See the [typed-requirements plan](../plans/typed-requirements.md)
and [backup boundary](../user/data-and-safety.md#typed-requirements-upgrade).

## Corrections, policy and reads

A score correction records a new user-authoritative score version and rationale
while retaining the calculated score and underlying evidence. A qualification
correction is independently source- and revision-bound. Changing either must
not silently rewrite prior artifacts or acceptance decisions.

The adapter declares `GET /v1/jobs/{job_id}/fit`,
`/fit/history`, `/fit/coverage`, and explicit assessment/correction/coverage
commands, plus `/v1/fit/evidence-map`. Exact request fields live in
`features/fit/http.py`; route declarations alone do not prove an integrated
journey. Fit consumes public Profile and Requirements services and publishes
bounded IDs and revisions, not private evidence, in events.

The Fit grid, detail and attention reads share the accepted-score currentness
rule. Evidence is compared using the criteria recorded on the score. Demand
comparison first checks the accepted normalized job demands and direct criteria.
When consolidation changes the groups, Requirements compares the exact source
snapshot used by the score with the accepted snapshot. A regrouping that changes the
scored items or qualification bindings leaves the old score in history until
a replacement is calculated against the current groups. Preparation and
application work also checks the grouped qualifications and posting source.

## Selected-cohort comparison stays outside scoring

Selected job demand and Learning milestones are separate observations with their
own source and user action. A saved activity, aspiration or posting demand does
not establish a capability, raise readiness or modify person fit. See
[tailoring](tailoring.md) and [QA journeys](../developer/qa/python-journeys.md).
