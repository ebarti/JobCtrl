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
