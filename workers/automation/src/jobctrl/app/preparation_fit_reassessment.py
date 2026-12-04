"""Explicit initial Fit after a retired wire, preserving unresolved model accounting."""

import hashlib
import json
from dataclasses import replace
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

from jobctrl.app.errors import AppError, ConflictError, NotFoundError
from jobctrl.app.model_capacity import wait_for_model_capacity
from jobctrl.app.model_shared_work import retire_fit_qualification
from jobctrl.app.preparation import _operation
from jobctrl.features.fit.api import initial_qualification_owner


ACTION = "preparation.reassess_fit"


class Sources(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    profile_revision: int = Field(ge=1)
    revision: int = Field(ge=1)
    posting_revision: int = Field(ge=1)
    posting_hash: str = Field(pattern=r"^[a-f0-9]{64}$")
    status: Literal["complete", "partial"]


class Expected(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    fingerprint: str = Field(pattern=r"^[a-f0-9]{64}$")
    sources: Sources


class ReassessmentInput(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    run_id: str = Field(min_length=1, max_length=120)
    job_id: str = Field(min_length=1, max_length=120)
    receipt_id: str = Field(min_length=1, max_length=120)
    expected: Expected
    acknowledge_unresolved_usage: Literal[True]

    @field_validator("acknowledge_unresolved_usage", mode="before")
    @classmethod
    def require_explicit_acknowledgement(cls, value):
        if value is not True:
            raise ValueError("Acknowledge unresolved prior usage explicitly")
        return value


class FitReassessment:
    def __init__(self, preparation, database, model):
        self.preparation, self.database, self.model = preparation, database, model

    def _checked_inputs(self, run_id, job_id, connection):
        prepared = self.preparation
        run = prepared.run_reader(run_id, connection=connection)
        if run["status"] != "failed" or run["action"] not in {"preparation.run", "preparation.retry"}:
            return None
        step = prepared.checkpoints.step(run_id, job_id, "fit", connection=connection)
        inputs = (step or {}).get("input") or {}
        if (not step or step["status"] != "failed" or step["errorCode"] != "model_provider_failed"
                or inputs.get("expected_revision") != 0 or inputs.get("_cohort_operation_id")
                or inputs.get("_use_citation_indices") is True):
            return None
        prior_requirements = prepared.checkpoints.step(run_id, job_id, "requirements", connection=connection)
        if not prior_requirements or prior_requirements["status"] != "succeeded":
            return None
        old = self.model.retired_fit_qualification(
            run_id, initial_qualification_owner(inputs.get("_operation_id") or _operation(run_id, job_id, "fit")), connection,
        )
        if old is None:
            return None
        old = replace(old, restricted_achievements=inputs.get("_restrict_achievement_ids") is True,
                      restricted_citations=inputs.get("_restrict_citation_ids") is True)
        sources = prepared.fit.reassessment_sources(job_id, old, connection)
        bound = prior_requirements["result"] or {}
        if (sources["revision"] != bound.get("revision") or sources["posting_revision"] != bound.get("postingRevision")
                or sources["posting_hash"] != bound.get("postingHash")):
            return None
        witness = [run_id, job_id, old.receipt_id, old.input_fingerprint, old.keys,
                   old.restricted_achievements, old.restricted_citations, sources]
        digest = hashlib.sha256(json.dumps(witness, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()).hexdigest()
        return old, sources, {"fingerprint": digest, "sources": sources}

    def _inputs(self, run_id, job_id, connection):
        try:
            return self._checked_inputs(run_id, job_id, connection)
        except (NotFoundError, ConflictError):
            return None
        except AppError as error:
            if error.code in {"fit_reassessment_unavailable", "fit_reassessment_changed",
                              "unsupported_posting_language", "requirements_consolidation_required"}:
                return None
            raise

    def preview(self, run_id, job_id):
        with self.database.connect() as connection:
            candidate = self._inputs(run_id, job_id, connection)
            latest = connection.execute(
                "SELECT run_id,status,error_code FROM app_action_runs WHERE action=? "
                "AND (payload_json::jsonb ->> 'run_id')=? AND (payload_json::jsonb ->> 'job_id')=? "
                "ORDER BY created_at DESC,run_id DESC LIMIT 1", (ACTION, run_id, job_id),
            ).fetchone()
        result = {"eligible": candidate is not None}
        if candidate is not None:
            old, _, expected = candidate
            result.update(runId=run_id, jobId=job_id, receiptId=old.receipt_id, expected=expected)
        if latest is not None:
            result["latestRun"] = {"runId": latest["run_id"], "status": latest["status"], "errorCode": latest["error_code"]}
        return result

    @staticmethod
    def _parse(payload):
        try:
            return ReassessmentInput.model_validate(payload)
        except ValidationError:
            raise AppError("fit_reassessment_invalid", "Review the previous receipt and acknowledge its unknown usage before starting a new assessment.", 422) from None

    def _require_approval(self, request, connection):
        candidate = self._inputs(request.run_id, request.job_id, connection)
        if candidate is None or candidate[0].receipt_id != request.receipt_id or candidate[2] != request.expected.model_dump():
            raise AppError("fit_reassessment_changed", "The reviewed receipt or its saved inputs changed. Review the current assessment again.", 409)
        return candidate[0]

    def scope(self, payload):
        return self._parse(payload).receipt_id

    def admit(self, run_id, payload, connection):
        request = self._parse(payload)
        self._require_approval(request, connection)
        self.preparation.fit.admit_assess(run_id, request.job_id, connection)

    async def run(self, context, payload):
        request = self._parse(payload)
        with self.database.connect() as connection:
            use_requirement_indices = self.preparation.fit.reassessment_uses_requirement_indices(context.run_id, connection)
            # An admitted replacement owns its own exact receipt. Recover it
            # through ordinary Fit replay and never surrender the old keys twice.
            already_dispatched = self.model.has_fit_qualification_for_run(
                context.run_id, initial_qualification_owner(context.run_id), connection,
            )
            receipt = None if already_dispatched else self._require_approval(request, connection)
        context.heartbeat({"jobId": request.job_id, "phase": "qualification"})
        with wait_for_model_capacity(context.cancelled, lane="scoring"):
            if receipt is None:
                result = await self._assess(context, request, use_requirement_indices=use_requirement_indices)
            else:
                with retire_fit_qualification(receipt):
                    result = await self._assess(context, request, use_requirement_indices=use_requirement_indices)
        return {**result, "reassessment": {"previousReceiptId": request.receipt_id, "previousUsageUnknown": True}}

    async def _assess(self, context, request, *, use_requirement_indices):
        return await self.preparation.fit.assess_job(
            request.job_id, expected_revision=0, prepare_wording=False, prepare_coverage=False,
            cancelled=context.cancelled, operation_id=context.run_id,
            use_requirement_indices=use_requirement_indices,
            expected_reassessment_sources=request.expected.sources.model_dump(),
        )
