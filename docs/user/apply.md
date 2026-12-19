---
description: "Understand JobCtrl's supervised application controls, rehearsal, exact approval, Gmail, and submission safety."
---

# Apply

Apply is the employer-facing boundary. JobCtrl prepares a specific application,
lets you inspect it and records a separate decision before any authorized
external action. Final submission on an employer website remains manual.

In the Original redesign source candidate, open the selected job's **Resume**
and **Application** tasks, or **Jobs → Applications** for the cross-job review
queue. The selected review identifies the actual job title and employer; check
that identity before approving its outgoing packet. **Next action** shows the
bound résumé revision, prepared destination, reviewed answer count and current
approval before the detailed controls. For a browser handoff, the employer
site still needs your final action. **Open this job in Jobs** opens the same
job's Application tab and uses the Jobs filters and sort remembered in this
browser session. The Plate editor
remains embedded in the job workspace. Preparing,
editing, accepting a document and approving an outgoing application are separate
decisions. The [redesign ledger](../plans/2026-11-11-original-app-redesign.md)
records integration/verification; source controls do not establish an installed
release or hosted deployment.

When Preparation is mounted, the selected application uses the same resume-mode
choice and **Prepare resume** action as the job workspace. Its exact result opens
document review, and an unfinished Plate edit must be saved or discarded before
new preparation. This does not approve or execute the application. Without the
optional Preparation feature, **Resume type → Create resume** retains direct
draft creation with explicit checks/rendering and separate acceptance/export.

::: info Python transformation in progress
The behavior below is the accepted target and current feature contract. Its
integrated web, worker and installed-runtime journeys are still being verified;
a source route or feature package alone does not establish release availability.
See [Getting Started](getting-started.md) for the published version.
:::

## Candidate Profile Application Fields

Profile owns the facts an application can use. Application attestations such as
age, background-check consent, prior employment and conviction must reflect your
explicit answer; leave an unknown value unknown rather than guessing. Profile
preferences, such as how you heard about a role, are separate from legal
attestations. The [Candidate Profile](candidate-profile.md) guide owns editing,
sources and confirmations.

