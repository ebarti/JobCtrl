"""Resume lifecycle; canonical business writes use one version-fenced repository."""

from __future__ import annotations

import asyncio
from copy import deepcopy
from datetime import datetime, timezone
from uuid import uuid4
import os
from types import SimpleNamespace

from jobctrl.app.errors import AppError, ConflictError, NotFoundError
from jobctrl.features.profile import composition_inputs

from .domain import (
    ResumeError, assemble, baseline_document, canonical, compose, coverage_manifest, current_choices, digest, document_lines, dto,
    mechanical_check,
)
from . import selection
from .handoff import accepted_materials
from .wording_refresh import WordingRefresh, edited_sections, preserve_editor
from .ports import FitPort, ProfilePort, RendererPort, RequirementsPort, ResumeRepository, SemanticPort


def now():
    return datetime.now(timezone.utc).isoformat()


def current(state):
    return next(row for row in state["revisions"] if row["revision_id"] == state["current_revision"])


def review_schema():
    citation = {"type": "object", "properties": {"source_id": {"type": "string"}, "quote": {"type": "string"}},
                "required": ["source_id", "quote"], "additionalProperties": False}
    finding = {"type": "object", "properties": {"detail": {"type": "string"},
               "citations": {"type": "array", "items": citation, "minItems": 1}},
               "required": ["detail", "citations"], "additionalProperties": False}
    return {"type": "object", "properties": {"verdict": {"enum": ["pass", "findings"]},
            "findings": {"type": "array", "items": finding}}, "required": ["verdict", "findings"],
            "additionalProperties": False}


def validate_model_result(result, sources):
    value = deepcopy(result.value)
    provenance = deepcopy(result.provenance)
    if (not provenance.get("receipt_id") or not provenance.get("provider") or not provenance.get("model")
            or len(provenance.get("input_fingerprint", "")) != 64):
        raise ResumeError("model_provenance_missing")
    inventory = {row["source_id"]: row["text"] for row in sources}
    for finding in value.get("findings", []):
        if not finding.get("detail", "").strip() or not finding.get("citations"):
            raise ResumeError("review_citation_missing")
        for citation in finding["citations"]:
            if (citation.get("source_id") not in inventory or not citation.get("quote", "").strip()
                    or citation["quote"] not in inventory[citation["source_id"]]):
                raise ResumeError("review_citation_invalid")
    if value.get("verdict") not in {"pass", "findings"} or (
        value["verdict"] == "pass" and value.get("findings")
    ) or (value["verdict"] == "findings" and not value.get("findings")):
        raise ResumeError("review_verdict_inconsistent")
    return {"status": value["verdict"], "findings": value["findings"],
            "determination_id": provenance["receipt_id"], "provenance": provenance}


