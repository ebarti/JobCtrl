# Resume Tailoring Contract

The accepted [transformation](../plans/2026-11-06-python-transformation.md)
replaces per-job writing and layered mandatory judges with composition from
user-approved wording. This is the **target under implementation**, not a
claim of integrated behavior or measured performance.

## Ownership and inputs

Profile owns the full authored baseline, facts, evidence, source attachments,
confirmations, preferences, wording text and user approval. Jobs supplies the
versioned posting. Requirements owns source-bound qualified meanings,
occurrences and equivalence decisions. Fit owns person/evidence qualification,
user corrections and recorded relations between requirements and approved
wording. Resumes consumes those public snapshots to compose and render a
document; it does not read the other features' private tables.

Profile retains the exact approved text, source revisions and approval receipt for
each wording. A separate, versioned choice identifies the current approval for
each achievement. A legacy achievement with one valid approval can be used
immediately. When multiple approvals exist without an explicit choice, Profile
shows them for confirmation and composition identifies the affected achievement.
Previously saved documents retain their chosen wording and approval IDs.

## Achievement selection and document composition

The global résumé and baseline copies include every achievement. All modes
retain every role and baseline section, including education and languages.
For a tailored résumé, JobCtrl joins the job's assessed requirements to
achievement IDs cited by Fit and current approved wording relations. A generic
Profile citation cannot select unrelated bullets. Missing and blocked
qualifications create no bullet. When several achievements could support the same requirement or achievement links are missing,
one request compares the offered examples across all affected Skills and Professional
Experience requirements. It prefers the strongest distinct evidence and can reuse one
example across requirements.
Each decision cites the offered requirement and exact wording. An empty decision
is valid. Selection has no page target, bullet quota or effect on the Fit score.
The workspace reuses a validated receipt for identical inputs. New requests
constrain wording IDs to the offered inventory when it fits the provider schema.
If a paid response omitted characters from a baseline wording ID, the selector
can resolve the original choice when the selected achievement has one eligible
wording and the model quoted its entire text exactly and uniquely among the
offered wordings. The revision records the returned ID, resolved ID, approval
and wording revision alongside the original receipt. Conflicting IDs and
ambiguous wording still fail validation.

The revision records each decision, its Fit or model authority, and the selected
and omitted achievement IDs. Composition displays selected bullets in Profile
order using their current approved wording. Optional wording coverage remains
a separate claim. Older revisions retain their stored selection and files.

Confirming a wording and recording draft work share a PostgreSQL transaction.
Selected achievements, newly available ones, and changed wording that previously
needed model selection identify potentially affected drafts. The worker coalesces pending approvals for each draft, reads the latest
Profile choices, retains the draft's presentation settings and verifies the PDF
before publishing its new revision. A change touching an edited field identifies the conflicting section for review.
When edits affect other fields, the current editor retains them and points to a
separate verified revision that contains only approved text. Search rechecks
the effective default template, manual presentation, selected approvals and
rendering contract before reusing a PDF. An explicit per-job template remains
bound to its chosen version. A failed render leaves the previous revision and PDF available.
Before Search publishes or delivers a PDF, it verifies the representative vacancy,
posting revision and source hash, effective Fit revision and cutoff, and current
Profile inputs. The same checks apply when Search renders an earlier manual draft.
Publication also checks the draft revision and whether Applications holds a submit
intent or confirmed application. The same
writer lock serializes submission and publication.

## Review and acceptance

Exact approved wording, source identity, revision and structural checks are
mechanical and mandatory. When existing evidence resolves the selection, preparation assembles
the approved wording and renders the PDF without a model call. The user can
accept a mechanically valid, source-bound PDF directly. They can also request
one advisory coherence review of the assembled document. Its findings leave
the document unchanged. If a requested review has findings, fails or times
out, the user can explicitly override its result. Review status, findings
and acceptance are distinct records. A failed or canceled refresh, model call,
render or export preserves the last accepted artifact and its bytes.
Legacy-generation requirement or Fit records cannot establish current
composition readiness. Historical accepted artifacts retain their original
bindings and bytes while a successful explicit refresh establishes current
authority; an ordinary read cannot refresh or replace them.

The renderer audits its own final PDF bytes before writing a registered file.
The expected text comes from the bound document in the selected template’s
section and field order. It allows the renderer’s explicit date and heading
formatting, print decorations, line wrapping and Unicode canonical equivalence.
Every source span must remain in sequence with its word boundaries intact.
The default print font embeds one complete fixed Geist face per weight so a
word can mix basic and extended Latin letters without switching PDF fonts.
These faces use weights 400, 700 and 800 of the OFL-licensed Geist from
[Google Fonts at the pinned revision](https://github.com/google/fonts/tree/87a44ad3d4535f7b3a5a715a08e8944f144afd06/ofl/geist).
The browser editor uses the same regular face for its selectable layer and
encodes each visual line with its source spaces.

The audit also inspects PDF text-paint commands on the generated white page,
including invisible rendering modes, zero opacity, white ink and Form XObjects.
An unsupported paint state or an extraction limit makes verification unavailable.
Page geometry, occlusion and assistive-technology reading order have separate
qualification. The text audit does not certify third-party ATS behavior.

Baseline-copy/off mode remains available and makes zero resume model calls.
Rendering, editing, review, acceptance and locale export belong to Resumes.
The [materials reference](materials.md) covers provenance and other material
owners; [locale variants](material-locale-variants.md) covers translation.

## Local Application Boundary

HTTP, CLI and durable workers invoke the same Python feature application
services. Feature routes, stores and actions remain under implementation. No
Fastify business writer or JSON-RPC forwarding bridge remains at cutover.

<a id="attempt-loop-and-candidate-selection"></a>
<a id="bounded-persona-diagnostics"></a>
<a id="validation-layers"></a>
The earlier mandatory attempt loop, persona diagnostics and multi-stage judge
are superseded by deterministic composition, mechanical fences and the optional
advisory review described above.

## Outreach Draft Gates (Reused Materials Stack)

Outreach is a separate owner. Draft generation or review does not authorize a
send. It must bind its determination to canonical source snapshots, preserve
approved content on failed refresh and require current explicit authorization
for an external action. No particular shared legacy materials implementation is
required.

## Outreach Publication Boundary

Before publishing or approving a draft, Outreach rechecks the exact canonical
inputs and expected revision. A conflicting save or changed source prevents a
stale proposal from replacing the accepted draft. An uncertain external send
is recorded honestly and must not be automatically repeated. See
[security](../developer/security.md) and the
[feature ownership map](domain-model/strategic.md).

## Verification

Proof requires the actual application, API, SQLite, worker and renderer with
controlled external provider/model boundaries and owned synthetic state. Check
complete baseline retention, stable selection, source and approval conflicts,
person-fit independence from wording gaps, review overrides, zero-call off
mode and last-accepted preservation. Completion awaits integrated E2E evidence.
