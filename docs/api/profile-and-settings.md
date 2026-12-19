# Profile and Settings API

The Python transformation is in progress. Profile and foundation adapters own
their respective HTTP contracts; this page states target semantics, not a
verified exhaustive wire schema. Read the current feature implementation and
exercise the composed application before relying on a specific route.

## Candidate Profile

The Profile feature owns facts, source attachments, evidence, confirmations,
preferences, the complete authored baseline and wording text/approval. It imports
no Fit or Requirements implementation. Other owners consume immutable public
snapshots and source/revision guards.

In `application_attestations`, the fields `age_18_plus`,
`background_check_consent`, `felony_conviction` and
`previously_worked_at_employer` accept JSON booleans or `null` (unknown).
Omitted answers default to unknown. Values inside the `additional` object
may also be text. `application_preferences.how_heard` accepts text.
Invalid types return 400 `invalid_profile` without advancing the version.

Older Profiles with malformed declarations remain readable via
`GET /v1/profile`. Until corrected with a versioned save, extension
autofill returns 409 `application_declarations_invalid`. Screening
reports that code in `sourceFailure`, with no current facts or binding.

The saved document has `resume.language_entries`, defaulting to `[]`, with
authored rows `{id, language, proficiency}`. Entry IDs are stable across edits.
`GET /v1/profile/sources` exposes each as `kind: language`, with
`path: ["resume", "language_entries", id]`, the literal canonical row text and
its `record`. Use the returned opaque `source_id` and revision. No Skills group,
achievement text or attached source is promoted to a Language / Proficiency
entry. Fit uses only these structured language sources for language demands.

The public baseline document projects the rows as `languages`. Baseline HTML,
Plate, text, PDF, DOCX and supported locale exports retain nonempty entries.
Plate gives language and proficiency their own semantic field bindings. Existing
four-section templates remain valid and render Languages without rewriting the
saved template. An absent/empty default does not advance an older Profile
revision or change a prior accepted document projection.

The saved document also supports `resume.credential_entries`. Older Profiles
may omit this field. Profile forms show an empty list in that case.
Each row has a stable `id`, a nonblank `name`, and authored `issuer`, `status`
and `validity` text. Empty optional values mean unknown. Its source is
`kind: credential` at `["resume", "credential_entries", id]`. The public
baseline document projects nonempty rows as `certifications`; the renderer
includes that section for existing templates.

| Route | Contract |
| --- | --- |
| `GET /v1/profile` | `{ok, profileVersion, profile, style, templateText}`; initialized profiles also expose `factSemanticsVersion` and `wordingRevision`. |
| `PATCH /v1/profile` | Requires `expectedProfileVersion` (`null` for creation); accepts `profile`/`profileText`, `style`/`styleText`, and/or `templateText`. |
| `GET /v1/profile/sources` | `{ok, profileVersion, sources}` with stable `source_id`, `revision`, literal `text`, `kind`, provenance and confirmation status. |
| `POST /v1/profile/proof-export/preview` | `{expectedProfileVersion, facts, redact}` produces the exact local text preview and a `previewToken`. |
| `POST /v1/profile/proof-export/download` | Repeats the reviewed selection and `previewToken`. Returns the reviewed text and records a local source and digest audit event. |
| `POST /v1/profile/sources` | `{expectedProfileVersion, source}` adds or revises owned supporting evidence; attachment bytes require their SHA-256 digest. |
| `POST /v1/profile/sources/{source_id}/confirmation` | Requires `expectedProfileVersion`, `expectedSourceRevision`, `exactText`, and `decision: confirm\|reject\|defer\|dispute\|cannot_confirm`. The latter two apply to canonical achievement evidence. |
| `GET /v1/profile/sources/{source_id}/history` | Returns exact saved text and status for each achievement evidence revision, plus the append-only review decisions and the revisions they reviewed. |
| `GET /v1/profile/wording` | `{ok, profileVersion, wordingRevision, roles, variants, proposals}`. Every role retains ordered achievement IDs and its baseline variant IDs. |
| `POST /v1/profile/wording` | `{expectedProfileVersion, achievementId, text, sourceRefs}` creates a pending manual variant. Optional `replacesVariantId`, `replacesVariantRevision` and `intendedRequirementIds` retain a proposed revision's lineage and user intent; intent is not assessed coverage. |
| `PATCH /v1/profile/wording/{variant_id}` | `{expectedProfileVersion, expectedVariantRevision, exactText, text}` edits only a current pending draft, retains its prior revision and refuses reviewed wording. |
| `POST /v1/profile/wording/{variant_id}/decision` | Requires `expectedProfileVersion`, `expectedVariantRevision`, `exactText`, and `decision: approve\|reject\|defer`; returns the refreshed library. |
| `GET /v1/profile/wording/{variant_id}/history` | `{ok,revisions}` joins retained exact wording revisions and the current revision; it does not approve or restore text. |
| `GET /v1/profile/recovery` | `{ok,profileVersion,roles,achievements}` inventories removed experience from retained Profile versions. |
| `POST /v1/profile/recovery/restore` | `{expectedProfileVersion,sourceProfileVersion,kind: role\|achievement,id}` restores only the selected absent record into the current Profile with its original identity; a missing parent role must be restored first. |
| `POST /v1/profile/import-resume` | `{filename, pdfBase64, importProfile?, importStyle?}` extracts a recorded draft with `source.attemptId`, `determinationId`, observed style and the original base Profile version. |
| `POST /v1/profile/target-role-suggestions` | `{expectedProfileVersion, maximumSuggestions?}` requests 1–5 source-bound, unselected model suggestions; no search consent is inferred. |
| `POST /v1/profile/required-bullet-suggestions` | `{expectedProfileVersion, maximumSuggestions?}` requests 1–24 source-bound coaching findings, joining actual achievement IDs and saved positions. |
| `GET /v1/profile/preview.html` / `.pdf` | Render the complete saved baseline with the effective structured template through the public Resumes renderer with zero model calls. Reading a preview preserves any stored legacy template text. Slash-form preview aliases are also retained. |
| `GET /v1/profile/legacy-evidence` | Inspect original/current cells, conflicts, historical receipts and exact review tokens. |
| `POST /v1/profile/legacy-evidence/recover` | `{expectedProfileVersion, bundle}` inventories a retained legacy Profile export without replacing authored facts. |
| `POST /v1/profile/legacy-evidence/decision` | Exact source confirmation fields plus `sourceId` and `token`; only `confirm` or `reject` is accepted. |