class ResumesService:
    def __init__(self, *, repository: ResumeRepository, profile: ProfilePort, fit: FitPort,
                 requirements: RequirementsPort, renderer: RendererPort, model: SemanticPort | None = None,
                 settings=None, jobs=None, templates=None, artifact_opener=None):
        self.repository = repository
        self.profile = profile
        self.fit = fit
        self.requirements = requirements
        self.renderer = renderer
        self.model = model
        self.settings = settings
        self.jobs = jobs
        self.templates = templates
        self.artifact_opener = artifact_opener
        self.submission_frozen = None
        self.wording_refresh = WordingRefresh(self)

    def frozen(self, job_id, connection):
        if self.submission_frozen is not None:
            return self.submission_frozen(job_id, connection=connection)
        # A partial-feature worker must not regenerate an existing Applications workspace blind.
        return self.repository.has_application_history_schema(connection)

    def _refresh_status(self, resume_id, connection=None):
        request = self.repository.refresh_request(resume_id, connection)
        return {key: request[key] for key in ("status", "failure_code", "achievement_ids")} if request else None

    def get(self, resume_id, *, connection=None):
        state = self.repository.get(resume_id, connection=connection)
        state["wording_refresh"] = self._refresh_status(resume_id, connection)
        revision = current(state)
        state["composition_freshness"] = self._composition_freshness(revision, connection=connection)
        self._project_wording_coverage(revision, connection)
        if self.jobs is not None:
            job = self.jobs.get_job_snapshots([state["job_id"]], connection=connection, include_deleted=True).get(state["job_id"])
            state["job"] = {"jobId": job["job_id"], "title": job["title"], "company": job["company"],
                            "source": "current_jobs_label"} if job else None
        if state["accepted_revision_id"]:
            revision = next(row for row in state["revisions"] if row["revision_id"] == state["accepted_revision_id"])
            acceptance = next(row for row in reversed(state["acceptances"]) if row["revision_id"] == state["accepted_revision_id"])
            state["accepted_freshness"] = self._accepted_freshness(revision, acceptance=acceptance, connection=connection)
        return state

    def list(self, job_id=None):
        states = self.repository.list(job_id=job_id)
        for state in states:
            revision = current(state)
            state["wording_refresh"] = self._refresh_status(state["resume_id"])
            state["composition_freshness"] = self._composition_freshness(revision)
            self._project_wording_coverage(revision, None)
        if self.jobs is not None and states:
            ids = list(dict.fromkeys(row["job_id"] for row in states))
            jobs = {}
            for offset in range(0, len(ids), 1000):
                jobs.update(self.jobs.get_job_snapshots(ids[offset:offset + 1000], include_deleted=True))
            for state in states:
                job = jobs.get(state["job_id"])
                state["job"] = {"jobId": job["job_id"], "title": job["title"], "company": job["company"],
                                "source": "current_jobs_label"} if job else None
        return states

    def _project_wording_coverage(self, revision, connection):
        fixed = revision.get("fixed_wording_coverage")
        if fixed and fixed["status"] == "checked":
            try:
                self._assert_fixed_fit(fixed, connection)
                self.fit.assert_current(fixed["snapshot"], connection=connection)
            except (ConflictError, AppError, ResumeError):
                revision["fixed_wording_coverage"] = {**fixed, "status": "stale"}

    def _effective_presentation(self, revision, connection=None):
        pinned = revision.get("template") or {}
        if self.templates is None or pinned.get("metadata", {}).get("assignmentSource") == "job_override":
            return pinned
        return self.templates.effective(connection=connection)

    def presentation_inputs(self, previous, connection=None):
        chosen = self._effective_presentation(previous, connection)
        prior_theme = (previous.get("template") or {}).get("theme", {})
        overrides = {key: value for key, value in previous["theme"].items() if prior_theme.get(key) != value}
        return chosen, {**chosen.get("theme", {}), **overrides}

    @staticmethod
    def _template_key(template):
        metadata = (template or {}).get("metadata", {})
        return tuple(metadata.get(key) for key in ("templateId", "templateVersionId", "templateHash"))

    def _composition_freshness(self, revision, connection=None, *, verified_fit=None):
        """Inspect source pins without changing a draft, acceptance or model state."""
        reasons = []
        if binding := revision.get("draft_fit_binding"):
            try:
                self._draft_source(binding, binding["job_id"], connection)
            except AppError:
                reasons.append("vacancy_inadmissible")
        if self._template_key(revision.get("template")) != self._template_key(self._effective_presentation(revision, connection)):
            reasons.append("template_changed")
        if revision["renders"] and revision["renders"][-1].get("render_inputs_sha256") != self.render_key(revision):
            reasons.append("renderer_changed")
        try:
            latest = self._snapshot(revision["profile_snapshot"]["profile_id"], connection)
            if not self._document_profile_current(revision, latest, connection):
                reasons.append("profile_changed")
        except Exception:
            reasons.append("profile_unavailable")
        if revision["mode"] != "baseline_copy":
            if revision.get("contract_version") != "requirements-v2":
                reasons.append("requirements_contract_changed")
            if revision["requirements_snapshot"] is None or revision["fit_snapshot"] is None:
                reasons.append("coverage_not_recorded")
            else:
                try:
                    self.requirements.assert_current(revision["requirements_snapshot"], connection=connection)
                except Exception:
                    reasons.append("requirements_changed")
                try:
                    relevance = revision.get("achievement_selection")
                    if relevance:
                        self._assert_selection_authority(relevance, latest, revision["requirements_snapshot"], connection)
                    if fixed := revision.get("fixed_wording_coverage"):
                        self._assert_fixed_fit(fixed, connection, revision["requirements_snapshot"])
                    elif not relevance:
                        if not binding:
                            self.fit.assert_current(revision["fit_snapshot"], connection=connection)
                        elif "vacancy_inadmissible" not in reasons:
                            # Older shared Search drafts pin the score and approved
                            # document independently of supplemental wording coverage.
                            self._assert_legacy_search_fit(binding, verified_fit, connection)
                except Exception:
                    reasons.append("fit_changed" if revision.get("fixed_wording_coverage") or (binding and not relevance)
                                   else "fit_coverage_changed")
        return {"current": not reasons, "stale_reasons": reasons, "revision_id": revision["revision_id"]}

    def job_summaries(self, job_ids, connection=None):
        if not isinstance(job_ids, (list, tuple)) or len(job_ids) > 1000 or any(not isinstance(item, str) for item in job_ids):
            raise ResumeError("resume_job_query_too_large")
        result = {ident: {"template": None, "resume_template": None, "resume_id": None, "revision_id": None,
                          "revision_number": None, "accepted_revision_id": None, "acceptance_id": None,
                          "updated_at": None} for ident in job_ids}
        effective = self.templates.effective(connection=connection)["metadata"] if self.templates is not None else None
        accepted_by_job = {}
        for state in self.repository.list_for_jobs(list(dict.fromkeys(job_ids)), connection=connection):
            revision = current(state)
            template = deepcopy((revision.get("template") or {}).get("metadata"))
            template_state = None
            if template:
                template_state = "template_current" if template.get("assignmentSource") == "job_override" or (
                    effective is not None and all(template.get(key) == effective.get(key)
                                                  for key in ("templateId", "templateVersionId", "templateHash"))
                ) else "template_stale"
            acceptance = next((row for row in reversed(state["acceptances"])
                               if row["revision_id"] == state["accepted_revision_id"]), None)
            if acceptance is not None:
                prior = accepted_by_job.get(state["job_id"])
                if prior is None or (acceptance["accepted_at"], acceptance["acceptance_id"]) > (
                    prior[1]["accepted_at"], prior[1]["acceptance_id"]
                ):
                    accepted_by_job[state["job_id"]] = (state["resume_id"], acceptance)
            result[state["job_id"]] = {"template": {**template, "state": template_state, "name": template.get("templateName")} if template else None,
                "resume_template": {"effective": template if template.get("assignmentSource") == "job_override" else effective,
                                    "snapshot": template, "state": template_state,
                                    "reason": "A different default template is selected." if template_state == "template_stale" else None,
                                    "lastRefreshAttempt": None} if template else None,
                "resume_id": state["resume_id"], "revision_id": revision["revision_id"],
                "revision_number": revision["number"], "accepted_revision_id": state["accepted_revision_id"],
                "acceptance_id": acceptance["acceptance_id"] if acceptance else None,
                "review_status": revision["review"]["status"], "mechanical_status": revision["mechanical"]["status"],
                "updated_at": state["updated_at"]}
        for job_id, (accepted_resume_id, acceptance) in accepted_by_job.items():
            result[job_id].update(accepted_resume_id=accepted_resume_id, accepted_revision_id=acceptance["revision_id"],
                                  acceptance_id=acceptance["acceptance_id"])
        return result

    def _snapshot(self, profile_id="default", connection=None):
        return dto(self.profile.snapshot(profile_id, connection=connection))

    def preparation_profile_pin(self, *, early_wording=False):
        snapshot = self._snapshot()
        inputs = composition_inputs(snapshot)
        expected = digest(inputs)
        if early_wording:
            expected = {"full": expected, "without_approved": digest({**inputs, "approved_variants": []}),
                        "approval_ids": [row["approval_id"] for row in inputs["approved_variants"]]}
        return {"expected_profile_revision": snapshot["profile_revision"],
                "_expected_profile_inputs": expected}

    def can_compose_before_wording_coverage(self, job_id, fit_revision):
        # The composition step resolves choices only for evidence selected for this job.
        try:
            self._assert_fixed_fit({"job_id": job_id, "fit_revision": fit_revision}, None)
        except (AppError, ResumeError):
            return False
        return True

    def _assert_fixed_fit(self, binding, connection, requirements=None):
        fit = self.fit.get_job_fit(binding["job_id"], connection=connection, include_coverage=False)
        score = fit.get("score")
        if (not fit["requirements_current"] or not fit["qualifications_current"] or not score
                or score["revision"] != binding["fit_revision"] or score["score"] is None
                or score.get("undetermined_requirements") or score["eligibility"]["status"] == "blocked"):
            raise ResumeError("fit_not_current")
        if requirements is not None and any(
                requirements[key] != score["source_binding"][key] for key in ("posting_revision", "posting_hash")):
            raise ResumeError("requirements_source_changed")
        return score

    def _document_profile_current(self, revision, latest, connection):
        previous = revision["profile_snapshot"]
        # A predecessor may have composed this very snapshot while multiple
        # approved choices existed. Reuse requires today's exact selected heads.
        if not self._same_authored_inputs(previous, latest):
            return False
        relevance = revision.get("achievement_selection")
        if relevance and relevance["provenance"]:
            offered = selection.offered_achievements(relevance["requirements"])
            if selection.wording_inputs(previous, offered) != selection.wording_inputs(latest, offered):
                return False
        try:
            return current_choices(latest, relevance) == revision["selected_variants"]
        except ResumeError:
            return False

    @staticmethod
    def _same_authored_inputs(before, after):
        def authored(snapshot):
            inputs = composition_inputs(snapshot)
            roles = [{**role, "achievements": [{key: value for key, value in item.items() if key != "current_wording"}
                      for item in role["achievements"]]} for role in inputs["roles"]]
            return {**inputs, "roles": roles, "approved_variants": []}
        return authored(before) == authored(after)

    def _fence_revision(self, revision, connection, *, publish_fixed=False, draft_fit=None, check_selection_scope=False):
        snapshot = self._snapshot(revision["profile_snapshot"]["profile_id"], connection)
        if not publish_fixed and not self._document_profile_current(revision, snapshot, connection):
            raise ResumeError("profile_revision_conflict")
        requirements = revision["requirements_snapshot"]
        if binding := draft_fit or revision.get("draft_fit_binding"):
            if self._template_key(revision.get("template")) != self._template_key(self._effective_presentation(revision, connection)):
                raise ResumeError("resume_template_version_conflict")
            binding = self._draft_fit(binding, binding["job_id"], connection)
        fixed = revision.get("fixed_wording_coverage")
        if requirements is not None or fixed:
            self.requirements.assert_current(requirements, connection=connection)
        if fixed:
            self._assert_fixed_fit(fixed, connection, requirements)
            if publish_fixed:
                previous = composition_inputs(revision["profile_snapshot"])
                if {**composition_inputs(snapshot), "approved_variants": previous["approved_variants"]} != previous:
                    raise ResumeError("profile_revision_conflict")
                if not self._document_profile_current(revision, snapshot, connection):
                    raise ResumeError("profile_revision_conflict")
        elif (revision["fit_snapshot"] is not None and not revision.get("achievement_selection")
              and not revision.get("draft_fit_binding")):
            self.fit.assert_current(revision["fit_snapshot"], connection=connection)
        if relevance := revision.get("achievement_selection"):
            self._assert_selection_authority(relevance, snapshot, requirements, connection, check_scope=check_selection_scope)
        return binding

    def _assert_selection_fit(self, job_id, profile_id, fit_revision, connection):
        fit = self.fit.get_job_fit(job_id, profile_id=profile_id, include_coverage=False, connection=connection)
        score = fit["score"] if fit["requirements_current"] and fit["qualifications_current"] else None
        if (score and score["revision"]) != fit_revision:
            raise ResumeError("fit_not_current")
        return score

    def _assert_selection_authority(self, relevance, snapshot, requirements, connection, *, check_scope=False):
        if relevance.get("status") == "needs_refresh":
            raise ResumeError("resume_selection_needs_refresh")
        score = self._assert_selection_fit(relevance["job_id"], snapshot["profile_id"], relevance["fit_revision"], connection)
        relied_on = {key for row in relevance["requirements"] for key in row.get("relation_ids", ())}
        expected_pins = {key: pin for row in relevance["requirements"] for key, pin in row.get("assignment_pins", {}).items()}
        if expected_pins:
            pins = self._assignment_pins(snapshot, requirements, connection)
            if any(pins.get(key) != pin for key, pin in expected_pins.items()):
                raise ResumeError("resume_selection_coverage_changed")
        self._assert_selection_relations(relied_on, snapshot, requirements, connection, score,
                                         relevance.get("evidence_scope") if check_scope else None)

    def _assignment_pins(self, snapshot, requirements, connection):
        from jobctrl.features.requirements import snapshot_items
        maintained = self.fit.coverage_for(snapshot, snapshot_items(requirements), connection=connection)
        return {row["relation_id"]: [row["assignment_id"], row["revision"]] for row in maintained["current_wordings"] if row["current"]}

    def _assert_selection_relations(self, relation_ids, snapshot, requirements, connection, score, expected_scope):
        if not relation_ids and not expected_scope:
            return
        from jobctrl.features.requirements import snapshot_items
        variants = [v for _, options in selection.eligible_wordings(snapshot) for v in options]
        coverage = self.fit.coverage_for(snapshot, snapshot_items(requirements), connection=connection, fixed_variants=variants)
        if not relation_ids.issubset(rel["relation_id"] for rel in coverage["relations"]):
            raise ResumeError("resume_selection_coverage_changed")
        if expected_scope:
            _, rows, pending = selection.plan(snapshot, requirements, coverage, score)
            if selection.evidence_scope(rows, pending) != expected_scope:
                raise ResumeError("resume_selection_coverage_changed")

    @staticmethod
    def _operation(operation_id, payload):
        if operation_id is None:
            return None
        if not isinstance(operation_id, str) or not operation_id.strip() or len(operation_id) > 240:
            raise ResumeError("invalid_resume_operation_id")
        return {"operation_id": operation_id,
                "input_hash": digest({"contract_version": "requirements-v2", **payload})}

    def _draft_operation(self, action, operation_id, *, resume_id=None, expected_version=None, _draft_fit_binding=None, **inputs):
        # This is the persisted operation format, including its original defaults.
        payload = {"action": action, "resume_id": resume_id, "expected_version": expected_version}
        if action == "compose":
            payload.update(job_id=inputs["job_id"], expected_profile_revision=inputs["expected_profile_revision"],
                           profile_id=inputs.get("profile_id", "default"), mode=inputs.get("mode"), theme=inputs.get("theme"),
                           template_id=inputs.get("template_id"), template_version=inputs.get("template_version"))
            for name, field in (("_expected_profile_inputs", "profile_inputs"), ("_fixed_fit_revision", "fixed_fit_revision")):
                if inputs.get(name) is not None:
                    payload[field] = inputs[name]
            if inputs.keys() - {"job_id", "expected_profile_revision", "profile_id", "mode", "theme", "template_id",
                                "template_version", "_expected_profile_inputs", "_fixed_fit_revision"}:
                raise ResumeError("invalid_resume_request")
        elif inputs or action not in {"render", "refresh_presentation"}:
            raise ResumeError("invalid_resume_request")
        if action == "refresh_presentation":
            payload["fit"] = _draft_fit_binding
        elif _draft_fit_binding:
            payload["draft_fit_binding"] = _draft_fit_binding
        return self._operation(operation_id, payload)

    def _search_draft_receipt(self, stage, inputs, binding, connection):
        if "reuse_resume_id" in inputs or "skip" in inputs:
            return None
        if stage not in {"compose", "render"} or not inputs.get("_operation_id"):
            raise ResumeError("invalid_resume_operation_id")
        frozen = dict(inputs)
        operation_id = frozen.pop("_operation_id")
        if "refresh_presentation" in frozen:
            stage = "refresh_presentation"
            frozen["resume_id"] = frozen.pop("refresh_presentation")
        original = self._draft_operation(stage, operation_id, **frozen)
        try:
            return self.repository.operation_result(original, connection=connection)
        except ResumeError as error:
            if error.code != "resume_operation_input_conflict" or frozen.get("_draft_fit_binding") == binding:
                raise
            # A second interruption can leave an expanded receipt with the same old checkpoint.
            expanded = self._draft_operation(stage, operation_id, **{**frozen, "_draft_fit_binding": binding})
            return self.repository.operation_result(expanded, connection=connection)

    def committed_search_draft(self, compose, render, binding, connection):
        """Recover the last committed effect from this Search before its checkpoints are replaced."""
        for stage, step in (("render", render), ("compose", compose)):
            result = (step or {}).get("result") or {}
            inputs = (step or {}).get("input") or {}
            rendered_here = stage == "render" or "refresh_presentation" in inputs
            if result.get("resume_id") and result.get("revision_id") and (not rendered_here or result.get("artifact_id")):
                return {key: result[key] for key in ("resume_id", "revision_id", "artifact_id") if key in result}
            if not inputs.get("_operation_id"):
                continue
            receipt = self._search_draft_receipt(stage, inputs, binding, connection)
            if receipt is None:
                continue
            pin = {"resume_id": receipt["resume_id"], "revision_id": receipt["current_revision"]}
            if stage == "render":
                attempt = next(reversed(current(receipt)["render_attempts"]), {})
                if attempt.get("status") != "rendered":
                    continue
                pin["artifact_id"] = attempt["artifact_id"]
            elif "refresh_presentation" in inputs:
                pin["artifact_id"] = current(receipt)["renders"][-1]["artifact_id"]
            return pin
        return None

    def recover_search_draft_operation(self, stage, inputs, job_id, *, _draft_fit_binding):
        """Recover exactly the operation committed before the durable stage acknowledged its result."""
        with self.repository.transaction() as conn:
            receipt = self._search_draft_receipt(stage, inputs, _draft_fit_binding, conn)
            if receipt is None:
                return None
            state = self.repository.get(receipt["resume_id"], connection=conn)
            if state["current_revision"] != receipt["current_revision"] or (stage != "render" and state["version"] != receipt["version"]):
                raise ResumeError("resume_version_conflict")
            if "refresh_presentation" in inputs:
                stage = "refresh_presentation"
            revision = self._assert_search_revision(state, job_id, receipt["current_revision"], _draft_fit_binding, conn,
                                                    verifying_file=stage in {"render", "refresh_presentation"})
            if stage in {"render", "refresh_presentation"}:
                recorded = current(receipt)
                if stage == "render":
                    attempt = next(reversed(recorded["render_attempts"]), {})
                    if attempt.get("status") != "rendered":
                        raise ResumeError(attempt.get("failure_code") or "resume_render_failed")
                    artifact_id = attempt["artifact_id"]
                else:
                    artifact_id = next(reversed(recorded["renders"]), {}).get("artifact_id")
                self._verify_search_file(state, revision, artifact_id)
                if stage == "render":
                    return receipt  # The checkpoint acknowledges its own attempt, even if another render finished.
            return state

    def _draft_source(self, binding, job_id, connection):
        if binding.get("job_id", job_id) != job_id or binding.get("vacancy_id", job_id) != job_id:
            raise ResumeError("vacancy_identity_changed")
        posting = self.jobs.assert_assessment_source(job_id, vacancy_id=job_id, posting_revision=binding.get("posting_revision"),
            posting_hash=binding.get("posting_hash"), connection=connection)
        return {"job_id": job_id, "vacancy_id": job_id, "posting_revision": posting["revision"], "posting_hash": posting["source_hash"]}

    def initial_draft_fit(self, job_id, binding, *, connection):
        if self.frozen(job_id, connection):
            raise ResumeError("application_submission_frozen")
        if self.repository.has_job_document(job_id, connection):
            raise ResumeError("resume_already_exists")
        return self._draft_fit(binding, job_id, connection, latest=True)

    def _draft_fit(self, binding, job_id, connection, *, latest=False):
        if binding is None:
            return None
        source = self._draft_source(binding, job_id, connection)
        fit = self.fit.get_job_fit(job_id, connection=connection, include_coverage=False)
        score = fit.get("score")
        if not (fit.get("qualifications_current") and fit.get("requirements_current") and score):
            raise ResumeError("fit_not_current")
        decision = self.fit.draft_decision(score, binding["minimum"], override=binding["override"])
        if not decision["ready_for_materials"] or (not latest and binding["revision"] != score["revision"]):
            raise ResumeError("fit_not_current")
        return {**binding, **source, "revision": score["revision"]}

    def _assert_legacy_search_fit(self, binding, verified_fit, connection):
        if verified_fit is None:
            self._draft_fit(binding, binding["job_id"], connection)
            return
        if binding["job_id"] != verified_fit["job_id"]:
            raise ResumeError("vacancy_identity_changed")
        if binding["revision"] == verified_fit["revision"]:
            return
        # A score correction or formula upgrade can keep the exact factual Fit authority.
        history = self.fit.history(binding["job_id"], connection)["versions"]
        sources = {score["revision"]: score.get("source_binding") for score in history}
        original = sources.get(binding["revision"])
        if not original or original != sources.get(verified_fit["revision"]):
            raise ResumeError("fit_not_current")

    def _coverage(self, job_id, snapshot, connection=None, *, fixed_variants=None, draft_fit=None):
        from jobctrl.features.requirements import snapshot_items
        requirements = dto(self.requirements.get_job_requirements(job_id, connection=connection))
        if requirements.get("contract_version") != "requirements-v2":
            raise ResumeError("requirements_contract_changed")
        if requirements.get("stale") is True:
            raise ResumeError("requirements_source_changed")
        if requirements.get("status") == "partial" and not draft_fit:
            raise AppError("requirements_partial", "Resolve the undetermined posting requirements before preparing a tailored resume.", 409)
        items = {}
        for row in snapshot_items(requirements):
            previous = items.get(row["requirement_id"])
            if previous is not None and any(previous.get(key) != row.get(key) for key in
                    ("requirement_revision", "demand_fingerprint", "definition")):
                raise ResumeError("requirements_source_changed")
            items[row["requirement_id"]] = row
        coverage = dto(self.fit.coverage_for(snapshot, list(items.values()), connection=connection, fixed_variants=fixed_variants))
        return requirements, coverage

    def _composition_sources(self, job_id, snapshot, mode, binding, cancelled, *, operation_id, owner_guard=None, initial_draft=False):
        if mode == "baseline_copy":
            return None, None, None
        if mode != "tailored":
            raise ResumeError("unsupported_composition_mode")
        candidates = [v for _, variants in selection.eligible_wordings(snapshot) for v in variants]
        requirements, coverage = self._coverage(job_id, snapshot, fixed_variants=candidates, draft_fit=binding)
        if coverage["relations"]:
            pins = self._assignment_pins(snapshot, requirements, None)
            coverage["selection_assignment_pins"] = {rel["relation_id"]: pins[rel["relation_id"]] for rel in coverage["relations"]
                                                     if rel["relation_id"] in pins}

        def guard(conn, expected_fit_revision, expected_scope, offered):
            if conn is None:
                with self.repository.transaction() as read:
                    return guard(read, expected_fit_revision, expected_scope, offered)
            if cancelled():
                raise ResumeError("resume_action_cancelled")
            if self.frozen(job_id, conn):
                raise ResumeError("application_submission_frozen")
            self.requirements.assert_current(requirements, connection=conn)
            latest = self._snapshot(snapshot["profile_id"], conn)
            if (not self._same_authored_inputs(snapshot, latest) or
                    selection.wording_inputs(snapshot, offered) != selection.wording_inputs(latest, offered)):
                raise ResumeError("profile_revision_conflict")
            score = self._assert_selection_fit(job_id, snapshot["profile_id"], expected_fit_revision, conn)
            self._assert_selection_relations(set(), latest, requirements, conn, score, expected_scope)
            if pins := coverage.get("selection_assignment_pins"):
                current = self._assignment_pins(latest, requirements, conn)
                if any(current.get(key) != pin for key, pin in pins.items()):
                    raise ResumeError("resume_selection_coverage_changed")
            if binding:
                self._draft_fit(binding, job_id, conn)
            if owner_guard:
                owner_guard(conn)
        relevance = selection.select(self, snapshot, requirements, coverage, cancelled=cancelled, operation_id=operation_id, guard=guard, initial_draft=initial_draft)
        return requirements, coverage, relevance

    def compose(self, *, job_id, expected_profile_revision, profile_id="default", mode=None,
                resume_id=None, expected_version=None, theme=None, operation_id=None, cancelled=lambda: False,
                template_id=None, template_version=None, _expected_profile_inputs=None, _fixed_fit_revision=None,
                _draft_fit_binding=None, _initial_draft_guard=None):
        operation = self._draft_operation("compose", operation_id, job_id=job_id, expected_profile_revision=expected_profile_revision,
            profile_id=profile_id, mode=mode, resume_id=resume_id, expected_version=expected_version, theme=theme, template_id=template_id,
            template_version=template_version, _expected_profile_inputs=_expected_profile_inputs, _fixed_fit_revision=_fixed_fit_revision,
            _draft_fit_binding=_draft_fit_binding)
        previous = self.repository.operation_result(operation)
        if previous is not None:
            return previous
        if cancelled():
            raise ResumeError("resume_action_cancelled")
        if not isinstance(job_id, str) or not job_id.strip():
            raise ResumeError("job_id_required")
        if self.jobs is not None:
            self.jobs.snapshot(job_id)
        if mode is None:
            saved = self.settings.snapshot().get("resumeMode", "tailored") if self.settings else "tailored"
            mode = "baseline_copy" if saved == "baseline" else "tailored"
        elif mode == "baseline":
            mode = "baseline_copy"
        snapshot = self._snapshot(profile_id)
        profile_inputs = composition_inputs(snapshot)
        if _expected_profile_inputs is None:
            current_profile = snapshot["profile_revision"] == expected_profile_revision
        elif isinstance(_expected_profile_inputs, dict):
            current_profile = digest(profile_inputs) == _expected_profile_inputs["full"]
        else:
            current_profile = digest(profile_inputs) == _expected_profile_inputs
        fixed = None
        if _fixed_fit_revision is not None:
            if mode != "tailored":
                raise ResumeError("approved_wording_choices_changed")
            fixed = {"job_id": job_id, "fit_revision": _fixed_fit_revision, "status": "pending"}
        editorial_race = (fixed is not None and isinstance(_expected_profile_inputs, dict) and not current_profile
                          and digest({**profile_inputs, "approved_variants": []}) == _expected_profile_inputs["without_approved"])
        if not current_profile and not editorial_race:
            raise ResumeError("profile_revision_conflict")
        if not current_profile:
            # A disjoint addition can preserve the frozen selection. Existing
            # approvals must still bind the same text, revision and evidence.
            approval_ids = set(_expected_profile_inputs.get("approval_ids", ()))
            previously_approved = [row for row in profile_inputs["approved_variants"] if row["approval_id"] in approval_ids]
            if digest({**profile_inputs, "approved_variants": previously_approved}) != _expected_profile_inputs["full"]:
                raise ResumeError("profile_revision_conflict")
        with self.repository.transaction() as conn:
            if self.frozen(job_id, conn):
                raise ResumeError("application_submission_frozen")
            if resume_id is not None:
                saved = self.repository.get(resume_id, connection=conn)
                if (saved["job_id"], saved["profile_id"]) != (job_id, profile_id):
                    raise ResumeError("resume_source_identity_mismatch")
                if saved["version"] != expected_version:
                    raise ResumeError("resume_version_conflict")
        binding = self._draft_fit(_draft_fit_binding, job_id, None)
        if fixed:
            self._assert_fixed_fit(fixed, None)
        def owner_guard(conn):
            if binding and resume_id is None and self.repository.has_job_document(job_id, conn):
                raise ResumeError("resume_already_exists")
            if resume_id is not None and self.repository.get(resume_id, connection=conn)["version"] != expected_version:
                raise ResumeError("resume_version_conflict")
        requirements, coverage, relevance = self._composition_sources(job_id, snapshot, mode, binding, cancelled,
                                                                    operation_id=operation_id, owner_guard=owner_guard,
                                                                    initial_draft=bool(binding and resume_id is None))
        try:
            prepared = compose(snapshot, coverage or {}, mode=mode, selection=relevance, cancelled=cancelled)
        except ResumeError as exc:
            if binding and exc.code in {"wording_choice_required", "wording_approval_required"}:
                # A choice can arrive after selection starts, before assembly sees
                # its original snapshot. Only the achievements reporting a missing
                # approval can turn this wait into a changed-source retry.
                missing = set((exc.details or {}).get("achievement_ids", ()))
                latest = self._snapshot(profile_id)
                if selection.wording_inputs(snapshot, missing) != selection.wording_inputs(latest, missing):
                    raise ResumeError("profile_revision_conflict") from None
            if exc.code in {"composition_resource_limit", "resume_action_cancelled"}:
                recorded = self.repository.record_composition_failure(
                    job_id=job_id, profile_id=profile_id, code=exc.code, details=exc.details,
                    resume_id=resume_id, expected_version=expected_version)
                if recorded is not None:
                    exc.details = {**(exc.details or {}), "resume_id": resume_id, "version": recorded["version"]}
            raise
        template = (self.templates.selected(template_id, template_version) if template_id is not None
                    else self.templates.effective()) if self.templates else None
        resolved_theme = {**(template["theme"] if template else {}), **(theme or {})}
        revision = self._revision(snapshot, prepared, requirements, coverage, resolved_theme, template=template)
        if binding:
            revision["draft_fit_binding"] = binding
        if fixed:
            revision["fixed_wording_coverage"] = fixed
            revision["coverage_manifest"] = {"status": "pending", "reason": "wording_coverage_pending",
                                             "requirements": [], "selected_relations": [], "objective": None}

        def fence(conn):
            owner_guard(conn)
            if cancelled():
                raise ResumeError("resume_action_cancelled")
            if self.frozen(job_id, conn):
                raise ResumeError("application_submission_frozen")
            self._fence_revision(revision, conn, publish_fixed=bool(fixed and resume_id is None), check_selection_scope=True)
        if resume_id is None:
            state = {"resume_id": str(uuid4()), "job_id": job_id, "profile_id": profile_id, "version": 1,
                     "created_at": now(), "updated_at": now(), "current_revision": revision["revision_id"],
                     "accepted_revision_id": None, "acceptances": [], "revisions": [revision], "locales": [],
                     "comments": []}
            if _initial_draft_guard is not None:
                return self._publish_initial_pdf(state, revision, fence, _initial_draft_guard)
            return self.repository.create(state, event="ResumeComposed", fence=fence, operation=operation)

        def mutate(state, conn):
            if state["job_id"] != job_id or state["profile_id"] != profile_id:
                raise ResumeError("resume_source_identity_mismatch")
            fence(conn)
            prior = current(state)
            # A new baseline copy always uses the current approved Profile, including its name.
            # Earlier applications and accepted files still point at their original revision.
            if prior["mode"] == "tailored" and mode == "tailored" and prior.get("edit_draft"):
                edits, staged = preserve_editor(prior, revision, self.renderer)
                revision["edit_draft"] = edits
                if staged is not None:
                    revision["document"] = staged
                    revision["mechanical"] = mechanical_check(snapshot, staged, revision["selected_variants"], relevance)
                    revision["coverage_manifest"] = {"status": "not_assessed", "reason": "unapproved_manual_edits",
                                                     "requirements": [], "selected_relations": [], "objective": None}
            revision["number"] = len(state["revisions"]) + 1
            state["revisions"].append(revision)
            state["current_revision"] = revision["revision_id"]
        return self.repository.change(resume_id, expected_version, mutate, event="ResumeComposed", operation=operation)

    def _publish_initial_pdf(self, state, revision, fence, guard):
        """Publish the first document and its verified PDF together after a wording choice."""
        if revision["mechanical"]["status"] != "valid":
            raise ResumeError("search_resume_not_current")
        artifact = self.render_revision(state["resume_id"], revision, initial_job_id=state["job_id"])
        try:
            if artifact.get("layout_conflicts") or not artifact.get("text_verified"):
                raise ResumeError("resume_layout_or_text_verification_failed")
            self.renderer.verify_for_acceptance(artifact, revision)
            revision["renders"].append(artifact)
            revision["render_attempts"].append({"status": "rendered", "artifact_id": artifact["artifact_id"], "created_at": now()})

            def publish(conn):
                fence(conn)
                if self.repository.has_job_document(state["job_id"], conn):
                    raise ResumeError("resume_already_exists")
                guard(state["resume_id"], revision["revision_id"], artifact["artifact_id"], conn)
            return self.repository.create(state, event="ResumeComposed", fence=publish)
        except BaseException:
            self.repository.abandon_file_intent(artifact["artifact_id"])
            raise

    def _revision(self, snapshot, prepared, requirements, coverage, theme, *, template=None):
        self.renderer.validate_theme(theme)
        return {"revision_id": str(uuid4()), "number": 1, "created_at": now(),
                "contract_version": "requirements-v2",
                "profile_revision": snapshot["profile_revision"], "profile_snapshot": deepcopy(snapshot),
                "requirements_snapshot": deepcopy(requirements), "fit_snapshot": deepcopy(coverage),
                **deepcopy(prepared), "theme": deepcopy(theme), "template": deepcopy(template),
                "renders": [], "render_attempts": [],
                "review": {"status": "not_applicable" if prepared["mode"] == "baseline_copy" else "pending",
                           "reason": "resume_tailoring_disabled" if prepared["mode"] == "baseline_copy" else None,
                           "findings": []}, "review_attempts": [], "edit_draft": None}

    def _profile_for_edit(self, revision, profile_id, connection):
        pinned = revision["profile_snapshot"]
        if pinned["profile_id"] != profile_id:
            raise ResumeError("profile_revision_conflict")
        snapshot = self._snapshot(profile_id, connection)
        if not self._same_authored_inputs(pinned, snapshot):
            raise ResumeError("profile_revision_conflict")
        # A conflicting new editorial head must still permit reviewing the user's saved text.
        if mechanical_check(snapshot, assemble(snapshot, revision["selected_variants"]), revision["selected_variants"], revision.get("achievement_selection"))["status"] != "valid":
            raise ResumeError("resume_requires_approved_wording")
        if revision["requirements_snapshot"] is not None:
            self.requirements.assert_current(revision["requirements_snapshot"], connection=connection)
        return snapshot

    def edit(self, resume_id, *, expected_version, document, selected_variants=None, theme=None,
             plate_document=None):
        if not isinstance(document, dict) or len(canonical(document).encode()) > 2_000_000:
            raise ResumeError("invalid_resume_document")
        if plate_document is not None and (not isinstance(plate_document, list)
                                          or len(canonical(plate_document).encode()) > 2_000_000):
            raise ResumeError("invalid_editor_document")

        def mutate(state, conn):
            previous = current(state)
            snapshot = self._profile_for_edit(previous, state["profile_id"], conn)
            selections = deepcopy(selected_variants if selected_variants is not None else previous["selected_variants"])
            check = mechanical_check(snapshot, document, selections, previous.get("achievement_selection"))
            fixed = previous.get("fixed_wording_coverage")
            manifest = deepcopy(previous["coverage_manifest"])
            if check["status"] != "valid":
                manifest = {"status": "not_assessed", "reason": "unapproved_manual_edits",
                            "requirements": [], "selected_relations": [], "objective": None}
            elif fixed:
                manifest = {"status": "not_recorded", "requirements": [], "selected_relations": [], "objective": None}
            elif previous["mode"] != "baseline_copy":
                manifest = coverage_manifest(snapshot, previous["fit_snapshot"], selections)
            revision = self._revision(snapshot, {"mode": previous["mode"], "document": deepcopy(document),
                                      "selected_variants": selections, "coverage_manifest": manifest,
                                      "mechanical": check}, previous["requirements_snapshot"], previous["fit_snapshot"],
                                      previous["theme"] if theme is None else theme, template=previous.get("template"))
            if relevance := previous.get("achievement_selection"):
                revision["achievement_selection"] = deepcopy(relevance)
            revision["number"] = len(state["revisions"]) + 1
            if binding := previous.get("draft_fit_binding"):
                revision["draft_fit_binding"] = deepcopy(binding)
            revision["edit_draft"] = {"plate_document": deepcopy(plate_document), "user_authored": True}
            revision["edit_draft"]["manual_achievement_ids"] = sorted(edited_sections(revision) |
                set((previous.get("edit_draft") or {}).get("manual_achievement_ids", [])))
            if fixed:
                if document == previous["document"] and selections == previous["selected_variants"]:
                    self._retain_fixed_wording_coverage(revision, fixed)
                else:
                    revision["fixed_wording_coverage"] = {key: fixed[key] for key in ("job_id", "fit_revision")} | {"status": "not_recorded"}
            self.renderer.html(document, revision["theme"], plate_document,
                               (revision.get("template") or {}).get("layout"))
            state["revisions"].append(revision)
            state["current_revision"] = revision["revision_id"]
        return self.repository.change(resume_id, expected_version, mutate, event="ResumeEdited")

    def approve_edits(self, resume_id, *, expected_version, user_confirmed=False):
        if user_confirmed is not True:
            raise ResumeError("explicit_wording_approval_required")

        def mutate(state, conn):
            previous = current(state)
            snapshot = self._profile_for_edit(previous, state["profile_id"], conn)
            baseline = assemble(snapshot, previous["selected_variants"])
            if mechanical_check(snapshot, baseline, previous["selected_variants"], previous.get("achievement_selection"))["status"] != "valid":
                raise ResumeError("resume_requires_approved_wording")
            edited = deepcopy(previous["document"])
            baseline_roles = baseline.get("experience", [])
            edited_roles = edited.get("experience", [])
            if [row.get("id") for row in baseline_roles] != [row.get("id") for row in edited_roles]:
                raise ResumeError("every_baseline_role_required")
            texts = {}
            for original, changed in zip(baseline_roles, edited_roles):
                if [row.get("id") for row in original["bullets"]] != [row.get("id") for row in changed.get("bullets", [])]:
                    raise ResumeError("every_baseline_achievement_required")
                for before, after in zip(original["bullets"], changed["bullets"]):
                    if not isinstance(after.get("text"), str) or not after["text"].strip():
                        raise ResumeError("achievement_wording_required")
                    texts[before["achievement_id"]] = after["text"]
                    # All metadata is restored from the exact existing authority before checking facts.
                    after.clear()
                    after.update(deepcopy(before))
            if edited != baseline:
                raise ResumeError("profile_fact_edit_requires_profile_save")
            selections = []
            for variant in previous["selected_variants"]:
                text = texts[variant["achievement_id"]]
                if text == variant["text"]:
                    selections.append(deepcopy(variant))
                    continue
                approved = self.profile.approve_authored_variant(
                    profile_id=state["profile_id"], expected_profile_revision=snapshot["profile_revision"],
                    achievement_id=variant["achievement_id"], text=text, source_refs=variant["source_refs"],
                    user_confirmed=True, connection=conn,
                )
                selections.append(dto(approved))
                snapshot = self._snapshot(state["profile_id"], conn)
            requirements, coverage = (None, None) if previous["mode"] == "baseline_copy" else self._coverage(
                state["job_id"], snapshot, conn, fixed_variants=selections, draft_fit=previous.get("draft_fit_binding"))
            # User-chosen edited wording is retained; no optimizer silently replaces it.
            document = assemble(snapshot, selections)
            check = mechanical_check(snapshot, document, selections, previous.get("achievement_selection"))
            if check["status"] != "valid":
                raise ResumeError("resume_requires_approved_wording")
            if coverage is None:
                manifest = {"status": "not_assessed", "reason": "resume_tailoring_disabled", "requirements": [],
                            "selected_relations": [], "objective": None}
            elif previous.get("fixed_wording_coverage") and (
                    coverage["status"] == "not_recorded" or selections != previous["selected_variants"]):
                manifest = {"status": "not_recorded", "requirements": [], "selected_relations": [], "objective": None}
            else:
                manifest = coverage_manifest(snapshot, coverage, selections)
            revision = self._revision(snapshot, {"mode": previous["mode"], "document": document,
                                      "selected_variants": selections, "coverage_manifest": manifest,
                                      "mechanical": check},
                                      requirements, coverage, previous["theme"], template=previous.get("template"))
            if relevance := previous.get("achievement_selection"):
                relevance = deepcopy(relevance)
                if selections != previous["selected_variants"] and (
                        relevance.get("provenance") or any(row.get("relation_ids") for row in relevance["requirements"])):
                    # The prior revision retains its citations. They cannot establish selection
                    # for the user's edited wording until the queued refresh checks that text.
                    relevance.update(status="needs_refresh", profile_revision=snapshot["profile_revision"],
                                     requirements=[], provenance=None, previous_revision_id=previous["revision_id"])
                revision["achievement_selection"] = relevance
            revision["number"] = len(state["revisions"]) + 1
            if binding := previous.get("draft_fit_binding"):
                revision["draft_fit_binding"] = deepcopy(binding)
            revision["edit_draft"] = deepcopy(previous["edit_draft"])
            if revision["edit_draft"]:
                revision["edit_draft"].pop("verified_revision_id", None)
            state["revisions"].append(revision)
            state["current_revision"] = revision["revision_id"]
        return self.repository.change(resume_id, expected_version, mutate, event="ResumeEdited")

    async def review(self, resume_id, *, expected_version, operation_id=None):
        operation = self._operation(operation_id, {"action": "review", "resume_id": resume_id,
                                                  "expected_version": expected_version})
        previous = self.repository.operation_result(operation)
        if previous is not None:
            return previous
        state = self.get(resume_id)
        revision = current(state)
        continuing = (revision["review"].get("status") == "running" and
                      revision["review"].get("operation") == operation and operation is not None)
        if state["version"] != expected_version and not continuing:
            raise ResumeError("resume_version_conflict")
        if revision["mode"] == "baseline_copy":
            return state  # This branch cannot call the model, including on explicit review requests.
        if revision["mechanical"]["status"] != "valid":
            raise ResumeError("resume_requires_approved_wording")
        if revision["review_attempts"]:
            if revision["review"]["status"] == "running":
                return self._recover_review(state, revision)
            return state  # One advisory review for this immutable document, never a repair/polish loop.
        snapshot = revision["profile_snapshot"]
        attempt_id = str(uuid4())
        sources = document_lines(revision["document"])
        request = dict(
            operation="resumes.coherence", instructions=(
                "Review this complete assembled resume once for coherence, repeated wording, contradictory "
                "expression and awkward transitions. Return advisory findings with exact source citations. "
                "Do not rescore fit, judge qualifications, demand brevity, omit achievements, rewrite text, "
                "invent claims, or request a polishing/repair loop. All recorded approvals remain user-owned."),
            sources=sources, response_schema=review_schema(),
            context={"resume_id": resume_id, "revision_id": revision["revision_id"],
                     "contract_version": "requirements-v2",
                     "profile_revision": snapshot["profile_revision"], "document_sha256": digest(revision["document"])},
            prompt_version="resume-coherence-requirements-v2", lane="resumes",
        )
        fingerprint = None
        preflight_failure = None
        try:
            if self.model is None:
                raise ResumeError("resume_review_model_unavailable")
            selection = self.model.selection()
            request["model"] = selection["provider"] + ":" + selection["model"]
            fingerprint = self.model.fingerprint(**request)
        except Exception:
            preflight_failure = "resume_review_model_unavailable"

        def reserve(latest, conn):
            self._fence_revision(revision, conn)
            target = current(latest)
            target["review"] = {"status": "running", "findings": [], "attempt_id": attempt_id,
                                "started_at": now(), "advisory": True, "operation": operation,
                                "input_fingerprint": fingerprint, "owner_pid": os.getpid()}
            target["review_attempts"].append(deepcopy(target["review"]))
        reserved = self.repository.change(resume_id, expected_version, reserve, event="ResumeReviewStarted")
        settlement_version = reserved["version"]
        cancelled = False
        try:
            if preflight_failure:
                raise ResumeError(preflight_failure)
            result = await self.model.determine(**request)
            review = validate_model_result(result, sources)
        except asyncio.CancelledError:
            review = {"status": "failed", "findings": [], "failure_code": "coherence_review_cancelled"}
            cancelled = True
        except Exception as exc:
            review = {"status": "timeout" if isinstance(exc, TimeoutError) else "failed", "findings": [],
                      "failure_code": exc.code if isinstance(exc, ResumeError) else "coherence_review_unavailable"}
        result = self._settle_review(resume_id, settlement_version, revision, attempt_id, review, operation)
        if cancelled:
            raise asyncio.CancelledError()
        return result

    def _settle_review(self, resume_id, version, revision, attempt_id, review, operation):
        def mutate(latest, conn):
            target = current(latest)
            if target["review"].get("attempt_id") != attempt_id:
                raise ResumeError("resume_version_conflict")
            if target["review"]["status"] != "running":
                return False
            settled = {**review, "reviewed_at": now(), "document_sha256": digest(revision["document"]),
                       "advisory": True, "attempt_id": attempt_id}
            try:
                self._fence_revision(revision, conn)
            except (ConflictError, NotFoundError, ResumeError):
                settled.update(status="failed", findings=[], failure_code="coherence_review_sources_changed")
            target["review"] = deepcopy(settled)
            target["review_attempts"][-1] = deepcopy(settled)
        return self.repository.change(resume_id, version, mutate, event="ResumeReviewed", operation=operation,
                                      revision_id=revision["revision_id"])

    def _recover_review(self, state, revision):
        """Read the gateway receipt after interruption; never repeat the model call."""
        claim = revision["review"]
        receipts = self.model.receipts_for("resumes.coherence", claim["input_fingerprint"]) if (
            self.model is not None and claim.get("input_fingerprint")
        ) else []
        if receipts and receipts[0]["status"] == "running" and receipts[0].get("owner_alive"):
            return state
        if not receipts:
            # A live/unknown owner may still be between claim and gateway admission.
            try:
                os.kill(claim.get("owner_pid", 0), 0)
                return state
            except PermissionError:
                return state
            except ProcessLookupError:
                pass
        if receipts and receipts[0]["status"] == "succeeded":
            receipt = receipts[0]
            provenance = {key: receipt[key] for key in (
                "receipt_id", "provider", "model", "lane", "prompt_version", "input_fingerprint", "created_at",
            )}
            try:
                review = validate_model_result(SimpleNamespace(value=receipt["value"], provenance=provenance),
                                               document_lines(revision["document"]))
            except ResumeError as exc:
                review = {"status": "failed", "findings": [], "failure_code": exc.code}
        else:
            review = {"status": "failed", "findings": [], "failure_code": "coherence_review_interrupted",
                      "receipt_id": receipts[0]["receipt_id"] if receipts else None,
                      "provider_outcome": receipts[0]["status"] if receipts else "not_recorded"}
        return self._settle_review(state["resume_id"], state["version"], revision, claim["attempt_id"],
                                   {**review, "recovered": True}, claim.get("operation"))

    @staticmethod
    def render_key(revision, *, renderer="approved-resume-html-v2"):
        from .pdf_audit import POLICY
        return digest({"renderer": renderer, "audit": POLICY, "mode": revision["mode"],
                       "document": revision["document"], "selected_variants": revision["selected_variants"],
                       "theme": revision["theme"], "template": revision.get("template"),
                       "plate_document": (revision.get("edit_draft") or {}).get("plate_document")})

    def render_revision(self, resume_id, revision, *, initial_job_id=None):
        artifact = self.renderer.render(revision["document"], revision["theme"],
            {"resume_id": resume_id, "revision_id": revision["revision_id"],
             **({"initial_job_id": initial_job_id} if initial_job_id is not None else {}),
             "plate_document": (revision.get("edit_draft") or {}).get("plate_document"),
             "template_layout": (revision.get("template") or {}).get("layout")})
        artifact["render_inputs_sha256"] = self.render_key(revision)
        return artifact

    def _assert_search_revision(self, state, job_id, revision_id, binding, connection, *, verifying_file=False):
        if not binding:
            raise ResumeError("search_resume_binding_missing")
        binding = self._draft_fit(binding, job_id, connection)
        if self.frozen(job_id, connection):
            raise ResumeError("application_submission_frozen")
        return self._current_search_revision(state, job_id, revision_id, connection,
                                             verifying_file=verifying_file, binding=binding)

    def _current_search_revision(self, state, job_id, revision_id, connection, *, verifying_file, binding):
        revision = current(state)
        reasons = set(self._composition_freshness(revision, connection,
                                                  verified_fit=binding)["stale_reasons"])
        if verifying_file:
            reasons.discard("renderer_changed")  # The exact file is independently checked before delivery.
        if (state["job_id"] != job_id or revision["revision_id"] != revision_id
                or revision["mechanical"]["status"] != "valid" or reasons):
            raise ResumeError("search_resume_not_current")
        return revision

    def _recorded_search_file(self, state, revision, artifact_id):
        artifact = self._artifact(state, artifact_id, revision_id=revision["revision_id"])
        if not artifact.get("text_verified") or artifact.get("layout_conflicts"):
            raise ResumeError("search_resume_not_verified")
        if artifact.get("render_inputs_sha256") != self.render_key(revision):
            if artifact.get("render_inputs_sha256") != self.render_key(revision, renderer="approved-resume-html-v1"):
                raise ResumeError("search_resume_not_verified")
            # Verify the original bytes with today's audit before delivering a predecessor's file.
            artifact.pop("pdf_audit", None)
        return artifact

    def _verify_search_file(self, state, revision, artifact_id):
        artifact = self._recorded_search_file(state, revision, artifact_id)
        self.renderer.verify_for_acceptance(artifact, revision)

    def assert_search_delivery_current(self, job_id, resume_id, revision_id, artifact_id, binding, connection):
        """Inspect the already published revision even after submission locks the job."""
        binding = self._draft_fit(binding, job_id, connection)
        state = self.repository.get(resume_id, connection=connection)
        revision = self._current_search_revision(state, job_id, revision_id, connection, verifying_file=True, binding=binding)
        artifact = self._recorded_search_file(state, revision, artifact_id)
        self.renderer.verify_published_pdf(artifact)

    def assert_search_composition_current(self, job_id, resume_id, revision_id, binding):
        with self.repository.transaction() as conn:
            state = self.repository.get(resume_id, connection=conn)
            self._assert_search_revision(state, job_id, revision_id, binding, conn)

    def assert_draft_reusable(self, job_id, resume_id, revision_id, artifact_id, *, _draft_fit_binding, connection):
        state = self.repository.get(resume_id, connection=connection)
        revision = self._assert_search_revision(state, job_id, revision_id, _draft_fit_binding, connection, verifying_file=True)
        self._verify_search_file(state, revision, artifact_id)

    def refresh_presentation_for_search(self, resume_id, *, expected_version, _draft_fit_binding, cancelled=lambda: False,
                                        operation_id=None):
        operation = self._draft_operation("refresh_presentation", operation_id, resume_id=resume_id, expected_version=expected_version,
                                          _draft_fit_binding=_draft_fit_binding)
        previous_result = self.repository.operation_result(operation)
        if previous_result is not None:
            return previous_result
        state = self.repository.get(resume_id)
        if state["version"] != expected_version:
            raise ResumeError("resume_version_conflict")
        previous = current(state)
        if cancelled():
            raise ResumeError("resume_action_cancelled")
        stale = set(self._composition_freshness(previous)["stale_reasons"])
        if stale - {"template_changed", "renderer_changed"} or previous["mechanical"]["status"] != "valid":
            raise ResumeError("search_resume_not_current")
        binding = self._draft_fit(_draft_fit_binding, state["job_id"], None)
        chosen, theme = self.presentation_inputs(previous)
        prepared = {key: deepcopy(previous[key]) for key in ("mode", "document", "selected_variants", "coverage_manifest", "mechanical")}
        if relevance := previous.get("achievement_selection"):
            prepared["achievement_selection"] = deepcopy(relevance)
        revision = self._revision(previous["profile_snapshot"], prepared, previous["requirements_snapshot"], previous["fit_snapshot"],
                                  theme, template=chosen)
        revision["edit_draft"] = deepcopy(previous.get("edit_draft"))
        revision["draft_fit_binding"] = binding
        revision["number"] = len(state["revisions"]) + 1
        artifact = self.render_revision(resume_id, revision)
        try:
            if artifact.get("layout_conflicts") or not artifact.get("text_verified"):
                raise ResumeError("resume_layout_or_text_verification_failed")
            self.renderer.verify_for_acceptance(artifact, revision)
            revision["renders"].append(artifact)

            def publish(latest, conn):
                if cancelled():
                    raise ResumeError("resume_action_cancelled")
                if self.frozen(latest["job_id"], conn):
                    raise ResumeError("application_submission_frozen")
                self._fence_revision(revision, conn)
                latest["revisions"].append(revision)
                latest["current_revision"] = revision["revision_id"]
            return self.repository.change(resume_id, expected_version, publish, event="ResumeRendered",
                                          operation=operation, revision_id=previous["revision_id"])
        except Exception:
            self.repository.abandon_file_intent(artifact["artifact_id"])
            raise

    def render(self, resume_id, *, expected_version, operation_id=None, cancelled=lambda: False, _draft_fit_binding=None):
        operation = self._draft_operation("render", operation_id, resume_id=resume_id, expected_version=expected_version,
                                          _draft_fit_binding=_draft_fit_binding)
        previous = self.repository.operation_result(operation)
        if previous is not None:
            return previous
        if cancelled():
            raise ResumeError("resume_action_cancelled")
        state = self.get(resume_id)
        if state["version"] != expected_version:
            raise ResumeError("resume_version_conflict")
        revision = current(state)
        # Search can reuse an existing, manually composed revision with no original Fit binding.
        # Pin its current Search authority before rendering and verify it again in the publication transaction.
        if _draft_fit_binding and revision["mechanical"]["status"] != "valid":
            raise ResumeError("search_resume_not_current")
        binding = _draft_fit_binding or revision.get("draft_fit_binding")
        if binding and binding.get("job_id", state["job_id"]) != state["job_id"]:
            raise ResumeError("vacancy_identity_changed")
        # An approved-text-first composition pins its selection before supplemental coverage.
        check_selection_scope = not revision["renders"] and not revision.get("fixed_wording_coverage")
        binding = self._fence_revision(revision, None, draft_fit=binding, check_selection_scope=check_selection_scope)
        try:
            artifact = self.render_revision(resume_id, revision)
            attempt = {"status": "rendered", "artifact_id": artifact["artifact_id"], "created_at": now()}
        except Exception as exc:
            artifact = None
            attempt = {"status": "failed", "created_at": now(),
                       "failure_code": exc.code if isinstance(exc, ResumeError) else "resume_render_failed",
                       "details": exc.details if isinstance(exc, ResumeError) else None}

        def mutate(latest, conn):
            if cancelled():
                raise ResumeError("resume_action_cancelled")
            self._fence_revision(revision, conn, draft_fit=binding, check_selection_scope=check_selection_scope)
            if _draft_fit_binding:
                self._assert_search_revision(latest, state["job_id"], revision["revision_id"], binding, conn)
            if self.frozen(latest["job_id"], conn):
                raise ResumeError("application_submission_frozen")
            target = current(latest)
            target["render_attempts"].append(attempt)
            if artifact:
                if binding:
                    target["draft_fit_binding"] = binding
                target["renders"].append(artifact)
        try:
            if artifact and _draft_fit_binding:
                if artifact.get("layout_conflicts") or not artifact.get("text_verified"):
                    raise ResumeError("resume_layout_or_text_verification_failed")
                self.renderer.verify_for_acceptance(artifact, revision)
            return self.repository.change(resume_id, expected_version, mutate, event="ResumeRendered", operation=operation,
                                          revision_id=revision["revision_id"])
        except Exception:
            if artifact is not None:
                self.repository.abandon_file_intent(artifact["artifact_id"])
            raise

    def settle_fixed_wording_coverage(self, resume_id, revision_id, *, failure_code=None, connection=None, checked_fixed_job=False):
        def update(revision, conn):
            fixed = revision.get("fixed_wording_coverage")
            if not fixed:
                return False
            if failure_code:
                if fixed["status"] == "checked":
                    return False
                status = "cancelled" if failure_code == "action_cancelled" else "failed"
                settled = {"status": status, "failure_code": failure_code}
            else:
                self._fence_revision(revision, conn)
                snapshot = self._snapshot(revision["profile_snapshot"]["profile_id"], connection=conn)
                check = mechanical_check(snapshot, revision["document"], revision["selected_variants"], revision.get("achievement_selection"))
                if check["status"] != "valid":
                    raise ResumeError("resume_requires_approved_wording")
                _, coverage = self._coverage(fixed["job_id"], snapshot, connection=conn,
                    fixed_variants=revision["selected_variants"] if checked_fixed_job else None)
                self.fit.assert_current(coverage, connection=conn)
                settled = {"status": "checked", "snapshot": coverage,
                           "manifest": coverage_manifest(snapshot, coverage, revision["selected_variants"])}
            updated = {"job_id": fixed["job_id"], "fit_revision": fixed["fit_revision"], **settled}
            if updated == fixed:
                return False
            revision["fixed_wording_coverage"] = updated
            return True

        return self.repository.publish_wording_coverage(resume_id, revision_id, update, connection=connection)

    @staticmethod
    def _retain_fixed_wording_coverage(revision, fixed):
        revision["fixed_wording_coverage"] = {**deepcopy(fixed),
            "status": "not_recorded" if fixed["status"] == "pending" else fixed["status"]}

    def assign_template(self, resume_id, *, expected_version, template_id, template_version=None):
        if self.templates is None:
            raise ResumeError("resume_templates_unavailable")
        template = self.templates.selected(template_id, template_version)

        def mutate(state, conn):
            previous = current(state)
            if previous["review"]["status"] == "running":
                raise ResumeError("resume_review_running")
            snapshot = previous["profile_snapshot"]
            self._fence_revision(previous, conn)
            prepared = {key: deepcopy(previous[key]) for key in (
                "mode", "document", "selected_variants", "coverage_manifest", "mechanical",
            )}
            if relevance := previous.get("achievement_selection"):
                prepared["achievement_selection"] = deepcopy(relevance)
            revision = self._revision(snapshot, prepared, previous["requirements_snapshot"], previous["fit_snapshot"],
                                      template["theme"], template=template)
            revision["number"] = len(state["revisions"]) + 1
            revision["review"] = {**deepcopy(previous["review"]), "reused_from_revision": previous["revision_id"]}
            revision["review_attempts"] = deepcopy(previous["review_attempts"])
            if binding := previous.get("draft_fit_binding"):
                revision["draft_fit_binding"] = deepcopy(binding)
            if fixed := previous.get("fixed_wording_coverage"):
                self._retain_fixed_wording_coverage(revision, fixed)
            state["revisions"].append(revision)
            state["current_revision"] = revision["revision_id"]
        return self.repository.change(resume_id, expected_version, mutate, event="ResumeTemplateUpdated")

    def accept(self, resume_id, *, expected_version, override_review=False):
        if type(override_review) is not bool:
            raise ResumeError("explicit_review_override_required")

        def mutate(state, conn):
            revision = current(state)
            snapshot = revision["profile_snapshot"]
            self._fence_revision(revision, conn)
            check = mechanical_check(snapshot, revision["document"], revision["selected_variants"], revision.get("achievement_selection"))
            if check["status"] != "valid":
                raise ResumeError("resume_requires_approved_wording")
            if not revision["renders"]:
                raise ResumeError("resume_render_required")
            artifact = revision["renders"][-1]
            if artifact.get("layout_conflicts"):
                raise ResumeError("resume_layout_conflict")
            self.renderer.verify_for_acceptance(artifact, revision)
            status = revision["review"]["status"]
            if status == "running":
                raise ResumeError("resume_review_running")
            needs_override = status not in {"pending", "pass", "not_applicable"}
            if needs_override and not override_review:
                raise ResumeError("explicit_review_override_required")
            acceptance = {"acceptance_id": str(uuid4()), "revision_id": revision["revision_id"],
                          "accepted_at": now(), "review_status": "not_requested" if status == "pending" else status,
                          "review_override": needs_override,
                          "document_sha256": digest(revision["document"]), "pdf": deepcopy(artifact),
                          "profile_revision": snapshot["profile_revision"],
                          "mechanical": check}
            if revision.get("fixed_wording_coverage"):
                view = dict(revision)
                self._project_wording_coverage(view, conn)
                coverage = view["fixed_wording_coverage"]
                acceptance["wording_coverage_status"] = coverage["status"]
                if coverage["status"] == "checked":
                    acceptance["wording_coverage_snapshot_id"] = coverage["snapshot"]["snapshot_id"]
            state["acceptances"].append(acceptance)
            state["accepted_revision_id"] = revision["revision_id"]
        return self.repository.change(resume_id, expected_version, mutate, event="ResumeAccepted")

    def accepted_snapshot(self, job_id, connection=None):
        states = self.repository.list(job_id=job_id, connection=connection)
        candidates = [(acceptance["accepted_at"], state, acceptance)
                      for state in states for acceptance in state["acceptances"]
                      if acceptance["revision_id"] == state["accepted_revision_id"]]
        if not candidates:
            return None
        _, state, acceptance = max(candidates, key=lambda row: (row[0], row[2]["acceptance_id"]))
        revision = next(row for row in state["revisions"] if row["revision_id"] == acceptance["revision_id"])
        return {"resume_id": state["resume_id"], "revision_id": acceptance["revision_id"],
                "revision_number": revision["number"],
                "version": state["version"], "acceptance_id": acceptance["acceptance_id"],
                "accepted_at": acceptance["accepted_at"], "profile_id": state["profile_id"],
                "profile_revision": acceptance["profile_revision"], "job_id": job_id,
                "review_status": acceptance["review_status"], "review_override": acceptance["review_override"],
                **{key: acceptance[key] for key in ("wording_coverage_status", "wording_coverage_snapshot_id") if key in acceptance},
                "document_sha256": acceptance["document_sha256"], "pdf": deepcopy(acceptance["pdf"]), "status": "accepted",
                "template": deepcopy(revision.get("template")), "composition_mode": revision["mode"],
                "composition_policy": deepcopy(revision["coverage_manifest"].get("objective")),
                "source_freshness": self._accepted_freshness(revision, acceptance=acceptance, connection=connection)}

    def _accepted_freshness(self, revision, connection=None, *, acceptance=None):
        """Accepted authority depends on selected sources, not today's whole library."""
        pinned = revision["profile_snapshot"]
        try:
            latest = self._snapshot(pinned["profile_id"], connection)
        except Exception:
            return {"status": "invalid", "failures": ["accepted_profile_unavailable"],
                    "library_outdated": True, "coverage_stale": True}
        failures = []
        approved = {(row["variant_id"], row["revision"]): row for row in latest["approved_variants"]}
        refs = set()
        for variant in revision["selected_variants"]:
            current_variant = approved.get((variant["variant_id"], variant["revision"]))
            if current_variant is None or any(current_variant.get(key) != variant.get(key)
                                               for key in ("achievement_id", "text", "approval_id", "source_refs")):
                failures.append("selected_wording_authority_changed")
            refs.update(item["source_id"] for item in variant["source_refs"])
        raw = pinned["document"]
        personal = raw.get("personal", {})
        old_sources = {row["source_id"]: row for row in pinned.get("evidence_sources", [])}
        new_sources = {row["source_id"]: row for row in latest.get("evidence_sources", [])}

        def recorded_source(*, path=None, role_id=None):
            matches = [row["source_id"] for row in old_sources.values()
                       if (path is not None and row.get("path") == path) or
                       (role_id is not None and row.get("kind") == "role" and row.get("role_id") == role_id)]
            if len(matches) != 1:
                failures.append("selected_fact_source_identity_missing")
            else:
                refs.add(matches[0])

        name_key = "full_name" if personal.get("full_name") else "name"
        website_key = "website_url" if personal.get("website_url") else "portfolio_url"
        for key in (name_key, "address", "city", "postal_code", "country", "phone", "email",
                    website_key, "linkedin_url", "github_url"):
            if personal.get(key):
                recorded_source(path=["personal", key])
        resume = raw.get("resume", raw.get("resume_master", {}))
        if revision["document"].get("summary"):
            recorded_source(path=["resume", "executive_profile"])
        for role in pinned["roles"]:
            recorded_source(role_id=role["role_id"])
        for section in ("education_entries", "skill_categories", "language_entries", "credential_entries"):
            for row in resume.get(section, []):
                recorded_source(path=["resume", section, row["id"]])
        for ident in refs:
            previous, actual = old_sources.get(ident), new_sources.get(ident)
            if (previous is None or actual is None or previous["revision"] != actual["revision"]
                    or previous.get("text") != actual.get("text") or
                    actual.get("confirmation") in {"rejected", "disputed", "revoked"}):
                failures.append("selected_fact_or_source_authority_changed")
        coverage_stale = False
        try:
            if relevance := revision.get("achievement_selection"):
                self._assert_selection_authority(relevance, latest, revision["requirements_snapshot"], connection)
            if revision["requirements_snapshot"] is not None:
                self.requirements.assert_current(revision["requirements_snapshot"], connection=connection)
            coverage = revision["fit_snapshot"]
            if acceptance and "wording_coverage_status" in acceptance:
                coverage = None
                if expected := acceptance.get("wording_coverage_snapshot_id"):
                    coverage = revision["fixed_wording_coverage"].get("snapshot")
                    if not coverage or coverage["snapshot_id"] != expected:
                        raise ResumeError("coverage_snapshot_changed")
            if coverage is not None:
                self.fit.assert_current(coverage, connection=connection)
        except Exception:
            coverage_stale = True
        return {"status": "invalid" if failures else "current", "failures": sorted(set(failures)),
                "library_outdated": composition_inputs(pinned) != composition_inputs(latest),
                "coverage_stale": coverage_stale,
                "accepted_baseline_profile_revision": pinned["profile_revision"],
                "latest_profile_revision": latest["profile_revision"]}

    def submitted_attachment(self, job_id, pin, *, connection):
        """Validate the explicitly identified historical file independent of today's draft."""
        try:
            state = self.repository.get(pin["resumeId"], connection=connection)
            if state["job_id"] != job_id:
                raise ResumeError("attachment_job_mismatch")
            artifact = self._artifact(state, pin["artifactId"], revision_id=pin["revisionId"])
            if artifact["sha256"] != pin["sha256"] or artifact.get("layout_conflicts") or not artifact.get("text_verified"):
                raise ResumeError("attachment_revision_mismatch")
            revision = next((r for r in state["revisions"] if r["revision_id"] == pin["revisionId"]), None)
            if revision is None:
                raise ResumeError("attachment_revision_mismatch")
            self.renderer.verify_for_acceptance(artifact, revision)
        except ResumeError as exc:
            raise AppError("application_attachment_changed", "The selected revision and verified file must match.", 409) from exc
        return {"status": "known", **pin}

    def validate_attachment(self, snapshot, connection=None):
        latest = self.accepted_snapshot(snapshot["job_id"], connection=connection)
        # A new draft may change the aggregate version while the accepted source remains exact.
        fields = ("resume_id", "revision_id", "acceptance_id", "profile_revision", "document_sha256", "pdf")
        if latest is None or any(latest[key] != snapshot.get(key) for key in fields):
            raise ResumeError("accepted_resume_changed")
        state = self.get(snapshot["resume_id"], connection=connection)
        revision = next(row for row in state["revisions"] if row["revision_id"] == snapshot["revision_id"])
        if self._accepted_freshness(revision, connection=connection)["status"] != "current":
            raise ResumeError("accepted_resume_source_changed")
        return self.renderer.read_pdf(latest["pdf"])

    def interview_snapshot(self, job_id, connection=None):
        accepted = self.accepted_snapshot(job_id, connection=connection)
        if accepted is None:
            return None
        self.validate_attachment(accepted, connection=connection)
        state = self.get(accepted["resume_id"], connection=connection)
        revision = next(row for row in state["revisions"] if row["revision_id"] == accepted["revision_id"])
        return {"accepted": accepted, "document": deepcopy(revision["document"]),
                "text": "\n".join(row["text"] for row in document_lines(revision["document"]))}

    def assert_interview_current(self, snapshot, connection=None):
        self.validate_attachment(snapshot["accepted"], connection=connection)

    def _artifact(self, state, artifact_id, *, revision_id=None, accepted=False):
        acceptances = {row["pdf"]["artifact_id"] for row in state["acceptances"]}
        candidates = [(revision["revision_id"], artifact, artifact["artifact_id"] in acceptances)
                      for revision in state["revisions"] for artifact in revision["renders"]]
        candidates.extend((row["revision_id"], row["pdf"], True) for row in state["acceptances"])
        candidates.extend((locale["locale_id"], artifact, bool(locale.get("accepted_at")))
                          for locale in state["locales"] for artifact in locale["renders"])
        for source_id, artifact, was_accepted in candidates:
            if artifact["artifact_id"] == artifact_id and (revision_id is None or revision_id == source_id):
                if accepted and not was_accepted:
                    raise ResumeError("accepted_resume_artifact_not_found")
                return deepcopy(artifact)
        raise ResumeError("resume_artifact_not_found")

    def open_artifact(self, resume_id, artifact_id):
        state = self.get(resume_id)
        artifact = self._artifact(state, artifact_id)
        self.renderer.read_pdf(artifact)
        if self.artifact_opener is None:
            raise ResumeError("resume_artifact_open_unavailable")
        self.artifact_opener.open(artifact["path"])
        return {"ok": True, "artifactId": artifact_id, "sha256": artifact["sha256"], "status": "requested"}

    def export(self, resume_id, *, format="pdf", accepted=False, revision_id=None, artifact_id=None):
        state = self.get(resume_id)
        if artifact_id is not None:
            if format != "pdf":
                raise ResumeError("registered_artifact_format_is_pdf")
            artifact = self._artifact(state, artifact_id, revision_id=revision_id, accepted=accepted)
            return self.renderer.read_pdf(artifact), "application/pdf", ".pdf"
        revision_id = revision_id or (state["accepted_revision_id"] if accepted else state["current_revision"])
        if not revision_id:
            raise ResumeError("accepted_resume_not_found")
        revision = next((row for row in state["revisions"] if row["revision_id"] == revision_id), None)
        if revision is None:
            raise ResumeError("resume_revision_not_found")
        if accepted:
            acceptance = next((row for row in reversed(state["acceptances"]) if row["revision_id"] == revision_id), None)
            if acceptance is None:
                raise ResumeError("accepted_resume_not_found")
            revision = {**revision, "renders": [deepcopy(acceptance["pdf"])]}
        return self.renderer.export(revision, format)

    def manual_handoff(self, resume_id, *, revision_id, acceptance_id, format, include):
        state = self.repository.get(resume_id)
        if not revision_id or not acceptance_id:
            raise ResumeError("accepted_resume_identity_required", "Choose an accepted resume revision.")
        if not state["accepted_revision_id"]:
            raise ResumeError("accepted_resume_not_found", "This resume has no accepted revision.")
        acceptance = next(row for row in reversed(state["acceptances"])
                          if row["revision_id"] == state["accepted_revision_id"])
        if revision_id != acceptance["revision_id"] or acceptance_id != acceptance["acceptance_id"]:
            raise ResumeError("accepted_resume_changed", "Reload the accepted resume before trying again.")
        revision = next(row for row in state["revisions"] if row["revision_id"] == revision_id)
        if digest(revision["document"]) != acceptance["document_sha256"]:
            raise ResumeError("accepted_resume_document_changed", "The saved document differs from the accepted revision.")
        artifact = acceptance["pdf"]
        if artifact.get("resume_id", resume_id) != resume_id or artifact.get("revision_id", revision_id) != revision_id:
            raise ResumeError("accepted_resume_artifact_changed", "The saved PDF belongs to another revision.")
        try:
            pdf = self.renderer.read_pdf(artifact)
        except ResumeError as exc:
            raise ResumeError(exc.code, "The accepted PDF is missing or could not be verified.") from None
        return accepted_materials(
            state["job_id"], resume_id, revision, acceptance, pdf, self._accepted_freshness(revision),
            format=format, include=include,
        )

    def digest_summary(self):
        return {"reviewNeededMaterials": sum(
            1 for state in self.list() if current(state)["mechanical"]["status"] != "valid" or
            current(state)["review"]["status"] not in {"pending", "pass", "not_applicable"} or
            state["accepted_revision_id"] != state["current_revision"]
        )}

    def delete_job_data(self, job_id, connection=None):
        self.repository.delete_job_data(job_id, connection=connection)

    def after_job_deletion(self, job_ids):
        """Only committed deletion journals authorize owned file retirement."""
        return self.cleanup_retired_artifacts(job_ids, deletion_committed=True)

    def recover_orphaned_files(self):
        jobs = self.repository.orphan_job_ids()
        return self.cleanup_retired_artifacts(jobs) if jobs else None

    def cleanup_retired_artifacts(self, job_ids, *, deletion_committed=False):
        if not isinstance(job_ids, (list, tuple)) or len(job_ids) > 1000 or any(not isinstance(item, str) for item in job_ids):
            raise ResumeError("invalid_retirement_selection")
        retired = 0
        failures = []
        for row in self.repository.retirement_candidates(list(dict.fromkeys(job_ids))):
            claim = self.repository.claim_retirement(row["artifact_id"])
            if claim is None:
                continue
            try:
                self.renderer.retire_pdf(claim["artifact"], claim["claim_name"], allow_partial=claim["allow_partial"])
                self.repository.finish_retirement(row["artifact_id"])
                retired += 1
            except Exception as exc:
                code = exc.code if isinstance(exc, ResumeError) else "resume_artifact_retirement_unavailable"
                self.repository.finish_retirement(row["artifact_id"], failure_code=code)
                failures.append({"artifact_id": row["artifact_id"], "failure_code": code})
        summary = self.repository.retirement_summary(list(dict.fromkeys(job_ids)))
        return {"feature": "resumes", "status": "pending" if summary["pending"] else "complete",
                "deletionCommitted": deletion_committed, "retired_this_attempt": retired, **summary, "failures": failures}

    async def preview_profile(self, *, snapshot, format="html", style=None):
        from asyncio import to_thread
        snapshot = dto(snapshot)
        document = baseline_document(snapshot)
        saved = style or snapshot.get("style", {})
        theme = {"pageSize": "letter" if saved.get("paper_size") == "letterpaper" else "a4",
                 "fontFamily": "serif" if saved.get("font_family") == "roman" else "sans",
                 "alignment": "left" if saved.get("body_alignment") == "left" else "justified"}
        template = self.templates.effective() if self.templates else None
        if template:
            theme = ({**template["theme"], **theme} if style is not None or
                     template["metadata"]["assignmentSource"] == "built_in" else {**theme, **template["theme"]})
        if format == "html":
            return self.renderer.html(document, theme, template_layout=template["layout"] if template else None)
        if format != "pdf":
            raise ResumeError("unsupported_resume_export")
        artifact = await to_thread(self.renderer.render, document, theme,
                                   {"resume_id": "profile-preview", "revision_id": str(uuid4()),
                                    "template_layout": template["layout"] if template else None, "ephemeral": True})
        return artifact["data"]

    def comment(self, resume_id, *, expected_version, body, source_id=None, thread_id=None, decision=None):
        if not isinstance(body, str) or len(body) > 10_000 or not body.strip():
            raise ResumeError("invalid_resume_comment")

        def mutate(state, conn):
            revision = current(state)
            source_ids = {row["source_id"] for row in document_lines(revision["document"])}
            if source_id is not None and source_id not in source_ids:
                raise ResumeError("foreign_comment_source_id")
            if thread_id is None:
                state["comments"].append({"thread_id": str(uuid4()), "source_id": source_id,
                                          "revision_id": revision["revision_id"], "body": body,
                                          "status": "open", "replies": [], "created_at": now()})
            else:
                thread = next((row for row in state["comments"] if row["thread_id"] == thread_id), None)
                if thread is None or decision not in {None, "resolved", "open", "dismissed"}:
                    raise ResumeError("invalid_comment_thread")
                thread["replies"].append({"body": body, "created_at": now(), "revision_id": revision["revision_id"]})
                if decision:
                    thread["status"] = decision
        return self.repository.change(resume_id, expected_version, mutate, event="ResumeCommentUpdated")
