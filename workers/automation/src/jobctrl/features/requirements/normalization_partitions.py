"""Exhaustive assignments to independent terminal groups; no recursive aliases."""

from __future__ import annotations

import json
from functools import reduce
from operator import or_
from typing import Literal

from pydantic import Field, StrictInt, StrictStr, create_model
from typing_extensions import TypeAliasType

from .catalog_transport import _citation_paths
from .domain import QualifiedMeaning, RequirementError, Value, _nonblank, fingerprint
from .normalization_citations import CitationSelection
from .normalization_partitions_v4 import SlotValue, UnresolvedSlot, _id_type


PARTITION_BINDER_VERSION = "requirements-partition-binding-v2"
NORMALIZATION_BINDING_VERSION = "requirements-normalization-binding-v3"
BOUND_CAPABILITY_REUSE_PROMPT = "requirements-capability-demand-partition-v14-bound-capability-reuse"
SOURCE_SLOT_PROMPT = "requirements-capability-demand-partition-v15-source-slots"
HISTORICAL_POSTING_PROMPT = "requirements-capability-demand-partition-v16-historical-postings"
JOB_REFRESH_PROMPT = "requirements-capability-demand-partition-v17-job-refresh"
V18_JOB_REFRESH_PROMPT = "requirements-capability-demand-partition-v18-job-refresh-undetermined"
V19_JOB_REFRESH_PROMPT = "requirements-capability-demand-partition-v19-job-refresh-demand-scope"
V20_JOB_REFRESH_PROMPT = "requirements-capability-demand-partition-v20-job-refresh-source-passages"
V21_JOB_REFRESH_PROMPT = "requirements-capability-demand-partition-v21-job-refresh-source-paths"
V22_JOB_REFRESH_PROMPT = "requirements-capability-demand-partition-v22-job-refresh-scoped-reuse"
V23_JOB_REFRESH_PROMPT = "requirements-capability-demand-partition-v23-job-refresh-qualification-scope"
JOB_PARTIAL_REFRESH_PROMPT = "requirements-capability-demand-partition-v24-job-refresh-demand-paths"
SCOPED_REUSE_REFRESH_PROMPTS = (V22_JOB_REFRESH_PROMPT, V23_JOB_REFRESH_PROMPT, JOB_PARTIAL_REFRESH_PROMPT)
SOURCE_PATH_REFRESH_PROMPTS = (V21_JOB_REFRESH_PROMPT, *SCOPED_REUSE_REFRESH_PROMPTS)
JOB_PARTIAL_REFRESH_PROMPTS = (V18_JOB_REFRESH_PROMPT, V19_JOB_REFRESH_PROMPT, V20_JOB_REFRESH_PROMPT, *SOURCE_PATH_REFRESH_PROMPTS)
JOB_REFRESH_PROMPTS = (JOB_REFRESH_PROMPT, *JOB_PARTIAL_REFRESH_PROMPTS)
SOURCE_SLOT_PROMPTS = (SOURCE_SLOT_PROMPT, HISTORICAL_POSTING_PROMPT, *JOB_REFRESH_PROMPTS)
BOUND_CAPABILITY_REUSE_PROMPTS = (BOUND_CAPABILITY_REUSE_PROMPT, *SOURCE_SLOT_PROMPTS)


class CapabilityGroup(QualifiedMeaning):
    kind: Literal["group"]
    reason: StrictStr = Field(min_length=1, max_length=6000)
    citations: list[CitationSelection] = Field(min_length=1)


class DemandGroup(Value):
    kind: Literal["group"]
    definition: StrictStr = Field(min_length=1, max_length=6000)
    reuse_demand_fingerprint: StrictStr | None
    citations: list[CitationSelection] = Field(min_length=1)


def partition_group_handles(context):
    # Capacity permits every input to be separate. The model alone chooses how
    # many groups to use; these labels carry no meaning or durable identity.
    members = context["incoming"] if context.get("matching_scope") == "job_refresh" else context["members"]
    return {"capabilities": [f"capability:{index + 1}" for index in range(len(members))],
            "demands": [f"demand:{index + 1}" for index in range(len(context["occurrences"]))]}


