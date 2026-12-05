"""Discovery plans search and admits provider observations through public Jobs."""

from __future__ import annotations

import asyncio
import base64
import time
from contextlib import nullcontext, suppress

from jobctrl.app.errors import AppError, ConflictError
from jobctrl.app.model_capacity import retry_model_admission_outside_coordination, wait_for_model_capacity
from jobctrl.features.discovery.domain import LINKEDIN_CHROME_DETAIL_METHOD, LINKEDIN_REQUEST_INTERVAL_SECONDS, REQUIREMENTS_ROLE_POLICY, SOURCE_FETCH_POLICY, excluded_title, fingerprint, now, retry_after_seconds, search_role_plan, search_units, validate_settings, with_provider_detail
from jobctrl.features.discovery.posting_rules import blocked_by_posting_rules, evaluate_posting_rules
from jobctrl.features.discovery.qualification import (
    EXPLICIT_WORK_LOCATION_POLICY,
    ROLE_EVIDENCE_PASSAGES,
    ROLE_TARGET_POLICIES,
    ROLE_TARGET_POLICY,
    SCOPED_ROLE_WORK_LOCATION_POLICY,
    SCOPED_WORK_LOCATION_POLICIES,
    WORK_LOCATION_POLICY,
    QualificationSourceChanged,
    has_remote_locations,
    intake_role_posting,
    intake_source_version,
    match_role_targets,
    posting_role_evidence,
    read_role_decision,
    role_binding,
    search_qualification_plan,
    with_accepted_work_location,
)
from jobctrl.features.discovery.query_fairness import FAIR_QUERY_SCHEDULING, BoardQueryTurn, query_allowances
from jobctrl.features.discovery.retry_turns import select_retry_turn
from jobctrl.features.discovery.remote_search import validate_remote_search_scope
from jobctrl.features.discovery.role_calls import ROLE_CALL_CUSTODY
from jobctrl.features.discovery.targets import TargetPlanner
from jobctrl.features.discovery.title_screening import (
    TITLE_BATCH_SIZE, TITLE_SCREEN_POLICY, literal_title_decision, read_title_decision, screen_titles,
)
from jobctrl.features.discovery.ports import DiscoveryStore, ExecutionPort, JobsPort, ModelPort


class _SettledIntake(Exception):
    def __init__(self, outcome):
        self.outcome = outcome


