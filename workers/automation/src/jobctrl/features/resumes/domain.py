"""Exact arithmetic over recorded IDs. No prose matching or qualification judgment."""

from __future__ import annotations

from copy import deepcopy
from hashlib import sha256
import json
from typing import Any


class ResumeError(ValueError):
    def __init__(self, code: str, message: str | None = None, *, details: dict | None = None):
        self.code = code
        self.details = details
        super().__init__(message or code)


def canonical(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)


def digest(value: Any) -> str:
    return sha256(canonical(value).encode()).hexdigest()


def dto(value: Any) -> dict:
    if hasattr(value, "to_dict"):
        return deepcopy(value.to_dict())
    if hasattr(value, "as_dict"):
        return deepcopy(value.as_dict())
    if isinstance(value, dict):
        return deepcopy(value)
    raise ResumeError("invalid_public_snapshot")


def variants_for(snapshot: dict) -> tuple[list[dict], dict[str, list[dict]]]:
    """Validate the complete authored inventory and exact approved alternatives."""
    achievements = []
    roles = snapshot.get("roles", [])
    role_ids = [row["role_id"] for row in roles]
    if len(role_ids) != len(set(role_ids)):
        raise ResumeError("duplicate_role_id")
    for role in roles:
        for achievement in role.get("achievements", []):
            achievements.append({**achievement, "role_id": role["role_id"]})
    ids = [row["achievement_id"] for row in achievements]
    if len(ids) != len(set(ids)):
        raise ResumeError("duplicate_achievement_id")
    options = {key: [] for key in ids}
    identities = set()
    for variant in snapshot.get("approved_variants", []):
        identity = (variant["variant_id"], variant["revision"])
        if identity in identities:
            raise ResumeError("duplicate_approved_variant")
        identities.add(identity)
        if (variant.get("achievement_id") not in options or not variant.get("approval_id")
                or not variant.get("source_refs") or not isinstance(variant.get("text"), str)
                or not variant["text"].strip()):
            raise ResumeError("invalid_approved_variant")
        options[variant["achievement_id"]].append(deepcopy(variant))
    for achievement in achievements:
        key = achievement["achievement_id"]
        options[key].sort(key=lambda row: (row["variant_id"], str(row["revision"])))
    return achievements, options


def _requirements(coverage: dict, *, include_section_supported=False) -> list[dict]:
    if coverage.get("contract_version") != "requirements-v2":
        raise ResumeError("requirements_contract_changed")
    by_id = {}
    section_supported = {row["requirement_id"] for row in coverage.get("section_support", [])}
    section_demands = {row["requirement_id"]: row.get("demand_fingerprint") for row in coverage.get("section_support", [])}
    for requirement in coverage.get("requirements", []):
        # Direct Education/Language demands assess person fit and never select
        # achievement wording. Coefficients belong to composition policy only.
        if requirement.get("category") not in {"skill", "professional_experience"}:
            raise ResumeError("invalid_wording_requirement_category")
        identity = (requirement["requirement_id"], requirement.get("revision", requirement.get("requirement_revision")))
        if identity[1] is None:
            raise ResumeError("invalid_requirement_inventory")
        demand = requirement.get("demand_fingerprint")
        if not isinstance(demand, str) or not demand:
            raise ResumeError("requirements_source_changed")
        previous = by_id.get(identity[0])
        if previous is not None and (previous["revision"] != identity[1] or previous["demand_fingerprint"] != demand):
            raise ResumeError("invalid_requirement_inventory")
        if identity[0] in section_demands and section_demands[identity[0]] != demand:
            raise ResumeError("invalid_section_support_inventory")
        eligible = identity[0] not in section_supported
        by_id[identity[0]] = {"requirement_id": identity[0], "revision": identity[1],
                             "demand_fingerprint": demand,
                             "category": requirement["category"], "wording_eligible": eligible,
                             **({"policy_coefficient": 1} if eligible else {})}
    if section_supported - by_id.keys():
        raise ResumeError("invalid_section_support_inventory")
    return sorted((row for row in by_id.values() if include_section_supported or row["wording_eligible"]),
                  key=lambda row: (row["requirement_id"], str(row["revision"])))


