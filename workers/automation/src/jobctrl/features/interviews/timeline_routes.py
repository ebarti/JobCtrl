"""Job-scoped schedule and actual-question routes."""

from pydantic import TypeAdapter
from starlette.responses import JSONResponse
from starlette.routing import Route

from jobctrl.app.http import json_object
from jobctrl.features.interviews.rounds import Identifier


def timeline_routes(service):
    identifier = TypeAdapter(Identifier)
    root = "/v1/jobs/{jobId}/interview-timeline"

    async def index(request):
        return JSONResponse(service.list(request.path_params["jobId"]))

    async def interviewer_choices(request):
        return JSONResponse(service.interviewer_choices(request.path_params["jobId"]))

    async def detail(request):
        path = request.path_params
        round_id = identifier.validate_python(path["roundId"])
        if request.method == "PUT":
            return JSONResponse(service.save(path["jobId"], round_id, await json_object(request)))
        return JSONResponse(service.get(path["jobId"], round_id, path.get("revision")))

    async def occurrence(request):
        path = request.path_params
        round_id = identifier.validate_python(path["roundId"])
        occurrence_id = identifier.validate_python(path["occurrenceId"])
        return JSONResponse(service.record(path["jobId"], round_id, occurrence_id, await json_object(request)))

    return (Route(root, index, methods=["GET"]),
            Route(root + "/options/contacts", interviewer_choices, methods=["GET"]),
            Route(root + "/{roundId}", detail, methods=["GET", "PUT"]),
            Route(root + "/{roundId}/revisions/{revision:int}", detail, methods=["GET"]),
            Route(root + "/{roundId}/questions/{occurrenceId}", occurrence, methods=["PUT"]))
