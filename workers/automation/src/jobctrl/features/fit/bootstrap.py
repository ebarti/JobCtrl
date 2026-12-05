"""Explicit dependency composition; no optional legacy writer or SQL bridge."""

from pydantic import ValidationError

from jobctrl.app.contracts import Feature, Runtime
from jobctrl.app.errors import AppError
from jobctrl.app.model_capacity import retry_with_fresh_model_inputs, wait_for_model_capacity

from .http import AssessInput, CorrectInput, CoverageInput, RefreshInput, routes
from .qualification import (
    ASSESS_ACHIEVEMENT_WIRE, ASSESS_LITERAL_CITATION_WIRE, ASSESS_QUALIFICATION_WIRE, ASSESS_REQUIREMENT_SLOT_WIRE,
)
from .schema import ASSESS_ADMISSION_SCHEMA, DIRECT_REUSE_INDEX, QUALIFICATION_REPAIR_SCHEMA, REFRESH_SCHEMA, SCHEMA
from .service import FitService
from .storage import FitStore
from .association_storage import SCHEMA as ASSOCIATION_SCHEMA
from .current_wording_storage import SCHEMA as CURRENT_WORDING_SCHEMA
from .cohort_storage import SCHEMA as COHORT_SCHEMA


def build_feature(runtime: Runtime, **ports) -> Feature:
    profile = ports["profile"]
    requirements = ports["requirements"]
    runtime.database.initialize_feature("fit", SCHEMA)
    runtime.database.initialize_feature("fit_direct_reuse_index_v1", DIRECT_REUSE_INDEX)
    runtime.database.initialize_feature("fit_assess_admissions", ASSESS_ADMISSION_SCHEMA)
    runtime.database.initialize_feature("fit_qualification_repair_v1", QUALIFICATION_REPAIR_SCHEMA)
    runtime.database.initialize_feature("fit_refresh", REFRESH_SCHEMA)
    runtime.database.initialize_feature("fit_associations", ASSOCIATION_SCHEMA)
    runtime.database.initialize_feature("fit_current_wordings", CURRENT_WORDING_SCHEMA)
    runtime.database.initialize_feature("fit_initial_cohort_v1", COHORT_SCHEMA)
    store = FitStore(runtime.database, runtime.events, profile, requirements, runtime.settings)
    service = FitService(store=store, model=runtime.model,
                         profile=profile, requirements=requirements, settings=runtime.settings)
    if not runtime.database.read_only:
        store.upgrade_priority_scores(service.upgrade_priority_score)

    def admit_assess(run_id, payload, connection):
        job_id = payload.get("job_id")
        if not isinstance(job_id, str) or not job_id:
            raise AppError("fit_invalid_request", "Select a saved job to assess.", 422)
        service.admit_assess(run_id, job_id, connection)

    async def assess(context, payload):
        values = dict(payload)
        job_id = values.pop("job_id")
        arguments = AssessInput.model_validate(values).model_dump()
        wire = store.assess_wire(context.run_id)
        indexed_wires = {ASSESS_QUALIFICATION_WIRE, ASSESS_REQUIREMENT_SLOT_WIRE}
        if wire not in {None, ASSESS_ACHIEVEMENT_WIRE, ASSESS_LITERAL_CITATION_WIRE, *indexed_wires}:
            raise AppError("fit_assess_wire_changed", "The saved Fit action uses another qualification response schema.", 409)
        context.heartbeat({"jobId": job_id, "phase": "qualification"})
        with wait_for_model_capacity(context.cancelled, lane="scoring"):
            result = await service.assess_job(job_id, **arguments, cancelled=context.cancelled, operation_id=context.run_id,
                                              restrict_achievement_ids=True if wire is not None else None,
                                              restrict_citation_ids=wire in {ASSESS_LITERAL_CITATION_WIRE, *indexed_wires},
                                              use_citation_indices=wire in indexed_wires,
                                              use_requirement_indices=wire == ASSESS_REQUIREMENT_SLOT_WIRE)
        context.heartbeat({"jobId": job_id, "revision": result["score"]["revision"], "phase": "complete"})
        return result

    async def correct(context, payload):
        values = dict(payload)
        job_id = values.pop("job_id")
        arguments = CorrectInput.model_validate(values).model_dump()
        if context.cancelled():
            service._check_cancelled(context.cancelled)
        return service.correct_score(job_id, **arguments, operation_id=context.run_id)

    async def refresh_coverage(context, payload):
        values = dict(payload)
        job_id = values.pop("job_id")
        arguments = CoverageInput.model_validate(values).model_dump()

        def waiting(reason):
            with runtime.database.transaction() as connection:
                runtime.events.append(connection, "FitCoverageWaitingForCapacity", {"jobId": job_id, "reason": reason},
                                      feature="fit", aggregate_id=context.run_id, stage="wording_coverage")

        async def refresh_current():
            receipts = runtime.model.receipts_for_action(context.run_id, "fit.wording-coverage-grouped")
            return await service.refresh_coverage(job_id, **arguments, cancelled=context.cancelled, assessed_receipts=receipts)

        # Equivalent coverage shares an achievement's maintained wordings across jobs.
        async with runtime.model.coordinate_work([f"fit.coverage:{arguments['profile_id']}"], context.cancelled,
                                                 require_model_owner=False):
            return await retry_with_fresh_model_inputs("scoring", refresh_current, context.cancelled, on_wait=waiting)

    async def refresh(context, payload):
        arguments = RefreshInput.model_validate(payload).model_dump()
        return await service.refresh(operation_id=context.run_id, **arguments,
                                     cancelled=context.cancelled, heartbeat=context.heartbeat)

    def refresh_scope(payload):
        try:
            return RefreshInput.model_validate(payload).profile_id
        except (ValueError, TypeError, ValidationError):
            raise AppError("fit_invalid_request", "The Fit request has missing or invalid fields.", 422) from None

    def finalize_refresh(run_id, status, error_code, connection):
        service.interrupt_refresh(run_id, status, error_code, connection=connection)

    return Feature(name="fit", service=service, routes=routes(service), actions={
        "fit.assess": assess, "fit.correct": correct, "fit.refresh_coverage": refresh_coverage, "fit.refresh": refresh,
    }, action_scopes={"fit.refresh": refresh_scope}, action_finalizers={"fit.refresh": finalize_refresh},
        action_admissions={"fit.assess": admit_assess},
        action_versions={key: service.authority_version() for key in
                         ("fit.assess", "fit.correct", "fit.refresh_coverage", "fit.refresh")})
