# Resumes

This feature owns composition, exact document provenance, staged edits, advisory
review, acceptance, presentation templates, comments, translations and exports.
`bootstrap.build_feature` registers its real HTTP and durable application entry
points. It reads Profile, Requirements, Fit and Jobs through their public services
and asks Applications whether a submission has frozen a draft. All canonical writes and invalidation events share the workspace PostgreSQL transaction.

## Composition authority

Profile supplies the complete ordered authored role/achievement inventory and
approved wording revisions. Requirements supplies current `requirements-v2`
canonical Skills and Professional Experience IDs. Education and Language demands
remain outside achievement selection. Fit supplies qualification assessments,
achievement evidence and positive wording relations. A recorded missing or
blocked qualification cannot gain credit from an achievement selection.

One unambiguous achievement can be included directly. Competing Fit examples
and requirements with no specific links share one source-bound model call. It
selects distinct evidence across the job, taking employer priority into account.
The gateway checks budget and lane settings and saves its receipt. Identical
source inputs can reuse a validated result. The selector decides only requirements
still awaiting a choice. A response may quote a fixed requirement with an empty
evidence list. JobCtrl preserves its existing achievement selection and uses only
the requested decisions. A retry revalidates older paid responses against their
exact source inputs. The current schema enumerates offered wording IDs when
they fit provider limits. A retained response may contain a baseline ID with a
contiguous part of its digest missing. The selector can bind it to the selected
achievement’s sole eligible wording only when the complete quoted text matches
that wording and uniquely identifies it in the offered inventory. A recovered
citation records the raw ID, resolved ID, approval, revision and binding method.
The original model receipt stays immutable. The revision’s `achievement_selection`
records job, Fit, requirement and Profile revisions, included and omitted
achievement IDs, and the decisions behind them. Each printed bullet uses exact
approved wording, in authored order. A historical achievement with ambiguous
approved wording needs user confirmation only when it is selected. Baseline
copies retain the full Profile inventory and require no selection call.

Approval changes enqueue one refresh per affected unapplied draft. The worker
coalesces waiting changes, guards edited sections and preserves the prior
revision and verified PDF until its replacement has passed the rendered checks.
When a new achievement invalidates a search-created draft’s Fit, the update
waits for the next authorized score publication. That publication wakes the
pending draft in the same transaction. The old PDF remains available. A
manual wording approval that invalidates selection citations queues a fresh
selection. Disjoint edits carry forward. A conflict with an edited bullet
remains visible for review.
Publication re-reads current wording, editor revision, posting identity and application
state in one transaction. When Search renders or reuses a saved draft, it also
checks the representative vacancy, posting revision and hash, effective Fit score
revision and the search’s cutoff in that transaction. These checks cover earlier
manual drafts as well as automatically composed revisions. A worker recovering
a committed Search operation verifies the original request receipt, current
document revision, and registered PDF before completing the interrupted stage. Submitted file references and earlier accepted files remain
available under their original artifact IDs.

## Drafts and acceptance

Every edit or composition appends an immutable document revision. A draft can
retain freeform Plate changes while reporting mechanical approval failures.
`approve-edits` requires explicit user confirmation; it records the exact changed
achievement text through Profile in the same transaction and keeps the editor
content. Non-achievement fact edits go through Profile. Staged unapproved claims
cannot be accepted by overriding an advisory review.

An explicit review request runs one advisory coherence determination on the
assembled document. Its claim is committed before model admission, with input
fingerprint and source/version provenance.
Repeated requests do not call the model again. **Check coherence review** and
a durable retry can reconcile the claimed review from its exact gateway receipt.
An interrupted review stays unresolved while its owner can still complete it.
A review and PDF render can finish on the same current revision from different
tabs. Settlement checks the exact review attempt and current Profile,
Requirements and Fit sources before recording findings or a passing result.
Review findings, failures, timeouts and user acceptance are separate records.
No automatic rewrite, qualification rescore or recursive repair is performed.

Acceptance requires a complete, exact approved/source-bound document and
verified rendered bytes with no layout conflicts. Acceptance before an advisory
review records that the review was not requested. An explicit review override
accepts a mechanically valid document despite an advisory finding or unavailable
review. Accepted PDF identity and bytes are pinned independently of later draft
edits, renders and failures.

After acceptance, freshness follows only the selected wording approvals and
selected factual/source authority. Unrelated new approved wording/achievements,
or refreshed Fit/Requirements records, do not remove a still-valid accepted PDF.
They produce separate library-outdated or coverage-stale notices. Revoking a
selected variant or changing/disputing a selected fact/source invalidates use;
the historical artifact remains available. Applications approves the current job
and exact payload independently through `accepted_snapshot` and
`validate_attachment`.

## Presentation and locale

