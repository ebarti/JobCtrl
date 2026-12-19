# Review decisions for saved jobs, evidence and applications

These investigations started before [the December implementation](https://github.com/ebarti/JobCtrl/pull/1574).
The decisions below use the shipped entry points to check which proposals
still need product work. Each linked journey uses an isolated workspace.
External responses are controlled. A passing model journey establishes
which evidence the product accepted or refused. It cannot establish the
quality of a future provider response.

The existing workflows cover each immediate review decision. Keep them
in their current screens. The clearest gap was the workspace identity on
[outcome corrections](installed-reliability.md#december-19-outcome-corrections).
A new source, connector or background scan would require evidence that
the existing review cannot meet a specific need.

## Verification on 19 December 2026

On macOS 27.2.1 arm64, one Playwright 1.64.1 worker ran the following
checks with real PostgreSQL and DBOS. The [published v0.6.0 archive](installed-reliability.md#candidate-boundaries)
passed 16/16 cases in 360.736 seconds including preflight. Ten covered the
investigations below. The other six exercised scheduling, cancellation,
worker replacement and storage recovery. The run started at 11:58 UTC.
The web digest and lockfiles stayed unchanged. The first attempt with
overlapping suites exhausted the host's shared-memory slots. The complete
single-worker run had no skips or retries.

The installed bridge check observed the missing optional dependency.
A separate source run on `867c16563` with the locked extras installed
exercised the full stdio exchange. The Settings UI had pending display
changes in that worktree. The Python bridge was unchanged.

## Choosing jobs

### [#1020](https://github.com/ebarti/JobCtrl/issues/1020) · Employer and description rules

Keep the [reviewed rules](../../user/discovery.md) at Discovery admission.
The preview should answer two questions for each affected job. Which numbered
rule matched, and which required field had no match? An exclusion wins.
An empty description cannot satisfy a required phrase. Employer comparisons
use the entire case-folded, NFC-normalized name with outer spaces removed.
Description comparisons collapse whitespace and look for the literal phrase.
Punctuation stays significant. Identical names may refer to different legal
entities, so a rule on one name affects both. Use the confirmed employer
link below for identity.

[The preview and search journey](../../../apps/web/e2e/journeys/discovery-posting-rules.spec.ts)
covers a decomposed accent, a similarly named subsidiary, missing text,
literal punctuation and a changed preview. Replacing the policy during an
active search left its original fingerprint on all five decisions. Two
postings were accepted and three filtered. The existing job stayed unchanged.
Keep Fit and work authorization independent. A future scoring control that
offers the same literal filter should link to the saved policy and revision.

### [#1019](https://github.com/ebarti/JobCtrl/issues/1019) · Examples and explained review

Keep the example collection personal to the workspace. A decision identifies
the observed job revision and date. The user can reverse it without changing
the posting, target roles, sources or outcomes. Compare the chosen example
and candidate against the user's criteria on request. The comparison needs
the exact source versions and a receipt. It needs no Profile version because
this comparison uses the two postings. A future Profile input would require
its own version and invalidation on change.

[The review journeys](../../../apps/web/e2e/journeys/curated-job-examples.spec.ts)
exercise keyboard decisions, focus, stale examples and reversal. The
comparison displayed the supplied evidence. An invalid reference and a
posting edited during generation each prevented publication. The Discovery
settings stayed unchanged. Retain the explicit search-policy review if
examples later inform suggestions. A similarity determination cannot tell
the user how likely an employer is to hire them.

### [#1015](https://github.com/ebarti/JobCtrl/issues/1015) · Employer history and watch intent

Group jobs by a [confirmed company link](../../user/company-briefings.md).
Keep each posting's board, URL and location. A watch is a preference with its
own revision. A separate source proposal would need to show the board,
validated address and current configuration revision, then obtain confirmation
through Discovery. Reject a conflicting revision or a changed company link.
Leave activation outside the watch control.

[Two employer journeys](../../../apps/web/e2e/journeys/employer-workspace.spec.ts)
preserved separate boards and locations across linked jobs. An earlier reply
and another company's response did not count. One of two applications had a
response after 1,440 minutes. Voiding that reply changed the count to zero of
two, with both responses unknown. Always display the denominator. Pending
time provides no basis for a rejection or a public employer rating.

### [#1012](https://github.com/ebarti/JobCtrl/issues/1012) · Filing evidence

Keep the [local filing review](../../user/company-briefings.md) separate from
posting claims and work eligibility. Retain the publisher URL, jurisdiction,
publication date, fiscal period, worksheet, row identifiers and hashes of
both the workbook and extract. The reviewer must confirm the legal entity
and address. An ambiguous identity should stay unresolved. The digest binds
the bytes reviewed. It cannot establish that the extract faithfully represents
the publisher's workbook.

[The CLI journey](../../../apps/web/e2e/journeys/employer-filings.spec.ts)
retained two US H-1B case rows with distinct statuses and a separate Canadian
positive-LMIA row with distinct decision and position counts. A changed
postal code required review. Changed bytes, relinking and malformed input
left the last accepted snapshot intact. Missing and stale data were distinct.
The synthetic inputs establish the review contract only. Before automating
acquisition, verify the publisher's resource, schema and period, enforce byte,
row and decompression bounds and require an exact extract preview. Keep any
country-specific vocabulary as an optional query edit.

## Deciding which claims may leave the workspace

### [#1014](https://github.com/ebarti/JobCtrl/issues/1014) · Unresolved facts

Use [Profile source review](../../user/candidate-profile.md) for a disputed
claim or a claim that cannot be confirmed. Preserve the last decision by
evidence identity across revisions, removal and reintroduction. Require the
current Profile version, source revision and exact text to reopen it.
Declining a sentence affects reuse of that sentence alone. A factual dispute
also excludes the evidence from new wording. Preserve earlier accepted files
and let the user inspect the unresolved claim and its history.

[The evidence journey](../../../apps/web/e2e/journeys/profile-evidence-review.spec.ts)
reintroduced a previously unconfirmable source and edited a disputed metric
with a confirmation flag. Both blocks survived restart. A stale correction
failed and a repeated decision retained its version. Confirming the current
revision of one source left the other blocked. At the narrow viewport,
review history showed serialized source data. Use readable field labels
and a summary of the old and current values in a future revision, keeping
the original text available for inspection. Test comprehension separately
with people who did not prepare the evidence.

### [#1036](https://github.com/ebarti/JobCtrl/issues/1036) · Professional positioning

Keep [headline, About and pitch](../../user/materials-and-tailoring.md#reviewed-professional-positioning)
as manually exported drafts. A target can inform drafting. Only selected
evidence may establish facts during independent review. Require exact-text
acceptance, source and target versions, and both model receipts. Preserve
historical titles. If résumé insertion is added later, bind the chosen
accepted draft to a new résumé revision, verify matching text, HTML and PDF
and require a fresh résumé review before use.

[The positioning journey](../../../apps/web/e2e/journeys/reviewed-positioning.spec.ts)
created all three formats and refused unsupported ownership, a foreign source,
an altered quote and changes to numeric magnitude or sign. Prior accepted
text remained available through failed attempts. Editing Profile made
the older acceptance historical and blocked its export.

### [#1037](https://github.com/ebarti/JobCtrl/issues/1037) · Local proof

Choose exact fields from confirmed sources, show all resulting text and
redactions, then require a fresh preview if the selection, redaction or
source changes. Keep provenance inside the workspace. The recipient gets a
plain text account of selected evidence without a competence certification.
Keep publication, upload and messaging outside this flow.

[The export journey](../../../apps/web/e2e/journeys/profile-proof-export.spec.ts)
compared downloaded bytes with the reviewed preview after two redactions.
Unconfirmed evidence, changed selections, altered text, attachments and
a revoked source could not be exported. The activity entry retained the
digest and source references without the private source note.

### [#1043](https://github.com/ebarti/JobCtrl/issues/1043) · Local read-only queries

Use the [optional stdio bridge](../../user/normal-flows.md) for a client
trusted to read **all visible saved jobs** in the selected database. The
database identity is required. A client needing a narrower grant must stay
disconnected until the bridge can enforce that grant on both search and
detail. Keep the two-tool interface until a client needs another projection.

[The protocol journey](../../../apps/web/e2e/journeys/saved-jobs-stdio.spec.ts)
checks the optional dependency separately from a working connection.
The client can search up to 25 rows at a time with bounded fields. Queries
cannot reveal hidden or deleted jobs, descriptions, URL parameters or text
past the exposed field limit. Detail adds salary, revision, observation
time and active state. Unsupported tools and malformed arguments fail.
A changed database requires a new selection. The client can retain what it
reads, so review its data handling before granting access.

## Application review and follow-through

Eleven journeys passed against the installed v0.6.0 archive on 19 December
at 12:37 UTC in 149.220 seconds including preflight. The run used one
worker with no skips or retries. The tests used synthetic jobs, controlled
mail and an isolated browser. No real employer, account or mailbox was
contacted. These are engineering checks. [Unassisted completion and
wording review](participant-workflows.md) still need people.

### [#1128](https://github.com/ebarti/JobCtrl/issues/1128) · One selected application

Keep the existing [Applications workspace](../../user/apply.md).
The [two navigation journeys](../../../apps/web/e2e/journeys/applications-workspace.spec.ts)
checked that a user could select a named job, retain edits through task
changes and reopen the same job from a filtered list. Review displayed the
saved destination, résumé and approval state and the next step. The three
tasks fit at 320 and 390 CSS pixels. The
[offer journey](../../../apps/web/e2e/journeys/optional.spec.ts) retained
unknown terms and corrections independently.

Keep preparation, approval, attempted handoff and confirmed outcomes
separate. A reviewer should use the existing job link to see related
records. Another dashboard would duplicate that information. Retired cover
letters and autonomous submission have no place in this path.
The remaining question is whether people can find and complete these steps
without help in both supported modes.

### [#1032](https://github.com/ebarti/JobCtrl/issues/1032) · Accepted sections and downloads

Keep the [manual handoff](../../user/materials-and-tailoring.md) scoped
to one accepted résumé revision. In the
[handoff journey](../../../apps/web/e2e/journeys/accepted-material-handoff.spec.ts),
the text-only ZIP contained exactly the manifest and selected text. The
manifest identified the job, version and digest. A newer draft stayed out,
a mixed revision returned 409, a missing artifact returned 422 and restoring
its bytes recovered the same hash. A source change disabled copying.

A download failure should leave the accepted revision selected for retry.
Transport interruption after delivery starts cannot establish whether the
browser wrote the file. Do not mark the application as submitted or add a
workspace export to this screen.

### [#1029](https://github.com/ebarti/JobCtrl/issues/1029) · Manual form review

Keep a single supported adapter. The
[Lever packet journey](../../../apps/web/e2e/journeys/reviewed-lever-form.spec.ts)
checked an approved packet through the installed API. A changed profile or
new repeat evidence blocked reuse. A manual handoff left no send intent
or submission receipt.

| Surface | Permitted action | Stop condition |
| --- | --- | --- |
| Lever application | Compare visible controls and the user-selected PDF with approved values. | Reinspect changed fields. A different file cannot be verified. Consent stays manual. |
| Lever confirmation | Show the observed text separately from the outcome. | A thank-you banner leaves submission unverified. |
| Other forms and steps | Copy the accepted section or attach the selected file manually. | Never carry a selection across pages or infer support from a matching label. |

The archive check covers the local API. The
[packaged Chrome check](../../../apps/web/e2e/journeys/reviewed-lever-browser.ts)
ran against a separate extension build and synthetic documents. All 14
source journeys passed in 188.479 seconds of Playwright time, including
this check. The Python and runtime policy snapshot digest was
`00b9ba1fb99ae2defc0ea03b2e6be0ecd5d07a9533548107f53a480552939c32`.
Chromium detected changed
controls and mismatched PDF bytes. The form and confirmation documents
received only two GET requests. Any additional adapter needs its own proof for changed fields, rejected files and uncertain
confirmation before inclusion.

### [#1034](https://github.com/ebarti/JobCtrl/issues/1034) · Interview history

Use the [round timeline](../../user/materials-and-tailoring.md) for
schedule, participants and the pinned workbook. In the
[timeline journey](../../../apps/web/e2e/journeys/interview-timeline.spec.ts),
the previous schedule remained readable after a revision. The workbook
stayed fixed. An unrelated interviewer, unreviewed wording and changed
source excerpt were refused. Repeating the accepted question did not
create a second occurrence. The separate preparation journey retained
accepted preparation through failure and kept a corrected reflection
linked to its original generation.

A completed round cannot establish an application outcome. Keep actual
questions distinct from planned prompts. Calendar synchronization would
require another source of truth for edits and cancellations, with no
demonstrated need in this workflow.

### [#1040](https://github.com/ebarti/JobCtrl/issues/1040) · Recruiting mail

Retain a [user-started scan](../../user/outcomes-and-feedback.md) for a
specific job, connected account, recipient and UTC date range. The
[mail journey](../../../apps/web/e2e/journeys/recruiting-thread.spec.ts)
refused a wrong mailbox and an oversized window. Only relevant current
anchors entered the review. The unrelated job's message body stayed unread.
A 503 on a later scan preserved the earlier cited excerpt through reload.
All Gmail operations were reads. The result stayed pending.

If a message cannot be attributed to one job, leave it unresolved. The
user can paste a specific reply separately. Scheduled mailbox access and
notifications would add consent and retention costs without improving
the review decision.

### [#1018](https://github.com/ebarti/JobCtrl/issues/1018) · Contacts and replies

Use [reviewed contacts](../../user/contacts-and-outreach.md) for the
employment link. Use a separate source record for a pasted reply and
an explicit review for an outcome. The
[connection journey](../../../apps/web/e2e/journeys/reviewed-contact-connections.spec.ts)
shared a confirmed contact with a second job at the same employer.
An unrelated job stayed separate. After the contact changed, stale review
failed. Earlier contact and reply versions remained available. Replaying a
reply returned its original identity and changing its text on retry failed.

A contact's employer can be a lead for a manual careers-page check. The
user must verify the organization and choose a source in Discovery before
activation. Keep Google contacts and calendar imports deferred. They would
introduce permissions and revocation without resolving employer ambiguity.

### [#1195](https://github.com/ebarti/JobCtrl/issues/1195) · Correcting an outcome

Keep corrections beside the original manual record. An accepted replacement
retains the original and the reviewed reason in private history. A void
removes only the selected fact's authority. Neither action authorizes another
application. Use [the existing protocol](../../api/complete-contract.md)
with the reviewed database identity on confirmation and retry.

| Reader | What the check established |
| --- | --- |
| [Job history and follow-ups](../../../apps/web/e2e/journeys/outcome-corrections.spec.ts) | The private history retained the original, void and later replacement. An old request replayed the same receipt without another event. The void removed the job from current follow-ups. |
| [Analytics and repeat checks](../../../apps/web/e2e/journeys/outcome-corrections.spec.ts) | A void reduced the applied total from one to zero and changed the evidence fingerprint. With two separate facts using the same wording, the second confirmation continued to block a repeat. |
| [Employer history](../../../apps/web/e2e/journeys/employer-workspace.spec.ts) | Voiding a response updated the displayed count from one of two to zero of two confirmed applications. |
| [Interview reflections](../../../apps/web/e2e/journeys/optional.spec.ts) | Replacing a reflection preserved the original preparation generation. A different outcome kind was refused. Voiding retained both previous versions. |
| [Mail anchors](../../../apps/web/e2e/journeys/recruiting-thread.spec.ts) | The voided interview could no longer qualify a job whose remaining confirmation fell outside the scan window. |

The [installed ledger](installed-reliability.md#december-19-outcome-corrections)
distinguishes the missing database precondition in the release from the
source repair. On source commit `16b9b8e4f`, the correction reads,
confirmation and retry carried the same database identity. The two
correction cases and the Jobs deletion replay passed twice in separate
databases. Historical attempts, messages, approvals and independent
submission receipts keep their own identities. The correction owner has
no send or submission operation.
