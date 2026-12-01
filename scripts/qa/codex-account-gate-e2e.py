"""Public Requirements regression with the native Codex SDK account boundary controlled offline."""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
import os
from pathlib import Path
import runpy
import sys
import tempfile
from types import SimpleNamespace
from unittest.mock import patch

import httpx

from jobctrl.app.bootstrap import create_application
from jobctrl.app.http import create_http_app
from jobctrl.app.model_providers import close_provider_runtimes
from jobctrl.app.provider_support.codex_isolation import _codex_config_overrides
from jobctrl.app.provider_support.codex_workspace import ensure_codex_workspace_root
from jobctrl.app.security import CapabilityToken


async def check_account_gate(workspace: Path, database_url: str, *, refresh_succeeds: bool) -> None:
    account_calls = []
    opened_threads = []
    workspace.mkdir(mode=0o700)

    class Client:
        async def account(self, *, refresh_token):
            account_calls.append(refresh_token)
            account = SimpleNamespace(type="chatgpt") if refresh_token and refresh_succeeds else None
            return SimpleNamespace(account=account)

        async def thread_start(self, **_kwargs):
            opened_threads.append(True)
            raise RuntimeError("Controlled native thread failure")

    def build_codex_factory(path, _environment):
        home = path / "codex_home"
        home.mkdir(mode=0o700)
        cwd = home / "workspace"
        cwd.mkdir(mode=0o700)
        ensure_codex_workspace_root(home, cwd)

        @asynccontextmanager
        async def factory():
            yield Client()

        factory.jobctrl_managed_startup = True
        binary = Path(sys.executable).absolute()
        factory.jobctrl_runtime_config = {
            "env": {"CODEX_HOME": str(home), "HOME": str(home)},
            "cwd": str(cwd), "codex_bin": str(binary), "config_overrides": _codex_config_overrides(binary),
        }
        return factory

    with patch.dict(os.environ, {"JOBCTRL_DATABASE_URL": database_url}, clear=True), patch(
        "jobctrl.app.model_providers.build_codex_factory", build_codex_factory,
    ), patch("jobctrl.app.credentials.CredentialService.execution_environment", return_value={}):
        try:
            app = create_application(workspace, enabled_features={"jobs", "requirements"})
            settings = app.runtime.settings.snapshot()
            app.runtime.settings.update({"dailyBudgetUsd": 0}, expected_revision=settings["revision"])
            token = CapabilityToken(app.runtime.workspace).read_or_create()
            transport = httpx.ASGITransport(app=create_http_app(app), client=("127.0.0.1", 0))
            async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8787") as client:
                response = await client.post("/v1/requirements/consolidate", json={"expected_catalog_revision": 0},
                                             headers={"Authorization": f"Bearer {token}"})

            code = "model_provider_failed" if refresh_succeeds else "model_credentials_unavailable"
            assert response.status_code == (502 if refresh_succeeds else 503)
            assert response.json()["error"]["code"] == code
            assert account_calls == [False, True]
            assert opened_threads == ([True] if refresh_succeeds else [])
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