def _relations(coverage: dict, requirements: list[dict], options: dict[str, list[dict]]) -> dict[tuple, list[dict]]:
    requirement_ids = {(row["requirement_id"], row["revision"]) for row in requirements}
    demand_bindings = {(row["requirement_id"], row["revision"]): row["demand_fingerprint"] for row in requirements}
    variant_ids = {(row["achievement_id"], row["variant_id"], row["revision"])
                   for variants in options.values() for row in variants}
    result: dict[tuple, list[dict]] = {}
    seen = set()
    section_supported = {row["requirement_id"] for row in coverage.get("section_support", [])}
    maintained = {(row["requirement_id"], str(row["requirement_revision"]), row["achievement_id"],
                   row["variant_id"], str(row["variant_revision"]), row["relation_id"],
                   row.get("demand_fingerprint"), row.get("assessment_id"))
                  for row in coverage.get("current_wordings", []) if row.get("current") is True}
    for row in coverage.get("relations", []):
        if row.get("covered") is not True:
            continue
        if row.get("requirement_id") in section_supported:
            continue
        requirement = (row["requirement_id"], row.get("requirement_revision", row.get("revision")))
        variant = (row["achievement_id"], row["variant_id"], row.get("variant_revision", row.get("revision")))
        if "current_wordings" in coverage and (requirement[0], str(requirement[1]), variant[0], variant[1],
                str(variant[2]), row.get("relation_id"), row.get("demand_fingerprint"), row.get("assessment_id")) not in maintained:
            raise ResumeError("coverage_relation_not_maintained")
        if (requirement not in requirement_ids or variant not in variant_ids
                or row.get("demand_fingerprint") != demand_bindings.get(requirement) or not row.get("assessment_id")
                or not row.get("determination_id") or not row.get("source_refs")):
            raise ResumeError("stale_or_unbound_coverage_relation")
        identity = (*requirement, *variant)
        if identity in seen:
            if not any(existing == row for existing in result.get(variant, [])):
                raise ResumeError("duplicate_coverage_relation")
            continue
        seen.add(identity)
        result.setdefault(variant, []).append({**deepcopy(row), "requirement_revision": requirement[1],
                                               "variant_revision": variant[2]})
    return result


def current_choices(snapshot: dict, selection: dict | None = None) -> list[dict]:
    from jobctrl.features.profile import current_wording
    achievements, options = variants_for(snapshot)
    selected = []
    required = set(selection["selected_achievement_ids"]) if selection is not None else set(options)
    unresolved = []
    for achievement in achievements:
        ident = achievement["achievement_id"]
        if ident not in required:
            continue
        head = current_wording(achievement, options[ident])
        choice = next((row for row in options[ident] if row["approval_id"] == head["approval_id"]
                       and row["variant_id"] == head["variant_id"]), None)
        if choice is None:
            code = "wording_choice_required" if head["status"] == "choice_required" else "wording_approval_required"
            unresolved.append((code, ident))
        else:
            selected.append(choice)
    if unresolved:
        code, ident = next((item for item in unresolved if item[0] == "wording_approval_required"), unresolved[0])
        raise ResumeError(code, "Choose an approved current wording for this achievement in Profile.",
                          details={"achievement_id": ident, "achievement_ids": [key for _, key in unresolved],
                                   "variant_ids": [v["variant_id"] for v in options[ident]]})
    return selected


