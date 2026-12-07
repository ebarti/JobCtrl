"""Explicit preparation policy over public feature and checkpoint ports.

This application service has no HTTP, storage or workflow-runtime dependency.
Stable stage identities and accepted feature receipts survive worker retries.
"""

from __future__ import annotations

import asyncio
import hashlib
import time
from contextlib import nullcontext

from jobctrl.app.contracts import ActionContext
from jobctrl.app.errors import AppError, ConflictError, NotFoundError
from jobctrl.app.model_capacity import wait_for_model_capacity
from jobctrl.app.model_custody import assert_retryable_owners, model_call_scope
from jobctrl.app.model_run_usage import model_usage_run
from jobctrl.app.preparation_ports import PreparationCheckpoints, PreparationSettings, RunReader
from jobctrl.features.fit.api import UnadmittedWordingRefresh, initial_qualification_owner
from jobctrl.features.resumes.domain import ResumeError

RECIPES = {"run", "discover", "search", "assess", "enrich", "analyze", "score", "tailor", "prepare"}
STAGES = {
    "run": ("enrich", "role_analysis", "requirements", "fit", "compose", "review", "render"),
    "discover": ("enrich", "role_analysis", "requirements", "fit", "compose", "review", "render"),
    "search": ("enrich", "role_analysis", "requirements", "fit"),
    "assess": ("enrich", "role_analysis", "requirements", "fit"),
    "enrich": ("enrich",),
    "analyze": ("role_analysis", "requirements"),
    "score": ("requirements", "fit"),
    "tailor": ("requirements", "fit", "compose", "review", "render"),
    "prepare": ("requirements", "fit", "compose", "review", "render"),
}
DISCOVERY_RECIPES = {"run", "discover", "search"}
DISCOVERY_KEYS = {"queries", "locations", "boards", "newJobLimit", "resultsPerSite", "hoursOld", "expectedProfileVersion", "resumeFromRunId"}
TERMINAL_STEPS = {"succeeded", "skipped", "warning"}
COHORT_POLICY = "search-cohort-v1"
INDEPENDENT_POLICY = "search-jobs-v1"
COHORT_PRODUCERS = ("enrich", "role_analysis", "requirements_extract")
SEARCH_JOB_LIMIT = 10_000
# Larger searches retain the established per-job preparation policy. The
# gateway independently checks the full admitted semantic payload for size.
COHORT_JOB_LIMIT = 10
PREPARATION_OPTIONS = {"recipe", "job_ids", "scope", "discovery", "limit", "force",
                       "min_fit_score", "allow_below_threshold", "resume_mode"}


class PostingCooldown(Exception):
    def __init__(self, retry_at, observed_at=None):
        self.retry_at = retry_at
        self.observed_at = observed_at


class SupplementalWordingWait(Exception):
    def __init__(self, wake_at):
        self.wake_at = wake_at


def _operation(run_id: str, job_id: str, stage: str) -> str:
    return "prep:" + hashlib.sha256(f"{run_id}\0{job_id}\0{stage}".encode()).hexdigest()


def _error_code(error: BaseException) -> str:
    value = getattr(error, "code", None)
    if isinstance(value, str) and 0 < len(value) <= 100 and all(c.isalnum() or c in "_-" for c in value):
        return value
    return "preparation_stage_failed"


def _validate(raw: dict, *, selection_limit=1000) -> dict:
    if not isinstance(raw, dict) or set(raw) - PREPARATION_OPTIONS:
        raise AppError("invalid_preparation", "Choose a supported preparation recipe and options.")
    recipe = raw.get("recipe")
    if not isinstance(recipe, str) or recipe not in RECIPES:
        raise AppError("invalid_preparation_recipe", "Choose a supported preparation recipe.")
    ids = raw.get("job_ids", [])
    if not isinstance(ids, list) or len(ids) > selection_limit or any(not isinstance(i, str) or not i.strip() or len(i) > 120 for i in ids):
        raise AppError("invalid_job_selection", f"Select up to {selection_limit:,} saved jobs.")
    ids = list(dict.fromkeys(ids))
    scope = raw.get("scope", "selected" if ids else "pending")
    if not isinstance(scope, str) or scope not in {"selected", "pending"} or scope == "selected" and not ids or scope == "pending" and ids:
        raise AppError("invalid_job_selection", "Select jobs or choose pending work.")
    if recipe == "assess" and scope != "selected":
        raise AppError("explicit_job_selection_required", "Select the saved jobs to assess.")
    limit = raw.get("limit", max(100, len(ids)))
    maximum = SEARCH_JOB_LIMIT if recipe == "search" or selection_limit == SEARCH_JOB_LIMIT else 1000
    if type(limit) is not int or not 1 <= limit <= maximum:
        raise AppError("invalid_preparation_limit", f"Use a limit from 1 to {maximum:,}.")
    if scope == "selected" and len(ids) > limit:
        raise AppError("invalid_preparation_limit", "The limit cannot exclude selected jobs.")
    force, override = raw.get("force", False), raw.get("allow_below_threshold", False)
    if type(force) is not bool or type(override) is not bool:
        raise AppError("invalid_preparation_option", "Preparation options must be boolean.")
    resume_mode = raw.get("resume_mode")
    if "resume_mode" in raw and (not isinstance(resume_mode, str) or resume_mode not in {"baseline", "tailored"}):
        raise AppError("invalid_resume_mode", "Choose a full baseline or tailored resume.")
    minimum = raw.get("min_fit_score")
    if minimum is not None and (type(minimum) is not int or not 1 <= minimum <= 10):
        raise AppError("invalid_fit_threshold", "Use a fit threshold from 1 to 10.")
    discovery = raw.get("discovery", {})
    if not isinstance(discovery, dict) or set(discovery) - DISCOVERY_KEYS or discovery and recipe not in DISCOVERY_RECIPES:
        raise AppError("invalid_discovery_options", "Choose supported Discovery options.")
    return {"recipe": recipe, "job_ids": ids, "scope": scope, "limit": limit, "force": force,
            "min_fit_score": minimum, "allow_below_threshold": override, "discovery": discovery,
            **({"resume_mode": resume_mode} if resume_mode is not None else {})}