def _ordinal_pattern(low: str, high: str) -> str:
    """Cover an inclusive decimal interval without an enum of every ID."""
    if low == high:
        return low
    places = len(low)
    if low == "0" * places and high == "9" * places:
        return "[0-9]" * places
    if low[0] == high[0]:
        return low[0] + _ordinal_pattern(low[1:], high[1:])
    first, last = int(low[0]), int(high[0])
    lower = str(first) + _ordinal_pattern(low[1:], "9" * (places - 1))
    upper = str(last) + _ordinal_pattern("0" * (places - 1), high[1:])
    middle = [f"[{first + 1}-{last - 1}]" + "[0-9]" * (places - 1)] if last - first > 1 else []
    return "(?:" + "|".join([lower, *middle, upper]) + ")"


def _segment_field(catalog):
    # The citation generator allocates contiguous ordinals. Check that premise
    # before using an interval to describe an exact set of offered references.
    offered = {segment for segments in catalog.values() for segment in segments}
    maximum = len(offered)
    if not maximum or offered != {f"c{i:04d}" for i in range(1, maximum + 1)}:
        raise RequirementError("citation_segment_catalog_invalid")
    patterns = []
    for width in range(4, max(4, len(str(maximum))) + 1):
        first = 1 if width == 4 else 10 ** (width - 1)
        last = min(maximum, 10 ** width - 1)
        patterns.append(_ordinal_pattern(str(first).zfill(width), str(last).zfill(width)))
    return Field(pattern="^c(?:" + "|".join(patterns) + ")$", max_length=max(5, 1 + len(str(maximum))))


def _citation_type(name, source_ids, context, *, segment_field=None, source_paths=False):
    catalog = context["citation_segments"]
    if not source_ids or not set(source_ids).issubset(catalog):
        raise RequirementError("citation_segment_catalog_invalid")
    fields = {"source_id": (_id_type(name + "SourceId", source_ids), ...)}
    if source_paths:
        return create_model(name + "Citation", __base__=SlotValue, **fields, path_id=(StrictInt, Field(ge=0)))
    if segment_field is not None:
        fields["segment_id"] = (StrictStr, segment_field)
    return create_model(name + "Citation", __base__=(CitationSelection, SlotValue), **fields)


def _demand_evidence_sources(context):
    # Source roles come only from recorded joins. A supplied prior definition
    # is copy/reuse context, never original demand evidence.
    allowed = {context["catalog_inventory_source_id"]}
    allowed.update(row["source_id"] for row in context["occurrences"])
    for posting in context["posting_sources"]:
        if any((row["job_id"], row["posting_revision"], row["posting_hash"])
                == (posting["job_id"], posting["revision"], posting["source_hash"])
                for row in context["occurrences"]):
            allowed.add(posting["source_id"])
    return tuple(ident for ident in context["citation_segments"] if ident in allowed)


def _bound_demand_path_citation(source_ids, context):
    _, offered = _citation_paths(context["citation_segments"], stable=True)
    layouts = {}
    for source_id in sorted(source_ids):
        layout = tuple(sorted(offered[source_id].values()))
        layouts.setdefault(layout, []).append(source_id)
    if not layouts or () in layouts:
        raise RequirementError("citation_segment_catalog_invalid")
    # Equal layouts share one branch. Each branch permits only same-source
    # pairs, without enumerating every retained capability in the demand schema.
    citations = [
        create_model(f"DemandEvidenceCitationLayout{index}", __base__=SlotValue,
            source_id=(_id_type(f"DemandEvidenceSourceLayout{index}", sources), ...),
            path_id=(StrictInt, Field(json_schema_extra={"enum": list(paths)})))
        for index, (paths, sources) in enumerate(layouts.items())
    ]
    return TypeAliasType("DemandEvidenceCitation", reduce(or_, citations))


