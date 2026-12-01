"""Private interview scheduling and explicitly reviewed question history."""

from datetime import datetime, timezone
from typing import Annotated, Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import Field, StringConstraints, model_validator

from jobctrl.app.errors import AppError, ConflictError, NotFoundError
from jobctrl.features.interviews.rounds import Identifier, Input, Positive, Short, Text, timestamp
from jobctrl.features.interviews.service import _job_id

SCHEMA = """
CREATE TABLE interview_schedule_revisions (
  job_id TEXT NOT NULL, round_id TEXT NOT NULL, revision INTEGER NOT NULL,
  starts_at TEXT NOT NULL, document TEXT NOT NULL,
  PRIMARY KEY(job_id, round_id, revision)
);
CREATE TABLE interview_asked_questions (
  job_id TEXT NOT NULL, round_id TEXT NOT NULL, occurrence_id TEXT NOT NULL,
  schedule_revision INTEGER NOT NULL, recorded_at TEXT NOT NULL, document TEXT NOT NULL,
  PRIMARY KEY(job_id, round_id, occurrence_id),
  FOREIGN KEY(job_id, round_id, schedule_revision)
    REFERENCES interview_schedule_revisions(job_id, round_id, revision) ON DELETE CASCADE
);
"""

RoundState = Literal["scheduled", "completed", "cancelled"]
EditableRevision = Annotated[int, Field(ge=0)]
RequiredText = Annotated[str, StringConstraints(min_length=1, max_length=4000)]


class ContactSelection(Input):
    contactId: Identifier
    contactRevision: Positive
    role: Short


class WorkbookReference(Input):
    roundId: Identifier
    revision: Positive


class ScheduleWrite(Input):
    expectedRevision: EditableRevision
    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
    startsLocal: Annotated[str, StringConstraints(pattern=r"^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}$")]
    timeZone: Annotated[str, StringConstraints(min_length=1, max_length=100)]
    format: Literal["video", "phone", "in_person", "other"]
    status: RoundState
    agenda: Text = ""
    interviewers: list[ContactSelection] = Field(default_factory=list, max_length=12)
    workbook: WorkbookReference | None = None
    preparationGeneration: Positive | None = None

    @model_validator(mode="after")
    def unique_interviewers(self):
        if len({item.contactId for item in self.interviewers}) != len(self.interviewers):
            raise ValueError("An interviewer can appear once per round.")
        return self


class AskedWrite(Input):
    expectedRevision: Positive
    question: RequiredText
    direction: Literal["to_candidate", "candidate_to_panel"]
    interviewerId: Identifier | None = None
    sourceKind: Literal["recollection", "notes", "transcript"]
    sourceExcerpt: RequiredText
    reviewed: bool

    @model_validator(mode="after")
    def verbatim(self):
        if not self.reviewed:
            raise ValueError("Confirm that the question was asked in this round.")
        if not self.question.strip() or not self.sourceExcerpt.strip():
            raise ValueError("A question and its source excerpt are required.")
        if self.question not in self.sourceExcerpt:
            raise ValueError("Use the exact question wording from the source excerpt.")
        return self


def _instant(wall_time, zone):
    # A local wall time can be skipped or repeated during a zone transition.
    # Require a unique instant, without implicitly choosing a DST offset.
    try:
        local = datetime.fromisoformat(wall_time)
        tz = ZoneInfo(zone)
        candidates = set()
        for fold in (0, 1):
            utc = local.replace(tzinfo=tz, fold=fold).astimezone(timezone.utc)
            if utc.astimezone(tz).replace(tzinfo=None) == local:
                candidates.add(utc)
    except (ValueError, ZoneInfoNotFoundError, OverflowError):
        raise AppError("invalid_round_time", "Enter a valid local date, time and IANA time zone.") from None
    if len(candidates) != 1:
        raise AppError("ambiguous_round_time", "This local time is skipped or repeated. Enter the exact time in UTC.")
    return candidates.pop().isoformat()


