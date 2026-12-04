"""Exact public Ashby opening and application locators."""

from __future__ import annotations

from dataclasses import dataclass
from urllib.parse import parse_qsl, urlsplit
from uuid import UUID


_HOST = "jobs.ashbyhq.com"


@dataclass(frozen=True)
class AshbyPost:
    board: str
    post_id: str
    url: str

    @property
    def record_url(self) -> str:
        return f"https://{_HOST}/{self.board}/{self.post_id}"

    @property
    def application_url(self) -> str:
        return f"{self.record_url}/application"


def ashby_post(url: str) -> AshbyPost | None:
    parsed = urlsplit(url)
    if parsed.scheme != "https" or parsed.netloc != _HOST:
        return None
    # Other parameters can select a different resource. Keep them as exact
    # listing locators without interpreting them as a provider alias.
    if parsed.fragment or any(not key.startswith("utm_") and key != "ashby-source" for key, _ in
                              parse_qsl(parsed.query, keep_blank_values=True)):
        return None
    parts = parsed.path.removeprefix("/").removesuffix("/").split("/")
    if len(parts) not in (2, 3) or (len(parts) == 3 and parts[2] != "application"):
        return None
    board, job = parts[:2]
    if not board or not board.isascii() or not all(char.isalnum() or char in "-_" for char in board):
        return None
    try:
        post_id = str(UUID(job))
    except ValueError:
        return None
    if post_id != job.lower():
        return None
    suffix = "/application" if len(parts) == 3 else ""
    return AshbyPost(board, post_id, f"https://{_HOST}/{board}/{post_id}{suffix}")


@dataclass(frozen=True)
class VerifiedAshbyPost:
    locator: AshbyPost
    evidence_hash: str
    observed_at: str
