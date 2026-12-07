"""Public Requirements regression using real credential reuse and the pinned Codex SDK."""

from __future__ import annotations

import asyncio
import json
import os
from pathlib import Path
import runpy
import shlex
import sys
import tempfile
from unittest.mock import patch

import httpx

from jobctrl.app.bootstrap import create_application
from jobctrl.app.http import create_http_app
from jobctrl.app.model_providers import close_provider_runtimes
from jobctrl.app.security import CapabilityToken


_APP_SERVER = r"""
import json
import os
from pathlib import Path
import sys

root = Path(__file__).resolve().parent
assert Path(os.environ["CODEX_HOME"]).resolve() == root / "codex_home"
assert (root / "codex_home" / "auth.json").read_bytes() == (root / "cli" / "auth.json").read_bytes()
account = {"type": "chatgpt", "email": None, "planType": "plus"}
for line in sys.stdin:
    request = json.loads(line)
    method = request.get("method")
    if "id" not in request:
        assert method == "initialized"
        continue
    refresh = (request.get("params") or {}).get("refreshToken")
    if method != "initialize":
        with (root / "native-requests.jsonl").open("a") as log:
            log.write(json.dumps([method, refresh]) + "\n")
    response = {"jsonrpc": "2.0", "id": request["id"]}
    if method == "initialize":
        response["result"] = {"userAgent": "codex/0.171.0", "serverInfo": {"name": "codex", "version": "0.171.0"}}
    elif method == "account/read":
        mode = (root / "account-mode").read_text()
        available = mode == "ready" or (mode == "refresh" and refresh is True)
        response["result"] = {"account": account if available else None, "requiresOpenaiAuth": True}
    else:
        response["error"] = {"code": -32000, "message": "Controlled native thread refusal"}
    print(json.dumps(response), flush=True)
"""


_TERMINAL_APP_SERVER = r"""
import json
from pathlib import Path
import sys

kind = sys.argv[1]
cwd = str(Path.cwd())
turn_id = "00000000-0000-7000-8000-000000000002"
thread_id = "00000000-0000-7000-8000-000000000001"
foreign_thread_id = "00000000-0000-7000-8000-000000000099"

def emit(message):
    print(json.dumps({"jsonrpc": "2.0", **message}), flush=True)

for line in sys.stdin:
    call = json.loads(line)
    method = call["method"]
    if method == "initialized":
        continue
    if method == "initialize":
        emit({"id": call["id"], "result": {
            "userAgent": "codex/0.171.0", "serverInfo": {"name": "codex", "version": "0.171.0"},
        }})
    elif method == "thread/start":
        thread = {
            "cliVersion": "0.171.0", "createdAt": 0, "cwd": cwd, "ephemeral": True, "id": thread_id,
            "modelProvider": "openai", "preview": "", "sessionId": thread_id, "source": "appServer",
            "status": {"type": "idle"}, "turns": [], "updatedAt": 0,
        }
        emit({"id": call["id"], "result": {
            "approvalPolicy": "never", "approvalsReviewer": "user", "cwd": cwd, "model": "synthetic-model",
            "modelProvider": "openai", "sandbox": {"type": "readOnly"}, "thread": thread,
        }})
    elif method == "turn/start":
        turn = {"id": turn_id, "status": "inProgress", "items": []}
        emit({"id": call["id"], "result": {"turn": turn}})
        emit({"method": "turn/started", "params": {"threadId": thread_id, "turn": turn}})
        body = json.dumps({"error": {
            "type": "invalid_request_error", "code": "invalid_json_schema",
            "param": "text.format.schema", "message": "fixture-private-message",
        }})
        specific_terminal = kind in {"schema_untagged_notice", "schema_generic_notice"}
        if specific_terminal or kind in {"schema", "complementary_schema", "retryable_event", "foreign_event"}:
            wrapped = body if specific_terminal or kind == "complementary_schema" else (
                "unexpected status 400 Bad Request: " + body + ", url: https://fixture-private.example/"
            )
            notice_error = {"message": wrapped}
            if kind != "schema_untagged_notice":
                notice_error["codexErrorInfo"] = "other"
            emit({"method": "error", "params": {
                "threadId": foreign_thread_id if kind == "foreign_event" else thread_id, "turnId": turn_id,
                "willRetry": kind == "retryable_event", "error": notice_error,
            }})
        notice_codes = {
            "typed_context": "contextWindowExceeded", "typed_rate": "rateLimitExceeded",
            "typed_overload": "serverOverloaded", "typed_conflict": "rateLimitExceeded",
        }
        if kind in notice_codes:
            emit({"method": "error", "params": {
                "threadId": thread_id, "turnId": turn_id, "willRetry": False,
                "error": {"message": "", "codexErrorInfo": notice_codes[kind]},
            }})
        if kind == "notice_output_validation":
            emit({"method": "error", "params": {
                "threadId": thread_id, "turnId": turn_id, "willRetry": False,
                "error": {"message": "invalid structured output", "codexErrorInfo": "other"},
            }})
        terminal_messages = {
            "upstream_stream": "stream disconnected before completion: idle timeout waiting for SSE",
            "empty_request_refusal": "unexpected status 400 Bad Request: Unknown error",
            "complementary_schema": "unexpected status 400 Bad Request: Generic rejection",
            "private_unknown": json.dumps({"error": {"code": "fixture-private-code", "type": "fixture-private-type"}}),
            "embedded_schema": "fixture-private-prefix " + body + " fixture-private-suffix",
            "embedded_unknown": "fixture-private-prefix " + json.dumps(
                {"error": {"code": "fixture-private-code", "type": "invalid_request_error"}}
            ),
        }
        terminal_code = "unauthorized" if kind == "typed_conflict" else "other"
        if specific_terminal:
            terminal_code = "badRequest"
            terminal_messages[kind] = "unexpected status 400 Bad Request: Generic rejection"
        failed = {"message": terminal_messages.get(kind, ""), "codexErrorInfo": terminal_code}
        emit({"method": "turn/completed", "params": {
            "threadId": thread_id, "turn": {**turn, "status": "failed", "error": failed},
        }})
    else:
        raise AssertionError(method)
"""


