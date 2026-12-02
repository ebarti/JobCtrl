"""Versioned provider contracts for source-bound requirements extraction."""

from typing import Annotated, Literal

from pydantic import Field, StrictStr

from .domain import CredentialDemand, EXTRACTION_INSTRUCTION, ExtractionSelection, RequirementError, SelectedRequirement


LEGACY_EXTRACTION_VERSION = "requirements-v2-extract-v5-content-bound"
V6_EXTRACTION_VERSION = "requirements-v2-extract-v6-inference-rationale"
V7_EXTRACTION_VERSION = "requirements-v2-extract-v7-role-demands"
V8_EXTRACTION_VERSION = "requirements-v2-extract-v8-independent-demands"
V9_EXTRACTION_VERSION = "requirements-v2-extract-v9-incomplete-preferences"
EXTRACTION_VERSION = "requirements-v2-extract-v10-credentials"
PARTIAL_EXTRACTION_VERSION = "requirements-v2-extract-v11-undetermined"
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


def extraction_wire(version):
    if version == PARTIAL_EXTRACTION_VERSION:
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
