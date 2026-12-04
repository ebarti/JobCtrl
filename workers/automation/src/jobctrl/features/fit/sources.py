"""Literal public DTO adaptation, identity hashing and exact citation guards."""

from __future__ import annotations

import hashlib
import json
from copy import deepcopy
from typing import Any

from jobctrl.app.errors import AppError

from .serialization import encoded
from .contract import CONTRACT_VERSION, DIRECT_CATEGORIES, factual_qualifiers, qualification_binding, require_contract, reusable
from .models import QUALIFICATION_PROMPT_VERSION, QUALIFICATION_SEMANTICS_VERSION


def fingerprint(value: Any) -> str:
    return hashlib.sha256(encoded(value).encode()).hexdigest()


def dto(value: Any) -> dict:
    if isinstance(value, dict):
        return json.loads(encoded(value))
    return value.to_dict()


def fact_sources(profile: dict) -> list[dict]:
    result = []
    for source in profile["evidence_sources"]:
        if (not isinstance(source, dict) or not isinstance(source.get("source_id"), str)
                or not source["source_id"] or not isinstance(source.get("text"), str)
                or source.get("revision") in (None, "")):
            raise AppError("fit_profile_source_invalid", "The Profile factual sources cannot be bound.", 409)
        # Authority is a recorded approval state, never an inference about the
        # prose. Pending/rejected evidence stays inspectable in Profile but
        # cannot become candidate truth merely because a model cites it.
        if source.get("confirmation") not in {"authored", "confirmed"}:
            continue
        result.append({key: source[key] for key in (
            "source_id", "revision", "text", "confirmation", "kind", "origin", "provenance", "path",
            "role_id", "achievement_id", "evidence_id",
        ) if key in source})
    if len({source["source_id"] for source in result}) != len(result):
        raise AppError("fit_profile_source_invalid", "The Profile factual source IDs must be unique.", 409)
    return sorted(result, key=lambda row: row["source_id"])


class FitProfileSnapshot:
    """Profile's immutable public snapshot plus versioned user scoring guidance."""

    def __init__(self, profile_snapshot, guidance: str):
        self.profile_snapshot = profile_snapshot
        self.scoring_guidance = guidance

    def __getattr__(self, name):
        return getattr(self.profile_snapshot, name)

    def to_dict(self):
        profile = deepcopy(dto(self.profile_snapshot))
        profile["evidence_sources"].append({"source_id": "fit:score-criteria", "revision": fingerprint(self.scoring_guidance),
                                            "text": self.scoring_guidance, "kind": "user_scoring_guidance",
                                            "origin": "settings", "confirmation": "authored"})
        return profile


def achievements(profile: dict) -> dict[str, dict]:
    result = {}
    for role in profile["roles"]:
        for achievement in role["achievements"]:
            ident = achievement["achievement_id"]
            if ident in result:
                raise AppError("fit_profile_achievement_invalid", "Profile achievement IDs must be unique.", 409)
            result[ident] = {**achievement, "role_id": role["role_id"]}
    return result


def achievement_inventory(profile: dict) -> dict:
    return {ident: {"role_id": row["role_id"], "source_refs": row.get("source_refs", [])}
            for ident, row in sorted(achievements(profile).items())}


def fact_fingerprint(profile: dict, facts: list[dict] | None = None) -> str:
    return fingerprint({"sources": fact_sources(profile) if facts is None else facts,
                        "achievements": achievement_inventory(profile)})


def evidence_category(source: dict) -> str | None:
    """Read recorded structural ownership; prose and IDs never classify facts."""
    path = source.get("path", [])
    if isinstance(path, (list, tuple)) and len(path) == 3 and path[0] == "resume":
        if source.get("kind") == "fact" and path[1] == "skill_categories":
            return "skill"
        if source.get("kind") == "fact" and path[1] == "education_entries":
            return "education"
        if source.get("kind") == "language" and path[1] == "language_entries":
            return "language"
        if source.get("kind") == "credential" and path[1] == "credential_entries":
            return "credential"
    if source.get("kind") in {"role", "authored_achievement", "evidence"} and source.get("role_id"):
        return "professional_experience"
    return None


def permits_equivalent_experience(requirement):
    # Older direct demands stored the authorized education alternative in a
    # single field. A current extraction explicitly identifies its route.
    return requirement.get("accepts_equivalent_experience", bool(requirement.get("alternative")))


def permitted_facts(requirement: dict, facts: list[dict], *, evidence_route=None) -> list[dict]:
    require_contract(requirement)
    category = requirement["category"]
    allowed = {"skill", "professional_experience"} if category == "skill" else {category}
    if category == "education" and permits_equivalent_experience(requirement):
        if evidence_route == "equivalent_experience":
            allowed = {"professional_experience"}
        elif evidence_route is None:
            allowed.add("professional_experience")
    return [row for row in facts if evidence_category(row) in allowed]


def qualification_fingerprint(profile: dict, requirement: dict, facts=None) -> str:
    facts = fact_sources(profile) if facts is None else facts
    selected = permitted_facts(requirement, facts)
    experience = any(evidence_category(row) == "professional_experience" for row in selected)
    binding = qualification_binding(requirement)
    if requirement["category"] in DIRECT_CATEGORIES and requirement.get("qualification_fingerprint"):
        binding = {"direct_standard": requirement["qualification_fingerprint"], "category": requirement["category"]}
    return fingerprint({"contract_version": CONTRACT_VERSION,
                        "qualification_semantics_version": QUALIFICATION_SEMANTICS_VERSION,
                        "qualification_prompt_version": QUALIFICATION_PROMPT_VERSION,
                        "binding": binding,
                        **factual_qualifiers(requirement),
                        "definition": requirement["definition"],
                        "capability_definition": requirement.get("capability_definition"),
                        "normalization_version": requirement.get("normalization_version"),
                        "sources": selected,
                        "guidance": [row for row in facts if row.get("kind") == "user_scoring_guidance"],
                        "achievements": achievement_inventory(profile) if experience else {}})


