import type { Application } from "../contracts.js";
import type { ApplyReviewSession } from "../hooks/useApplyReviewSession.js";

function nextAction(application: Application, session: ApplyReviewSession) {
  if (application.receipt || application.confirmedApplication)
    return "Review the recorded outcome.";
  if (session.active) return "Wait for the current application action to finish.";
  if (session.externallyBound)
    return "Check the actual submission before taking another action.";
  if (session.mutation.uncertain) return "Reconcile the last application request.";
  if (session.query.isError || session.actionRun.isError)
    return "Reload the application evidence.";
  if (application.stopped) return "Review the application stop before continuing.";
  if (session.draft.preparationEdited) return "Finish or discard your preparation edits.";
  if (application.status === "deferred" || application.status === "declined")
    return "Review the saved decision if you want to reconsider this application.";
  if (application.approvalBlockReason)
    return "Prepare a new application using the current sources.";
  if (application.status === "manual_required") {
    if (session.manualHandoffReady) return "Complete and submit the application on the employer’s website.";
    if (application.handoffRepeatBlockReason === "application_repeat_handoff_required" && !session.repeatBlocked)
      return "Prepare a new browser handoff for the current repeat-application exception.";
    return "Review the repeat-application check before continuing.";
  }
  if (!session.payload) return "Use an accepted résumé to prepare this application.";
  if (!session.rehearsal) return "Review and rehearse the prepared application.";
  if (session.repeatBlocked)
    return "Review the repeat-application check before continuing.";
  if (!session.approval) return "Review the rehearsal and decide whether to approve.";
  return session.payload.mode === "email"
    ? "Review the approved email before sending."
    : "Prepare the browser handoff for manual submission.";
}

export function ApplicationReviewSummary({ application, session }: {
  readonly application: Application;
  readonly session: ApplyReviewSession;
}) {
  const { payload } = session;
  const repeatNeedsReview = application.status === "manual_required"
    ? application.handoffRepeatBlockReason !== null || session.repeatQuery.isError
    : session.repeatBlocked;
  const destination = payload
    ? payload.mode === "email" ? payload.recipient : payload.applicationUrl
    : application.job.applicationUrl || application.job.postingUrl;
  return (
    <section className="grid gap-3 rounded-md border p-3" aria-label="Application status and next action">
      <div>
        <h4 data-typography="component-title">Next action</h4>
        <p>{nextAction(application, session)}</p>
      </div>
      <dl className="grid gap-3 text-sm sm:grid-cols-2">
        <div className="min-w-0">
          <dt className="font-medium">{payload ? "Prepared destination" : "Saved destination"}</dt>
          <dd className="break-all">{destination || "Unavailable"}</dd>
        </div>
        <div className="min-w-0">
          <dt className="font-medium">Bound résumé</dt>
          <dd className="break-words">{payload ? (
            <>{payload.attachmentName} · revision {payload.sources.resume.revisionId}</>
          ) : "No résumé bound to an application yet"}</dd>
        </div>
        {payload ? (
          <div>
            <dt className="font-medium">Reviewed answers in the payload</dt>
            <dd>{payload.screeningAnswers.length}</dd>
          </div>
        ) : null}
        <div>
          <dt className="font-medium">Submission approval</dt>
          <dd>{application.approvalCurrent && repeatNeedsReview
            ? "Approved payload · repeat-application review required"
            : application.approvalCurrent ? "Current for the prepared payload"
            : application.approvalBlockReason ? "Blocked by the current sources" : "No current approval"}</dd>
        </div>
      </dl>
    </section>
  );
}
