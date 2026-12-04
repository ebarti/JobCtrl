"""Reuse and revalidate source-bound qualification without per-job inference."""

from __future__ import annotations

import asyncio
from copy import deepcopy
from dataclasses import dataclass
from datetime import datetime, timezone
from functools import partial
from typing import get_args

from pydantic import ValidationError

from jobctrl.app.errors import AppError, ConflictError
from jobctrl.app.model_shared_work import assert_reassessment_scope, current_fit_reassessment, fit_quote_refusal

from .contract import (CONTRACT_VERSION, DIRECT_CATEGORIES, QUALIFIER_FIELDS, current_qualification, qualified_fields, qualification_binding,
                       qualification_key, require_contract, require_demand)
from .models import (
    INDEXED_QUALIFICATION_INSTRUCTIONS, QUALIFICATION_INSTRUCTIONS, QUALIFICATION_PROMPT_VERSION,
    QUALIFICATION_SEMANTICS_VERSION,
    QualificationBatchDecision,
)
from .context_transport import TRANSPORT_INSTRUCTIONS, encode_context
from .cohort_citations import (
    ACHIEVEMENT_INDEX_INSTRUCTIONS, ACHIEVEMENT_INDEX_VERSION, INDEX_COHORT_INSTRUCTIONS, INDEX_INSTRUCTIONS,
    INDEX_VERSION, REQUIREMENT_INDEX_VERSION, RESPONSE_INSTRUCTIONS, RESPONSE_VERSION, CohortQualificationBatch,
    IndexedAchievementQualificationBatch, IndexedCohortAchievementQualificationBatch, IndexedCohortQualificationBatch,
    IndexedQualificationBatch, SLOTTED_ACHIEVEMENT_INDEX_INSTRUCTIONS, SLOTTED_INDEX_INSTRUCTIONS,
    bind_citation_indices, bind_cohort_citations, citation_inventory, indexed_requirement_schema,
)
from .sources import (
    achievement_inventory, achievements, dto, evidence_category, evidence_refs,
    fact_sources, fingerprint, permitted_facts, permits_equivalent_experience, qualification_fingerprint, requirement_source,
    semantic_sources, source_id, uncited_language_withdrawal, validate_citations,
)

ASSESS_ACHIEVEMENT_WIRE = "fit-assess-achievement-selection-v1"
ASSESS_LITERAL_CITATION_WIRE = "fit-assess-citation-selection-v1"
ASSESS_QUALIFICATION_WIRE = "fit-assess-citation-indices-v1"
ASSESS_REQUIREMENT_SLOT_WIRE = "fit-assess-requirement-indices-v1"


@dataclass(frozen=True)
class QualificationBatch:
    accepted: list[dict]
    rejected_quotes: set[str]
    receipt_id: str | None = None


def now() -> str:
    return datetime.now(timezone.utc).isoformat()


