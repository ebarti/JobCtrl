"""Explicit Resumes adapter construction; no alternate legacy business writer."""

from __future__ import annotations

from asyncio import to_thread
import os

from jobctrl.app.contracts import Feature, Runtime
from jobctrl.app.errors import AppError
from jobctrl.app.synthetic import synthetic_boundary

from . import locales, positioning, selection
from .domain import ResumeError
from .http import routes
from .renderer import ResumeRenderer
from .repository import PostgresResumeRepository
from .schema import POSITIONING_SCHEMA, SCHEMA, WORDING_REFRESH_SCHEMA
from .service import ResumesService
from .templates import Templates
from .opener import ArtifactOpener


def build_feature(runtime: Runtime, **ports) -> Feature:
    for name in ("profile", "fit", "requirements"):
        if ports.get(name) is None:
            raise RuntimeError(f"Resumes requires the public {name} service.")
    runtime.database.initialize_feature("resumes", SCHEMA)
    runtime.database.initialize_feature("resumes_positioning_v1", POSITIONING_SCHEMA)
    refresh_available = runtime.database.initialize_feature("resumes_wording_refresh_v1", WORDING_REFRESH_SCHEMA)
    repository = PostgresResumeRepository(runtime, refresh_available=refresh_available)
    renderer = ports.get("renderer")
    if renderer is None and not runtime.database.read_only:
        renderer = ResumeRenderer(
            runtime.workspace, browser_executable=os.environ.get("JOBCTRL_CHROMIUM_EXECUTABLE"),
            file_intent=repository.record_file_intent, file_abandon=repository.abandon_file_intent)
    opener_executable = os.environ.get("JOBCTRL_ARTIFACT_OPEN_EXECUTABLE")
    if opener_executable and synthetic_boundary(runtime.workspace) is None:
        raise AppError("artifact_open_override_unowned", "The external test opener requires an owned synthetic workspace.", 503)
    service = ResumesService(repository=repository, profile=ports["profile"], fit=ports["fit"],
                             requirements=ports["requirements"], model=ports.get("model", runtime.model),
                             settings=runtime.settings, jobs=ports.get("jobs"),
                             renderer=renderer, templates=Templates(repository, renderer),
                             artifact_opener=ports.get("artifact_opener") or ArtifactOpener(
                                 opener_executable))
    if jobs := ports.get("jobs"):
        jobs.search_visibility_guards.append(repository.has_job_document)
    if not runtime.database.read_only:
        service.recover_orphaned_files()

    def action(method, *, asynchronous=False):
        async def execute(context, payload):
            if context.cancelled():
                raise AppError("action_cancelled", "The resume action was cancelled.", 409)
            context.heartbeat({"feature": "resumes"})
            try:
                payload = dict(payload)
                if {"_expected_profile_inputs", "_fixed_fit_revision", "_draft_fit_binding", "_initial_draft_guard"}.intersection(payload):
                    raise ResumeError("invalid_resume_request")
                if method.__name__ in {"compose", "render", "review"}:
                    payload.setdefault("operation_id", context.run_id)
                    if method.__name__ != "review":
                        payload["cancelled"] = context.cancelled
                result = await method(**payload) if asynchronous else await to_thread(method, **payload)
                return {"ok": True, "resume": result}
            except ResumeError as exc:
                raise AppError(exc.code, str(exc), 409 if "conflict" in exc.code else 422) from None
        return execute

    async def locale_generate(**payload):
        return await locales.generate(service, **payload)

    async def locale_review(**payload):
        return await locales.review(service, **payload)

    async def refresh_wording(context, payload):
        context.heartbeat({"feature": "resumes", "stage": "wording_refresh"})
        result = await to_thread(service.wording_refresh.run, payload["resume_id"], context.run_id, context.cancelled)
        if result["status"] in {"failed", "conflict"}:
            raise AppError(result["failure_code"], "The draft update needs attention. The previous PDF is retained.", 409)
        return result

    async def positioning_generate(context, payload):
        context.heartbeat({"feature": "resumes"})
        return await positioning.generate(service, payload, context)

    return Feature(name="resumes", service=service, routes=routes(service), actions={
        "resumes.positioning_generate": positioning_generate,
        "resumes.refresh_wording": refresh_wording,
        "resumes.compose": action(service.compose), "resumes.render": action(service.render),
        "resumes.review": action(service.review, asynchronous=True),
        "resumes.locale_generate": action(locale_generate, asynchronous=True),
        "resumes.locale_review": action(locale_review, asynchronous=True),
    }, action_finalizers={"resumes.refresh_wording": service.wording_refresh.finalize}, action_versions={
        "resumes.refresh_wording": selection.POLICY,
        "resumes.compose": selection.POLICY + ":" + ports["fit"].authority_version(),
        "resumes.review": ports["fit"].authority_version(),
        "resumes.render": "requirements-v2",
        "resumes.locale_generate": "requirements-v2",
        "resumes.locale_review": "requirements-v2",
        "resumes.positioning_generate": positioning.VERSION,
    })