def job_fingerprint(profile: dict, requirements: list[dict]) -> str:
    facts = fact_sources(profile)
    return fingerprint({"contract_version": CONTRACT_VERSION,
        "requirements": [{**qualification_binding(row),
                          "sources": qualification_fingerprint(profile, row, facts)} for row in requirements]})


def uncited_language_withdrawal(profile, requirement, assessment, facts, load_sources) -> bool:
    """An uncited missing decision cannot gain support by withdrawing sources alone."""
    if (requirement["category"] != "language" or assessment["kind"] != "missing"
            or assessment["strength"] is not None or assessment["evidence_refs"] != []):
        return False
    former = load_sources(assessment["assessment_id"])
    if not former:
        return False
    offered = permitted_facts(requirement, former)
    current = permitted_facts(requirement, facts)
    before = {row["source_id"]: row for row in offered}
    if len(current) >= len(offered) or any(row != before.get(row["source_id"]) for row in current):
        return False
    # Verify the former inventory against the exact demand and today's guidance.
    historical_scope = [*offered, *(row for row in facts if row.get("kind") == "user_scoring_guidance")]
    return qualification_fingerprint(profile, requirement, historical_scope) == assessment["source_fingerprint"]


def wording_eligible(assessment: dict) -> bool:
    return (reusable(assessment)
            and assessment.get("wording_support") == "achievement")


def source_id(ref: str | dict) -> str:
    return ref if isinstance(ref, str) else ref["source_id"]


def requirement_source(requirement: dict) -> dict:
    # JSON is a literal complete definition/qualifier source, never lexical input
    # to a hand-written meaning classifier.
    require_contract(requirement)
    direct = {key: requirement[key] for key in (
        "qualification", "subjects", "alternative", "language", "proficiency", "credential", "conditions") if key in requirement}
    if requirement.get("qualification_fingerprint") and "subjects" in direct:
        direct["subjects"] = sorted(set(direct["subjects"]))
    text = encoded({"contract_version": CONTRACT_VERSION,
                    "category": requirement["category"], "name": requirement["name"],
                    "definition": requirement["definition"],
                    "capability_definition": requirement.get("capability_definition"),
                    "demand_fingerprint": requirement.get("demand_fingerprint"),
                    "normalization_version": requirement.get("normalization_version"),
                    **direct, **factual_qualifiers(requirement)})
    return {"source_id": "requirement", "revision": str(requirement["requirement_revision"]), "text": text}


def semantic_sources(requirement: dict, facts: list[dict]) -> list[dict]:
    return [requirement_source(requirement), *[
        {**source, "source_id": "evidence:" + source["source_id"]} for source in facts
    ]]


def validate_citations(citations, sources: list[dict], *, required_ids=(), defer_non_verbatim=False) -> bool:
    index = {source["source_id"]: source["text"] for source in sources}
    if len(index) != len(sources):
        raise AppError("fit_source_binding_invalid", "The Fit source inventory is ambiguous.", 409)
    found = set()
    verbatim = True
    for citation in citations:
        value = citation.model_dump() if hasattr(citation, "model_dump") else citation
        ident, quote = value["source_id"], value["quote"]
        if ident not in index:
            raise AppError("fit_foreign_source_id", "The model referenced an unavailable source.", 422)
        if not quote.strip() or quote not in index[ident]:
            if not defer_non_verbatim:
                raise AppError("fit_non_verbatim_quote", "The model evidence does not match its exact source.", 422)
            verbatim = False
        found.add(ident)
    if not set(required_ids).issubset(found):
        raise AppError("fit_missing_source_citation", "The model did not cite the required canonical sources.", 422)
    return verbatim


def evidence_refs(citations, facts: list[dict]) -> list[dict]:
    index = {"evidence:" + source["source_id"]: source for source in facts}
    return [{"source_id": index[cite.source_id]["source_id"], "revision": index[cite.source_id]["revision"],
             "quote": cite.quote} for cite in citations if cite.source_id in index]


def citations_still_bound(refs: list[dict], facts: list[dict]) -> bool:
    index = {source["source_id"]: source for source in facts}
    return all(ref["source_id"] in index and ref["quote"].strip()
               and ref["quote"] in index[ref["source_id"]]["text"] for ref in refs)


def approved_fingerprint(profile: dict, achievement_ids=None) -> str:
    """Exact accepted expression inventory, excluding proposal bookkeeping."""
    approved = (row for row in profile["approved_variants"]
                if achievement_ids is None or row["achievement_id"] in achievement_ids)
    return fingerprint(sorted(approved, key=lambda row: row["variant_id"]))


class FrozenFitProfileSnapshot:
    """Durable Fit-owned copy of a public Profile snapshot and its guidance."""

    def __init__(self, value: dict, guidance: str, operation_id=None, *, manual_refresh=True):
        self.refresh_operation_id = operation_id
        self._value = deepcopy(value)
        self.scoring_guidance = guidance
        self.manual_refresh = manual_refresh
        for name in ("profile_id", "profile_revision", "fact_semantics_version", "fingerprint"):
            setattr(self, name, value[name])

    def to_dict(self):
        return deepcopy(self._value)
