"""Explicit Interviews feature composition and public HTTP routes."""

from starlette.responses import JSONResponse
from starlette.routing import Route

from jobctrl.app.contracts import Feature
from jobctrl.app.http import json_object
from jobctrl.features.interviews.coaching import ACTION, RoundCoaching
from jobctrl.features.interviews.practice_routes import practice_routes
from jobctrl.features.interviews.practice_storage import SCHEMA as PRACTICE_SCHEMA
from jobctrl.features.interviews.rehearsal import RoundPractice
from jobctrl.features.interviews.domain.practice_sets import practice_index, practice_playbook, practice_set
from jobctrl.features.interviews.round_routes import round_routes
from jobctrl.features.interviews.schema import ROUND_SCHEMA, RUN_SCHEMA, SCHEMA
from jobctrl.features.interviews.repository import PostgresInterviewRepository
from jobctrl.features.interviews.service import InterviewService
from jobctrl.features.interviews.timeline import SCHEMA as TIMELINE_SCHEMA
from jobctrl.features.interviews.timeline import InterviewTimeline
from jobctrl.features.interviews.timeline_routes import timeline_routes


def build_feature(runtime, *, profile, jobs, requirements=None, fit=None, resumes=None, contacts=None, **_ports):
    runtime.database.initialize_feature("interviews", SCHEMA)
    runtime.database.initialize_feature("interviews_runs", RUN_SCHEMA)
    runtime.database.initialize_feature("interview_rounds_v1", ROUND_SCHEMA)
    runtime.database.initialize_feature("interview_practice_v1", PRACTICE_SCHEMA)
    runtime.database.initialize_feature("interview_timeline_v1", TIMELINE_SCHEMA)
    service = InterviewService(PostgresInterviewRepository(runtime.database, runtime.events, runtime.workspace),
                               model=runtime.model, profile=profile, jobs=jobs, requirements=requirements, fit=fit, resumes=resumes)

    practice = RoundPractice(service)
    coaching = RoundCoaching(practice)

    async def practice_sets(request):
        return JSONResponse(practice_index())

    async def playbook(request):
        return JSONResponse(practice_playbook())

    async def read_practice_set(request):
        return JSONResponse(practice_set(request.path_params["setId"]))

    async def catalog(request):
        return JSONResponse(service.catalog(dict(request.query_params)))

    async def question(request):
        return JSONResponse(service.question(request.path_params["questionId"]))

    async def history(request):
        return JSONResponse(service.history(request.path_params["jobId"], dict(request.query_params)))

    async def latest(request):
        return JSONResponse(service.latest(request.path_params["jobId"]))

    async def provenance(request):
        return JSONResponse(service.provenance(request.path_params["jobId"], request.path_params["generation"]))

    async def notes(request):
        return JSONResponse(service.notes(request.path_params["jobId"], dict(request.query_params)))

    async def save_note(request):
        return JSONResponse(service.save_note(request.path_params["jobId"], await json_object(request)))

    async def submit(request):
        body = await json_object(request) if await request.body() else {}
        payload = service.validate_generation(request.path_params["jobId"], body)
        receipt = await request.app.state.application.submit("interviews.generate", payload,
                    idempotency_key=request.headers.get("idempotency-key"), request_id=request.state.request_id)
        return JSONResponse(receipt, status_code=202)

    routes = (Route("/v1/interviews/practice-sets", practice_sets, methods=["GET"]),
              Route("/v1/interviews/practice-playbook", playbook, methods=["GET"]),
              Route("/v1/interviews/practice-sets/{setId}", read_practice_set, methods=["GET"]),
              Route("/v1/interviews/catalog", catalog, methods=["GET"]),
              Route("/v1/interviews/questions/{questionId}", question, methods=["GET"]),
              Route("/v1/jobs/{jobId}/interview-prep", latest, methods=["GET"]),
              Route("/v1/jobs/{jobId}/interview-prep/history", history, methods=["GET"]),
              Route("/v1/jobs/{jobId}/interview-prep/{generation:int}/provenance", provenance, methods=["GET"]),
              Route("/v1/jobs/{jobId}/interview-notes", notes, methods=["GET"]),
              Route("/v1/jobs/{jobId}/interview-notes", save_note, methods=["POST"]),
              Route("/v1/jobs/{jobId}/actions/generate-interview-prep", submit, methods=["POST"]))
    return Feature(name="interviews", service=service, routes=routes + round_routes(service) + practice_routes(practice, coaching)
                   + timeline_routes(InterviewTimeline(service, contacts)),
                   actions={"interviews.generate": service.generate, ACTION: coaching.run},
                   action_scopes={ACTION: coaching.scope}, action_admissions={ACTION: coaching.admit},
                   action_finalizers={ACTION: coaching.finish},
                   action_versions={"interviews.generate": "requirements-v2", ACTION: "round-review-v1"})
