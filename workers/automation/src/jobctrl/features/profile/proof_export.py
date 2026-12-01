"""Local, preview-bound sharing of selected confirmed evidence fields."""

from __future__ import annotations

import hmac
import re
from hashlib import sha256
from secrets import token_bytes
from typing import Literal

from pydantic import Field, ValidationError
from starlette.responses import JSONResponse
from starlette.routing import Route

from jobctrl.app.errors import AppError, ConflictError
from jobctrl.app.http import json_object
from .models import canonical
from .service import BoundModel


class ProofFact(BoundModel):
    sourceId: str = Field(min_length=1, max_length=160)
    sourceRevision: int = Field(ge=1)
    field: Literal["scope", "action", "outcome", "metrics"]


class ProofSelection(BoundModel):
    expectedProfileVersion: int = Field(ge=1)
    facts: list[ProofFact] = Field(min_length=1, max_length=20)
    redact: list[str] = Field(max_length=10)


class ProofDownload(ProofSelection):
    previewToken: str = Field(pattern=r"^[0-9a-f]{64}$")


def redact_phrases(text: str, terms: list[str]) -> tuple[str, int]:
    # Literal matches only. Keep the union of overlapping matches so neither
    # of two partially overlapping phrases can expose the other's remainder.
    spans = sorted(
        match.span(1)
        for term in terms
        for match in re.finditer(r"(?=(" + re.escape(term) + r"))", text, re.IGNORECASE)
    )
    regions: list[tuple[int, int]] = []
    for start, end in spans:
        if regions and start <= regions[-1][1]:
            previous_start, previous_end = regions[-1]
            regions[-1] = (previous_start, max(previous_end, end))
        else:
            regions.append((start, end))
    parts = []
    cursor = 0
    for start, end in regions:
        parts.extend((text[cursor:start], "[redacted]"))
        cursor = end
    return "".join((*parts, text[cursor:])), len(regions)


def compose_proof(selection: ProofSelection, snapshot):
    if selection.expectedProfileVersion != snapshot.profile_revision:
        raise ConflictError("Profile changed. Review the current evidence and preview it again.", reason="stale_profile_version")
    terms = [term.strip() for term in selection.redact]
    if any(not term or len(term) > 120 or len(term.splitlines()) != 1 or "\0" in term for term in terms):
        raise AppError("invalid_proof_redaction", "Enter up to ten non-empty phrases of 120 characters each.")
    try:
        for term in terms:
            term.encode("utf-8")
    except UnicodeEncodeError:
        raise AppError("invalid_proof_redaction", "Redaction phrases must contain valid Unicode text.") from None
    if len({(fact.sourceId, fact.field) for fact in selection.facts}) != len(selection.facts):
        raise AppError("duplicate_proof_fact", "Choose each evidence field only once.")

    sources = {source["source_id"]: source for source in snapshot.evidence_sources}
    groups: dict[str, list[str]] = {}
    references = []
    redaction_count = 0
    for fact in selection.facts:
        source = sources.get(fact.sourceId, {})
        record = source.get("record", {})
        if (source.get("kind") != "evidence" or source.get("origin") != "profile"
                or source.get("confirmation") != "confirmed"
                or source.get("revision") != fact.sourceRevision or not source.get("confirmation_id")
                or record.get("evidence_strength") not in {"supported", "verified"}):
            raise ConflictError("A selected fact is unavailable or no longer confirmed.", reason="proof_source_unavailable")
        value = record.get(fact.field)
        if fact.field == "metrics" and isinstance(value, list):
            value = "; ".join(value)
        if not isinstance(value, str) or not value.strip() or len(value) > 2_000:
            raise AppError("invalid_proof_fact", "Choose a non-empty evidence field of at most 2,000 characters.")
        sanitized, count = redact_phrases(value, terms)
        groups.setdefault(fact.sourceId, []).append(f"{fact.field.capitalize()}: {sanitized}")
        references.append({**fact.model_dump(), "confirmationId": source["confirmation_id"]})
        redaction_count += count
    blocks = ["\n\n".join(lines) for lines in groups.values()]
    return "Career proof\n\n" + "\n\n---\n\n".join(blocks) + "\n", references, redaction_count


def proof_export_routes(service):
    signing_key = token_bytes(32)

    async def export(request):
        preview = request.url.path.endswith("/preview")
        payload = await json_object(request)
        try:
            selection = (ProofSelection if preview else ProofDownload).model_validate(payload)
        except ValidationError:
            raise AppError("invalid_proof_selection", "Supply reviewed Profile versions and a valid fact selection.") from None

        # A concurrent profile mutation cannot pass between reading the
        # canonical decisions, validating the exact output and its audit event.
        with service.repository.transaction() as connection:
            snapshot = service.snapshot(connection=connection)
            text, references, count = compose_proof(selection, snapshot)
            digest = sha256(text.encode()).hexdigest()
            token = hmac.new(signing_key, canonical({
                "snapshot": snapshot.fingerprint, "selection": selection.model_dump(exclude={"previewToken"}),
                "references": references, "textSha256": digest,
            }).encode(), sha256).hexdigest()
            response = {"ok": True, "text": text, "redactionCount": count}
            if preview:
                response["previewToken"] = token
            else:
                if not hmac.compare_digest(token, selection.previewToken):
                    raise ConflictError("Review the current export preview before downloading.", reason="proof_preview_changed")
                service.repository.event(connection, "ProfileProofExportPrepared", snapshot.profile_id,
                                         sourceRefs=references, textSha256=digest, redactionCount=count)
        return JSONResponse(response, headers={"Cache-Control": "no-store"})

    return (
        Route("/v1/profile/proof-export/preview", export, methods=["POST"]),
        Route("/v1/profile/proof-export/download", export, methods=["POST"]),
    )
