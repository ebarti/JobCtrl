---
description: "Installed runtime incident qualification and remaining evidence for JobCtrl."
---

# Installed runtime reliability

This ledger tracks [#1135](https://github.com/ebarti/JobCtrl/issues/1135) against
the Python application and current PostgreSQL/DBOS runtime. Historical
Fastify, SQLite runtime and Temporal paths are retired. SQLite remains a
supported migration input for the admitted Python predecessor. Pending work
needs its own evidence at the current owner.

## Candidate boundaries

- **Published v0.5.0.** The signed and notarized archive built from
  `17f9ce5be` passed stable transition, native acquisition, Homebrew smoke and
  publication. The release ran installed Chromium journeys before signing. It
  predates the PostgreSQL/DBOS transition and cannot qualify it. Build ID
  `0.5.0-17f9ce5be1de2f21735fb27d5dfe8f6d1b7c8118-darwin-arm64`.
  Archive SHA-256 `84f617749c38d14b83470a6c673f910920538aaeb7883b1f56c71acbaa50cf3c`.
  Manifest SHA-256 `6ba54d4169c66f215c1036641835977857f62f94119f3a6617fcc3b6b857f0cc`.
  [Published smoke](https://github.com/ebarti/JobCtrl/releases/download/v0.5.0/published-candidate-smoke.json)
  · [Release run](https://github.com/ebarti/JobCtrl/actions/runs/44547661945)
- **Published v0.6.0.** The signed and notarized archive carries PostgreSQL
  and DBOS. Build ID
  `0.6.0-f06c935c9ab05652b394704f3e4426c81e183f08-darwin-arm64`.
  Archive SHA-256 `b924b72122f9a2922e67d509a22b1c9378927d2ede18f47979ec08fe23662ca9`.
  Manifest SHA-256 `45f95ef9498ee14a625d484ed0829319f37fc98716d691ebb7b98d17e21e6bda`.
  [Release](https://github.com/ebarti/JobCtrl/releases/tag/v0.6.0)
  · [Signing and transition](https://github.com/ebarti/JobCtrl/actions/runs/48214910670)
  · [Public acquisition and publication](https://github.com/ebarti/JobCtrl/actions/runs/48229683404)
- **PostgreSQL/DBOS source candidate.** Source
  `875b5886b9d051c6e5dd2c72ec09e25f150a045c` was evaluated on macOS 27.2.1
  (26B131), arm64, against PostgreSQL 17.12 and DBOS 3.6.0 in owned workspaces.
  [Source](https://github.com/ebarti/JobCtrl/tree/875b5886b9d051c6e5dd2c72ec09e25f150a045c)
- **Native lifecycle harness.** Compiled launcher and installer with a local
  synthetic payload, owned PostgreSQL/DBOS and loopback HTTP. The harness
  supplies its own transition inputs, so its update and rollback results do
  not establish compatibility of two published archives.
  [Native lifecycle harness](../../../scripts/qa/native-lifecycle-e2e.mjs)

## Landed PostgreSQL/DBOS qualification

Main `020e7ab4a148207be1ac9de6b8263cb3e083d3e9` and tested source
`988b87fedea8e1fa3f62dc4eb6124ef0bc73e368` have the same Git tree,
`160d93793e615d6f3430dffa090a39e4744a6862`. These results identify the
bytes and boundaries exercised.

| Payload and platform | Observation |
| --- | --- |
| Published signed v0.5.0 on macOS 27.2.1 arm64 | Ten tagged smoke checks passed in a disposable workspace with a system-only PATH. The official installer acquired the immutable archive through the public channel. Start, status, version, Stop and stopped readback passed. The installer and installed launcher passed strict Apple signature verification, and Stop left zero execution receipts. |
| Landed tree's staged runtime on macOS 27.2.1 arm64 | All 15 focused Chromium journeys passed in 103.139 s. The harness used staged Python, web, Chromium and PostgreSQL files. It exercised API restart, worker kill and recovery, PostgreSQL outage, database-identity refusal, SQLite workspace import and retry, uncertain submission, and accepted PDF preservation and PDFKit selection. The staged inventory of 5,657 paths had SHA-256 `1067d871019a77fb17404bcca6f45b731ccc4a8c37513a7aca3e78edfdbc97dc`. |
| Landed tree's compiled synthetic native fixtures on hosted macOS 15 arm64 | Lifecycle passed 15/15, custody 7/7, and reduced-feature and credential migration 5/5. Every partition retired its execution receipts. Custody verified all eight tracked descendants absent and preserved the unrelated process. [Hosted run](https://github.com/ebarti/JobCtrl/actions/runs/46663151600) |

The distribution build for this earlier candidate stopped before generating
a final manifest and archive. The staged-runtime and compiled fixture reports
record pre-publication behavior for that tree. Published v0.6.0 has its own
evidence below.

### Complete staged Chromium inventory

The installed-mode harness attempted all 281 Chromium cases without a
publisher archive. The source and installed Chromium case inventories were
identical. The source workflow's 283 also include two Demo cases, which
exercise the separate static demo project.

| Shard | Observed passes |
| --- | --- |
| 1 | 77/78 against the exact stage |
| 2 | 63/63 against the exact stage |
| 3 | 69/70 initially, then 70/70 after repairing the workspace-replacement assertion |
| 4 | 70/70 against the exact stage |

The repaired Profile case verifies a delayed save and, if observed, a single
follow-up read that the API legitimately refuses once its original database
ID is stale. The draft stays with its original workspace, and the replacement
Profile remains intact. A separate control forced two additional real
conflicts and failed the one-read limit. The repair leaves the staged
application bytes unchanged.

The remaining Settings layout case received HTTP 500 because the unfinished
stage lacked `release/capability-policy.json`. The same case passed against a
separate staged copy after adding the byte-identical source-owned capability
policy. The copy also returned matching CLI doctor and setup-API statuses
with the worker absent, healthy, killed and replaced. This yields 280 passes
on the exact stage across the original and repaired shard runs, plus the
Settings pass on the separately identified copy. The staged directory gained
809 Python bytecode cache entries during a separate local credential probe
and one host metadata entry. All 5,657 original staged paths, modes and file
digests still matched the recorded inventory exactly. Release archive
verification requires the final manifest and archive.

### Provider packs and credential readiness

The unchanged staged interpreter refused all three managed pack activations
because the stage had no manifest-covered provider lock. To exercise the
offline activation logic, the staged interpreter used a separate metadata
root containing the checked-in lock. The package installer code fetched,
verified, extracted and activated the genuine locked wheels in disposable
state. It reproduced the installed tree digest for each closure and found all
three runtime entry points executable with the packs active together.
The Claude and Codex binaries returned their versions offline. Antigravity
emitted its native help and refused an empty input configuration.

| Provider | Managed pack version | Offline verification |
| --- | --- | --- |
| Claude | `claude-agent-sdk` 0.2.186 | Schema 2 installed and available |
| Codex | `codex-provider-runtime` 0.171.0 | Schema 2 installed and available |
| Google | `antigravity-provider-runtime` 0.1.24 | Schema 2 installed and available |

Each pack refused missing activation, an unsupported schema, an obsolete
version and a changed installation identity. Twenty configuration checks
covered absent credentials, a Codex key awaiting enrollment, a disposable
enrollment record, Claude and Google keys, and incomplete and complete
metadata for supported cloud modes. These checks exercised local provider
status with network access and Keychain commands blocked. A ready local row
means the configuration metadata and runtime were available.

The staged Python and PostgreSQL passed 50 existing credential journey
checks with an owned external helper. This covered read/write boundaries,
stale revision refusal, unknown inspection, rollback, migration replay,
helper process custody and managed login recovery. It ended with verified
namespace, API and database cleanup. Separate hosted jobs passed against the
same source tree and real disposable native credential namespaces, with
22 checks and cleanup on each OS. [macOS](https://github.com/ebarti/JobCtrl/actions/runs/46663151600/job/142698201221),
[Windows](https://github.com/ebarti/JobCtrl/actions/runs/46663151600/job/142698201214)
and [Linux](https://github.com/ebarti/JobCtrl/actions/runs/46663151600/job/142698201049).

The actual signed v0.5.0 Python reader refused each of the three newer
activation records before checking its tree and preserved the recorded
metadata. The native launcher path with a final authenticated provider lock
was later qualified on v0.6.0.

## Published v0.6.0 qualification

| Platform and entry point | Observed result |
| --- | --- |
| Hosted macOS 15 arm64, installed Chromium | 558/558 cases passed across four shards (140, 140, 139, 139) on the shared unsigned archive before signing. [Qualification](https://github.com/ebarti/JobCtrl/actions/runs/48214910670) |
| Hosted macOS 15 arm64, signed stable transition | The signed v0.6.0 candidate passed the transition from public v0.5.0 in the owned upgrade workspace. [Stable transition](https://github.com/ebarti/JobCtrl/actions/runs/48214910670/job/148028185597) |
| Hosted macOS 15 arm64, public acquisition | The recovery workflow reused the same signed archive and passed native and Homebrew lifecycle checks before publication. [Public smoke](https://github.com/ebarti/JobCtrl/actions/runs/48229683404/job/148052775127) |
| macOS 27.2.1 arm64, installed CLI | A separate disposable workspace used the notarized installer and immutable public pointer. With a system PATH and `umask 022`, acquisition, start, exact build readback, doctor and stop passed. The installed `provider-pack-install` command activated the published Codex 0.171.0, Claude 0.2.186 and Antigravity 0.1.24 packs together. Doctor succeeded and reported that all three providers required configuration in this workspace. |
| macOS 27.2.1 arm64, restrictive file-creation mask | The published installer refused its own archive under `umask 077`. Extracted files inherited the mask and their modes disagreed with the signed manifest. A locally compiled installer with the repair and the stable release trust key accepted the exact same public archive under `umask 077`, returning the archive and manifest digests above. The existing reduced native lifecycle suite passed 5/5 with the restrictive mask, using a local fixture archive and real Python, PostgreSQL and DBOS processes. |

The installed pack probe used no account credentials. Configured inference
and native credential fault cases still need their own observations.

## Native lifecycle observations

The compiled launcher SHA-256 was
`7002f07a3b52863d82380f275a5035e9287f87a01cd87124a94a631d49206c93`
and installer SHA-256 was
`32fc30c115ae3d48f1271d2482be77599b2147219da7b80e056d034e00424795`.
The harness script SHA-256 was
`e7af7204b6276dc914c2c8b2e0958c5e3ac0678193ead92f76c50c2b882d436b`.

| Native partition | Result | Fixture archive SHA-256, in selection order |
| --- | --- | --- |
| Lifecycle | 15 passed in 178.524 s. Update, coherent backup, paired rollback, legacy refusal, and current Python SQLite import passed. | `7cf6a77fc03d6376a586fa2e749a59d19d84d2e69760ce152a3bfd311b9b90c0` · `19c0a92a048bdecd582e705976f5d0c3f0efe213043b869ff257562981b8e840` |
| Custody | 7 passed in 92.131 s. The suite verified eight tracked descendant PIDs absent after cleanup, preserved an unrelated process, and refused rollback with unresolved provider receipts. | `12f65c0fcb82848c073d7ba8cd30956c003568b559f203a5b45f6e4874b711f0` · `faf279369f1f355b904a0674b2e612ef1a2774cb1825753607c1fc70da1972c3` |
| Credentials | 3 passed in 37.723 s. The stopped migration used a synthetic store and verified a single revision and event, idempotent retry, and cleanup. | `14143da11af8a9b0e6707bf2c2d01ef69d0852d6f898b7c437e7b5c80659a932` |

All three partitions reported zero remaining execution receipts. A separate
combined run passed 15 checks before Stop refused at the credential migration
transition with `process census remained inconclusive`. API, DBOS worker and
PostgreSQL shut down cleanly, and two execution receipts remained. A public
Stop retry in the retained workspace verified ownership, recorded both
completions and retired the receipts.

The original launcher reproduced that refusal in the credential partition
during bounded unrelated process turnover. A credential command that refused
a running workspace returned a cleanly drained nonzero result, but the
controller skipped the completion attestation for ordinary commands with
nonzero status. Once its coalition was reaped, Stop had no durable completion
for that scope and could not obtain a stable process census. The regression
on the original launcher found the execution receipt and failed on its
missing completion file.

The follow-up launcher build records the same authenticated exit and zero-task
proof for cleanly drained nonzero results, while preserving the original
command exit status. The credential partition passed all three checks in
30.472 seconds under the same turnover load and left zero live receipts.
It verified the exact refused command's same-boot completion and receipt
digest before Stop. The patched launcher SHA-256 was
`1e0f29280465845397bbf118443757008662f12fb7ff77ceb87968d819c26ccf`.
The corresponding credential fixture archive SHA-256 was
`05f4a600c491c775d5d3d94a55e364d4d2c47769c26faecadb371ab8994a7728`.
The custody partition on the same binaries passed all seven checks in 77.418
seconds, verified eight tracked descendants absent, preserved the unrelated
control, and left zero live receipts. Its fixture archive hashes were
`f87688cf77bed83d2b441b520be7f1549c510336a007ec2bf349ee1eafd87857` and
`7baf4b7f86cb747be654f56f8b58e8b1cf173c3e5dbfc9a92d5aedeb92cab191`.

On 1 December the source-backed journey on `200f54fc9` exported the Profile PDF through the UI and downloaded the accepted job PDF. On an unlocked Mac, a separate Preview instance opened each synthetic document, selected its text with Command-A, and copied it with Command-C. A native text view pasted the result. Both paste results, both PDFKit selections and both `pypdf` outputs contained the expected multilingual paragraph with its word boundaries intact across the line break. The browser invocation passed in 18.7 seconds. Both files rendered as one A4 page in Poppler. Visual inspection found the profile, both roles, dates, education and skills inside the page without clipping or overlap. These observations cover the two stated fixture documents. Multi-page layout and other templates need their own specimens.

## Earlier build blocker

On the exact source candidate the full distribution build stopped at
`httpcloak: Python production dependency has no wheel license/notice file or locked fallback`.
[JobStreaming 0.1.0](https://pypi.org/project/jobstreaming/0.1.0/) requires
`httpcloak>=1.7.4,<1.8.0`, and [httpcloak 1.7.4](https://pypi.org/project/httpcloak/1.7.4/)
was the only published compatible version at observation. The pinned macOS
arm64 wheel SHA-256 is
`8f96c06159670d5b5986b1b21a97fe7c7b68a11b50ac561fe1638de5f0dcdf82`.
It declares MIT, omits notices, and embeds a Go dylib with SHA-256
`103295ac4dd522387224c39f13cecba47d5c1d8476b75db97b2352a7ed306329`.
The embedded VCS revision matches the release and its
[MIT license](https://github.com/sardanioss/httpcloak/blob/2e5a3b03999cddfe9a9d60bef8bc4cf320d9e96d/LICENSE).
Its native module inventory includes
[`github.com/sardanioss/http@v1.2.0`](https://github.com/sardanioss/http/tree/v1.2.0),
whose tagged source and checksum-matched Go module omit license and notice files.
The wheel's MIT declaration does not supply attribution for that native closure.

The fork's [tagged README](https://github.com/sardanioss/http/blob/a5c3cf6aa4c37ce8865b39c938483e4fd0fc92eb/README.md#license)
identifies Go's BSD 3-Clause license as the applicable license. The installer
builder now checks this native library hash and includes the notices for the
wheel, its Go runtime, and its embedded modules. See the
[packaging review](../../../packaging/distribution/LICENSE-REVIEW.md).

## Staged runtime observations

The build assembled the packaged interpreter, application, web, PostgreSQL
and Chromium files before attribution failed. The staged-file inventory
contained 5,655 files and symlinks. Its SHA-256 over sorted relative paths,
modes, file digests and symlink targets was
`ef87f9691b3179367a30bed3aa4c7bd9bd6697b3ab9930dd4a5182557a4c3955`
before and after the focused run. The web inventory digest was
`88f362a3779a2592ac80d78c63f99b9f7cefc19531f8355057f427fca6f017a4`.
The build produced no final manifest, archive or release metadata.

The installed-mode harness used the staged CPython 3.12.12 interpreter
with its packaged JobCtrl module, Chromium headless shell, PostgreSQL 17.12
and DBOS 3.6.0 on macOS 27.2.1 arm64. The focused run passed 32 of 32 Chromium
cases in 177.009 seconds, 182.146 seconds including preflight and teardown.
The lockfile and web-build inventories were unchanged. A broader run was
interrupted after 24 individual passes to focus qualification on the
incident cases. Those results are separate from the complete focused run.

| Boundary | Observed passes |
| --- | --- |
| Local setup and provider admission | `cli-setup` preserved authored state and saved a synthetic key. `discovery-board-access` distinguished missing credentials, a denied request and a custom CA refusal. `model-accounting` checked controlled usage and spend admission, including stale weekly results and unknown charges. |
| Cancellation, availability and recovery | `durable-recovery` kept a queued next run intact and observed a real worker replacement after cancellation without losing accepted artifacts. `worker-readiness` exercised a real PostgreSQL outage and recovery, preserved work across worker restart, and refused replay against a logically copied database. |
| Single external intent | `submission-uncertainty` preserved an uncertain send after a real worker restart with one durable intent and no repeat. `preparation-recovery` reconciled a lost admission, recovered a dropped selected-job retry and refused a narrowed retry of shared imported work. `extension-runtime` verified ordinary token rotation and stable capture replay. |
| Preservation and upgrade | `profile-concurrency` refused stale conflicting edits and approvals. `tailoring` preserved exact accepted PDF bytes through model and render failure. `exported-pdf` selected expected text through macOS PDFKit for Profile and accepted exports, refused faulty prints, and carried accepted bytes through a predecessor upgrade. `sqlite-postgres-upgrade` imported a current Python SQLite workspace and accepted an identical retry. |

A staged doctor probe returned `operation_failed` because the unfinished tree
lacked the generated `release/capability-policy.json`. The
[source doctor observations](doctor-diagnostics.md#observed-cli-and-http-behavior)
have their own proof. The separate desktop check above covers the two PDFs.
Signing, actual provider packs and a clean platform-floor install require their own evidence.

## Incident map

The journey names identify the current product entry points to use when
requalifying a case. A journey reference alone does not count as a pass.

| Historical case | Current owner and acceptance |
| --- | --- |
| REL-012 | Applications Gmail OAuth. Match state and deadline, preserve accepted credentials and verify listener cleanup. Callback failure and actual native storage remain open. |
| REL-013 | Applications submission/handoff. `application-boundary` and `submission-uncertainty` cover exact admission and uncertain submission. Callback/send-specific cancellation ordering needs separate proof where an owned connector can send. |
| REL-DECLARATIONS | Profile attestations, Settings defaults and Applications readers. `profile-concurrency` covers stale Profile editing and approval; qualify unavailable read/save and declaration-specific consumer behavior separately. |
| REL-019 | Discovery run admission. `preparation-recovery` exercises a sibling action's lost reply. Qualify loss of the actual Search admission response and reconciliation of the same execution. |
| REL-020 | Companion capture and credential token persistence. `extension-runtime` owns the current extension flow; partial filesystem failure during token rotation remains open. |
| REL-021 | Discovery saved Search preferences and Fit policy. `search-preferences` and `discovery-provider-scopes` cover current scope and controlled sources; require exact Spain/work-model and unknown-state evidence across the relevant retained boards. |
| REL-022 | Jobs visibility and Discovery re-observation. `jobs-query` and `posting-availability` cover current readers and observations; restore and re-observe with both current visibility dispositions. |
| REL-RESOLVER | Applications posting URL/rehearsal and controlled browser. Exercise cancellation of the owned renderer/browser, preservation of unrelated tabs and rejection of late results at the surviving autonomous boundary. Retired resolver-specific commands do not apply. |
| REL-031 | Preparation retries. The old broad CLI command is retired. `preparation-recovery` exercises the current selected-job retry and lost reply while preserving a sibling. |
| REL-032 | Launcher custody, HTTP readiness and DBOS executor. Native custody covers the local synthetic launcher stop/start, and `durable-recovery` exercises actual worker loss and a replacement process. |
| REL-033 | Optional telemetry. Doctor exposes configuration only. Exercise a failed actual exporter and bounded cooperative shutdown during useful work. This is the historical P4 acceptance. |
| REL-034 | Preparation cohort receipt reader. `preparation-cohort` covers the current cohort, including selected-job outcomes. Retained-history and absent-file distinctions require matching receipt evidence. |
| REL-PROGRESS | Discovery acquisition and per-job assessment. `discovery-live-fit-progress` and `discovery-retry-progress` cover current progress; verify controlled provider traversal units and unknown totals at the screen. |
| REL-039 | Model settings, accounting and admission. `model-accounting` covers controlled budgets and observed usage. Current lane and spend admission cannot guarantee an external invoice cap. |
| REL-040 | Provider readiness and feature-specific model gateway. Doctor reports metadata. Controlled catalog/journey results cannot establish real Codex, Claude or Google request compatibility at the configured model and effort. |
| REL-041 | Codex managed CLI credential service and runtime kit. Qualify overlapping refresh/login and stale or failed publication with real isolated native credentials. |
| REL-042 | Launcher stopped credential migration. The native harness uses a synthetic store and checks bad-marker refusal, source preservation and retry. A real interrupted native-store write and competing process remain open. |
| REL-045 | Fit publication, Requirements inputs and Profile snapshot authority. `manual-refresh-guards` and `fit-refresh-receipt` cover current stale-work fencing; match catalog, job and Profile changes to the exact publication point. |
| REL-046 | Interviews preparation and notes. Exercise selected-source changes during adoption and verify independent notes through the actual reader. |
| REL-047 | Résumé publication. `tailoring` covers render/model failures and accepted export preservation. Confirm adverse ordering of competing writes if the current owner admits overlapping publication. |
| REL-051 | Résumé exports and physical layout/clipboard. `exported-pdf` covers current source-bound export auditing. The separate desktop run above covers native Preview copy/paste, text-reader extraction, and the single-page A4 layout for both synthetic exports. |
| REL-052 | Résumé artifact serving, launcher backup and database/files transition. Use `tailoring`, `sqlite-postgres-upgrade` and native lifecycle to verify their respective authority boundaries. Check transfer interruption and exact restored artifact readback separately where uncovered. |
| REL-053 | Legacy resume-only migration is retired. Explicit full-Profile transfer and the admitted Python SQLite-to-PostgreSQL workspace transition have distinct scopes. |
| REL-060 | Dashboard and selected-evidence readers. `redesign-surfaces` and `jobs-attention` identify current owners; stale and failed responses need specific truthful retained-data proof. |
| REL-061 | React and extension browser-local state and clipboard. `extension-runtime` and application handoff exercise current entry points. Qualify storage denial and copy rejection at each retained caller. |
| REL-062 | Extension capture queue and server dismissal. Qualify refused server dismissal and local queue-clear failure separately, preserving accepted Jobs. |
| REL-063 | Jobs and Preparation bulk selection/receipts. `preparation-recovery` covers the selected retry. Audit a mixed result and retry only unfinished actions at each retained bulk owner. |
| REL-READS | Core React and extension query boundaries. Route-level existing journeys do not establish failed/stale behavior for every reader. Audit each affected current reader with the real failure response. |
| REL-VISUAL | React appearance, responsive shells and browser accessibility. `appearance`, `expanded-layout`, `operational-layout` and `auxiliary-layout` cover the installed Chromium layouts under test. Human accessibility and device checks remain separate. |
| REL-065 | Native provider activation/rollback, [#1139](https://github.com/ebarti/JobCtrl/issues/1139). Prove the old reader's refusal or safe read after a new managed-pack activation using actual installed release versions. |
| REL-066 | Launcher PostgreSQL/DBOS transition and paired-state recovery. Native fixtures exercise malformed/changed pairs, unresolved charges and failed-start forward recovery. Real filesystem write exhaustion/denial is a separate acceptance. |
| REL-067 | Jobs permanent deletion and owned files. Use the actual public action and interrupt at commit/file boundaries; verify canonical readback and recoverable owned files. |
| REL-068 | PostgreSQL backup/restore and migration. Native lifecycle owns coherent backup and explicit rollback. Qualify a complete restore using the documented supported source workflow separately. |
| REL-069 | Jobs permanent delete and readback after ambiguous response. Confirm pre-commit preservation and post-commit canonical reconciliation without duplicate effects. |
| REL-070 | Protected signing and release acquisition. Published v0.6.0 passed signed transition from v0.5.0 and public acquisition on hosted macOS 15 arm64. The source fix for the restrictive-mask refusal passed the compiled local lifecycle and acquired the same signed v0.6.0 archive under that mask. |
| REL-071 | Source PostgreSQL tools, Python server and DBOS executor. The native harness and standalone doctor probe demonstrate local composition with locked dependencies on 27.2.1. Clean-machine start from the documented developer workflow is a separate result. |

Keep qualification open for native credential fault cases, the configured
provider task, and unresolved incident-specific proof above.
Use [Reliability & QA](../../local-reliability-qa.md) and
[Doctor diagnostic coverage](doctor-diagnostics.md) for the applicable
entry points.
