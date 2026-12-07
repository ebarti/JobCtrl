# Reliability and QA

Choose the smallest real proof for the accepted outcome. The Python application
has one recurring E2E suite, started fresh for transformation #1428. Static
checks and builds remain. Unit, component, snapshot, isolated contract and
fixture-seeded internal API suites are retired. Independent review is optional
unless explicitly requested; an unavailable reviewer does not block execution.
Passing checks never substitute for a required product or operational result.

| Risk | Required proof |
| --- | --- |
| Prose, comments, formatting | Diff check and published documentation/link build when relevant |
| Internal tooling or architectural rule | Touched static checks and its real executable entry point |
| UI, CLI, API or durable behavior | Static checks plus the affected actual application journey and observed product state |
| Privacy, security, submission, stored data, cutover, release | Applicable E2E failure/concurrency proof and actual operational/platform proof; no unresolved critical failure |

A failed required runtime, missing browser or inaccessible native capability is
nonpassing. State exactly what was implemented, built, exercised and left
unverified. No unresolved Blocker/High may remain in the claimed scope.

## Commands and evidence

Run `corepack pnpm e2e` for the recurring suite. It builds the web application
once, starts real Python HTTP and worker processes with real PostgreSQL and DBOS, and
creates fresh owned workspaces. Focus with a normal Playwright filter, for
example `corepack pnpm e2e -- --grep 'approved baseline'`. There are zero test
retries. Hosted source CI runs the 100-posting Search and URL import capacity
journey in a dedicated job. It distributes the remaining individual journeys
across eighteen Playwright shards using `--fully-parallel`. Every job allows
two workers and has a 720-second suite deadline. The capacity job and all
shards must pass.
Set `JOBCTRL_E2E_PARENT_DIR` to an absolute, private local directory to keep
the synthetic database, evidence, and candidate snapshot there. Use a short
path on macOS so the PostgreSQL Unix socket fits within the OS limit.
The run reports build, journey and total elapsed time; the hosted job
also measures dependency preparation. See the exact scenario and coverage
ledger in [Python application journeys](developer/qa/python-journeys.md). For
hosted timing comparisons and release measurements, see
[Hosted CI and release timing](developer/qa/ci-performance.md).

For the PostgreSQL/DBOS candidate, qualify concurrent admissions, a crash on
each side of enqueue, lost acknowledgement, worker replacement, cancellation,
source cooldown and schedules through real entrypoints with controlled external
services. Verify the stable action identity and canonical state, not merely a
healthy process. Test the migration with an isolated snapshot, including row
counts/digests, file bindings, unresolved effects and rollback boundaries.
Each Playwright worker owns a private PostgreSQL cluster and each journey owns
its database. `JOBCTRL_POSTGRES_BIN_DIR` selects the PostgreSQL tools. Bounded
`postgres-*.log` files remain in the owned evidence directory after disposable
clusters are removed, including during timed-out runs. A configured
journey or historical result does not prove the candidate passed it.

Hosted Ubuntu CI uses bounded metadata probes to order its three existing
Ubuntu mirrors. When all three outcomes are known and at least one mirror is
usable, usable mirrors precede confirmed failures. The usual HTTPS-first
order breaks ties. If both HTTPS mirrors time out and Azure responds, Azure
gets first priority without changing the configured mirror set. An
indeterminate probe leaves the list as supplied by the runner.