def coverage_manifest(snapshot: dict, coverage: dict, selected: list[dict], *, requirements=None, relations=None) -> dict:
    if requirements is None:
        requirements = _requirements(coverage)
    if relations is None:
        _, options = variants_for(snapshot)
        relations = _relations(coverage, requirements, options)
    selected_relations = [row for variant in selected for row in relations.get(
        (variant["achievement_id"], variant["variant_id"], variant["revision"]), [])]
    rows = []
    for requirement in _requirements(coverage, include_section_supported=True):
        supporting = [row for row in selected_relations if row["requirement_id"] == requirement["requirement_id"]
                      and row.get("demand_fingerprint") == requirement["demand_fingerprint"]]
        rows.append({**requirement, "covered": bool(supporting),
                     "wording_status": "section_supported" if not requirement["wording_eligible"] else (
                         "covered" if supporting else "not_covered"),
                     "achievement_ids": sorted({row["achievement_id"] for row in supporting}),
                     "variant_ids": sorted({row["variant_id"] for row in supporting}),
                     "determination_ids": sorted({row["determination_id"] for row in supporting})})
    return {"status": "recorded", "contract_version": "requirements-v2",
            "coverage_snapshot_id": coverage.get("snapshot_id"),
            "profile_revision": snapshot["profile_revision"], "requirements": rows,
            "selected_relations": deepcopy(selected_relations), "objective": None,
            "section_support": deepcopy(coverage.get("section_support", [])),
            "current_wordings_fingerprint": coverage.get("source_binding", {}).get("current_wordings_fingerprint"),
            "current_wordings": [deepcopy(row) for row in coverage.get("current_wordings", []) if any(
                variant["variant_id"] == row["variant_id"] and str(variant["revision"]) == str(row["variant_revision"])
                for variant in selected)],
            "qualification": "Person fit is owned by Fit and is unchanged by document coverage."}


def _document_roles(document: dict) -> list[dict]:
    return document.get("experience", document.get("roles", []))


def baseline_document(snapshot: dict) -> dict:
    """Project all authored resume fields, never profile tailoring selections/caps."""
    raw = snapshot["document"]
    if "resume" not in raw and "resume_master" not in raw and isinstance(raw.get("experience"), list):
        return deepcopy(raw)
    resume = raw.get("resume", raw.get("resume_master", {}))
    personal = raw.get("personal", {})
    address = ", ".join(str(personal[key]) for key in ("address", "city") if personal.get(key))
    region = " ".join(str(personal[key]) for key in ("postal_code", "country") if personal.get(key))
    contacts = []
    for field, kind, prefix in (("phone", "phone", "tel:"), ("email", "email", "mailto:"),
                                 ("website_url", "website", ""), ("portfolio_url", "website", ""),
                                 ("linkedin_url", "linkedin", ""), ("github_url", "github", "")):
        value = personal.get(field)
        if isinstance(value, str) and value:
            if field == "portfolio_url" and personal.get("website_url"):
                continue
            href = prefix + value
            if not prefix and not value.startswith(("https://", "http://")):
                href = "https://" + value
            contacts.append({"kind": kind, "label": value, "href": href})
    source_entries = {row["id"]: row for row in resume.get("experience_entries", [])}
    experience = []
    for role in snapshot.get("roles", []):
        entry = source_entries.get(role["role_id"])
        if entry is None:
            raise ResumeError("baseline_role_identity_mismatch")
        experience.append({"id": role["role_id"],
                           **{field: str(entry.get(field, "")) for field in
                              ("title", "company", "location", "date_range", "summary")},
                           "bullets": [{"id": row["achievement_id"], "text": str(text)}
                                       for row, text in zip(role["achievements"], entry.get("bullets", []))]})
        if len(entry.get("bullets", [])) != len(role["achievements"]):
            raise ResumeError("baseline_achievement_inventory_mismatch")
    education = [{"id": row.get("id", f"education:{index}"),
                  **{field: str(row.get(field, "")) for field in ("degree", "institution", "location", "date", "details")}}
                 for index, row in enumerate(resume.get("education_entries", []))]
    skills = [{"id": row.get("id", f"skills:{index}"), "label": str(row.get("label", "Skills")),
               "items": deepcopy(row.get("items", []))}
              for index, row in enumerate(resume.get("skill_categories", []))]
    credentials = [{key: row.get(key, "") for key in ("id", "name", "issuer", "status", "validity")}
                   for row in resume.get("credential_entries", [])]
    languages = [{"id": row["id"], "language": str(row.get("language", "")),
                  "proficiency": str(row.get("proficiency", ""))}
                 for row in resume.get("language_entries", [])]
    summary = resume.get("executive_profile", {})
    return {"personal": {"full_name": str(personal.get("full_name", personal.get("name", ""))),
                         "address": " - ".join(value for value in (address, region) if value),
                         "contact_items": contacts},
            "summary": str(summary.get("baseline_text", "")) if isinstance(summary, dict) else str(summary),
            "experience": experience, "education": education, "skills": skills,
            **({"languages": languages} if languages else {}),
            **({"certifications": credentials} if credentials else {}),
            "section_labels": {"summary": "Executive Profile", "experience": "Experience",
                               "education": "Education", "skills": "Skills",
                               **({"languages": "Languages"} if languages else {}),
                               **({"certifications": "Certifications and licenses"} if credentials else {})}}


