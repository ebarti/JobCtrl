"""Exact approved-wording reuse and grouped, source-bound expression gaps."""

from __future__ import annotations

import asyncio
from contextlib import AsyncExitStack

from jobctrl.app.errors import AppError, ConflictError
from jobctrl.app.model_capacity import retry_model_admission_outside_coordination
from jobctrl.app.model_custody import model_child_scope

from .contract import (CONTRACT_VERSION, current_contract, qualification_binding, qualification_key,
                       reusable, wording_demands, wording_selection_inputs)
from .coverage_groups import (
    GROUPED_COVERAGE_INSTRUCTIONS, GroupedCoverageDecision, coverage_record, group_sources,
    owned_support, relation_key, validate_group_decision,
)
from .coverage_retries import prepare_wording_retries
from .coverage_current import (JobCoverageSources, QualificationLookupCache, collect_groups, current_mapping,
                               group_bindings, publish_selection, rebind_mapping)
from .qualification import decide, now
from .models import WORDING_GROUP_VERSION, WORDING_PROMPT_VERSION
from .serialization import encoded
from .sources import (
    achievements, approved_fingerprint, citations_still_bound, dto, fact_fingerprint, fact_sources, fingerprint, source_id,
)


def variant_fingerprint(variant: dict) -> str:
    return fingerprint({key: variant.get(key) for key in (
        "variant_id", "revision", "achievement_id", "text", "approval_id", "source_refs",
    )})


