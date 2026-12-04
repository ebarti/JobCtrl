"""Real bounded page acquisition and source-bound model extraction."""

from __future__ import annotations

import hashlib
import json
from http.client import HTTPException

from bs4 import BeautifulSoup
from pydantic import ValidationError

from jobctrl.app.errors import AppError
from jobctrl.network.async_routes import await_owned, start_blocking
from jobctrl.network.fetch_failures import PublicFetchFailureKind
from jobctrl.network.ports import PolitenessOutcome
from jobctrl.semantic import Citation, DeterminationFailure, Source, validate_citations
from jobctrl.features.jobs.domain.capture import DetailPage
from jobctrl.features.jobs.domain.analysis import RefreshIdentity
from jobctrl.features.jobs.domain.ashby import AshbyPost, VerifiedAshbyPost
from jobctrl.features.jobs.domain.greenhouse import GreenhousePost, VerifiedGreenhousePost
from jobctrl.features.jobs.domain.page_interpretation import (
    DescriptionQuality,
    PageInterpretation,
    PostingExtraction,
    PostingField,
    PostingSelectionExtraction,
)
from jobctrl.features.jobs.domain.postings import digest, normalize_url, posting_url, utc_now
from jobctrl.features.jobs.adapters.page_fetcher import (
    DetailPageFetchBlocked,
    DetailPageFetchUnavailable,
    DetailPageHostCooldown,
    PlaywrightDetailPageFetcher,
)
from jobctrl.features.jobs.adapters.posting_sources import (
    declared_job_postings,
    posting_page_sources,
    rendered_page_text,
    same_posting_url,
    visible_posting_links,
)


_FETCH_BLOCK_REASONS = ({value.value for value in PolitenessOutcome if value != PolitenessOutcome.ALLOWED}
                        | {value.value for value in PublicFetchFailureKind} | {"unsafe_redirect"})
_GREENHOUSE_RECORD_LIMIT = 512_000


