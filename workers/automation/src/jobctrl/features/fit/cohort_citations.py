"""Explicit references to complete factual sources or exact lines in a cohort batch."""

from functools import cache
from typing import get_args

from pydantic import Field, StrictInt, StrictStr, ValidationError, create_model

from jobctrl.app.errors import AppError

from .models import Citation, Decision, QualificationBatchDecision, QualificationDecision
from .sources import fingerprint

RESPONSE_VERSION = "fit-qualification-citation-refs-v1"
INDEX_VERSION = "fit-qualification-citation-indices-v1"
ACHIEVEMENT_INDEX_VERSION = "fit-qualification-achievement-indices-v1"
REQUIREMENT_INDEX_VERSION = "fit-qualification-requirement-indices-v1"
RESPONSE_INSTRUCTIONS = """
Cohort citation transport: use context.cohort_citation_sources to select an exact supplied source.
In evidence or requirement_citations, {"source_ref":"sN","line":null} explicitly selects the complete
unmodified text of that source; {"source_ref":"sN","line":1} selects its first complete line (numbered
from one, excluding line terminators). Use an exact reference when that text establishes the claim.
For any other verbatim substring, use the original {"source_id","quote"} citation. Each resolved quote
must be nonblank and at most 6000 characters. An employer source is never candidate evidence.
Apply every original source-role, permitted-evidence, assessment and citation rule unchanged.
"""
_INDEX_CITATION_GUIDANCE = """
Citation transport: context.qualification_citation_source_ids lists the exact supplied source IDs in order.
In both citation arrays, source_id is that ID's one-based integer position. Quote a verbatim substring
of the selected source. This only changes how citations identify the source."""
INDEX_INSTRUCTIONS = _INDEX_CITATION_GUIDANCE + """ Keep all other IDs literal
and apply every original source-role, permission, and citation rule unchanged.
"""
_ACHIEVEMENT_INDEX_GUIDANCE = """
Achievement transport: in achievement_ids, use the one-based integer positions in context.achievements.
Each position selects exactly that entry's achievement_id. A selected achievement still requires its own
cited evidence."""
ACHIEVEMENT_INDEX_INSTRUCTIONS = _INDEX_CITATION_GUIDANCE + _ACHIEVEMENT_INDEX_GUIDANCE + """ Keep all other IDs literal and apply all source-role, permission, and citation rules.
"""
SLOTTED_INDEX_INSTRUCTIONS = _INDEX_CITATION_GUIDANCE + "\n"
SLOTTED_ACHIEVEMENT_INDEX_INSTRUCTIONS = _INDEX_CITATION_GUIDANCE + _ACHIEVEMENT_INDEX_GUIDANCE + "\n"
INDEX_COHORT_INSTRUCTIONS = """
The alternative {"source_ref": 1, "line": null} selects the complete text at the same one-based position.
For a complete line, set line to its one-based line number, excluding line terminators from the quote.
Use the source_id and quote fields above when selecting a different verbatim substring.
"""


class SourceSelection(Decision):
    source_ref: StrictStr = Field(min_length=1)
    line: StrictInt | None = Field(ge=1)


class CohortQualification(QualificationDecision):
    evidence: list[Citation | SourceSelection] = Field(max_length=80)
    requirement_citations: list[Citation | SourceSelection] = Field(min_length=1, max_length=8)


class CohortQualificationBatch(Decision):
    requirements: list[CohortQualification] = Field(min_length=1)


class IndexedCitation(Citation):
    source_id: StrictInt = Field(ge=1)


class IndexedSourceSelection(SourceSelection):
    source_ref: StrictInt = Field(ge=1)


class IndexedQualification(QualificationDecision):
    evidence: list[IndexedCitation] = Field(max_length=80)
    requirement_citations: list[IndexedCitation] = Field(min_length=1, max_length=8)


class IndexedCohortQualification(QualificationDecision):
    evidence: list[IndexedCitation | IndexedSourceSelection] = Field(max_length=80)
    requirement_citations: list[IndexedCitation | IndexedSourceSelection] = Field(min_length=1, max_length=8)


class IndexedQualificationBatch(Decision):
    requirements: list[IndexedQualification] = Field(min_length=1)


class IndexedCohortQualificationBatch(Decision):
    requirements: list[IndexedCohortQualification] = Field(min_length=1)


class IndexedAchievementQualification(IndexedQualification):
    achievement_ids: list[StrictInt] = Field(max_length=200)


class IndexedCohortAchievementQualification(IndexedCohortQualification):
    achievement_ids: list[StrictInt] = Field(max_length=200)


class IndexedAchievementQualificationBatch(Decision):
    requirements: list[IndexedAchievementQualification] = Field(min_length=1)


class IndexedCohortAchievementQualificationBatch(Decision):
    requirements: list[IndexedCohortAchievementQualification] = Field(min_length=1)


