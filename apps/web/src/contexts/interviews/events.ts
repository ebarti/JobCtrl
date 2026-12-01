import type { FeatureEventHandler } from "../../shared/ports/FeatureEvents.js";
import { interviewKeys } from "./queryKeys.js";

export const interviewEvents: FeatureEventHandler = {
  eventTypes: ["InterviewScheduleChanged", "ContactCreated", "ContactUpdated", "ContactDeleted", "InterviewRehearsalChanged", "InterviewDebriefSaved", "InterviewRoundReviewChanged", "InterviewRoundSaved", "InterviewPrepGenerated", "InterviewPrepFailed", "InterviewQuestionNoteSaved", "ProfileUpdated", "ProfileSourceUpdated", "JobSourceObserved", "JobUpdated", "RequirementsUpdated", "RequirementBindingCorrected", "FitAssessed", "FitCorrected", "FitRequirementCorrected"],
  handle(event, invalidate) {
    if (["ContactCreated", "ContactUpdated", "ContactDeleted"].includes(event.eventType)) {
      // Unscoped Contacts can appear on any job's interviewer picker.
      invalidate(interviewKeys.jobs(event.tenantId));
      return;
    }
    if (event.eventType === "ProfileUpdated" || event.eventType === "ProfileSourceUpdated") {
      invalidate(interviewKeys.evidence(event.tenantId));
      invalidate(interviewKeys.jobs(event.tenantId));
      return;
    }
    const payload = event.payload;
    const jobId = payload && typeof payload === "object" && "jobId" in payload && typeof payload.jobId === "string" ? payload.jobId : null;
    if (jobId && event.eventType === "InterviewScheduleChanged") {
      invalidate(interviewKeys.timeline(event.tenantId, jobId));
      return;
    }
    if (jobId && event.eventType === "InterviewRoundSaved") {
      invalidate(interviewKeys.rounds(event.tenantId, jobId));
      return;
    }
    if (jobId && ["InterviewRehearsalChanged", "InterviewDebriefSaved", "InterviewRoundReviewChanged"].includes(event.eventType)
        && payload && typeof payload === "object" && "roundId" in payload && typeof payload.roundId === "string"
        && "workbookRevision" in payload && typeof payload.workbookRevision === "number") {
      invalidate([...interviewKeys.rounds(event.tenantId, jobId), payload.roundId, "practice", payload.workbookRevision]);
      return;
    }
    const questionId = payload && typeof payload === "object" && "questionId" in payload && typeof payload.questionId === "string" ? payload.questionId : null;
    const key = !jobId ? interviewKeys.jobs(event.tenantId)
      : event.eventType === "InterviewQuestionNoteSaved" && questionId ? interviewKeys.note(event.tenantId, jobId, questionId)
      : interviewKeys.job(event.tenantId, jobId);
    invalidate(key);
  },
};