class SourceBoundPostingAcquirer:
    def __init__(self, model, fetcher=None):
        self.model = model
        self._fetcher_supplied = fetcher is not None
        self._crawler_settings = None
        if fetcher is None:
            fetcher = PlaywrightDetailPageFetcher(raise_on_unavailable=True)
        self.fetcher = fetcher

    def bind_crawler_settings(self, provider):
        self._crawler_settings = provider

    def _request_fetcher(self, session=None):
        if self._fetcher_supplied:
            return self.fetcher
        if session is None and self._crawler_settings is not None:
            from jobctrl.network import (
                PolitenessGateway,
                PolitenessSession,
                PolitenessSourceContext,
                RunBudgetCounter,
                resolve_request_headers,
            )
            from jobctrl.network.policy import ENRICHMENT_CRAWL_POLICY

            session = PolitenessSession(
                PolitenessGateway(request_headers=resolve_request_headers(self._crawler_settings())),
                policy=ENRICHMENT_CRAWL_POLICY,
                budget=RunBudgetCounter(1000),
                context=PolitenessSourceContext(stage="jobs", adapter="posting_page"),
            )
        return (
            self.fetcher if session is None else PlaywrightDetailPageFetcher(session=session, raise_on_unavailable=True)
        )

    async def _fetch_page(self, url, *, session=None):
        try:
            fetcher = self._request_fetcher(session)
            if hasattr(fetcher, "fetch_async"):
                return await fetcher.fetch_async(url)
            # An injected synchronous port still owns its call until it returns.
            return await await_owned(start_blocking(fetcher.fetch, url))
        except AppError:
            raise
        except DetailPageFetchBlocked as error:
            reason = error.reason_code if isinstance(error.reason_code, str) and error.reason_code in _FETCH_BLOCK_REASONS else "unknown"
            details = {"captureFailure": {"stage": "posting_fetch", "kind": "blocked", "reason_code": reason}}
            if isinstance(error, DetailPageHostCooldown):
                details["hostCooldown"] = {"retryAtEpochSeconds": error.retry_at}
            raise AppError("posting_fetch_blocked", "The posting fetch was blocked; review its recorded acquisition reason.", 409, details) from None
        except DetailPageFetchUnavailable:
            raise AppError("posting_fetch_unavailable", "The posting fetch was unavailable; no replacement source was accepted.", 503,
                           {"captureFailure": {"stage": "posting_fetch", "kind": "unavailable", "reason_code": "unknown"}}) from None
        except Exception:
            # An unclassified runtime error cannot establish a network or policy
            # cause. Do not copy exception messages, remote bodies or credentials.
            raise AppError("posting_fetch_failed", "The posting fetch failed for an unknown reason.", 502,
                           {"captureFailure": {"stage": "posting_fetch", "kind": "unknown", "reason_code": "unknown"}}) from None

    async def verify_greenhouse_post(self, locator: GreenhousePost) -> VerifiedGreenhousePost:
        try:
            if self._fetcher_supplied:
                page = await self._fetch_page(locator.record_url)
                record = (json.loads(page.html) if page.status == 200 and page.final_url == locator.record_url
                          and len(page.html.encode()) <= _GREENHOUSE_RECORD_LIMIT else None)
            else:
                record = await await_owned(start_blocking(self._greenhouse_record, locator.record_url))
            verified = VerifiedGreenhousePost.from_record(locator, record, utc_now())
        except (AppError, EOFError, HTTPException, OSError, ValueError):
            verified = None
        if verified is None:
            raise AppError("employer_posting_unverified", "The official Greenhouse record could not verify this job post.", 409)
        return verified

    async def verify_ashby_post(self, locator: AshbyPost) -> VerifiedAshbyPost:
        page = await self._fetch_page(locator.record_url)
        records = declared_job_postings(page.json_ld)
        identifier = records[0].get("identifier") if len(records) == 1 else None
        declared_url = records[0].get("url") if len(records) == 1 else None
        if (page.status != 200 or not same_posting_url(page.final_url, locator.record_url)
                or not isinstance(identifier, dict) or identifier.get("value") != locator.post_id
                or (declared_url not in (None, "") and (not isinstance(declared_url, str)
                                                       or not same_posting_url(declared_url, locator.record_url)))
                or not any(same_posting_url(link, locator.application_url) for link in visible_posting_links(page))):
            raise AppError("employer_posting_unverified", "The official Ashby page could not verify this job post.", 409)
        evidence = digest({"identifier": identifier["value"], "declared_url": declared_url, "record_url": locator.record_url,
                           "application_url": locator.application_url,
                           "raw_html_hash": page.raw_html_hash or hashlib.sha256(page.status_html.encode()).hexdigest()})
        return VerifiedAshbyPost(locator, evidence, page.fetched_at or utc_now())

    def _greenhouse_record(self, url):
        from jobctrl.network import PolitenessGateway, PolitenessSession, PolitenessSourceContext, RunBudgetCounter
        from jobctrl.network.http_client import GatewayHttpClient
        from jobctrl.network.policy import ATS_API_POLICY

        session = PolitenessSession(PolitenessGateway(), policy=ATS_API_POLICY, budget=RunBudgetCounter(1),
                                    context=PolitenessSourceContext(stage="jobs", adapter="greenhouse_job_record"))
        return GatewayHttpClient(session, default_timeout=8, follow_redirects=False).fetch_json(
            url, max_bytes=_GREENHOUSE_RECORD_LIMIT,
        )

    async def source_page(self, url, *, session=None, captured=None, cancelled=None):
        url = posting_url(url)
        if captured is not None:
            content = captured.get("body_html") or captured.get("body_text") or ""
            page = DetailPage(
                url=url,
                final_url=posting_url(captured.get("final_url") or url),
                html=content,
                status_html=content,
                page_title=captured.get("title") or "",
                status=captured.get("status_code"),
                fetched_at=utc_now(),
                status_evidence_complete=captured.get("evidence_complete") is True,
                status_visibility_verified=captured.get("visibility_verified") is True,
            )
        else:
            page = await self._fetch_page(url, session=session)
        if cancelled and cancelled():
            raise AppError("action_cancelled", "Source acquisition was cancelled.", 409)
        sources, origins = posting_page_sources(page, entity_id=url)
        return {
            "url": url,
            "final_url": page.final_url or url,
            "observed_at": page.fetched_at,
            "sources": [source.model_dump() for source in sources],
            "source_urls": origins,
            "status_code": page.status,
            "evidence_complete": page.status_evidence_complete,
            "visibility_verified": page.status_visibility_verified,
            "raw_html_hash": page.raw_html_hash,
        }

    async def _determine(self, *, operation, schema, instructions, sources, context, prompt_version, import_calls=None):
        request = dict(
            operation=operation,
            instructions=instructions,
            sources=[s.model_dump() for s in sources],
            response_schema=schema.model_json_schema(),
            context=context,
            prompt_version=prompt_version,
            lane="enrichment",
        )
        response = await import_calls.determine(self.model, **request) if import_calls else await self.model.determine(**request)
        try:
            value = schema.model_validate(response.value)
            validate_citations(value, sources)
        except (ValidationError, DeterminationFailure) as error:
            raise AppError(
                getattr(error, "code", "model_schema_invalid"),
                "The model response is not valid for the captured sources.",
                409,
            ) from None
        return value, response.provenance

    async def acquire(self, payload, *, cancelled=None, import_calls=None):
        url = posting_url(payload.get("url") or payload.get("postingUrl") or "")
        captured = payload.get("html") or payload.get("bodyHtml") or payload.get("text") or payload.get("bodyText")
        if captured:
            if not isinstance(captured, str) or len(captured.encode()) > 6_000_000:
                raise AppError("capture_too_large", "The capture exceeds the document size limit.")
            declared = payload.get("jsonLd") or payload.get("json_ld") or []
            if not isinstance(declared, (list, tuple)):
                raise AppError("invalid_capture", "Structured capture data must be a list.")
            if not declared:
                soup = BeautifulSoup(captured, "html.parser")
                for script in soup.select('script[type="application/ld+json"]'):
                    try:
                        declared.append(json.loads(script.get_text()))
                    except json.JSONDecodeError:
                        continue
            final_url = posting_url(payload.get("finalUrl") or payload.get("final_url") or url)
            page = DetailPage(
                url=url,
                final_url=final_url,
                page_title=payload.get("title") or "",
                html=captured,
                status_html=captured,
                json_ld=tuple(declared),
                fetched_at=payload.get("capturedAt") or utc_now(),
                status=payload.get("statusCode"),
                status_evidence_complete=payload.get("evidenceComplete") is True,
                status_visibility_verified=payload.get("visibilityVerified") is True,
                raw_html_hash=hashlib.sha256(captured.encode()).hexdigest(),
            )
        else:
            page = await self._fetch_page(url)
        if cancelled and cancelled():
            raise AppError("action_cancelled", "Capture was cancelled.", 409)
        if not page.html and not page.json_ld:
            raise AppError("posting_unavailable", "No readable posting was captured.", 409)
        sources, origins = posting_page_sources(page, entity_id=url)
        sources = [Source(source_id=s.source_id, text=s.text[:64000]) for s in sources]
        metadata = {
            "url": url,
            "final_url": page.final_url,
            "status": page.status,
            "evidence_complete": page.status_evidence_complete,
            "visibility_verified": page.status_visibility_verified,
            "incomplete_reason": page.status_evidence_reason,
        }
        interpretation_sources = [
            Source(source_id="rendered_page", text=rendered_page_text(page)[:64000]),
            Source(source_id="page_metadata", text=json.dumps(metadata, ensure_ascii=False)),
            *[s for s in sources if s.source_id != "rendered_page"],
        ]
        interpretation, interpretation_receipt = await self._determine(
            import_calls=import_calls,
            operation="page_interpretation",
            schema=PageInterpretation,
            sources=interpretation_sources,
            context={},
            prompt_version="page-interpretation-v1",
            instructions="Determine what this captured page currently says. Distinguish a job's current closed/expired status from historical description prose, references to other jobs and hidden controls. Classify an individual posting versus a listing, login or access challenge, and whether its application control is usable. Cite verbatim spans for each judgment; use unknown where current evidence is absent or inconsistent. Do not infer availability from body presence or HTTP success.",
        )
        if interpretation.page_kind.value != "posting" or interpretation.access_state.value in {
            "login_required",
            "challenge",
        }:
            raise AppError(
                "manual_capture_required",
                "The captured page does not establish an accessible individual posting.",
                409,
                {
                    "captureEvidence": {
                        "sources": [source.model_dump() for source in sources],
                        "sourceUrls": origins,
                        "pageMetadata": metadata,
                        "pageInterpretation": interpretation.model_dump(),
                        "provenance": interpretation_receipt,
                    }
                },
            )
        inventory, line_ranges = [], {}
        for source_index, source in enumerate(sources):
            offset, lines, ranges = 0, [], {}
            for line_index, text in enumerate(source.text.splitlines(keepends=True)):
                ident = f"line:{source_index}:{line_index}"
                ranges[ident] = (offset, offset + len(text))
                lines.append({"line_id": ident, "text": text})
                offset += len(text)
            line_ranges[source.source_id] = ranges
            inventory.append({"source_id": source.source_id, "lines": lines})
        selected, extraction_receipt = await self._determine(
            import_calls=import_calls,
            operation="posting_extraction",
            schema=PostingSelectionExtraction,
            sources=sources,
            context={"line_inventory": inventory, "source_urls": origins},
            prompt_version="posting-extraction-v4-source-selection",
            instructions="Extract the one current job posting from the captured sources. For description select source_id and first_line_id/last_line_id of one contiguous complete substantive posting span from line_inventory; return value=null,citations=[] and source_origins=[]. Code copies the exact range. Prefer the complete declared structured description when present. All nonempty title, employer, location, salary and application_url values must be copied verbatim with source citations. Leave absent fields empty. Never guess employer from URL or heading punctuation. Relative application links must refer to a captured link or page URL. Exclude unrelated jobs/navigation. Do not invent or rewrite description text.",
        )
        span = selected.description
        ranges = line_ranges.get(span.source_id, {})
        first, last = ranges.get(span.first_line_id), ranges.get(span.last_line_id)
        if first is None or last is None or first[0] > last[0]:
            raise AppError("invalid_source_selection", "The model selected an invalid source range.", 409)
        original = next(s.text for s in sources if s.source_id == span.source_id)
        description = original[first[0] : last[1]].strip()
        if not description or span.value is not None or span.citations or selected.source_origins:
            raise AppError(
                "invalid_source_selection", "The posting extraction violated source selection authority.", 409
            )
        for field_name in ("title", "employer", "location", "salary", "application_url"):
            field = getattr(selected, field_name)
            if field.value and not any(field.value in citation.quote for citation in field.citations):
                raise AppError("invalid_source_binding", "An extracted field is not copied from its cited source.", 409)
        if not selected.title.value:
            raise AppError("incomplete_posting_extraction", "The capture does not establish a job title.", 409)
        extraction = PostingExtraction(
            **selected.model_dump(exclude={"description", "source_origins"}),
            description=PostingField(
                value=description,
                citations=[Citation(source_id=span.source_id, quote=description[:4000])],
                rationale=span.rationale,
            ),
        )
        quality, quality_receipt = await self._determine(
            import_calls=import_calls,
            operation="description_quality",
            schema=DescriptionQuality,
            sources=[Source(source_id="description", text=description)],
            context={"postingUrl": url},
            prompt_version="description-quality-v2-verdict",
            instructions=(
                "Judge whether this extracted text supplies a usable description of one specific job. Select "
                "sufficient when the captured text describes the actual work or qualifications. Select insufficient "
                "for a heading alone, a list of openings, navigation, a login page or fragments that do not describe "
                "the work. Select uncertain when the evidence leaves completeness unresolved. Report confidence "
                "in the chosen verdict, including for an insufficient description. Cite exact source spans. "
                "Description length, extraction tier and application URL presence do not establish sufficiency."
            ),
        )
        if quality.verdict == "insufficient":
            raise AppError(
                "posting_description_incomplete",
                "The captured page does not provide a usable job description.",
                409,
                {"captureEvidence": {"descriptionSelection": span.model_dump(), "quality": quality.model_dump(),
                                     "provenance": quality_receipt}},
            )
        active_state = interpretation.availability.value
        if not page.status_evidence_complete or not page.status_visibility_verified:
            active_state = "unknown"
        return {
            "url": url,
            "canonical_url": page.final_url or url,
            "source_id": payload.get("source_id") or payload.get("sourceId") or "manual_url",
            "source_native_id": payload.get("source_native_id") or "",
            "title": extraction.title.value,
            "company": extraction.employer.value,
            "description": description,
            "location": extraction.location.value,
            "salary": extraction.salary.value,
            "application_url": extraction.application_url.value,
            "active_state": active_state,
            "observed_at": page.fetched_at or utc_now(),
            "quarantine": quality.verdict == "uncertain" or quality.confidence == "low",
            "provenance": {
                "authority": "source_bound_model",
                "sourceKind": "captured_page",
                "extractionTier": "llm_assisted",
                "sourceUrls": origins,
                "sources": [s.model_dump() for s in sources],
                "rawHtmlHash": page.raw_html_hash,
                "pageInterpretation": interpretation.model_dump(),
                "extraction": extraction.model_dump(),
                "descriptionSelection": span.model_dump(),
                "quality": quality.model_dump(),
                "determinations": [interpretation_receipt, extraction_receipt, quality_receipt],
                "captureProvenance": payload.get("provenance") or {},
            },
        }

    async def availability(self, posting, *, cancelled=None):
        page = await self._fetch_page(posting["url"])
        if cancelled and cancelled():
            raise AppError("action_cancelled", "Posting verification was cancelled.", 409)
        aliases = {normalize_url(url) for url in (posting["url"], posting.get("canonical_url")) if url}
        retained = normalize_url(page.final_url or page.url) in aliases
        metadata = {
            "requested_url": posting["url"],
            "observed_url": page.final_url or page.url,
            "http_status": page.status,
            "posting_identity_retained": retained,
            "evidence_complete": page.status_evidence_complete,
            "visibility_verified": page.status_visibility_verified,
            "incomplete_reason": page.status_evidence_reason,
        }
        sources, _ = posting_page_sources(page, entity_id=posting["url"])
        sources = [Source(source_id=s.source_id, text=s.text[:64000]) for s in sources]
        sources.append(Source(source_id="current_response_metadata", text=json.dumps(metadata, ensure_ascii=False)))
        result, receipt = await self._determine(
            operation="posting_availability",
            schema=PageInterpretation,
            sources=sources,
            context={
                "savedPostingIdentity": {
                    key: posting.get(key) for key in ("job_id", "title", "company", "url", "canonical_url")
                }
            },
            prompt_version="posting-availability-v1",
            instructions="Determine the current availability of this exact saved posting from newly captured response evidence only. Prior job identity is supplied only to check which posting was requested; it cannot prove active/closed status. Missing listings, generic redirects, access walls, rate limits, request failures, body presence or HTTP success alone cannot establish active or closed status. Cite verbatim current captured evidence for page kind/access/apply control and availability. Use unknown when posting identity is lost, evidence is incomplete or current signals conflict; never match by title-token overlap.",
        )
        state = result.availability.value
        if (
            not retained
            or not page.status_evidence_complete
            or not page.status_visibility_verified
            or result.access_state.value in {"login_required", "challenge"}
        ):
            state = "unknown"
        if state == "active" and (result.page_kind.value != "posting" or result.access_state.value != "clear"):
            state = "unknown"
        observed_at = page.fetched_at or utc_now()
        return {
            **posting,
            "active_state": state,
            "observed_at": observed_at,
            "provenance": {
                **posting.get("provenance", {}),
                "availability": {
                    "state": state,
                    "observedAt": observed_at,
                    "metadata": metadata,
                    "value": result.model_dump(),
                    "provenance": receipt,
                    "sources": [s.model_dump() for s in sources],
                },
            },
        }

    async def verify_refresh_identity(self, previous, candidate, *, import_calls=None):
        aliases = {normalize_url(url) for url in (previous["url"], previous.get("canonical_url")) if url}
        observed = normalize_url(candidate.get("canonical_url") or candidate["url"])
        if observed in aliases:
            return candidate
        if all(
            previous.get(key) and previous[key] == candidate.get(key) for key in ("title", "company", "description")
        ):
            candidate["provenance"]["refreshIdentity"] = {
                "method": "exact_full_content",
                "previousSourceHash": previous["source_hash"],
            }
            return candidate
        sources = [
            Source(
                source_id="previous_posting_identity",
                text=json.dumps(
                    {
                        key: previous.get(key)
                        for key in ("job_id", "title", "company", "url", "canonical_url", "source_native_id")
                    },
                    ensure_ascii=False,
                ),
            ),
            Source(source_id="previous_posting_description", text=previous["description"]),
            Source(
                source_id="current_posting_identity",
                text=json.dumps(
                    {
                        key: candidate.get(key)
                        for key in ("title", "company", "url", "canonical_url", "source_native_id")
                    },
                    ensure_ascii=False,
                ),
            ),
            *[Source.model_validate(source) for source in candidate.get("provenance", {}).get("sources", [])],
        ]
        result, receipt = await self._determine(
            operation="jobs.refresh_identity",
            import_calls=import_calls,
            schema=RefreshIdentity,
            sources=sources,
            context={"previousRevision": previous["revision"], "previousSourceHash": previous["source_hash"]},
            prompt_version="posting-refresh-identity-v1",
            instructions=(
                "Determine whether the newly captured redirect destination is the exact same saved posting. "
                "Cite both previous and current captured identity evidence. Equal role/employer names or overlapping prose alone "
                "cannot prove identity. Require an explicit stable posting identifier, an established canonical locator or clear "
                "source evidence binding the redirect to that posting. Different specific posting IDs establish different_posting; "
                "lost identity, generic redirects or insufficient evidence require unknown. Never guess or create a new equivalence "
                "from title tokens. The previous description is historical and cannot establish current availability."
            ),
        )
        cited = {citation.source_id for citation in result.citations}
        if not cited.intersection(
            {"previous_posting_identity", "previous_posting_description"}
        ) or not cited.intersection(
            {source.source_id for source in sources if not source.source_id.startswith("previous_posting_")}
        ):
            raise AppError(
                "refresh_identity_binding_invalid", "The refresh identity is not bound to both source versions.", 409
            )
        if result.verdict != "same_posting":
            raise AppError(
                "posting_refresh_identity_unverified",
                "The redirect did not establish the same saved posting; the accepted source is retained.",
                409,
                {"verdict": result.verdict, "receiptId": receipt.get("receipt_id")},
            )
        candidate["provenance"]["refreshIdentity"] = {"value": result.model_dump(), "provenance": receipt}
        return candidate
