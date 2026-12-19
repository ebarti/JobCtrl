# Observing someone using JobCtrl

Use one session for the workflow study in [#1136](https://github.com/ebarti/JobCtrl/issues/1136) and the achievement wording decision in [#1158](https://github.com/ebarti/JobCtrl/issues/1158). A person can complete either part independently. A product maintainer can judge whether a proposed wording is useful. Record their familiarity with the product before interpreting their navigation results.

## Before the session

**December 19 status — no participant sessions observed.** The proposed
candidate is the [published v0.6.0 arm64 build](installed-reliability.md#candidate-boundaries)
on macOS, with a fresh Chromium profile. Confirm the actual build, device
and agreed limits on the blank record below before starting. Neither cohort
size nor a pass threshold has been agreed.

Record the release or source commit, platform and browser, viewport, input method, assistive technology normally used, and whether the person has used JobCtrl before. Agree on the task goals, time budgets and what anonymous observations may be shared. Use a fresh, owned synthetic workspace. Prepare a job posting, a synthetic profile with a factual achievement, a second unsupported qualification, a manual handoff and a recoverable failure. Use a controlled destination for the handoff. Keep the fixture answers and this observer sheet out of the participant's view.

### Facilitator preparation

1. Ask permission to observe and time the chosen tasks. Explain that the person
   can skip a task or stop at any point. Agree separately on anonymous reporting.
   Leave recording off. Stop if real credentials, personal materials, an
   uncontrolled destination or a paid action would be needed.
2. Use the existing [synthetic profile and posting helpers](../../../apps/web/e2e/journeys/core-data.ts)
   through the public product boundaries. Prepare a remote reliability search,
   one opening and one unrelated saved job. Supply the search brief and the
   opening separately. Use the first achievement's saved source and an
   additional qualification absent from the profile. Check that the selected
   job has a supported match, a gap and a difference between the factual match
   and what its approved text expresses. Keep those answers private.
3. Use controlled sources and model responses with the real product. Prepare
   one pending revision tied to that achievement and an existing approved
   version as in the [wording journey](../../../apps/web/e2e/journeys/tailoring.spec.ts).
   Start with the app's normal entry screen. If a necessary state is supplied
   midway, mark that setup as provided and score the next task separately.
   A prepared proposal supports review observations only. For a creation
   task, begin before requesting the revision and record the provider mode.
4. Supply a local handoff destination and a separate fictional outcome card
   saying the employer declined. Do not send anything. For the interruption,
   use the owned worker outage from [worker readiness](../../../apps/web/e2e/journeys/worker-readiness.spec.ts)
   once all other work has settled. Restore it after the first failed action
   without suggesting any controls. Record the operator action and service
   wait. Verify one retry, the same workspace and intact work.
5. Give only the first column below, one task at a time. For the final task
   ask the participant to find the connection status in Settings and locate
   the Requirements library independently of the selected job. Keep provider
   checks offline. Avoid demonstrations and hints during the first attempt.

| Give the person this task | What counts as completion | Suggested active time |
| --- | --- | --- |
| Get this workspace ready for the supplied search. | The person identifies its readiness and saves the intended search. | 5 min |
| Save the supplied opening and decide whether to pursue it. | The intended posting is saved, and the person explains one supported requirement and one gap. | 5 min |
| Tell us what the Fit score says and what your résumé already demonstrates. | The person distinguishes profile evidence from approved résumé wording using an example. | 3 min |
| Use the supplied achievement to decide what you want the résumé to say. | The person checks the source, then accepts, revises, rejects or defers the exact proposal and can explain why. All four decisions count. | 5 min |
| Prepare the résumé you would send, inspect its PDF and show where you would go next. | The person reviews the final artifact and identifies the manual handoff. End at the synthetic destination before submission. | 5 min |
| Record the supplied outcome and find it again. | The correct job displays the recorded outcome after navigation. | 3 min |
| Resume the interrupted task. Check the connection status and find the Requirements library outside this opening. | The person identifies the interruption, recovers the action once, finds the status in Settings and opens the independent library. Record each result separately. | 5 min |

Agree before starting which task to repeat using only the keyboard, the participant's usual assistive technology, and a narrow viewport. Record visible focus, access to status and controls, reading order, and any horizontal scrolling that obstructs the task. Record unavailable checks as untested. The times above are proposals for this session. Pause at the agreed limit and let the participant choose whether to continue.

## Observer record

For each task, record the number of attempts, wrong turns, completion or abandonment, help requested or given, active interaction time and service wait. Start the service timer when the app accepts the action and stop it when its result becomes visible. Pause the interaction timer during that interval. Let the person work independently, and record the time of any intervention. Count a completion after coaching as assisted. A provider failure is a service outcome, even if the person understood the next action.

For the wording task, keep the **synthetic** source, initial proposal, final decision and chosen wording together. Ask what prompted the decision after the person makes it. Report any changed claim, unsupported detail, repeated edit or overlooked evidence. Record generation wait, active reading/editing time and number of edits separately. Start a new timer if the person subsequently composes a PDF. Reopen the job to check which wording is actually reused. For refusal or deferral, check that the previously approved wording still applies.

Summarize what the observation supports, which product decision follows, and what remains uncertain given the person's experience and the number of observations. Share only agreed, non-identifying findings. Keep personal résumés, recordings and participant identity out of issues and the repository.

### Blank observer copy

Fill this in locally outside the repository. Keep only the consented summary.
Leave unavailable observations blank or mark them untested. Report the first
attempt separately from repeats and exclude service-blocked tasks from any
claim of successful completion.

| Before starting | Agreed or observed value |
| --- | --- |
| Observation and timing consent / sharing scope / stop rule | |
| Candidate, OS, browser, viewport, input and assistive technology | |
| Familiarity with JobCtrl / maintainer or first-time user | |
| Task subset, completion rules, limits and access repeats | |
| Controlled provider mode and any pre-supplied state | |

| Task | Agreed limit | Attempts / wrong turns | Unassisted, assisted, abandoned, blocked or skipped | Help requested / given and when | Active / wait |
| --- | --- | --- | --- | --- | --- |
| Setup and search | | | | | |
| Find or import | | | | | |
| Fit and résumé coverage | | | | | |
| Wording decision | | | | | |
| Reviewed PDF | | | | | |
| Manual handoff | | | | | |
| Outcome and readback | | | | | |
| Recovery | | | | | |
| Settings | | | | | |
| Independent resource | | | | | |
| Keyboard / usual assistive technology / narrow repeat, one row each | | | | | |

For #1158, keep a private reference to the synthetic source and proposal
revision. Record the choice, changed claims, reason in the person's own
terms, edits, reading time, editing time, service wait and the version reused.
After the decision ask “What, if anything, made this easier to use?” and
“What would you still need to check or change?” Record any unsupported claim
and whether the reviewer noticed it. A saved edit alone does not grant approval.

### December 16 technical rehearsal

The [source and installed journeys](python-journeys.md#december-16-acceptance-checks)
exercised approval, editing, deferral, rejection and preservation of the accepted
PDF. The proposed wording came from a controlled response. The first two
intervals start when Playwright sees HTTP 202 for the wording request. They
end at the pending record read and the visible Profile proposal respectively.
They include polling and, for display, navigation. Each row is one observation.

| Candidate | Pending | Visible | Separate [#1421](https://github.com/ebarti/JobCtrl/issues/1421) ready composition |
| --- | ---: | ---: | ---: |
| Installed v0.6.0, first instrumented run | 451 ms | 723 ms | 1,999 ms |
| Installed v0.6.0, repeat | 324 ms | 552 ms | 1,995 ms |
| Source `1a9f2c584` | 340 ms | 561 ms | 1,995 ms |

Composition starts at Prepare resume and ends with the fetched draft PDF
awaiting review, with zero new model calls. Live generation latency, human
reading and editing time, perceived accuracy, usefulness and independent
completion remain unmeasured. Keep #1136 and #1158 open. The product decision
is whether the present proposals save enough review effort while preserving
the intended claims. No optional job-inspired suggestion was introduced or
evaluated. Assess distinct usefulness and source support with a consenting
reviewer before considering that extension.

### December 19 rehearsal without participants

The [December 19 checks](python-journeys.md#december-19-recovery-and-publication)
used the same two clocks as the December 16 runs. Both candidates preserved
the accepted PDF across editing, deferral, rejection and failed refresh.

| Candidate | Pending | Visible | Separate ready composition |
| --- | ---: | ---: | ---: |
| Installed v0.6.0 | 374 ms | 607 ms | 1,994 ms |
| Source with Jobs visibility fix | 385 ms | 605 ms | 1,983 ms |

Each observation used controlled wording and zero model calls during ready
composition. There were no participants, so the observer record stays blank.
Do not score these runs as unassisted completions or use the service times
as review-time estimates. Keep exact wording approval. There is no human
evidence here for changing that decision or adding automatic suggestions.

## Technical rehearsal on 1 December 2026

On source revision `875b5886b`, the Chromium tailoring journey passed in a fresh PostgreSQL/DBOS workspace. It exercised approved wording, composition and preservation of the accepted PDF during failed refreshes. Playwright reported 21.1 seconds for its invocation. A controlled provider supplied the model responses. This measures the test, not a person's editing time or the usefulness of the proposal. The participant session still needs an observer and a consenting participant.