def partition_selection_schema(context):
    return _partition_selection_schema(context, offered_citations=True)


def bounded_consolidation_schema(context):
    return _partition_selection_schema(context, offered_citations=True,
        segment_field=_segment_field(context["citation_segments"]))


def refresh_partition_schema(context):
    return _partition_selection_schema(context, offered_citations=True, retained_reuse_only=True)


def table_partition_schema(context):
    return _partition_selection_schema(context, offered_citations=True, retained_reuse_only=True, shared_slot_schema=True)


def demand_choice_partition_schema(context, *, cited_occurrences=False):
    return _partition_selection_schema(context, offered_citations=True, retained_reuse_only=True, shared_slot_schema=True,
                                       demand_choices=True, cited_occurrences=cited_occurrences)


def cited_occurrence_partition_schema(context):
    return demand_choice_partition_schema(context, cited_occurrences=True)


def _demand_choice_schema(context, citation, *, scoped_reuse=False):
    citations = (list[citation], Field(min_length=1))
    authored = create_model("AuthoredDemand", __base__=SlotValue, kind=(Literal["author"], ...),
        definition=(StrictStr, Field(min_length=1, max_length=6000)), citations=citations)
    references = tuple(row["source_id"] for row in context["accepted_demands"])
    if not references:
        return authored
    if len(references) != len(set(references)):
        raise RequirementError("catalog_snapshot_invalid")
    keep = create_model("OccurrenceDemand", __base__=SlotValue, kind=(Literal["keep"], ...), citations=citations)
    reference = ({"prior_demand_index": (StrictInt, Field(ge=0))} if scoped_reuse else
                 {"prior_demand_source_id": (_id_type("PriorDemandSource", references), ...)})
    select = create_model("SelectedDemand", __base__=SlotValue, kind=(Literal["select"], ...), **reference, citations=citations)
    return authored | keep | select


def bound_capability_reuse_schema(context):
    return _partition_selection_schema(context, offered_citations=True, shared_slot_schema=True,
                                       demand_choices=True, cited_occurrences=True, member_reuse=True)


def source_slot_partition_schema(context):
    return _partition_selection_schema(context, offered_citations=True, shared_slot_schema=True,
                                       demand_choices=True, cited_occurrences=True, member_reuse=True, source_slots=True)


def job_refresh_partition_schema(context, *, source_paths=False, scoped_reuse=False, bound_demand_paths=False):
    return _partition_selection_schema(context, offered_citations=True, shared_slot_schema=True,
        demand_choices=True, cited_occurrences=True, member_reuse=True, source_slots=True, job_refresh=True,
        source_paths=source_paths, scoped_reuse=scoped_reuse, bound_demand_paths=bound_demand_paths)


def _capability_choice_schema(citation, *, has_retained, retained_sources=None):
    provenance = {"reason": (StrictStr, Field(min_length=1, max_length=6000)),
                  "citations": (list[citation], Field(min_length=1))}
    authored = create_model("AuthoredCapability", __base__=(QualifiedMeaning, SlotValue),
                            kind=(Literal["author"], ...), **provenance)
    if not has_retained:
        return authored
    if retained_sources is not None:
        provenance["retained_source_id"] = (_id_type("RetainedCapabilitySource", retained_sources), ...)
    retained = create_model("RetainedCapability", __base__=SlotValue,
                            kind=(Literal["reuse"], ...), **provenance)
    return authored | retained


def cohort_partition_schema(context):
    return _partition_selection_schema(context, offered_citations=True, cohort=True)


def partition_selection_schema_v5(context):
    """Exact historical v5 schema; never a fallback for a current response."""
    return _partition_selection_schema(context, offered_citations=False)


