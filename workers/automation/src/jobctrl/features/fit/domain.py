"""Deterministic Fit policy over source-bound, job-specific priorities."""

from __future__ import annotations

import math
from copy import deepcopy

from jobctrl.app.errors import AppError

from .contract import CONTRACT_VERSION, DIRECT_CATEGORIES, qualified_fields, qualification_key, require_contract
from .sources import fingerprint

FORMULA_VERSION = "requirement-fit-v4-priority"
PRIORITIES = ("must_have", "nice_to_have", "unspecified")


def fit_band(score: int) -> str:
    for minimum, band in ((9, "excellent"), (7, "strong"), (5, "plausible"), (3, "stretch")):
        if score >= minimum:
            return band
    return "poor"


def _rounded(value):
    return min(10, max(1, math.floor(value + 0.5)))


def _tier_score(core_count, core_points, preferences_count, preferences_points):
    if not core_count:
        return _rounded(1 + 9 * preferences_points / (5 * preferences_count)) if preferences_count else None
    if core_points < 5 * core_count:
        # Even a nearly complete core stays below seven after rounding.
        return _rounded(1 + core_points / core_count)
    return _rounded(7 + 3 * preferences_points / (5 * preferences_count)) if preferences_count else 7


def _extreme(credits, *, upper):
    """Bound all assignments of unspecified priorities without enumerating their power set."""
    core, preferred = credits["must_have"], credits["nice_to_have"]
    undecided = sorted(credits["unspecified"], reverse=upper)
    core_count, core_points = len(core), sum(core)
    preferred_count, preferred_points = len(preferred) + len(undecided), sum(preferred) + sum(undecided)
    scores = []
    # For a fixed number promoted to core, an unmet core makes the score
    # monotone in core credit. When all promoted rows meet the core, they
    # have identical credit, so the remaining preferred total is fixed.
    for count in range(len(undecided) + 1):
        score = _tier_score(core_count + count, core_points, preferred_count - count, preferred_points)
        if score is not None:
            scores.append(score)
        if count < len(undecided):
            core_points += undecided[count]
            preferred_points -= undecided[count]
    return (max(scores) if upper else min(scores)) if scores else None


def calculate_score(assessments, unresolved=()):
    rows, seen = [], set()
    observed = {priority: [] for priority in PRIORITIES}
    unknowns = {priority: 0 for priority in PRIORITIES}
    for assessment in assessments:
        require_contract(assessment)
        ident = assessment["requirement_id"]
        if ident in seen:
            raise ValueError("duplicate_requirement")
        seen.add(ident)
        if assessment["category"] not in DIRECT_CATEGORIES | {"skill", "professional_experience"}:
            raise ValueError("invalid_requirement_category")
        priority = assessment.get("priority", "unspecified")
        kind = assessment["kind"]
        # A matched route (including expressly permitted equivalent experience)
        # meets the whole demand. A transferable judgment has a remaining gap.
        credit = {"matched": 5, "transferable": 3, "missing": 0, "blocked": 0, "not_assessed": None}[kind]
        if credit is None:
            unknowns[priority] += 1
        else:
            observed[priority].append(credit)
        rows.append({**assessment, "contribution": {"max_points": 1, "awarded_points": credit / 5 if credit is not None else None}})
    for item in unresolved:
        unknowns[item.get("priority", "unspecified")] += 1
    core = observed["must_have"]
    preferred = observed["nice_to_have"] + observed["unspecified"]
    point = _tier_score(len(core), sum(core), len(preferred), sum(preferred))
    limits = [_extreme({p: observed[p] + [5 if upper else 0] * unknowns[p] for p in PRIORITIES}, upper=upper)
              for upper in (False, True)]
    priority_counts = {p: len(observed[p]) + unknowns[p] for p in PRIORITIES}
    if not priority_counts["must_have"]:
        core_status = "unestablished"
    elif any(credit < 5 for credit in core):
        core_status = "unmet"
    elif unknowns["must_have"] or unknowns["unspecified"] or any(credit < 5 for credit in observed["unspecified"]):
        core_status = "uncertain"
    else:
        core_status = "met"
    confidences = {row["confidence"] for row in rows}
    coverage = round((sum(core) + sum(preferred)) / (5 * (len(core) + len(preferred))), 4) if core or preferred else None
    # The estimate uses determinate judgments only; unresolved items retain
    # their full plausible range. Keep an estimate within the identified bounds.
    if point is not None:
        point = min(limits[1], max(limits[0], point))
    blockers, warnings = [], []
    for row in rows:
        # A factual gap alone never establishes an application blocker.
        if row.get("eligibility") == "blocked" or row.get("warning_category"):
            decision = {key: row[key] for key in ("requirement_id", "rationale", "evidence_refs", "determination_id")}
            if row.get("eligibility") == "blocked":
                blockers.append({**decision, "category": row.get("blocker_category")})
            if row.get("warning_category"):
                warnings.append({**decision, "category": row["warning_category"]})
    return {
        "contract_version": CONTRACT_VERSION, "formula_version": FORMULA_VERSION,
        "score": point, "computed_score": point, "fit_band": fit_band(point) if point is not None else None,
        "core_status": core_status, "score_range": {"low": limits[0], "high": limits[1]},
        "confidence": next((c for c in ("low", "medium", "high") if c in confidences), None),
        "summary": {"qualification_coverage": coverage, "weighted_fit": coverage, "assessed_count": len(rows),
                    "priority_counts": priority_counts, "unknown_count": sum(unknowns.values()),
                    "priority_unassessed_count": sum("priority" not in row for row in [*assessments, *unresolved]),
                    "supported_count": sum(row["kind"] in {"matched", "transferable"} for row in rows),
                    "blocker_count": sum(row["kind"] == "blocked" for row in rows)},
        "eligibility": {"status": "blocked" if blockers else "unknown", "blockers": blockers, "warnings": warnings},
        "assessments": rows,
    }


