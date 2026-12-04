"""Verify metering and execution separately through the native Codex gateway."""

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


async def check(root, database_url, fixture, *, terminal):
    root.mkdir(mode=0o700)
    home = root / "cli"
    home.mkdir(mode=0o700)
    auth = home / "auth.json"
    auth.write_text(json.dumps({"auth_mode": "chatgpt", "tokens": {"access_token": "fixture-only"}}))
    auth.chmod(0o600)
    server = root / "server.py"
    # Reuse the pinned external app-server protocol fixture. This test also
    # handles the managed account handshake and disconnects before completion.
    server.write_text(fixture.replace(
        '    elif method == "thread/start":',
        '    elif method == "account/read":\n'
        '        emit({"id": call["id"], "result": {"account": {"type": "chatgpt", "email": None, "planType": "plus"}, '
        '"requiresOpenaiAuth": True}})\n'
        '    elif method == "thread/start":',
    ).replace(
        '        body = json.dumps({"error": {',
        '        if kind == "disconnect":\n            sys.exit(0)\n        body = json.dumps({"error": {',
    ))
    launcher = root / "codex"
    mode = "terminal" if terminal else "disconnect"
    launcher.write_text(f"#!/bin/sh\nexec {shlex.quote(sys.executable)} -I -B {shlex.quote(str(server))} {mode}\n")
    launcher.chmod(0o700)
    environment = {"HOME": str(root), "USERPROFILE": str(root), "CODEX_HOME": str(home),
                   "JOBCTRL_DIR": str(root), "JOBCTRL_DATABASE_URL": database_url, "JOBCTRL_CODEX_BIN": str(launcher)}
    with patch.dict(os.environ, environment, clear=True):
        app = create_application(root, enabled_features={"jobs", "requirements"})
        try:
            settings = app.runtime.settings.snapshot()
            app.runtime.settings.update({"dailyBudgetUsd": 0}, expected_revision=settings["revision"])
            token = CapabilityToken(app.runtime.workspace).read_or_create()
            transport = httpx.ASGITransport(app=create_http_app(app), client=("127.0.0.1", 0))
            async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8787",
                                         headers={"Authorization": f"Bearer {token}"}) as client:
                enrolled = await client.post("/v1/providers/codex/verify", json={})
                assert enrolled.status_code == 200 and enrolled.json()["ok"], enrolled.json()
                response = await client.post("/v1/requirements/consolidate", json={"expected_catalog_revision": 0})
                assert response.status_code == 502 and response.json()["error"]["code"] == "model_provider_failed"
            with app.runtime.database.connect() as connection:
                row, = connection.execute("SELECT receipt_id FROM app_model_calls")
                receipt = app.runtime.model.receipt(row[0], connection)
            assert receipt["status"] == ("failed" if terminal else "uncertain"), receipt["status"]
            assert receipt["provider_started"] == 1
            assert all(receipt[key] is None for key in ("value", "input_tokens", "output_tokens", "cost_usd"))
            assert receipt.get("execution_outcome") == (
                {"authority": "codex_matched_turn_completed_v1", "turn_status": "failed"} if terminal else None
            )
            spend = app.runtime.model.spend()
            assert spend["costUsd"] is None
            assert spend["costStatus"] == ("unavailable" if terminal else "unresolved")
            print(f"PASS native Codex {'terminal failure' if terminal else 'disconnected stream'} with no reported usage")
        finally:
            await asyncio.to_thread(close_provider_runtimes)
            app.close()


if __name__ == "__main__":
    directory = Path(__file__).parent
    fixture = runpy.run_path(str(directory / "codex-account-gate-e2e.py"))["_TERMINAL_APP_SERVER"]
    PostgresFixture = runpy.run_path(str(directory / "native-credentials-e2e.py"))["PostgresFixture"]
    postgres_bin = Path(os.environ["JOBCTRL_POSTGRES_BIN_DIR"]).resolve(strict=True)
    with tempfile.TemporaryDirectory(prefix="jobctrl-native-terminal-settlement-") as temporary:
        root = Path(temporary).resolve()
        cluster = PostgresFixture(root, postgres_bin)
        try:
            cluster.start()
            for terminal in (True, False):
                asyncio.run(check(root / f"workspace-{terminal}", cluster.new_database(), fixture, terminal=terminal))
        finally:
            cluster.close()