A source reference is `{source_id, revision}`. Confirmation is `confirmed`,
`authored`, `unconfirmed`, `review_required`, `rejected`, `deferred`,
`disputed` or `cannot_confirm`. The last two stay attached to the same canonical
evidence ID as text changes or the source is restored. They exclude the evidence
from new assessments and wording. Confirm or reject the exact current revision
to resolve the review. Authored baseline data is distinct from independently
confirmed evidence. Incoming
`user_confirmed` or `confirmation_review_required` flags cannot manufacture or
clear persisted authority. Wording status is `approved`, `pending`, `rejected`,
`deferred` or `stale`. An approved variant carries an exact `approval_id`,
`revision`, text and source references; readers rejoin the recorded approval.
Canonical source and derived baseline-wording IDs are opaque hashes of a
namespace and an explicitly ordered identity tuple, including the Profile ID.
Readers use returned IDs and source `path`/`role_id`/`evidence_id` metadata;
they never reconstruct composite IDs from punctuation in authored identifiers.
A new attached source's caller-supplied intake ID is retained exactly as
`authored_source_id`; use its returned canonical `source_id` for later edits or
confirmation. Raw authored role, evidence and achievement IDs remain unchanged.

Before initialization, Profile returns an empty editable draft with
`profileVersion: null`. Source and wording reads return 200 empty collections;
the empty wording library has `wordingRevision: 0`. They do not invent an
experience role or any source/approval authority. Saving an initialized baseline
requires at least one authored role. GET/HEAD readers never enter write paths,
and preview HEAD returns format headers without launching the renderer.

Career-proof `facts` are `{sourceId, sourceRevision, field}` selections from
current, confirmed, supported or verified achievement evidence. Select up to 20
facts using `scope`, `action`, `outcome` or `metrics`, and supply up to ten
literal redaction phrases of 120 characters each in `redact`. Both responses
include `{ok, text, redactionCount}`. Download binds the exact choices and
previewed text to the original Profile snapshot. A changed snapshot, changed
selection or server restart requires a fresh preview. Send both requests to
the same running local API. Each in-process `jobctrl request` invocation
starts its own app and preview session. The audit event retains
the source revisions, confirmation IDs, output SHA-256 and redaction count.

Every mutation compares and writes under the same PostgreSQL transaction as its
committed invalidation. Conflicts return `409 revision_conflict`, with the safe
reason such as `stale_profile_version`, `stale_source_revision` or
`stale_wording_revision`. Validation returns `400`; provider/output failures use
the shared gateway's safe error envelope. No private source/model text enters
SSE. `ProfileUpdated`, `ProfileSourceUpdated` and `ProfileWordingUpdated` contain
only IDs and the committed Profile version. Unchanged Profile saves do not
advance its version or emit an update.

Factual source changes advance `factSemanticsVersion`. Approving or rejecting
wording advances the overall Profile and wording revisions without changing
factual fit. Failed authoring preserves accepted variants and records its
failed request separately. An immutable authoring brief is deduplicated by its
caller-owned `origin_key`; rejected and deferred requests are not regenerated
for each job.

