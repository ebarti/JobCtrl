"""Deterministic Fit policy over source-bound, job-specific priorities."""

from __future__ import annotations

from collections import Counter
from copy import deepcopy
from fractions import Fraction

from jobctrl.app.errors import AppError

from .contract import CONTRACT_VERSION, DIRECT_CATEGORIES, qualified_fields, qualification_key, require_contract
from .sources import fingerprint

FORMULA_VERSION = "requirement-fit-v5-weighted"
PRIORITIES = ("must_have", "nice_to_have", "unspecified")


def fit_band(score: int) -> str:
    for minimum, band in ((9, "excellent"), (7, "strong"), (5, "plausible"), (3, "stretch")):
        if score >= minimum:
            return band
    return "poor"


_CREDIT = {"matched": 5, "transferable": 3, "missing": 0, "blocked": 0, "not_assessed": None}


def _points_to_score(earned, weight):
    # Earned credit is in fifths. Keep exact arithmetic up to a single half-up rounding.
    return int(1 + 9 * earned / (5 * weight) + Fraction(1, 2)) if weight else None


def calculate_score(assessments, unresolved=()):
    priority_counts = dict.fromkeys(PRIORITIES, 0)
    for item in [*assessments, *unresolved]:
        priority_counts[item.get("priority", "unspecified")] += 1
    core_count = priority_counts["must_have"] + priority_counts["unspecified"]
    preferred_count = priority_counts["nice_to_have"]
    preferred_weight = Fraction(1, 2)
    if core_count and preferred_count:
        preferred_weight = min(preferred_weight, Fraction(core_count, 2 * preferred_count))
    weights = {"must_have": 1, "unspecified": 1, "nice_to_have": preferred_weight}
    total_weight = core_count + preferred_count * preferred_weight

    rows, seen = [], set()
    known_weight = Fraction(0)
    earned = Fraction(0)
    counts, core_counts = Counter(), Counter()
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
        credit = _CREDIT[kind]
        weight = weights[priority]
        counts[kind] += 1
        if priority != "nice_to_have":
            core_counts[kind] += 1
        if credit is not None:
            known_weight += weight
            earned += credit * weight
        rows.append({**assessment, "contribution": {
            "max_points": float(weight), "awarded_points": float(weight * credit / 5) if credit is not None else None,
        }})

    point = _points_to_score(earned, known_weight)
    unknown_weight = total_weight - known_weight
    low = _points_to_score(earned, total_weight)
    high = _points_to_score(earned + 5 * unknown_weight, total_weight)
    if not core_count:
        core_status = "unestablished"
    elif any(core_counts[kind] for kind in ("missing", "blocked", "transferable")):
        core_status = "unmet"
    elif core_counts["matched"] == core_count:
        core_status = "met"
    else:
        core_status = "uncertain"
    confidences = {row["confidence"] for row in rows}
    known_count = len(rows) - counts["not_assessed"]
    coverage = round((counts["matched"] + 0.6 * counts["transferable"]) / known_count, 4) if known_count else None
    weighted_coverage = round(float(earned / (5 * known_weight)), 4) if known_weight else None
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
        "core_status": core_status, "score_range": {"low": low, "high": high},
        "confidence": next((c for c in ("low", "medium", "high") if c in confidences), None),
        "summary": {"qualification_coverage": coverage, "weighted_fit": weighted_coverage, "assessed_count": len(rows),
                    "priority_counts": priority_counts, "unknown_count": counts["not_assessed"] + len(unresolved),
                    "priority_unassessed_count": sum("priority" not in row for row in [*assessments, *unresolved]),
                    "supported_count": counts["matched"] + counts["transferable"],
                    "blocker_count": counts["blocked"]},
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
    elif point is None:
        status = "unscored"
    elif override or point >= minimum:
        status = "eligible"
    else:
        status = "below_threshold"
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