class Coverage:
    def __init__(self, *, model, profile, store, qualification):
        self.model, self.profile, self.store = model, profile, store
        self.qualification = qualification

    async def refresh(self, profile_snapshot, requirements_snapshot, requirements: list[dict], *,
                      prepare_wording=True, cancelled=lambda: False, operation=None,
                      assessed_receipts: frozenset[str] = frozenset(), model_owner: str | None = None,
                      expected_score_revision: int | None = None) -> dict:
        if requirements_snapshot.get("status") == "partial":
            self._check_cancelled(cancelled, operation)
            return {"status": "skipped", "reason": "requirements_partial", **self._result([], operation)}
        requirements = [row for row in requirements if reusable(row)]
        if "demands" in requirements_snapshot and requirements_snapshot.get("partial_job_ids"):
            eligible = {qualification_key(row) for row in wording_demands(requirements_snapshot)}
            requirements = [row for row in requirements if qualification_key(row) in eligible]
        if operation is not None and operation.retry_wording_proposal_ids:
            plans = prepare_wording_retries(self, profile_snapshot, requirements_snapshot, requirements, operation)
            proposals = []
            for achievement, entries, record, previous in plans:
                proposal = await self._request_wording(profile_snapshot, requirements_snapshot, achievement, entries,
                    record, cancelled=cancelled, operation=operation, retry_proposal=previous)
                if proposal is None:
                    raise ConflictError("The selected authoring retry no longer has an expression gap.")
                proposals.append(proposal)
            self._check_cancelled(cancelled, operation)
            return self._result(proposals, operation, reused_groups=len(plans))
        if model_owner is not None:
            assessed_receipts |= self.model.receipts_for_child_owners(model_owner, "fit.wording-coverage-grouped")
        profile = dto(profile_snapshot)
        facts = fact_sources(profile)
        variants = profile["approved_variants"]
        inventory = achievements(profile)
        original_requirements_snapshot = requirements_snapshot
        self._check_cancelled(cancelled, operation)
        lookup_cache = QualificationLookupCache() if operation is None and "job_id" in requirements_snapshot else None
        with self.store.read_snapshot() as read:
            read.validate_sources(profile_snapshot, requirements_snapshot, facts_only=False)
            groups, catalog, maintained = collect_groups(read, profile, requirements, lookup_cache=lookup_cache)
            if lookup_cache is not None:
                requirements_snapshot = JobCoverageSources(requirements_snapshot, requirements,
                    group_bindings(groups), approved_fingerprint(profile), lookup_cache, expected_score_revision)
                requirements_snapshot.assert_score_current(read)
            else:
                requirements_snapshot = catalog
            group_fingerprints = {ident: read.current_wordings_fingerprint(profile["profile_id"], achievement_ids=[ident])
                                  for ident in groups}

        prepared = []
        assessed = reused = assessed_groups = reused_groups = 0
        proposals = []
        current_groups = []
        for achievement_id, entries in groups.items():
            self._check_cancelled(cancelled, operation)
            entries.sort(key=lambda item: qualification_key(item[0]))
            approved = [row for row in variants if row["achievement_id"] == achievement_id]
            heads = [row for row in maintained if row["achievement_id"] == achievement_id]
            relations, reused_count = self._current_relations(
                profile, entries, approved, facts, profile_snapshot, requirements_snapshot, cancelled, operation,
                maintained=heads,
            )
            previous_assessments = sum(row.get("determination_id") in assessed_receipts for row in relations.values())
            assessed += previous_assessments
            reused += reused_count - previous_assessments
            current_groups.append((achievement_id, entries, approved, relations, heads))

        # Restore every unchanged exact relation before finding gaps. A binding
        # under another supported achievement can satisfy the requirement too.
        for achievement_id, entries, approved, relations, heads in current_groups:
            self._check_cancelled(cancelled, operation)
            rebound = rebind_mapping(self, profile=profile, entries=entries, variants=approved, relations=relations,
                heads=heads, profile_snapshot=profile_snapshot, requirements_snapshot=requirements_snapshot,
                achievement_id=achievement_id, expected_fingerprint=group_fingerprints[achievement_id],
                cancelled=cancelled, operation=operation)
            if rebound or current_mapping(entries, approved, relations, heads):
                assessed_here = (any(row.get("determination_id") in assessed_receipts for row in relations.values())
                                 or any((head.get("selection_provenance") or {}).get("receipt_id") in assessed_receipts for head in heads))
                assessed_groups += int(assessed_here)
                reused_groups += int(not assessed_here)
                continue
            retained_ids, retained = self._retained_requests(profile, inventory[achievement_id], entries)
            missing = {relation_key(requirement, variant)
                       for requirement, _ in entries for variant in approved
                       if relation_key(requirement, variant) not in relations}
            outstanding = {qualification_key(requirement) for requirement, _ in entries
                           if not any(relation.get("covered") for (ident, _), relation in relations.items()
                                      if ident == qualification_key(requirement))}
            group_facts, sources, bindings, group_key = self._group_inputs(
                profile, inventory[achievement_id], entries, approved, facts, maintained=heads,
            )
            owned_ids = {ref["source_id"] for row in bindings for ref in row["evidence_refs"]}
            retained_record = self.store.wording_group_decision(group_key)
            if retained_record is None and operation is not None:
                retained_record = operation.checkpoint_value(group_key)
            execution = self.model.freeze_execution() if operation is None and retained_record is None else None

            def validate_admission(connection, _receipt_id):
                # The last source check rolls back the reservation if a peer
                # changed the group while the gateway refreshed its capacity.
                with self.store.read_snapshot(connection) as read:
                    read.validate_sources(profile_snapshot, requirements_snapshot)

            async def accept_group():
                record = retained_record
                async with AsyncExitStack() as stack:
                    if record is None:
                        requested_relations = [self._relation_binding(requirement, variant, assessment)
                                               for requirement, assessment in entries for variant in approved
                                               if relation_key(requirement, variant) in missing]
                        request = dict(
                            operation="fit.wording-coverage-grouped", instructions=GROUPED_COVERAGE_INSTRUCTIONS,
                            sources=sources, response_schema=GroupedCoverageDecision.model_json_schema(),
                            context={
                                "binding": {"profile_id": profile["profile_id"], "achievement_id": achievement_id,
                                            "achievement_source_refs": inventory[achievement_id].get("source_refs", []),
                                            "requirements": bindings, "approved_variants": approved},
                                "accepted_qualifications": [assessment for _, assessment in entries],
                                "missing_relations": requested_relations,
                                "current_relations": list(relations.values()),
                                "current_wordings": wording_selection_inputs(heads),
                                "covered_requirement_ids": sorted({row["requirement_id"] for row, _ in entries
                                                                   if qualification_key(row) not in outstanding}),
                                "covered_demand_bindings": [qualification_binding(row) for row, _ in entries
                                                            if qualification_key(row) not in outstanding],
                                "retained_requirement_ids": sorted({row["requirement_id"] for row, _ in entries
                                                                    if qualification_key(row) in retained_ids}),
                                "retained_demand_bindings": [qualification_binding(row) for row, _ in entries
                                                             if qualification_key(row) in retained_ids],
                                "retained_requests": retained,
                            }, prompt_version=WORDING_PROMPT_VERSION,
                        )
                        if execution is not None:
                            request["execution"] = execution
                            digest = self.model.fingerprint(lane="scoring", **request)
                            await stack.enter_async_context(self.model.coordinate_work(
                                [f"fit.wording-coverage-grouped:{digest}"], cancelled, require_model_owner=False,
                            ))
                            # The peer may have published while this job was waiting.
                            # Reuse only the accepted group from the identical gateway request.
                            accepted = self.store.wording_group_decision(group_key)
                            if accepted is not None and accepted["provenance"]["input_fingerprint"] == digest:
                                record = accepted
                    inferred = record is None
                    if inferred:
                        if expected_score_revision is not None:
                            with self.store.read_snapshot() as read:
                                read.validate_sources(profile_snapshot, requirements_snapshot)
                        # Preserve the existing owner and its recovery digest.
                        group_owner = "coverage:" + fingerprint((profile["profile_id"], achievement_id))
                        with model_child_scope(model_owner, group_owner):
                            result, provenance = await decide(self.model, schema=GroupedCoverageDecision, **request,
                                on_admitted=validate_admission if expected_score_revision is not None else None)
                        self._validate_group(result, achievement_id, entries, approved, group_facts, sources,
                                             missing, relations, retained_ids, outstanding, owned_ids=owned_ids)
                        record = {
                            "contract_version": CONTRACT_VERSION,
                            "group_key": group_key, "profile_id": profile["profile_id"], "achievement_id": achievement_id,
                            "requirements": bindings, "source_fingerprint": fingerprint(sources),
                            "current_wordings": wording_selection_inputs(heads),
                            "requested_relations": requested_relations,
                            "approved_variant_fingerprints": [{"variant_id": row["variant_id"], "revision": row["revision"],
                                                              "fingerprint": variant_fingerprint(row)} for row in approved],
                            "decision": result.model_dump(), "provenance": provenance, "created_at": now(),
                        }
                        self._check_cancelled(cancelled, operation)
                        if operation is not None:
                            operation.checkpoint(group_key, record)
                    else:
                        result = GroupedCoverageDecision.model_validate(record["decision"])
                        provenance = record["provenance"]
                        # A later user review suppresses authoring below without
                        # reopening an already retained semantic determination.
                        self._validate_group(result, achievement_id, entries, approved, group_facts, sources,
                                             missing, relations, set(), None, owned_ids=owned_ids,
                                             expected={(qualification_key(row), row["variant_id"])
                                                       for row in record["requested_relations"]})
                    accepted_record = self.store.publish_wording_group_decision(
                        record, profile_snapshot, requirements_snapshot, [assessment for _, assessment in entries],
                        expected_wordings=group_fingerprints[achievement_id] if isinstance(requirements_snapshot, JobCoverageSources) else None,
                        cancelled=cancelled,
                    )
                return accepted_record, record, result, provenance, inferred

            accepted_record, record, result, provenance, inferred = await (
                retry_model_admission_outside_coordination("scoring", accept_group)
                if operation is None and retained_record is None else accept_group()
            )
            if accepted_record != record:
                record = accepted_record
                result = GroupedCoverageDecision.model_validate(record["decision"])
                provenance = record["provenance"]
                self._validate_group(result, achievement_id, entries, approved, group_facts, sources,
                                     missing, relations, set(), None, owned_ids=owned_ids,
                                     expected={(qualification_key(row), row["variant_id"])
                                               for row in record["requested_relations"]})
            assessed_here = inferred or provenance["receipt_id"] in assessed_receipts
            assessed_groups += int(assessed_here)
            reused_groups += int(not assessed_here)
            requirement_index = {qualification_key(requirement): (requirement, assessment)
                                 for requirement, assessment in entries}
            variant_index = {row["variant_id"]: row for row in approved}
            for decision in result.relations:
                if (qualification_key(decision.model_dump()), decision.variant_id) not in missing:
                    continue
                self._check_cancelled(cancelled, operation)
                requirement, assessment = requirement_index[qualification_key(decision.model_dump())]
                variant = variant_index[decision.variant_id]
                relation = coverage_record(decision, profile=profile, requirement=requirement, assessment=assessment,
                    variant=variant, facts=group_facts, provenance=provenance, variant_fingerprint=variant_fingerprint(variant))
                self.store.publish_coverage(relation, profile_snapshot, requirements_snapshot, assessment, cancelled=cancelled)
                assessed += int(assessed_here)
                reused += int(not assessed_here)
            publish_selection(self, result=result, record=record, profile=profile,
                profile_snapshot=profile_snapshot, requirements_snapshot=requirements_snapshot,
                achievement_id=achievement_id, entries=entries, variants=approved, heads=heads,
                expected_fingerprint=group_fingerprints[achievement_id], cancelled=cancelled, operation=operation)
            if prepare_wording and result.action in {"propose_wording", "propose_consolidation"}:
                prepared.append((achievement_id, entries, record))
            proposals.extend(retained if prepare_wording else [])

        # Proposals advance Profile's wording revision. Finish all decisions
        # against the frozen factual/approved inventory before any authoring.
        for achievement_id, entries, record in prepared:
            self._check_cancelled(cancelled, operation)
            proposal = await self._request_wording(
                profile_snapshot, requirements_snapshot, inventory[achievement_id], entries, record,
                cancelled=cancelled, operation=operation, model_owner=model_owner,
            )
            if proposal is not None:
                proposals.append(proposal)
        self._check_cancelled(cancelled, operation)
        self._current_profile(profile_snapshot)
        with self.store.read_snapshot() as read:
            read.validate_sources(profile_snapshot, requirements_snapshot)
            read.validate_sources(profile_snapshot, original_requirements_snapshot)
        return self._result(proposals, operation, assessed_relations=assessed, reused_relations=reused,
                            assessed_groups=assessed_groups, reused_groups=reused_groups)

    @staticmethod
    def _result(proposals, operation, *, assessed_relations=0, reused_relations=0, assessed_groups=0, reused_groups=0):
        proposals = list({row["proposal_id"]: row for row in proposals}.values())
        failures = [row for row in proposals if row["status"] in {"failed", "uncertain", "generating"}]
        if operation is not None:
            for proposal in failures:
                operation.record_wording_failure(proposal)
        return {"contract_version": CONTRACT_VERSION, "assessed_relations": assessed_relations, "reused_relations": reused_relations,
                "assessed_groups": assessed_groups, "reused_groups": reused_groups,
                "proposals": proposals, "wording_failures": failures}

    def _group_inputs(self, profile, achievement, entries, variants, facts, *, maintained=()):
        allowed = {source_id(ref) for ref in achievement.get("source_refs", [])}
        allowed.update(ref["source_id"] for _, assessment in entries for ref in assessment["evidence_refs"])
        allowed.update(source_id(ref) for variant in variants for ref in variant["source_refs"])
        group_facts = [source for source in facts if source["source_id"] in allowed]
        sources = group_sources(entries, variants, group_facts)
        bindings = [self._requirement_binding(requirement, assessment, achievement) for requirement, assessment in entries]
        group_key = "fit-wording-group-" + fingerprint({
            "format": WORDING_GROUP_VERSION, "contract_version": CONTRACT_VERSION, "profile_id": profile["profile_id"],
            "achievement_id": achievement["achievement_id"], "achievement": achievement, "sources": sources,
            "requirements": [{key: row[key] for key in row if key not in {
                "support_receipt_id", "support_rationale",
            }} for row in bindings],
            "approved_variants": [variant_fingerprint(row) for row in variants],
            "current_wordings": wording_selection_inputs(maintained),
        })
        return group_facts, sources, bindings, group_key

    @staticmethod
    def _validate_group(result, achievement_id, entries, variants, facts, sources, missing, relations,
                        retained_ids, outstanding, *, owned_ids, expected=None):
        validate_group_decision(result, achievement_id=achievement_id, entries=entries, variants=variants,
            facts=facts, sources=sources, missing_relations=missing if expected is None else expected, current_relations=relations,
            retained_requirement_ids=retained_ids, owned_source_ids=owned_ids)
        if not set(missing).issubset((qualification_key(row.model_dump()), row.variant_id) for row in result.relations):
            raise AppError("fit_wording_binding_invalid", "The retained grouped response omitted required relations.", 422)
        if outstanding is not None and not {qualification_key(row.model_dump()) for row in result.gap_demand_bindings}.issubset(outstanding):
            raise AppError("fit_wording_gap_invalid", "An approved wording already covers the requested expression gap.", 422)

    @staticmethod
    def _relation_binding(requirement, variant, assessment):
        return {**qualification_binding(requirement), "assessment_id": assessment["assessment_id"],
                "achievement_id": variant["achievement_id"], "variant_id": variant["variant_id"],
                "variant_revision": str(variant["revision"])}

    @staticmethod
    def _requirement_binding(requirement, assessment, achievement):
        return {"contract_version": CONTRACT_VERSION, "requirement_id": requirement["requirement_id"], "requirement_revision": requirement["requirement_revision"],
                "definition": requirement["definition"], "category": requirement["category"], "name": requirement["name"],
                "demand_fingerprint": requirement["demand_fingerprint"],
                "capability_definition": requirement["capability_definition"],
                "normalization_version": requirement["normalization_version"],
                "qualification_semantics_version": assessment["qualification_semantics_version"],
                "qualification_prompt_version": assessment["qualification_prompt_version"],
                "assessment_id": assessment["assessment_id"],
                "support_kind": assessment["kind"], "support_strength": assessment.get("strength"),
                "qualification_determination_id": assessment["determination_id"],
                "support_receipt_id": assessment.get("revalidation_provenance", {}).get("receipt_id", assessment["determination_id"]),
                "support_rationale": assessment["rationale"], "evidence_refs": owned_support(achievement, assessment),
                "accepted_evidence_refs": assessment["evidence_refs"]}

    def _current_relations(self, profile, entries, variants, facts, profile_snapshot, requirements_snapshot,
                           cancelled, operation, *, maintained=()):
        relations = {}
        for requirement, assessment in entries:
            for variant in variants:
                self._check_cancelled(cancelled, operation)
                if not variant.get("approval_id") or not variant.get("source_refs"):
                    raise AppError("fit_unapproved_wording", "Coverage requires exact approved wording and source bindings.", 409)
                relation = self.store.coverage(
                    profile["profile_id"], requirement["requirement_id"], requirement["requirement_revision"],
                    assessment["assessment_id"], variant["variant_id"], variant["revision"],
                )
                if relation is None or relation["variant_fingerprint"] != variant_fingerprint(variant):
                    previous = next((binding for row in maintained if row["requirement_id"] == requirement["requirement_id"]
                                     and row["variant_id"] == variant["variant_id"]
                                     for binding in row.get("demand_bindings", [])
                                     if binding["demand_fingerprint"] == requirement["demand_fingerprint"]), None)
                    relation = self._reuse_revalidated(profile, requirement, assessment, variant, facts,
                        preferred_relation_id=previous["relation_id"] if previous else None)
                    if relation is not None:
                        self.store.publish_coverage(relation, profile_snapshot, requirements_snapshot, assessment,
                                                    cancelled=cancelled)
                if relation is not None:
                    relations[relation_key(requirement, variant)] = relation
        return relations, len(relations)

    def _has_covered(self, profile, requirement, assessment, variants):
        for variant in variants:
            if variant["achievement_id"] not in assessment["achievement_ids"]:
                continue
            relation = self.store.coverage(
                profile["profile_id"], requirement["requirement_id"], requirement["requirement_revision"],
                assessment["assessment_id"], variant["variant_id"], variant["revision"],
            )
            if relation and relation["covered"] and relation["variant_fingerprint"] == variant_fingerprint(variant):
                return True
        return False

    def _reuse_revalidated(self, profile, requirement, assessment, variant, facts, *, preferred_relation_id=None):
        retained = self.store.prior_coverage(
            profile["profile_id"], requirement["requirement_id"], requirement["requirement_revision"],
            variant["variant_id"], variant["revision"],
        )
        retained.sort(key=lambda row: row["relation_id"] != preferred_relation_id)
        for relation in retained:
            if (not current_contract(relation) or relation["qualification_determination_id"] != assessment["determination_id"]
                    or relation.get("demand_fingerprint") != requirement["demand_fingerprint"]
                    or relation["variant_fingerprint"] != variant_fingerprint(variant)
                    or not citations_still_bound(relation["source_refs"], facts)):
                continue
            current = {row["source_id"]: row for row in facts}
            return {**relation, "relation_id": "fit-coverage-" + fingerprint({
                "previous": relation["relation_id"], "assessment": assessment["assessment_id"],
            }), "assessment_id": assessment["assessment_id"], "revalidated_from": relation["relation_id"],
                "source_refs": [{**ref, "revision": current[ref["source_id"]]["revision"]}
                                for ref in relation["source_refs"]], "created_at": now()}
        return None

    def _retained_requests(self, profile, achievement, entries):
        retained, requirements = {}, set()
        for requirement, assessment in entries:
            refs = self._source_refs(owned_support(achievement, assessment))
            for binding in self.store.wording_requests(profile["profile_id"], requirement["requirement_id"],
                                                       requirement["requirement_revision"]):
                if binding.get("achievement_id") != achievement["achievement_id"]:
                    continue
                members = binding.get("requirements", [binding])
                member = next((row for row in members if qualification_key(row) == qualification_key(requirement)), None)
                if (member is None or member.get("qualification_determination_id") != assessment["determination_id"]
                        or self._source_refs(member.get("evidence_refs", binding.get("evidence_refs", []))) != refs):
                    continue
                proposal = self.profile.get_authoring_request(binding["origin_key"], profile["profile_id"])
                if proposal is not None:
                    proposal = self.profile.get_authoring_proposal(proposal["proposal_id"], profile["profile_id"],
                                                                  follow_retry=True)
                    gaps = binding.get("gap_requirement_ids")
                    if gaps is None and "requirements" in binding:
                        detail = self.profile.get_authoring_proposal(proposal["proposal_id"], profile["profile_id"], include_brief=True)
                        gaps = detail["brief"]["origin_metadata"].get("gap_requirement_ids", []) if detail else []
                    gap_bindings = binding.get("gap_demand_bindings", [])
                    if (requirement["requirement_id"] not in (gaps if gaps is not None else [binding["requirement_id"]])
                            or qualification_key(requirement) not in {qualification_key(row) for row in gap_bindings}):
                        continue
                    retained[proposal["proposal_id"]] = {**proposal, "achievement_id": achievement["achievement_id"],
                                                        "requirement_ids": gaps or [requirement["requirement_id"]]}
                    requirements.add(qualification_key(requirement))
        return requirements, list(retained.values())

    @staticmethod
    def _source_refs(refs):
        return sorted({(ref["source_id"], str(ref["revision"])): {
            "source_id": ref["source_id"], "revision": ref["revision"],
        } for ref in refs}.values(), key=lambda ref: ref["source_id"])

    def _current_profile(self, frozen):
        profile = dto(frozen)
        current = self.qualification.snapshot(profile["profile_id"])
        actual = dto(current)
        if (fact_fingerprint(actual) != fact_fingerprint(profile)
                or sorted(variant_fingerprint(row) for row in actual["approved_variants"])
                != sorted(variant_fingerprint(row) for row in profile["approved_variants"])):
            raise ConflictError("The frozen factual or approved wording inventory changed during preparation.",
                                reason="stale_profile_version")
        return current

    async def _request_wording(self, profile_snapshot, requirements_snapshot, achievement, entries, record, *,
                               cancelled, operation, retry_proposal=None, model_owner=None):
        profile = dto(profile_snapshot)
        retained_ids, _ = self._retained_requests(profile, achievement, entries) if retry_proposal is None else (set(), [])
        action = record["decision"]["action"]
        consolidation = action == "propose_consolidation"
        requested_gaps = (record["decision"]["gap_demand_bindings"] if retry_proposal is None
                          else retry_proposal["brief"]["origin_metadata"]["gap_demand_bindings"])
        gap_bindings = [binding for binding in requested_gaps if qualification_key(binding) not in retained_ids
                and not any(qualification_key(requirement) == qualification_key(binding) and any(
                    variant["achievement_id"] == achievement["achievement_id"]
                    and self._has_covered(profile, requirement, assessment, [variant])
                    for variant in profile["approved_variants"]) for requirement, assessment in entries)]
        gaps = sorted({row["requirement_id"] for row in gap_bindings})
        if not gaps and not consolidation:
            return None
        bindings = [self._requirement_binding(requirement, assessment, achievement) for requirement, assessment in entries]
        replacement_ids = set(record["decision"].get("replacement_variant_ids", []))
        if not replacement_ids:
            replacement_ids.update(row["variant_id"] for row in record.get("current_wordings", []))
            replacement_ids.update(row["variant_id"] for row in record["decision"].get("selected_relations", []))
        replacement_variants = [{"variant_id": row["variant_id"], "variant_revision": row["revision"]}
                                for row in profile["approved_variants"] if row["variant_id"] in replacement_ids]
        accepted = {ref["source_id"]: ref for _, assessment in entries for ref in assessment["evidence_refs"]}
        chosen = [accepted[cite["source_id"][len("evidence:"):]] for cite in record["decision"]["citations"]
                  if cite["source_id"].startswith("evidence:") and cite["source_id"][len("evidence:"):] in accepted]
        refs = self._source_refs([*chosen, *[ref for row in bindings for ref in row["evidence_refs"]]])
        origin = "fit-wording-" + fingerprint({
            "profile_id": profile["profile_id"], "achievement_id": achievement["achievement_id"],
            "gap_requirement_ids": sorted(gaps),
            "gap_demand_bindings": gap_bindings,
            **({"authoring_action": action, "replacement_variant_ids": record["decision"]["replacement_variant_ids"]}
               if consolidation else {}),
            "requirements": [{"requirement_id": row["requirement_id"], "requirement_revision": row["requirement_revision"],
                              "demand_fingerprint": row["demand_fingerprint"],
                              "qualification_semantics_version": row["qualification_semantics_version"],
                              "qualification_prompt_version": row["qualification_prompt_version"],
                              "evidence_refs": self._source_refs(row["evidence_refs"])} for row in bindings],
        })
        retry_metadata = {}
        if retry_proposal is not None:
            origin = "fit-wording-retry-" + fingerprint({"previous_proposal_id": retry_proposal["proposal_id"],
                "previous_origin_key": retry_proposal["origin_key"], "operation_id": operation.operation_id})
            retry_metadata = {"retry_of_proposal_id": retry_proposal["proposal_id"],
                              "retry_of_origin_key": retry_proposal["origin_key"],
                              "prior_remote_outcome": "unknown" if retry_proposal["status"] == "failed" else "semantic_uncertain"}
        self._check_cancelled(cancelled, operation)
        current = self._current_profile(profile_snapshot)
        with self.store.read_snapshot() as read:
            for _, assessment in entries:
                read.validate_sources(current, requirements_snapshot, assessment, facts_only=False)
        prior = self.profile.get_authoring_request(origin, profile["profile_id"])
        if prior is None and operation is not None:
            operation.reserve_wording(achievement["achievement_id"])
        brief = {
            "origin_key": origin, "profile_id": profile["profile_id"], "profile_revision": dto(current)["profile_revision"],
            "fact_semantics_version": profile["fact_semantics_version"], "achievement_id": achievement["achievement_id"],
            "evidence_refs": refs, "support_receipt_id": record["provenance"]["receipt_id"],
            "requested_expression": (
                "Prepare at most one reviewable wording alternative for this achievement's COMPLETE relevant "
                "requirement set. Preserve supported meaning already present in approved wording, and address "
                "the meaningful new expression gaps together, or consolidate the specified exact existing "
                "wordings into one faithful wording when this is a consolidation request. Preserve factual support levels and remaining "
                "qualification gaps. Do not transfer another achievement's claims, add facts, or make separate "
                "variants per requirement. Retained rejected/deferred requests must not be regenerated. "
                + encoded({"requirements": bindings, "new_gap_requirement_ids": gaps,
                           "authoring_action": action, "replacement_variant_ids": record["decision"]["replacement_variant_ids"]})
            ),
            "origin_metadata": {"contract_version": CONTRACT_VERSION, "owner": "fit", "group_key": record["group_key"], "requirements": bindings,
                                "gap_requirement_ids": gaps, "group_determination_id": record["provenance"]["receipt_id"],
                                "gap_demand_bindings": gap_bindings,
                                "group_rationale": record["decision"]["rationale"],
                                "authoring_action": action,
                                "intended_requirement_ids": [row["requirement_id"] for row in bindings],
                                "replaces_variant_ids": replacement_variants,
                                "existing_approved_variants": [row for row in profile["approved_variants"]
                                                               if row["achievement_id"] == achievement["achievement_id"]],
                                **retry_metadata},
        }
        def guard_sources(connection):
            with self.store.read_snapshot(connection) as read:
                read.validate_sources(current, requirements_snapshot)

        guarded = (isinstance(requirements_snapshot, JobCoverageSources)
                   and requirements_snapshot.expected_score_revision is not None)
        try:
            with model_child_scope(model_owner, "authoring:" + origin):
                proposal = await self.profile.request_authoring(brief, cancelled=cancelled,
                    expected_approved_variants=profile["approved_variants"],
                    retry_of_proposal_id=retry_proposal["proposal_id"] if retry_proposal is not None else None,
                    **({"source_guard": guard_sources} if guarded else {}))
        except Exception:
            proposal = self.profile.get_authoring_request(origin, profile["profile_id"])
            if proposal is None or proposal["status"] != "failed":
                raise
            if operation is not None:
                operation.record_wording_failure({**proposal, "achievement_id": achievement["achievement_id"]})
        self._check_cancelled(cancelled, operation)
        self._current_profile(profile_snapshot)
        proposal_id = proposal.get("proposal_id") or proposal.get("request_id")
        if not isinstance(proposal_id, str) or not proposal_id:
            raise AppError("fit_wording_request_invalid", "Profile did not return a retained authoring request identity.", 422)
        binding = {"contract_version": CONTRACT_VERSION, "origin_key": origin, "profile_id": profile["profile_id"], "requirements": bindings,
                   "proposal_id": proposal_id, "achievement_id": achievement["achievement_id"],
                   "evidence_refs": refs, "group_key": record["group_key"], "gap_requirement_ids": gaps,
                   "gap_demand_bindings": gap_bindings,
                   "authoring_action": action,
                   "intended_requirement_ids": [row["requirement_id"] for row in bindings],
                   **retry_metadata, "created_at": now()}
        self.store.publish_wording_request(binding, profile_snapshot, requirements_snapshot,
                                           [assessment for _, assessment in entries], cancelled=cancelled)
        return {**proposal, "proposal_id": proposal_id, "achievement_id": achievement["achievement_id"],
                "requirement_ids": [row["requirement_id"] for row in bindings] if consolidation else gaps}

    @staticmethod
    def _check_cancelled(cancelled, operation=None):
        if cancelled():
            raise asyncio.CancelledError()
        if operation is not None:
            operation.check()
