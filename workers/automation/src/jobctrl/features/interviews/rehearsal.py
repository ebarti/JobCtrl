"""One exact supplied prompt at a time, with explicit user-controlled transitions."""

from typing import Annotated, Literal

from pydantic import Field, model_validator

from jobctrl.app.errors import AppError, ConflictError, NotFoundError
from jobctrl.features.interviews.practice_storage import PracticeRecords
from jobctrl.features.interviews.rounds import Identifier, Input, Positive, timestamp

Mode = Literal["questions_only", "feedback_on_cue", "pressure"]
Answer = Annotated[str, Field(max_length=16000)]


class Start(Input):
    mode: Mode = "questions_only"
    startItemId: Identifier | None = None


class Command(Input):
    expectedVersion: Positive
    action: Literal["answer", "probe", "retry", "next", "skip", "pause", "resume", "mode"]
    text: Answer | None = None
    mode: Mode | None = None

    @model_validator(mode="after")
    def fields_for_action(self):
        if self.action == "answer" and not (self.text and self.text.strip()):
            raise ValueError("An attempt needs a response")
        if self.text is not None and self.action not in {"answer", "pause"}:
            raise ValueError("Unexpected response text")
        if (self.action == "mode") != (self.mode is not None):
            raise ValueError("Invalid mode change")
        return self


class RoundPractice:
    def __init__(self, interviews):
        self.interviews = interviews
        self.repository = interviews.repository

    def workbook(self, session, key):
        self.interviews.jobs.get_posting_snapshot(key[0], connection=session.source_context)
        book = session.round_document(*key[:3])
        if book is None:
            raise NotFoundError("This workbook revision was not found for this job.")
        return book

    def list_sessions(self, key):
        with self.repository.read_session() as session:
            self.workbook(session, key)
            return {"sessions": PracticeRecords(session).sessions(key)}

    @staticmethod
    def current(book, state):
        if state["status"] == "completed":
            return None
        item = book["items"][state["position"]]
        stage = state["probeIndex"]
        return {"itemId": item["itemId"], "label": item["label"], "direction": item["direction"],
                "prompt": item["prompt"] if stage < 0 else item["probes"][stage], "probeIndex": stage,
                "probeCount": len(item["probes"]), "position": state["position"], "total": len(book["items"])}

    def read_session(self, key):
        with self.repository.read_session() as session:
            book = self.workbook(session, key)
            records = PracticeRecords(session)
            state = records.session(key)
            if state is None:
                raise NotFoundError("This rehearsal was not found.")
            return self._read(records, key, book, state)

    def _read(self, records, key, book, state):
        return {"session": state, "current": self.current(book, state), "turns": records.turns(key)}

    def start(self, key, payload):
        setup = Start.model_validate(payload)
        with self.repository.transaction() as session:
            book = self.workbook(session, key)
            records = PracticeRecords(session)
            state = records.session(key)
            if state:
                if state["setup"] != setup.model_dump():
                    raise ConflictError("This rehearsal already has a different starting point.")
                return self._read(records, key, book, state)
            positions = {item["itemId"]: index for index, item in enumerate(book["items"])}
            if setup.startItemId is not None and setup.startItemId not in positions:
                raise AppError("invalid_round_item", "Choose a question in this revision.")
            state = {"sessionId": key[3], "workbookRevision": key[2], "version": 1, "status": "active",
                     "mode": setup.mode, "position": positions.get(setup.startItemId, 0), "probeIndex": -1,
                     "openAnswerVersion": None, "draftAnswer": "", "setup": setup.model_dump(), "updatedAt": timestamp()}
            turn = {"version": 1, "action": "start", "at": state["updatedAt"], "question": self.current(book, state)}
            records.put_session(key, state, turn, new=True)
            return self._read(records, key, book, state)

    def transition(self, key, payload):
        command = Command.model_validate(payload)
        with self.repository.transaction() as session:
            book = self.workbook(session, key)
            records = PracticeRecords(session)
            state = records.session(key)
            if state is None:
                raise NotFoundError("This rehearsal was not found.")
            if command.expectedVersion != state["version"]:
                raise ConflictError("The rehearsal has moved. Review its saved position before retrying.")
            action = command.action
            if state["status"] == "completed" or ((state["status"] == "paused") != (action == "resume")):
                raise ConflictError("This action is unavailable at the current rehearsal position.")
            question = self.current(book, state)
            state["version"] += 1
            state["updatedAt"] = timestamp()
            turn = {"version": state["version"], "action": action, "at": state["updatedAt"], "question": question}
            if action == "answer":
                turn["text"] = command.text
                state.update(openAnswerVersion=state["version"], draftAnswer="")
            elif action == "pause":
                state.update(status="paused", draftAnswer=command.text if command.text is not None else state["draftAnswer"])
            elif action == "resume":
                state["status"] = "active"
            elif action == "mode":
                state["mode"] = command.mode
                turn["mode"] = command.mode
            elif action == "probe":
                if question["probeIndex"] + 1 >= question["probeCount"]:
                    raise ConflictError("There are no more supplied follow-ups for this question.")
                state.update(probeIndex=state["probeIndex"] + 1, openAnswerVersion=None, draftAnswer="")
            elif action == "retry":
                state.update(openAnswerVersion=None, draftAnswer="")
            else:
                state.update(position=state["position"] + 1, probeIndex=-1, openAnswerVersion=None, draftAnswer="")
                if state["position"] == len(book["items"]):
                    state["status"] = "completed"
            records.put_session(key, state, turn)
            return self._read(records, key, book, state)