The production HTML/CSS/fonts/Chromium and editable DOCX renderer implementations
were ported under this owner. Templates have immutable version histories and
saved defaults. Template Plate content transfers presentation by semantic ID;
it never supplies candidate claims. A4/Letter, font/density/margins, headings,
section order and editor formatting remain explicit choices. Sections cannot be
hidden. An explicit page limit produces a layout conflict rather than dropping
content. Profile previews return ephemeral verified PDF bytes and do not publish
unreferenced durable artifacts.

Every structured Profile Language/Proficiency row survives baseline composition,
HTML/Plate, text, verified PDF, DOCX and locale projection. Stable field IDs are
`language:<id>:language` and `language:<id>:proficiency`. Existing four-section
templates remain valid: rendering appends a nonempty Languages section without
rewriting the saved template. An empty Languages default changes neither the
baseline document projection nor earlier accepted artifacts. Selected language
sources participate in accepted-source freshness alongside Education and Skills.

The final-byte audit compares the PDF’s selectable text to the exact document
and print order and checks visible paint operations. Registered artifacts
carry the PDF, document and source HTML digests, resume and revision IDs,
extractor version and per-check results. A failed render attempt retains the
candidate report separately from previously accepted bytes. Historical draft
files qualify their original bytes on a new acceptance. Exact literal
per-page text binds page identities where unambiguous. Retained DOM coordinates
are explicitly labelled `continuous_dom`, with
`geometry_physical_verified: false`; they are not physical PDF glyph geometry.

PDF file creation records root/inode/hash ownership in SQLite before bytes are
written. Publication marks that file registered in the document transaction.
Job deletion queues minimum-metadata retirements without touching files until
the deletion commits. Post-commit cleanup uses native no-overwrite claims,
no-follow descriptor reads and exact inode/hash authority. Startup reconciles
interrupted unpublished files from their recorded ownership intent. Foreign
replacements, hard links, changed roots and unregistered UUID files are preserved;
cleanup failure remains pending and retryable. No directory-name guessing grants
deletion authority.

Locale generation translates every recorded field ID, including section labels.
Historical identity/title/credential/contact fields and literal achievement
values remain unchanged. Independent source-bound verification and explicit user
acceptance precede locale exports. Failed generation/rendering preserves the
accepted source and earlier accepted locale exports. These controlled-provider
checks do not establish real-model translation accuracy.

## Public paths and ports

- `GET/POST /v1/resumes` list/compose; mutations return `{ok, resume}`.
- `GET /v1/resumes/{resume_id}` reads the full revision/acceptance history.
- `POST /{resume_id}/edit`, `/approve-edits`, `/review`, `/render`, `/accept`,
  `/comments`, `/template` use the observed aggregate `expected_version`.
- `GET /{resume_id}/export?format=pdf|html|txt|docx` supports `accepted=true` and
  `revision_id` to pin historical output. PDF `artifact_id` selects the exact
  recorded render, including older rerenders and locale files. Draft HTML is
  available before acceptance.
- `GET /{resume_id}/accepted-materials` verifies one exact acceptance and its
  owned PDF before serving printed sections for manual copy. The same read
  packages selected PDF and text files with a checksum manifest when their
  sources are current.
- `POST /{resume_id}/artifacts/{artifact_id}/open` accepts only an empty body and
  requests native opening after exact owned-byte verification. The response says
  `requested`; it does not claim an independently observed visible application.
- `POST /v1/resume-artifact-retirements/cleanup` takes only recorded `job_ids` and
  retries committed retirement work; it cannot admit an arbitrary path.
- `GET /{resume_id}/locales`; `POST /locales/generate`,
  `/locales/{locale_id}/review`, `/accept`; `GET /export` retain locale history.
- `GET/POST /v1/resume-templates`, detail and `PATCH/POST /default` retain the
  existing template DTOs and source-version fences.
- Durable actions: `resumes.compose`, `resumes.render`, `resumes.review`,
  `resumes.locale_generate`, `resumes.locale_review`.
- `compose`, `render` and `review` accept bounded `operation_id` values. Exact
  input/result receipts are committed with canonical effects; changed-input reuse
  conflicts. Durable dispatch defaults to its run ID.
- Public readers: `accepted_snapshot`, `validate_attachment`,
  `interview_snapshot`, `assert_interview_current`, `digest_summary` and
  `preview_profile`. No consumer reads Resumes tables directly.

The renderer's optional `JOBCTRL_CHROMIUM_EXECUTABLE` selects the external browser
process boundary. It enables real-browser distribution configuration and owned
E2E launch-failure proof without a fake internal renderer.

### Professional positioning

`positioning.py` implements `resumes.positioning_generate` and the local
history, decision and export operations. It consumes Profile's public evidence
and the saved Jobs posting. Draft and independent verification receipts bind
each complete claim to canonical quotations. Current accepted copies are
exported as UTF-8 from the positioning table. This workflow has no writer for
Profile facts, assembled resumes, application payloads or external profiles.
[User and CLI contract](../../../../../../docs/user/materials-and-tailoring.md#reviewed-professional-positioning).