class DiscoveryService:
    def __init__(
        self,
        repository: DiscoveryStore,
        *,
        jobs: JobsPort,
        model: ModelPort,
        execution: ExecutionPort,
        chrome_capture=None,
        profile=None,
    ):
        self.repository, self.jobs, self.model = repository, jobs, model
        self.profile, self.execution = profile, execution
        self.chrome_capture = chrome_capture
        self.targets = TargetPlanner(repository, profile)

    def get_settings(self):
        return self.repository.read_settings()

    def get_crawler_settings(self):
        saved = self.get_settings()
        settings = saved["settings"]
        return {
            "revision": saved["revision"],
            "crawl_user_agent": {
                "product": settings["crawlUserAgentProduct"],
                "contact": settings["crawlUserAgentContact"],
                "use_browser_headers": settings["useBrowserHeaders"],
            },
        }

    def save_settings(self, changes):
        if "postingRulePolicy" in changes:
            raise AppError("posting_rules_preview_required", "Preview and accept posting rules separately.", 409)
        try:
            if "boards" in changes and any(board not in self.repository.boards for board in changes["boards"]):
                raise ValueError("Unsupported JobStreaming board")
            settings = validate_settings({**self.get_settings()["settings"], **changes})
        except (ValueError, TypeError):
            raise AppError("invalid_discovery_settings", "The Discovery settings are invalid.") from None
        for unit in search_units(settings):
            validate_remote_search_scope(
                unit["sites"], location=unit["location"], remote_only=unit["remote_only"], hours_old=unit["hours_old"]
            )
        return self.repository.save_settings(changes)

    def schedule_definition(self):
        saved = self.get_settings()
        if saved.get("scheduleIssue"):
            # Pause an older unexecutable definition while its saved control remains editable.
            return None
        return {
            "enabled": saved["settings"]["schedulingEnabled"],
            "cron": saved["settings"]["scheduleCron"],
            "timezone": saved["settings"].get("scheduleTimezone", "UTC"),
            "revision": saved["revision"],
            "action": "discovery.search",
            "payload": {"scheduled": True},
        }

    def review_posting_rules(self, changes, *, accept=False):
        return self.repository.review_posting_rules(changes, jobs=self.jobs, accept=accept)

    def list_sources(self):
        return self.repository.sources()

    def patch_source_state(self, source_id, data):
        if data.get("expectedRevision") is None:
            raise AppError(
                "expected_revision_required", "Supply the saved source revision before changing its state.", 428
            )
        if set(data) - {"state", "reason", "expectedRevision"}:
            raise AppError("invalid_source_state", "Only the state of an existing JobStreaming board can change.")
        return self.repository.set_board_state(source_id, data.get("state"), data["expectedRevision"])

    def digest_summary(self):
        return {"sources": self.list_sources()["sources"], "runs": self.repository.runs()["runs"]}

    def progress_summary(self, *, limit=100):
        return self.repository.progress_summary(limit=limit)

    def preview_source(self, source_id):
        self.repository.source(source_id)
        sample_limit = 10
        leads = []
        for snapshot in self.jobs.list_job_snapshots(include_inactive=True):
            if snapshot["source_id"] == source_id:
                leads.append(
                    {
                        "candidateUrl": snapshot["url"],
                        "title": snapshot["title"],
                        "company": snapshot["company"],
                        "location": snapshot["location"],
                        "observedAt": snapshot["observed_at"],
                        "jobId": snapshot["job_id"],
                        "estimatedConfidence": None,
                    }
                )
            if len(leads) == sample_limit:
                break
        return {"ok": True, "sourceId": source_id, "leads": leads, "sampleLimit": sample_limit, "generatedAt": now()}

    async def import_capture(self, item_id, payload):
        item = self.repository.capture_item(item_id)
        expected_lifecycle = payload.get("expectedLifecycleId") or payload.get("lifecycleId")
        if expected_lifecycle is None or item["lifecycleId"] != expected_lifecycle:
            raise ConflictError("Review the current capture request before importing.")
        generation = item["generation"]
        command_hash = fingerprint(payload)
        if item["status"] == "imported":
            if item.get("submittedInputHash") != command_hash:
                raise AppError(
                    "capture_replay_mismatch",
                    "This capture lifetime already accepted different submitted input.",
                    409,
                    {"reason": "capture_replay_mismatch"},
                )
            accepted = self.jobs.read_capture_receipt(f"manual-capture:{item_id}:{generation}")
            if accepted:
                return {
                    "ok": True,
                    "itemId": item_id,
                    "lifecycleId": item["lifecycleId"],
                    "jobKey": accepted["job_id"],
                    "jobId": accepted["job_id"],
                    "importedAt": item.get("importedAt"),
                    "provenance": item.get("captureProvenance"),
                    "posting": accepted,
                }
        body = dict(payload)
        if body.get("contentHtmlBase64"):
            try:
                encoded = body["contentHtmlBase64"]
                if not isinstance(encoded, str) or len(encoded) > 8_000_000:
                    raise ValueError
                body["html"] = base64.b64decode(encoded, validate=True).decode("utf-8")
            except (ValueError, UnicodeDecodeError):
                raise AppError("invalid_capture", "The saved HTML capture is invalid.") from None
        if body.get("contentText"):
            body["text"] = body["contentText"]
        provenance = {
            "sourceKind": "user_mediated_capture",
            "originatingUrl": item["originatingUrl"],
            "captureMode": body.get("captureMode", "current_page"),
            "futureManualActionRequired": body.get("futureManualActionRequired") is True,
            "captureClient": body.get("captureClient", "web"),
        }
        body["provenance"] = provenance
        receipt_key = f"manual-capture:{item_id}:{generation}"
        previous_receipt = self.jobs.read_capture_receipt(receipt_key)
        if previous_receipt:
            result = self.repository.complete_capture_import(
                item_id, generation, expected_lifecycle, command_hash, provenance, previous_receipt["job_id"]
            )
            return {
                **result,
                "jobId": previous_receipt["job_id"],
                "jobKey": previous_receipt["job_id"],
                "posting": previous_receipt,
                "importedAt": result["importedAt"],
                "provenance": provenance,
            }
        owner_token = self.repository.claim_capture_import(
            item_id, generation, expected_lifecycle, command_hash, provenance
        )

        def guard(conn):
            self.repository.assert_capture_import_current(conn, item_id, generation, expected_lifecycle, owner_token)

        def acknowledge(conn, accepted):
            self.repository.complete_capture_import(
                item_id,
                generation,
                expected_lifecycle,
                command_hash,
                provenance,
                accepted["job_id"],
                token=owner_token,
                connection=conn,
            )

        try:
            posting = await self.jobs.capture_external(
                {
                    **body,
                    "url": body.get("url") or body.get("capturedUrl") or item["originatingUrl"],
                    "source_id": item.get("sourceId") or "manual_capture:" + item_id,
                    "receipt_key": receipt_key,
                },
                guard=guard,
                on_accepted=acknowledge,
            )
        except Exception as error:
            self.repository.release_capture_import(item_id, owner_token)
            reason = (
                "manual_capture_state_changed"
                if isinstance(error, ConflictError)
                else "capture_replay_mismatch"
                if getattr(error, "code", "") == "capture_replay_mismatch"
                else "manual_capture_provider_failed"
                if isinstance(error, AppError)
                else "manual_capture_database_failed"
            )
            raise AppError(
                getattr(error, "code", "manual_capture_failed"),
                "The capture import did not complete; the previous accepted posting is retained.",
                getattr(error, "status_code", 503),
                {"reason": reason},
            ) from None
        result = {"ok": True, **self.repository.capture_item(item_id)}
        return {
            **result,
            "jobId": posting["job_id"],
            "jobKey": posting["job_id"],
            "posting": posting,
            "importedAt": result.get("importedAt") or now(),
            "provenance": provenance,
        }

    def record_feedback(self, data):
        job_id = data.get("jobKey") or data.get("job_id")
        if job_id:
            self.jobs.get_job(job_id)
        return self.repository.feedback(data)

    async def generate_feedback_proposals(self, *, operation_id=None, request=None):
        request_hash = fingerprint(request or {})
        if operation_id:
            replay = self.repository.feedback_operation(operation_id, request_hash)
            if replay:
                return replay
        # A deliberate refresh owns semantic proposal generation; list is read-only.
        sources = self.repository.feedback_sources(limit=100)
        if not sources:
            return self.repository.save_feedback_proposals(
                [], operation_id=operation_id, input_fingerprint=request_hash
            )
        schema = {
            "type": "object",
            "additionalProperties": False,
            "required": ["suggestions"],
            "properties": {
                "suggestions": {
                    "type": "array",
                    "maxItems": 20,
                    "items": {
                        "type": "object",
                        "additionalProperties": False,
                        "required": ["ruleKind", "titlePattern", "titleDisplay", "reason", "evidence"],
                        "properties": {
                            "ruleKind": {"type": "string", "enum": ["exact_title_exclusion", "target_role_review"]},
                            "titlePattern": {"type": "string"},
                            "titleDisplay": {"type": "string"},
                            "reason": {"type": "string"},
                            "evidence": {
                                "type": "array",
                                "items": {
                                    "type": "object",
                                    "additionalProperties": False,
                                    "required": ["source_id", "quote"],
                                    "properties": {"source_id": {"type": "string"}, "quote": {"type": "string"}},
                                },
                            },
                        },
                    },
                }
            },
        }
        response = await self.model.determine(
            operation="discovery_feedback_proposals",
            instructions="Propose optional source-bound search-target or whole-title exclusion reviews from explicit user feedback only. Never silently apply rules. Every proposal needs exact feedback citations; no lexical inference or regex rules. Preserve uncertainty and return no proposal when feedback does not support one.",
            sources=sources,
            response_schema=schema,
            lane="enrichment",
            prompt_version="1",
        )
        by_id = {source["source_id"]: source["text"] for source in sources}
        proposals = response.value["suggestions"]
        for proposal in proposals:
            if not proposal["evidence"] or any(
                e["source_id"] not in by_id or not e["quote"] or e["quote"] not in by_id[e["source_id"]]
                for e in proposal["evidence"]
            ):
                raise AppError("invalid_feedback_source", "The feedback proposal is not bound to its sources.", 409)
            proposal["provenance"] = response.provenance
        return self.repository.save_feedback_proposals(
            proposals, operation_id=operation_id, input_fingerprint=request_hash
        )

    def search_outcome(self, run_id):
        """Read this exact acquisition's committed outcome, including failure."""
        return self.repository.run_outcome(run_id)

    def has_acquired_linkedin_detail(self, run_id, posting):
        """Check whether the current description came from this search's targeted fetch."""
        provenance = posting["provenance"]
        return bool(
            posting["source_id"] == "jobstreaming:linkedin"
            and posting["content_state"] == "provider_detail"
            and posting["description"] and posting["description"] == posting["full_description"]
            and provenance.get("authority") == "provider"
            and provenance.get("provider") == "jobstreaming"
            and provenance.get("sourceKind") == "provider_detail"
            and provenance.get("detailMethod") in {"jobstreaming.fetch_job_detail", LINKEDIN_CHROME_DETAIL_METHOD}
            and provenance.get("sourceUrl") == posting["url"]
            and self.repository.acquired_posting_revision(run_id, posting["job_id"], posting["revision"], posting["source_id"])
        )

    def requirements_role_targets(self, run_id, job_id, *, connection=None):
        request = self.repository.run_request(run_id, connection=connection)
        if not request or request.get("roleAdmissionPolicy") != REQUIREMENTS_ROLE_POLICY:
            return None
        source = self.repository.observed_source(run_id, job_id, connection=connection)
        if not source:
            raise AppError("discovery_run_job_missing", "This job does not belong to that search.", 404)
        return search_role_plan(request)

    def record_requirements_role_verdict(self, run_id, job_id, revision, source_hash, decision, connection):
        return self.repository.record_requirements_role_verdict(run_id, job_id, revision, source_hash, decision, connection)

    def requirements_role_verdict(self, run_id, job_id, revision, connection=None):
        return self.repository.requirements_role_verdict(run_id, job_id, revision, connection)

    def enroll_requirements_role_retry(self, run_id, job_id, revision, source_hash, prior_revision, prior_hash, connection):
        return self.repository.enroll_requirements_role_retry(
            run_id, job_id, revision, source_hash, prior_revision, prior_hash, connection,
        )

    def finalize_requirements_role(self, run_id, job_id, revision, source_hash, status, code, connection):
        return self.repository.finalize_requirements_role(run_id, job_id, revision, source_hash, status, code, connection)

    async def review_role_target(self, run_id, job_id, *, expected_revision=None, read_only=False):
        request = self.repository.run_request(run_id)
        source = self.repository.observed_source(run_id, job_id)
        if request is None or source is None:
            raise AppError("discovery_run_job_missing", "This job does not belong to that search.", 404)
        settings = request["settings"]
        title_screen = source == "jobstreaming:linkedin" and request.get("linkedinTitlePolicy") == TITLE_SCREEN_POLICY
        policy = ROLE_TARGET_POLICY if title_screen else request.get("roleTargetPolicy") or ROLE_TARGET_POLICY
        posting = self.jobs.get_job(job_id)
        if not read_only and (type(expected_revision) is not int or expected_revision != posting["revision"]):
            raise ConflictError("The saved posting changed or its expected revision was omitted.")
        if posting["vacancy_id"] != posting["job_id"]:
            posting = self.jobs.get_posting_snapshot(posting["vacancy_id"])
            job_id = posting["job_id"]
        if request.get("roleAdmissionPolicy") == REQUIREMENTS_ROLE_POLICY:
            plan = search_role_plan(request)
            binding = role_binding(run_id, posting, plan["planId"], REQUIREMENTS_ROLE_POLICY)
            decision = self.requirements_role_verdict(run_id, job_id, posting["revision"])
            return {**binding, "decision": decision, **({} if decision else {"reason": "role_assessed_with_requirements"})}
        plan = search_qualification_plan(settings, policy)
        if not plan:
            raise AppError("discovery_role_targets_missing", "This search had no frozen role or work-location criteria.", 409)
        def current(connection=None):
            self.jobs.assert_posting_current(job_id, posting["revision"], posting["source_hash"], connection=connection)

        if title_screen:
            binding = role_binding(run_id, posting, plan["planId"], TITLE_SCREEN_POLICY)
            saved = self.repository.role_review(binding)
            if saved is None and not read_only:
                card = self._title_card(posting)
                results = await screen_titles(self.model, [card], plan, store=self.repository,
                                              owner="review-title:" + fingerprint(binding), guard=current)
                result = results[card["item_id"]]
                if result["verdict"] == "unavailable":
                    raise AppError(result["reason"], "The saved title could not be assessed.", 409)
                saved = self.repository.role_review(binding, decision={"card": card, "screening": result}, guard=current)
            screening = (read_title_decision(self.model, saved["screening"], saved["card"], plan, store=self.repository)
                         if saved else None)
            if not screening or screening["verdict"] != "ambiguous":
                current()
                return {**binding, "decision": screening}
        review_policy = {"evidence_policy": request.get("roleEvidencePolicy"), "locations": settings["locations"],
                         "saved_locations": settings.get("savedWorkLocations", [])}
        if policy in SCOPED_WORK_LOCATION_POLICIES:
            posting = with_accepted_work_location(posting, self.jobs.history)
        binding = role_binding(run_id, posting, plan["planId"], policy)
        reviewed = self.repository.role_review(binding)
        if reviewed is not None:
            reviewed = read_role_decision(self.model, reviewed, posting, plan, policy=policy, **review_policy)
        elif not read_only:
            reviewed = await match_role_targets(self.model, posting, plan, store=self.repository,
                                                owner="role-call:review:" + fingerprint(binding), guard=current, policy=policy, **review_policy)
            reviewed = self.repository.role_review(binding, decision=reviewed, guard=current)
        current()
        if read_only and reviewed is None and not posting_role_evidence(posting)["description"].strip():
            return {**binding, "decision": None, "reason": "posting_description_missing"}
        return {**binding, "decision": reviewed, **({"titleScreen": screening} if title_screen else {})}

    def check_search_admission(self, run_id, payload, connection):
        if "resumeFromRunId" in payload:
            self.repository.continuation_request(payload, connection)

    def board_cooling_down(self, board):
        return self.repository.cooldown(board) > 0

    def observe_posting_response(self, run_id, job_id, revision, response, *, retry_owner=None):
        if response.host == "linkedin.com" or response.host.endswith(".linkedin.com"):
            return self.repository.assessment_response(run_id, job_id, revision, response,
                retry_after_seconds(response.retry_after, response.received), retry_owner=retry_owner)
        return None

    def saved_posting_deadline(self, connection):
        return self.repository.cooldown_deadline("linkedin", connection)

    def reserve_saved_posting(self, connection):
        return self.repository.reserve_board_request(None, "linkedin", LINKEDIN_REQUEST_INTERVAL_SECONDS, connection=connection)

    def saved_posting_host_wait(self, connection, retry_at, count):
        return self.repository.saved_posting_host_wait(connection, retry_at, count)

    def observe_saved_posting(self, connection, run, posting, response, count):
        return self.repository.saved_posting_response(connection, run, posting, response,
            retry_after_seconds(response.retry_after, response.received), count)

    async def reserve_linkedin_detail(self, cancelled):
        """A search assessment using the public posting URL shares board pacing."""
        while not cancelled():
            slot = self.repository.reserve_board_request(None, "linkedin", LINKEDIN_REQUEST_INTERVAL_SECONDS)
            if slot["cooldown"]:
                raise AppError("posting_check_deferred_source_rate_limited",
                               "LinkedIn paused posting checks until the source is available.", 409,
                               {"retryAtEpochSeconds": slot["cooldownUntil"]})
            if not slot["pace"]:
                return
            await asyncio.sleep(min(1, slot["pace"]))
        raise asyncio.CancelledError()

    def finalize(self, run_id, status, error_code, connection):
        if status in {"cancelled","failed"}:
            self.repository.finalize_action(run_id, status, error_code, connection)

    async def search(self, context, payload, *, durable=True):
        while True:
            turn = await self.search_turn(context, payload, durable=durable)
            if turn["done"]:
                return turn["result"]
            await asyncio.sleep(max(0.0, turn["wakeAt"] - time.time()))

    async def search_turn(self, context, payload, *, durable=True, handoff=None):
        """Advance one source page or return the outstanding provider deadline."""
        run_id = context.run_id
        saved = self.repository.run_request(run_id)
        if saved:
            if saved.get("command_hash") != fingerprint(payload):
                raise ConflictError("A restarted Discovery action must retain its original command.")
            request = saved
        elif "resumeFromRunId" in payload:
            if not durable:
                raise AppError("invalid_discovery_resume", "Continue the paused search through the search action.")
            request = self.repository.continuation_request(payload)
        else:
            settings = self.get_settings()["settings"]
            # Explicit action-scoped controls are frozen with the run, never saved
            # back to the user's configuration by starting a search.
            settings = {
                **settings,
                **{
                    k: v
                    for k, v in payload.items()
                    if k in {"queries", "locations", "boards", "newJobLimit", "resultsPerSite", "hoursOld"}
                },
            }
            try:
                settings = validate_settings(settings)
                if any(board not in self.repository.boards for board in settings["boards"]):
                    raise ValueError("Unsupported JobStreaming board")
            except (ValueError, TypeError):
                raise AppError(
                    "invalid_discovery_overrides", "The action-scoped Discovery controls are invalid."
                ) from None
            settings, role_policy = await self._freeze_search_targets(context.run_id, settings, payload.get("expectedProfileVersion"))
            request = {
                "settings": settings,
                "sources": self.list_sources()["sources"],
                "command_hash": fingerprint(payload),
                "boardUnitsVersion": 1,
                "pageWorkflowVersion": 1,
                "sourceFetchPolicy": SOURCE_FETCH_POLICY,
                "boardQueryScheduling": FAIR_QUERY_SCHEDULING,
                "criteriaAsOf": now(),
                "roleAdmissionPolicy": REQUIREMENTS_ROLE_POLICY,
                **({"roleTargetPolicy": role_policy, "roleCallCustody": ROLE_CALL_CUSTODY, "roleEvidencePolicy": ROLE_EVIDENCE_PASSAGES}
                   if role_policy else {}),
            }
        if (request.get("roleAdmissionPolicy") not in {None, REQUIREMENTS_ROLE_POLICY}
                or request.get("linkedinTitlePolicy") not in {None, TITLE_SCREEN_POLICY}
                or request.get("roleTargetPolicy") not in {None, *ROLE_TARGET_POLICIES}
                or request.get("roleCallCustody") not in {None, ROLE_CALL_CUSTODY}
                or request.get("roleEvidencePolicy") not in {None, ROLE_EVIDENCE_PASSAGES}):
            raise AppError("discovery_role_policy_unsupported", "This search has an unsupported frozen role policy.", 409)
        if request.get("roleTargetPolicy") and not search_qualification_plan(request["settings"], request["roleTargetPolicy"]):
            raise AppError("discovery_role_targets_missing", "The search lost its frozen role or work-location criteria.", 409)
        isolate_boards = request.get("boardUnitsVersion") == 1
        units = search_units(
            request["settings"], isolate_boards=isolate_boards,
            source_fetch_policy=request.get("sourceFetchPolicy"),
        )
        execution_settings = {**request["settings"], "_criteriaAsOf": request.get("criteriaAsOf"),
                              "_roleAdmissionPolicy": request.get("roleAdmissionPolicy"),
                              "_roleTargetPolicy": request.get("roleTargetPolicy"), "_roleCallCustody": request.get("roleCallCustody"),
                              "_roleEvidencePolicy": request.get("roleEvidencePolicy"), "_linkedinTitlePolicy": request.get("linkedinTitlePolicy"),
                              "_durableRoleChecks": durable, "_assessmentHandoff": handoff}
        # Older frozen requests may contain retired feeds. Only the SDK board
        # identity can authorize acquisition when a worker resumes.
        board_states = {source["sourceId"]: source["state"] for source in request["sources"]}
        for unit in units:
            unit["sites"] = [board for board in unit["sites"] if board in self.repository.boards
                             and board_states.get("jobstreaming:" + board, "active") in {"active", "experimental"}]
        units = [unit for unit in units if unit["sites"]]
        if "resumeUnits" in request:
            units = [unit for unit in units if unit["unit_id"] in request["resumeUnits"]]
            execution_settings["_resumeUnits"] = request["resumeUnits"]
        if (not saved and "resumeFromRunId" not in request and request.get("roleTargetPolicy")
                and request.get("roleAdmissionPolicy") != REQUIREMENTS_ROLE_POLICY
                and any(not request.get("linkedinTitlePolicy") or u["sites"] != ["linkedin"] for u in units)):
            # Check accounting before reading a board when admission may need
            # a source-bound role or work-location determination.
            self.model.preflight_cost_accounting()
        lease = self.repository.claim_run(run_id, request)
        if lease["completed"]:
            return {"done": True, "result": lease["result"]}
        if not request.get("roleTargetPolicy") and has_remote_locations(request["settings"]["locations"]):
            self.repository.settle(lease, "failed", failure_code="discovery_remote_policy_restart_required")
            raise AppError("discovery_remote_policy_restart_required",
                           "This earlier search has no frozen remote-work check. Start a new search to qualify remaining postings.", 409)
        supported_sources = {"jobstreaming:" + board for board in self.repository.boards}
        if saved and any(source_id not in supported_sources and state in {"active", "experimental"}
                         for source_id, state in board_states.items()):
            self.repository.settle(lease, "failed", failure_code="discovery_source_retired")
            raise AppError("discovery_source_retired", "This search used a retired source. Start a new search with your selected JobStreaming boards.", 409)
        if not units:
            self.repository.settle(lease, "failed", failure_code="discovery_targets_missing")
            raise AppError("discovery_targets_missing", "Select an active JobStreaming board and supply a search query and location.", 409)
        self.execution.begin(lease)

        async def keep_alive():
            while True:
                await asyncio.sleep(15)
                if context.cancelled():
                    self.execution.stop(lease)
                    self.repository.cancel(run_id)
                    return
                self.repository.heartbeat(lease)
                context.heartbeat({"runId": run_id})

        heartbeat = asyncio.create_task(keep_alive())
        try:
            if context.cancelled():
                raise AppError("action_cancelled", "Discovery was cancelled.", 409)
            states = self.repository.unit_states(run_id)
            failed_boards = {board for unit in units for failure in [(states.get(unit["unit_id"], {}).get("result") or {}).get("failure", {})]
                             if failure.get("code") in {"rate_limited", "discovery_provider_rate_limited"} for board in unit["sites"]}
            ready = [unit for unit in units if states.get(unit["unit_id"], {}).get("status") not in
                     {"completed", "budget_exhausted", "failed", "deferred"} and not failed_boards.intersection(unit["sites"])]
            limit = request["settings"]["newJobLimit"]
            if request.get("roleAdmissionPolicy") == REQUIREMENTS_ROLE_POLICY:
                remaining, waiting = self.repository.requirements_budget_state(lease, limit)
                if waiting:
                    return {"done": False, "wakeAt": time.time() + 2.0}
            else:
                remaining = self.repository.budget_remaining(lease, limit)
            if ready and remaining:
                early, chrome_wake = self.chrome_capture.open_detail_state(run_id) if self.chrome_capture else (None, None)
                if early:
                    unit_id, receipt_key = early
                    unit = next((u for u in ready if u["unit_id"] == unit_id), None)
                    if unit:
                        try:
                            await self.execution.run_board_unit(context, lease, unit, execution_settings, states.get(unit_id),
                                                                existing_page_receipt=receipt_key)
                        except AppError as error:
                            if error.code == "action_cancelled":
                                raise
                            self.repository.record_board_failure(lease, unit, error)
                        return {"done": False, "wakeAt": 0.0}
                cooldowns = {site: self.repository.cooldown_deadline(site) for site in {s for u in ready for s in u["sites"]}}
                deadlines = {
                    u["unit_id"]: max(
                        *(cooldowns[site] for site in u["sites"]),
                        states.get(u["unit_id"], {}).get("result", {}).get("chromeCaptureWakeAt", 0),
                    ) for u in ready
                }
                clock = time.time()
                available = [u for u in ready if deadlines[u["unit_id"]] <= clock]
                if not available:
                    for unit in ready:
                        state = states.get(unit["unit_id"], {})
                        if state.get("status") != "waiting_for_source":
                            self.repository.save_unit(lease, unit, status="waiting_for_source", result=state.get("result", {}))
                    return {"done": False, "wakeAt": min(clock + 3600, min(deadlines.values()), chrome_wake or float("inf"))}
                counts = self.repository.board_new_jobs_by_query(lease)
                linkedin_ready = any("linkedin" in unit["sites"] for unit in available)
                linkedin_postings = self.repository.linkedin_postings_by_query(lease) if linkedin_ready else {}

                def query_order(unit):
                    query = unit["query"]
                    received = linkedin_postings.get(query, 0) if "linkedin" in unit["sites"] else 0
                    return counts.get(query, 0), received, states.get(unit["unit_id"], {}).get("updatedAt", "")

                fair_units = sorted(available, key=query_order)
                retry_state = self.repository.linkedin_retry_state(run_id) if linkedin_ready else {}
                interrupted, yielded = select_retry_turn(fair_units, retry_state)
                queries = sorted(dict.fromkeys(u["query"] for u in available), key=lambda query: linkedin_postings.get(query, 0))
                limits = query_allowances(queries, counts, remaining)
                candidate = interrupted or next(u for u in fair_units if limits[u["query"]] > 0)
                # A saved retry can settle one new job even when fresh-work
                # allocation favors a sibling. Every admission still checks the global limit.
                if interrupted and len(available) > 1:
                    turn = BoardQueryTurn(1)
                else:
                    turn = BoardQueryTurn(limits[candidate["query"]]) if len(limits) > 1 else None
                try:
                    await self.execution.run_board_unit(context, lease, candidate, execution_settings, states.get(candidate["unit_id"]), turn)
                except AppError as error:
                    if error.code == "action_cancelled":
                        raise
                    self.repository.record_board_failure(lease, candidate, error)
                if yielded:
                    self.repository.finish_retry_peer_turn(lease, yielded)
                return {"done": False, "wakeAt": 0.0}
            if not remaining:
                for unit in units:
                    previous = states.get(unit["unit_id"])
                    if previous is None or previous["status"] in {"completed", "failed", "deferred"}:
                        continue
                    try:
                        await self.execution.run_board_unit(context, lease, unit, execution_settings, previous, known_only=True)
                    except AppError as error:
                        if error.code == "action_cancelled":
                            raise
                        self.repository.record_board_failure(lease, unit, error)
            outcome = self.repository.finish_acquisition(lease, limit, expected_full=not remaining)
            if outcome.get("waitForRequirements"):
                return {"done": False, "wakeAt": time.time() + 2.0}
            if outcome.get("refill"):
                return {"done": False, "wakeAt": 0.0}
            result = outcome["result"]
            if outcome["settled"] == "cancelled":
                raise AppError("action_cancelled", "Discovery was cancelled.", 409)
            if outcome["settled"] == "failed":
                raise AppError(
                    "discovery_sources_failed",
                    "The selected sources did not complete; accepted saved jobs are retained.",
                    502,
                    {"runId": run_id, "failures": result["failures"]},
                )
            return {"done": True, "result": {**result, "preparationAvailable": False} if handoff is None else result}
        except asyncio.CancelledError:
            # Worker shutdown leaves committed pages and pending work recoverable.
            raise
        except BaseException as error:
            code = getattr(error, "code", "discovery_failed")
            if self.repository.run_outcome(run_id) is None:
                with suppress(ConflictError):
                    self.repository.settle(lease, "cancelled" if code == "action_cancelled" else "failed", failure_code=code)
            raise
        finally:
            self.execution.stop(lease)
            heartbeat.cancel()
            with suppress(asyncio.CancelledError):
                await heartbeat

    async def _freeze_search_targets(self, run_id, settings, expected_profile):
        if expected_profile is not None and (type(expected_profile) is not int or expected_profile < 1):
            raise AppError("invalid_profile_version", "The saved Search preferences revision is invalid.")
        if not settings["queries"] and self.profile is not None:
            target = await self.targets.refresh(operation_id=run_id + ":query-plan", expected_profile_revision=expected_profile)
            if target["accepted"] is not None and target["current"]:
                plan = target["accepted"]
                locations = settings["locations"] or plan["locations"]
                settings = {**settings, "queries": plan["queries"], "locations": locations, "targetPlan": plan}
                if has_remote_locations(plan["locations"]) and locations != plan["locations"]:
                    return {**settings, "savedWorkLocations": plan["locations"]}, SCOPED_ROLE_WORK_LOCATION_POLICY
                return settings, WORK_LOCATION_POLICY if has_remote_locations(locations) else ROLE_TARGET_POLICY

        profile_revision, profile_locations = self.targets.work_location_preferences(expected_profile)
        locations = settings["locations"] or profile_locations
        if not (has_remote_locations(locations) or has_remote_locations(profile_locations)):
            return {**settings, "locations": locations}, None
        saved_scope = profile_locations if has_remote_locations(profile_locations) and locations != profile_locations else []
        return {
            **settings, "locations": locations, "savedWorkLocations": saved_scope,
            "workLocationPlan": {
                "planId": fingerprint([run_id, profile_revision, locations, saved_scope]), "profileRevision": profile_revision,
            },
        }, EXPLICIT_WORK_LOCATION_POLICY

    def _saved_complete_posting(self, posting, verified_opening, connection=None):
        saved = self.jobs.resolve_posting(posting, connection=connection, verified_opening=verified_opening)
        if saved and saved.get("deleted"):
            return saved
        if saved and saved["vacancy_id"] != saved["job_id"]:
            saved = self.jobs.get_posting_snapshot(saved["vacancy_id"], connection=connection)
        if saved and saved["full_description"].strip() and saved["content_state"] in {"accepted_detail", "provider_detail"}:
            return saved
        return None

    @staticmethod
    def _initial_filter(settings, posting, forced_exclusion):
        if forced_exclusion or excluded_title(settings, posting.get("title")):
            return True, None
        rules = settings.get("postingRulePolicy")
        if rules and rules["rules"]:
            result = evaluate_posting_rules(rules, posting, fields=("employer",))
            return blocked_by_posting_rules(result), result
        return False, None

    @staticmethod
    def _title_card(posting):
        return {"item_id": fingerprint([posting["source_id"], posting.get("source_native_id") or posting["url"]]),
                "title": posting["title"]}

    async def _screen_titles(self, context, lease, unit, settings, items, *, known_only=False):
        plan = settings.get("targetPlan")
        if settings.get("_linkedinTitlePolicy") != TITLE_SCREEN_POLICY or unit["sites"] != ["linkedin"] or not plan:
            return
        cards, by_id = [], {}
        for item in items:
            if self._initial_filter(settings, item.posting, item.excluded_by_age)[0]:
                continue
            try:
                self.jobs.validate_listing(item.posting)
            except AppError as error:
                item.screen_error = error
                continue
            card = self._title_card(item.posting)
            item.title_decision = literal_title_decision(card, plan)
            if item.title_decision is None:
                cards.append(card)
                by_id[card["item_id"]] = item

        def guard(connection):
            self.repository.guard_title_batch(lease, None if known_only else settings["newJobLimit"], context.cancelled, connection)

        async def submit(batch):
            async def screened():
                async with context.model_activity():
                    guard(None)
                    owner = "title-screen:" + lease["run_id"]
                    return await screen_titles(self.model, batch, plan, store=self.repository, owner=owner, guard=guard,
                                               cancelled=context.cancelled)

            with wait_for_model_capacity(context.cancelled, lane="discovery",
                    on_wait=lambda reason: self.repository.waiting_for_role_capacity(lease, unit["unit_id"], reason)):
                return await retry_model_admission_outside_coordination("discovery", screened)

        # The gateway applies the shared Discovery lane and spend controls. Each
        # active batch acquires a worker slot, without claiming a board permit.
        batches = [cards[i:i + TITLE_BATCH_SIZE] for i in range(0, len(cards), TITLE_BATCH_SIZE)]
        outcomes = await asyncio.gather(*(submit(batch) for batch in batches), return_exceptions=True)
        for batch, outcome in zip(batches, outcomes):
            if isinstance(outcome, AppError) and outcome.code != "action_cancelled":
                for card in batch:
                    by_id[card["item_id"]].screen_error = outcome
                continue
            if isinstance(outcome, BaseException):
                raise outcome
            for item_id, decision in outcome.items():
                item = by_id[item_id]
                item.title_decision = decision
                item.needs_role_check = decision["verdict"] == "ambiguous"

    async def _admit(self, context, lease, unit, settings, posting, key, **options):
        while True:
            try:
                return await self._admit_snapshot(context, lease, unit, settings, posting, key, **options)
            except QualificationSourceChanged:
                # The intake receipt is still pending. Read the new revision and reuse any exact paid result.
                options["on_role_review"] = None

    async def _admit_snapshot(self, context, lease, unit, settings, posting, key, *, forced_exclusion=False, fetch_detail=None, on_role_review=None, known_only=False, title_decision=None):
        decision = None
        unavailable = None
        qualification_source = None
        source_guard = None
        excluded, rule_decision = self._initial_filter(settings, posting, forced_exclusion)
        limit = int(settings["newJobLimit"])
        rule_policy = settings.get("postingRulePolicy")
        has_rules = rule_policy and rule_policy["rules"]
        policy = settings.get("_roleTargetPolicy")
        requirements_role = settings.get("_roleAdmissionPolicy") == REQUIREMENTS_ROLE_POLICY
        if requirements_role:
            policy = None
        elif posting["source_id"] == "jobstreaming:linkedin" and settings.get("_linkedinTitlePolicy") == TITLE_SCREEN_POLICY:
            policy = None
            if not excluded and settings.get("targetPlan"):
                if title_decision is None:
                    raise AppError("discovery_title_decision_missing", "The LinkedIn listing has no bound title decision.", 409)
                excluded = title_decision["verdict"] not in {"match", "ambiguous"}
                if title_decision["verdict"] == "ambiguous":
                    policy = ROLE_TARGET_POLICY

        verified_opening = None
        missing_detail = None
        evidence_posting = posting

        if known_only and excluded:
            return None
        if not excluded:
            settled = self.repository.settled_intake(lease, key, None if known_only else limit, context.cancelled)
            if settled is not None:
                return settled
            if not known_only:
                verified_opening = await self.jobs.verify_discovery_opening(posting, source_activity=context.source_activity)
            saved = self._saved_complete_posting(posting, verified_opening)
            if known_only and saved is None:
                return None
            if saved is None and not posting.get("full_description") and fetch_detail is not None:
                previous_locator = posting.get("application_url")
                details = await fetch_detail()
                if details and details.strip():
                    posting = with_provider_detail(posting, details)
                    if previous_locator != posting.get("application_url"):
                        verified_opening = await self.jobs.verify_discovery_opening(posting, source_activity=context.source_activity)
                # The fetched detail can expose the same exact employer opening, or
                # another capture may have committed while this request was pending.
                saved = self._saved_complete_posting(posting, verified_opening)
            if saved and (
                saved["deleted"] or not posting.get("full_description")
                or saved["full_description"] == posting["full_description"]
                or (not self.jobs.is_verified_employer_posting(posting, verified_opening)
                    and (saved["content_state"] == "accepted_detail" or saved["url"] != posting["url"]))
            ):
                qualification_source = (with_accepted_work_location(saved, self.jobs.history)
                                        if policy in SCOPED_WORK_LOCATION_POLICIES else saved)
            evidence_posting = intake_role_posting(posting, qualification_source, title_decision)
            if not evidence_posting.get("full_description", "").strip() and not evidence_posting.get("deleted"):
                missing_detail = posting["provenance"].get("detailUnavailable", "posting_description_missing")
                excluded = True
                if policy in ROLE_TARGET_POLICIES:
                    plan = search_qualification_plan(settings, policy)
                    unavailable = {"reason": "posting_description_missing", "targetPlanId": plan["planId"], "policy": policy}
            if has_rules and not excluded:
                rule_decision = evaluate_posting_rules(rule_policy, {**posting, "description": evidence_posting["full_description"],
                                                                    "full_description": evidence_posting["full_description"]})
                excluded = blocked_by_posting_rules(rule_decision)
        if rule_decision:
            rule_decision = {**rule_decision, "policyFingerprint": fingerprint(rule_policy)}
        if not excluded and policy in ROLE_TARGET_POLICIES and not evidence_posting.get("deleted"):
            plan = search_qualification_plan(settings, policy)
            def source_guard(connection):
                latest = self._saved_complete_posting(posting, verified_opening, connection)
                if intake_source_version(latest) != intake_source_version(saved):
                    raise QualificationSourceChanged

            # A capture can create or replace the accepted description during the model call.
            def guard(connection):
                settled = self.repository.settled_intake(lease, key, None if known_only or qualification_source else limit, context.cancelled, connection)
                if settled is not None:
                    raise _SettledIntake(settled)
                source_guard(connection)

            def wait_cancelled():
                if context.cancelled():
                    return True
                guard(None)  # Stop waiting as soon as another source fills the run.
                return False

            owner = ("role-call:ambiguous-role:" if title_decision else "role-call:intake:") + fingerprint(
                [lease["run_id"], posting["source_id"], posting.get("source_native_id") or posting["url"]])

            wait = (wait_for_model_capacity(wait_cancelled, lane="discovery",
                        on_wait=lambda reason: self.repository.waiting_for_role_capacity(lease, unit["unit_id"], reason))
                    if settings.get("_durableRoleChecks") else nullcontext())
            try:
                with wait:
                    if on_role_review is not None:
                        on_role_review()
                    decision = await match_role_targets(self.model, evidence_posting, plan, store=self.repository, owner=owner, guard=guard,
                                                        legacy_recovery=lease["epoch"] > 1 and settings.get("_roleCallCustody") is None,
                                                        repair_evidence=bool(settings.get("_durableRoleChecks")),
                                                        evidence_policy=settings.get("_roleEvidencePolicy"),
                                                        policy=policy, locations=settings["locations"], intake_cancelled=context.cancelled,
                                                        intake_run_id=lease["run_id"],
                                                        saved_locations=settings.get("savedWorkLocations", []))
            except _SettledIntake as previous:
                return previous.outcome
            except AppError as error:
                if error.code != "discovery_role_legacy_evidence_unavailable":
                    raise
                excluded = True
                unavailable = {"reason": error.code, "targetPlanId": plan["planId"], "policy": policy, **error.details}
            else:
                posting = {**posting, "provenance": {**posting["provenance"], "roleTargetMatch": decision}}
                excluded = decision["verdict"] != "match"
        if title_decision:
            posting = {**posting, "provenance": {**posting["provenance"], "titleScreen": title_decision}}
        return self.repository.accept_posting(
            lease,
            unit,
            posting,
            jobs=self.jobs,
            receipt_key=key,
            excluded=excluded,
            role_target_decision=decision,
            title_decision=title_decision,
            role_target_unavailable=unavailable,
            posting_rule_decision=rule_decision,
            qualification_source=qualification_source, source_guard=source_guard,
            verified_opening=verified_opening,
            missing_detail=missing_detail,
            known_at_limit=known_only,
            existing_only=qualification_source is not None,
            limit=limit,
            cancelled=context.cancelled,
            handoff=settings.get("_assessmentHandoff"),
            requirements_role_pending=requirements_role and settings.get("_assessmentHandoff") is not None,
        )
