"""Versioned, user-authored round workbooks and their question-scoped source bindings."""

from datetime import datetime, timezone
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

from jobctrl.app.errors import AppError, ConflictError, NotFoundError
from jobctrl.features.interviews.domain.practice_sets import practice_set
from jobctrl.features.interviews.service import _job_id


Identifier = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_-]{1,80}$")]
SourceKey = Annotated[str, StringConstraints(min_length=1, max_length=100)]
Text = Annotated[str, StringConstraints(max_length=4000)]
Short = Annotated[str, StringConstraints(max_length=200)]
Positive = Annotated[int, Field(gt=0)]


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class SetReference(Input):
    edition: SourceKey
    setId: Identifier
    sourceKey: SourceKey


class RoundItem(Input):
    itemId: Identifier
    label: SourceKey
    prompt: Annotated[str, StringConstraints(min_length=1, max_length=4000)]
    direction: Literal["to_candidate", "candidate_to_panel"] = "to_candidate"
    origin: Literal["authored", "recruiter", "recollection", "transcript", "practice_set", "catalog"] = "authored"
    practiceSource: SetReference | None = None
    cardId: Short | None = None
    probes: list[Text] = Field(default_factory=list, max_length=30)
    cue: Text = ""
    situation: Short = ""
    rebindEvidence: bool = False
    evidenceIds: list[Short] = Field(default_factory=list, max_length=8)

    @model_validator(mode="after")
    def validate_item(self):
        if not self.prompt.strip() or not self.label.strip() or any(not value.strip() for value in self.probes):
            raise ValueError("Empty question, label or probe")
        if len(set(self.evidenceIds)) != len(self.evidenceIds) or any(not value for value in self.evidenceIds):
            raise ValueError("Invalid evidence identifiers")
        if (self.origin == "practice_set") != (self.practiceSource is not None):
            raise ValueError("Invalid practice source")
        if self.origin == "catalog" and not self.cardId:
            raise ValueError("Missing catalog card")
        return self


class RoundWrite(Input):
    expectedRevision: Annotated[int, Field(ge=0)]
    title: Annotated[str, StringConstraints(min_length=1, max_length=200)]
    audience: Short = ""
    language: Short = ""
    durationMinutes: Annotated[int, Field(ge=1, le=1440)] | None = None
    criteria: Text = ""
    briefSource: Text = ""
    evidenceProfileVersion: Positive | None = None
    items: list[RoundItem] = Field(min_length=1, max_length=250)

    @model_validator(mode="after")
    def unique_items(self):
        if not self.title.strip() or len({item.itemId for item in self.items}) != len(self.items):
            raise ValueError("A title and distinct question identifiers are required")
        return self


def timestamp():
    return datetime.now(timezone.utc).isoformat()


def _confirmed(snapshot):
    return {row["source_id"]: row for row in snapshot.evidence_sources
            if row.get("kind") == "evidence" and row.get("confirmation") == "confirmed"
            and row.get("record", {}).get("evidence_strength") in {"supported", "verified"}}


class RoundService:
    def __init__(self, interviews):
        self.interviews = interviews
        self.repository = interviews.repository

    def list(self, job_id):
        job_id = _job_id(job_id)
        with self.repository.read_session() as session:
            self.interviews.jobs.get_posting_snapshot(job_id, connection=session.source_context)
            return {"rounds": session.round_summaries(job_id)}

    def get(self, job_id, round_id, revision=None):
        job_id = _job_id(job_id)
        with self.repository.read_session() as session:
            self.interviews.jobs.get_posting_snapshot(job_id, connection=session.source_context)
            document = session.round_document(job_id, round_id, revision)
            if document is None:
                raise NotFoundError("This workbook revision was not found for this job.")
            return {"round": document, "revisions": session.round_history(job_id, round_id)}

    def save(self, job_id, round_id, payload):
        job_id = _job_id(job_id)
        draft = RoundWrite.model_validate(payload)
        with self.repository.transaction() as session:
            conn = session.source_context
            self.interviews.jobs.get_posting_snapshot(job_id, connection=conn)
            previous = session.round_document(job_id, round_id)
            revision = previous["revision"] if previous else 0
            if draft.expectedRevision != revision:
                raise ConflictError("The workbook has a newer revision. Your edits can be reviewed against it.",
                                    currentRevision=revision)
            previous_items = {item["itemId"]: item for item in (previous or {}).get("items", [])}
            evidence = {}
            if any(item.evidenceIds and not self._same_selection(item, previous_items.get(item.itemId)) for item in draft.items):
                snapshot = self.interviews.profile.snapshot(connection=conn)
                if snapshot.profile_revision != draft.evidenceProfileVersion:
                    raise ConflictError("Profile changed. Review the selected evidence before saving.")
                evidence = _confirmed(snapshot)
            cards = {}
            items = [self._bind(item, previous_items.get(item.itemId), evidence, draft.evidenceProfileVersion, cards)
                     for item in draft.items]
            document = draft.model_dump(exclude={"expectedRevision", "items", "evidenceProfileVersion"})
            document.update(jobId=job_id, roundId=round_id, revision=revision + 1, updatedAt=timestamp(), items=items)
            session.save_round(document)
            return {"round": document, "revisions": session.round_history(job_id, round_id)}

    @staticmethod
    def _same_selection(item, previous):
        return (not item.rebindEvidence and previous is not None and previous["prompt"] == item.prompt
                and previous["evidenceIds"] == item.evidenceIds)

    def _bind(self, item, previous, evidence, profile_version, cards):
        value = item.model_dump(exclude={"rebindEvidence"})
        same_source = previous is not None and all(previous[key] == value[key] for key in
            ("origin", "practiceSource", "prompt", "probes", "direction"))
        if item.practiceSource and not same_source:
            source = item.practiceSource
            group = practice_set(source.setId)
            row = next((row for row in group["set"]["questions"] if row["sourceKey"] == source.sourceKey), None)
            if (group["edition"] != source.edition or row is None or row["prompt"] != item.prompt
                    or row["probes"] != item.probes or group["set"]["direction"] != item.direction):
                raise ConflictError("This question does not match its recorded practice edition.")
        card = None
        if same_source and previous["cardId"] == item.cardId:
            card = previous["card"]
        elif item.cardId:
            if item.cardId not in cards:
                cards[item.cardId] = self.interviews.question(item.cardId)["question"]
            current = cards[item.cardId]
            if item.origin == "catalog" and item.prompt != current["title"]:
                raise AppError("invalid_round_card", "The question does not match the selected catalog card.")
            card = {"id": current["id"], "cardRevision": current["cardRevision"], "cardDigest": current["cardDigest"]}
        if self._same_selection(item, previous):
            bindings = previous["evidence"]
        else:
            if any(key not in evidence for key in item.evidenceIds):
                raise ConflictError("Choose confirmed achievement evidence for this question.")
            bindings = [{"sourceId": key, "sourceRevision": evidence[key]["revision"], "profileVersion": profile_version,
                         "excerpt": evidence[key].get("record", {}).get("source_text") or evidence[key]["text"]} for key in item.evidenceIds]
        value.update(card=card, evidence=bindings)
        return value