class PreparationService:
    def __init__(self, checkpoints: PreparationCheckpoints, settings: PreparationSettings, *,
                 profile, jobs, requirements, fit, resumes, discovery=None):
        self.checkpoints, self.settings = checkpoints, settings
        self.profile, self.jobs, self.requirements = profile, jobs, requirements
        self.fit, self.resumes, self.discovery = fit, resumes, discovery
        self.run_reader: RunReader | None = None
        self.action_admitter = None
        self.shared = self.search_roles = None

    def bind_action_admitter(self, admit):
        self.action_admitter = admit

    def is_supplemental_wording(self, child_run_id):
        return self.checkpoints.supplemental_wording(child_run_id) is not None

    async def wait_for_supplemental_wording(self, child_run_id, stopping):
        # Only the supplemental leader polls, inside a preemptible worker step.
        # The pending stage itself remains durable across worker replacement.
        while (not stopping() and not self.run_reader(child_run_id)["cancellationRequested"]
               and self.checkpoints.has_runnable_search_fit()):
            await asyncio.sleep(2)

    def bind_run_reader(self, reader: RunReader):
        self.run_reader = reader

    def pending_child_actions(self, run_id, connection):
        children = self.checkpoints.pending_child_actions(run_id, connection)
        if self.shared is not None:
            children.extend(self.shared.cancel_children(run_id, connection))
        return children

    def uses_durable_retry(self, run_id, connection):
        return bool((self.checkpoints.request(run_id, connection=connection) or {}).get("retry_acquisition_run_id"))

    def admit(self, run_id, raw, settings, connection, *, prepare_search_drafts=False):
        # Only initial acquisition owns a new-job cohort. Forced/selected
        # recipes retain their existing explicit single-job semantics.
        recipe = raw.get("recipe")
        if recipe != "search":
            if isinstance(recipe, str) and "requirements" in STAGES.get(recipe, ()):
                self.requirements.admit_refresh_catalog_prompt(run_id, connection)
            return
        request = _validate(raw)
        if request["scope"] != "pending" or request["force"]:
            self.requirements.admit_refresh_catalog_prompt(run_id, connection)
            return
        request.update(contract_version="requirements-v2",
                       refresh_catalog_prompt_version=self.requirements.refresh_catalog_prompt_version,
                       cohort_catalog_prompt_version=self.requirements.cohort_catalog_prompt_version,
                       resume_mode=request.get("resume_mode", settings.get("resumeMode", "tailored")),
                       min_fit_score=request["min_fit_score"] or settings.get("minFitScore", 7),
                       shared_assessment=True, target_route="per_job", execution_policy={"version": INDEPENDENT_POLICY})
        if prepare_search_drafts:
            request["prepare_search_drafts"] = True
        self.checkpoints.admit_run(run_id, request, connection)

    def admit_search(self, run_id, payload, settings, connection):
        discovery = dict(payload)
        prepare = discovery.pop("prepareResumes", False)
        minimum = discovery.pop("minFitScore", None)
        override = discovery.pop("allowBelowThreshold", False)
        if type(prepare) is not bool:
            raise AppError("invalid_preparation_option", "Resume preparation must be requested explicitly.")
        if self.discovery is not None:
            self.discovery.check_search_admission(run_id, discovery, connection)
        if continuation := discovery.get("resumeFromRunId"):
            original = self.checkpoints.request(continuation, connection=connection) or {}
            prepare = original.get("prepare_search_drafts", False)
            minimum = original.get("min_fit_score", minimum)
            override = original.get("allow_below_threshold", override)
        self.admit(run_id, {"recipe": "search", "scope": "pending", "discovery": discovery, "limit": SEARCH_JOB_LIMIT,
                           "min_fit_score": minimum, "allow_below_threshold": override},
                   settings, connection, prepare_search_drafts=prepare)

    @staticmethod
    def _search_job_stages(request):
        wording = ("wording",) if request.get("prepare_search_wording") else ()
        drafts = ("compose", "render") if request.get("prepare_search_drafts") else ()
        return (("requirements", "fit") if request.get("shared_assessment") else STAGES["search"]) + wording + drafts

    def admit_retry(self, run_id, payload, connection):
        parent = payload.get("run_id")
        if not isinstance(parent, str):
            return
        original = self.checkpoints.request(parent, connection=connection)
        if original and (original.get("execution_policy", {}).get("version") == INDEPENDENT_POLICY or original.get("search_retry")):
            _, requested = self._retry_options(payload)
            prior = self.checkpoints.get_run(parent, connection=connection)
            if original.get("search_retry") and prior["status"] not in {"partial", "cancelled", "failed"}:
                raise ConflictError("Wait for this assessment to settle before retrying.")
            completed = {step["jobId"] for step in prior["steps"] if step["stage"] == "fit" and step["status"] in TERMINAL_STEPS}
            if original.get("prepare_search_drafts"):
                completed &= {step["jobId"] for step in prior["steps"]
                              if step["stage"] == "render" and step["status"] in TERMINAL_STEPS}
            if original.get("prepare_search_wording"):
                completed &= {step["jobId"] for step in prior["steps"]
                              if step["stage"] == "wording" and step["status"] in TERMINAL_STEPS}
            unfinished = [job for job in prior["jobIds"] if job not in completed]
            if not original.get("search_retry"):
                eligible = self.checkpoints.failed_handoffs(parent, connection)
                if prior["status"] in {"running","pending","cancelled"}:
                    unfinished = [job for job in unfinished if job in eligible]
            selected = list(dict.fromkeys(requested)) if requested is not None else unfinished
            if any(job not in unfinished for job in selected):
                raise AppError("invalid_job_selection", "Retry only unfinished jobs from this search.", 409)
            if not selected:
                raise AppError("nothing_to_retry", "No unfinished assessments remain in this search.", 409)
            assert_retryable_owners((_operation(parent, job, stage) for job in selected
                                     for stage in self._search_job_stages(original)), connection)
            if original.get("shared_assessment") and self.shared is not None:
                self.shared.assert_retry_admissible(parent, selected, connection)
            request = {**original, "recipe": "assess", "scope": "selected", "discovery": {}, "job_ids": selected,
                       "limit": len(selected), "search_retry": True,
                       "refresh_catalog_prompt_version": self.requirements.refresh_catalog_prompt_version}
            if original.get("approved_text_first"):
                request["fixed_job_wording"] = True
            request.pop("execution_policy", None)
            acquisition = self._retry_acquisition(parent, connection=connection)
            if acquisition:
                # This immutable owner also marks the DBOS route for this admission.
                request["retry_acquisition_run_id"] = acquisition
            self.checkpoints.admit_run(run_id, request, connection, parent=parent, targets=selected)
            if acquisition:
                for start in range(0, len(selected), 1000):
                    batch = selected[start:start + 1000]
                    postings = self.jobs.get_job_snapshots(batch, connection=connection)
                    for job_id in batch:
                        if job_id in postings:
                            dispatched = self._dispatch_discovered(run_id, postings[job_id], connection)
                            if request.get("shared_assessment") and not dispatched:
                                self.checkpoints.finish_step(run_id, job_id, "requirements", "failed",
                                                             error_code="complete_posting_required", connection=connection)
                        else:
                            self.checkpoints.finish_step(run_id, job_id, "enrich", "failed",
                                                         error_code="not_found", connection=connection)
            return
        if original is None:
            return
        _, requested = self._retry_options(payload)
        previous = self.checkpoints.get_run(parent, connection=connection)
        if self._cohort_policy(original) is None:
            if previous["status"] in {"failed", "partial", "cancelled"}:
                eligible = self._retry_jobs(previous)
                selected = eligible if requested is None else eligible.intersection(requested)
                operations = self.checkpoints.step_operation_ids(parent, "fit", selected, connection)
                operations.update(_operation(parent, job, "fit") for job in selected)
                # Normal initial scoring owns qualification under its Fit namespace.
                # The stage's own namespace also holds grouped wording operations.
                assert_retryable_owners((owner for operation in operations
                                         for owner in (operation, initial_qualification_owner(operation))), connection)
                for step in previous["steps"]:
                    job = step["jobId"]
                    if job in selected and step["stage"] == "requirements" and step["status"] == "failed":
                        # Pin only the new operation. Cancelled sibling steps can
                        # carry their original operation IDs into this retry.
                        self.requirements.admit_refresh_catalog_prompt(_operation(run_id, job, "requirements"), connection)
            return
        if (previous["status"] not in {"failed", "partial", "cancelled"}
                or not self._owner_reclaimable(parent, connection=connection)):
            raise ConflictError("Only an unsuccessful or cancelled run can be retried after it settles.")
        discovery = self.checkpoints.step(parent, "", "discover", connection=connection)
        if discovery and discovery["status"] in TERMINAL_STEPS:
            acquisition = discovery["result"]
        else:
            acquisition = self.discovery.search_outcome(parent) if self.discovery is not None else None
            if acquisition and acquisition["status"] == "failed" and not acquisition.get("newJobIds"):
                acquisition = None
        targets = previous["jobIds"] if previous["cohortFrozen"] else None
        if targets is None and acquisition is not None:
            targets = self._search_targets(original, acquisition)
        if requested is not None and set(requested) != set(targets or []):
            raise AppError("preparation_cohort_retry_scope_required",
                           "Retry the complete original cohort to retain its admitted model operations. Completed jobs are reused.", 409)
        completed = {step["jobId"] for step in previous["steps"]
                     if step["stage"] == "fit" and step["status"] in TERMINAL_STEPS}
        if targets is not None and set(targets).issubset(completed):
            raise AppError("nothing_to_retry", "All preparation jobs in the original search are complete.", 409)
        request = {**original, "job_ids": targets or [], "scope": "selected" if targets else "pending"}
        if targets is not None and "target_route" not in request:
            request["target_route"] = self._target_route(targets)
        self.checkpoints.admit_run(run_id, request, connection, parent=parent, targets=targets)
        if acquisition is not None and (not discovery or discovery["status"] not in TERMINAL_STEPS):
            status = "succeeded" if acquisition["status"] == "completed" else "warning"
            self.checkpoints.finish_step(run_id, "", "discover", status, result=acquisition, connection=connection)

    def finalize(self, run_id, status, error_code, connection):
        if self.discovery is not None:
            self.discovery.finalize(run_id, status, error_code, connection)
        if status == "cancelled" and self.run_reader is not None:
            request = self.checkpoints.request(run_id, connection=connection)
            if (request and self._cohort_policy(request) is not None
                    and self.run_reader(run_id, connection=connection)["status"] == "running"):
                return  # The active owner must unwind before its claims can be released.
        self.checkpoints.finalize_run(run_id, status, error_code, connection)

    @staticmethod
    def _cohort_policy(request):
        policy = request.get("execution_policy")
        if policy is None or policy == {"version": INDEPENDENT_POLICY}:
            return None
        if (not isinstance(policy, dict) or set(policy) != {"version", "producer_mode"}
                or policy["version"] != COHORT_POLICY or policy["producer_mode"] not in {"serial", "cross_lane"}):
            raise AppError("action_contract_changed", "The admitted preparation policy is unsupported.", 409)
        return policy

    def _retry_acquisition(self, parent, connection=None):
        # Older retries kept only the immediate parent. Follow the persisted
        # retry chain to recover the exact acquisition, even if it is active.
        while parent:
            request = self.checkpoints.request(parent, connection=connection)
            if request and request.get("execution_policy", {}).get("version") == INDEPENDENT_POLICY:
                return parent
            if not request or not request.get("search_retry"):
                break
            if acquisition := request.get("retry_acquisition_run_id"):
                return acquisition
            parent = self.checkpoints.get_run(parent, connection=connection)["parentRunId"]
        return None

    def _owner_reclaimable(self, run_id, connection=None):
        if self.run_reader is None:
            return False
        try:
            return self.run_reader(run_id, connection=connection)["status"] in {"succeeded", "failed", "cancelled"}
        except NotFoundError:
            raise AppError("preparation_owner_unknown", "The prior preparation owner needs inspection.", 409) from None

    def _user_cancelled(self, context, connection=None):
        # Worker shutdown is recoverable. Only an explicit saved user request
        # becomes terminal; a cancelled asyncio task alone does not prove it.
        if self.run_reader is None:
            return context.cancelled()
        return bool(self.run_reader(context.run_id, connection=connection)["cancellationRequested"])

    def _work_cancelled(self, context):
        return context.cancelled() or self._user_cancelled(context)

    def _capacity_wait(self, context, job_id, stage):
        if stage not in {*STAGES["search"], "requirements_extract", "requirements_normalize", "fit_qualify", "wording"}:
            return nullcontext()
        def waiting(reason):
            self.checkpoints.record_capacity_wait(context.run_id, job_id, stage, reason)
        # Fit can delegate wording proposals to Profile, which has its own
        # interruption/approval contract. Only Fit's scoring calls opt in here.
        lane = "scoring" if stage in {"fit", "fit_qualify", "wording"} else None
        return wait_for_model_capacity(context.cancelled, on_wait=waiting, lane=lane)

    def get_run(self, run_id):
        view = self._describe_run(self.checkpoints.get_run(run_id))
        view["wordingChoiceDrafts"] = self.wording_drafts.for_run(run_id)
        return view

    def list_runs(self, limit=100):
        return {"runs": [self._describe_run(run) for run in self.checkpoints.list_runs(limit)["runs"]]}

    def telemetry_runs(self, limit=100):
        return {"runs": [self._describe_run(run) for run in self.checkpoints.telemetry_runs(limit)["runs"]]}

    def telemetry_run(self, run_id):
        return self._describe_run(self.checkpoints.telemetry_run(run_id))

    @staticmethod
    def _describe_run(run):
        policy = PreparationService._cohort_policy({"execution_policy": run.get("executionPolicy")})
        if policy and run.get("targetRoute") != "per_job":
            stages = [{"stage": stage, "scope": "job"} for stage in COHORT_PRODUCERS]
            stages.extend([{"stage": "requirements_normalize", "scope": "run"},
                           {"stage": "requirements", "scope": "job"},
                           {"stage": "fit_qualify", "scope": "run"}, {"stage": "fit", "scope": "job"}])
            stages.insert(0, {"stage": "discover", "scope": "run"})
            return {**run, "stagePlan": stages, "jobConcurrency": 3 if policy["producer_mode"] == "cross_lane" else 1}
        job_stages = (("requirements", "fit") if "sharedAssessments" in run or run.get("sharedAssessment") else STAGES[run["recipe"]])
        if run.get("prepareSearchWording"):
            job_stages += ("wording",)
        if run.get("prepareSearchDrafts"):
            job_stages += ("compose", "render")
        stages = [{"stage": stage, "scope": "job"} for stage in job_stages]
        if run["recipe"] in DISCOVERY_RECIPES:
            stages.insert(0, {"stage": "discover", "scope": "run"})
        return {**run, "stagePlan": stages, "jobConcurrency": 1}

    def job_summaries(self, job_ids, connection=None):
        return self.checkpoints.job_summaries(job_ids, connection=connection)

    @staticmethod
    def _search_targets(request, discovery_result):
        # Only newly committed Jobs belong to an initial assessment.
        ids = list(dict.fromkeys((discovery_result or {}).get("newJobIds") or []))
        if len(ids) > request["limit"]:
            raise AppError("search_assessment_limit_exceeded", "The saved search cohort exceeds its assessment limit.", 409)
        return ids

    @staticmethod
    def _target_route(ids):
        return "cohort" if len(ids) <= COHORT_JOB_LIMIT else "per_job"

    def _target_ids(self, run_id, request, discovery_result):
        saved = self.checkpoints.targets(run_id)
        if saved is not None:
            return saved, request.get("target_route")
        if request["recipe"] == "search" and request["scope"] != "selected":
            ids = self._search_targets(request, discovery_result)
        elif request["scope"] == "selected":
            ids = list(dict.fromkeys([*request["job_ids"], *((discovery_result or {}).get("newJobIds") or [])]))[:request["limit"]]
        else:
            ids = list((discovery_result or {}).get("newJobIds") or [])
            for job in self.jobs.list_job_snapshots():
                if len(ids) >= request["limit"]:
                    break
                try:
                    pending = self._pending(job, request)
                except (NotFoundError, ConflictError):
                    # Preserve a per-job outcome if it changed during selection.
                    pending = True
                if job["job_id"] not in ids and pending:
                    ids.append(job["job_id"])
            ids = ids[:request["limit"]]
        # Snapshot the actual selected identities before processing. A resumed
        # workflow must not silently pick up unrelated newer jobs.
        route = self._target_route(ids) if self._cohort_policy(request) else None
        return self.checkpoints.save_targets(run_id, ids, route=route)


    def _pending(self, job, request):
        if request["force"]:
            return True
        recipe, job_id = request["recipe"], job["job_id"]
        if recipe == "enrich":
            return job.get("needs_enrichment", True)
        if recipe == "analyze":
            return not self.jobs.get_analysis(job_id).get("current", False)
        if recipe == "score":
            fit = self.fit.get_job_fit(job_id, include_coverage=False)
            return not fit["qualifications_current"] or not fit["requirements_current"]
        return not any(r.get("accepted_revision_id") for r in self.resumes.list(job_id))


    @staticmethod
    def _draft_fit_binding(job_id, request, prior):
        requirements = (prior.get("requirements") or {}).get("result") or {}
        fit = (prior.get("fit") or {}).get("result") or {}
        if not (requirements.get("postingRevision") is not None and requirements.get("postingHash") and fit.get("revision") is not None):
            raise AppError("search_draft_binding_missing", "The search has no accepted source and Fit receipt for this draft.", 409)
        return {"job_id": job_id, "vacancy_id": job_id, "posting_revision": requirements["postingRevision"],
                "posting_hash": requirements["postingHash"], "revision": fit["revision"],
                "minimum": request["min_fit_score"], "override": request["allow_below_threshold"]}

    def _resume_fit_gate(self, job_id, request, prior, *, connection=None):
        fit = self.fit.get_job_fit(job_id, include_coverage=False, connection=connection)
        score = fit.get("score")
        if not fit.get("qualifications_current") or not fit.get("requirements_current") or not score:
            raise AppError("fit_not_current", "Current person fit is required before resume preparation.", 409)
        expected_fit = (prior.get("fit", {}).get("result") or {}).get("revision")
        if expected_fit is not None and score["revision"] != expected_fit:
            raise ConflictError("Person fit changed before resume preparation.")
        decision = self.fit.draft_decision(score, request["min_fit_score"], override=request["allow_below_threshold"])
        if decision["ready_for_materials"]:
            return {"expected_score_revision": score["revision"]}
        reason = {"below_threshold": "below_fit_threshold", "blocked": "fit_ineligible",
                  "unscored": "no_extractable_requirements"}[decision["status"]]
        return {"skip": reason, "score": score["score"], "scoreRange": decision["score_range"],
                "threshold": request["min_fit_score"], "fitRevision": score["revision"]}


    def _inputs(self, job_id, stage, request, prior):
        baseline_only = request["resume_mode"] == "baseline" and request["recipe"] in {"prepare", "tailor"}
        if baseline_only and stage in {"requirements", "fit"}:
            return {"skip": "full_baseline_needs_no_job_assessment"}
        saved_draft = request["recipe"] in {"prepare", "tailor"} and not baseline_only
        extraction = prior.get("requirements", {}).get("result") or {}
        if stage in {"fit", "wording", "compose", "review", "render"} and extraction.get("status") in {"unsupported_language", "language_undetermined"}:
            requirements = self.requirements.get_job_requirements(job_id)
            if requirements.get("stale") or requirements["revision"] != extraction["revision"]:
                raise ConflictError("The requirement snapshot changed after language classification.")
            reason = "unsupported_posting_language" if extraction["status"] == "unsupported_language" else "posting_language_undetermined"
            return {"skip": reason, "requirements_revision": requirements["revision"]}
        if stage == "enrich":
            posting = self.jobs.snapshot(job_id)
            if request.get("_acquired_posting") is not None:
                binding = request["_acquired_posting"]
                self.jobs.assert_posting_current(job_id, binding["posting_revision"], binding["source_hash"])
            if request["recipe"] in {"run", "discover", "search", "assess"} and not posting.get("needs_enrichment", True):
                return {"skip": "accepted_detail_current", "revision": posting["revision"]}
            if request.get("_acquisition_run_id") and posting["source_id"] == "jobstreaming:linkedin":
                if self.discovery.has_acquired_linkedin_detail(request["_acquisition_run_id"], posting):
                    return {"skip": "saved_provider_detail", "revision": posting["revision"]}
                if not request.get("_durable_posting_retry") and (
                    request.get("_defer_linkedin_enrichment") or self.discovery.board_cooling_down("linkedin")
                ):
                    return {"expected_revision": posting["revision"], "_defer_source_rate_limit": True}
            return {"expected_revision": posting["revision"]}
        if stage == "role_analysis":
            posting = self.jobs.snapshot(job_id)
            enriched = (prior.get("enrich", {}).get("result") or {}).get("revision")
            if enriched is not None and posting["revision"] != enriched:
                raise ConflictError("The posting changed after enrichment.")
            return {"expected_revision": posting["revision"], "force": request["force"]}
        if stage == "requirements":
            posting = self.jobs.snapshot(job_id)
            previous_posting = (prior.get("role_analysis", {}).get("result") or {}).get("postingRevision")
            if previous_posting is None:
                previous_posting = (prior.get("enrich", {}).get("result") or {}).get("revision")
            if previous_posting is not None and posting["revision"] != previous_posting:
                raise ConflictError("The posting changed before requirement extraction.")
            try:
                current = self.requirements.get_job_requirements(job_id)
                revision = current["revision"]
                if (saved_draft and not request["force"] and not current.get("stale")
                        and self.fit.get_job_fit(job_id, include_coverage=False)["current"]):
                    return {"reuse_revision": revision, "posting_hash": current["posting_hash"]}
            except NotFoundError:
                revision = 0
            return {"expected_posting_revision": posting["revision"], "expected_revision": revision,
                    "force": request["force"] and request["recipe"] != "tailor"}
        if stage == "fit":
            expected_requirements = (prior.get("requirements", {}).get("result") or {}).get("revision")
            if expected_requirements is not None:
                requirements = self.requirements.get_job_requirements(job_id)
                if requirements.get("stale") or requirements["revision"] != expected_requirements:
                    raise ConflictError("The requirement snapshot changed before fit assessment.")
            current = self.fit.get_job_fit(job_id, include_coverage=False)
            if (saved_draft and not request["force"] and current["qualifications_current"] and current["requirements_current"]):
                return {"reuse_score_revision": current["score"]["revision"]}
            fixed_wording = bool(request.get("approved_text_first") and not self.resumes.list(job_id))
            prepare_expression = (not fixed_wording and request["recipe"] not in {"search", "assess"}
                                  and request["resume_mode"] != "baseline")
            return {"expected_revision": current["score"]["revision"] if current["score"] else 0,
                    "force": request["force"] and request["recipe"] != "tailor", "prepare_wording": prepare_expression,
                    "prepare_coverage": prepare_expression, "_restrict_achievement_ids": True, "_restrict_citation_ids": True,
                    "_use_citation_indices": True, "_use_requirement_indices": True,
                    **({"_fixed_wording_first": True} if fixed_wording else {})}
        fixed_wording = bool((prior.get("fit", {}).get("input") or {}).get("_fixed_wording_first"))
        if fixed_wording:
            request = {**request, "_fixed_wording_first": True}
        if stage == "wording":
            gate = self._resume_fit_gate(job_id, request, prior)
            if "skip" in gate:
                return gate
            requirements = self.requirements.get_job_requirements(job_id)
            composed = prior.get("compose", {}).get("result") or {}
            draft = ({key: composed[key] for key in ("resume_id", "revision_id")} if composed.get("fixedWording")
                     else self._current_fixed_draft(job_id, gate["expected_score_revision"]) if request.get("approved_text_first") else None)
            inputs = {**gate, "expected_requirements_revision": requirements["revision"], "_grouped_model_owners": True,
                      **({"use_current_approved_inventory": True} if request.get("approved_text_first") else {}),
                      **({"_fixed_draft": draft} if draft else {})}
            if draft and request.get("fixed_job_wording") and self._current_fixed_draft(job_id, gate["expected_score_revision"]) == draft:
                resume = self.resumes.get(draft["resume_id"])
                revision = next(row for row in resume["revisions"] if row["revision_id"] == draft["revision_id"])
                plan = self.fit.plan_fixed_job_wording(job_id, **gate, expected_requirements_revision=requirements["revision"],
                                                      selected_variants=revision["selected_variants"])
                if plan is not None:
                    inputs["fixed_job_plan"] = plan
            return inputs
        if stage == "compose":
            if not baseline_only:
                gate = self._resume_fit_gate(job_id, request, prior)
                if "skip" in gate:
                    return gate
            fit_binding = self._draft_fit_binding(job_id, request, prior) if request.get("prepare_search_drafts") or saved_draft else None
            documents = self.resumes.list(job_id)
            requested_mode = "baseline_copy" if request["resume_mode"] == "baseline" else "tailored"
            existing_revision = next((item for item in documents[-1]["revisions"]
                                      if item["revision_id"] == documents[-1]["current_revision"]), None) if documents else None
            if fit_binding and existing_revision and existing_revision["mechanical"]["status"] != "valid":
                raise AppError("search_resume_not_current", "Review the existing resume before preparing it again.", 409)
            if committed := request.get("_committed_draft"):
                if not existing_revision or documents[-1]["resume_id"] != committed["resume_id"] or (
                        existing_revision["revision_id"] != committed["revision_id"] or existing_revision["mode"] != requested_mode):
                    raise ConflictError("The resume changed before this search resumed.")
                return {"reuse_resume_id": committed["resume_id"], "revision_id": committed["revision_id"],
                        "expected_version": documents[-1]["version"], "_draft_fit_binding": fit_binding,
                        **({"_verify_committed_pdf": committed["artifact_id"]} if committed.get("artifact_id")
                           else {"_verify_committed_compose": True})}
            upgrade_selection = bool(requested_mode == "tailored" and existing_revision and existing_revision["mode"] == "tailored"
                                     and not existing_revision.get("achievement_selection"))
            compatible = bool(not upgrade_selection and existing_revision and existing_revision["mode"] == requested_mode
                              and documents[-1]["composition_freshness"]["current"])
            if documents and not request["force"] and compatible:
                existing = documents[-1]
                if not request.get("prepare_search_drafts") and existing.get("accepted_revision_id") == existing["current_revision"]:
                    return {"skip": "resume_already_accepted", "resume_id": existing["resume_id"]}
                return {"reuse_resume_id": existing["resume_id"], "expected_version": existing["version"],
                        "revision_id": existing["current_revision"], **({"_draft_fit_binding": fit_binding} if fit_binding else {})}
            if not upgrade_selection and existing_revision and request.get("_shared_delivery") and existing_revision["mode"] == requested_mode:
                reasons = set(documents[-1]["composition_freshness"].get("stale_reasons", []))
                if reasons and reasons <= {"template_changed", "renderer_changed"}:
                    return {"refresh_presentation": documents[-1]["resume_id"], "expected_version": documents[-1]["version"],
                            "_draft_fit_binding": fit_binding}
            if documents and not upgrade_selection and (request.get("prepare_search_drafts") or fit_binding and existing_revision and existing_revision.get("edit_draft")):
                raise AppError("search_resume_not_current", "Review the existing resume before preparing it again.", 409)
            early = fixed_wording and "wording" not in prior
            args = {"job_id": job_id, **self.resumes.preparation_profile_pin(early_wording=early), "mode": request["resume_mode"]}
            if fit_binding:
                args["_draft_fit_binding"] = fit_binding
            if early:
                args["_fixed_fit_revision"] = gate["expected_score_revision"]
            if documents:
                args.update(resume_id=documents[-1]["resume_id"], expected_version=documents[-1]["version"])
            return args
        composed = prior.get("compose", {})
        if composed.get("status") == "skipped":
            return {"skip": "no_new_resume"}
        previous = composed.get("result") or {}
        if not previous.get("resume_id"):
            return {"skip": "no_new_resume"}
        if stage == "review":
            # Frozen inputs still let a previously started review settle on recovery.
            return {"skip": "baseline_copy" if previous.get("mode") == "baseline_copy" else "review_not_requested"}
        state = self.resumes.get(previous["resume_id"])
        if state["current_revision"] != previous.get("revision_id"):
            raise ConflictError("The resume changed before the next preparation step.")
        reviewed = prior.get("review", {}).get("result") or {}
        expected_version = reviewed.get("version", previous.get("version"))
        if state["version"] != expected_version:
            raise ConflictError("The resume version changed before the next preparation step.")
        revision = next(item for item in state["revisions"] if item["revision_id"] == state["current_revision"])
        fit_binding = self._draft_fit_binding(job_id, request, prior) if request.get("prepare_search_drafts") or saved_draft else None
        if revision.get("renders"):
            artifact_id = previous.get("artifact_id", revision["renders"][-1]["artifact_id"])
            if fit_binding:
                self.shared.verify_render(job_id, state["resume_id"], revision["revision_id"], artifact_id, fit_binding)
            result = {"skip": "resume_already_rendered", "resume_id": state["resume_id"]}
            if request.get("prepare_search_drafts"):
                result.update(revision_id=revision["revision_id"], artifact_id=artifact_id)
            return result
        return {"resume_id": state["resume_id"], "expected_version": state["version"],
                **({"_draft_fit_binding": fit_binding} if fit_binding else {})}


    async def _execute_stage(self, context, job_id, stage, inputs, request, *, supplemental_wording=None, original_draft_inputs=None):
        inputs = dict(inputs)
        op = inputs.pop("_operation_id", _operation(context.run_id, job_id, stage))
        def cancelled():
            return self._work_cancelled(context)
        if stage == "enrich":
            auto_retry = request.get("_durable_posting_retry", False)
            if inputs.pop("_defer_source_rate_limit", False) and not auto_retry:
                raise AppError("posting_check_deferred_source_rate_limited",
                               "LinkedIn throttled this search. Check the saved posting manually later.", 409)
            retry_at = observed_at = None
            if capture := request.get("_chrome_posting_capture"):
                binding = request["_acquired_posting"]
                def guard(connection):
                    if not self.chrome_assessment_target(connection, request["_assessment_action_id"], binding,
                                                         request["_chrome_observed_at"], time.time(), allow_running=True,
                                                         open_page=capture.get("captureMode") == "existing_page"):
                        raise ConflictError("The Chrome capture no longer owns the saved posting assessment.")

                value = await self.jobs.refresh(job_id, **inputs, expected_source_hash=binding["source_hash"],
                                                receipt_key=op, cancelled=cancelled, guard=guard, chrome_capture=capture)
                return {"revision": value["revision"]}
            if request.get("_acquisition_run_id") or request.get("search_retry"):
                posting = self.jobs.snapshot(job_id)
                if posting["source_id"] == "jobstreaming:linkedin":
                    if request.get("_acquired_posting") is not None:
                        inputs["expected_source_hash"] = request["_acquired_posting"]["source_hash"]

                    async def reserve():
                        try:
                            await self.discovery.reserve_linkedin_detail(cancelled)
                        except AppError as error:
                            if auto_retry and error.code == "posting_check_deferred_source_rate_limited":
                                raise PostingCooldown(error.details["retryAtEpochSeconds"]) from None
                            raise

                    inputs["before_acquire"] = reserve
                    if search := request.get("_acquisition_run_id"):
                        def observe(response):
                            nonlocal retry_at, observed_at
                            retry_at = self.discovery.observe_posting_response(search, job_id, inputs["expected_revision"], response,
                                retry_owner=request.get("_retry_posting_owner"))
                            if retry_at is not None and response.status == 429:
                                observed_at = response.received.timestamp()
                            return retry_at if auto_retry else None

                        inputs["observe_navigation"] = observe
            try:
                value = await self.jobs.refresh(job_id, **inputs, receipt_key=op, cancelled=cancelled)
            except AppError as error:
                capture_failure = (error.details or {}).get("captureFailure", {})
                if (auto_retry and retry_at and error.code == "posting_fetch_blocked"
                        and capture_failure.get("reason_code") == "rate_limited"):
                    raise PostingCooldown(retry_at, observed_at) from None
                raise
            return {"revision": value["revision"]}
        if stage == "role_analysis":
            value = await self.jobs.analyze(job_id, **inputs, operation_id=op, cancelled=cancelled)
            return {"revision": value["revision"], "postingRevision": value["posting_revision"]}
        if stage == "requirements":
            if cancelled():
                raise asyncio.CancelledError()
            if "reuse_revision" in inputs:
                value = self.requirements.get_job_requirements(job_id)
                self.requirements.assert_current(value)
                if value["revision"] != inputs["reuse_revision"] or value["posting_hash"] != inputs["posting_hash"]:
                    raise ConflictError("The saved posting requirements changed during preparation.")
            else:
                catalog_prompt_version = (self.requirements.admitted_catalog_prompt(op)
                                          or request.get("refresh_catalog_prompt_version"))
                value = await self.requirements.refresh(job_id, **inputs, operation_id=op,
                                                       catalog_prompt_version=catalog_prompt_version,
                                                       cancelled=cancelled, heartbeat=context.heartbeat)
            if value.get("stale"):
                raise ConflictError("The accepted requirement snapshot is stale.")
            return {"revision": value["revision"], "postingRevision": value["posting_revision"],
                    "postingHash": value["posting_hash"], "status": value.get("status", "complete")}
        if stage == "requirements_extract":
            inputs.pop("force", None)
            return await self.requirements.prepare_cohort_job(job_id, **inputs, operation_id=op,
                                                              cancelled=cancelled, heartbeat=context.heartbeat)
        if stage == "fit":
            inputs.pop("_requirements_binding", None)
            cohort_operation = inputs.pop("_cohort_operation_id", None)
            # A retained step keeps the response schema of its original paid call.
            restrict_achievement_ids = inputs.pop("_restrict_achievement_ids", False)
            restrict_citation_ids = inputs.pop("_restrict_citation_ids", False)
            use_citation_indices = inputs.pop("_use_citation_indices", False)
            use_requirement_indices = inputs.pop("_use_requirement_indices", False)
            inputs.pop("_fixed_wording_first", None)
            if "reuse_score_revision" in inputs:
                value = self.fit.get_job_fit(job_id, include_coverage=False)
                if (not value["requirements_current"] or not value["qualifications_current"]
                        or value["score"]["revision"] != inputs["reuse_score_revision"]):
                    raise ConflictError("The saved Fit changed during preparation.")
            elif cohort_operation:
                value = await self.fit.assess_cohort_job(job_id, cohort_operation_id=cohort_operation,
                    expected_revision=inputs["expected_revision"], operation_id=op, cancelled=cancelled)
            else:
                value = await self.fit.assess_job(job_id, **inputs, operation_id=op, cancelled=cancelled,
                                                  restrict_achievement_ids=restrict_achievement_ids,
                                                  restrict_citation_ids=restrict_citation_ids,
                                                  use_citation_indices=use_citation_indices, use_requirement_indices=use_requirement_indices)
            summary = {"revision": value["score"]["revision"], "score": value["score"]["score"],
                       "coverageFailureCode": value.get("coverage_failure_code")}
            if count := value["score"]["summary"].get("undetermined_count"):
                summary["undeterminedCount"] = count
            if value.get("coverage_failure_code") and request["resume_mode"] != "baseline":
                self.checkpoints.finish_step(context.run_id, job_id, stage, "failed", result=summary,
                                  error_code=value["coverage_failure_code"])
                raise AppError("coverage_preparation_failed", "Person fit was recorded; wording coverage needs attention.", 409)
            return summary
        if stage == "wording":
            # Earlier in-flight checkpoints keep their original receipt owner.
            owner = op if inputs.pop("_grouped_model_owners", False) else None
            draft = inputs.pop("_fixed_draft", None)
            coverage = await self.fit.prepare_job_wording(job_id, **inputs, cancelled=cancelled, model_owner=owner,
                defer_unadmitted=supplemental_wording is not None,
                resume_rechecked=bool(supplemental_wording and supplemental_wording.get("resumeRechecked")))
            if draft:
                await asyncio.to_thread(self.resumes.settle_fixed_wording_coverage, **draft,
                                        checked_fixed_job=coverage.get("checked_fixed_job", False))
            return {"assessedRelations": coverage["assessed_relations"], "reusedRelations": coverage["reused_relations"],
                    "pendingProposalIds": sorted(row["proposal_id"] for row in coverage["proposals"] if row["status"] == "pending"),
                    **({"preparedProposalIds": sorted(row["proposal_id"] for row in coverage["proposals"] if row.get("variant_id"))}
                       if inputs.get("fixed_job_plan") is not None else {}),
                    "wordingFailures": [{"proposalId": row["proposal_id"], "status": row["status"],
                                         "code": row.get("failure_code")} for row in coverage["wording_failures"]]}
        recovered = None
        if original_draft_inputs is not None:
            recovered = self.resumes.recover_search_draft_operation(stage, original_draft_inputs, job_id,
                                                                    _draft_fit_binding=inputs["_draft_fit_binding"])
        if stage == "compose":
            refreshed_presentation = "refresh_presentation" in inputs
            if recovered is not None:
                value = recovered
            elif "refresh_presentation" in inputs:
                resume_id = inputs.pop("refresh_presentation")
                value = await asyncio.to_thread(self.resumes.refresh_presentation_for_search, resume_id,
                                                **inputs, operation_id=op, cancelled=cancelled)
            elif "reuse_resume_id" in inputs:
                if binding := inputs.get("_draft_fit_binding"):
                    self.jobs.assert_assessment_source(job_id, vacancy_id=binding["vacancy_id"],
                        posting_revision=binding["posting_revision"], posting_hash=binding["posting_hash"])
                value = self.resumes.get(inputs["reuse_resume_id"])
                if value["version"] != inputs["expected_version"] or value["current_revision"] != inputs["revision_id"]:
                    raise ConflictError("The existing resume changed before preparation.")
                if artifact := inputs.get("_verify_committed_pdf"):
                    self.shared.verify_render(job_id, value["resume_id"], value["current_revision"], artifact, binding)
                elif inputs.get("_verify_committed_compose"):
                    self.resumes.assert_search_composition_current(job_id, value["resume_id"], value["current_revision"], binding)
                elif not value["composition_freshness"]["current"]:
                    raise ConflictError("The existing resume uses changed source inputs.")
            else:
                value = await asyncio.to_thread(self.resumes.compose, **inputs, operation_id=op, cancelled=cancelled)
            revision = next(item for item in value["revisions"] if item["revision_id"] == value["current_revision"])
            artifact_id = revision["renders"][-1]["artifact_id"] if refreshed_presentation else inputs.get("_verify_committed_pdf")
            return {"resume_id": value["resume_id"], "version": value["version"], "revision_id": value["current_revision"],
                    "mode": revision["mode"],
                    **({"artifact_id": artifact_id} if artifact_id else {}),
                    **({"fixedWording": True} if revision.get("fixed_wording_coverage") and revision["mechanical"]["status"] == "valid" else {})}
        if stage == "review":
            value = await self.resumes.review(**inputs, operation_id=op)
            revision = next(item for item in value["revisions"] if item["revision_id"] == value["current_revision"])
            if revision["review"]["status"] == "running":
                raise AppError("resume_review_in_progress", "Wait for the existing resume review to finish.", 409)
            return {"resume_id": value["resume_id"], "version": value["version"], "review_status": revision["review"]["status"]}
        value = recovered if recovered is not None else await asyncio.to_thread(self.resumes.render, **inputs, operation_id=op, cancelled=cancelled)
        revision = next(item for item in value["revisions"] if item["revision_id"] == value["current_revision"])
        attempt = revision["render_attempts"][-1]
        if attempt["status"] != "rendered":
            raise AppError(attempt.get("failure_code", "resume_render_failed"), "Resume rendering failed.", 422)
        result = {"resume_id": value["resume_id"], "version": value["version"], "artifact_id": attempt["artifact_id"]}
        if request.get("prepare_search_drafts"):
            result["revision_id"] = value["current_revision"]
        return result


    def _prepare_search_fit(self, context, targets, request, *, shared=False):
        """Pin the complete cohort after all requirement-producing work settles.

        Another cohort member may have consolidated an earlier snapshot. Only
        this run's accepted normalization operations can advance that checkpoint;
        unrelated changes still require a separately admitted action.
        """
        prior = {job_id: {stage: self.checkpoints.step(context.run_id, job_id, stage)
                          for stage in STAGES["search"]} for job_id in targets}
        cohort_operation = self._cohort_qualification_operation(context, targets) if shared else None
        operations = {_operation(context.run_id, job_id, "requirements") for job_id in targets
                      if (prior[job_id]["requirements"] or {}).get("status") == "succeeded"}
        normalization = self.checkpoints.step(context.run_id, "", "requirements_normalize")
        if normalization and normalization["status"] == "succeeded":
            result = normalization["result"] or {}
            operations.update(value for value in (result.get("operation_id"), result.get("reconciliation_id")) if value)
        for job_id, steps in prior.items():
            if self._work_cancelled(context):
                raise asyncio.CancelledError()
            if steps["fit"] or any((steps[stage] or {}).get("status") not in TERMINAL_STEPS
                                   for stage in STAGES["search"][:-1]):
                continue
            try:
                current = self.requirements.get_job_requirements(job_id)
                produced = steps["requirements"]["result"]
                if (current["posting_revision"] != produced["postingRevision"]
                        or produced.get("postingHash", current["posting_hash"]) != current["posting_hash"]):
                    raise ConflictError("The posting changed before cohort fit assessment.")
                if (current["revision"] != produced["revision"] and (shared
                        or current.get("normalization_provenance", {}).get("reconciliation_id") not in operations)):
                    raise ConflictError("Requirements changed outside the admitted search cohort.")
                self.requirements.assert_current(current)
                final_steps = {**steps, "requirements": {**steps["requirements"], "result": {
                    **produced, "revision": current["revision"], "status": current.get("status", "complete")}}}
                inputs = self._inputs(job_id, "fit", request, final_steps)
                inputs["_requirements_binding"] = {key: current[key] for key in ("revision", "posting_revision", "posting_hash")}
                inputs["_operation_id"] = _operation(context.run_id, job_id, "fit")
                if cohort_operation:
                    inputs["_cohort_operation_id"] = cohort_operation
                self.checkpoints.prepare_step(context.run_id, job_id, "fit", inputs)
            except Exception as error:
                self.checkpoints.finish_step(context.run_id, job_id, "fit", "failed", error_code=_error_code(error))

    def _assert_search_binding(self, job_id, inputs, connection=None, *, check_requirements_revision=True):
        binding = inputs.get("_requirements_binding")
        if binding is not None:
            current = self.requirements.get_job_requirements(job_id, connection=connection)
            if any(current[key] != value for key, value in binding.items()
                   if check_requirements_revision or key != "revision"):
                raise ConflictError("Requirements changed after the search cohort was prepared.")
            self.requirements.assert_current(current, connection=connection)

    def _verify_search_results(self, context, targets, connection=None, *, prepare_drafts=False, prepare_wording=False):
        """Check completed Fit, wording and draft artifacts against their current owners."""
        failed = False
        request = self.checkpoints.request(context.run_id, connection=connection) if prepare_drafts else None
        for job_id in targets:
            if context.cancelled() or self._user_cancelled(context, connection=connection):
                raise asyncio.CancelledError()
            if prepare_wording:
                wording = self.checkpoints.step(context.run_id, job_id, "wording", connection=connection)
                if not wording or wording["status"] not in TERMINAL_STEPS:
                    failed = True
            step = self.checkpoints.step(context.run_id, job_id, "fit", connection=connection)
            if step and step["status"] == "skipped" and (step.get("result") or {}).get("skip") == "off_target_role":
                try:
                    self.search_roles.verify_skip(job_id, step["result"], connection)
                except AppError as error:
                    self.checkpoints.finish_step(context.run_id, job_id, "fit", "failed", result=step["result"],
                                                 error_code=error.code, connection=connection)
                    failed = True
                continue
            if prepare_drafts:
                render = self.checkpoints.step(context.run_id, job_id, "render", connection=connection)
                if not render or render["status"] not in {"succeeded", "skipped"}:
                    failed = True
                elif self._ready_search_render(render):
                    try:
                        result = render["result"]
                        prior = {"fit": step, "requirements": self.checkpoints.step(context.run_id, job_id, "requirements", connection=connection)}
                        self.resumes.assert_draft_reusable(job_id, result["resume_id"], result["revision_id"], result["artifact_id"],
                                                           _draft_fit_binding=self._draft_fit_binding(job_id, request, prior), connection=connection)
                    except (AppError, ResumeError, KeyError):
                        self.checkpoints.finish_step(context.run_id, job_id, "render", "failed", result=render["result"],
                                                     error_code="search_resume_not_current", connection=connection)
                        failed = True
            if not step or step["status"] not in {"succeeded", "skipped"}:
                if connection is not None:
                    failed = True
                continue
            try:
                inputs = step["input"] or {}
                if connection is not None and not inputs.get("_requirements_binding"):
                    raise ConflictError("The completed result has no frozen Requirements binding.")
                # Current Fit owns the compatibility of accepted scores with
                # the latest catalog. Skips have no score to verify.
                self._assert_search_binding(job_id, inputs, connection=connection,
                                            check_requirements_revision=step["status"] == "skipped")
                if step["status"] == "skipped":
                    continue
                current = self.fit.get_job_fit(job_id, connection=connection, include_coverage=False)
                if not current["current"] or not current["score"] or current["score"]["revision"] != step["result"]["revision"]:
                    raise AppError("search_fit_not_current", "The saved fit changed before search completion. Review its current inputs.", 409)
            except Exception as error:
                self.checkpoints.finish_step(context.run_id, job_id, "fit", "failed",
                                             result=step["result"], error_code=_error_code(error), connection=connection)
                failed = True
        if connection is not None and (context.cancelled() or self._user_cancelled(context, connection=connection)):
            raise asyncio.CancelledError()
        return failed

    async def _cohort_step(self, context, job_id, stage, prepare, execute):
        """Execute one pinned phase; terminal refusals never become retries."""
        step = self.checkpoints.step(context.run_id, job_id, stage)
        if step and step["status"] in TERMINAL_STEPS:
            return True
        if step and step["status"] in {"failed", "blocked", "cancelled"}:
            return False
        if self._work_cancelled(context):
            raise asyncio.CancelledError()
        try:
            inputs = step["input"] if step and step["input"] is not None else prepare()
            self._assert_search_binding(job_id, inputs)
            if inputs.get("skip"):
                self.checkpoints.finish_step(context.run_id, job_id, stage, "skipped", result=inputs)
                return True
            inputs.setdefault("_operation_id", _operation(context.run_id, job_id, stage))
            inputs = self.checkpoints.start_step(context.run_id, job_id, stage, inputs)
            context.heartbeat({"jobId": job_id or None, "stage": stage})
            with self._capacity_wait(context, job_id, stage):
                result = await execute(inputs)
            if self._work_cancelled(context):
                raise asyncio.CancelledError()
            self.checkpoints.finish_step(context.run_id, job_id, stage, "succeeded", result=result)
            return True
        except asyncio.CancelledError:
            if self._user_cancelled(context):
                self.checkpoints.finish_step(context.run_id, job_id, stage, "cancelled", error_code="action_cancelled")
            raise
        except Exception as error:
            if self._work_cancelled(context):
                if self._user_cancelled(context):
                    self.checkpoints.finish_step(context.run_id, job_id, stage, "cancelled", error_code="action_cancelled")
                raise asyncio.CancelledError() from None
            self.checkpoints.finish_step(context.run_id, job_id, stage, "failed", error_code=_error_code(error))
            return False

    def _cohort_block(self, context, job_id, stages, *, code="upstream_stage_failed", status="blocked"):
        for stage in stages:
            prior = self.checkpoints.step(context.run_id, job_id, stage)
            if not prior or prior["status"] in {"pending", "running"}:
                self.checkpoints.finish_step(context.run_id, job_id, stage, status, error_code=code)

    async def _cohort_producer(self, context, job_id, stage, request):
        prior = {name: self.checkpoints.step(context.run_id, job_id, name) for name in COHORT_PRODUCERS}
        prerequisites = COHORT_PRODUCERS[:COHORT_PRODUCERS.index(stage)]
        if any((prior[name] or {}).get("status") not in TERMINAL_STEPS for name in prerequisites):
            self._cohort_block(context, job_id, [stage])
            return False
        return await self._cohort_step(context, job_id, stage,
            lambda: self._inputs(job_id, "requirements" if stage == "requirements_extract" else stage,
                                 request, {name: value for name, value in prior.items() if value}),
            lambda inputs: self._execute_stage(context, job_id, stage, inputs, request))

    async def _cohort_producers(self, context, targets, request, claimed):
        def claim(job_id):
            if self._work_cancelled(context):
                raise asyncio.CancelledError()
            try:
                self.checkpoints.claim_job(context.run_id, job_id, self._owner_reclaimable)
                claimed.add(job_id)
                return True
            except Exception as error:
                unfinished = [stage for stage in (*COHORT_PRODUCERS, "requirements", "fit")
                              if (self.checkpoints.step(context.run_id, job_id, stage) or {}).get("status") not in TERMINAL_STEPS]
                if unfinished:
                    self._cohort_block(context, job_id, unfinished[:1], code=_error_code(error), status="failed")
                    self._cohort_block(context, job_id, unfinished[1:])
                return False

        if self._cohort_policy(request)["producer_mode"] == "serial" or self.settings().get("dailyBudgetUsd", 0) > 0:
            for job_id in targets:
                if claim(job_id):
                    for stage in COHORT_PRODUCERS:
                        await self._cohort_producer(context, job_id, stage, request)
            return
        # Exactly one worker owns each distinct model lane. Queue backpressure
        # bounds in-flight jobs independently of the admitted cohort size.
        analysis_queue, extraction_queue = asyncio.Queue(maxsize=1), asyncio.Queue(maxsize=1)

        async def enrich():
            for job_id in targets:
                if claim(job_id):
                    await self._cohort_producer(context, job_id, "enrich", request)
                    await analysis_queue.put(job_id)
            await analysis_queue.put(None)

        async def consume(queue, stage, following=None):
            while (job_id := await queue.get()) is not None:
                await self._cohort_producer(context, job_id, stage, request)
                if following is not None:
                    await following.put(job_id)
            if following is not None:
                await following.put(None)

        tasks = [asyncio.create_task(enrich()),
                 asyncio.create_task(consume(analysis_queue, "role_analysis", extraction_queue)),
                 asyncio.create_task(consume(extraction_queue, "requirements_extract"))]
        try:
            await asyncio.gather(*tasks)
        finally:
            for task in tasks:
                if not task.done():
                    task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)

    async def _cohort_normalize(self, context, targets, claimed, request):
        prepared = []
        for job_id in targets:
            accepted = self.checkpoints.step(context.run_id, job_id, "requirements")
            if accepted and accepted["status"] in TERMINAL_STEPS | {"failed", "blocked", "cancelled"}:
                continue
            extraction = self.checkpoints.step(context.run_id, job_id, "requirements_extract")
            if extraction and extraction["status"] == "succeeded":
                prepared.append(extraction["result"])
            else:
                self._cohort_block(context, job_id, ["requirements", "fit"])

        async def normalize(inputs):
            expected = {item["job_id"]: item for item in inputs["prepared"]}
            if not claimed.issuperset(expected):
                raise AppError("preparation_job_busy", "Another preparation owns a job in the frozen request.", 409)
            result = await self.requirements.finalize_cohort(inputs["prepared"], operation_id=inputs["_operation_id"],
                cancelled=lambda: self._work_cancelled(context), heartbeat=context.heartbeat,
                catalog_prompt_version=request.get("cohort_catalog_prompt_version"))
            jobs = result["jobs"]
            if (result["operation_id"] != inputs["_operation_id"] or len(jobs) != len(expected)
                    or {item["job_id"] for item in jobs} != set(expected)
                    or any(item[key] != expected[item["job_id"]][key] for item in jobs
                           for key in ("posting_revision", "posting_hash"))):
                raise AppError("requirements_cohort_result_invalid", "The normalized result does not cover its admitted cohort.", 409)
            return result

        succeeded = await self._cohort_step(context, "", "requirements_normalize",
            lambda: {"prepared": prepared} if prepared else {"skip": "no_pending_requirement_producers"}, normalize)
        phase = self.checkpoints.step(context.run_id, "", "requirements_normalize")
        if not succeeded:
            for item in (phase["input"] or {}).get("prepared", prepared):
                self._cohort_block(context, item["job_id"], ["requirements"],
                                   code=phase["errorCode"] or "requirements_cohort_failed", status="failed")
                self._cohort_block(context, item["job_id"], ["fit"])
            return
        if phase["status"] == "skipped":
            return
        # The saved phase inputs, rather than today's pending set, own replay
        # after a committed normalization and a lost projection acknowledgement.
        for item in phase["result"]["jobs"]:
            existing = self.checkpoints.step(context.run_id, item["job_id"], "requirements")
            if existing and existing["status"] in TERMINAL_STEPS | {"failed", "blocked", "cancelled"}:
                continue
            self.checkpoints.finish_step(context.run_id, item["job_id"], "requirements", "succeeded", result={
                "revision": item["revision"], "postingRevision": item["posting_revision"],
                "postingHash": item["posting_hash"], "status": item["status"]})

    def _cohort_qualification_operation(self, context, targets):
        phase = self.checkpoints.step(context.run_id, "", "fit_qualify")
        identities = {(phase["input"] or {}).get("_operation_id")} if phase else set()
        for job_id in targets:
            step = self.checkpoints.step(context.run_id, job_id, "fit")
            if step:
                identities.add((step["input"] or {}).get("_cohort_operation_id"))
        identities.discard(None)
        if len(identities) > 1:
            raise ConflictError("The cohort qualification belongs to inconsistent admitted operations.")
        return next(iter(identities), _operation(context.run_id, "", "fit_qualify"))

    async def _cohort_qualify(self, context, targets, claimed):
        operation_id = self._cohort_qualification_operation(context, targets)
        job_ids, expected_requirements, expected_score_revisions = [], {}, {}
        for job_id in targets:
            step = self.checkpoints.step(context.run_id, job_id, "fit")
            if step and step["status"] in {"pending", "running"} and not (step["input"] or {}).get("skip"):
                if (step["input"] or {}).get("_cohort_operation_id") == operation_id:
                    job_ids.append(job_id)
                    expected_requirements[job_id] = step["input"]["_requirements_binding"]
                    expected_score_revisions[job_id] = step["input"]["expected_revision"]

        async def qualify(inputs):
            if not claimed.issuperset(inputs["job_ids"]):
                raise AppError("preparation_job_busy", "Another preparation owns a job in the frozen request.", 409)
            for job_id in inputs["job_ids"]:
                pin = self.checkpoints.step(context.run_id, job_id, "fit")["input"]
                if (pin["_cohort_operation_id"] != inputs["_operation_id"]
                        or pin["_requirements_binding"] != inputs["expected_requirements"][job_id]
                        or pin["expected_revision"] != inputs["expected_score_revisions"][job_id]):
                    raise ConflictError("The cohort qualification does not match its frozen score inputs.")
                self._assert_search_binding(job_id, pin)
            return await self.fit.qualify_cohort(inputs["job_ids"], expected_requirements=inputs["expected_requirements"],
                expected_score_revisions=inputs["expected_score_revisions"],
                operation_id=inputs["_operation_id"],
                cancelled=lambda: self._work_cancelled(context), heartbeat=context.heartbeat)

        succeeded = await self._cohort_step(context, "", "fit_qualify",
            lambda: {"job_ids": job_ids, "expected_requirements": expected_requirements,
                     "expected_score_revisions": expected_score_revisions, "_operation_id": operation_id}
            if job_ids else {"skip": "no_pending_cohort_qualifications"}, qualify)
        if not succeeded:
            phase = self.checkpoints.step(context.run_id, "", "fit_qualify")
            for job_id in (phase["input"] or {}).get("job_ids", job_ids):
                self._cohort_block(context, job_id, ["fit"], code=phase["errorCode"] or "fit_cohort_failed", status="failed")

    async def _run_cohort(self, context, targets, request, failed):
        claimed = set()
        abandoned = False
        try:
            await self._cohort_producers(context, targets, request, claimed)
            await self._cohort_normalize(context, targets, claimed, request)
            self._prepare_search_fit(context, targets, request, shared=True)
            await self._cohort_qualify(context, targets, claimed)
            for job_id in targets:
                step = self.checkpoints.step(context.run_id, job_id, "fit")
                if step is None:
                    self._cohort_block(context, job_id, ["fit"])
                    continue
                await self._cohort_step(context, job_id, "fit", lambda: step["input"],
                    lambda inputs: self._execute_stage(context, job_id, "fit", inputs, request))
            failed = failed or any(step["status"] in {"failed", "blocked", "cancelled"}
                                   for step in self.checkpoints.get_run(context.run_id)["steps"])
            return self.checkpoints.settle_search(context.run_id, failed,
                lambda connection: self._verify_search_results(context, targets, connection=connection))
        except asyncio.CancelledError:
            abandoned = not self._user_cancelled(context)
            raise
        finally:
            if not abandoned:
                for job_id in claimed:
                    self.checkpoints.release_job(context.run_id, job_id)


    def _current_fixed_draft(self, job_id, score_revision):
        for resume in reversed(self.resumes.list(job_id)):
            if not resume["composition_freshness"]["current"]:
                continue
            revision = next(row for row in resume["revisions"] if row["revision_id"] == resume["current_revision"])
            fixed = revision.get("fixed_wording_coverage") or {}
            if (fixed.get("job_id") == job_id and fixed.get("fit_revision") == score_revision
                    and revision["mechanical"]["status"] == "valid" and revision["renders"]):
                return {"resume_id": resume["resume_id"], "revision_id": revision["revision_id"]}
        return None

    def _job_stage_order(self, run_id, job_id, stages):
        if "fit" not in stages or "compose" not in stages:
            yield from stages
            return
        offset = stages.index("fit") + 1
        yield from stages[:offset]
        following = stages[offset:]
        fit = self.checkpoints.step(run_id, job_id, "fit") or {}
        if not (fit.get("input") or {}).get("_fixed_wording_first"):
            yield from following
            return
        compose = self.checkpoints.step(run_id, job_id, "compose") or {}
        if (compose.get("result") or {}).get("wordingFirst"):
            yield from following
            return
        started_fixed = ((compose.get("input") or {}).get("_fixed_fit_revision") is not None
                         or (compose.get("result") or {}).get("fixedWording"))
        fit_revision = (fit.get("result") or {}).get("revision")
        if started_fixed or (fit_revision is not None and not self.checkpoints.step(run_id, job_id, "wording")
                             and self.resumes.can_compose_before_wording_coverage(job_id, fit_revision)):
            yield "compose"
            compose = self.checkpoints.step(run_id, job_id, "compose") or {}
            if (compose.get("result") or {}).get("wordingFirst"):
                yield from following
                return
            yield from (stage for stage in following if stage not in {"compose", "wording"})
            yield "wording"
        else:
            yield from following

    async def _finish_fixed_wording_failure(self, previous, code, *, draft=None):
        if draft is None:
            composed = (previous.get("compose") or {}).get("result") or {}
            if not composed.get("fixedWording"):
                return
            draft = {key: composed[key] for key in ("resume_id", "revision_id")}
        await asyncio.to_thread(self.resumes.settle_fixed_wording_coverage, **draft, failure_code=code)

    def _yield_supplemental_wording(self, run_id, job_id, step, inputs, previous):
        clock = time.time()
        if step is None:
            draft = inputs.get("_fixed_draft")
            render = previous.get("render")
            if not (draft and render and self._ready_search_render(render)):
                return
            artifact = render["result"] or {}
            if (not artifact.get("artifact_id") or any(artifact.get(key) != value for key, value in draft.items())
                    or self._current_fixed_draft(job_id, inputs["expected_score_revision"]) != draft):
                return
            self.checkpoints.prepare_step(run_id, job_id, "wording", inputs, result={"supplementalAfterRender": True})
            # Resume on the original child, using the bounded supplemental permit.
            raise SupplementalWordingWait(clock)
        if (step["status"] == "pending" and (step["result"] or {}).get("supplementalAfterRender")
                and self.checkpoints.has_runnable_search_fit()):
            # A new handoff can arrive while the ready supplemental step is
            # acquiring its shared permits. Return them before retrying.
            raise SupplementalWordingWait(clock + 2)

    def _repin_initial_compose(self, run_id, job_id, inputs, stored_inputs):
        # A committed effect, a document edit or a saved-file reuse keeps its original operation.
        if not inputs or inputs.get("expected_profile_revision") is None or inputs.get("resume_id"):
            return False
        binding = inputs.get("_draft_fit_binding")
        if not binding:
            return False
        latest = self.resumes.preparation_profile_pin()
        if (latest["expected_profile_revision"] <= inputs["expected_profile_revision"]
                or latest["_expected_profile_inputs"] == inputs.get("_expected_profile_inputs")):
            return False
        # Retain this Search operation's paid-call identity across source changes.
        previous = stored_inputs or inputs
        def committed(conn):
            return self.resumes.committed_search_draft({"input": previous}, None, binding, conn) is not None
        return self.checkpoints.repin_initial_compose(run_id, job_id, previous, committed=committed)

    async def _run_job(self, context, job_id, request, *, stages=None):
        stages = STAGES[request["recipe"]] if stages is None else stages
        try:
            self.checkpoints.claim_job(context.run_id, job_id, self._owner_reclaimable)
        except Exception as error:
            if request.get("_shared_delivery") and getattr(error, "code", None) == "preparation_job_busy":
                raise
            if request.get("_durable_posting_retry"):
                wording = self.checkpoints.step(context.run_id, job_id, "wording")
                if (wording and wording["status"] in {"pending", "running"}
                        and (wording["result"] or {}).get("supplementalAfterRender")):
                    # The action finalizer owns both the pinned PDF and stage.
                    # Keep its pending authority until the terminal transaction.
                    raise
            unfinished = [stage for stage in stages if (self.checkpoints.step(context.run_id, job_id, stage) or {}).get("status") not in TERMINAL_STEPS]
            for index, stage in enumerate(unfinished):
                self.checkpoints.finish_step(context.run_id, job_id, stage, "failed" if index == 0 else "blocked",
                                  error_code=_error_code(error) if index == 0 else "upstream_stage_failed")
            return True
        abandoned = False
        previous = ({stage: self.checkpoints.step(context.run_id, job_id, stage) for stage in ("requirements", "fit")}
                    if request.get("_shared_delivery") else {})
        blocked = False
        try:
            for stage in self._job_stage_order(context.run_id, job_id, stages):
                if self._work_cancelled(context):
                    raise asyncio.CancelledError()
                step = self.checkpoints.step(context.run_id, job_id, stage)
                if step and step["status"] in TERMINAL_STEPS:
                    previous[stage] = step
                    continue
                if step and step["status"] in {"failed", "blocked"}:
                    # An activity replay resumes interrupted work. A completed
                    # failure needs a new, explicitly admitted retry identity.
                    previous[stage] = step
                    blocked = True
                    continue
                if blocked:
                    if stage == "wording":
                        await self._finish_fixed_wording_failure(previous, "upstream_stage_failed")
                    self.checkpoints.finish_step(context.run_id, job_id, stage, "blocked", error_code="upstream_stage_failed")
                    continue
                inputs = original_draft_inputs = None
                try:
                    inputs = step["input"] if step and step["input"] is not None else self._inputs(job_id, stage, request, previous)
                    self._assert_search_binding(job_id, inputs)
                    if inputs.get("skip"):
                        if stage == "wording":
                            await self._finish_fixed_wording_failure(previous, inputs["skip"])
                        self.checkpoints.finish_step(context.run_id, job_id, stage, "skipped", result=inputs)
                    else:
                        operation_stage = stage
                        if request.get("_shared_delivery"):
                            effective_revision = (previous["fit"]["result"] or {}).get("revision")
                            operation_stage = f"{stage}:{effective_revision}"
                        # Only an initial composition proved to have no committed document can
                        # reopen the source decision. Its original payment owner survives replay.
                        stage_result = (step or {}).get("result") or {}
                        initial_operation = stage_result.get("initialComposeOperationId")
                        if initial_operation and {"resume_id", "reuse_resume_id", "refresh_presentation"}.intersection(inputs):
                            raise ConflictError("Another resume was prepared before this initial draft resumed.")
                        inputs.setdefault("_operation_id", initial_operation or _operation(context.run_id, job_id, operation_stage))
                        if stage == "wording" and request.get("_durable_posting_retry"):
                            self._yield_supplemental_wording(context.run_id, job_id, step, inputs, previous)
                        inputs = self.checkpoints.start_step(context.run_id, job_id, stage, inputs)
                        if request.get("prepare_search_drafts") and stage in {"compose", "render"}:
                            # Older in-flight searches may have pinned only the numeric decision. Recover the
                            # remaining provenance from this search's accepted stages, never today's source.
                            binding = self._draft_fit_binding(job_id, request, previous)
                            if any(binding.get(key) != value for key, value in (inputs.get("_draft_fit_binding") or {}).items()):
                                raise ConflictError("The checkpoint no longer matches the original draft inputs.")
                            if inputs.get("_draft_fit_binding") != binding:
                                original_draft_inputs = inputs
                                inputs = {**inputs, "_draft_fit_binding": binding}
                        context.heartbeat({"jobId": job_id, "stage": stage})
                        scoped = (request.get("_acquired_posting") is not None or request.get("search_retry")
                                  or request.get("_shared_delivery") and stage == "compose")
                        custody = (model_call_scope(_operation(context.run_id, job_id, stage),
                                                    allow_settled_replacement=bool(request.get("search_retry")))
                                   if scoped else nullcontext())
                        supplemental = stage_result if stage == "wording" and stage_result.get("supplementalAfterRender") else None
                        with custody, self._capacity_wait(context, job_id, stage):
                            result = await self._execute_stage(context, job_id, stage, inputs, request, supplemental_wording=supplemental,
                                                               original_draft_inputs=original_draft_inputs)
                        warning = (stage == "review" and result.get("review_status") not in {None, "pass", "not_applicable"}
                                   or stage == "wording" and result["wordingFailures"])
                        status = "warning" if warning else "succeeded"
                        self.checkpoints.finish_step(context.run_id, job_id, stage, status, result=result)
                    previous[stage] = self.checkpoints.step(context.run_id, job_id, stage)
                except UnadmittedWordingRefresh as wait:
                    if self._work_cancelled(context):
                        raise asyncio.CancelledError() from None
                    self.checkpoints.finish_step(context.run_id, job_id, stage, "pending", result={
                        "supplementalAfterRender": True, "resumeRechecked": wait.rechecked,
                    })
                    raise SupplementalWordingWait(time.time() + 2) from None
                except SupplementalWordingWait:
                    raise
                except PostingCooldown as wait:
                    if self._user_cancelled(context):
                        self.checkpoints.finish_step(context.run_id, job_id, stage, "cancelled", error_code="action_cancelled")
                        raise asyncio.CancelledError() from None
                    result = {"reason": "linkedin_rate_limited", "retryAtEpochSeconds": wait.retry_at}
                    prior = (step or {}).get("result") or {}
                    observed_at = wait.observed_at if wait.observed_at is not None else prior.get("chromeRetryObservedAt")
                    if observed_at is not None:
                        result["chromeRetryObservedAt"] = observed_at
                    self.checkpoints.finish_step(context.run_id, job_id, stage, "pending", result=result)
                    raise
                except asyncio.CancelledError:
                    if self._user_cancelled(context):
                        self.checkpoints.finish_step(context.run_id, job_id, stage, "cancelled", error_code="action_cancelled")
                    raise
                except Exception as error:
                    if self._user_cancelled(context):
                        self.checkpoints.finish_step(context.run_id, job_id, stage, "cancelled", error_code="action_cancelled")
                        raise asyncio.CancelledError() from None
                    code = _error_code(error)
                    if (stage == "compose" and code in {"profile_revision_conflict", "resume_selection_coverage_changed"}
                            and request.get("_shared_delivery")
                            and not request.get("_committed_draft")
                            and self._repin_initial_compose(context.run_id, job_id, inputs, original_draft_inputs)):
                        raise AppError("search_draft_profile_advanced", "Resume preparation will use the updated Profile.", 409) from None
                    if (stage == "compose" and code == "approved_wording_choices_changed"
                            and (inputs or {}).get("_fixed_fit_revision") is not None
                            and self.checkpoints.defer_early_compose(context.run_id, job_id, inputs)):
                        continue
                    if stage == "wording":
                        await self._finish_fixed_wording_failure(previous, code, draft=(inputs or {}).get("_fixed_draft"))
                    current = self.checkpoints.step(context.run_id, job_id, stage)
                    if stage == "compose" and code == "wording_choice_required" and self.wording_drafts.record(
                            context.run_id, job_id, inputs, previous, achievement_ids=(getattr(error, "details", None) or {}).get("achievement_ids")):
                        blocked = True
                        continue
                    if not current or current["status"] != "failed":
                        self.checkpoints.finish_step(context.run_id, job_id, stage, "failed", error_code=code)
                    blocked = True
            return blocked
        except asyncio.CancelledError:
            # Worker shutdown does not release ownership while the same durable
            # action may still be replayed. Explicit cancellation is terminal.
            abandoned = not self._user_cancelled(context)
            if not abandoned:
                previous["compose"] = previous.get("compose") or self.checkpoints.step(context.run_id, job_id, "compose")
                await self._finish_fixed_wording_failure(previous, "action_cancelled")
            raise
        finally:
            if not abandoned:
                self.checkpoints.release_job(context.run_id, job_id)


    async def run(self, context, raw, *, parent=None):
        # The action keeps the configured mode and threshold throughout replay.
        frozen = self.checkpoints.request(context.run_id)
        selection_limit = SEARCH_JOB_LIMIT if parent and frozen and (frozen.get("search_retry") or self._cohort_policy(frozen)) else 1000
        request = _validate(raw, selection_limit=selection_limit)
        request["contract_version"] = "requirements-v2"
        if frozen is not None:
            if frozen.get("contract_version") != request["contract_version"]:
                raise AppError("action_contract_changed", "Start a new preparation run for the revised matching contract. The earlier run remains in history.", 409)
            if any(frozen[k] != value for k, value in request.items()
                   if k != "min_fit_score" or value is not None):
                raise ConflictError("The preparation identity belongs to different input.")
            request = frozen
        else:
            settings = self.settings()
            if parent:
                parent_request = self.checkpoints.request(parent)
                if parent_request is None:
                    raise NotFoundError("The prior preparation run does not exist.")
                if parent_request.get("contract_version") != request["contract_version"]:
                    raise AppError("action_contract_changed", "Start a new preparation run for the revised matching contract. The earlier run remains in history.", 409)
                request["resume_mode"] = parent_request["resume_mode"]
                catalog_prompt_version = (self.requirements.admitted_catalog_prompt(context.run_id)
                                          or parent_request.get("refresh_catalog_prompt_version"))
            else:
                # An explicit task choice is already part of the durable action
                # payload admitted by Actions. Never replace it with a later
                # global preference while a queued action starts or replays.
                request["resume_mode"] = request.get("resume_mode", settings.get("resumeMode", "tailored"))
                catalog_prompt_version = self.requirements.admitted_catalog_prompt(context.run_id)
            if catalog_prompt_version is not None:
                request["refresh_catalog_prompt_version"] = catalog_prompt_version
            request["min_fit_score"] = request["min_fit_score"] or settings.get("minFitScore", 7)
        policy = self._cohort_policy(request)
        self.checkpoints.open_run(context.run_id, request, parent)
        if parent and request.get("search_retry"):
            request = {**request, "_acquisition_run_id": self._retry_acquisition(parent)}
        elif parent and not policy:
            # Successful work from the prior run is evidence, not permission to
            # repeat it. Each later stage still rechecks its current sources.
            self.checkpoints.inherit_retry_steps(context.run_id, parent, request["job_ids"])
        failed = False
        try:
            if policy and self._work_cancelled(context):
                raise asyncio.CancelledError()
            discovered = None
            if request["recipe"] in DISCOVERY_RECIPES:
                if self.discovery is None:
                    raise AppError("discovery_unavailable", "Enable Discovery before starting this recipe.", 409)
                prior = self.checkpoints.step(context.run_id, "", "discover")
                if prior and prior["status"] in TERMINAL_STEPS:
                    discovered = prior["result"]
                    failed = prior["status"] == "warning"
                else:
                    if policy and request.get("target_route"):
                        raise ConflictError("The original acquisition outcome is missing from the frozen search.")
                    inputs = self.checkpoints.start_step(context.run_id, "", "discover", request["discovery"])
                    discovery_id = context.run_id if request["recipe"] == "search" else _operation(context.run_id, "", "discover")
                    child = ActionContext(discovery_id, context.request_id,
                                          lambda: self._work_cancelled(context), context.heartbeat)
                    try:
                        result = await self.discovery.search(child, inputs)
                        if request["recipe"] == "search" and result.get("status") == "failed" and not result.get("newJobIds"):
                            raise AppError("discovery_sources_failed", "The selected sources did not complete.", 502)
                        discovered = result if request["recipe"] == "search" else {
                            "discoveryRunId": result.get("runId"), "newJobIds": result.get("newJobIds", []), "jobIds": result.get("jobIds", []),
                            "newJobs": result.get("newJobs", 0), "failureCount": len(result.get("failures", []))}
                        state = "warning" if result.get("failures") else "succeeded"
                        self.checkpoints.finish_step(context.run_id, "", "discover", state, result=discovered)
                        failed = state == "warning"
                    except Exception as error:
                        user_cancelled = self._user_cancelled(context)
                        if user_cancelled or (policy and context.cancelled()):
                            if user_cancelled:
                                self.checkpoints.finish_step(context.run_id, "", "discover", "cancelled", error_code="action_cancelled")
                            raise asyncio.CancelledError() from None
                        outcome = self.discovery.search_outcome(discovery_id) if (
                            request["recipe"] == "search" and getattr(error, "code", None) == "discovery_sources_failed"
                        ) else None
                        if outcome and outcome["status"] == "failed" and outcome.get("newJobIds"):
                            # Failed acquisition can still have committed jobs.
                            # Preserve its canonical failure and assess only that
                            # retained cohort, without another provider attempt.
                            discovered = outcome
                            self.checkpoints.finish_step(context.run_id, "", "discover", "warning", result=outcome,
                                                         error_code=_error_code(error))
                            failed = True
                        else:
                            self.checkpoints.finish_step(context.run_id, "", "discover", "failed", error_code=_error_code(error))
                            raise
            targets, route = self._target_ids(context.run_id, request, discovered)
            if request["recipe"] == "search" and discovered:
                # Use the settled acquisition on replay. A user-started retry
                # can perform a fresh posting check after the board recovers.
                linkedin_limited = any(
                    failure["code"] in {"discovery_provider_rate_limited", "rate_limited"}
                    and ("linkedin" in failure.get("boards", ()) or failure.get("sourceId") == "jobstreaming:linkedin")
                    for failure in discovered.get("failures", ())
                )
                request = {
                    **request, "_acquisition_run_id": discovered.get("runId"),
                    "_defer_linkedin_enrichment": linkedin_limited and parent is None,
                }
            if policy and route == "cohort":
                failed = await self._run_cohort(context, targets, request, failed)
            else:
                if policy and route != "per_job":
                    raise ConflictError("The frozen search preparation route is missing or unsupported.")
                if request["recipe"] == "search":
                    # Consolidation can replace another cohort member's demand.
                    # Settle every producer before any Fit, then freeze final pins.
                    for job_id in targets:
                        if await self._run_job(context, job_id, request, stages=STAGES["search"][:-1]):
                            failed = True
                    self._prepare_search_fit(context, targets, request)
                stages = self._search_job_stages(request) if request.get("prepare_search_drafts") else None
                for job_id in targets:
                    if await self._run_job(context, job_id, request, stages=stages):
                        failed = True
                if request["recipe"] == "search" and self._verify_search_results(context, targets):
                    failed = True
                self.checkpoints.set_status(context.run_id, "partial" if failed else "succeeded")
            if failed:
                raise AppError("preparation_partial", "Some preparation steps need attention. Inspect the run for each outcome.", 409)
            return self.get_run(context.run_id)
        except asyncio.CancelledError:
            if self._user_cancelled(context):
                self.checkpoints.set_status(context.run_id, "cancelled")
            raise
        except Exception:
            run = self.get_run(context.run_id)
            if run["status"] == "running":
                self.checkpoints.set_status(context.run_id, "failed")
            raise


    def _dispatch_discovered(self, search_id, posting, connection):
        if self.action_admitter is None:
            raise AppError("assessment_dispatch_unavailable", "The assessment queue is unavailable.", 503)
        if self.run_reader(search_id, connection=connection)["cancellationRequested"]:
            raise AppError("action_cancelled", "The search was stopped.", 409)
        request = self.checkpoints.request(search_id, connection=connection)
        if request.get("shared_assessment"):
            if self.discovery is not None:
                queued = self.search_roles.enqueue(search_id, posting, request, connection)
                if queued is not None:
                    return queued
            return self.shared.subscribe(search_id, posting, connection)
        payload = {"search_id": search_id, "job_id": posting["job_id"], "posting_revision": posting["revision"],
                   "source_hash": posting["source_hash"]}
        receipt = self.action_admitter("preparation.assess_discovered", payload, connection=connection,
                                      idempotency_key=_operation(search_id, posting["job_id"], f"assess:{posting['revision']}"))
        self.checkpoints.add_handoff(payload, receipt["runId"], connection)

    def chrome_assessment_target(self, connection, child_action_id, payload, observed_at, clock, *, allow_running=False, open_page=False):
        search, job = payload["search_id"], payload["job_id"]
        if not self.checkpoints.owns_handoff(child_action_id, payload, connection=connection, pending_only=True):
            return None
        try:
            parent = self.run_reader(search, connection=connection)
            child = self.run_reader(child_action_id, connection=connection)
            if any(run["status"] != "running" or run["cancellationRequested"] for run in (parent, child)):
                return None
            step = self.checkpoints.step(search, job, "enrich", connection=connection)
            if step is None or step["status"] not in ({"pending", "running"} if allow_running else {"pending"}):
                return None
            result = step["result"] or {}
            if (result.get("chromeRetryObservedAt") != observed_at
                    or result.get("reason") != "linkedin_rate_limited"
                    or not open_page and result.get("retryAtEpochSeconds", float("inf")) > clock):
                return None
            posting = self.jobs.assert_posting_current(job, payload["posting_revision"], payload["source_hash"], connection=connection)
            return posting["url"] if posting["source_id"] == "jobstreaming:linkedin" else None
        except (ConflictError, NotFoundError):
            return None

    def defer_chrome_assessment(self, connection, payload, retry_at):
        self.checkpoints.finish_step(
            payload["search_id"], payload["job_id"], "enrich", "pending",
            result={"reason": "linkedin_rate_limited", "retryAtEpochSeconds": retry_at}, connection=connection,
        )

    async def assess_discovered(self, context, payload, *, durable=False):
        if payload.get("shared") == "search_role":
            return await self.search_roles.deliver(context, payload)
        if payload.get("shared") == "assessment":
            return await self.shared.assess(context, payload)
        if payload.get("shared") == "delivery":
            return await self.shared.deliver(context, payload)
        search, job = payload["search_id"], payload["job_id"]
        if not self.checkpoints.owns_handoff(context.run_id, payload):
            raise ConflictError("This assessment does not own the saved Discovery posting.")
        request = self.checkpoints.request(search)
        retry_acquisition = request.get("retry_acquisition_run_id")
        retry_owner = (search, self.run_reader(search)["createdAt"]) if retry_acquisition else None
        parent = ActionContext(search, context.request_id,
                               lambda: context.cancelled() or self.run_reader(search)["cancellationRequested"], context.heartbeat)
        if self._user_cancelled(parent):
            raise AppError("search_cancelled", "The search was stopped.", 409)
        request = {**request, "_acquisition_run_id": retry_acquisition or search, "_acquired_posting": payload,
                   "_durable_posting_retry": durable, "_retry_posting_owner": retry_owner}
        try:
            waiting = self.checkpoints.step(search, job, "enrich") if durable else None
            if waiting and waiting["status"] in {"pending", "running"}:
                result = waiting["result"] or {}
                retry_at = result.get("retryAtEpochSeconds", 0)
                observed_at = result.get("chromeRetryObservedAt")
                chrome = self.discovery.chrome_capture
                clock = time.time()
                cooling = retry_at > clock
                outcome = None
                if chrome is not None and observed_at is not None:
                    outcome = chrome.assessment(context.run_id, payload, observed_at, open_page=True, create=cooling)
                    if outcome and "wakeAt" in outcome:
                        if cooling:
                            return {"done": False, "wakeAt": min(outcome["wakeAt"], retry_at)}
                        outcome = None
                    if not outcome and not cooling:
                        outcome = chrome.assessment(context.run_id, payload, observed_at)
                        if outcome and "wakeAt" in outcome:
                            return {"done": False, "wakeAt": outcome["wakeAt"]}
                if outcome:
                    request.update(_chrome_posting_capture=outcome, _chrome_observed_at=observed_at,
                                   _assessment_action_id=context.run_id)
                elif cooling:
                    return {"done": False, "wakeAt": min(retry_at, clock + 3600)}
            usage = model_usage_run(search) if retry_acquisition else nullcontext()
            with usage:
                failed = await self._run_job(parent, job, request, stages=STAGES["search"][:-1])
                self._prepare_search_fit(parent, [job], request)
                failed = await self._run_job(parent, job, request, stages=self._search_job_stages(request)) or failed
        except PostingCooldown as wait:
            wake = min(wait.retry_at, time.time() + 3600)
            if wait.observed_at is not None and (chrome := self.discovery.chrome_capture) is not None:
                offer = chrome.assessment(context.run_id, payload, wait.observed_at, open_page=True)
                if offer:
                    wake = min(wake, offer.get("wakeAt", time.time()))
            return {"done": False, "wakeAt": wake}
        except SupplementalWordingWait as wait:
            return {"done": False, "wakeAt": wait.wake_at}
        except asyncio.CancelledError:
            if self._user_cancelled(parent):
                raise AppError("search_cancelled", "The search was stopped.", 409) from None
            raise
        if failed:
            raise AppError("preparation_partial", "This job needs attention. Its completed stages were retained.", 409)
        return {"done": True, "result": {"searchId": search, "jobId": job}}

    def finalize_discovered(self, run_id, status, error_code, connection):
        if self.shared is not None:
            self.search_roles.finalize(run_id, status, error_code, connection)
            self.shared.finalize(run_id, status, error_code, connection)
        if status != "succeeded":
            wording = self.checkpoints.supplemental_wording(run_id, connection=connection)
            if wording:
                code = "action_cancelled" if status == "cancelled" or error_code == "search_cancelled" else error_code
                try:
                    self.resumes.settle_fixed_wording_coverage(**wording["_fixed_draft"],
                        failure_code=code or "preparation_stage_failed", connection=connection)
                except ResumeError as error:
                    if error.code != "resume_not_found":
                        raise
        self.checkpoints.finish_handoff(run_id, status, error_code, connection)
        if self.discovery is not None and self.discovery.chrome_capture is not None:
            self.discovery.chrome_capture.close_run(connection, run_id)

    async def retry_search_turn(self, context, payload):
        run_id = context.run_id
        request = self.checkpoints.request(run_id)
        if not request or not request.get("retry_acquisition_run_id"):
            raise AppError("action_contract_changed", "This retry was not admitted as a durable search retry.", 409)
        self.checkpoints.open_run(run_id, request, payload["run_id"])
        if self.checkpoints.handoffs_pending(run_id):
            return {"done": False, "wakeAt": time.time() + 1.0}
        failed = self.checkpoints.settle_search(run_id, False,
            lambda conn: self._verify_search_results(context, request["job_ids"], connection=conn,
                                                  prepare_drafts=request.get("prepare_search_drafts", False),
                                                  prepare_wording=request.get("prepare_search_wording", False)),
            redeliver=self.shared.redeliver_changes if request.get("shared_assessment") else None)
        if failed is None:
            return {"done": False, "wakeAt": time.time() + 1.0}
        if failed:
            raise AppError("preparation_partial", "Some preparation steps need attention. Inspect the run for each outcome.", 409)
        return {"done": True, "result": self.get_run(run_id)}

    async def search_turn(self, context, payload, *, preparation_recipe=False):
        request = self.checkpoints.request(context.run_id)
        if request is None or request.get("execution_policy") != {"version": INDEPENDENT_POLICY}:
            raise AppError("action_contract_changed", "Start a search admitted under the current workflow contract.", 409)
        self.checkpoints.open_run(context.run_id, request)
        settled = self.checkpoints.step(context.run_id, "", "discover")
        if settled is None or settled["status"] not in TERMINAL_STEPS:
            if settled is None:
                self.checkpoints.start_step(context.run_id, "", "discover", request["discovery"])
            try:
                turn = await self.discovery.search_turn(context, request["discovery"], handoff=self._dispatch_discovered)
                if not turn["done"]:
                    return turn
                discovered = turn["result"]
            except AppError as failure:
                discovered = self.discovery.search_outcome(context.run_id) if failure.code == "discovery_sources_failed" else None
                if discovered is None or not (discovered.get("newJobIds") or self.checkpoints.handoff_jobs(context.run_id)):
                    raise
            if discovered["status"] == "failed" and not (discovered.get("newJobIds") or self.checkpoints.handoff_jobs(context.run_id)):
                raise AppError("discovery_sources_failed", "The selected sources could not complete their search.", 502)
            self.checkpoints.finish_step(context.run_id, "", "discover", "warning" if discovered.get("failures") else "succeeded",
                                         result=discovered)
        else:
            discovered = settled["result"]
        selected = (self.checkpoints.handoff_jobs(context.run_id) if request.get("shared_assessment")
                    else self._search_targets(request, discovered))
        targets, _ = self.checkpoints.save_targets(context.run_id, selected, route="per_job")
        if self.checkpoints.handoffs_pending(context.run_id):
            return {"done": False, "wakeAt": time.time() + 1.0}
        failed = self.checkpoints.settle_search(context.run_id, bool(discovered.get("failures")),
                     lambda conn: self._verify_search_results(context, targets, connection=conn,
                                                           prepare_drafts=request.get("prepare_search_drafts", False),
                                                           prepare_wording=request.get("prepare_search_wording", False)),
            redeliver=self.shared.redeliver_changes if request.get("shared_assessment") else None)
        if failed is None:
            return {"done": False, "wakeAt": time.time() + 1.0}
        run = self.get_run(context.run_id)
        if preparation_recipe:
            if failed:
                raise AppError("preparation_partial", "Some preparation steps need attention. Inspect the run for each outcome.", 409)
            result = run
        else:
            result = self._search_result(run, discovered)
        return {"done": True, "result": result}

    async def search(self, context, payload):
        while True:
            turn = await self.search_turn(context, payload)
            if turn["done"]:
                return turn["result"]
            await asyncio.sleep(max(0.0, turn["wakeAt"] - time.time()))

    @staticmethod
    def _ready_search_render(step):
        return (step["status"] == "succeeded" or
                step["status"] == "skipped" and (step.get("result") or {}).get("skip") == "resume_already_rendered")

    @staticmethod
    def _search_result(run, discovered):
        if "sharedAssessments" in run:
            targets = set(run["jobIds"])
            run = {**run, "steps": [step for step in run["steps"] if not step["jobId"] or step["jobId"] in targets]}
        failures = [{"jobId": step["jobId"], "stage": step["stage"], "code": step["errorCode"]}
                    for step in run["steps"] if step["jobId"] and step["status"] == "failed"]
        if run.get("targetRoute") == "cohort":
            reported = {failure["jobId"] for failure in failures}
            completed = {step["jobId"] for step in run["steps"]
                         if step["stage"] == "fit" and step["status"] in TERMINAL_STEPS}
            failures.extend({"jobId": job_id, "stage": "fit", "code": "preparation_incomplete"}
                            for job_id in run["jobIds"] if job_id not in reported | completed)
        assessed = sum(step["stage"] == "fit" and step["status"] == "succeeded"
                       and type((step.get("result") or {}).get("score")) in {int, float} for step in run["steps"])
        skipped = [{"jobId": step["jobId"], "reason": step["result"]["skip"]}
                   for step in run["steps"] if step["stage"] == "fit" and step["status"] == "skipped"
                   and (step.get("result") or {}).get("skip") in {"unsupported_posting_language", "posting_language_undetermined", "off_target_role"}]
        skipped.extend({"jobId": step["jobId"], "reason": ("requirements_undetermined" if step["result"].get("undeterminedCount")
                                                        else "no_extractable_requirements")}
                       for step in run["steps"] if step["stage"] == "fit" and step["status"] == "succeeded"
                       and step.get("result") and step["result"].get("score") is None)
        preparation = {"status": "partial" if failures else "succeeded", "assessedJobs": assessed,
                       "failedJobs": len({failure["jobId"] for failure in failures}), "failures": failures,
                       "skippedJobs": len(skipped), "skipped": skipped}
        renders = [step for step in run["steps"] if step["stage"] == "render"]
        if renders:
            preparation["readyResumes"] = sum(PreparationService._ready_search_render(step) for step in renders)
        wording = [step["result"] for step in run["steps"] if step["stage"] == "wording"
                   and step["status"] in {"succeeded", "warning"}]
        if wording:
            preparation["wordingProposals"] = len({ident for result in wording
                                                  for ident in result.get("preparedProposalIds", result["pendingProposalIds"])})
            preparation["wordingIssues"] = len({row["proposalId"] for result in wording for row in result["wordingFailures"]})
        status = "partial" if run["status"] == "partial" else discovered["status"]
        return {**discovered, "ok": status == "completed", "status": status, "acquisitionStatus": discovered["status"],
                "preparationAvailable": True, "preparation": preparation}


    @staticmethod
    def _retry_options(payload):
        if not isinstance(payload, dict) or set(payload) - {"run_id", "job_ids"} or not isinstance(payload.get("run_id"), str):
            raise AppError("invalid_preparation_retry", "Supply a previous run ID and optional job IDs.")
        requested = payload.get("job_ids")
        if requested is not None and (not isinstance(requested, list) or not all(isinstance(i, str) for i in requested)):
            raise AppError("invalid_job_selection", "Select jobs from the previous run.")
        return payload["run_id"], requested

    @staticmethod
    def _retry_jobs(previous):
        failed_ids = {step["jobId"] for step in previous["steps"] if step["jobId"] and step["status"] in {"failed", "blocked", "cancelled"}}
        if previous["status"] == "cancelled":
            for job_id in previous["jobIds"]:
                completed = {step["stage"] for step in previous["steps"]
                             if step["jobId"] == job_id and step["status"] in TERMINAL_STEPS}
                if not set(STAGES[previous["recipe"]]).issubset(completed):
                    failed_ids.add(job_id)
        return failed_ids

    async def retry(self, context, payload):
        parent, requested = self._retry_options(payload)
        frozen = self.checkpoints.request(context.run_id)
        if frozen and (frozen.get("search_retry") or self._cohort_policy(frozen)):
            return await self.run(context, {key: frozen[key] for key in PREPARATION_OPTIONS if key in frozen}, parent=parent)
        previous = self.get_run(parent)
        if previous["status"] not in {"failed", "partial", "cancelled"}:
            raise ConflictError("Only an unsuccessful or cancelled run can be retried.")
        failed_ids = self._retry_jobs(previous)
        selected = list(dict.fromkeys(requested)) if requested is not None else [i for i in previous["jobIds"] if i in failed_ids]
        original = self.checkpoints.request(parent)
        if original is None:
            raise NotFoundError("The prior preparation run does not exist.")
        if self._cohort_policy(original):
            raise AppError("action_contract_changed", "Retry the original search with a new action admission.", 409)
        if any(i not in failed_ids for i in selected):
            raise AppError("invalid_job_selection", "Retry only unfinished jobs from that run.")
        discovery_failed = any(step["stage"] == "discover" and step["status"] in {"failed", "warning", "cancelled"}
                               for step in previous["steps"])
        if not selected and not discovery_failed:
            raise AppError("nothing_to_retry", "There are no failed preparation jobs to retry.", 409)
        recipe = original["recipe"]
        raw = {key: original[key] for key in ("recipe", "job_ids", "scope", "discovery", "limit", "force", "min_fit_score", "allow_below_threshold")}
        raw["resume_mode"] = original["resume_mode"]
        raw.update(recipe=recipe, job_ids=selected, scope="selected" if selected else "pending")
        if recipe not in DISCOVERY_RECIPES:
            raw["discovery"] = {}
        return await self.run(context, raw, parent=parent)
