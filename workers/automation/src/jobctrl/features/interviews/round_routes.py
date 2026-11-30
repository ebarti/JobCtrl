"""Private job-scoped workbook commands and revision reads."""

from pydantic import TypeAdapter
from starlette.responses import JSONResponse
from starlette.routing import Route

from jobctrl.app.http import json_object
from jobctrl.features.interviews.rounds import Identifier, RoundService


def round_routes(interviews):
    service = RoundService(interviews)
    identifier = TypeAdapter(Identifier)
    prefix = "/v1/jobs/{jobId}/interview-rounds"

    async def index(request):
        return JSONResponse(service.list(request.path_params["jobId"]))

    async def detail(request):
        path = request.path_params
        round_id = identifier.validate_python(path["roundId"])
        if request.method == "PUT":
            result = service.save(path["jobId"], round_id, await json_object(request))
        else:
            result = service.get(path["jobId"], round_id, path.get("revision"))
        return JSONResponse(result)

    return (Route(prefix, index, methods=["GET"]),
            Route(prefix + "/{roundId}", detail, methods=["GET", "PUT"]),
            Route(prefix + "/{roundId}/revisions/{revision:int}", detail, methods=["GET"]))