If an older Profile stored an answer in the wrong format, review and
save the declarations again before preparing a packet, using autofill
or choosing screening facts. The saved data stays available through the
[Profile API](../api/profile-and-settings.md#candidate-profile). A failed
save leaves the previous version in place.

## Materials And Resume Rendering

Resumes owns the editable resume, its accepted revision and PDF. Review and
accept a document before using it in an application. Editing, rendering,
reviewing and accepting are distinct actions; a failed replacement preserves
the last accepted artifact. An unrelated new wording or requirement record can
make coverage stale without invalidating an accepted PDF whose selected sources
are unchanged. Revoked wording or a changed selected source requires a new
valid document and application review. See [Materials & Tailoring](materials-and-tailoring.md).

## Approval And Automation Modes

The target workflow is:

1. Prepare a browser or email candidate from the current saved job, Profile,
   reviewed screening answers and accepted resume. Email preview includes the
   exact recipient, subject, body and resume attachment.
2. Rehearse the exact candidate, inspect the result and resolve reported
   uncertainty. Browser inspection has **partial coverage**; acknowledging
   that limitation is a separate decision tied to that exact rehearsal.
3. Approve the exact candidate and rehearsal, or defer or decline it. A changed
   bound source or payload needs fresh preparation and review.
4. For an employer website, complete the final action yourself. An explicitly
   approved email may be sent through JobCtrl's owned Gmail path, subject to
   current safety, eligibility and repeat-application checks.

Reopening Application review restores the saved action status for the job and
the current payload, including a failed rehearsal and its recorded error.

Targeted work, bounded approved batches and an explicitly enabled standing
schedule use the same application authority. A score alone does not authorize a
submission. A user-started dry run does not itself approve a live submission.
See [At-most-once submission](../guides/at-most-once-job-application-submission.md)
for failure and retry semantics.

### Maximum AI budget per application {#runtime-setting-maximum-ai-budget-per-application}

Application model work is subject to configured spending controls. Consult
[Configuration](configuration.md) for current settings and provider readiness;
enforcement in the transformed integrated runtime still requires verification.

### Apply agent timeout {#runtime-setting-apply-agent-timeout}

Application work has a configured timeout. A timeout is not proof that an
external effect failed; check its recorded status before taking another action.

### Final Browser Submission Is Manual

The target browser rehearsal opens an owned empty browser, permits one exact
read-only navigation and disables scripts, credentials, typing, uploads,
redirects and submission. Dynamic and later pages may not be inspected, so
coverage is partial. Findings can report a login, CAPTCHA, expired page,
email-only route, manual work or uncertainty; they do not grant permission to
submit or bypass the site's controls. The browser extension can offer
user-reviewed autofill, but it has no submit capability.

Stopping a browser rehearsal closes its temporary browser and leaves
your other tabs open. If the page arrives after Stop, JobCtrl skips model
inspection. You can reopen the saved job and its prepared packet.

When inspection identifies an email-only route, treat the suggestion as a new
email candidate. Review its destination and content, prepare and rehearse that
candidate, and explicitly approve it before any send.

## Record the submitted resume

When recording an **Applied confirmation** after applying outside JobCtrl, choose
the verified PDF you actually submitted if you know it. JobCtrl saves its resume
revision, artifact ID and SHA-256 with that outcome. Leave the file unspecified
to record the attachment as **Unknown**. Either choice stops automatic wording
refreshes for this job. An owned email submission pins the approved attachment
at send intent and records its confirmed result after the provider receipt.

## Skip And Safe Reset

Skip or cancellation records a local stop and prevents new claims. It cannot
retract a provider operation already admitted; a late valid confirmation remains
associated with the original run, and a missing confirmation remains **Needs
verification**. Check the provider or employer history before recording what
happened. A safe reset requires a fresh preparation and review; it does not
release an existing submit intent or permit a duplicate send. Accepted materials
and prior history remain available.

## Repeat-Application Protection

A confirmed application to the same opening blocks another automatic attempt.
This includes separate saved jobs linked to the same verified employer vacancy.
The repeat check identifies the original job on which you recorded the application.
For a different opening at the same employer with an equivalent role, a
source-bound assessment can require your reasoned, one-use confirmation. A
similar title or employer name alone does not prove equivalence. Pending email
suggestions, notes, dry runs, unconfirmed attempts and assumptions do not become
confirmed applications. An existing submit intent cannot be overridden as if it
were known to have failed.

## Browser Apply Automation

The browser inspection described above is read-only. It does not type into a
form, upload a resume, use stored credentials or click a submit control. Use
the employer's normal flow yourself and record the outcome honestly. The optional
extension can present saved, source-bound suggestions for your review; accepting
an autofill suggestion does not submit an application.

### Checking a hosted Lever form

After approving the browser packet in JobCtrl, open the exact approved
`https://jobs.lever.co/<company>/<opening-id>/apply` page. In the paired
extension, expand **Check a Lever application**, enter the job ID from the
JobCtrl job URL and select **Inspect approved form**. Pick a visible control
and the value you want to compare. The popup shows the job, approval, accepted
resume revision and the result of that individual check.

| Control on the current page | What the popup checks |
| --- | --- |
| Native text, email, telephone, URL or textarea | Current text against an explicitly selected approved Profile field or reviewed screening answer |
| Native single-choice dropdown | Exact displayed label of the selected enabled option against that approved value |
| Native single-file picker | SHA-256 of the manually selected file against the accepted PDF in the approved packet, up to 16 MiB |
| Custom widgets, multiple selections, buttons and embedded frames | Manual inspection |

The check reads the current page. Enter text, attach files, navigate between
steps and submit through the employer's own controls. Reinspect after a value,
control, page or approval changes. A different destination needs its own
supported approved packet. Both dropdown labels and text must match exactly.
A PDF match checks the selected bytes. Verify the ATS actually accepted the
attachment before submitting.

If another confirmed application changes your repeat-application check,
review the updated history in JobCtrl before continuing. Inspecting a form
leaves a one-use exception available. Preparing the browser handoff records
which run used it, and that handoff can be inspected again.

On a supported opening's **apply** or **thanks** page, select up to 1,000
characters and choose **Save selected page text**. The popup retains the last
observation, dated and associated with its page URL, for this browser session.
**Read last observation** displays it as unverified. Only a separate manual
outcome can attest that you actually submitted. This adapter has been exercised
on synthetic hosted-page fixtures; employer-specific widgets require manual
review.

## Gmail Connector And Sending Boundary

Gmail access is optional and requires your account authorization. When
you run `gmail-auth`, use the link from that sign-in once. If you cancel
or the link expires, start a new sign-in. Return to the command to check
the result before relying on the connection. A failed sign-in retains the
previously saved credential.

For a reviewed email application, JobCtrl binds the exact recipient, subject, body and accepted
resume bytes to your approval. Immediately before a send, Applications rechecks
current sources, rehearsal, approval, eligibility, stop and repeat protections,
then commits a unique intent and sends the pinned attachment once. A valid
matching provider receipt can confirm that attempt. A missing, malformed or
lost acknowledgement remains **Needs verification** and blocks automatic
resending; a manual outcome does not erase the original intent.

The separate, user-started Gmail feedback scan creates suggestions for your
review, not confirmed outcomes. See [Outcomes & Feedback](outcomes-and-feedback.md)
and [Configuration](configuration.md) for account setup and privacy.

## Outreach Follow-Ups

Contacts and Outreach own a separate communication workflow. Preparing or
approving an application does not authorize an outreach message; review each
communication and follow-up under [Contacts & Outreach](contacts-and-outreach.md).

## Reviewed Screening Answers

[Screening Answers](screening-answers.md) retains questions, selected evidence,
reviewed answers and manual-use history. Drafting, copying and recording manual
use are separate actions; none submits a form or records an application outcome.
