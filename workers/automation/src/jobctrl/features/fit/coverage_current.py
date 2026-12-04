"""Literal maintained-wording pins and complete achievement-group publication."""

from __future__ import annotations

from dataclasses import dataclass

from jobctrl.app.errors import AppError, ConflictError

from .coverage_groups import owned_support
from .contract import current_contract, qualification_key, wording_demands
from .sources import achievements, approved_fingerprint, fact_fingerprint, fact_sources, fingerprint, qualification_fingerprint, requirement_source, wording_eligible


@dataclass
class QualificationLookupCache:
    """Keep immutable lookup inputs for one job coverage pass."""

    source_key: tuple[str, str] | None = None
    inputs: tuple[list, list] | None = None


def collect_groups(read, profile, requirements, *, lookup_cache=None, include_peers=True, achievement_ids=None):
    """Join exact qualifications to the original and other relevant active demands."""
    inventory = achievements(profile)
    facts = fact_sources(profile)
    groups = {}

    def assessment_key(requirement):
        return (requirement["requirement_id"], str(requirement["requirement_revision"]),
                qualification_fingerprint(profile, requirement, facts))

    def eligible(assessment):
        return assessment["kind"] in {"matched", "transferable"} and wording_eligible(assessment)

    catalog = read.demand_catalog_snapshot(active_only=True) if include_peers else None
    source_key = (catalog["fingerprint"], fact_fingerprint(profile, facts)) if lookup_cache is not None else None
    if lookup_cache is not None and lookup_cache.source_key == source_key and lookup_cache.inputs is not None:
        initial, active = lookup_cache.inputs
    else:
        initial = [(requirement, assessment_key(requirement)) for requirement in requirements]
        active = [(requirement, assessment_key(requirement)) for requirement in wording_demands(catalog)] if catalog else []
        if lookup_cache is not None:
            lookup_cache.source_key = source_key
            lookup_cache.inputs = initial, active
    # Cached hashes are only lookup inputs. Every fence reads the actual heads,
    # including a newly accepted qualification for an existing catalog demand.
    assessments = read.latest_assessments(profile["profile_id"], {key for _, key in initial + active})
    for requirement, binding in initial:
        assessment = assessments.get(binding)
        if assessment is None:
            raise ConflictError("Current person qualification is required before preparing wording coverage.")
        if not eligible(assessment):
            continue
        key = qualification_key(requirement)
        for ident in assessment["achievement_ids"]:
            if achievement_ids is not None and ident not in achievement_ids:
                continue
            if ident not in inventory or not owned_support(inventory[ident], assessment):
                raise AppError("fit_achievement_binding_invalid", "The accepted achievement support is unavailable.", 409)
            groups.setdefault(ident, {})[key] = (requirement, assessment)

    if not include_peers:
        return {ident: list(entries.values()) for ident, entries in groups.items()}, None, []
    heads = [row for row in read.current_wordings(profile["profile_id"], achievement_ids=list(groups)) if current_contract(row)]
    # Old alias heads remain inspectable history. Only exact active root/demand
    # tuples can join the new group; an alias never supplies positive coverage.
    retained = {qualification_key({**row, **binding}) for row in heads for binding in row.get("demand_bindings", [])}
    if groups:
        for requirement, binding in active:
            key = qualification_key(requirement)
            assessment = assessments.get(binding)
            if assessment is None:
                if key in retained:
                    raise ConflictError("A maintained wording needs current qualification before grouped refresh.")
                continue
            if eligible(assessment):
                for ident in assessment["achievement_ids"]:
                    if ident in groups and owned_support(inventory[ident], assessment):
                        groups[ident].setdefault(key, (requirement, assessment))
    return {ident: list(entries.values()) for ident, entries in groups.items()}, catalog, heads


def group_bindings(groups):
    return {ident: fingerprint([
        [qualification_key(requirement), requirement_source(requirement), assessment["assessment_id"]]
        for requirement, assessment in sorted(entries, key=lambda entry: qualification_key(entry[0]))
    ]) for ident, entries in groups.items()}


@dataclass(frozen=True)
class JobCoverageSources:
    job_requirements: dict
    requirements: list[dict]
    bindings: dict[str, str]
    approved_variants: str
    lookup_cache: QualificationLookupCache
    expected_score_revision: int | None = None
    include_peers: bool = True
    achievement_ids: frozenset[str] | None = None

    def assert_score_current(self, read):
        if self.expected_score_revision is None:
            return
        score = read.latest_score(self.job_requirements["job_id"])
        if score is None or score["revision"] != self.expected_score_revision:
            raise AppError("search_fit_changed_before_wording", "The admitted Fit score changed during search wording preparation.", 409)

    def assert_current(self, read, profile):
        self.assert_score_current(read)
        if approved_fingerprint(profile, None if self.include_peers else self.bindings) != self.approved_variants:
            raise ConflictError("The approved wording inventory changed during coverage.", reason="stale_approved_wording")
        groups, _, _ = collect_groups(read, profile, self.requirements, lookup_cache=self.lookup_cache if self.include_peers else None,
                                     include_peers=self.include_peers, achievement_ids=self.achievement_ids)
        if group_bindings(groups) != self.bindings:
            raise ConflictError("The demands or qualifications for this wording group changed.",
                                reason="stale_coverage_requirements")


