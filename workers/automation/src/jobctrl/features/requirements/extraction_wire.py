"""Versioned provider contracts for source-bound requirements extraction."""

import re
from typing import Annotated, Literal

from pydantic import Field, StrictStr

from .domain import (BoundQuote, CredentialDemand, EXTRACTION_INSTRUCTION, ExtractionFields, ExtractionSelection,
                     RequirementError, SelectedRequirement)

from .posting_criteria import PRIORITY_EXTRACTION_VERSION, SEARCH_ROLE_EXTRACTION_VERSION, PostingCriteriaSelection
from .search_role_extraction import SEARCH_ROLE_INSTRUCTION, SearchPostingSelection


LEGACY_EXTRACTION_VERSION = "requirements-v2-extract-v5-content-bound"
V6_EXTRACTION_VERSION = "requirements-v2-extract-v6-inference-rationale"
V7_EXTRACTION_VERSION = "requirements-v2-extract-v7-role-demands"
V8_EXTRACTION_VERSION = "requirements-v2-extract-v8-independent-demands"
V9_EXTRACTION_VERSION = "requirements-v2-extract-v9-incomplete-preferences"
EXTRACTION_VERSION = "requirements-v2-extract-v10-credentials"
V11_EXTRACTION_VERSION = "requirements-v2-extract-v11-undetermined"
V12_EXTRACTION_VERSION = "requirements-v2-extract-v12-demand-scope"
PARTIAL_EXTRACTION_VERSION = "requirements-v2-extract-v13-source-passages"
PARTIAL_EXTRACTION_VERSIONS = (V11_EXTRACTION_VERSION, V12_EXTRACTION_VERSION, PARTIAL_EXTRACTION_VERSION)
PASSAGE_LIMIT = 4000
PASSAGE_GROUP_LIMIT = 256
PASSAGE_BREAK = re.compile(r"\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]|(?<=[.!?])[ \t]+")
Rationale = Annotated[StrictStr, Field(min_length=1, max_length=2000, pattern=r"\S")]


class ExplicitRequirement(SelectedRequirement):
    basis: Literal["explicit"]
    rationale: Rationale | None


class InferredRequirement(SelectedRequirement):
    basis: Literal["inferred", "explicit_and_inferred"]
    rationale: Rationale


class InferenceBoundSelection(ExtractionSelection):
    requirements: list[ExplicitRequirement | InferredRequirement] = Field(max_length=100)


class CredentialBoundSelection(InferenceBoundSelection):
    credentials: list[CredentialDemand] = Field(max_length=30)


class PassageBoundSelection(ExtractionFields):
    requirements: list[ExplicitRequirement | InferredRequirement] = Field(max_length=100)
    credentials: list[CredentialDemand] = Field(max_length=30)


