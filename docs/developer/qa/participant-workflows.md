# Observing someone using JobCtrl

Use one session for the workflow study in [#1136](https://github.com/ebarti/JobCtrl/issues/1136) and the achievement wording decision in [#1158](https://github.com/ebarti/JobCtrl/issues/1158). A person can complete either part independently. A product maintainer can judge whether a proposed wording is useful. Record their familiarity with the product before interpreting their navigation results.

## Before the session

Record the release or source commit, platform and browser, viewport, input method, assistive technology normally used, and whether the person has used JobCtrl before. Agree on the task goals, time budgets and what anonymous observations may be shared. Use a fresh, owned synthetic workspace. Prepare a job posting, a synthetic profile with a factual achievement, a second unsupported qualification, a manual handoff and a recoverable failure. Use a controlled destination for the handoff. Keep the fixture answers and this observer sheet out of the participant's view.

| Give the person this task | What counts as completion | Suggested active time |
| --- | --- | --- |
| Get this workspace ready for the supplied search. | The person identifies its readiness and saves the intended search. | 5 min |
| Save the supplied opening and decide whether to pursue it. | The intended posting is saved, and the person explains one supported requirement and one gap. | 5 min |
| Tell us what the Fit score says and what your résumé already demonstrates. | The person distinguishes profile evidence from approved résumé wording using an example. | 3 min |
| Use the supplied achievement to decide what you want the résumé to say. | The person checks the source, then accepts, revises, rejects or defers the exact proposal and can explain why. All four decisions count. | 5 min |
| Prepare the résumé you would send, inspect its PDF and show where you would go next. | The person reviews the final artifact and identifies the manual handoff. End at the synthetic destination before submission. | 5 min |
| Record the supplied outcome and find it again. | The correct job displays the recorded outcome after navigation. | 3 min |
| Recover from the prepared interruption and find the independent resource on the task card. | The person finds the status, takes the available recovery action, and locates the resource. | 5 min |

Agree before starting which task to repeat using only the keyboard, the participant's usual assistive technology, and a narrow viewport. Record visible focus, access to status and controls, reading order, and any horizontal scrolling that obstructs the task. Record unavailable checks as untested. The times above are proposals for this session. Pause at the agreed limit and let the participant choose whether to continue.

## Observer record

For each task, record the number of attempts, wrong turns, completion or abandonment, help requested or given, active interaction time and service wait. Start the service timer when the app accepts the action and stop it when its result becomes visible. Pause the interaction timer during that interval. Let the person work independently, and record the time of any intervention. Count a completion after coaching as assisted. A provider failure is a service outcome, even if the person understood the next action.

For the wording task, keep the **synthetic** source, initial proposal, final decision and chosen wording together. Ask what prompted the decision after the person makes it. Report any changed claim, unsupported detail, repeated edit or overlooked evidence. Record generation wait, active reading/editing time and number of edits separately. Start a new timer if the person subsequently composes a PDF. Reopen the job to check which wording is actually reused. For refusal or deferral, check that the previously approved wording still applies.

Summarize what the observation supports, which product decision follows, and what remains uncertain given the person's experience and the number of observations. Share only agreed, non-identifying findings. Keep personal résumés, recordings and participant identity out of issues and the repository.

## Technical rehearsal on 1 December 2026

On source revision `875b5886b`, the Chromium tailoring journey passed in a fresh PostgreSQL/DBOS workspace. It exercised approved wording, composition and preservation of the accepted PDF during failed refreshes. Playwright reported 21.1 seconds for its invocation. A controlled provider supplied the model responses. This measures the test, not a person's editing time or the usefulness of the proposal. The participant session still needs an observer and a consenting participant.
