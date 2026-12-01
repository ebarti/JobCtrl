"""Rehearsal, post-round source review, and explicit provider-backed feedback."""

from pydantic import TypeAdapter
from starlette.responses import JSONResponse
from starlette.routing import Route

from jobctrl.app.errors import AppError
from jobctrl.app.http import json_object
from jobctrl.features.interviews.coaching import ACTION, ReviewTarget, digest
from jobctrl.features.interviews.debrief import PostRoundDebrief
from jobctrl.features.interviews.rounds import Identifier, _job_id

_id = TypeAdapter(Identifier)


def practice_routes(practice, coaching):
    debrief = PostRoundDebrief(practice)
    base = "/v1/jobs/{jobId}/interview-rounds/{roundId}/revisions/{revision:int}"

    def edition(request):
        p = request.path_params
        return (_job_id(p["jobId"]), _id.validate_python(p["roundId"]), p["revision"])

    async def sessions(request):
        return JSONResponse(practice.list_sessions(edition(request)))

    async def rehearsal(request):
        key = (*edition(request), _id.validate_python(request.path_params["sessionId"]))
        if request.method == "GET":
            return JSONResponse(practice.read_session(key))
        payload = await json_object(request)
        result = practice.start(key, payload) if request.method == "PUT" else practice.transition(key, payload)
        return JSONResponse(result)

    async def post_round(request):
        key = edition(request)
        if request.method == "PUT":
            return JSONResponse(debrief.save(key, await json_object(request)))
        return JSONResponse(debrief.read(key, request.path_params.get("version")))

    async def review(request):
        job, round_id, revision = edition(request)
        p = request.path_params
        values = dict(jobId=job, roundId=round_id, workbookRevision=revision, sourceVersion=p["version"],
                      subject="rehearsal" if "sessionId" in p else "debrief", sessionId=p.get("sessionId"))
        if request.method == "GET":
            return JSONResponse(coaching.read(ReviewTarget(**values, reviewNumber=1)))
        body = await json_object(request)
        if set(body) != {"reviewNumber"}:
            raise AppError("invalid_review_request", "Supply the next review number.")
        target = ReviewTarget(**values, reviewNumber=body["reviewNumber"]).model_dump()
        receipt = await request.app.state.application.submit(ACTION, target,
                    idempotency_key="interview-review:" + digest(target), request_id=request.state.request_id)
        return JSONResponse(receipt, status_code=202)

    return (Route(base + "/rehearsals", sessions),
            Route(base + "/rehearsals/{sessionId}", rehearsal, methods=["GET", "PUT", "POST"]),
            Route(base + "/debrief", post_round, methods=["GET", "PUT"]),
            Route(base + "/debrief/{version:int}", post_round),
            Route(base + "/rehearsals/{sessionId}/answers/{version:int}/reviews", review, methods=["GET", "POST"]),
            Route(base + "/debrief/{version:int}/reviews", review, methods=["GET", "POST"]))