@cache
def indexed_requirement_schema(schema):
    row, = get_args(schema.model_fields["requirements"].annotation)
    fields = {name: (field.annotation, field) for name, field in row.model_fields.items()
              if name not in {"requirement_id", "requirement_revision", "demand_fingerprint"}}
    indexed_row = create_model("Slotted" + row.__name__, __base__=Decision,
                               requirement_index=(StrictInt, Field(ge=1)), **fields)
    return create_model("Slotted" + schema.__name__, __base__=Decision,
                        requirements=(list[indexed_row], Field(min_length=1)))


def citation_inventory(sources):
    return {f"s{index}": row["source_id"] for index, row in enumerate(sources, 1)}


def bind_citation_indices(result, sources, inventory, *, cohort, achievement_ids=None, requirement_bindings=None):
    if inventory != [row["source_id"] for row in sources]:
        raise AppError("fit_citation_index_invalid", "The qualification citation inventory changed.", 422)
    raw = result.model_dump()
    rows = result.model_dump()
    if requirement_bindings is not None:
        indices = [row["requirement_index"] for row in rows["requirements"]]
        if len(indices) != len(requirement_bindings) or set(indices) != set(range(1, len(requirement_bindings) + 1)):
            raise AppError("fit_qualification_partition_invalid", "The Fit response must assess every requested requirement slot exactly once.", 422)
        for row in rows["requirements"]:
            row.update(requirement_bindings[row.pop("requirement_index") - 1])
    for row in rows["requirements"]:
        for field, role in (("requirement_citations", "requirement:"), ("evidence", "evidence:")):
            for citation in row[field]:
                key = "source_id" if "source_id" in citation else "source_ref"
                index = citation[key]
                if not 1 <= index <= len(inventory) or not inventory[index - 1].startswith(role):
                    raise AppError("fit_foreign_source_id", "The qualification selected an unavailable source.", 422)
                citation[key] = inventory[index - 1] if key == "source_id" else f"s{index}"
        if achievement_ids is not None:
            if any(not 1 <= position <= len(achievement_ids) for position in row["achievement_ids"]):
                raise AppError("fit_achievement_binding_invalid", "The qualification selected an unavailable achievement.", 422)
            row["achievement_ids"] = [achievement_ids[position - 1] for position in row["achievement_ids"]]
    schema = CohortQualificationBatch if cohort else QualificationBatchDecision
    try:
        expanded = schema.model_validate(rows)
    except ValidationError:
        raise AppError("fit_citation_index_invalid", "A selected quotation exceeds its source contract.", 422) from None
    common = {"version": INDEX_VERSION, "inventory_fingerprint": fingerprint(inventory),
              "raw_batch_fingerprint": fingerprint(raw), "expanded_batch_fingerprint": fingerprint(rows)}
    if achievement_ids is not None:
        common.update(achievement_index_version=ACHIEVEMENT_INDEX_VERSION,
                      achievement_inventory_fingerprint=fingerprint(achievement_ids))
    if requirement_bindings is not None:
        common.update(requirement_index_version=REQUIREMENT_INDEX_VERSION,
                      requirement_inventory_fingerprint=fingerprint(requirement_bindings))
    return expanded, [{**common, "raw_row_fingerprint": fingerprint(row)} for row in raw["requirements"]]


def bind_cohort_citations(result, sources, inventory):
    if inventory != citation_inventory(sources):
        raise AppError("fit_cohort_citation_invalid", "The cohort citation inventory changed.", 422)
    texts = {row["source_id"]: row["text"] for row in sources}
    raw = result.model_dump()
    rows, bindings = [], []
    for raw_row in raw["requirements"]:
        row = dict(raw_row)
        selections = []
        for field in ("evidence", "requirement_citations"):
            row[field] = []
            for citation in raw_row[field]:
                if "source_id" in citation:
                    row[field].append(citation)
                    continue
                source_id = inventory.get(citation["source_ref"])
                if source_id is None:
                    raise AppError("fit_foreign_source_id", "The cohort response selected an unavailable source.", 422)
                text = texts[source_id]
                if citation["line"] is not None:
                    lines = text.splitlines()
                    if not 1 <= citation["line"] <= len(lines):
                        raise AppError("fit_cohort_citation_invalid", "The selected source line does not exist.", 422)
                    text = lines[citation["line"] - 1]
                row[field].append({"source_id": source_id, "quote": text})
                selections.append({**citation, "field": field, "source_id": source_id,
                                   "quote_fingerprint": fingerprint(text)})
        rows.append(row)
        bindings.append({"raw_row_fingerprint": fingerprint(raw_row), "selections": selections})
    try:
        expanded = QualificationBatchDecision.model_validate({"requirements": rows})
    except ValidationError:
        raise AppError("fit_cohort_citation_invalid", "A selected quotation exceeds its source contract.", 422) from None
    common = {"version": RESPONSE_VERSION, "source_inventory_fingerprint": fingerprint(inventory),
              "raw_batch_fingerprint": fingerprint(raw), "expanded_batch_fingerprint": fingerprint(expanded.model_dump())}
    return expanded, [{**common, **binding} for binding in bindings]
