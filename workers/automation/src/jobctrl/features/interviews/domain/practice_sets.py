"""Installed editorial practice sets. Their identifiers never denote personal evidence."""

from functools import lru_cache
from importlib.resources import files
import json

from jobctrl.app.errors import NotFoundError


@lru_cache(maxsize=1)
def _installed():
    asset = files("jobctrl").joinpath("assets/interview/practice.v1.json")
    library = json.loads(asset.read_text(encoding="utf-8"))
    return library["edition"], {entry["id"]: entry for entry in library["sets"]}


def practice_index():
    edition, sets = _installed()
    return {"edition": edition, "sets": [
        {key: value for key, value in entry.items() if key != "questions"} for entry in sets.values()
    ]}


@lru_cache(maxsize=1)
def _methods():
    asset = files("jobctrl").joinpath("assets/interview/practice-methods.v1.json")
    return json.loads(asset.read_text(encoding="utf-8"))


def practice_playbook():
    return _methods()["playbook"]


def practice_set(set_id):
    edition, sets = _installed()
    entry = sets.get(set_id)
    if entry is None:
        raise NotFoundError("This practice set is unavailable.")
    return {"edition": edition, "set": {**entry, "instructions": _methods()["instructions"][set_id]}}