def _partition_selection_schema(context, *, offered_citations, cohort=False, retained_reuse_only=False, shared_slot_schema=False, demand_choices=False, cited_occurrences=False, member_reuse=False, source_slots=False, segment_field=None, job_refresh=False, source_paths=False, scoped_reuse=False, bound_demand_paths=False):
    member_ids = tuple(row["member_id"] for row in context["members"])
    occurrence_ids = tuple(row["occurrence_id"] for row in context["occurrences"])
    if len(set(member_ids)) != len(member_ids) or len(set(occurrence_ids)) != len(occurrence_ids):
        raise RequirementError("catalog_snapshot_invalid")
    slot_members = [row for row in context["members"] if row["requirement_id"] is None] if job_refresh else context["members"]
    member_keys = _source_slot_keys(slot_members) if source_slots else member_ids
    occurrence_keys = _source_slot_keys(context["occurrences"]) if source_slots else occurrence_ids
    handles = partition_group_handles(context)
    member_id = _id_type("MemberId", member_ids)
    capability_id = _id_type("CapabilityGroupId", handles["capabilities"])
    demand_id = _id_type("DemandGroupId", handles["demands"])
    citation, demand, unresolved = CitationSelection, DemandGroup, UnresolvedSlot
    retained = tuple(row["requirement_id"] for row in context["members"] if row["requirement_id"] is not None)
    reuse_id = member_id | None
    if retained_reuse_only:
        # Incoming IDs can be assigned, but do not identify an accepted meaning.
        reuse_id = _id_type("RetainedCapabilityId", retained) | None if retained else type(None)
    capability_fields = {"reuse_requirement_id": (reuse_id, ...)}
    if offered_citations:
        citation = _citation_type("Offered", tuple(context["citation_segments"]), context, segment_field=segment_field, source_paths=source_paths)
        demand_source_ids = _demand_evidence_sources(context)
        demand_citation = (_bound_demand_path_citation(demand_source_ids, context) if bound_demand_paths else
                           _citation_type("DemandEvidence", demand_source_ids, context, segment_field=segment_field, source_paths=source_paths))
        capability_fields["citations"] = (list[citation], Field(min_length=1))
        demand = (_demand_choice_schema(context, demand_citation, scoped_reuse=scoped_reuse) if demand_choices else
                  create_model("DemandGroup", __base__=(DemandGroup, SlotValue), citations=(list[demand_citation], Field(min_length=1))))
        unresolved = create_model("UnresolvedSlot", __base__=(UnresolvedSlot, SlotValue),
                                  citations=(list[citation], Field(min_length=1)))
    retained_sources = tuple(row["source_id"] for row in context["members"] if row["requirement_id"] is not None) if job_refresh else None
    capability = (_capability_choice_schema(citation, has_retained=bool(retained), retained_sources=retained_sources)
                  if member_reuse else create_model("CapabilityGroup", __base__=(CapabilityGroup, SlotValue), **capability_fields))
    if cohort:
        if retained:
            capability = capability | create_model("RetainedCapability", __base__=SlotValue,
                kind=(Literal["reuse"], ...), reuse_requirement_id=(_id_type("RetainedCapabilityId", retained), ...),
                reason=(StrictStr, Field(min_length=1, max_length=6000)), citations=(list[citation], Field(min_length=1)))
        signatures = tuple(row["demand_fingerprint"] for row in context["accepted_demands"])
        if signatures:
            demand = demand | create_model("RetainedDemand", __base__=SlotValue,
                kind=(Literal["reuse"], ...), reuse_demand_fingerprint=(_id_type("RetainedDemandId", signatures), ...),
                citations=(list[demand_citation], Field(min_length=1)))
    member_assignment = create_model("MemberAssignment", __base__=SlotValue,
        kind=(Literal["assigned"], ...), capability_group_id=(capability_id, ...))
    occurrence_assignment = (create_model("CitedOccurrence", __base__=SlotValue, kind=(Literal["cited"], ...))
        if cited_occurrences else create_model("OccurrenceAssignment", __base__=SlotValue,
            kind=(Literal["assigned"], ...), demand_group_id=(demand_id, ...)))
    def slots(name, entries, definition):
        if shared_slot_schema:
            definition = TypeAliasType(name + "Value", definition)
        return create_model(name, __base__=SlotValue, **{ident: (definition, ...) for ident in entries})

    if member_reuse and retained and not job_refresh:
        reuse_assignment = create_model("ReuseMemberAssignment", __base__=SlotValue,
            kind=(Literal["reuse"], ...), capability_group_id=(capability_id, ...))
        retained_slot = TypeAliasType("RetainedMemberSlotValue", member_assignment | reuse_assignment | unresolved)
        incoming_slot = TypeAliasType("MemberSlotsValue", member_assignment | unresolved)
        members = create_model("MemberSlots", __base__=SlotValue, **{
            key: (retained_slot if row["requirement_id"] is not None else incoming_slot, ...)
            for key, row in zip(member_keys, context["members"], strict=True)
        })
    else:
        members = slots("MemberSlots", member_keys, member_assignment | unresolved)
    occurrences = slots("OccurrenceSlots", occurrence_keys, occurrence_assignment | unresolved)
    capabilities = slots("CapabilityGroups", handles["capabilities"], capability | None)
    demands = slots("DemandGroups", handles["demands"], demand | None)
    correction = create_model("PartitionCorrection", __base__=SlotValue,
        member_id=(member_id, ...), represented_by_member_id=(member_id, ...),
        unsupported_claim=(StrictStr, Field(min_length=1, max_length=2500)),
        reason=(StrictStr, Field(min_length=1, max_length=6000)),
        citations=(list[citation], Field(min_length=2)))
    return create_model("CatalogNormalizationSlots", __base__=SlotValue,
        status=(Literal["complete", "needs_review"], ...), catalog_revision=(StrictInt, Field(ge=0)),
        member_slots=(members, ...), occurrence_slots=(occurrences, ...),
        capability_groups=(capabilities, ...), demand_groups=(demands, ...),
        corrections=(list[correction], Field(max_length=0) if job_refresh else ...))