class InterviewTimeline:
    def __init__(self, interviews, contacts):
        self.interviews = interviews
        self.repository = interviews.repository
        self.contacts = contacts

    def list(self, job_id):
        job_id = _job_id(job_id)
        with self.repository.read_session() as session:
            self._require_job(job_id, session)
            return {"rounds": session.schedule_index(job_id), "contactsAvailable": self.contacts is not None}

    def interviewer_choices(self, job_id):
        job_id = _job_id(job_id)
        self.interviews.jobs.get_posting_snapshot(job_id)
        choices = self.contacts.list_contacts() if self.contacts else []
        keys = ("contactId", "revision", "displayName", "employer")
        return {"available": self.contacts is not None, "contacts": [
            {key: choice[key] for key in keys} for choice in choices if choice["jobId"] in (None, job_id)
        ]}

    def get(self, job_id, round_id, revision=None):
        job_id = _job_id(job_id)
        with self.repository.read_session() as session:
            self._require_job(job_id, session)
            return self._detail(session, self._get_round(session, job_id, round_id, revision))

    def save(self, job_id, round_id, payload):
        job_id = _job_id(job_id)
        draft = ScheduleWrite.model_validate(payload)
        starts_at = _instant(draft.startsLocal, draft.timeZone)
        with self.repository.transaction() as session:
            self._require_job(job_id, session)
            previous = session.schedule_document(job_id, round_id)
            revision = self._expect(previous, draft.expectedRevision)
            if previous is None and len(session.schedule_index(job_id)) >= 100:
                raise ConflictError("This job already has 100 interview rounds.")
            if previous and previous["status"] == "completed" and draft.status != "completed":
                raise ConflictError("A completed interview round remains in history.")
            workbook = None
            if draft.workbook is not None:
                workbook = session.round_document(job_id, draft.workbook.roundId, draft.workbook.revision)
                if workbook is None:
                    raise NotFoundError("The workbook revision was not found for this job.")
            if draft.preparationGeneration is not None:
                self.interviews.get_generation(job_id, draft.preparationGeneration, connection=session.source_context)
            panel = self._panel(session, job_id, draft.interviewers, (previous or {}).get("interviewers", []))
            value = draft.model_dump(exclude={"expectedRevision", "interviewers"})
            value.update(jobId=job_id, roundId=round_id, revision=revision + 1, startsAt=starts_at,
                         updatedAt=timestamp(), interviewers=panel, workbookTitle=workbook["title"] if workbook else None)
            session.save_schedule(value)
            return self._detail(session, value)

    def record(self, job_id, round_id, occurrence_id, payload):
        job_id = _job_id(job_id)
        draft = AskedWrite.model_validate(payload)
        with self.repository.transaction() as session:
            self._require_job(job_id, session)
            current = self._get_round(session, job_id, round_id)
            submitted = draft.model_dump()
            existing = session.asked_question(job_id, round_id, occurrence_id)
            if existing is not None:
                same = all(existing[key] == value for key, value in submitted.items() if key != "expectedRevision")
                if same and existing["scheduleRevision"] == draft.expectedRevision:
                    return self._detail(session, current)
                raise ConflictError("This occurrence identifier is already in use.")
            self._expect(current, draft.expectedRevision)
            if current["status"] != "completed":
                raise ConflictError("Mark the round completed before recording an actual question.")
            interviewer = next((row for row in current["interviewers"] if row["contactId"] == draft.interviewerId), None)
            if draft.interviewerId and interviewer is None:
                raise ConflictError("Choose an interviewer from this round.")
            if len(session.asked_questions(job_id, round_id)) >= 250:
                raise ConflictError("This round already has 250 recorded occurrences.")
            value = draft.model_dump(exclude={"expectedRevision"})
            value.update(jobId=job_id, roundId=round_id, occurrenceId=occurrence_id, scheduleRevision=current["revision"],
                         interviewer=interviewer, recordedAt=timestamp())
            session.save_asked_question(value)
            return self._detail(session, current)

    def _require_job(self, job_id, session):
        self.interviews.jobs.get_posting_snapshot(job_id, connection=session.source_context)

    @staticmethod
    def _get_round(session, job_id, round_id, revision=None):
        row = session.schedule_document(job_id, round_id, revision)
        if row is None:
            raise NotFoundError("The scheduled round was not found for this job.")
        return row

    @staticmethod
    def _detail(session, round_):
        job_id, round_id = round_["jobId"], round_["roundId"]
        return {"round": round_, "revisions": session.schedule_history(job_id, round_id),
                "questions": session.asked_questions(job_id, round_id)}

    @staticmethod
    def _expect(previous, expected):
        revision = previous["revision"] if previous else 0
        if expected != revision:
            raise ConflictError("The interview round has a newer revision.", currentRevision=revision)
        return revision

    def _panel(self, session, job_id, selected, previous):
        old = {row["contactId"]: row for row in previous}
        result = []
        for choice in selected:
            existing = old.get(choice.contactId)
            if existing and existing["contactRevision"] == choice.contactRevision and existing["role"] == choice.role:
                result.append(existing)
                continue
            if self.contacts is None:
                raise ConflictError("Contacts are unavailable in this workspace.")
            try:
                current = self.contacts.get_contact(choice.contactId, connection=session.source_context)
            except LookupError:
                raise NotFoundError("The selected interviewer no longer exists.") from None
            if current["revision"] != choice.contactRevision or current["jobId"] not in (None, job_id):
                raise ConflictError("Review the current interviewer contact for this job.")
            result.append({**choice.model_dump(), "displayName": current["displayName"]})
        return result