def qualification_response_schema(schema, achievement_ids=None, *, source_ids=None, source_refs=None,
                                  indexed=False, indexed_achievements=False, requirement_count=None):
    """Constrain this call's identifier selections while preserving the previous wires."""
    response_schema = schema.model_json_schema()
    row, = get_args(schema.model_fields["requirements"].annotation)
    definitions = response_schema["$defs"]
    fields = definitions[row.__name__]["properties"]
    if requirement_count is not None:
        fields["requirement_index"]["maximum"] = requirement_count
        response_schema["properties"]["requirements"].update(minItems=requirement_count, maxItems=requirement_count)
    if achievement_ids is not None:
        selection = fields["achievement_ids"]
        if not achievement_ids:
            selection["maxItems"] = 0
        elif indexed_achievements:
            selection["items"].update(minimum=1, maximum=len(achievement_ids))
        else:
            selection["items"]["enum"] = sorted(achievement_ids)
    if source_ids is not None:
        citation = "IndexedCitation" if indexed else "Citation"
        shapes = [("Citation", "source_id", definitions.pop(citation))]
        if source_refs is not None:
            selection = "IndexedSourceSelection" if indexed else "SourceSelection"
            shapes.append(("SourceSelection", "source_ref", definitions.pop(selection)))
        for field, role, prefix in (("requirement_citations", "Requirement", "requirement:"),
                                    ("evidence", "Evidence", "evidence:")):
            allowed = sorted(ident for ident in source_ids if ident.startswith(prefix))
            positions = [index for index, ident in enumerate(source_ids, 1) if ident.startswith(prefix)]
            if not allowed:
                fields[field]["maxItems"] = 0
            options = []
            for shape_name, identifier, shape in shapes:
                option = deepcopy(shape)
                if indexed:
                    if positions:
                        if len(positions) != positions[-1] - positions[0] + 1:
                            raise AppError("fit_citation_index_invalid", "Qualification source roles are not contiguous.", 422)
                        option["properties"][identifier].update(minimum=positions[0], maximum=positions[-1])
                else:
                    values = allowed if identifier == "source_id" else sorted(
                        ref for ref, target in source_refs.items() if target.startswith(prefix))
                    if values:
                        option["properties"][identifier]["enum"] = values
                name = role + shape_name
                definitions[name] = {**option, "title": name}
                options.append({"$ref": "#/$defs/" + name})
            fields[field]["items"] = options[0] if len(options) == 1 else {"anyOf": options}
    return response_schema


def _literal_schema_fits(schema):
    # OpenAI Structured Outputs counts all enum values, including shared defs.
    # Count the documented name/value string budget before submitting a request.
    values, characters, pending = 0, 0, [schema]
    while pending:
        node = pending.pop()
        if isinstance(node, dict):
            enum = node.get("enum", [])
            enum_size = sum(len(value) for value in enum if isinstance(value, str))
            if len(enum) > 250 and enum_size > 15_000:
                return False
            values += len(enum)
            characters += enum_size + sum(len(name) for field in ("properties", "$defs") for name in node.get(field, {}))
            if isinstance(node.get("const"), str):
                characters += len(node["const"])
            pending.extend(node.values())
        elif isinstance(node, list):
            pending.extend(node)
    return values <= 1000 and characters <= 120_000


async def decide(model, *, operation, schema, instructions, sources, context, prompt_version="1", response_schema=None,
                 execution=None, on_admitted=None):
    response = await model.determine(
        operation=operation, instructions=instructions, sources=sources,
        response_schema=schema.model_json_schema() if response_schema is None else response_schema, context=context,
        prompt_version=prompt_version, lane="scoring", **({"execution": execution} if execution is not None else {}),
        **({"on_admitted": on_admitted} if on_admitted is not None else {}),
    )
    try:
        accepted = schema.model_validate(response.value)
    except ValidationError:
        raise AppError("fit_model_schema_violation", "The Fit model response did not match its required structure.", 422) from None
    provenance = dto(response.provenance) if not isinstance(response.provenance, dict) else dict(response.provenance)
    if not all(isinstance(provenance.get(key), str) and provenance[key]
               for key in ("receipt_id", "provider", "model", "lane", "input_fingerprint")):
        raise AppError("fit_model_provenance_invalid", "The Fit model receipt cannot be verified.", 422)
    provenance["accepted_result_fingerprint"] = fingerprint(accepted.model_dump())
    return accepted, provenance