def _source_slot_keys(rows):
    keys = tuple(row["source_id"] for row in rows)
    if len(keys) != len(set(keys)):
        raise RequirementError("catalog_snapshot_invalid")
    return keys


def expand_source_slots(raw, context):
    """Resolve short slot keys through the exact source inventory before binding."""
    for collection, canonical_key, slot_map in (
        ("members", "member_id", "member_slots"),
        ("occurrences", "occurrence_id", "occurrence_slots"),
    ):
        rows = context[collection]
        keyed = raw[slot_map]
        if keyed.keys() != set(_source_slot_keys(rows)):
            raise RequirementError("requirements_consolidation_partition_invalid")
        raw[slot_map] = {row[canonical_key]: keyed[row["source_id"]] for row in rows}


def bind_job_refresh_members(raw, context):
    """Expand only the accepted roots explicitly selected by the response."""
    retained = {row["source_id"]: row for row in context["members"] if row["requirement_id"] is not None}
    incoming = [row for row in context["members"] if row["requirement_id"] is None]
    if set(raw["member_slots"]) != set(_source_slot_keys(incoming)):
        raise RequirementError("requirements_consolidation_partition_invalid")
    if raw["corrections"]:
        raise RequirementError("requirements_consolidation_reuse_invalid")
    used = set()
    for handle, group in raw["capability_groups"].items():
        if group is None:
            continue
        cited_roots = {citation["source_id"] for citation in group["citations"]} & retained.keys()
        if group["kind"] != "reuse":
            if cited_roots:
                raise RequirementError("requirements_consolidation_reuse_invalid")
            continue
        source = group.pop("retained_source_id")
        if source not in retained or source in used or cited_roots != {source}:
            raise RequirementError("requirements_consolidation_reuse_invalid")
        if not any(slot.get("capability_group_id") == handle for slot in raw["member_slots"].values()):
            raise RequirementError("requirements_consolidation_partition_invalid")
        used.add(source)
        raw["member_slots"][source] = {"kind": "reuse", "capability_group_id": handle}
    return {**context, "members": [row for row in context["members"]
                                   if row["requirement_id"] is None or row["source_id"] in used]}


