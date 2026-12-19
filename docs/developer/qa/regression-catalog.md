# Regression catalog

This catalog names the invariants that a real product or operational proof must
establish. The recurring executable owner is the [Python E2E journey suite](python-journeys.md).
The [QA selector](../../local-reliability-qa.md) chooses proof by risk. Historical
unit, component, snapshot, Fastify/RPC and isolated fixture commands are retired.

## Risk families

| Boundary | Required invariant |
| --- | --- |
| Sources and approvals | Exact canonical IDs, source revisions, text/payload hashes and explicit user authority survive round trips; a stale save or approval cannot replace newer accepted work |
| Meaning and fit | Only source-bound model decisions or explicit user corrections determine meaning/support; factual person fit never falls because wording is missing |
| Requirements library lifecycle | Only accepted occurrences on existing nondeleted Jobs keep a reusable meaning active; shared/hidden Jobs retain it, soft delete hides it, and restore or an equivalent new Job recovers its identity without automatic inference. Reviewed permanent deletion removes only meanings with no retained Job occurrence and their owner-managed Fit links, preserving authored Profile facts/wording and independent audit receipts |
| Resume composition | Baseline copies retain every achievement. Verify two tailored jobs select different source-bound subsets, current approved wording, and complete role and section history. Check exact-source validation, fallback receipt reuse and preservation of the accepted file on failure. |
| Accepted artifacts | Failed model/render/publication/refresh/cancellation preserves the accepted pointer and exact bytes; a failed candidate stays separate |
| Durable work | Actual DBOS acceptance, committed state/events, cancellation and real worker replacement keep one run identity and recover honestly |
| Submission | Exact reviewed payload, final revalidation, durable at-most-once intent, trusted receipt or explicit uncertainty; restart/reset cannot duplicate the send |
| Credentials and privacy | Native values never enter settings/events/logs; mutation rollback and process custody preserve peer writes; real OS behavior needs real platform proof |
| Frontend state | One SSE connection, post-read invalidation, version-fenced local edits, correct optimistic rollback and retained focus/selection; actual responsive/accessibility inspection |
| Optional features | Omitted registrations leave independent core features usable; public immutable snapshots replace sibling private-table reads |
| Runtime and cutover | One Python authority across HTTP/CLI/workers; legacy state is refused unchanged; explicit full-Profile transfer, paired backup/update/rollback and owned process controls |

<a id="Auditability-Checks"></a>

## Auditability Checks

Before editing evidence, rationale, scoring, tailoring or approval behavior,
trace the reported UI claim through its recorded IDs to the canonical source.
Identify the owning feature and reproduce the failing invariant through the
actual public entrypoint. A renamed badge, hidden row or substituted rationale
does not prove a repair. Preserve the last accepted artifact on failed refresh.

For every semantic determination, inspect the actual prompt/source inventory,
provider/model/effort, lane/spend preflight and persisted receipt. Exercise
opposing valid choices for identical sources and failures for invalid schema,
unknown enums, forbidden fields, foreign IDs, non-verbatim quotes and stale
versions. An external test response is an explicit choice, never a lexical
matcher or a recorded replay corpus. Verify each retrieved catalog candidate
belongs to the current workspace and version. Check a missed existing definition,
an unavailable index and an entry added during comparison. A new definition
requires a full-current-catalog decision. For an exact reuse across two jobs,
check both sets of posting citations and count the model calls. Validate the
complete decision partition and exact catalog revisions before publication.
Oversize input, language uncertainty and provider refusal preserve accepted
state. A selected-job partial decision must account for each supplied slot and
bind every undetermined item to its own evidence. Verify that only resolved
demands enter qualification and all-undetermined Fit has a null score. Verify the range reflects unknown evidence and the current displayed score
qualifies at the exact requesting cutoff, even when the lower bound is below it.
Verify blocked eligibility survives an override.