Only when all three original probes report failure may CI add the fixed
Ubuntu-listed, operator-verified HTTPS fallback. A separate bounded GET to that
candidate must exit zero with HTTP 200. If any required original mirror URL is
absent, CI leaves the list byte-for-byte unchanged and reports the refused
update. The actual verified APT install must still succeed before the checks run.
Original mirrors, suites,
`Signed-By`, archive keys and signature/hash/freshness verification remain, as
do setup/test caps and required cases. HTTP reachability does not qualify archive
authenticity or package installation: actual APT verification/install and all
required test gates must pass. See the [transport recovery record](developer/qa/python-journeys.md#conditional-transport-recovery-after-1d79df1b)
for provenance and observed hosted limits.

Run the affected type, architecture, Python lint, native vet, packaging or docs
build as applicable. Invoke pnpm through Corepack and use the candidate's locked
Python environment. A direct test listing or type check is not an executed
journey. Verify the lockfiles remain unchanged after execution.

Retain exact candidate and tool versions, runner resources, command, timestamps,
results, setup/total timings and bounded synthetic logs. For UI claims, inspect
meaningful content, relevant console errors, an actual interaction and fresh
screenshots. For exported documents, inspect real bytes, selectable text and
rendered page images. For durable work, join the actual run/workflow IDs to the
canonical feature state and committed event stream.

## Safe QA data

Use only synthetic state in newly allocated, owned temporary directories. Never
point a test at a real Profile, browser profile, application, email account or
credential store. No QA instruction authorizes a real application submission,
communication, destructive reset or provider spend. Keep run dependencies shared
and bound stack concurrency, log size and artifact duplication. Cleanup must
verify ownership and stop only processes belonging to that run; a pathname,
process name, environment tag or stale PID alone does not grant kill authority.

The E2E harness allocates its own directory below the task temporary root,
checks its ownership marker and directory identity, and never adopts a
caller-selected application database. Its IPC-connected process-group leader
reserves the group identity until cleanup and tears down its own group if its
parent disconnects. Preserve unrelated services and files. Confirm owned API,
worker, PostgreSQL, browser and helper processes have exited after a run.

## Semantic determinations

Models own meaning, equivalence, evidence support and expression coverage.
Regexes, word lists, token overlap and prose thresholds cannot replace those
judgments. A controlled external model supplies explicit source-bound choices
for the current synthetic journey; the actual gateway must perform lane/spend
preflight, schema/citation validation and persisted provenance. There is no
internal dispatch/API/domain/repository replacement, semantic fake matcher,
labeled corpus, baseline grading or recorded model-output replay.

Exercise opposing supported/unsupported determinations, invalid schema/enums,
foreign source IDs, non-verbatim spans, stale revisions, unavailable providers,
budget refusal and cancellation. Require canonical receipt/source/model/lane IDs
and failed-refresh preservation. Requirement matching supplies the complete
incoming batch and current catalog in one determination; a partial catalog,
missing decision or uncertain response cannot authorize novelty. Exercise
explicit size/refusal handling without truncation or automatic chunking.
Person qualification remains independent of approved
wording and document selection. A completed learning activity proves no skill.

For `requirements-v2`, exercise the source-bound English-language gate before
extraction: a non-English posting is skipped without translation or a score.
Verify complete-batch Skills/Professional Experience matching, reuse of ordinary
facets and separation of materially different capabilities. Education, languages,
certifications and licenses remain direct job-local demands. One
missing-qualification batch covers all categories with section-specific evidence
validation. Record an explicit equivalent-experience Education route without
claiming a degree. Reject language support from Skills, achievements or attachments.
Current section-backed matches create no achievement-wording gap; supported
Skills and direct demands must not trigger unnecessary achievement rewrites.
Inspect `requirement-fit-v5-weighted` with mandatory, unlabelled and preferred
requirements. Check partial support, the preference group cap, repeated mentions,
an explicit alternative counted once, and no score without any determinate
evidence. Verify a displayed 7 qualifies at cutoff 7, a range spanning the
cutoff still uses the displayed score, and a hard blocker holds the draft.

For `requirements-capability-demand-v2`, exercise existing-only consolidation
from a real predecessor-created catalog, including hidden retained members,
complete retained partitions, original-source preservation, stable aliases and
exact historical reads. For an ordinary refresh, verify one complete canonical
inventory and every incoming slot, exact source and reuse bindings, unchanged
unrelated accepted snapshots and Fit, and no new full-catalog certificate. Ordinary facets share a capability; independently demanded
technologies remain distinct. Same-capability jobs with different source demands
must not share qualification, while identical normalized demands reuse the exact
current assessment. A repeated occurrence contributes no extra score item.
Require exact demand and policy pins in qualification, coverage, maintained
wording, refresh checkpoints and currentness. A shared batch receipt cannot
cross-authorize sibling demands. A common selected wording retains every exact
covered binding; an uncovered sibling remains a gap. Manual selection and cached
group decisions cannot overwrite newer maintained-head inputs.

Reject missing/foreign members or occurrences, invalid reuse/citations, uncertainty,
oversized/context refusal, stale posting/catalog/snapshot heads and cancellation
without partial publication. Compare every predecessor schema entry byte-for-byte
and allow only the declared additions for normalization, cohort operations,
recovery and worker identity. Preserve old
scores, approval history and accepted PDF bytes, while changed derivations become
historical. No read/save starts repair or downstream work. Controlled boundary
choices prove authority, not semantic accuracy; run the configured provider on
the reported source-bound failure separately.

For the separately versioned normalization citation-selection wire, exercise
model-selected supplied segment references with exact multiline, quotation-mark
and backslash source bytes. Require raw selection equality with the immutable
receipt/cache independently of the derived quote projection. Check binder,
selection, segment-catalog and derived-result fingerprints, same-source segment
resolution, and unchanged semantic fields. Foreign references, wrong-source
references, stale inputs and incompatible earlier wire versions must preserve
accepted state. No reference may join source values, generate an offset, change
whitespace or silently fall back to a literal quote. Retain old citation history
and the one-call allowance through actual predecessor/recovery entrypoints.

For required normalization response slots, remove a supplied member or occurrence
key and supply a foreign key/reference: the actual provider schema must reject
them before publication. Exercise opposing explicit root/same-as choices, alias
cycles, cross-capability demand aliases and conflicting job demands. Explicit
source uncertainty still preserves accepted state. Compare the immutable raw
slot response, separately derived grouping and exact-quote projections, their
distinct fingerprints and recorded source joins. Preserve actual v3 predecessor
history and refuse incompatible durable replay without another call. Validate
the final provider-adapted schema's required keys, shared enums and supported
composition; an inventory listing or schema check does not prove model quality.

Post-edit Fit refresh is manually admitted. Prove that saves, approvals, reads
and the operation's own writes make no additional model calls or queued work.
Exercise complete-catalog accounting, exact current and mandatory per-item work
selection, the single unresolved semantic impact partition with all factual
sources, previously unsupported requirements made relevant by new evidence,
separate structural/model provenance, reuse of unaffected decisions,
and grouped wording preparation. Check fixed input versions and job selection,
including the selected jobs' exact direct-demand snapshots,
duplicate admission, persisted call/item/deadline limits, cancellation and real
worker restart. Changes while queued or running must refuse stale work without
expanding the operation. Report recorded monetary spend separately from work
limits; ordinary lane/daily spend admission is not a guaranteed per-operation
maximum charge.
Real fixed-predecessor worker pauses must cover completed/unsettled call-only
recovery across impact and qualification transport changes. Reuse the exact
retained request or refuse; no counter reset, guessed wire or duplicate call is
permitted. A debugger may observe/pause the unmodified owned predecessor process;
it cannot alter locals, results, production code or domain rows.

A controlled boundary proves authority and failure handling. Real SDK/provider
compatibility, authentication, a provider/model change and pre-release readiness
need their separate real boundary proof. Record unknown cost honestly.

## Source and artifact authority

For evidence, rationale, scoring, tailoring or approval defects, enforce the
[Auditability Checks](developer/qa/regression-catalog.md#auditability-checks).
Trace the visible claim to its canonical source; fix its owning feature and
reproduce the reported invariant. Readers join recorded IDs. Cosmetic masking
cannot establish a fix.

Exercise two independent saves of the same revision: exactly one may succeed.
A stale editor retains its local work and cannot overwrite accepted newer
sources. An approval binds exact text/payload, source revisions and document
bytes. Changing any reviewed input invalidates the old permission.

A failed refresh, model result, render, publication or cancellation preserves the
last accepted version and exact artifact bytes. Rejected candidates and failures
remain separate audit state. Resume composition retains every authored role and
achievement and selects exactly one current approved variant for each, with
one composition policy point per eligible canonical requirement, complementary
depth and stable ties. All other baseline sections, including Language /
Proficiency, survive Profile editing, Plate and supported text/PDF/DOCX/locale
exports. Existing four-section templates remain usable and empty language
defaults do not create a factual revision. Baseline-copy makes zero resume model calls,
including explicit review requests. Advisory coherence findings/timeouts remain
honest when the user explicitly overrides review.

Exercise the typed-requirement generation upgrade in an owned workspace created
through the predecessor application's public entrypoints. Start with accepted
history and artifact bytes, stop predecessor writers, capture a consistent
workspace backup, then start the candidate. Verify unchanged schema strings,
history, job revision ordering and accepted bytes; an empty active catalog;
contract-change refresh status; no automatic model calls; and refusal of
incompatible operation replay. After new-generation writes, restoring the
pre-upgrade backup is the rollback proof. An older binary alone does not prove
safe rollback. Report this synthetic proof separately from a live rollout.

## Discovery transaction recovery

Manual Jobs remains usable without Discovery or Companies. Controlled external
source pages exercise actual acquisition, identity/provenance, deduplication,
checkpointing, cancellation and retry. Race identical captures and discoveries;
accepted pages/checkpoints and Jobs writes must agree. Source policies and
literal user filters remain authoritative. A stale posting cannot publish new
requirements or fit. Failure after a canonical commit must recover without
repeating external effects or inventing source observations.

<a id="durable-execution-recovery-demo"></a>

## Durable execution recovery

Start work through the public HTTP/CLI durable action entrypoint and inspect
real DBOS acceptance. Hold an external request, cancel through the actual
API, kill the actual worker process, launch a new PID and require the original
run to terminalize or recover under its original identity. Pausing a process,
writing a heartbeat, seeding a completed row or replaying a recorded response is
not restart proof. A new healthy PID must execute subsequent real work.

Separate cancellation, graceful shutdown, worker crash, provider loss and
database or durable-state unavailability. Preserve accepted artifacts and explicit external
permissions. Do not retry assertions or add arbitrary sleeps to conceal a race.
Use bounded observations of actual state. Local flags and a live wrapper PID do
not prove the underlying worker or its owned descendants are healthy.

## Apply launcher ownership

Final submit is owned by the application, never an unconstrained model browser.
Exercise exact-payload rehearsal/approval, source revalidation, durable intent
before external send, at most one external attempt, valid receipts and lost
acknowledgement. A received send with no trusted acknowledgement stays Needs
verification. Restart, cancellation, stage relabel or reset cannot authorize a
second send. Manual outcomes preserve the original uncertainty and correction
history. Outreach clipboard/manual-send attestation is not automatic sending.

Installed process proof uses the actual compiled launcher, per-user native
scopes, real kernel identity and receipt lifetime, an unrelated live control,
stop/restart and retained backups. Cover root exit with surviving descendants,
TERM-ignoring payloads, verified KILL/exit, controller interruption, malformed or
linked receipts, PID reuse, inspection denial and retry after a bounded refusal.
Never fabricate an ownership flag or signal another user's process. Actual
credential stores, filesystem permissions and native launchd/Windows behavior
require the corresponding platform proof; a synthetic command cannot prove it.

<a id="schema-15-forward-upgrade"></a>

## PostgreSQL workspace transition and native lifecycle

Rehearse the supported current Python SQLite source into an isolated destination
without starting background work or contacting providers. Preserve the source
and files; verify schema, keys, per-table counts and digests, sequences and file
bindings before activation. Drain or explicitly reconcile outstanding work;
retain uncertain external effects and provider charges. Test interruption and
retry, final cutover from a fresh snapshot with writers stopped, and rollback
both before and after later writes. Never expose private contents in evidence.

Verify rollback for backups with the base résumé schema and backups that also
contain positioning drafts. An unexpected table or a missing or changed schema
receipt must preserve the live generation and its running worker.

Native qualification uses the built launcher and its owned local PostgreSQL
runtime: exercise startup, stop, restart, a coherent database/DBOS backup and
verified restore alongside owned files, uncertainty fences, process custody,
upgrade and rollback. For automatic recovery, observe the replaced API or worker
PID, unchanged supervisor and PostgreSQL identity, and successful readiness.
Record the elapsed time. Verify that an active synthetic action retains its
run and workflow IDs, retrying its idempotency key does not repeat settlement,
and an accepted file keeps its bytes. Check Stop during backoff, the settled
manual state after the attempt limit, and refusal when a process from the
crashed component remains in the execution scope. Run on the applicable
platform. Signed distribution,
published predecessor and real user cutover remain separate proof obligations.
A local source result alone does not establish any of them. See the
[migration plan](plans/2026-11-25-postgres-dbos.md).

## Completion

Use the [regression catalog](developer/qa/regression-catalog.md) for concrete
invariants and the [complete checklist](developer/qa/complete-checklist.md) for
product review. Record installed runtime gaps in the
[incident ledger](developer/qa/installed-reliability.md). Removing a historical test
or obtaining a green build does not establish equivalent coverage, platform
safety or production readiness.
