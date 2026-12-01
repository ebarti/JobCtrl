"""Opt-in MCP stdio adapter for the workspace's saved posting metadata."""

from __future__ import annotations

import asyncio
import json
from hmac import compare_digest
from pathlib import Path

from pydantic import BaseModel, ConfigDict, Field, ValidationError
from sqlalchemy.exc import SQLAlchemyError

from jobctrl.app.database import Database
from jobctrl.app.errors import AppError, NotFoundError
from jobctrl.features.jobs.repository import (
    EXTERNAL_POSTING_FIELD_LIMIT,
    EXTERNAL_POSTING_SEARCH_FIELDS,
    PostgresJobsRepository,
)


class SearchJobs(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, hide_input_in_errors=True)

    q: str = Field(default="", max_length=120, description="Literal text in the exposed posting metadata.")
    limit: int = Field(default=10, ge=1, le=25)
    offset: int = Field(default=0, ge=0, le=100_000)


class GetJobDetail(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, hide_input_in_errors=True)

    job_id: str = Field(min_length=1, max_length=128, pattern=r"^[a-zA-Z0-9_-]+$",
                        description="A saved job ID returned by search_jobs.")


_TOOLS = {
    "search_jobs": (SearchJobs, "Search visible saved jobs by title, company, location or source."),
    "get_job_detail": (GetJobDetail, "Read recorded posting metadata and its current source revision."),
}


def _metadata(posting):
    return {
        "job_id": posting["job_id"],
        **{field: posting[field][:EXTERNAL_POSTING_FIELD_LIMIT] for field in EXTERNAL_POSTING_SEARCH_FIELDS},
    }


def _detail(posting):
    return {
        **_metadata(posting),
        "source_revision": posting["source_revision"],
        "observed_at": posting["observed_at"],
        "active_state": posting["active_state"],
        "salary": posting["salary"][:EXTERNAL_POSTING_FIELD_LIMIT],
    }


async def _serve(database):
    from mcp.server.lowlevel import Server
    from mcp.server.stdio import stdio_server
    from mcp.types import CallToolResult, ListToolsResult, TextContent, Tool, ToolAnnotations

    jobs = PostgresJobsRepository(database, events=None)
    annotations = ToolAnnotations(readOnlyHint=True, destructiveHint=False, idempotentHint=True, openWorldHint=False)

    def refused(message):
        return CallToolResult(isError=True, content=[TextContent(type="text", text=message)])

    async def list_tools():
        return [
            Tool(name=name, description=description, inputSchema=arguments.model_json_schema(), annotations=annotations)
            for name, (arguments, description) in _TOOLS.items()
        ]

    async def call_tool(name, arguments):
        definition = _TOOLS.get(name)
        if definition is None:
            return refused("Unknown saved-jobs tool.")
        try:
            request = definition[0].model_validate(arguments)
        except ValidationError:
            return refused("Invalid saved-jobs tool arguments.")
        try:
            with database.connect() as connection:
                connection.execute("SET LOCAL statement_timeout TO '5s'")
                if isinstance(request, GetJobDetail):
                    return _detail(jobs.external_posting(request.job_id, connection=connection))
                result = jobs.list_external_postings(request.q, limit=request.limit, offset=request.offset,
                                                     connection=connection)
            return {
                "jobs": [_metadata(posting) for posting in result["jobs"]],
                "total": result["total"],
                "limit": result["limit"],
                "offset": result["offset"],
            }
        except NotFoundError:
            return refused("The saved job does not exist.")
        except AppError as error:
            if error.code == "workspace_changed" or error.code == "workspace_restore_mismatch":
                return refused("The selected database changed. Verify its identity and restart the bridge.")
            return refused("The saved-jobs workspace is unavailable.")
        except (SQLAlchemyError, KeyError, TypeError, ValueError):
            return refused("The saved-jobs workspace is unavailable.")

    if hasattr(Server, "list_tools"):
        server = Server("jobctrl-saved-jobs")
        server.list_tools()(list_tools)
        server.call_tool(validate_input=False)(call_tool)
    else:
        async def list_registered_tools(_context, _params):
            return ListToolsResult(tools=await list_tools())

        async def call_registered_tool(_context, params):
            result = await call_tool(params.name, params.arguments or {})
            if isinstance(result, CallToolResult):
                return result
            return CallToolResult(
                content=[TextContent(type="text", text=json.dumps(result, indent=2))],
                structuredContent=result,
            )

        server = Server("jobctrl-saved-jobs", on_list_tools=list_registered_tools, on_call_tool=call_registered_tool)

    async with stdio_server() as (reader, writer):
        await server.run(reader, writer, server.create_initialization_options())


def run(workspace: Path, expected_database_id: str) -> None:
    try:
        from mcp.server.lowlevel import Server  # noqa: F401
    except ImportError:
        raise AppError("jobs_mcp_dependency_required", "Install the JobCtrl jobs-mcp extra to use the bridge.", 503) from None

    database = Database.open_existing(workspace)
    try:
        if not compare_digest(database.instance_id, expected_database_id):
            raise AppError("workspace_changed", "The selected database does not match the saved identity.", 409)
        asyncio.run(_serve(database))
    finally:
        database.close()
