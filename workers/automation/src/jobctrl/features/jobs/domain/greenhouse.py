"""Exact public Greenhouse post locators and their provider-issued vacancy IDs."""

from __future__ import annotations

import re
from dataclasses import dataclass
from urllib.parse import parse_qsl, urlsplit


_API_HOST = "boards-api.greenhouse.io"
_BOARD_HOSTS = {"boards.greenhouse.io", "job-boards.greenhouse.io"}
_POST_PATH = re.compile(r"/([A-Za-z0-9_-]{1,100})/jobs/([1-9][0-9]{0,18})/?")
_MAX_ID = 2 ** 63 - 1


@dataclass(frozen=True)
class GreenhousePost:
    board: str
    post_id: int
    url: str

    @property
    def record_url(self) -> str:
        return f"https://{_API_HOST}/v1/boards/{self.board}/jobs/{self.post_id}"

    @property
    def public_urls(self) -> tuple[str, ...]:
        return (self.record_url, *(f"https://{host}/{self.board}/jobs/{self.post_id}" for host in sorted(_BOARD_HOSTS)))


def greenhouse_post(url: str) -> GreenhousePost | None:
    parsed = urlsplit(url)
    if parsed.scheme != "https" or parsed.netloc not in _BOARD_HOSTS | {_API_HOST}:
        return None
    # Other parameters can select a different resource. Keep them as exact
    # listing locators without interpreting them as a provider alias.
    if parsed.fragment or any(not key.startswith("utm_") and key != "gh_src" for key, _ in
                              parse_qsl(parsed.query, keep_blank_values=True)):
        return None
    path = parsed.path.removeprefix("/v1/boards") if parsed.netloc == _API_HOST else parsed.path
    match = _POST_PATH.fullmatch(path)
    if not match or (parsed.netloc == _API_HOST and not parsed.path.startswith("/v1/boards/")):
        return None
    board, raw_id = match.groups()
    post_id = int(raw_id)
    if post_id > _MAX_ID:
        return None
    return GreenhousePost(board, post_id, f"https://{parsed.netloc}{parsed.path.rstrip('/')}")


@dataclass(frozen=True)
class VerifiedGreenhousePost:
    locator: GreenhousePost
    internal_job_id: int
    requisition_id: str | None
    observed_at: str

    @classmethod
    def from_record(cls, locator: GreenhousePost, record, observed_at: str) -> VerifiedGreenhousePost | None:
        if not isinstance(record, dict) or type(record.get("id")) is not int or record["id"] != locator.post_id:
            return None
        absolute = record.get("absolute_url")
        if absolute:
            if not isinstance(absolute, str):
                return None
            try:
                target_host = urlsplit(absolute).hostname
                target = greenhouse_post(absolute)
            except ValueError:
                return None
            if target_host in _BOARD_HOSTS | {_API_HOST} and (target is None or target.record_url != locator.record_url):
                return None
        job_id, requisition_id = record.get("internal_job_id"), record.get("requisition_id")
        if type(job_id) is not int or not 0 < job_id <= _MAX_ID:
            return None
        if requisition_id is not None and (not isinstance(requisition_id, str) or len(requisition_id) > 500
                                          or (requisition_id and not requisition_id.isprintable())):
            return None
        return cls(locator, job_id, requisition_id, observed_at)