def draft_decision(score, minimum, *, override=False):
    """Evaluate one requester's cutoff against the effective accepted score."""
    point = score.get("score") if score else None
    bounds = score.get("score_range", {"low": point, "high": point}) if score else {"low": None, "high": None}
    if score and score.get("correction"):
        bounds = {"low": point, "high": point}
    if score and score.get("eligibility", {}).get("status") == "blocked":
        status = "blocked"
    elif point is None or bounds["low"] is None or bounds["high"] is None:
        status = "unscored"
    elif override or bounds["low"] >= minimum:
        status = "eligible"
    elif bounds["high"] < minimum:
        status = "below_threshold"
    else:
        status = "uncertain"
    return {"status": status, "min_fit_score": minimum, "ready_for_materials": status == "eligible", "score_range": bounds}


def score_with_sources(assessments: list[dict], requirements: dict, binding: dict) -> dict:
    try:
        unresolved = deepcopy(requirements["unresolved"]) if requirements["status"] == "partial" else []
        if requirements["status"] == "partial" and (not isinstance(unresolved, list) or not unresolved):
            raise ValueError("partial_requirements_empty")
        result = calculate_score(assessments, unresolved)
        if unresolved:
            result["undetermined_requirements"] = unresolved
            result["summary"]["undetermined_count"] = len(unresolved)
            binding = {**binding, "undetermined_fingerprint": fingerprint(unresolved)}
    except (ValueError, KeyError, TypeError):
        raise AppError("fit_score_inputs_invalid", "No coherent typed qualification score can be calculated.", 422) from None
    ordered = sorted(assessments, key=qualification_key)
    requirement_key = fingerprint({
        "items": [{"binding": qualification_key(row), "definition": row["definition"],
                   "priority": row.get("priority", "unspecified"), **qualified_fields(row)}
                  for row in ordered],
        "unknown": sorted(fingerprint({k: row.get(k) for k in ("category", "name", "question", "reason", "priority")})
                          for row in unresolved),
    })
    judgment_key = fingerprint([[qualification_key(row), row["assessment_id"]] for row in ordered])
    return {**result, "source_binding": {**binding, "job_requirements_key": requirement_key,
                                         "accepted_judgments_key": judgment_key}}


def retain_applicable_correction(previous, candidate):
    if (previous and previous.get("correction") and previous.get("formula_version") == candidate["formula_version"]
            and all(previous["source_binding"].get(k) == candidate["source_binding"][k]
                    for k in ("profile_id", "job_requirements_key", "accepted_judgments_key"))):
        return {**candidate, "score": previous["score"], "fit_band": previous["fit_band"],
                "origin": "manual", "correction": previous["correction"]}
    return candidate