def replacement_bindings(variant):
    provenance = variant.get("provenance", {})
    replacements = provenance.get("replaces_variant_ids", [])
    if provenance.get("replaces_variant_id"):
        replacements = [*replacements, {"variant_id": provenance["replaces_variant_id"],
                                       "variant_revision": provenance.get("replaces_variant_revision")}]
    return {(row["variant_id"], str(row["variant_revision"])) for row in replacements}


def pending_replacements(variants, heads):
    maintained = {(row["variant_id"], str(row["variant_revision"])) for row in heads}
    requirements = {row["requirement_id"] for row in heads}
    return [row for row in variants if (replacement_bindings(row).intersection(maintained)
            or requirements.intersection(row.get("provenance", {}).get("intended_requirement_ids", [])))
            and (row["variant_id"], str(row["revision"])) not in maintained]


def current_mapping(entries, variants, relations, heads):
    """Exact IDs only. Approval or coverage alone never elects an alternative."""
    by_requirement = {row["requirement_id"]: row for row in heads}
    if len(by_requirement) != len(heads):
        return False
    approved = {row["variant_id"]: row for row in variants}
    expected = set()
    for requirement, assessment in entries:
        key = qualification_key(requirement)
        expected.add(key)
        head = by_requirement.get(requirement["requirement_id"])
        variant = approved.get(head["variant_id"]) if head else None
        relation = relations.get((key, head["variant_id"])) if head else None
        binding = next((row for row in head.get("demand_bindings", [])
                        if row["demand_fingerprint"] == requirement["demand_fingerprint"]), None) if head else None
        if (variant is None or relation is None or not relation["covered"]
                or str(head["requirement_revision"]) != str(requirement["requirement_revision"])
                or str(head["variant_revision"]) != str(variant["revision"])
                or head["approval_id"] != variant["approval_id"] or binding is None
                or binding["relation_id"] != relation["relation_id"] or binding["assessment_id"] != assessment["assessment_id"]):
            return False
    if set(by_requirement) != {row["requirement_id"] for row, _ in entries}:
        return False
    if {qualification_key({**head, **binding}) for head in heads for binding in head.get("demand_bindings", [])} != expected:
        return False
    if len({row["variant_id"] for row in heads}) > 1:
        # Separate exact user choices cannot authorize unnecessary alternatives.
        # Reuse requires the persisted source-bound consolidation exception.
        for row in heads:
            provenance = row.get("selection_provenance", {})
            if not (
                    provenance.get("distinct_wording_rationale")
                    or provenance.get("decision", {}).get("distinct_wording_rationale")):
                return False
    return not pending_replacements(variants, heads)


def rebind_mapping(coverage, *, profile, entries, variants, relations, heads, profile_snapshot,
                   requirements_snapshot, achievement_id, expected_fingerprint, cancelled, operation):
    """Follow literal revalidation ancestors; this preserves a recorded choice."""
    rebound, changed = [], []
    stable = ("profile_id", "requirement_id", "requirement_revision", "demand_fingerprint", "achievement_id", "variant_id",
              "variant_revision", "approval_id", "variant_fingerprint", "qualification_determination_id")
    for head in heads:
        history = {row["relation_id"]: row for row in coverage.store.prior_coverage(
            profile["profile_id"], head["requirement_id"], head["requirement_revision"],
            head["variant_id"], head["variant_revision"])}
        bindings = []
        for binding in head.get("demand_bindings", []):
            relation = relations.get((qualification_key({**head, **binding}), head["variant_id"]))
            if relation is None:
                return False
            if relation["relation_id"] == binding["relation_id"]:
                bindings.append(binding)
                continue
            ancestor = history.get(binding["relation_id"])
            if ancestor is None:
                return False
            cursor, seen = relation, set()
            while cursor["relation_id"] != binding["relation_id"]:
                if (cursor["relation_id"] in seen or not cursor.get("covered")
                        or any(str(cursor.get(key)) != str(ancestor.get(key)) for key in stable)):
                    return False
                seen.add(cursor["relation_id"])
                cursor = history.get(cursor.get("revalidated_from"))
                if cursor is None:
                    return False
            changed.append({"requirement_id": head["requirement_id"], "demand_fingerprint": binding["demand_fingerprint"],
                            "previous_relation_id": binding["relation_id"], "relation_id": relation["relation_id"],
                            "assessment_id": relation["assessment_id"],
                            "qualification_determination_id": relation["qualification_determination_id"]})
            bindings.append({key: relation[key] for key in ("demand_fingerprint", "assessment_id", "relation_id")})
        rebound.append({**head, "demand_bindings": bindings, "relation_id": bindings[0]["relation_id"] if bindings else head["relation_id"]})
    if not changed or not current_mapping(entries, variants, relations, rebound):
        return False
    authorities = {}
    for row in heads:
        retained = row["selection_provenance"]
        if retained.get("kind") == "literal_revalidation":
            authorities.update(retained["selection_authorities"])
        else:
            authorities[row["assignment_id"]] = retained
    provenance = {"kind": "literal_revalidation", "group_key": "fit-wording-revalidation-" + fingerprint(changed),
        "operation_id": operation.operation_id if operation is not None else None,
        "previous_assignment_revisions": [{"assignment_id": row["assignment_id"], "revision": row["revision"]} for row in heads],
        "selection_authorities": authorities,
        "revalidations": changed,
        "distinct_wording_rationale": next((row["selection_provenance"].get("distinct_wording_rationale")
            or row["selection_provenance"].get("decision", {}).get("distinct_wording_rationale")
            for row in heads if row["selection_provenance"].get("distinct_wording_rationale")
            or row["selection_provenance"].get("decision", {}).get("distinct_wording_rationale")), None)}
    coverage._check_cancelled(cancelled, operation)
    coverage.store.publish_current_wordings([{key: row[key] for key in (
        "profile_id", "achievement_id", "requirement_id", "requirement_revision", "variant_id",
        "variant_revision", "approval_id", "relation_id", "demand_bindings")} for row in rebound],
        expected_assignments_fingerprint=expected_fingerprint, profile_snapshot=profile_snapshot,
        requirements_snapshot=requirements_snapshot, selection_provenance=provenance,
        achievement_ids=[achievement_id], cancelled=cancelled)
    return True