def assemble(snapshot: dict, selected: list[dict]) -> dict:
    """Keep the authored role chronology and emit the selected approved bullets in place."""
    document = baseline_document(snapshot)
    choices = {row["achievement_id"]: row for row in selected}
    source_roles = snapshot.get("roles", [])
    roles = _document_roles(document)
    if len(roles) != len(source_roles):
        raise ResumeError("baseline_role_inventory_mismatch")
    for role, source in zip(roles, source_roles):
        if role.get("id", role.get("role_id")) != source["role_id"]:
            raise ResumeError("baseline_role_identity_mismatch")
        bullets = role.get("bullets", role.get("achievements", []))
        if len(bullets) != len(source.get("achievements", [])):
            raise ResumeError("baseline_achievement_inventory_mismatch")
        replacement = []
        for bullet, achievement in zip(bullets, source.get("achievements", [])):
            if achievement["achievement_id"] not in choices:
                continue
            choice = choices[achievement["achievement_id"]]
            original = deepcopy(bullet) if isinstance(bullet, dict) else {}
            original.update(id=achievement["achievement_id"], achievement_id=achievement["achievement_id"],
                            text=choice["text"], variant_id=choice["variant_id"],
                            variant_revision=choice["revision"], approval_id=choice["approval_id"],
                            source_refs=deepcopy(choice["source_refs"]))
            replacement.append(original)
        role["bullets" if "bullets" in role or "achievements" not in role else "achievements"] = replacement
    return document


def mechanical_check(snapshot: dict, document: dict, selected: list[dict], selection: dict | None = None) -> dict:
    """Exact authority checks, including all non-wording baseline fields."""
    failures = []
    achievements, options = variants_for(snapshot)
    expected_ids = [row["achievement_id"] for row in achievements]
    selected_ids = [row.get("achievement_id") for row in selected]
    if selection is not None:
        included = set(selection["selected_achievement_ids"])
        if (selection["selected_achievement_ids"] != [key for key in expected_ids if key in included]
                or selection["omitted_achievement_ids"] != [key for key in expected_ids if key not in included]
                or selected_ids != selection["selected_achievement_ids"]):
            failures.append("selected_achievements_must_match_job_relevance")
        expected_ids = selection["selected_achievement_ids"]
    elif selected_ids != expected_ids:
        failures.append("every_baseline_achievement_exactly_once_in_authored_order")
    for row in selected:
        approved = [item for item in options.get(row.get("achievement_id"), [])
                    if item["variant_id"] == row.get("variant_id") and item["revision"] == row.get("revision")]
        if len(approved) != 1 or any(row.get(field) != approved[0].get(field)
                                     for field in ("text", "approval_id", "source_refs")):
            failures.append("wording_requires_exact_current_profile_approval")
    if not failures:
        expected = assemble(snapshot, selected)
        if document != expected:
            failures.append("document_requires_exact_source_bound_approved_content")
    return {"status": "valid" if not failures else "invalid", "failures": sorted(set(failures)),
            "profile_revision": snapshot["profile_revision"], "document_sha256": digest(document),
            "role_ids": [row["role_id"] for row in snapshot.get("roles", [])],
            "achievement_ids": expected_ids,
            "selected_variant_ids": [row.get("variant_id") for row in selected]}