def bind_capability_reuse(raw, context, sources):
    """Expand the retained core named by the model on that member's own slot."""
    selected = {}
    for member in context["members"]:
        slot = raw["member_slots"][member["member_id"]]
        if slot["kind"] == "reuse":
            handle = slot["capability_group_id"]
            if member["requirement_id"] is None or handle in selected:
                raise RequirementError("requirements_consolidation_reuse_invalid")
            selected[handle] = member
    groups = raw["capability_groups"]
    if selected.keys() != {handle for handle, group in groups.items() if group and group["kind"] == "reuse"}:
        raise RequirementError("requirements_consolidation_reuse_invalid")
    for handle, group in groups.items():
        if group is None:
            continue
        member = selected.get(handle)
        if member is None:
            group.update(kind="group", reuse_requirement_id=None)
            continue
        canonical = json.loads(sources[member["source_id"]])["canonical"]
        group.update(kind="group", reuse_requirement_id=member["requirement_id"],
                     **{field: canonical[field] for field in ("category", "name", "definition")})


def bind_partition_selection(selection, *, context, expanded=None, allow_undetermined=False):
    """Join only declared assignments; never choose a representative or meaning."""
    raw = selection.model_dump() if expanded is None else expanded
    _nonblank(raw)
    members = {row["member_id"]: row for row in context["members"]}
    occurrences = {row["occurrence_id"]: row for row in context["occurrences"]}
    handles = partition_group_handles(context)
    if (set(raw["member_slots"]) != set(members) or set(raw["occurrence_slots"]) != set(occurrences)
            or set(raw["capability_groups"]) != set(handles["capabilities"])
            or set(raw["demand_groups"]) != set(handles["demands"])):
        raise RequirementError("requirements_consolidation_partition_invalid")
    if raw["catalog_revision"] != context["catalog_revision"]:
        raise RequirementError("stale_catalog_revision")
    unresolved = _bind_undetermined_slots(raw, context, members, occurrences, allow_undetermined=allow_undetermined)
    member_groups = {ident: slot["capability_group_id"] for ident, slot in raw["member_slots"].items()
                     if slot["kind"] != "unresolved"}
    occurrence_groups = {ident: slot["demand_group_id"] for ident, slot in raw["occurrence_slots"].items()
                         if slot["kind"] != "unresolved"}
    for assignments, definitions in ((member_groups, raw["capability_groups"]), (occurrence_groups, raw["demand_groups"])):
        if set(assignments.values()) != {ident for ident, definition in definitions.items() if definition is not None}:
            raise RequirementError("requirements_partition_reference_invalid")
    capabilities = [{"group_id": ident, "member_ids": [member for member in members if member_groups.get(member) == ident],
        **{key: slot[key] for key in ("category", "name", "definition", "reuse_requirement_id", "reason", "citations")}}
        for ident, slot in raw["capability_groups"].items() if slot is not None]
    demand_capabilities, job_demands, bindings = {}, {}, {}
    for ident, demand in occurrence_groups.items():
        occurrence = occurrences[ident]
        capability = member_groups[occurrence["member_id"]]
        if demand in demand_capabilities and demand_capabilities[demand] != capability:
            raise RequirementError("requirements_demand_partition_invalid")
        demand_capabilities[demand] = capability
        key = (occurrence["job_id"], capability)
        if key in job_demands and job_demands[key] != demand:
            raise RequirementError("requirements_demand_partition_invalid")
        job_demands[key] = demand
        bindings.setdefault(demand, {}).setdefault(occurrence["job_id"], []).append(ident)
    demands = [{"group_id": demand_capabilities[ident],
        **{key: slot[key] for key in ("definition", "reuse_demand_fingerprint", "citations")},
        "bindings": [{"job_id": job, "occurrence_ids": ids} for job, ids in bindings[ident].items()]}
        for ident, slot in raw["demand_groups"].items() if slot is not None]
    corrections = []
    for correction in raw["corrections"]:
        member, target = correction["member_id"], correction["represented_by_member_id"]
        if member not in members or target not in members:
            raise RequirementError("requirements_correction_witness_invalid")
        corrections.append({"member_id": member, "retained_group_id": member_groups[member],
            "represented_by_group_id": member_groups[target],
            **{key: correction[key] for key in ("unsupported_claim", "reason", "citations")}})
    intermediate = {"status": raw["status"], "catalog_revision": raw["catalog_revision"],
                    "capabilities": capabilities, "demands": demands, "corrections": corrections, "unresolved": unresolved}
    binding = {"binder_version": PARTITION_BINDER_VERSION, "raw_selection_fingerprint": fingerprint(selection.model_dump()),
               "intermediate_fingerprint": fingerprint(intermediate), "member_groups": member_groups,
               "occurrence_groups": occurrence_groups, "demand_capabilities": demand_capabilities}
    if expanded is not None:
        binding["expanded_group_selection_fingerprint"] = fingerprint(expanded)
    return intermediate, binding