def publish_selection(coverage, *, result, record, profile, profile_snapshot, requirements_snapshot,
                      achievement_id, entries, variants, heads, expected_fingerprint, cancelled, operation=None):
    if result.action == "propose_consolidation":
        # A proposed merge is not authority to install an unnecessary temporary
        # set of alternatives. Keep the exact prior heads (or baseline fallback).
        return False
    selections = ({qualification_key(row): result.reusable_variant_id for row, _ in entries}
                  if result.action == "reuse_approved" else
                  {qualification_key(row.model_dump()): row.variant_id for row in result.selected_relations})
    by_variant = {row["variant_id"]: row for row in variants}
    aggregates = {}
    for requirement, assessment in entries:
        variant_id = selections.get(qualification_key(requirement))
        if variant_id is None:
            continue
        variant = by_variant[variant_id]
        relation = coverage.store.coverage(profile["profile_id"], requirement["requirement_id"],
            requirement["requirement_revision"], assessment["assessment_id"], variant_id, variant["revision"])
        if relation is None or not relation["covered"]:
            raise ConflictError("The maintained wording selection has no exact positive coverage receipt.")
        pins = {key: relation[key] for key in ("profile_id", "achievement_id", "requirement_id",
            "requirement_revision", "variant_id", "variant_revision", "approval_id", "relation_id")}
        aggregate = aggregates.setdefault(requirement["requirement_id"], {**pins, "demand_bindings": []})
        if any(str(aggregate[key]) != str(pins[key]) for key in ("requirement_revision", "variant_id", "variant_revision", "approval_id")):
            raise ConflictError("A canonical capability must retain one common maintained wording.")
        aggregate["demand_bindings"].append({key: relation[key] for key in ("demand_fingerprint", "assessment_id", "relation_id")})
    selected = [{**row, "demand_bindings": sorted(row["demand_bindings"], key=lambda item: item["demand_fingerprint"])}
                for row in aggregates.values()]

    # An approved revision is a proposal until every prior replacement binding
    # and every intended requirement has positive coverage under that SAME text.
    selected_pairs = {(qualification_key({**row, **binding}), row["variant_id"]) for row in selected
                      for binding in row["demand_bindings"]}
    for variant in pending_replacements(variants, heads):
        if not any(row["variant_id"] == variant["variant_id"] for row in selected):
            continue
        replaced = replacement_bindings(variant)
        required = {row["requirement_id"] for row in heads
                    if (row["variant_id"], str(row["variant_revision"])) in replaced}
        required.update(variant.get("provenance", {}).get("intended_requirement_ids", []))
        # The current qualification owns whether achievement expression is
        # needed. Historical authoring intent cannot recreate a section gap.
        required.intersection_update(row["requirement_id"] for row, _ in entries)
        if any((qualification_key(row), variant["variant_id"]) not in selected_pairs
               for row, _ in entries if row["requirement_id"] in required):
            return False
    if not selected and not heads:
        return False
    coverage._check_cancelled(cancelled, operation)
    coverage.store.publish_current_wordings(selected, expected_assignments_fingerprint=expected_fingerprint,
        profile_snapshot=profile_snapshot, requirements_snapshot=requirements_snapshot,
        achievement_ids=[achievement_id], cancelled=cancelled,
        selection_provenance={"kind": "model_group", "group_key": record["group_key"],
            "receipt_id": record["provenance"]["receipt_id"],
            "operation_id": operation.operation_id if operation is not None else None,
            "distinct_wording_rationale": result.distinct_wording_rationale,
            "decision": result.model_dump(), "provenance": record["provenance"],
            "input_fingerprint": fingerprint(record["requirements"])})
    return True