class Qualification:
    def __init__(self, *, model, store):
        self.model, self.store = model, store

    def snapshot(self, profile_id="default", connection=None):
        with self.store.read_snapshot(connection) as read:
            return read.profile_snapshot(profile_id)

    async def resolve_many(self, profile_snapshot, requirements: list[dict], requirements_snapshot: dict, *, force=False,
                           initial_assessment=False, reassess_stale=False, restrict_achievement_ids: bool | None = True, restrict_citation_ids=True,
                           use_citation_indices=False, use_requirement_indices=False, reassessment=False,
                           retained_withdrawals=None, cancelled=lambda: False):
        profile = dto(profile_snapshot)
        facts = fact_sources(profile)
        retained_withdrawals = retained_withdrawals or {}
        hashes = {}
        for requirement in requirements:
            require_demand(requirement)
            hashes[qualification_key(requirement)] = qualification_fingerprint(profile, requirement, facts)

        def pending():
            current, missing, heads = {}, [], {}
            with self.store.read_snapshot() as read:
                read.validate_sources(profile_snapshot, requirements_snapshot, facts_only=not reassessment, qualification_only=True)
                for requirement in requirements:
                    ident = qualification_key(requirement)
                    if ident in retained_withdrawals:
                        previous = read.latest_requirement_assessment(profile["profile_id"], requirement["requirement_id"],
                                                                       demand_fingerprint=requirement.get("demand_fingerprint"))
                        if (not current_qualification(previous) or previous["assessment_id"] != retained_withdrawals[ident]
                                or not uncited_language_withdrawal(profile, requirement, previous, facts, read.assessment_sources)):
                            raise ConflictError("The saved language qualification changed before reuse.")
                        current[ident] = previous
                        continue
                    accepted = read.latest_assessment(profile["profile_id"], requirement["requirement_id"], requirement["requirement_revision"],
                                                      source_fingerprint=hashes[ident])
                    if current_qualification(accepted) and not force:
                        current[ident] = accepted
                        continue
                    previous = read.latest_requirement_assessment(profile["profile_id"], requirement["requirement_id"],
                                                                   demand_fingerprint=requirement.get("demand_fingerprint"))
                    if previous is not None and (not (initial_assessment or reassess_stale) or force):
                        raise AppError("fit_refresh_required", "Saved inputs changed. Start a manual Fit refresh to update existing assessments.", 409)
                    heads[ident] = previous["assessment_id"] if previous else None
                    missing.append(requirement)
            return current, missing, heads

        def keys(missing):
            return [f"fit:{profile['profile_id']}:{hashes[qualification_key(row)]}" for row in missing]

        def verify_admission(connection, _receipt_id):
            self.store.assert_initial_reassessment(profile_snapshot, requirements_snapshot, connection)

        current, missing, prior_heads = pending()
        async with self.model.coordinate_work(keys(missing), cancelled) as locked:
            if locked:
                current, missing, prior_heads = pending()
            reused = len(current)
            if missing:
                if cancelled():
                    raise asyncio.CancelledError()
                # New direct demands keep job-local IDs. Rebind an identical
                # factual judgment while holding its shared evidence key.
                rebound, to_assess = [], []
                with self.store.read_snapshot() as read:
                    for requirement in missing:
                        peer = None
                        if (not force and requirement["category"] in DIRECT_CATEGORIES
                                and requirement.get("qualification_fingerprint")):
                            peer = read.equivalent_direct_assessment(profile["profile_id"], hashes[qualification_key(requirement)])
                        if peer is None:
                            to_assess.append(requirement)
                        else:
                            rebound.append(self._rebind_direct(requirement, peer))
                reused += len(rebound)
                shared_keys = keys(to_assess)
                assert_reassessment_scope(shared_keys)
                with self.model.share_receipt(shared_keys) as work:
                    try:
                        batch = await self.candidates(profile_snapshot, to_assess,
                            restrict_achievement_ids=restrict_achievement_ids, restrict_citation_ids=restrict_citation_ids,
                            use_citation_indices=use_citation_indices, use_requirement_indices=use_requirement_indices,
                            on_admitted=verify_admission if reassessment else None, isolate_invalid_quotes=True)
                    except AppError as failure:
                        if work is not None:
                            work.reject(failure.code)
                        raise
                    candidates = [*batch.accepted, *rebound]
                    publish_heads = {key: head for key, head in prior_heads.items() if key not in batch.rejected_quotes}
                    settle_refusal = None
                    if batch.rejected_quotes and work is not None:
                        refused = keys(row for row in to_assess if qualification_key(row) in batch.rejected_quotes)
                        settle_refusal = partial(work.finish_partial_qualification, rejected_keys=refused, receipt_id=batch.receipt_id)
                    try:
                        published = self.store.publish_assessments(candidates, facts, profile_snapshot, requirements_snapshot,
                            dict.fromkeys(publish_heads), expected_prior_assessment_ids=publish_heads,
                            initial_job_id=requirements_snapshot["job_id"] if initial_assessment else None,
                            full_profile=reassessment, cancelled=cancelled, on_published=settle_refusal)
                    except ConflictError as failure:
                        if work is not None:
                            work.reject(failure.code)
                        raise
                    if batch.rejected_quotes:
                        raise fit_quote_refusal(batch.receipt_id, rejected_count=len(batch.rejected_quotes))
                current.update({qualification_key(row): row for row in published})
        return [current[qualification_key(row)] for row in requirements], reused

    @staticmethod
    def _rebind_direct(requirement, peer):
        source = requirement_source(requirement)
        if (not current_qualification(peer) or requirement_source(peer)["text"] != source["text"]
                or not peer["requirement_citations"]
                or any(citation["source_id"] != "requirement:" + qualification_key(peer)
                       or not citation["quote"].strip() or citation["quote"] not in source["text"]
                       for citation in peer["requirement_citations"])):
            raise ConflictError("The direct qualification cannot be bound to the exact current requirement.")
        binding = qualification_key(requirement)
        return {**peer, "requirement_id": requirement["requirement_id"], "job_id": requirement["job_id"],
                "requirement_revision": requirement["requirement_revision"],
                "assessment_id": "fit-assessment-" + fingerprint([peer["assessment_id"], binding]),
                "origin": "revalidated", "reused_direct_assessment_id": peer["assessment_id"],
                "created_at": now(), "requirement_citations": [
                    {**citation, "source_id": "requirement:" + binding} for citation in peer["requirement_citations"]]}

    @staticmethod
    def _batch_sources(requirements, profile, facts):
        own_sources = {}
        sources = []
        for requirement in requirements:
            ident = qualification_key(requirement)
            local = semantic_sources(requirement, facts)
            local[0] = {**local[0], "source_id": "requirement:" + ident}
            own_sources[ident] = local
            sources.append(local[0])
        sources.extend(own_sources[qualification_key(requirements[0])][1:])
        inventory = achievements(profile)
        context = {
            "requirements": [{**qualification_binding(row),
                              "category": row["category"], "name": row["name"], "definition": row["definition"],
                              "capability_definition": row.get("capability_definition"), "alternative": row.get("alternative"),
                              **qualified_fields(row),
                              "source_id": "requirement:" + qualification_key(row),
                              "permitted_evidence_ids": ["evidence:" + source["source_id"] for source in permitted_facts(row, facts)]}
                             for row in requirements],
            "profile_id": profile["profile_id"], "fact_semantics_version": profile["fact_semantics_version"],
            "achievements": [{"achievement_id": ident, "role_id": row["role_id"], "source_refs": row.get("source_refs", [])}
                             for ident, row in inventory.items()],
        }
        return own_sources, sources, inventory, context

    def assert_retired_request(self, receipt, profile, facts, missing):
        _, sources, inventory, context = self._batch_sources(missing, profile, facts)
        return self._verify_retired_request(receipt, sources, inventory, context)

    def _verify_retired_request(self, receipt, sources, inventory, context):
        source_ids = [row["source_id"] for row in sources] if receipt.restricted_citations else None
        schema = qualification_response_schema(
            QualificationBatchDecision, inventory if receipt.restricted_achievements else None, source_ids=source_ids,
        )
        if source_ids is not None and not _literal_schema_fits(schema):
            raise AppError("fit_reassessment_changed", "The earlier request already used indexed citations.", 409)
        packed_context, _ = encode_context(context, sources)
        request = {"operation": "fit.qualification-batch", "instructions": QUALIFICATION_INSTRUCTIONS + TRANSPORT_INSTRUCTIONS,
                   "sources": sources, "context": packed_context, "response_schema": schema,
                   "prompt_version": QUALIFICATION_PROMPT_VERSION, "lane": "scoring"}
        execution = self.model.freeze_execution()
        if self.model.fingerprint(**request, execution=execution) != receipt.input_fingerprint:
            raise AppError("fit_reassessment_changed", "The retired qualification request cannot be reconstructed exactly.", 409)
        return execution

    async def candidates(self, profile_snapshot, requirements: list[dict], *, model=None, request_policy=None,
                         cohort_operation_id=None, restrict_achievement_ids: bool | None = True, restrict_citation_ids=True,
                         use_citation_indices=False, use_requirement_indices=False, on_admitted=None,
                         isolate_invalid_quotes=False) -> QualificationBatch:
        """Prepare one complete source-bound batch; the caller owns atomic publication."""
        if not requirements:
            return QualificationBatch([], set())
        for row in requirements:
            require_demand(row)
        index = {qualification_key(row): row for row in requirements}
        if len(index) != len(requirements):
            raise AppError("fit_qualification_partition_invalid", "The Fit qualification input contains duplicate requirements.", 422)
        profile = dto(profile_snapshot)
        facts = fact_sources(profile)
        own_sources, sources, inventory, context = self._batch_sources(requirements, profile, facts)
        authority_model = model or self.model
        retired = current_fit_reassessment()
        execution = self._verify_retired_request(retired, sources, inventory, context) if retired is not None else None
        cohort = cohort_operation_id is not None
        schema = CohortQualificationBatch if cohort else QualificationBatchDecision
        qualification_instructions = INDEXED_QUALIFICATION_INSTRUCTIONS if use_requirement_indices else QUALIFICATION_INSTRUCTIONS
        instructions = qualification_instructions + TRANSPORT_INSTRUCTIONS + (RESPONSE_INSTRUCTIONS if cohort else "")
        if cohort:
            context = {**context, "cohort_citation_version": RESPONSE_VERSION, "cohort_citation_sources": citation_inventory(sources)}
        bounded_citations = restrict_citation_ids and restrict_achievement_ids is not None
        source_ids = [row["source_id"] for row in sources] if bounded_citations else None
        source_refs = context.get("cohort_citation_sources") if bounded_citations else None
        achievement_ids = inventory if restrict_achievement_ids else None
        response_schema = qualification_response_schema(schema, achievement_ids, source_ids=source_ids, source_refs=source_refs)
        indexed = bounded_citations and (use_citation_indices or use_requirement_indices or not _literal_schema_fits(response_schema))
        if use_requirement_indices and not indexed:
            raise AppError("fit_citation_index_invalid", "Qualification requirement slots need bounded source citations.", 422)
        requirement_bindings = None
        if use_requirement_indices:
            requirement_bindings = [qualification_binding(row) for row in requirements]
            context["qualification_requirement_version"] = REQUIREMENT_INDEX_VERSION
            context["requirements"] = [{**row, "requirement_index": index} for index, row in enumerate(context["requirements"], 1)]
        requirement_count = len(requirement_bindings) if requirement_bindings is not None else None
        indexed_achievements = False
        if indexed:
            schema = IndexedCohortQualificationBatch if cohort else IndexedQualificationBatch
            if use_requirement_indices:
                schema = indexed_requirement_schema(schema)
            citation_instructions = SLOTTED_INDEX_INSTRUCTIONS if use_requirement_indices else INDEX_INSTRUCTIONS
            instructions = qualification_instructions + TRANSPORT_INSTRUCTIONS + citation_instructions + (INDEX_COHORT_INSTRUCTIONS if cohort else "")
            context.update(qualification_citation_version=INDEX_VERSION, qualification_citation_source_ids=source_ids)
            response_schema = qualification_response_schema(schema, achievement_ids, source_ids=source_ids, source_refs=source_refs,
                                                             indexed=True, requirement_count=requirement_count)
            if achievement_ids and not _literal_schema_fits(response_schema):
                indexed_achievements = True
                schema = IndexedCohortAchievementQualificationBatch if cohort else IndexedAchievementQualificationBatch
                if use_requirement_indices:
                    schema = indexed_requirement_schema(schema)
                citation_instructions = SLOTTED_ACHIEVEMENT_INDEX_INSTRUCTIONS if use_requirement_indices else ACHIEVEMENT_INDEX_INSTRUCTIONS
                instructions = (qualification_instructions + TRANSPORT_INSTRUCTIONS + citation_instructions
                                + (INDEX_COHORT_INSTRUCTIONS if cohort else ""))
                context["qualification_achievement_version"] = ACHIEVEMENT_INDEX_VERSION
                response_schema = qualification_response_schema(schema, achievement_ids, source_ids=source_ids,
                    source_refs=source_refs, indexed=True, indexed_achievements=True, requirement_count=requirement_count)
            if not _literal_schema_fits(response_schema):
                raise AppError("fit_citation_index_invalid", "The qualification selection exceeds the supported schema budget.", 422)
        context, transport_binding = encode_context(context, sources)
        request = {"operation": "fit.qualification-batch", "instructions": instructions,
                   "sources": sources, "context": context, "response_schema": response_schema,
                   "prompt_version": QUALIFICATION_PROMPT_VERSION, "lane": "scoring"}
        if request_policy is not None:
            request, transport_binding = request_policy(request, transport_binding)
        if restrict_achievement_ids is None:
            request, execution = self._recover_assess_request(authority_model, request, schema, inventory)
        result, provenance = await decide(
            authority_model, schema=schema, execution=execution, on_admitted=on_admitted,
            **{key: request[key] for key in ("operation", "instructions", "sources", "context", "response_schema", "prompt_version")},
        )
        self._verify_batch_receipt(authority_model, result, provenance, schema=schema)
        citation_bindings = {}
        if indexed:
            indexed_inventory = [row["achievement_id"] for row in context["achievements"]] if indexed_achievements else None
            if indexed_achievements and indexed_inventory != list(achievement_ids):
                raise AppError("fit_achievement_binding_invalid", "The qualification achievement inventory changed.", 422)
            result, bindings = bind_citation_indices(result, sources, context["qualification_citation_source_ids"],
                cohort=cohort, achievement_ids=indexed_inventory, requirement_bindings=requirement_bindings)
            citation_bindings = {qualification_key(row.model_dump()): {"citation_index_binding": binding}
                                 for row, binding in zip(result.requirements, bindings, strict=True)}
        if cohort:
            result, bindings = bind_cohort_citations(result, sources, context["cohort_citation_sources"])
            for row, binding in zip(result.requirements, bindings, strict=True):
                citation_bindings.setdefault(qualification_key(row.model_dump()), {}).update(
                    cohort_operation_id=cohort_operation_id, cohort_citation_binding=binding)
        if transport_binding is not None:
            provenance = {**provenance, "context_transport_binding": transport_binding}
        returned = [qualification_key(row.model_dump()) for row in result.requirements]
        if len(returned) != len(set(returned)) or set(returned) != set(index):
            raise AppError("fit_qualification_partition_invalid", "The Fit response must assess every requested requirement exactly once.", 422)
        decisions, rejected = {}, set()
        for key, row in zip(returned, result.requirements, strict=True):
            try:
                self.validate(row, index[key], facts, inventory, own_sources[key], requirement_source_id="requirement:" + key)
            except AppError as error:
                if not isolate_invalid_quotes or error.code != "fit_non_verbatim_quote":
                    raise
                rejected.add(key)
            else:
                decisions[key] = row
        accepted = [self._record(profile, qualification_fingerprint(profile, requirement, facts), facts, requirement,
                                 decisions[key], {**provenance, **citation_bindings.get(key, {})})
                    for key, requirement in index.items() if key in decisions]
        return QualificationBatch(accepted, rejected, provenance["receipt_id"])

    @staticmethod
    def _recover_assess_request(model, legacy, schema, inventory):
        """Recover an unpinned standalone assessment through its exact owner."""
        binding = model.owned_receipt_binding(legacy["operation"])
        if binding is None:
            return legacy, None
        execution = model.freeze_execution()
        achievement_bound = {**legacy, "response_schema": qualification_response_schema(schema, inventory)}
        for request in (legacy, achievement_bound):
            if model.fingerprint(**request, execution=execution) == binding["input_fingerprint"]:
                return request, execution
        raise AppError("model_operation_changed", "The inputs or selected model for this operation changed.", 409,
                       {"receiptId": binding["receipt_id"]})

    @staticmethod
    def _verify_batch_receipt(model, result, provenance, *, schema=QualificationBatchDecision):
        try:
            receipt = model.receipt(provenance["receipt_id"])
            canonical = schema.model_validate(receipt["value"])
            valid = (receipt.get("status") == "succeeded" and receipt.get("operation") == "fit.qualification-batch"
                     and receipt.get("prompt_version") == QUALIFICATION_PROMPT_VERSION
                     and all(receipt.get(key) == provenance.get(key) for key in (
                         "provider", "model", "lane", "prompt_version", "input_fingerprint", "created_at"))
                     and canonical.model_dump() == result.model_dump())
        except (AppError, KeyError, TypeError, ValueError):
            valid = False
        if not valid:
            raise AppError("fit_model_provenance_invalid", "The Fit qualification batch receipt cannot be verified.", 422)

    @staticmethod
    def _record(profile, source_hash, facts, requirement, result, provenance):
        record = {
            "contract_version": CONTRACT_VERSION,
            "qualification_semantics_version": QUALIFICATION_SEMANTICS_VERSION,
            "qualification_prompt_version": QUALIFICATION_PROMPT_VERSION,
            "assessment_id": "fit-assessment-" + fingerprint({
                "profile_id": profile["profile_id"], "requirement_id": requirement["requirement_id"],
                "requirement_revision": requirement["requirement_revision"], "sources": source_hash,
                "determination": provenance["receipt_id"],
            }),
            "profile_id": profile["profile_id"], "fact_semantics_version": profile["fact_semantics_version"],
            "source_fingerprint": source_hash, "requirement_id": requirement["requirement_id"],
            "requirement_revision": requirement["requirement_revision"], "definition": requirement["definition"],
            "category": requirement["category"], "name": requirement["name"],
            "demand_fingerprint": requirement.get("demand_fingerprint"),
            **{key: requirement[key] for key in ("capability_definition", "normalization_version", "demand_provenance", "catalog_link_status")
               if key in requirement},
            **({"job_id": requirement["job_id"]} if (requirement.get("category") in DIRECT_CATEGORIES
               or requirement.get("catalog_link_status") == "unresolved") else {}),
            **{key: requirement[key] for key in ("alternative", "qualification", "subjects", "language", "proficiency", "credential", "conditions", *QUALIFIER_FIELDS) if key in requirement},
            "kind": result.kind, "strength": result.strength,
            "evidence_route": result.evidence_route, "wording_support": result.wording_support,
            "achievement_inventory": achievement_inventory(profile),
            "confidence": result.confidence, "rationale": result.rationale,
            "evidence_refs": evidence_refs(result.evidence, facts), "achievement_ids": result.achievement_ids,
            "keywords": result.keywords, "eligibility": result.eligibility,
            "blocker_category": result.blocker_category, "warning_category": result.warning_category,
            "requirement_citations": [row.model_dump() for row in result.requirement_citations],
            "determination_id": provenance["receipt_id"],
            "provenance": {**provenance, "qualification_result_fingerprint": fingerprint(result.model_dump())},
            "origin": "model", "created_at": now(),
        }
        return record

    @staticmethod
    def validate(result, requirement, facts, inventory, sources, *, requirement_source_id="requirement"):
        require_contract(requirement)
        if (result.requirement_id != requirement["requirement_id"]
                or result.requirement_revision != str(requirement["requirement_revision"])
                or result.demand_fingerprint != requirement.get("demand_fingerprint")):
            raise AppError("fit_requirement_binding_invalid", "The Fit response referenced a different requirement.", 422)
        requirement_quotes_valid = validate_citations(result.requirement_citations, sources, required_ids=(requirement_source_id,),
                                                       defer_non_verbatim=True)
        if any(citation.source_id == requirement_source_id for citation in result.evidence):
            raise AppError("fit_evidence_binding_invalid", "Employer requirements cannot prove candidate facts.", 422)
        evidence_quotes_valid = validate_citations(result.evidence, sources, defer_non_verbatim=True)
        supported = result.kind in {"matched", "transferable"}
        category = requirement["category"]
        if (category == "education" and supported and result.evidence_route is None
                or category != "education" and result.evidence_route is not None
                or result.evidence_route == "equivalent_experience" and not permits_equivalent_experience(requirement)
                ):
            raise AppError("fit_evidence_route_invalid", "The qualification route does not match the recorded education alternative.", 422)
        permitted = {row["source_id"] for row in permitted_facts(requirement, facts, evidence_route=result.evidence_route)}
        refs = evidence_refs(result.evidence, facts)
        if category == "education" and refs and result.evidence_route is None:
            raise AppError("fit_evidence_route_invalid", "Education evidence must record the assessed degree or explicit equivalent-experience route.", 422)
        if any(ref["source_id"] not in permitted for ref in refs) or len(refs) != len(result.evidence):
            raise AppError("fit_evidence_category_invalid", "The qualification cited a source outside this requirement's permitted evidence category.", 422)
        if (supported and not refs
                or result.kind == "matched" and result.strength is None
                or result.kind != "matched" and result.strength is not None):
            raise AppError("fit_support_binding_invalid", "The Fit verdict lacks its required factual support.", 422)
        if category == "credential" and (result.kind == "transferable"
                or supported and (result.strength != "direct" or len({ref["source_id"] for ref in refs}) != 1)):
            raise AppError("fit_credential_binding_invalid", "A credential match requires one directly supporting saved credential.", 422)
        cited_sources = [row for row in facts if row["source_id"] in {ref["source_id"] for ref in refs}]
        section_supported = any(evidence_category(row) in {"skill", *DIRECT_CATEGORIES}
                                or row.get("kind") == "role" for row in cited_sources)
        if (supported and result.wording_support == "none"
                or not supported and result.wording_support != "none"
                or supported and result.wording_support == "section" and category not in DIRECT_CATEGORIES and not section_supported
                or result.wording_support == "achievement" and (category in DIRECT_CATEGORIES or not result.achievement_ids)):
            raise AppError("fit_wording_support_invalid", "The wording support route lacks its required factual source category.", 422)
        if result.achievement_ids and (category in {"language", "credential"} or category == "education" and result.evidence_route != "equivalent_experience"):
            raise AppError("fit_achievement_binding_invalid", "This direct demand cannot be supported by achievement IDs.", 422)
        if len(set(result.achievement_ids)) != len(result.achievement_ids):
            raise AppError("fit_achievement_binding_invalid", "The Fit response duplicated an achievement ID.", 422)
        cited = {ref["source_id"] for ref in evidence_refs(result.evidence, facts)}
        for ident in result.achievement_ids:
            if (not supported or ident not in inventory
                    or not cited.intersection(source_id(ref) for ref in inventory[ident].get("source_refs", []))):
                raise AppError("fit_achievement_binding_invalid", "The Fit response referenced an unsupported achievement.", 422)
        if result.kind == "blocked" and not result.evidence:
            raise AppError("fit_blocker_evidence_missing", "A typed factual mismatch requires cited permitted evidence.", 422)
        if not (requirement_quotes_valid and evidence_quotes_valid):
            raise AppError("fit_non_verbatim_quote", "The model evidence does not match its exact source.", 422)
