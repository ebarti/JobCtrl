"""Explicit construction of recipe application and concrete adapters."""

from jobctrl.app.contracts import Feature, Runtime
from jobctrl.app.preparation import PreparationService
from jobctrl.app.preparation_http import build_routes
from jobctrl.app.preparation_fit_reassessment import ACTION as REASSESS_FIT, FitReassessment
from jobctrl.app.preparation_search_role import SearchRoleAdmission
from jobctrl.app.preparation_shared import SCHEMA as SHARED_SCHEMA, SharedAssessments
from jobctrl.app.preparation_wording import ACTION as RESUME_AFTER_CHOICE, SCHEMA as WORDING_WAITS, InitialWordingDrafts
from jobctrl.app.preparation_store import SCHEMA, PreparationStore


def build_feature(runtime: Runtime, *, profile, jobs, requirements, fit, resumes,
                  discovery=None, **_ports) -> Feature:
    runtime.database.initialize_feature("preparation", SCHEMA)
    runtime.database.initialize_feature("shared_assessment", SHARED_SCHEMA)
    checkpoints = PreparationStore(runtime.database, runtime.events, requirements.record_cohort_attempts)
    service = PreparationService(
        checkpoints, runtime.settings.snapshot,
        profile=profile, jobs=jobs, requirements=requirements, fit=fit,
        resumes=resumes, discovery=discovery,
    )
    service.shared = SharedAssessments(runtime.database, service)
    service.search_roles = SearchRoleAdmission(service, runtime.database)
    waits_available = runtime.database.initialize_feature("preparation_wording_waits_v1", WORDING_WAITS)
    service.wording_drafts = InitialWordingDrafts(service, runtime.database, waits_available)
    if discovery is not None and discovery.chrome_capture is not None:
        discovery.chrome_capture.bind_assessment(service.chrome_assessment_target, service.defer_chrome_assessment)

    def admit(run_id, payload, connection):
        service.admit(run_id, payload, runtime.settings.snapshot(connection), connection)

    reassessment = FitReassessment(service, runtime.database, runtime.model)
    return Feature("preparation", service, build_routes(service, reassessment),
                   {"preparation.run": service.run, "preparation.retry": service.retry,
                    "preparation.assess_discovered": service.assess_discovered, RESUME_AFTER_CHOICE: service.wording_drafts.run, REASSESS_FIT: reassessment.run},
                   action_scopes={REASSESS_FIT: reassessment.scope},
                   action_finalizers={"preparation.run": service.finalize, "preparation.retry": service.finalize,
                                      "preparation.assess_discovered": service.finalize_discovered, RESUME_AFTER_CHOICE: service.wording_drafts.finalize},
                   action_versions={"preparation.run": "search-jobs-v1", "preparation.retry": "search-jobs-v1",
                                    "preparation.assess_discovered": "search-jobs-v1", RESUME_AFTER_CHOICE: "approved-initial-draft-v1", REASSESS_FIT: "retired-fit-index-v1"},
                   action_admissions={"preparation.run": admit, "preparation.retry": service.admit_retry,
                                      REASSESS_FIT: reassessment.admit})
