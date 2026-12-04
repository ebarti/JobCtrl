"""Employer-specific criteria extracted from the complete saved posting."""

from hashlib import sha256
from typing import Annotated, Literal

from pydantic import Field, StrictBool, StrictStr

from .domain import (CredentialDemand, Education, ExtractedRequirement, Extraction, ExtractionFields, LanguageDemand,
                     OccurrenceCorrection, OccurrenceCorrectionSelection,
                     RequirementError, SelectedRequirement, Span, Unresolved, Value, bind_extraction_passages, bind_occurrence_correction,
                     canonical_json, fingerprint)


PRIORITY_EXTRACTION_VERSION = "requirements-v2-extract-v14-qualified-priorities"
# A dense posting is split into at most 256 groups, plus pieces of long groups.
PassageRefs = Annotated[list[StrictStr], Field(min_length=1, max_length=320)]
Qualifier = Annotated[StrictStr, Field(min_length=1, max_length=2000)]
QualifierList = Annotated[list[Qualifier], Field(max_length=100)]
Rationale = Annotated[StrictStr, Field(min_length=1, max_length=2000, pattern=r"\S")]


class Priority(Value):
    priority: Literal["must_have", "nice_to_have", "unspecified"]
    priority_evidence_refs: PassageRefs


class Qualifications(Priority):
    alternatives: QualifierList
    qualification_conditions: QualifierList
    accepts_equivalent_experience: StrictBool


class PrioritizedRequirement(SelectedRequirement, Qualifications):
    evidence_refs: PassageRefs


class ExplicitCriterion(PrioritizedRequirement):
    basis: Literal["explicit"]
    rationale: Rationale | None


class InferredCriterion(PrioritizedRequirement):
    basis: Literal["inferred", "explicit_and_inferred"]
    rationale: Rationale


class BoundCriterion(ExtractedRequirement, Qualifications):
    evidence_refs: PassageRefs
    spans: list[Span] = Field(min_length=1, max_length=320)


class DirectEducation(Education, Qualifications):
    evidence_refs: PassageRefs


class DirectLanguage(LanguageDemand, Qualifications):
    evidence_refs: PassageRefs


class DirectCredential(CredentialDemand, Qualifications):
    evidence_refs: PassageRefs


class UnresolvedCriterion(Unresolved, Priority):
    evidence_refs: PassageRefs


class DirectCriteria(ExtractionFields):
    education: list[DirectEducation] = Field(max_length=30)
    languages: list[DirectLanguage] = Field(max_length=30)
    credentials: list[DirectCredential] = Field(max_length=30)
    unresolved: list[UnresolvedCriterion] = Field(max_length=30)


class PostingCriteriaSelection(DirectCriteria):
    requirements: list[ExplicitCriterion | InferredCriterion] = Field(max_length=100)


class BoundPostingCriteria(Extraction, DirectCriteria):
    education: list[DirectEducation] = Field(max_length=30)
    languages: list[DirectLanguage] = Field(max_length=30)
    credentials: list[DirectCredential] = Field(max_length=30)
    unresolved: list[UnresolvedCriterion] = Field(max_length=30)
    requirements: list[BoundCriterion] = Field(max_length=100)


class CriteriaCorrectionSelection(OccurrenceCorrectionSelection):
    requirements: list[ExplicitCriterion | InferredCriterion] = Field(min_length=1, max_length=20)


class BoundCriteriaCorrection(OccurrenceCorrection):
    requirements: list[BoundCriterion]


def _check_priorities(rows):
    for row in rows:
        if (len(row.priority_evidence_refs) != len(set(row.priority_evidence_refs))
                or not set(row.priority_evidence_refs).issubset(row.evidence_refs)):
            raise RequirementError("foreign_or_duplicate_evidence_id")
        if getattr(row, "accepts_equivalent_experience", False) and not row.alternatives:
            raise RequirementError("equivalent_experience_route_missing")


def bind_criteria_correction(selection, *, source_id, text, occurrence_ids):
    _check_priorities(selection.requirements)
    return bind_occurrence_correction(selection, source_id=source_id, text=text, occurrence_ids=occurrence_ids,
                                      row_type=BoundCriterion, correction_type=BoundCriteriaCorrection)


def bind_posting_criteria(selection, passages):
    _check_priorities([*selection.requirements, *selection.education, *selection.languages,
                       *selection.credentials, *selection.unresolved])
    bound = bind_extraction_passages(selection, passages, extraction_type=BoundPostingCriteria, row_type=BoundCriterion,
                                     allow_uncertain_language=True)
    # The receipt retains all raw occurrences. Literal duplicates of one complete direct standard share a job link.
    merged = {}
    for field, category in (("education", "education"), ("languages", "language"), ("credentials", "credential")):
        standards = {}
        for item in getattr(bound, field):
            key = direct_fingerprint(category, item.model_dump())
            previous = standards.get(key)
            if previous is None:
                standards[key] = item
                continue
            if previous.priority != item.priority:
                raise RequirementError("conflicting_requirement_priority")
            standards[key] = previous.model_copy(update={
                name: list(dict.fromkeys([*getattr(previous, name), *getattr(item, name)]))
                for name in ("evidence_refs", "priority_evidence_refs")
            })
        merged[field] = list(standards.values())
    return bound.model_copy(update=merged)


def complete_posting_text(posting):
    if posting.get("content_state") not in {"accepted_detail", "provider_detail"}:
        return ""
    return posting.get("full_description") or ""


def extracted_from_complete_posting(snapshot):
    return (snapshot.get("extraction_provenance") or {}).get("prompt_version") == PRIORITY_EXTRACTION_VERSION


def quote_destination(posting):
    return {"job_id": posting["job_id"], "posting_revision": posting["revision"], "posting_source_id": posting["source_id"],
            "source_revision": posting["source_revision"], "source_hash": posting["source_hash"]}


def exact_content_source(text):
    digest = sha256(text.encode("utf-8")).hexdigest()
    return {"version": 3, "contract_version": "requirements-v2", "extraction_version": PRIORITY_EXTRACTION_VERSION,
            "source_id": f"posting-content:requirements-v14:{digest}", "text_fingerprint": digest}


def direct_definition(category, item):
    fields = {"education": ("qualification", "alternative"), "language": ("language", "proficiency"),
              "credential": ("credential", "conditions")}[category]
    spec = {key: item[key] for key in fields}
    for key in (("subjects",) if category == "education" else ()) + ("alternatives", "qualification_conditions"):
        spec[key] = sorted(set(item[key]))
    spec["accepts_equivalent_experience"] = item["accepts_equivalent_experience"]
    return canonical_json(spec)


def direct_fingerprint(category, item):
    return fingerprint(["direct-qualification-v1", category, direct_definition(category, item)])