The `requirements-v2` language gate is a source-bound model decision before
extraction. Non-English postings skip extraction/Fit without translation or a
zero score. The reusable catalog holds Skills/Professional Experience only;
Education/Languages are direct job-local demands. Require one missing-set
qualification batch across all categories and permitted evidence per category.
Education may use professional experience only for the posting's explicit
alternative and must record the route without claiming a degree. Language
proficiency uses structured Language / Proficiency sources only. Reject
cross-section evidence. In Search, verify one recovery request for the refused
rows, a narrower evidence inventory, unchanged accepted sibling receipt IDs,
and a complete score and PDF only after valid evidence is returned. Exercise an
offered achievement whose source is missing from its row's citations. The retry
must expose the exact linked citation positions and preserve the original receipt.
A second cross-section citation must leave the job unfinished with two model
receipts. Inspect original occurrence meaning/evidence alongside
its canonical binding. Verify mandatory and unlabelled requirements retain full weight. Check
a partial match, a gap among several full-weight items, a posting with only
preferences, and a posting where many preferences trigger the group cap.
Duplicates and alternatives cannot multiply points and an empty set has no score.

Mandatory capability consolidation covers the complete retained catalog, including
hidden and existing-existing members. Require exhaustive source-bound capability
and job-demand partitions, append-only alias/revision/snapshot authority, and no
partial publication on uncertainty or source/catalog races. Original demand is
effective assessment input, not only inspection metadata. Reuse/currentness binds
its normalized fingerprint and qualification policy as well as capability and
Profile versions. One job scores a capability once; different demands cannot
share authority just because names or canonical IDs match. Shared batch receipts
cannot cross-authorize demand-specific wording coverage. A maintained common
variant closes all its recorded positive bindings and cannot be overwritten by
cached selection authority omitting the maintained-head input. Retained alias
history must not become current qualification or approval. See the
[consolidation decision](../../decisions.md#capability-consolidation-and-source-demand).

Normalization response schemas require every supplied member and occurrence slot,
with independent terminal capability/demand groups and no group aliases. Exercise
opposing partitions, omitted/foreign inputs, forbidden alias shapes, unknown group
handles, used-but-null and unused-defined groups, and inconsistent job/capability
assignments through real public journeys. Preserve accepted artifacts on refusal.
Actual pinned v4 upgrades must retain exact historical authority and refuse old
durable replay before a fresh v5 determination. Provider-adapted schemas must keep
all required input keys and terminal definitions; structural binding cannot invent
meaning or choose representatives.

Citation-role proof includes a two-job complete-catalog request with accepted prior
demand definitions still supplied. A prior-definition citation in demand evidence
must fail before publication; the first job's accepted catalog/snapshot/receipt must
remain unchanged. A new explicit operation using original evidence and the same
exact reuse fingerprint must succeed, including valid cross-job demand bindings.
Check offered source enums in provider-adapted schemas, exact source/segment checks,
and an actual v5 predecessor upgrade with unchanged history and refused old replay.

Profile owns facts, attachments, confirmations, authored baseline and wording
approval. Requirements owns qualified meanings and source occurrences. Fit
owns factual support and exact approved-wording coverage relations. Resumes
joins these recorded identities and owns document acceptance. A requirement
cannot prove a candidate fact; a wording proposal cannot approve itself; a
learning milestone cannot prove capability. Unknowns and correction history
remain visible. Rejected/deferred proposals are deduplicated rather than
regenerated for every posting.

For Search draft preparation, hold the grouped wording call while reviewing a
rendered document whose achievements have one approved wording each. Check the
pending coverage label, canonical PDF bytes and explicit acceptance. After
coverage and worker replacement, verify the same revision, artifact and frozen
acceptance. Approve an individual alternative during a held check and verify
that the existing PDF stays exact unless current selection changes. Exercise a
separate Profile edit before attempting to accept the old draft.

For Search draft preparation, exercise a single job supported by two
achievements. Both grouped coverage requests and both Profile origins must
retain distinct receipts. Kill the worker during the second coverage call and
check that the first relation survives, Fit stays current and a selected retry
is refused while the second charge is unresolved. During an in-flight grouped
call, publish a peer job's supported demand for the same achievement. Once the
first call settles, stop the worker after the recheck receipt commits and
before publication. The replacement worker must cover both exact demand
bindings using that receipt and complete the draft with no new provider call.

Search rediscovery records source observations while preserving an accepted
full posting. The Fit grid, detail and attention count must agree on changes
to the scored evidence or accepted job demands. A catalog revision that changes
a scored binding makes the earlier score historical. A newer posting can await
analysis independently of the score, and new material preparation still requires
current Requirements. After regrouping the same source criteria, verify the
unchanged historical score and its original evidence, the Jobs warning count,
and zero new model calls on read. An explicit assessment qualifies the current
groups before publishing a replacement score.

Post-edit refresh of previously scored jobs requires explicit manual admission.
A job with no prior score may resolve only its fixed requirement set during
explicit first assessment even when older shared authority predates saved
changes. Require the no-prior-score fence, current-source and historical-head
comparisons, retained history and unchanged scores for every other job. Saves
and reads admit no work.
Require complete frozen-catalog accounting, per-row exact current reuse and
enforced mandatory reassessment before request construction. One source-bound
impact selection sees only unresolved changed-fact items, their own before
baselines and all current facts, including previously missing/unlinked support.
Resolved current rows are not retransmitted. Fixed authority and the original
model-subset receipt remain separately bound to the complete partition. Only
selected requirements require new qualification; unaffected receipts retain their
original semantic authority. Exercise a structurally oversized accepted catalog
with a small mandatory set without raising the gateway guard or truncating facts.
Real predecessor process pauses must prove completed and unsettled call-only
recovery for both impact and qualification wires, with unchanged counters and
no second provider call or fabricated scope provenance.
Exact current approved-wording bindings are direct reuse. Group actual wording
gaps by achievement and retain rejection/defer decisions across equivalent jobs.
Current section-backed matches are not achievement expression gaps. Require an
actual unsupported wording need and factual achievement support before a
proposal; existing approved expressions are reused without stylistic rewrites.
Saves, approval and the refresh's own writes never recursively admit work.
Race distinct action keys for the same profile, edits while queued/running,
catalog additions, cancellation and real worker replacement. Input snapshots,
scope and work counters survive retries; stale completion cannot silently widen
the task or consume a fresh allowance. Observe actual call counts and explicit
partial/refused results, not only the final score.

Race independent writers and mutate the posting/Profile during model inference.
A stale completion cannot publish over accepted current state. Retrying unchanged
inputs reuses current authority without another external model call. Committed
SSE must match canonical data and expose no private Profile/document/mail content.

A complete baseline composition retains all roles/achievements in authored order,
uses one exact approved wording per achievement and reports layout conflicts.
An unchanged input is deterministic. With a recorded selection, preparation renders the PDF
and permits explicit acceptance with zero model calls. Check that acceptance
records an unrequested review. Baseline-copy and its review endpoint also use
zero resume model calls. An explicitly requested advisory review can be
overridden for failed/findings/timeout while enforcing mechanical approval,
source and PDF integrity. Inspect the exact selected variant IDs, requirement
coverage manifest, rendered text and accepted file digest together.
Exercise Language / Proficiency editing through Profile and Plate and inspect
text/PDF/DOCX/locale export retention with both current and older four-section
templates. An empty default creates no factual revision or content deletion.

For the generation boundary, use predecessor and candidate public application
entrypoints in owned synthetic state. Stop old writers and back up first. Keep
SQL schema strings byte-identical, legacy accepted rows and job ordering
unchanged, and accepted resume bytes intact. The active catalog starts empty;
old fields cannot promote meanings or establish current ranking/composition
readiness. Incompatible operation resumption/replay is refused. A failed
refresh keeps accepted pointers. After new writes, rollback restores the
pre-upgrade backup with compatible workflow state. This proof does not establish
a live rollout.

## DBOS fault injection

Start and inspect real workflows through Python HTTP/CLI. Hold only an external
provider/model boundary. Cancel through the real API, kill the actual worker,
start a distinct PID and verify the original run's durable result plus subsequent
successful work. Preserve accepted state and original external authorization.
No process pause, fabricated heartbeat, direct workflow-row seed or assertion
retry counts as recovery. Exercise worker loss after committed intent and before
acknowledgement; unknown submission stays uncertain with one external attempt.

<a id="run-and-evidence"></a>
<a id="results-and-independent-completion"></a>
<a id="dense-html-resume-pagination-907"></a>

## Rendered documents and evidence

Run the real renderer and export endpoint. Inspect the PDF signature, actual
selectable text, every retained role/achievement, page geometry and page images.
Ensure no clipped/overlapping/blank content, orphaned continuation, missing fonts
or hidden baseline sections. Editing requires exact approval before acceptance;
stale editor saves retain local work. Repeat a failed Chromium launch and an
invalid advisory response after acceptance and compare the prior accepted bytes.
HTML, PDF, DOCX and text export readers must use the same accepted revision.
Locale generation/review/acceptance keeps exact source revision and independent
review status; failed refreshes preserve the previous accepted locale.

Keep synthetic screenshots, PDFs, per-page images, command/tool/candidate
identities and setup/total timings outside the repository. A model choice proves
wiring and authority, not language accuracy. Report real-provider and installed
proof separately. The complete observed result belongs in the run evidence,
not in a historical assertion count.

<a id="saved-posting-availability"></a>

## Acquisition, sources and retry

Manual capture and URL/source refresh preserve identity, source snapshots and
provenance. Race duplicate captures, source/checkpoint commits, catalog discovery
and cancellation. No rejected source or failed refresh may replace an accepted
posting or fabricate an observation. Optional automatic Discovery and Companies
must be removable while Jobs remains usable. Source policies and literal user
filters are respected; unsafe redirects and uncontrolled external URLs fail.
Company claims need explicit identity and exact selected public-source spans.

## Exact external effects

An application rehearsal previews the exact payload and accepted resume bytes.
Approval binds that payload and its sources. Changing inputs invalidates it before
intent or external work. An actual external receipt can confirm the recorded
intent; lost acknowledgement, malformed receipt or worker loss cannot. Refuse
reset/retry that could duplicate submission. A synthetic mail/ATS endpoint must
observe the actual request and exact attempt count. Manual outcome corrections
retain immutable facts and reasons in scoped history. Exercise reviewed void and
replacement for an ordinary outcome and a prep-linked reflection, stale and
foreign requests, competing successors, and receipt replay after restart and
a later correction. Verify that effective outcomes drive repeat prevention,
follow-ups, descriptive analytics and new mail anchors while independent
application receipts and existing evidence retain authority. Check committed
events for private text and duplicate correction IDs.
[Outcome correction recovery](../../../apps/web/e2e/journeys/outcome-corrections.spec.ts)
must refuse an absent or foreign database identity and a caller-supplied
tenant. Force a deferred constraint failure after writing the replacement.
Compare the original outcomes, corrections and receipts, restart, and
verify the event count. Reuse the same command after recovery. Keep an
independent confirmation with identical prose effective throughout.

Outreach creates reviewed drafts and clipboard/manual-send records. It has no
automatic sender. Contact/source changes fence generation, approval and copy;
failed generation preserves the last approved draft. Retry a manual-send log
with the same request ID after a lost response and record it once.

## Native credential storage and migration

The ordinary suite replaces only the external OS command with an owned process;
actual HTTP, validation, user-scoped mutation lock, canonical settings and event
writers remain real. Exercise absent/configured/inspection-unknown status,
concurrent mutation, rollback preserving a peer write, invalid/oversized inputs,
interrupted native helper custody, malformed receipts and stale process identity.
Never log values or use a real contributor credential store.

Native macOS/Windows/Linux store behavior, private file permissions and access
control lists need actual fresh-platform namespace proofs. Installed lifecycle
needs the compiled launcher, real owned scopes, an unrelated control, process
birth/boot identity, descendant cleanup, bounded refusal, restart, paired backups
and update/rollback/retention. No mocked process census or fabricated ownership
flag establishes these outcomes. Keep unverified cases visible before release.

## Retained optional outcomes

Contact provenance/import/corrections and research claims stay source-bound.
Interview prep, notes and session history persist through the actual API and UI.
Learning plans/milestones never promote confirmed evidence or fit. Digest
creation/acknowledgement cannot mutate source records. Compensation preserves
sources, dates, currencies, units and components; unknown values remain unknown.
Offer decisions/corrections preserve full history and stale-version drafts.
Demo storage, extension transport and installed CLI are real separate entrypoints
and require their own product proof; normal application browser tests do not
establish them automatically.


### Discovery provider and URL import

Verify automatic search against the installed JobStreaming SDK at an owned provider boundary. Upgrade a workspace with a previously enabled employer feed and show that historical jobs and board selections survive. For a concurrent URL import, bind the waiting receipt, final job identity and completion to the same request while the search assesses its own new jobs.