def extraction_passages(source_id: str, text: str) -> dict[str, BoundQuote]:
    """Offer structural spans in source order without interpreting posting text."""
    boundaries = [0, *(match.end() for match in PASSAGE_BREAK.finditer(text)), len(text)]
    spans = [(left, right) for left, right in zip(boundaries, boundaries[1:]) if text[left:right].strip()]
    group_count = min(len(spans), PASSAGE_GROUP_LIMIT)
    passages = {}
    # Blank lines consume no choices. Group only adjacent nonblank spans in dense postings.
    for group in range(group_count):
        left = spans[group * len(spans) // group_count][0]
        right = spans[(group + 1) * len(spans) // group_count - 1][1]
        for offset in range(left, right, PASSAGE_LIMIT):
            part = text[offset:min(offset + PASSAGE_LIMIT, right)]
            quote = part.strip()
            if quote:
                start = offset + len(part) - len(part.lstrip())
                ident = f"p{len(passages) + 1:03}"
                passages[ident] = BoundQuote(evidence_id=ident, source_id=source_id,
                    start=start, end=start + len(quote), quote=quote)
    return passages


INFERENCE_INSTRUCTION = EXTRACTION_INSTRUCTION + """

For each requirement choose its basis from its cited posting evidence. Use explicit when the posting states the whole demand directly. An explicit demand may have a null rationale or a short explanation of a non-obvious boundary. Use inferred when the cited work establishes a capability indirectly. Use explicit_and_inferred when the statement establishes part of the demand directly and part by inference. For both inferred and explicit_and_inferred, always write a nonblank rationale explaining what the cited work implies and which part of the demand follows from it. Keep this explanation grounded in the cited source, including when the inference is straightforward."""

ROLE_DEMAND_INSTRUCTION = INFERENCE_INSTRUCTION + """

Treat interview agendas, screening exercises and prompts to discuss past work as hiring-process context. A topic mentioned only as something an interviewer will ask about does not establish a separate role demand or an unresolved item. Extract an independently stated responsibility or candidate qualification wherever it appears, and cite that substantive evidence directly."""

INDEPENDENT_DEMAND_INSTRUCTION = ROLE_DEMAND_INSTRUCTION + """

Keep independently demonstrable responsibilities separate, even when the same person or team performs them. For example, when the posting separately asks for directing an organisation and developing other leaders, return separate capabilities with their own definitions and direct evidence. Include ordinary supervision within organisation leadership when the posting does not establish an independent demand for developing leaders. Preserve any separately stated track record as professional experience without combining the corresponding skills."""


INCOMPLETE_PREFERENCE_INSTRUCTION = INDEPENDENT_DEMAND_INSTRUCTION + """

When an optional preference ends mid-phrase, extract an independently assessable demand only when the complete demand is stated in the supplied text. Cite that exact span and leave the unfinished modifier out of its definition and scope. Omit an incomplete optional fragment with no independently assessable meaning. Use unresolved and needs_review when the missing text could determine a mandatory qualification or change a material part of an otherwise assessable demand. Keep complete preferences with their original scope and evidence."""


CREDENTIAL_INSTRUCTION = INCOMPLETE_PREFERENCE_INSTRUCTION.replace(
    "Exclude certifications/licenses for now.", "",
).replace("education, languages and unresolved", "education, languages, credentials and unresolved") + """

Capture expressly sought professional certifications and occupational licenses in credentials, as direct job-local demands. Copy the stated designation into credential. Put stated issuers, jurisdictions, current validity, deadlines or permitted alternatives in conditions. Use one demand for alternatives that satisfy the same qualification. Keep any preference or explanatory context in source_note. Cite the posting's exact demand. Do not infer a credential from skills, role titles, achievements, training or work authorization. Never put credentials into reusable skills or professional experience. The credentials list must be empty for non-English postings and when there is no credential demand."""


PARTIAL_EXTRACTION_INSTRUCTION = CREDENTIAL_INSTRUCTION + """

Read the whole posting before declaring an in-scope demand unresolved. When the posting independently supports a useful capability
regardless of an acronym, optional example or modifier, keep the supported scope. Never invent what an acronym stands for or drop
a material qualifier from a genuinely distinct demand. If the meaning would change what expertise is required and the posting
does not settle it, mark only that demand unresolved with a concise question, reason and exact evidence. Return the other
source-supported requirements, education, language and credentials normally. Do not list the same uncertain meaning as a
resolved requirement. For an English posting use needs_review exactly when any demand remains unresolved."""


DEMAND_SCOPE_INSTRUCTION = PARTIAL_EXTRACTION_INSTRUCTION + """

Determine what the employer independently asks someone to do or demonstrate before splitting a sentence into demands.
An illustrative item in a list of examples of a qualification has that qualification's scope. Keep it as context
for the supported capability when useful. Do not make a separate resolved or unresolved demand out of such an example.
Keep an independently sought optional qualification when the posting actually states one.

Use the surrounding duties and operating context to interpret conventional professional shorthand. Keep the employer's
term in the evidence. Use an inferred basis and explain the contextual evidence when it supports a specific meaning
that the posting does not spell out. If an expansion is unclear but the action and object of the work still establish
an assessable scope, describe that scope without choosing an unsupported expansion. Do not infer the meaning from
frequency alone or conflate an employer-specific system, tool, or designation with a broadly used acronym.

Where compressed wording such as a slash connects facets of one practice, keep the stated scope together without
inventing an AND or OR prerequisite. Split it only where the posting independently asks for distinct expertise.
Before marking anything unresolved, identify the independently sought qualification and which evidence of it would
change across plausible readings. Use unresolved only when the posting leaves that material difference undecidable.
Do not flag uncertainty introduced by a split or a qualifier the posting did not demand."""


SOURCE_PASSAGE_INSTRUCTION = DEMAND_SCOPE_INSTRUCTION.replace(
    "Each quoted evidence item must be nonempty, verbatim, contiguous and unique within its exact source. "
    "Store it once with an evidence_id; reference that ID from the relevant posting entries. "
    "Never paraphrase quotations, invent source IDs, calculate offsets or share evidence from another posting. "
    "Reuse one quote across several supported entries when appropriate. No unused evidence.",
    "Choose evidence_refs directly from context.posting_evidence_passages. Each key identifies one exact passage "
    "of the supplied posting. Its start, end and preview locate that passage in the full posting. Read the "
    "surrounding text before choosing the specific IDs that support each judgment. Use multiple IDs when the "
    "demand needs multiple passages. The app supplies "
    "the exact quotations and coordinates. Never return quotes, write offsets or invent evidence IDs.",
).replace("including language, quotes, requirements", "including language, requirements")


PRIORITY_INSTRUCTION = """For every resolved item, return one fully qualified candidate evidence standard. Keep its
employer priority separate from its definition. Set priority to must_have when the employer requires the item,
nice_to_have when preferred or optional, and unspecified when the posting establishes neither. Read the surrounding
section, including headings. Cite all passages establishing the demand in evidence_refs. Include the subset establishing
priority in priority_evidence_refs. When unspecified, cite the passage stating the demand. Apply this same priority
decision and evidence rule to each unresolved item. Never upgrade unspecified to mandatory. If the language itself
is uncertain, cite the source for that decision, use needs_review and leave all five item arrays empty.
Combine repeated statements of the same criterion, including paraphrases in different sections, and cite all their
supporting passages. One OR group is one criterion. In alternatives record each independently acceptable route,
including an explicitly permitted equivalent; keep compound AND conditions together within their route. In
qualification_conditions record every additional qualification-changing constraint, including stated thresholds,
scope or validity. Use empty lists when none are stated. Set accepts_equivalent_experience true only when the
employer expressly permits an experience-based alternative to the stated qualification, and include that route in
alternatives. A named substitute or examples of technology alone do not authorize any transferable experience.
A degree or equivalent experience is one Education demand; fill its alternative field and the corresponding
alternatives. Use one credential demand for alternative designations. Independent requirements may share evidence.
Do not score the candidate, assign weights, or infer unstated qualifications."""


QUALIFIED_EXTRACTION_INSTRUCTION = SOURCE_PASSAGE_INSTRUCTION.replace(
    "Do not duplicate the definition there or generate weighting or must-have flags.",
    "Do not duplicate the definition there.",
).replace(
    "Do not assess or reconstruct duration. Numerical years and exact tenure thresholds do not become requirements, "
    "definitions, qualifiers or unresolved items. Broad stated professional background may still be retained without its duration.",
    "Preserve expressly stated qualification thresholds, including duration when the employer requires it. Never reconstruct tenure.",
).replace(
    "After excluding a duration threshold, do not keep an empty generic residue such as 'industry experience' or "
    "'professional experience' when it identifies no additional role, domain or operating environment beyond the specific "
    "background already retained. A duration-only distinction is outside this version's scope; removing the number must "
    "not manufacture another catalog concept.",
    "Attach a source-stated duration to the experience it qualifies. Avoid a second generic experience item for the same demand.",
) + "\n\n" + PRIORITY_INSTRUCTION


def extraction_wire(version):
    if version == SEARCH_ROLE_EXTRACTION_VERSION:
        extraction_rules = QUALIFIED_EXTRACTION_INSTRUCTION.replace(
            "Return the single-posting schema with one local_id", "Use one local_id in extraction",
        ).replace(
            "Return only the supplied strict single-posting JSON schema, including", "For a match, extraction includes",
        )
        return SearchPostingSelection, SEARCH_ROLE_INSTRUCTION + "\n" + extraction_rules
    if version == PRIORITY_EXTRACTION_VERSION:
        return PostingCriteriaSelection, QUALIFIED_EXTRACTION_INSTRUCTION
    if version == PARTIAL_EXTRACTION_VERSION:
        return PassageBoundSelection, SOURCE_PASSAGE_INSTRUCTION
    if version == V12_EXTRACTION_VERSION:
        return CredentialBoundSelection, DEMAND_SCOPE_INSTRUCTION
    if version == V11_EXTRACTION_VERSION:
        return CredentialBoundSelection, PARTIAL_EXTRACTION_INSTRUCTION
    if version == EXTRACTION_VERSION:
        return CredentialBoundSelection, CREDENTIAL_INSTRUCTION
    if version == V9_EXTRACTION_VERSION:
        return InferenceBoundSelection, INCOMPLETE_PREFERENCE_INSTRUCTION
    if version == V8_EXTRACTION_VERSION:
        return InferenceBoundSelection, INDEPENDENT_DEMAND_INSTRUCTION
    if version == V7_EXTRACTION_VERSION:
        return InferenceBoundSelection, ROLE_DEMAND_INSTRUCTION
    if version == V6_EXTRACTION_VERSION:
        return InferenceBoundSelection, INFERENCE_INSTRUCTION
    if version == LEGACY_EXTRACTION_VERSION:
        return ExtractionSelection, EXTRACTION_INSTRUCTION
    raise RequirementError("requirements_extraction_contract_changed")
