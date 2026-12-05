# Materials and Auditability

The accepted transformation assigns resume documents and exports to Resumes,
profile facts and approved wording to Profile, qualification and wording
coverage to Fit, and requirement meanings to Requirements. Implementation and
integrated parity are in progress. See [tailoring](tailoring.md) for the
composition contract and [locale variants](material-locale-variants.md) for
translation and export authority.

The manual application handoff uses the acceptance ID, revision ID, accepted
document checksum and registered PDF bytes as its authority. Clipboard text
comes from the same literal printed-section projection used by the PDF audit.
The ZIP includes only requested accepted files and their checksums. Missing
files and mismatched identities stop the read, and stale or unknown source
state stops new packet exports.

## Canonical Employer Analysis

Employer analysis and optional company research are source-bound inputs, not
candidate facts. Their owning feature must preserve the source, version,
identity, uncertainty and decision provenance supplied to downstream consumers.
A missing or failed refresh must not make old analysis appear current or erase
an accepted artifact. Use the public company or job snapshot rather than
reading another feature's private tables.

## Source-Bound Claim Verification

The evidence and meaning of a claim are established by strict, cited model
determinations over the relevant sources. The application checks source and
revision identity, output structure, approval and other mechanical constraints;
lexical overlap, word lists and regexes do not decide support or equivalence.
The model gateway performs lane/spend preflight and records provider, model,
prompt and input provenance. Readers join recorded IDs rather than reinterpreting
text. Missing authority, invalid output, stale sources and provider failures
must be explicit and cannot replace accepted work.

The resume's coverage manifest records requirement, approved wording and source
IDs used for the actual assembled document. A wording gap describes the
chosen document, not a deficiency in the person. Review findings and user
acceptance have separate records and statuses.

## Stored Interview Preparation

Interviews owns its catalog, preparation, selections and independent notes.
Selected questions and accepted Profile evidence are bound to their revisions;
an explicit empty evidence selection stays empty. Unsupported claims remain gaps.
A failed refresh preserves accepted preparation and independent note history.
Notes or activity never silently become Profile facts, Fit evidence or an
application submission. The migrated product must retain existing interview
capabilities; parked expansions remain outside this transformation.

The Interviews feature reads its six preparation methods and 37 set introductions from a packaged editorial asset compiled from the same source documents as the portable export. Individual imported cases retain their source key and staged probes.

Job-scoped round workbooks retain immutable list revisions and stable question identifiers. Each question stores its own source label, direction, authored cue, practice-set or catalog binding and selected confirmed evidence snapshots. Compare-and-swap writes share the Jobs deletion transaction boundary. Historical views resolve the saved revision and explicit source IDs. An empty selection remains empty when linked cards enter preparation.

The rehearsal cursor and append-only attempt turns reference an immutable workbook edition. Debriefs have independent versions with stable speaker-turn IDs and optional links to a saved preparation generation. Provider review runs through `interviews.review_round`. Admission binds the source digest and model-input fingerprint. The interview lane and the gateway's operation receipt guard model execution. Publication rechecks the active subject and canonical receipt in one transaction. Reads resolve the persisted receipt and its exact source quotes. Removing a job cascades through round editions, rehearsals, turns, debriefs and feature-owned review rows. The shared model gateway independently retains its model/accounting audit, including feedback output.

## Accepted Editable Export

Resumes owns editing, rendering and accepted artifact identity. An approval is
bound to the exact document and source versions. Accepted HTML, PDF, TXT or
DOCX outputs, where supported by the migrated feature, derive from that
accepted snapshot and are opened through owned metadata. A failed edit,
render, review or export cannot truncate or replace the previous accepted
artifact or bytes. Real renderer and export behavior require integrated proof.

## Reviewed Locale Variants

Translation and its review are linked to an accepted source and explicit source
and target locales. Review and acceptance are revision-bound; uncertainty and
unsupported terminology remain visible. See [locale variants](material-locale-variants.md).

## Reviewed Screening Answer Ownership

Applications owns screening-answer revisions and exact-payload approval. A
resume or locale approval does not itself approve an application action.

## Optional Company Briefings

Companies owns independent research and explicit company identity; consumers
use its public snapshot when available. Absence of a briefing must not make
manual Jobs unusable. Source and refresh failures remain visible rather than
fabricating company facts. Local watch intent is keyed by the same confirmed
company identity and revisioned independently of the link. Workspace
projections read each linked job through the public Jobs snapshot port. The
watch write changes only Companies state and its event.

<a id="cover-letter-generation-policy"></a>
The earlier letter-generation policy is retired by the transformation; no
letter artifact or application attachment is part of the target contract.

## Initial drafts waiting for an approved wording choice

Preparation records the original eligible first-compose input and ambiguous
achievement IDs when Profile requires an explicit current wording. The Profile
choice transaction identifies affected waits and queues a durable continuation
after the last choice. It checks the original representative, posting hash,
Requirements revision, Profile facts and requested cutoff against the current
accepted Fit. Resumes publishes the initial revision, verified PDF and delivery
receipt together behind the application and existing-document guards. A
restart can read that receipt. The original preparation steps stay sealed.

During an ordinary Search, an uncommitted first composition can rebind to an
advanced Profile snapshot. The same Search checks its vacancy, posting, current
Fit and saved cutoff again before it composes. An approved wording change
outside the selection's offered evidence leaves that decision current. The
original compose operation retains a paid selection for each exact set of
offered inputs, including after a model settings change. When another Search
paid for the same selection, the new Search records a reference to that
receipt. Model usage stays attributed to the original call. Each automatic
retry requires changed composition inputs and an advanced Profile revision.
The application and existing-document guards run before publication.

When a Search worker restarts after committing a draft or PDF, its recovery uses
the exact résumé revision already produced for that job and search. A recalculated
Fit must still clear the search cutoff. If the renderer changed, Resumes checks
the historical file's source binding and audits its original bytes before
delivery. A new Prepare can select achievements again. An explicit baseline
copy uses the current approved Profile, while older accepted files keep their
revision. Tailored refreshes merge compatible editor formatting with updated
source text. A conflicting edit leaves the previous document available for review.

## Professional positioning drafts

Resumes owns individual headline, About and pitch drafts in a separate
PostgreSQL table. A durable action binds each draft to the selected Profile
source IDs, confirmations, exact revisions and texts, the versioned Jobs
posting and the frozen model selection. The target supplies writing context.
The verifier receives the candidate evidence and every exact generated claim.
A proposal requires a supported determination and bound evidence for each
claim. Every numeric metric must appear in full inside a verbatim quotation
of its selected source, including its sign and percentage marker when present.
The same check applies to earlier drafts at decision and export time.
The stored gateway receipts, exact review decision and input snapshots
bind acceptance and TXT export. Job deletion removes the associated drafts.
API and CLI history reads start no inference. See the [workflow](../user/materials-and-tailoring.md#reviewed-professional-positioning).
