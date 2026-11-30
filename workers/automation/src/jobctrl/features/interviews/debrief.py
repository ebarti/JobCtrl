"""Post-round source turns and user interpretations, retained in separate revisions."""

import re
from typing import Annotated, Literal

from pydantic import Field, model_validator

from jobctrl.app.errors import AppError, ConflictError, NotFoundError
from jobctrl.features.interviews.practice_storage import PracticeRecords
from jobctrl.features.interviews.rounds import Identifier, Input, Positive, Short, Text, timestamp


class DebriefTurn(Input):
    id: Identifier
    source: Literal["transcript", "recollection", "panel_feedback", "notes"]
    speaker: Annotated[str, Field(min_length=1, max_length=160)]
    time: Annotated[str, Field(max_length=14)] = ""
    text: Annotated[str, Field(min_length=1, max_length=12000)]
    uncertain: bool = False
    itemId: Identifier | None = None

    @model_validator(mode="after")
    def exact_turn(self):
        if not self.text.strip() or not self.speaker.strip():
            raise ValueError("A turn needs a speaker and text")
        if self.time and not re.fullmatch(r"(?:[0-9]{1,3}:)?[0-9]{1,3}:[0-5][0-9]", self.time):
            raise ValueError("Use a minute and second timestamp, optionally with hours")
        return self


class DebriefWrite(Input):
    expectedVersion: Annotated[int, Field(ge=0)]
    sourceNote: Short = ""
    feedbackClaim: Text = ""
    turns: list[DebriefTurn] = Field(min_length=1, max_length=350)
    panelReading: Text = ""
    panelTurnIds: list[Identifier] = Field(default_factory=list, max_length=100)
    candidateReading: Text = ""
    candidateTurnIds: list[Identifier] = Field(default_factory=list, max_length=100)
    unresolved: Text = ""
    nextChange: Text = ""
    preparationGeneration: Positive | None = None

    @model_validator(mode="after")
    def sources(self):
        ids = {turn.id for turn in self.turns}
        if len(ids) != len(self.turns):
            raise ValueError("Repeated turn identity")
        for refs, interpretation in ((self.panelTurnIds, self.panelReading), (self.candidateTurnIds, self.candidateReading)):
            if len(set(refs)) != len(refs) or not set(refs) <= ids or bool(interpretation.strip()) != bool(refs):
                raise ValueError("An interpretation needs its own valid turn references")
        return self


class PostRoundDebrief:
    def __init__(self, practice):
        self.practice = practice

    def read(self, key, version=None):
        with self.practice.repository.read_session() as session:
            self.practice.workbook(session, key)
            records = PracticeRecords(session)
            versions = records.debrief_versions(key)
            target = version if version is not None else next(iter(versions), None)
            doc = records.debrief(key, target) if target is not None else None
            if version is not None and doc is None:
                raise NotFoundError("This debrief revision was not found.")
            return {"debrief": doc, "versions": versions}

    def save(self, key, payload):
        draft = DebriefWrite.model_validate(payload)
        with self.practice.repository.transaction() as session:
            book = self.practice.workbook(session, key)
            records = PracticeRecords(session)
            versions = records.debrief_versions(key)
            if draft.expectedVersion != next(iter(versions), 0):
                raise ConflictError("The saved debrief has changed. Review the latest revision.")
            items = {item["itemId"] for item in book["items"]}
            if any(turn.itemId is not None and turn.itemId not in items for turn in draft.turns):
                raise AppError("invalid_round_item", "A debrief turn refers to a question outside this revision.")
            if draft.preparationGeneration is not None:
                self.practice.interviews.get_generation(key[0], draft.preparationGeneration, session.source_context)
            value = draft.model_dump(exclude={"expectedVersion"})
            value.update(version=draft.expectedVersion + 1, workbookRevision=key[2], updatedAt=timestamp())
            records.put_debrief(key, value)
            return {"debrief": value, "versions": [value["version"], *versions]}