async def check_terminal_diagnostics():
    from openai_codex import AsyncCodex, CodexConfig
    from jobctrl.app.provider_support.codex_turn import run_codex_turn
    from jobctrl.app.provider_support.errors import ProviderCallError

    with tempfile.TemporaryDirectory(prefix="jobctrl-codex-terminal-fixture-") as directory:
        server = Path(directory) / "native.py"
        server.write_text(_TERMINAL_APP_SERVER)
        specific_terminal = {"schema_untagged_notice", "schema_generic_notice"}
        cases = (
            "schema", "embedded_schema", "complementary_schema", "retryable_event", "foreign_event", "upstream_stream",
            "empty_request_refusal", "private_unknown", "embedded_unknown", "notice_output_validation",
            *sorted(specific_terminal),
        )
        typed_cases = {
            "typed_context": ("context_window_exceeded", False),
            "typed_rate": ("rate_limit_exceeded", True),
            "typed_overload": ("server_overloaded", True),
            "typed_conflict": ("unauthorized", False),
        }
        for case in (*cases, *typed_cases):
            configuration = CodexConfig(
                codex_bin=sys.executable, launch_args_override=(sys.executable, str(server), case),
                cwd=directory, env={"HOME": directory, "CODEX_HOME": directory},
            )
            async with asyncio.timeout(10), AsyncCodex(config=configuration) as sdk:
                thread = await sdk.thread_start(ephemeral=True)
                try:
                    await run_codex_turn(thread, "Controlled payload", model="synthetic-model",
                                         operation="fit.qualification-batch", run_kwargs={})
                except ProviderCallError as error:
                    envelope = error.envelope.to_dict()
                    assert "fixture-private" not in str(error) and "fixture-private" not in str(envelope)
                    assert envelope["turn_status"] == "failed"
                    if case in typed_cases:
                        code, retryable = typed_cases[case]
                        assert envelope["code"] == envelope["codex_error_code"] == code
                        assert envelope["retryable"] is retryable
                        assert "upstream_outcome" not in envelope
                    else:
                        assert envelope["codex_error_code"] == ("bad_request" if case in specific_terminal else "other")
                    if case in specific_terminal or case in {"schema", "embedded_schema", "complementary_schema"}:
                        assert envelope["code"] == "invalid_json_schema"
                        assert envelope["upstream_error_type"] == "invalid_request_error"
                        assert envelope["validation_layer"] == "output_schema_request"
                        if case != "embedded_schema":
                            assert envelope["http_status"] == 400
                            assert envelope["upstream_outcome"] == "http_rejection"
                        else:
                            assert "http_status" not in envelope
                            assert envelope["upstream_outcome"] == "error_response"
                    elif case == "empty_request_refusal":
                        assert envelope["http_status"] == 400
                        assert envelope["upstream_outcome"] == "http_rejection"
                        assert "upstream_error_code" not in envelope
                    elif case == "upstream_stream":
                        assert envelope["upstream_outcome"] == "transport_loss"
                        assert envelope["upstream_error_code"] == "sse_idle_timeout"
                        assert "http_status" not in envelope
                    elif case == "notice_output_validation":
                        assert envelope["code"] == "invalid_structured_output"
                        assert envelope["validation_layer"] == "output_schema_response"
                        assert "upstream_outcome" not in envelope
                    elif case not in typed_cases:
                        assert envelope["code"] == "other"
                        assert "upstream_outcome" not in envelope
                    print(f"PASS terminal diagnostics: {case}")
                else:
                    raise AssertionError(case)


