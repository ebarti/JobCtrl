"""One search's role decision precedes the shared vacancy assessment."""

from jobctrl.app.errors import AppError, ConflictError
from jobctrl.app.model_capacity import wait_for_model_capacity
from jobctrl.app.model_custody import assert_retryable_owners, model_call_scope
from jobctrl.app.preparation_shared import _key
from jobctrl.features.requirements import RequirementError, raise_application_error

OFF_TARGET = "off_target_role"


class SearchRoleAdmission:
    def __init__(self, preparation, database):
        self.p = preparation
        self.database = database

    def enqueue(self, search, observed, request, conn):
        p = self.p
        job = observed.get("vacancy_id") or observed["job_id"]
        acquisition = request.get("retry_acquisition_run_id", search)
        plan = p.discovery.requirements_role_targets(acquisition, job, connection=conn)
        if not plan:
            return None
        posting = p.jobs.get_posting_snapshot(job, connection=conn)
        if not p.jobs.assessment_admissible(posting):
            return False
        previous = conn.execute("SELECT status,posting_revision,source_hash FROM preparation_search_jobs "
                                "WHERE search_id=? AND job_id=?", (search, job)).fetchone()
        if previous:
            return (previous["status"] == "pending" and previous["posting_revision"] == posting["revision"]
                    and previous["source_hash"] == posting["source_hash"])
        pin = {"shared": "search_role", "search_id": search, "job_id": job, "posting_revision": posting["revision"],
               "source_hash": posting["source_hash"], "acquisition": acquisition, "plan_id": plan["planId"]}
        if request.get("search_retry"):
            self._bind_retry(pin, conn)
        delivery = p.action_admitter("preparation.assess_discovered", pin, connection=conn,
                                     idempotency_key=_key("role-delivery", search, job))
        p.checkpoints.add_handoff(pin, delivery["runId"], conn)
        p.checkpoints.project_shared_step(search, job, "requirements", "pending", pin, {}, conn)
        return True

    def _bind_retry(self, pin, conn):
        p = self.p
        search, job = pin["search_id"], pin["job_id"]
        prior = conn.execute(
            "SELECT h.action_run_id, h.search_id, a.payload_json::jsonb AS inputs FROM preparation_runs r "
            "JOIN preparation_search_jobs h ON h.search_id=r.parent_run_id "
            "JOIN app_action_runs a ON a.run_id=h.action_run_id WHERE r.run_id=? AND h.job_id=?",
            (search, job),
        ).fetchone()
        # Redelivering an updated Fit replaces the handoff's delivery action. The original
        # role admission still owns the judgement and its paid receipts for this retry.
        if prior and prior["inputs"].get("shared") == "delivery":
            parent = prior["search_id"]
            prior = conn.execute(
                "SELECT run_id AS action_run_id, payload_json::jsonb AS inputs, payload_json::jsonb->>'search_id' AS search_id "
                "FROM app_action_runs WHERE action='preparation.assess_discovered' AND idempotency_key=?",
                (_key("role-delivery", parent, job),),
            ).fetchone()
        if (not prior or prior["inputs"].get("shared") != "search_role"
                or prior["inputs"].get("plan_id") != pin["plan_id"] or prior["inputs"].get("acquisition") != pin["acquisition"]):
            raise ConflictError("The original search role check could not be verified.")
        old_pin = prior["inputs"]
        assert_retryable_owners([_key(prior["action_run_id"], "requirements")], conn)
        if (old_pin["posting_revision"], old_pin["source_hash"]) != (pin["posting_revision"], pin["source_hash"]):
            p.jobs.assert_assessment_source(job, vacancy_id=job, posting_revision=pin["posting_revision"],
                                            posting_hash=pin["source_hash"], connection=conn)
            p.discovery.enroll_requirements_role_retry(pin["acquisition"], job, pin["posting_revision"], pin["source_hash"],
                                                       old_pin["posting_revision"], old_pin["source_hash"], conn)
            return
        previous = p.checkpoints.step(prior["search_id"], job, "requirements", connection=conn) or {}
        if previous.get("status") != "failed":
            return
        receipt = (previous.get("result") or {}).get("receiptId")
        if receipt and conn.execute(
                "SELECT 1 FROM app_model_calls WHERE receipt_id=? AND operation='requirements.extract' "
                "AND status IN ('failed','succeeded')", (receipt,)).fetchone():
            pin["role_target_retry"] = True
        elif prior_recovery := old_pin.get("role_target_recovery"):
            pin["role_target_recovery"] = prior_recovery
        elif old_pin.get("role_target_retry"):
            pin["role_target_recovery"] = _key(prior["action_run_id"], "requirements")

    def _guard(self, owner, pin, conn, *, subscribed=False):
        p = self.p
        if not p.checkpoints.owns_handoff(owner, pin, pending_only=True, connection=conn):
            raise ConflictError("This search no longer owns the posting.")
        if p.run_reader(pin["search_id"], connection=conn)["cancellationRequested"]:
            raise AppError("search_cancelled", "The search was stopped.", 409)
        posting = p.jobs.assert_assessment_source(pin["job_id"], vacancy_id=None if subscribed else pin["job_id"],
                                                  posting_revision=pin["posting_revision"], posting_hash=pin["source_hash"], connection=conn)
        plan = p.discovery.requirements_role_targets(pin["acquisition"], pin["job_id"], connection=conn)
        if not plan or plan["planId"] != pin["plan_id"]:
            raise ConflictError("The search role targets changed.")
        return posting, plan

    async def deliver(self, context, pin):
        p = self.p
        search, job, acquisition = pin["search_id"], pin["job_id"], pin["acquisition"]
        def guard(conn):
            self._guard(context.run_id, pin, conn)
        with self.database.transaction() as conn:
            subscribed = conn.execute("SELECT 1 FROM preparation_assessment_requests WHERE search_id=? AND job_id=?",
                                      (search, job)).fetchone() is not None
            posting, plan = self._guard(context.run_id, pin, conn, subscribed=subscribed)
            if not subscribed:
                request = p.checkpoints.request(search, connection=conn)
                prior = p.discovery.requirements_role_verdict(acquisition, job, pin["posting_revision"], connection=conn)
                if prior is None:
                    current = p.shared._requirements(job, conn)
                    if p.requirements.reusable_for_assessment(current, role_target_plan=plan, connection=conn):
                        prior = current["extraction_provenance"]["search_role"]
                    else:
                        progress = p.checkpoints.step(search, job, "requirements", connection=conn)["result"] or {}
                        expected = progress.get("expectedRevision")
                        if expected is None:
                            expected = current["revision"] if current else 0
                            p.checkpoints.finish_step(search, job, "requirements", "running", result={"expectedRevision": expected}, connection=conn)
        if subscribed:
            return await p.shared.deliver(context, pin)
        if prior is None:
            op = _key(context.run_id, "requirements")
            def cancelled():
                return context.cancelled() or p.run_reader(search)["cancellationRequested"]
            try:
                with model_call_scope(op, allow_settled_replacement=bool(request.get("search_retry"))), wait_for_model_capacity(cancelled, lane=None,
                        on_wait=lambda reason: p.checkpoints.record_capacity_wait(search, job, "requirements", reason)):
                    result = await p.requirements.refresh(job, expected_posting_revision=pin["posting_revision"],
                        expected_revision=expected, operation_id=op, role_target_retry=bool(pin.get("role_target_retry")),
                        role_target_recovery=pin.get("role_target_recovery"),
                        catalog_prompt_version=request["refresh_catalog_prompt_version"], role_target_plan=plan,
                        role_target_guard=guard, heartbeat=context.heartbeat, cancelled=cancelled)
            except RequirementError as exc:
                raise_application_error(exc)
            decision = result.get("role_target_decision") or (result.get("extraction_provenance") or {}).get("search_role")
        else:
            decision = prior
        if not decision or decision.get("verdict") not in {"match", "mismatch"}:
            raise AppError("requirements_role_decision_missing", "The posting's role could not be verified.", 409)
        with self.database.transaction() as conn:
            posting, _ = self._guard(context.run_id, pin, conn)
            created = p.discovery.record_requirements_role_verdict(acquisition, job, pin["posting_revision"],
                                                                    pin["source_hash"], decision, conn)
            if decision["verdict"] == "mismatch":
                # A separately assessed or corrected job has an independent reason to stay in Jobs.
                if created and p.shared._requirements(job, conn) is None:
                    p.jobs.hide_search_mismatch(job, acquisition, pin["posting_revision"], pin["source_hash"], conn)
                skipped = {"skip": OFF_TARGET, "receiptId": decision["receipt_id"], "acquisition": acquisition,
                           "postingRevision": pin["posting_revision"], "postingHash": pin["source_hash"], "planId": pin["plan_id"]}
                stages = p._search_job_stages(request)
                for stage in stages:
                    p.checkpoints.finish_step(search, job, stage, "skipped", result=skipped, connection=conn)
                return {"done": True, "result": {"searchId": search, "jobId": job, "skip": OFF_TARGET}}
            if posting["hidden"]:
                p.jobs.restore_search_match(job, acquisition, pin["posting_revision"], pin["source_hash"], conn)
            if not p.shared.subscribe(search, posting, conn, existing_delivery=True):
                raise ConflictError("The matching posting is no longer available for assessment.")
        return await p.shared.deliver(context, pin)

    @staticmethod
    def _admitted_pin(search, job, conn):
        origin = conn.execute(
            "SELECT payload_json::jsonb AS pin FROM app_action_runs WHERE action='preparation.assess_discovered' AND idempotency_key=?",
            (_key("role-delivery", search, job),),
        ).fetchone()
        return origin["pin"] if origin else None

    def assert_admitted_source(self, search, job, conn):
        if pin := self._admitted_pin(search, job, conn):
            self.p.jobs.assert_assessment_source(job, posting_revision=pin["posting_revision"],
                                                 posting_hash=pin["source_hash"], connection=conn)

    def _role_decision(self, pin, conn):
        return self.p.discovery.requirements_role_verdict(pin["acquisition"], pin["job_id"], pin["posting_revision"],
                                                          connection=conn)

    def bind_redirect_source(self, search, member, representative, conn):
        pin = self._admitted_pin(search, member["job_id"], conn)
        if pin is None:
            return None
        decision = self._role_decision(pin, conn)
        if (not decision or decision["verdict"] != "match"
                or (member["revision"], member["source_hash"]) != (pin["posting_revision"], pin["source_hash"])
                or (member["title"], member["full_description"]) != (representative["title"], representative["full_description"])):
            raise AppError("posting_source_changed",
                           "The verified representative has different role evidence from the posting checked by this search.", 409)
        return {"job_id": representative["job_id"], "posting_revision": representative["revision"],
                "source_hash": representative["source_hash"],
                "origin": {key: pin[key] for key in ("acquisition", "job_id", "posting_revision", "plan_id")},
                "receipt_id": decision["receipt_id"]}

    def assert_transferred_source(self, payload, conn):
        binding = payload.get("role_binding")
        if binding is None:
            if payload.get("shared") != "delivery":
                return
            members = conn.execute(
                "SELECT job_id FROM preparation_steps WHERE run_id=? AND stage='vacancy_redirect' AND status='succeeded' "
                "AND result_json::jsonb->>'vacancyId'=?",
                (payload["search_id"], payload["job_id"]),
            )
            if any(self._admitted_pin(payload["search_id"], row["job_id"], conn) for row in members):
                raise AppError("posting_source_changed", "The earlier vacancy transfer has no pinned role evidence.", 409)
            return
        job = binding["job_id"]
        if job != payload.get("job_id", payload.get("vacancy_id")):
            raise ConflictError("The role evidence belongs to a different verified vacancy.")
        self.p.jobs.assert_assessment_source(job, vacancy_id=job, posting_revision=binding["posting_revision"],
                                             posting_hash=binding["source_hash"], connection=conn)
        origin = binding["origin"]
        decision = self._role_decision(origin, conn)
        if (not decision or decision["verdict"] != "match" or decision["receipt_id"] != binding["receipt_id"]
                or decision["target_plan"]["plan_id"] != origin["plan_id"]):
            raise AppError("posting_source_changed", "The role evidence for the verified vacancy transfer is unavailable.", 409)

    def verify_skip(self, job, result, conn):
        self.p.jobs.assert_assessment_source(job, vacancy_id=job, posting_revision=result["postingRevision"],
                                              posting_hash=result["postingHash"], connection=conn)
        prior = self.p.discovery.requirements_role_verdict(result["acquisition"], job, result["postingRevision"], connection=conn)
        if not prior or prior.get("verdict") != "mismatch" or prior.get("receipt_id") != result["receiptId"]:
            raise ConflictError("The role exclusion no longer belongs to this search.")

    def finalize(self, owner, status, code, conn):
        if status == "succeeded":
            return
        handoff = conn.execute("SELECT search_id,job_id FROM preparation_search_jobs WHERE action_run_id=?", (owner,)).fetchone()
        if not handoff:
            return
        search, job = handoff["search_id"], handoff["job_id"]
        step = self.p.checkpoints.step(search, job, "requirements", connection=conn)
        pin = (step or {}).get("input") or {}
        if pin.get("shared") != "search_role" or step["status"] not in {"pending", "running"}:
            return
        self.p.discovery.finalize_requirements_role(pin["acquisition"], job, pin["posting_revision"], pin["source_hash"],
                                                    status, code, conn)
        failure = self.p.requirements.refusal_receipt(job, _key(owner, "requirements"), code, connection=conn)
        self.p.checkpoints.finish_step(search, job, "requirements", status, error_code=code, result=failure, connection=conn)