Profile owns revision lineage and exact approval history, not the semantic
decision to maintain another current wording. Fit joins recorded requirement
coverage; user-proposed requirement IDs cannot manufacture it. The current
wording/consolidation contract and its pending integrated proof are recorded in
[the redesign plan](../plans/2026-11-11-original-app-redesign.md).

PDF extraction uses the configured model with verbatim field spans. Import
acceptance rejoins the recorded attempt/determination and selected sections in
the version-fenced Profile transaction. It appends experience/education/skills,
changes only selected personal fields/summary, retains original source bytes and
never creates confirmed achievement evidence. Invalid extraction or acceptance
leaves the saved Profile and draft recovery data unchanged.

Coaching findings retain their exact per-finding `citations`; the response also
retains the recorded root `citations`, `rationale`, `determinationId` and
provider provenance. `GET /v1/profile/determinations/{determinationId}` exposes
the feature-owned recorded request, result, source/Profile revision and gateway
receipt metadata for inspection. A no-model empty inspection invents no receipt.

The one-off transfer API is `features.profile.transfer.export_legacy_profile`,
`export_profile` and `import_profile`. The legacy exporter reads SQLite without
writing and requires a complete `jobctrl.profile-browser-sources.v1` supplement
for import. Known browser-held PDF bytes cannot be dropped; incomplete transfers
return `409 profile_transfer_incomplete` before creating Profile state. Historic
unavailable references remain explicit. Target export/import preserves every
Profile-owned row, source/wording/approval ID and supporting attachment byte.
See [Candidate Profile](../user/candidate-profile.md#preserve-profile-during-the-fresh-state-transition).

## Search Location Bindings

`PATCH /v1/profile` preserves optional
`profile.experience.target_location_bindings`. Each binding has `rowIndex`
(integer 0–99), exact `text`, `provider: photon`, `placeId`, `displayName`,
`latitude`, `longitude`, ISO `selectedAt` and `provenance: user_selected`.
Readers join recorded row index and exact text; repeated display text does not
merge distinct places. Removing a location reindexes retained rows, and changed
text/position drops a stale binding. Older text-only preferences remain
unverified. An accepted Discovery target plan may carry that full binding as the
location row's optional `selectedPlace`.

The browser's explicit place port performs lookup only after **Search map**.
Reads, typing and ordinary saves make no lookup or model request. Structural
binding validation cannot prove geographic suitability, work authorization or
semantic support. The [search guide](../user/discovery.md#saved-search-preferences)
owns the user flow and disclosure.

## Settings and Credentials

Foundation owns the reserved `/v1/settings` and `/v1/credentials` boundaries.
Settings must not expose secret values. Credential mutations, storage and
failure responses must preserve the [security boundary](../developer/security.md).
The Python HTTP server, CLI and workers must use the same effective settings
and canonical feature services, rather than independent business writers.

## Shared Settings Fields {#config-json-field-reference}

Configuration field names and defaults are determined by the integrated Python
settings adapter and revisioned `app_settings` in PostgreSQL. The historical anchor
is retained for deep links; `config.json` is not a second current authority.
Consult the implementation before relying on an old field or restart claim.
Settings and credentials have different storage and disclosure
rules; never put a secret in general settings, events or diagnostic output.

## Provider Endpoint Compatibility

Model operations use the configured provider/model through the shared gateway.
Lane/spend preflight, strict source-bound response validation and provenance are
required. A provider being configured is not proof that a specific model or
operation is available. Failure or invalid output has no lexical fallback.

`PATCH /v1/settings` accepts `codexSharedWeeklyMaxUsedPercent` and
`codexJobCtrlWeeklyMaxUsedPercent`, and `codexEstimatedJobCtrlWeeklyMaxUsedPercent`
with the ordinary `expectedRevision` fence.
Each accepts an integer from 1 through 100. A JSON `null` disables that limit
and is the default.

`GET /v1/providers/codex/subscription-usage` reads the workspace's last local
observation. `POST` to the same path explicitly refreshes the account reading.
Both return `billingMode` and separate `sharedAccount`, `jobctrl`, and `jobctrlEstimate` objects
with the saved limit, usage percentage, source, reason, timestamps and status.
The estimate uses the high end of comparable calibration samples for the
same verified weekly window and counts only receipts in this JobCtrl
workspace. It stops new work when the estimate reaches the configured threshold or attribution is incomplete. The exact policy remains
separate. Unavailable percentages are `null`. Returning to an account with
a lower percentage or changed reset before its previous window ends yields
`weekly_window_unavailable`. Checks expose only the current observation. A check and a settings save each leave the
decision to retry an interrupted task with the caller. [Weekly limits](../user/configuration.md#codex-weekly-limits).

## Discovery Controls

Search targets, source enablement and schedules belong to Discovery even when a
Settings page links to them. A disabled optional feature must not alter Profile
ownership or remove manual Jobs.
