"""HTTP reads for the preparation application."""

from starlette.responses import JSONResponse
from starlette.routing import Route

from jobctrl.app.errors import AppError
from jobctrl.app.preparation import PreparationService
from jobctrl.app.preparation_search_progress import search_progress


def build_routes(service: PreparationService, reassessment) -> tuple[Route, ...]:
    async def listing(request):
        raw = request.query_params.get("limit", "100")
        if not raw.isdecimal() or len(raw) > 4:
            raise AppError("invalid_pagination", "Use a run limit from 1 to 1,000.")
        return JSONResponse(service.list_runs(int(raw)))

    async def detail(request):
        run_id = request.path_params["run_id"]
        if request.query_params.get("view") == "search-progress":
            return JSONResponse(search_progress(service, run_id))
        return JSONResponse(service.get_run(run_id))

    async def preview_reassessment(request):
        return JSONResponse(reassessment.preview(request.path_params["run_id"], request.path_params["job_id"]))

    return (
        Route("/v1/preparation/runs", listing, methods=["GET"]),
        Route("/v1/preparation/runs/{run_id}", detail, methods=["GET"]),
        Route("/v1/preparation/runs/{run_id}/jobs/{job_id}/fit-reassessment", preview_reassessment, methods=["GET"]),
    )