async def check_account_gate(workspace: Path, database_url: str, *, refresh_succeeds: bool) -> None:
    workspace.mkdir(mode=0o700)
    cli_home = workspace / "cli"
    cli_home.mkdir(mode=0o700)
    auth = cli_home / "auth.json"
    auth.write_text(json.dumps({"auth_mode": "chatgpt", "tokens": {"access_token": "fixture-only"}}))
    auth.chmod(0o600)
    mode = workspace / "account-mode"
    mode.write_text("ready")
    server = workspace / "codex-app-server.py"
    server.write_text(_APP_SERVER)
    cli = workspace / "codex"
    cli.write_text(f"#!/bin/sh\nexec {shlex.quote(sys.executable)} -I -B {shlex.quote(str(server))} \"$@\"\n")
    cli.chmod(0o700)

    environment = {
        "HOME": str(workspace), "USERPROFILE": str(workspace), "CODEX_HOME": str(cli_home),
        "JOBCTRL_DIR": str(workspace), "JOBCTRL_DATABASE_URL": database_url, "JOBCTRL_CODEX_BIN": str(cli),
    }
    with patch.dict(os.environ, environment, clear=True):
        try:
            app = create_application(workspace, enabled_features={"jobs", "requirements"})
            settings = app.runtime.settings.snapshot()
            app.runtime.settings.update({"dailyBudgetUsd": 0}, expected_revision=settings["revision"])
            token = CapabilityToken(app.runtime.workspace).read_or_create()
            transport = httpx.ASGITransport(app=create_http_app(app), client=("127.0.0.1", 0))
            async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8787",
                                         headers={"Authorization": f"Bearer {token}"}) as client:
                enrolled = await client.post("/v1/providers/codex/verify", json={})
                assert enrolled.status_code == 200 and enrolled.json()["ok"], enrolled.json()
                assert (workspace / "codex_home" / "auth.json").read_bytes() == auth.read_bytes()
                mode.write_text("refresh" if refresh_succeeds else "unavailable")
                response = await client.post("/v1/requirements/consolidate", json={"expected_catalog_revision": 0})

            code = "model_provider_failed" if refresh_succeeds else "model_credentials_unavailable"
            assert response.status_code == (502 if refresh_succeeds else 503), response.json()
            assert response.json()["error"]["code"] == code
            requests = [
                json.loads(line) for line in (workspace / "native-requests.jsonl").read_text().splitlines()
            ]
            expected = [["account/read", False], ["account/read", False], ["account/read", True]]
            if refresh_succeeds:
                expected.append(["thread/start", None])
            assert requests == expected, requests
            with app.runtime.database.connect() as connection:
                receipt, = connection.execute("SELECT status,provider_started,error_code FROM app_model_calls")
                assert tuple(receipt) == ("failed", 0, code)
                assert connection.execute("SELECT revision FROM requirements_catalog").fetchone()[0] == 0
                assert connection.execute("SELECT COUNT(*) FROM requirements_reconciliations").fetchone()[0] == 0
            print(f"PASS managed refresh {'allowed a native thread' if refresh_succeeds else 'blocked before any native thread'}")
        finally:
            await asyncio.to_thread(close_provider_runtimes)


if __name__ == "__main__":
    asyncio.run(check_terminal_diagnostics())
    PostgresFixture = runpy.run_path(str(Path(__file__).with_name("native-credentials-e2e.py")))["PostgresFixture"]
    postgres_bin = Path(os.environ["JOBCTRL_POSTGRES_BIN_DIR"]).resolve(strict=True)
    with tempfile.TemporaryDirectory(prefix="jobctrl-codex-account-gate-") as directory:
        root = Path(directory).resolve()
        fixture = PostgresFixture(root, postgres_bin)
        try:
            fixture.start()
            for refresh_succeeds in (False, True):
                asyncio.run(check_account_gate(root / f"workspace-{refresh_succeeds}", fixture.new_database(),
                                               refresh_succeeds=refresh_succeeds))
        finally:
            fixture.close()