def compose(snapshot: dict, coverage: dict, *, mode: str = "tailored", selection=None, cancelled=lambda: False) -> dict:
    if mode not in {"tailored", "baseline_copy"}:
        raise ResumeError("unsupported_composition_mode")
    if cancelled():
        raise ResumeError("resume_action_cancelled")
    selected = current_choices(snapshot, selection)
    if mode == "baseline_copy":
        manifest = {"status": "not_assessed", "reason": "resume_tailoring_disabled",
                    "requirements": [], "selected_relations": [], "objective": None}
    else:
        if coverage.get("profile_revision") != snapshot["profile_revision"] or coverage.get("status") in {"stale", "invalid", "failed"}:
            raise ResumeError("coverage_snapshot_not_current")
        manifest = coverage_manifest(snapshot, coverage, selected)
    document = assemble(snapshot, selected)
    if not document.get("personal", {}).get("full_name") or not document.get("experience"):
        raise ResumeError("baseline_resume_incomplete")
    return {"mode": mode, "document": document, "selected_variants": selected,
            **({"achievement_selection": selection} if selection is not None else {}),
            "coverage_manifest": manifest, "mechanical": mechanical_check(snapshot, document, selected, selection)}


def document_section_lines(document: dict, *, print_sections=None) -> list[tuple[str, list[dict]]]:
    sections = {}
    target = sections["personal"] = []

    def add(identity, value):
        if isinstance(value, str) and value.strip():
            target.append({"source_id": identity, "text": value})

    personal = document.get("personal", {})
    for field in ("full_name", "address"):
        add(f"personal:{field}", personal.get(field, ""))
    contact = personal.get("contact_items", [])
    for index, row in enumerate(contact):
        add(f"personal:contact:{index}", row.get("label", ""))
    if not contact:
        for index, text in enumerate(personal.get("contact", [])):
            add(f"personal:contact:{index}", text)
    labels = document.get("section_labels", {})
    target = sections["summary"] = []
    add("heading:summary", labels.get("summary", "Executive Profile"))
    add("summary", document.get("summary", ""))
    target = sections["experience"] = []
    add("heading:experience", labels.get("experience", "Experience"))
    for role in _document_roles(document):
        identity = role.get("id", role.get("role_id"))
        fields = ("title", "company", "location", "date_range", "summary") if print_sections is None else (
            "company", "location", "title", "date_range", "summary")
        for field in fields:
            add(f"role:{identity}:{field}", role.get(field, ""))
        for bullet in role.get("bullets", role.get("achievements", [])):
            add(f"achievement:{bullet.get('achievement_id', bullet.get('id'))}", bullet.get("text", ""))
    target = sections["education"] = []
    add("heading:education", labels.get("education", "Education"))
    for index, row in enumerate(document.get("education", [])):
        identity = row.get("id", str(index))
        fields = ("degree", "institution", "location", "date", "details") if print_sections is None else (
            "institution", "location", "date", "degree", "details")
        for field in fields:
            add(f"education:{identity}:{field}", row.get(field, ""))
    target = sections["skills"] = []
    add("heading:skills", labels.get("skills", "Skills"))
    for index, row in enumerate(document.get("skills", [])):
        identity = row.get("id", str(index))
        label = row.get("label", "")
        add(f"skills:{identity}:label", (label or "Skills") if print_sections is not None else label)
        for item, text in enumerate(row.get("items", [])):
            add(f"skills:{identity}:{item}", text)
    target = sections["certifications"] = []
    if document.get("certifications"):
        add("heading:certifications", labels.get("certifications", "Certifications and licenses"))
        for row in document["certifications"]:
            for field in ("name", "issuer", "status", "validity"):
                add(f"credential:{row['id']}:{field}", row.get(field, ""))
    target = sections["languages"] = []
    if document.get("languages"):
        add("heading:languages", labels.get("languages", "Languages"))
        for row in document["languages"]:
            for field in ("language", "proficiency"):
                add(f"language:{row['id']}:{field}", row.get(field, ""))
    order = sections if print_sections is None else ("personal", *print_sections)
    return [(section, sections[section]) for section in order]


def document_lines(document: dict, *, print_sections=None) -> list[dict]:
    """Literal renderer projection; these IDs are also translation/review sources."""
    return [row for _, rows in document_section_lines(document, print_sections=print_sections) for row in rows]