def _bind_undetermined_slots(raw, context, members, occurrences, *, allow_undetermined):
    member_slots = {ident: slot for ident, slot in raw["member_slots"].items() if slot["kind"] == "unresolved"}
    occurrence_slots = {ident: slot for ident, slot in raw["occurrence_slots"].items() if slot["kind"] == "unresolved"}
    has_undetermined = bool(member_slots or occurrence_slots)
    if (has_undetermined and not allow_undetermined
            or (raw["status"] == "needs_review") != has_undetermined):
        raise RequirementError("requirements_consolidation_uncertain")
    if not has_undetermined:
        return []
    affected = [(occurrence["member_id"], ident) for ident, occurrence in occurrences.items()
                if occurrence["member_id"] in member_slots]
    if (len(affected) != len(member_slots) or {member for member, _ in affected} != set(member_slots)
            or {occurrence for _, occurrence in affected} != set(occurrence_slots)):
        raise RequirementError("requirements_consolidation_partition_invalid")
    inventory = context["catalog_inventory_source_id"]
    result = []
    for member_id, occurrence_id in affected:
        occurrence = occurrences[occurrence_id]
        member_slot = member_slots[member_id]
        occurrence_slot = occurrence_slots[occurrence_id]
        member_source = members[member_id]["source_id"]
        occurrence_source = occurrence["source_id"]
        allowed = {inventory, member_source, occurrence_source}
        allowed.update(posting["source_id"] for posting in context["posting_sources"]
                       if (posting["job_id"], posting["revision"], posting["source_hash"]) ==
                       (occurrence["job_id"], occurrence["posting_revision"], occurrence["posting_hash"]))
        for slot, own_source, prefix in ((member_slot, member_source, ["spans"]),
                                         (occurrence_slot, occurrence_source, ["original", "spans"])):
            cited = {row["source_id"] for row in slot["citations"]}
            segments = context["citation_segments"][own_source]
            selected = [segments[row["segment_id"]] for row in slot["citations"]
                        if row["source_id"] == own_source and row["segment_id"] in segments]
            paths = [segment if isinstance(segment, list) else segment["value_path"] for segment in selected]
            cites_quote = any(len(path) == len(prefix) + 2 and path[:-2] == prefix
                              and type(path[-2]) is int and path[-1] == "quote" for path in paths)
            if not {inventory, own_source} <= cited <= allowed or not cites_quote:
                raise RequirementError("requirements_undetermined_source_invalid")
        citations = {(row["source_id"], row["segment_id"]): row
                     for slot in (member_slot, occurrence_slot) for row in slot["citations"]}
        result.append({"member_ids": [member_id], "reason": occurrence_slot["reason"],
                       "citations": list(citations.values())})
    return result


def partition_binding_summary(binding):
    return {key: binding[key] for key in ("binder_version", "raw_selection_fingerprint", "intermediate_fingerprint",
                                          "expanded_group_selection_fingerprint") if key in binding}
