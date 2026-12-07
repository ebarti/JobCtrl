"""Verified issuer-scoped identifiers. Public listing IDs are a separate namespace."""

from jobctrl.features.jobs.domain.ashby import AshbyPost, VerifiedAshbyPost, ashby_post
from jobctrl.features.jobs.domain.greenhouse import GreenhousePost, VerifiedGreenhousePost, greenhouse_post

Opening = AshbyPost | GreenhousePost
VerifiedOpening = VerifiedAshbyPost | VerifiedGreenhousePost


def opening_locator(url: str) -> Opening | None:
    try:
        return ashby_post(url) or greenhouse_post(url)
    except ValueError:
        return None


def opening_key(source: VerifiedOpening) -> tuple[str, str, str]:
    if isinstance(source, VerifiedGreenhousePost):
        return "greenhouse", source.locator.board, str(source.internal_job_id)
    return "ashby", source.locator.board, source.locator.post_id


def is_verified_employer_posting(posting: dict, source: VerifiedOpening | None) -> bool:
    locator = opening_locator(posting["url"])
    if locator is None and (posting.get("provenance") or {}).get("observedEmployerRedirect"):
        locator = opening_locator(posting.get("canonical_url") or "")
    return bool(source and locator and locator.record_url == source.locator.record_url)
