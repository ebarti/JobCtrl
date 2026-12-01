"""Local CLI review of selected historical employer filings."""

from __future__ import annotations

from pathlib import Path
from typing import Annotated

import typer

from jobctrl.app.errors import AppError
from jobctrl.features.employer_filings.sources import LegalEmployer, Provider

app = typer.Typer(help="Review selected historical employer filings from local publisher extracts.", no_args_is_help=True)


def _call(operation):
    from jobctrl.cli import _application, _output, _run

    async def execute():
        with _application() as application:
            service = application.services.get("employer_filings")
            if service is None:
                raise AppError("employer_filings_unavailable", "Employer filing evidence is unavailable in this configuration.", 409)
            return operation(service)

    _output(_run(execute()))


@app.command()
def review(
    job_id: str,
    provider: Annotated[Provider, typer.Option(help="Select U.S. H-1B LCA or Canadian positive LMIA.")],
    source_url: Annotated[str, typer.Option(help="Direct official publisher workbook URL.")],
    period: Annotated[str, typer.Option(help="FYyyyyQn for US or yyyyQn for Canada.")],
    published_on: Annotated[str, typer.Option(help="Publisher date as YYYY-MM-DD.")],
    worksheet: Annotated[str, typer.Option(help="Name of the original worksheet.")],
    workbook: Annotated[Path, typer.Option(help="Original downloaded XLSX to hash. JobCtrl does not open its sheets.")],
    extract: Annotated[Path, typer.Option(help="Bounded UTF-8 CSV using the documented columns.")],
    legal_name: Annotated[str, typer.Option(help="Exact reviewed employer name from row.")],
    locality: Annotated[str, typer.Option(help="Exact reviewed locality from row.")],
    region: Annotated[str, typer.Option(help="Exact reviewed region from row.")],
    postal_code: Annotated[str, typer.Option(help="Exact reviewed postal code from row.")],
    accept: Annotated[str | None, typer.Option(help="Accept the exact prior review fingerprint.")] = None,
):
    """Preview selected rows. Provide the shown fingerprint to accept in a separate call."""
    _call(lambda service: service.review(
        job_id, provider=provider, source_url=source_url, period=period, published_on=published_on,
        worksheet=worksheet, workbook=workbook, extract=extract,
        legal_employer=LegalEmployer(legal_name, locality, region, postal_code), accept=accept,
    ))


@app.command()
def show(job_id: str):
    """Show the last accepted snapshot for each jurisdiction for the confirmed company."""
    _call(lambda service: service.show(job_id))
