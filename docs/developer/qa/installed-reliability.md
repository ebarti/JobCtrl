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

## December 19 native recovery

On macOS 27.2.1 arm64 the signed v0.6.0 archive above **failed** the
Stop-during-backoff case in [#1134](https://github.com/ebarti/JobCtrl/issues/1134).
Run the [native harness](../../../scripts/qa/native-lifecycle-e2e.mjs)
with `--suite recovery --signed-release-dir <absolute-directory> --installer <absolute-path>`.
Use a verified installer extracted from the same signed archive. The directory
must contain the stable channel pointer, descriptor, detached signature and
archive with their published filenames. The harness verifies the descriptor
digest and checks the signed install receipt in a temporary runtime. Use
an unused port 8766, the matching PostgreSQL tools and a test interpreter
with psycopg. All workspace data is synthetic.

Both API and active worker replacements took about five seconds from exit
to readiness in the supervisor log. Database, supervisor, accepted bytes,
run and workflow identities survived. The repeated worker crash required
manual restart and retained the cause. During the next API backoff, Stop
began verification but the supervisor created a new API process before Stop
acquired control. The stopped registry confirmed ownership and the listener
was gone. That cleanup does not erase the unexpected spawn.

The local source fix uses an instance lock to announce Stop before
verification. The first compiled recovery run passed seven checks in
54.182 s including port release and zero remaining execution receipts.
API and worker recovery took 3,939 ms and 4,355 ms respectively. The
subsequent lifecycle run forced the race by pausing the real Stop process
after announcing intent and before taking control. The supervisor recorded
a pending Stop, the API PID stayed unchanged, and resuming Stop retired the
owned processes. The launcher then started again. The full lifecycle run passed 21/21
in 246.125 s, with 4,320 ms API and 4,729 ms worker recovery, verified
rollback, a released port and zero remaining execution receipts.
Launcher SHA-256 `e7f657cbe74df92a96fd37c1b570383137413970ff9e727c66acef36d2d9e692`.
Repeat the signed check
on a release containing the fix before marking installed recovery complete.

## December 19 Gmail callback

On macOS 27.2.1 arm64 the
[public CLI proof](../../../scripts/qa/gmail-token-e2e.py) ran
`gmail-auth --no-open` in a new marked workspace with a loopback provider.
Use `--installed-payload <extracted-archive>` on the proof script to run
the bundled interpreter and verify the imported package location.
No browser, personal credentials, Google interaction or send was involved.

On v0.6.0 a wrong route and wrong state were refused. Two overlapping
attempts had separate states and listeners. An explicit denial, missing
code and timeout left the accepted token unchanged and closed the
listeners. The run failed when a second callback during a held exchange
also received a success response. The defect was a second acknowledgement.
There was no evidence of a second exchange.

Source passed 16 checks, including a 409 on replay, a single exchange per
accepted callback, a measured ten-second timeout, private file permissions,
interruption during publication and subsequent recovery. The CLI children,
callback listeners and synthetic provider exited and the passing workspace
was removed. Verify the replay check on a signed candidate with the fix.
Windows file permissions have a separate platform gate.

## December 19 rehearsal cancellation

The current owner is the isolated read-only browser rehearsal. The
[Stop checks](../../../apps/web/e2e/journeys/rehearsal-cancellation.spec.ts)
held the GET at a synthetic destination, sampled the new worker descendants
and checked those process IDs after cancellation. A separate Jobs page and
an unrelated tab stayed usable. No submission or live provider was involved.

On macOS 27.2.1 arm64, signed v0.6.0 closed the browser while the destination
withheld headers. If the page arrived immediately after Stop, the run ended
cancelled and its browser exited, but the model boundary still received
`applications.rehearsal_inspection`. The source now rechecks cancellation
between reading the page and requesting model work.

Both timings passed three consecutive source runs each. All six ended
cancelled with no model request, no send, no rehearsal or submission
receipt and no surviving observed renderer processes. The saved posting
revision, description and prepared packet stayed unchanged. Repeat on a
signed candidate with the fix.

## December 19 application declarations

On macOS 27.2.1 arm64 the signed v0.6.0 archive failed both
[declaration journeys](../../../apps/web/e2e/journeys/profile-declarations.spec.ts).
A Profile PATCH accepted the string `"false"` for background-check consent.
After upgrade from `e23c0c3ca`, the extension returned 200 and supplied
the same autofill value as an explicit negative answer.

The source repair passed both journeys and both Profile concurrency cases
with one Chromium worker. Invalid saves returned 400. A stale save returned
409. Restart preserved the accepted revision, explicit yes and no, and
omitted unknowns. Clearing the answers removed them from both consumers.
The predecessor's malformed Profile remained readable for correction.
Autofill refused it and screening returned no selectable facts until an
explicit versioned correction restored both readers.

Six synthetic stopped legacy inputs exercised the transfer command with
no target database configured. Text, 2 and 1.5 failed declaration validation.
Null, 0 and 1 reached the expected missing-destination check. Each source
digest stayed identical, and no target was created. This covers input
validation only. Full transfer and a signed build with the fix remain separate.

## December 19 outcome corrections

For [#1195](https://github.com/ebarti/JobCtrl/issues/1195), the installed
v0.6.0 archive on macOS 27.2.1 arm64 passed the original
[manual correction](../../../apps/web/e2e/journeys/outcome-corrections.spec.ts)
and [interview reflection](../../../apps/web/e2e/journeys/optional.spec.ts)
journeys. Two competing reviews produced one successor. Replaying a lost
confirmation after another correction and API restart returned the original
receipt. The reflection kept its preparation generation. The reviewed
history retained private text and the two events omitted it.

The signed browser failed a stricter check. Its confirmation omitted the
database identity. An independent API check on the same release passed
rollback with a deferred foreign key, retry and preservation of a second
manual confirmation with identical text. A rejected commit left no event.
The source fix binds the reviewed read, confirmation and retry to the
same database. It also refuses missing preconditions at the endpoint.
Repeat the expanded journeys on a signed candidate containing this change.

## December 19 browser storage

[Browser preferences](../../../apps/web/e2e/journeys/browser-preferences.spec.ts)
filled the real Chromium storage quota in a fresh test origin on macOS
27.2.1 arm64. The published v0.6.0 web assets raised uncaught quota errors
on saving a named Jobs view and changing the theme. The Save dialog stayed
open. The appearance menu prevented the next navigation action.

The source fix passed three journeys in 32.361 s. The named view, hidden
column and compact density survived a refused retry and persisted after
freeing space. The same check retained dark mode and collapsed navigation
across a reload after retry. A separate second tab saved its theme while a
retry was pending. Retrying in the first tab preserved the newer version.
Desktop and narrow dark-mode screenshots showed the warning and retry action.
Repeat these checks on an archive containing the fix.

The [contact journeys](../../../apps/web/e2e/journeys/optional.spec.ts)
dropped CSV preview and confirmation requests before dispatch. The
published build retained the failed preview, but refreshing the empty
list unmounted the confirmation error. Source kept the dialog open
through refresh. Reopening retained the submitted filename and rows,
required a new preview and imported one synthetic contact on confirmation.
Both installed and source builds reported denied clipboard permission for
an approved outreach message. Granting access and clicking again copied
the exact approved text. Thread contents stayed unchanged and no message
was sent. The source pair passed in 22.2 s.

### Local extension queue

On macOS 27.2.1 arm64 the
[packaged Chrome journey](../../../apps/web/e2e/journeys/extension-queue-recovery.spec.ts)
used the built extension in a disposable profile with synthetic capture
content. Chromium stored the queue and ran the service worker. The test
refused one browser storage operation at a time and dropped a runtime
reply after a real removal. The previous popup displayed a raw exception
and retained the wrong status after the lost reply.

In the repaired build, refusing a discard or clear retained the same
entry, selection and preview. Losing a reply after a successful clear
reported uncertainty and refreshed the empty queue. Reopening agreed
with the stored result. An acknowledged clear reported success. The
bundle passed all four cases including pairing, capture replay and the
manual Lever check in 35.3 seconds. This is a separate extension build.
It does not establish server dismissal of an older Discovery capture.
Current capture ingestion writes canonical jobs directly. The
[Discovery repository](../../../workers/automation/src/jobctrl/features/discovery/repository.py)
can update earlier capture rows but has no insertion path for a new
pending item. Keep the server case open for a supported predecessor
with an authentic pending record.

## December 16 installed and recovery checks

**Keep #1135 open.** On macOS 27.2.1 (26B131) arm64, both public ZIPs and
manifests matched the digests above. Strict signature verification passed for
the v0.6.0 installer, launcher and Python and for the v0.5.0 Python reader.
The [focused browser runs](python-journeys.md#december-16-acceptance-checks)
used the extracted v0.6.0 interpreter, web assets, Chromium and PostgreSQL
17.12. The source and native fixture runs used
[`1a9f2c584`](https://github.com/ebarti/JobCtrl/commit/1a9f2c5846575f87a5e62b93d57ee9bdbadd24a4).
All local workspaces were disposable. No personal store or provider account
was used.

### Provider activation and refusal

The published v0.6.0 CLI installed all three locked packs listed above into
one empty state directory. Each activated with the bundled Python reader.
The published v0.5.0 reader refused each newer activation as unauthorized
for that version. The three activation file hashes were unchanged and the
v0.6.0 reader loaded them again. This qualifies the managed-pack reader
boundary in REL-065. It does not roll back a PostgreSQL workspace.

With native reads disabled and network and subprocess calls blocked, the
bundled `ProviderService.status(check_codex_account=False)` gave these results.

| Input to the installed reader | Observation |
| --- | --- |
| Empty state apart from packs | 0/3 ready |
| Deliberately invalid key markers | Claude and Google reported local readiness. Codex reported `key_not_enrolled`. |
| Add a disposable nonempty CLI enrollment record | 3/3 locally ready, without validating any account |
| Withhold each activation file in turn after loading all packs | 0/3 ready in that process on each trial. The loader rechecks the full set of loaded packs. |
| Restore the same bytes after each refusal | 3/3 locally ready each time |

In the separate installed Settings journey with controlled responses, a
successful Codex sign-in left the connection unchecked. Failed verification
cleared Codex readiness without disturbing Claude. A delayed, earlier ready
reply could not override a newer sign-in. Only an explicit fresh connection
check restored the ready indicator.

For REL-040, obtain permission for a disposable account, selected model,
effort, lane, request count and spend limit **before** a live check for each
provider. Verify account and connection separately in Settings. Check the
remaining budget before admitting one synthetic task, then join its run to
the model, source IDs, validated result, receipt, usage and any unresolved
charge. Stop on unknown settlement. Record only non-sensitive outcomes.
No live generation, compatibility or billing claim follows from these rows.

### Credential failures

- The bundled interpreter and database passed 50/50 checks in
  `scripts/qa/native-credentials-e2e.py` with its owned helper. These included
  stale writes, exact rollback after a batch failed, unknown inspection,
  orphan writer custody, migration replay, concurrent login refusal and
  preservation of prior authentication after a failed verification. Namespace,
  API and PostgreSQL cleanup passed. The first startup hit the host's shared
  memory limit at database initialization. The isolated rerun passed after
  browser clusters exited.
- On the source candidate, `codex-account-gate-e2e.py` passed 18 checks with
  a local app server double, including refusal before thread creation and
  successful managed refresh. `codex-terminal-settlement-e2e.py` passed both
  post-start failures. A terminal error recorded failed with cost unavailable.
  Disconnect recorded uncertain with cost unresolved. Neither invented usage.
- Existing [#1520 CI](https://github.com/ebarti/JobCtrl/actions/runs/49452732284)
  tested merge `a6717f18a` (head `ae3c11b99`, base `50399c63d`).
  [Windows 2025](https://github.com/ebarti/JobCtrl/actions/runs/49452732284/job/152231126048),
  [macOS 15](https://github.com/ebarti/JobCtrl/actions/runs/49452732284/job/152231126113)
  and [Ubuntu 24.04](https://github.com/ebarti/JobCtrl/actions/runs/49452732284/job/152231126125)
  each passed 22 checks with a real disposable native namespace and verified
  cleanup. Helper checks passed 40/50/50 respectively.
- On [#1655 Windows attempt 1](https://github.com/ebarti/JobCtrl/actions/runs/48205589986/job/147968882087)
  (merge `934689982`), all 40 helper checks passed. The first native inspect
  took 15,141 ms and `initial_metadata` failed with `ReadTimeout` before any
  native pass. On a [fresh runner at the same head](https://github.com/ebarti/JobCtrl/actions/runs/48205589986/job/147978381223)
  initial absence took 4,766 ms and 22 checks plus cleanup passed. The first
  timeout's cause and recovery in the original environment are unresolved.
  On [#1661](https://github.com/ebarti/JobCtrl/actions/runs/48440649316),
  the cancelled macOS attempt supplies no native pass. Its
  [rerun](https://github.com/ebarti/JobCtrl/actions/runs/48440649316/job/148800810130)
  passed 50 helper and 22 native checks with cleanup.

Actual store lock/denial, interrupted writes and competing native refresh
still need a disposable OS session. Preserve the prior revision, inspect
ownership before retry and verify cleanup on that same machine. The helper
allows controlled faults. The hosted native runs qualify their own OS stores.

### Recovery and accepted output

The source-built `node scripts/qa/native-lifecycle-e2e.mjs --suite recovery`
run with Go 1.26.4 and a local fixture payload passed 7/7 in 59.415 s.
The supervisor replaced the API in 4,112 ms and worker in 4,747 ms without
changing the database or supervisor. Interrupted read-only work settled once
with its original run and workflow IDs. Repeated failure kept the cause and
required manual restart. Stop during backoff prevented replacement. The port
was released and zero execution receipts remained. Launcher SHA-256
`ce193aa05df689b47e85eae8ab7c2064efe69061107e8ca0e118319e3a10b5f7`,
installer `a8ab23064f39102f816e55f12c465ba44b1d4c5a2bc06caebf81802a5e882295`.
The separate [hosted recovery run](https://github.com/ebarti/JobCtrl/actions/runs/49452732284/job/152231126161)
recorded 8,719 and 9,331 ms respectively.

On both the installed and source candidates, suspending the owned PostgreSQL
cluster made health unavailable. Resuming it restored access to the saved job.
With a provider request in flight, a logical backup retained running and
pending records. CLI, API and worker refused the restored copy on another
database, leaving those records unchanged. No extra model call occurred.
The original database retained the succeeded action. The harness used
`pg_restore --exit-on-error --single-transaction --no-owner --no-acl`
on an empty scratch database. This completes the [documented inspection
path](../../user/data-and-safety.md#back-up-and-restore). Activating a source
archive as a complete workspace is unsupported.

Six installed export cases covered text order, wrapping, cross-page spacing
and refusal of faulty renders. Visual inspection of all three A4 pages of
the long-role PDF in Poppler found no clipping or overlap. The first role
continued onto page two and the next role continued onto page three, with
headings attached to content. The native clipboard proof below remains
limited to the earlier one-page specimens. No paper print was observed.

### Platform and upgrade boundaries

The [supported upgrade](../../user/getting-started.md#updating-a-v0-5-0-workspace-to-v0-6-0)
is a stopped v0.5.0 Python workspace to v0.6.0. Preserve its SQLite source,
Temporal history and owned files. After PostgreSQL activation the SQLite
rollback path is refused. Recovery requires the coherent stopped backup or
forward repair. The signed transition and separate public acquisition checks
above cover hosted Apple silicon on macOS 15. The native fixture rollback
results below apply to compatible paired generations. The provider-reader
refusal does not imply database downgrade support.

Open checks include a fresh user machine at the macOS 15 floor with a
released installer containing the restrictive-mask repair, an in-place
Homebrew migration of a populated predecessor, and first startup on a clean
development host. Inspect identity, file bindings, accepted bytes and
unresolved work after migration. Windows and Linux native credential checks
do not qualify a bundled distribution there.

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

## December 17 follow-up

The public v0.6.0 arm64 payload and locked Codex pack completed one
authorized `gpt-6.2-sol` Low request through the Profile coaching route in
12.82 seconds. Account verification, model availability, weekly allowance
and Profile lane admission passed. The one successful gateway receipt
matched the persisted determination ID and input fingerprint. No Profile or
approved wording changed. The subscription receipt supplied token counts
but no dollar amount. The token preflight is an admission estimate. No
retry was issued.

The independent observer stopped when it compared the namespaced
`profile.required_bullet_coaching` operation to the local
`required_bullet_coaching` kind. A separate installed synthetic run passed
the corrected check and the remaining citation assertions. The live result
has no independent citation audit or human quality assessment. Other
providers and tasks need separate authorization.

The source credential journey passed 52 checks locally with the owned
helper, including a failed pre-delete read, HTTP 503 and exact recovery.
The hosted Linux path in
[`native-credentials-e2e.py`](../../../scripts/qa/native-credentials-e2e.py)
additionally denies the native client's access to a private socket, then
pauses the owned Secret Service through the read deadline in a separate
trial. Each must preserve the value, metadata, revision and event count
before the explicit deletion retry. Only a passing hosted native run
qualifies those paths. They do not simulate an interrupted write or a
locked macOS Keychain.

The installed three-page A4 specimen also passed an automated PDFKit
selection through a private AppKit pasteboard into an `NSTextView`.
The pasted text matched the entire selection. All 24 ordered content
checks passed, including every milestone and the cross-page summary.
Preview's Copy command and a physical print remain separate checks.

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

December 16 evidence key for the table below. **Installed** means the public
v0.6.0 local run above. **Release shard** means the unsigned macOS 15 arm64
candidate from [the signing workflow](https://github.com/ebarti/JobCtrl/actions/runs/48214910670).
The four archived `qualification.json` reports matched the installed Chromium
listing from `f06c935c9` exactly, with 558 distinct passing IDs, no omissions
or duplicates. All four bind archive
`214974042e3eed9a56e5374103e99f6441682f29faaca095bc0bd5d6f75d9a10`
and manifest `ab6434a1d17a766b8e4186846dd818f4843006db5e89ca21898755510a80c8e5`.
The listing identifies the cases. The reports establish the passes.

**Hosted native** means the synthetic Darwin payloads in #1520 CI described
above. The archived results show [21 lifecycle](https://github.com/ebarti/JobCtrl/actions/runs/49452732284/job/152231126161),
[eight custody](https://github.com/ebarti/JobCtrl/actions/runs/49452732284/job/152231126085)
and [five reduced-feature](https://github.com/ebarti/JobCtrl/actions/runs/49452732284/job/152231126234)
checks passed with zero remaining execution receipts in each partition.
An unresolved case has no qualifying observation for the stated failure.
Earlier scenarios and test names alone receive no credit.

| Historical case | Current owner and acceptance |
| --- | --- |
| REL-012 | Applications Gmail OAuth. [Signed replay failure and source recovery](#december-19-gmail-callback). No account connected. |
| REL-013 | Applications. Installed rehearsal refused a changed source, retained the failure on reload and sent nothing. Release shard 4 passed `submission-uncertainty` with a controlled sink. Worker replacement left one intent, one send, verification required, reset refused and accepted PDF unchanged. Callback versus send cancellation ordering remains open. |
| REL-DECLARATIONS | Profile attestations, Settings defaults and Applications readers. [Two installed failures and source recovery](#december-19-application-declarations) covered stale and failed saves, unknown answers, extension autofill and screening. Separate Settings default-policy failures remain open. |
| REL-019 | Discovery. Installed and source `search-preferences` passed. Dropping the real 202 response, then reloading, recovered the admitted ID. Exact Stop cancelled that run with one board request, one run and zero model calls. |
| REL-020 | Extension token persistence. Installed `extension-runtime` returned 503 when a directory obstructed token rotation. Restoring the original file retained pairing. Successful rotation revoked the old token. Capture replay survived worker restart. Interruption inside a file write remains open. |
| REL-021 | Discovery. Installed preferences, board opt-ins and missing or refused board credentials passed with controlled sources. Spain, work-model and unknown-state behavior across all retained boards remains open. |
| REL-022 | Jobs visibility. Release shard 4 re-observed the same posting under a matching search. Search-hidden returned to active, operator-hidden stayed hidden and neither created another job. Shard 3 retained accepted bytes through delete and restore. [Combined restore and re-observation](python-journeys.md#december-19-recovery-and-publication) failed for the Search-owned hide in v0.6.0 and passed on corrected source. An older missing receipt cannot be reconstructed. Archived replay is separate. |
| REL-RESOLVER | Applications. [Rehearsal cancellation](#december-19-rehearsal-cancellation) covers the current browser owner. The old authenticated tab resolver is retired. |
| REL-031 | Preparation. Installed and source selected-job retry reconciled a lost reply and preserved its sibling. The former broad CLI retry is retired. |
| REL-032 | Supervisor, API and DBOS worker. Recovery passed on the December source fixture and hosted native. Installed worker replacement retained identity and saved work. A queued Stop left the next run unaffected. [Signed v0.6.0 spawned a replacement during Stop](#december-19-native-recovery). The corrected source refused that spawn. Temporal is retired. |
| REL-033 | The former optional trace exporter is retired from the current product. Doctor reports configuration only. The standalone adapter span has no application caller and the Python runtime installs no exporter or flush queue. There is no current exporter shutdown guarantee. Reopen this test if export returns. |
| REL-034 | Preparation cohort. Installed refusal, cancellation, SQLite history import and worker loss after receipt settlement passed. Retained-history versus missing-file diagnostics remain open. |
| REL-PROGRESS | Discovery. Installed Jobs showed active and queued Fit work during acquisition. Traversal units and unknown totals across providers remain open. |
| REL-039 | Model admission. Installed weekly reserve interruption, ambiguous and stale replies, and refusal with unresolved usage under finite limits passed. External invoice limits are outside this proof. |
| REL-040 | Settings and model gateway. Installed pack and metadata checks passed. One configured Codex Profile task succeeded as recorded in the [follow-up](#december-17-follow-up). Other tasks, Claude and Google remain open. |
| REL-041 | Managed Codex login. Installed helper fenced concurrent login and preserved prior state on failed verification. Source SDK checks separated terminal failure from unresolved disconnect. Real overlapping refresh and login with isolated native storage remain open. |
| REL-042 | Stopped credential migration. Hosted native reduced-feature suite passed a single revision and event with idempotent retry using a synthetic store. Real interrupted writes and a competing native process remain open. |
| REL-045 | Fit and Requirements. Installed invalid decisions, foreign and non-verbatim citations, stale revisions and a Profile edit during qualification preserved accepted scores. Six prior-receipt cases covered exact, changed effort/source, invalid evidence and unsettled authority. [Independent posting and requirement-binding changes](python-journeys.md#concurrent-changes-and-transaction-rollback) during qualification and cancellation also refused publication. Simultaneous changes remain separate. |
| REL-046 | Interviews. Release shard 2 passed source-owned notes and reviewed learning activity in `optional`. [Changing the posting during final review](python-journeys.md#concurrent-changes-and-transaction-rollback) blocked adoption, preserved stale accepted work and allowed a fresh retry. |
| REL-047 | Résumé publication. Installed `approved-wording-drafts` refused conflicting vacancy sources and a manual application recorded during PDF render. Failed refreshes, editing, deferral and rejection retained the accepted PDF. |
| REL-051 | PDF export. Installed extraction, three-page visual inspection and private pasteboard readback passed. Earlier one-page desktop checks cover Preview copy/paste. Multi-page Preview interaction, other templates and printing remain open. |
| REL-052 | Artifacts. Hosted native rejected missing and replaced accepted PDFs before rollback. Installed failed refresh retained the accepted export. Transfer interruption and exact restored artifact readback remain open. |
| REL-053 | Legacy résumé-only migration retired. Hosted native imported the admitted Python SQLite workspace and verified the source event through PostgreSQL. Full Profile transfer has separate scope. |
| REL-060 | Jobs attention and dashboard. Installed stale Fit cohort opened and reloaded without starting work. The [workspace switch](../../../apps/web/e2e/journeys/shared-event-stream.spec.ts) passed three consecutive source runs with two tabs. Both old Search and URL import reads returned workspace_changed and required reload. Late responses across selected-evidence readers remain open. |
| REL-061 | Clipboard and browser-local state. Installed accepted-material handoff copied the selected generation and rejected mixed revisions. [The published build failed two quota checks](#december-19-browser-storage). Corrected source passed named views, density, columns, theme and sidebar persistence after retry. The same section records approved draft copy recovery and the contact import fix. Extension storage is tracked in REL-062. |
| REL-062 | Extension capture. Installed concurrent refusal and restart replay kept the canonical job. [Local discard, clear refusal and lost reply passed](#local-extension-queue). Server dismissal of a predecessor record is still open. |
| REL-063 | Jobs and Preparation. Installed mixed retry recovered the cancelled sibling and retried refused Requirements. Release shard 2 fenced bulk deletion to the reviewed selection. Other bulk owners still need mixed-outcome proof. |
| REL-READS | Core React and extension query boundaries. Route-level existing journeys do not establish failed/stale behavior for every reader. Audit each affected current reader with the real failure response. |
| REL-VISUAL | React. Installed 27 primary surfaces across four viewports, auxiliary and operational screens and all ten appearance palettes passed in Chromium. Human keyboard, assistive technology and device observations remain with [#1136](participant-workflows.md). |
| REL-065 | [Managed provider packs](https://github.com/ebarti/JobCtrl/issues/1139). Safe refusal passed for all three v0.6.0 activations in the published v0.5.0 reader. Activation bytes survived and v0.6.0 read them again. |
| REL-066 | Launcher. Hosted native refused changed pairs, unresolved receipts and settlement during drain. Recovery after failed start preserved live state. Disk exhaustion and write denial remain open. |
| REL-067 | Permanent deletion. Release shard 2 `jobs-query` observed committed deletion, canonical 404 and pending file cleanup with a hard-linked PDF. Retrying the same request after removing the obstruction finished cleanup. An abrupt commit-boundary interruption remains open. |
| REL-068 | PostgreSQL backup. Hosted native verified coherent readback, rollback and previous-generation retention. Installed and source passed scratch inspection and refused replay on another database as required. Source archive activation is unsupported. |
| REL-069 | Permanent deletion. Release shard 2 proved cleanup replay after an acknowledged commit. [Both public routes rolled back on a deferred constraint](python-journeys.md#concurrent-changes-and-transaction-rollback). Dropped dispatch and a lost bulk response preserved the reviewed cohort, one event and the unselected peer across restart. |
| REL-070 | Protected signing and release acquisition. Published v0.6.0 passed signed transition from v0.5.0 and public acquisition on hosted macOS 15 arm64. The source fix for the restrictive-mask refusal passed the compiled local lifecycle and acquired the same signed v0.6.0 archive under that mask. |
| REL-071 | Source PostgreSQL tools, Python server and DBOS executor. The native harness and standalone doctor probe demonstrate local composition with locked dependencies on 27.2.1. Clean-machine start from the documented developer workflow is a separate result. |

Keep qualification open for the remaining native credential fault cases,
provider routes and unresolved incident-specific proof above.
Use [Reliability & QA](../../local-reliability-qa.md) and
[Doctor diagnostic coverage](doctor-diagnostics.md) for the applicable
entry points.
