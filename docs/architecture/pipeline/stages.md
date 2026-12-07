# Feature Work and Stages

These responsibilities describe the accepted target and retained product
capabilities while implementation is in progress. State names and individual
routes must be checked against the integrated feature adapters before treating
them as a delivered wire contract.

## Discovery

Discovery owns optional source search, schedules, source policy, ingestion and
recovery. Jobs owns identity, manual capture and posting/source snapshots. A
job must remain usable without Discovery or Companies. New admissions and
source checkpoints must respect run ownership, limits, cancellation, retry and
provenance; a duplicate retry must not invent a second job.

In the complete application, `discovery.search` drives the Preparation search
recipe. As each complete posting arrives from any board, Requirements reads
its title, description and the role terms used in the search. The
extraction call returns a cited relevance verdict. For a relevant role the same
response supplies its requirements. A confirmed mismatch frees its place in
the active search and skips catalog matching, Fit and résumé preparation.
Separate searches retain their own verdicts. A subscribed assessment can follow
a newly verified representative when its exact title and full description match
the posting checked for that search. The successor remains bound to that source
and the recorded role decision through delivery. A later source change requires
a new role check. The acquisition can finish while scoring and résumé preparation
continue.
Earlier frozen cohort runs consolidate
their catalog before Fit. Pending Fit inputs
then pin each job's final requirement and posting versions. Only accepted
normalization operations from this same cohort may advance its earlier
requirement checkpoint; unrelated source changes remain conflicts. Replays keep
those pins, stable stage identities and terminal failures. After every Fit stage,
a final check confirms the exact posting and current Fit score before reporting
assessment success. A catalog revision that preserves the score’s validity
keeps the success recorded. A source change that invalidates the assessment
produces an explicit partial outcome and preserves the accepted score.
The frozen cohort contains only newly committed job IDs; it never scans
unrelated pending jobs or automatically reassesses prior scores. A search
admitted with draft preparation in tailored mode adds a wording checkpoint
between factual Fit and composition. It requires a complete current Fit and the
admitted minimum score, then reuses job-scoped Fit coverage against the exact
accepted qualification and Requirements inputs. Profile owns authoring and
approval. Pending proposals do not delay composition from approved wording.
Changes to the admitted score, posting or evidence bindings during wording
preparation fence further authoring and proposal publication. A coverage refusal retains Fit and lets a
retry start at the unfinished wording
checkpoint. Baseline drafts skip wording. Assessment-only search and the explicit
`assess` recipe end at factual Fit.
New preparation actions that refresh Requirements pin the same complete,
compact catalog request as standalone refresh. Already admitted actions keep
their original request format across recovery.
Standalone Discovery retains its acquisition-only action and reports that
preparation is unavailable. Source and assessment failures remain separate
recorded outcomes; failed replacement work preserves accepted feature artifacts.
All-source failure after accepted new jobs does not abandon their initial
assessment: Preparation consumes the exact committed acquisition outcome and
reports composite partial status while retaining failed acquisition authority.
Terminal failed/blocked job stages are immutable on same-run worker replay;
explicit retries get a new admitted identity. An independent search retry
carries forward completed stages and derives current inputs and new operation
IDs for unfinished stages. The original acquisition remains the authority for
exact LinkedIn detail reuse and retry throttle observations. It refuses
admission while an earlier provider
call has an unresolved outcome. Action finalization seals
interrupted preparation state transactionally without touching model accounting.

## Detail Enrichment

Job capture and refresh retain the selected posting snapshot, source identity,
application URL, provenance and uncertainty. Fetching or interpreting untrusted
content does not confer permission to take an external action. Requirements
owns qualified source-bound requirement meanings and occurrences derived from
that snapshot.
The `requirements-v2` path first uses a source-bound English-language gate;
non-English postings are skipped before extraction and Fit, without translation
or a zero score. The reusable catalog contains Skills/Professional Experience;
Education/Languages remain direct job-local demands.

## Score

Fit owns person qualification, evidence support, eligibility, scores and user
corrections. It references recorded Profile and Requirements versions. A
requirement not represented in approved resume wording can be reported as a
document gap, but cannot lower the person's factual qualification. Failed or
stale evaluation preserves the previous accepted record and reports its state.
Fit qualifies each distinct typed demand against its permitted Profile sources.
`requirement-fit-v5-weighted` gives full weight to mandatory and unlabelled
demands, reduces the weight of explicit preferences and records the range from
unknown evidence. Search compares the effective score with its inclusive cutoff. Current section-backed support creates no achievement
expression gap. See [scoring](../scoring.md) for evidence and arithmetic.

## Tailor

Resumes retains all baseline sections and roles, including Language / Proficiency.
Full baseline includes every achievement. Tailored composition uses the job's
Fit evidence and approved wording relations to select relevant achievements.
Requirements with competing examples or missing evidence links share one source-bound selection request. The PDF uses
the chosen achievements' exact approved wording in Profile order.
The user can separately request one advisory coherence review of a tailored
document. Baseline-copy/off mode makes zero resume model calls. The
[tailoring contract](../tailoring.md) records the detailed boundaries.

## Rendering and export

Resumes owns editing, source-bound acceptance, rendering, PDFs and locale exports.
Exports must derive from the accepted source/version and remain retrievable
through owned artifact metadata. A failed refresh, render or export cannot
destroy the last accepted artifact.

## Apply

Applications owns screening answers, exact-payload approval, assisted
execution and outcomes. Resume content and acceptance remain owned by Resumes.
Approval becomes stale when a bound input changes. Before an owned external
effect, enforce current authority and persist intent; if the result is
ambiguous, park it for verification rather than retrying into a duplicate.
Untrusted page content and the model reading it do not own final browser-submit
authority. See [apply containment](../../developer/security.md#apply-path-containment).

## Contact Research (Supervised, Off-Pipeline)

Contacts owns contact facts, provenance, import and research. Outreach owns
reviewed drafts, threads, sends/receipts and follow-up controls. Research and
generation do not authorize a message; stale approval or changed inputs must
block a send. QA uses controlled external providers and sends no real message.

## Other retained work

Companies owns optional briefings; Interviews owns preparation and independent
notes; Learning owns plans and milestones without converting activity into
capability; Digest owns summaries and acknowledgements. Compensation and Offers
separately own market evidence and actual offer decisions. Feature-specific
work may run durably without being forced through a job preparation stage.
