"""Manual Jobs application service, independent of optional Discovery/Companies."""

from __future__ import annotations

import uuid
from contextlib import nullcontext
from html import escape
from typing import Protocol

from jobctrl.app.errors import AppError
from jobctrl.semantic import DeterminationFailure
from jobctrl.features.jobs.domain.ashby import AshbyPost, VerifiedAshbyPost
from jobctrl.features.jobs.domain.capture import navigation_observer
from jobctrl.features.jobs.domain.openings import VerifiedOpening, is_verified_employer_posting, opening_locator
from jobctrl.features.jobs.domain.greenhouse import GreenhousePost, VerifiedGreenhousePost
from jobctrl.features.jobs.domain.postings import canonical_posting, digest, posting_url


class PostingRepository(Protocol):
    def register_deletion_port(self, callback): ...
    def register_post_commit_deletion_port(self, callback, feature=None): ...
    def snapshot(self, job_id, *, connection=None, include_deleted=False): ...
    def posting_text_at_revision(self, job_id, revision, connection): ...
    def posting_revisions(self, identities, *, connection): ...
    def snapshots(self, job_ids, *, connection=None, include_deleted=False): ...
    def capture(self, data, **options): ...
    def resolve_url(self, url, *, connection=None): ...
    def possibly_known_listings(self, postings): ...
    def resolve_posting(self, data, *, connection=None, verified_opening=None): ...
    def capture_receipt(self, receipt_key, *, expected_fingerprint=None, connection=None): ...
    def assert_current(self, job_id, revision, source_hash=None, *, connection=None): ...
    def list(self, filters=None, *, connection=None, ids_only=False): ...
    def history(self, job_id): ...
    def employer_postings(self, job_id, *, connection=None): ...
    def verified_sighting(self, posting, locator): ...
    def attach_verified_post(self, job_id, expected_revision, source: VerifiedOpening): ...
    def record_attempt(self, **data): ...
    def quarantine(self, data, **options): ...
    def list_quarantine(self): ...
    def decide_quarantine(self, quarantine_id, decision): ...
    def availability(self, job_id, *, connection=None): ...
    def set_visibility(self, job_ids, action, **options): ...
    def hide_search_mismatch(self, job_id, search, revision, source_hash, conn): ...
    def restore_search_match(self, job_id, search, revision, source_hash, conn): ...
    def create_delete_selection(self, job_ids=None, filters=None): ...
    def analysis(self, job_id, *, connection=None): ...
    def current_analysis_bindings(self, postings, *, connection): ...
    def analysis_operation(self, operation_id, input_fingerprint, *, connection=None): ...
    def bind_analysis_operation(self, operation_id, input_fingerprint, posting, analysis): ...
    def save_analysis(self, posting, result, *, cancelled=None): ...


class PostingAcquirer(Protocol):
    def bind_crawler_settings(self, provider): ...
    async def acquire(self, payload: dict, *, cancelled=None, import_calls=None) -> dict: ...
    async def source_page(self, url, *, session=None, captured=None, cancelled=None): ...
    async def availability(self, posting, *, cancelled=None): ...
    async def verify_refresh_identity(self, previous, candidate, *, import_calls=None): ...
    async def verify_greenhouse_post(self, locator: GreenhousePost) -> VerifiedGreenhousePost: ...
    async def verify_ashby_post(self, locator: AshbyPost) -> VerifiedAshbyPost: ...


def _capture_failure_evidence(error):
    kinds = {"posting_fetch_blocked": "blocked", "posting_fetch_unavailable": "unavailable", "posting_fetch_failed": "unknown"}
    if not isinstance(error, AppError) or error.code not in kinds or not isinstance(error.details, dict):
        return None
    failure = error.details.get("captureFailure")
    if (not isinstance(failure, dict) or failure.get("stage") != "posting_fetch"
            or failure.get("kind") != kinds[error.code]
            or not isinstance(failure.get("reason_code"), str) or not 0 < len(failure["reason_code"]) <= 64
            or not all(char.isalnum() or char == "_" for char in failure["reason_code"])):
        return None
    return {key: failure[key] for key in ("stage", "kind", "reason_code")}


def _analysis_failure_record(failure):
    if (not isinstance(failure, dict)
            or not isinstance(failure.get("code"), str) or not 0 < len(failure["code"]) <= 100
            or not all(char.isalnum() or char in "_-" for char in failure["code"])
            or not isinstance(failure.get("provider"), str) or failure["provider"] not in {"codex", "claude", "google"}
            or not isinstance(failure.get("model"), str) or not 0 < len(failure["model"]) <= 240
            or not failure["model"].isprintable()):
        return None
    return {key: failure[key] for key in ("code", "provider", "model")}


def _is_analysis_receipt_id(value):
    if not isinstance(value, str) or len(value) != 36:
        return False
    try:
        return str(uuid.UUID(value)) == value
    except ValueError:
        return False


def _analysis_failure_evidence(error):
    """Persist bounded identifiers, never arbitrary model/exception context."""
    if (not isinstance(error, AppError) or error.code not in {"role_analysis_failed", "ai_disabled"}
            or not isinstance(error.details, dict)):
        return {}
    failures = error.details.get("failures")
    evidence = {}
    if isinstance(failures, list):
        records = [record for failure in failures[:3] if (record := _analysis_failure_record(failure))]
        if records:
            evidence["failures"] = records
    synthesis_failure = error.details.get("synthesis_failure")
    if synthesis := _analysis_failure_record(synthesis_failure):
        if _is_analysis_receipt_id(synthesis_failure.get("receipt_id")):
            synthesis["receipt_id"] = synthesis_failure["receipt_id"]
        evidence["synthesis_failure"] = synthesis
        receipts = error.details.get("observation_receipts")
        if isinstance(receipts, list):
            evidence["observation_receipts"] = [{"receipt_id": row["receipt_id"], "accepted": row["accepted"]}
                                                for row in receipts[:3] if isinstance(row, dict)
                                                and _is_analysis_receipt_id(row.get("receipt_id"))
                                                and type(row.get("accepted")) is bool]
    return evidence


class JobsService:
    def __init__(self, repository: PostingRepository, acquirer: PostingAcquirer, role_analysis=None):
        self.repository, self.acquirer = repository, acquirer
        self.search_visibility_guards = []
        self.fit = None
        self.role_analysis = role_analysis

    def bind_fit(self, fit):
        self.fit = fit

    def bind_crawler_settings(self, provider):
        self.acquirer.bind_crawler_settings(provider)

    def select_job_ids(self, filters=None, connection=None):
        return self.repository.list(filters, connection=connection, ids_only=True)

    def get_job_snapshots(self, job_ids, connection=None, *, include_deleted=False):
        return self.repository.snapshots(job_ids, connection=connection, include_deleted=include_deleted)

    def revision_stamps(self, job_ids, connection=None):
        return {
            job_id: {key: snapshot[key] for key in ("revision", "state_revision", "source_hash")}
            for job_id, snapshot in self.get_job_snapshots(job_ids, connection=connection, include_deleted=True).items()
        }

    def hide_search_mismatch(self, job_id, search, revision, source_hash, connection):
        if any(guard(job_id, connection) for guard in self.search_visibility_guards):
            return False
        return self.repository.hide_search_mismatch(job_id, search, revision, source_hash, connection)

    def restore_search_match(self, job_id, search, revision, source_hash, connection):
        if any(guard(job_id, connection) for guard in self.search_visibility_guards):
            return False
        return self.repository.restore_search_match(job_id, search, revision, source_hash, connection)

    def register_deletion_port(self, callback):
        self.repository.register_deletion_port(callback)

    def register_post_commit_deletion_port(self, callback, feature=None):
        self.repository.register_post_commit_deletion_port(callback, feature)

    async def acquire_posting(self, payload, *, cancelled=None, import_calls=None):
        try:
            return await self.acquirer.acquire(payload, cancelled=cancelled, import_calls=import_calls)
        except DeterminationFailure as error:
            raise AppError(error.code, "The posting determination is not bound to its captured sources.", 409) from None

    async def acquire_source_page(self, url, *, session=None, captured=None, cancelled=None):
        try:
            return await self.acquirer.source_page(url, session=session, captured=captured, cancelled=cancelled)
        except DeterminationFailure as error:
            raise AppError(error.code, "The captured page exceeds or violates its source contract.", 409) from None

    def validate_posting_url(self, value):
        try:
            return posting_url(value)
        except (TypeError, ValueError):
            raise AppError("invalid_posting_url", "Supply a public HTTP(S) posting URL.") from None

    def record_capture_attempt(self, **data):
        return self.repository.record_attempt(**data)

    def quarantine_posting(self, data, *, job_id=None, expected_revision=None, reason="low_confidence_extraction"):
        return self.repository.quarantine(data, job_id=job_id, expected_revision=expected_revision, reason=reason)

    def list_quarantine(self):
        return self.repository.list_quarantine()

    def decide_quarantine(self, quarantine_id, decision):
        return self.repository.decide_quarantine(quarantine_id, decision)

    def get_posting_snapshot(self, job_id: str, connection=None, *, include_deleted=False) -> dict:
        return self.repository.snapshot(job_id, connection=connection, include_deleted=include_deleted)

    def posting_text_at_revision(self, job_id: str, revision: int, connection) -> str | None:
        return self.repository.posting_text_at_revision(job_id, revision, connection)

    def get_posting_revisions(self, identities, *, connection):
        return self.repository.posting_revisions(identities, connection=connection)

    def get_job(self, job_id: str, connection=None) -> dict:
        return self.get_posting_snapshot(job_id, connection=connection)

    @staticmethod
    def _assessment_refusal(posting):
        if posting.get("deleted"):
            return "job_deleted"
        if posting.get("vacancy_source_conflict"):
            return "vacancy_source_conflict"
        if posting.get("quarantined"):
            return "posting_quarantined"
        if posting.get("active_state") not in {"active", "unknown"}:
            return "posting_inactive"
        if posting.get("content_state") not in {"accepted_detail", "provider_detail"} or not (posting.get("full_description") or "").strip():
            return "posting_description_incomplete"
        return None

    @classmethod
    def assessment_admissible(cls, posting):
        return cls._assessment_refusal(posting) is None

    def assert_assessment_admissible(self, job_id, connection=None):
        return self.assert_assessment_source(job_id, connection=connection)

    def assert_assessment_source(self, job_id, *, vacancy_id=None, posting_revision=None, posting_hash=None, connection=None):
        """Fence the source that authorized an automatic assessment or draft in the writer's transaction."""
        posting = self.get_posting_snapshot(job_id, connection=connection, include_deleted=True)
        if vacancy_id is not None and (posting["vacancy_id"] != vacancy_id or job_id != vacancy_id):
            raise AppError("vacancy_identity_changed", "The verified vacancy representative changed.", 409,
                           {"jobId": job_id, "vacancyId": posting["vacancy_id"]})
        if ((posting_revision is not None and posting["revision"] != posting_revision)
                or (posting_hash is not None and posting["source_hash"] != posting_hash)):
            raise AppError("posting_source_changed", "The accepted posting changed before publication.", 409,
                           {"jobId": job_id, "currentRevision": posting["revision"]})
        if reason := self._assessment_refusal(posting):
            raise AppError("posting_assessment_inadmissible", "The saved posting cannot authorize an assessment.", 409,
                           {"jobId": job_id, "reason": reason})
        return posting

    def application_admissibility(self, job_id, connection=None):
        snapshot = self.get_posting_snapshot(job_id, connection=connection)
        return {
            key: snapshot[key]
            for key in ("job_id", "revision", "source_hash", "quarantined", "active_state", "needs_enrichment")
        }

    def snapshot(self, job_id: str, connection=None) -> dict:
        return self.get_posting_snapshot(job_id, connection=connection)

    def assert_posting_current(self, job_id: str, revision: int, source_hash=None, connection=None) -> dict:
        return self.repository.assert_current(job_id, revision, source_hash, connection=connection)

    def list_jobs(self, filters=None, connection=None) -> dict:
        filters = filters or {}
        score_sort = filters.get("sort") in {"fit_score", "fitScore", "score"}
        score_filter = any(
            filters.get(key) is not None for key in ("minFitScore", "maxFitScore", "min_fit_score", "max_fit_score")
        )
        if not score_sort and not score_filter:
            return self.repository.list(filters, connection=connection)
        if self.fit is None:
            raise AppError("fit_unavailable", "Fit filters require the Fit feature.", 409)
        rows, offset = [], 0
        while True:
            page = self.repository.list(
                {**filters, "sort": "created_at", "limit": 1000, "offset": offset}, connection=connection
            )
            rows.extend(page["jobs"])
            offset += len(page["jobs"])
            if offset >= page["total"] or not page["jobs"]:
                break
        summaries = self.fit.summary_for_jobs([row["job_id"] for row in rows], connection=connection)
        for row in rows:
            summary = summaries.get(row["job_id"], {})
            row["fit"] = summary
            row["fit_score"] = (
                summary.get("score", {}).get("score") if summary.get("current") and summary.get("score") else None
            )
        lower, upper = (
            filters.get("minFitScore", filters.get("min_fit_score")),
            filters.get("maxFitScore", filters.get("max_fit_score")),
        )
        if lower is not None:
            rows = [row for row in rows if row["fit_score"] is not None and row["fit_score"] >= float(lower)]
        if upper is not None:
            rows = [row for row in rows if row["fit_score"] is not None and row["fit_score"] <= float(upper)]
        if score_sort:
            descending = str(filters.get("direction") or "desc").lower() != "asc"
            rows.sort(
                key=lambda row: (
                    row["fit_score"] is None,
                    -(row["fit_score"] or 0) if descending else row["fit_score"] or 0,
                    row["job_id"],
                )
            )
        limit, offset = max(1, min(1000, int(filters.get("limit") or 100))), max(0, int(filters.get("offset") or 0))
        return {"jobs": rows[offset : offset + limit], "total": len(rows), "limit": limit, "offset": offset}

    def digest_summary(self, since=None) -> dict:
        snapshots = self.list_job_snapshots(since)
        return {"jobs": snapshots, "new_jobs": len(snapshots), "total": self.list_jobs({"limit": 1})["total"]}

    def resolve_url(self, url: str, connection=None) -> dict | None:
        return self.repository.resolve_url(url, connection=connection)

    def possibly_known_listings(self, postings: list[dict]) -> set[int]:
        return self.repository.possibly_known_listings(postings)

    @staticmethod
    def validate_listing(data: dict) -> None:
        try:
            canonical_posting(data)
        except ValueError:
            raise AppError("invalid_posting", "The posting fields are invalid.") from None

    def resolve_posting(self, data: dict, connection=None, *, verified_opening=None) -> dict | None:
        try:
            return self.repository.resolve_posting(data, connection=connection, verified_opening=verified_opening)
        except ValueError:
            raise AppError("invalid_posting", "The posting fields are invalid.") from None

    def read_capture_receipt(self, receipt_key: str, expected_fingerprint=None, *, connection=None) -> dict | None:
        return self.repository.capture_receipt(receipt_key, expected_fingerprint=expected_fingerprint, connection=connection)

    def list_job_snapshots(
        self, since=None, *, include_inactive=False, include_hidden=False, include_deleted=False, connection=None
    ):
        jobs, offset = [], 0
        while True:
            page = self.list_jobs(
                {
                    "since": since,
                    "include_hidden": include_hidden,
                    "include_deleted": include_deleted,
                    "limit": 1000,
                    "offset": offset,
                },
                connection=connection,
            )
            jobs.extend(
                job
                for job in page["jobs"]
                if include_inactive
                or job["active_state"] not in {"closed", "expired", "removed", "location_incompatible"}
            )
            offset += len(page["jobs"])
            if offset >= page["total"] or not page["jobs"]:
                return jobs

    def capture(
        self,
        data: dict,
        *,
        expected_revision=None,
        receipt_key=None,
        receipt_fingerprint=None,
        job_id=None,
        guard=None,
        on_accepted=None,
        connection=None,
        discovery_observation=False,
        existing_only=False,
        verified_opening: VerifiedOpening | None = None,
        resolve_source_conflict=False,
        authored_update=False,
    ) -> dict:
        # Authored fields are an explicit user source. This path does not invent
        # availability, employer identity, quality or semantic equivalence.
        if not isinstance(data, dict):
            raise AppError("invalid_posting", "The posting must be a JSON object.")
        payload = dict(data)
        payload.setdefault("source_id", "manual")
        payload.setdefault("active_state", "unknown")
        payload.setdefault("provenance", {"authority": "user_authored", "sourceKind": "manual_capture"})
        try:
            result = self.repository.capture(
                payload,
                expected_revision=expected_revision,
                receipt_key=receipt_key,
                job_id=job_id,
                receipt_fingerprint=receipt_fingerprint,
                guard=guard,
                on_accepted=on_accepted,
                connection=connection,
                discovery_observation=discovery_observation,
                existing_only=existing_only,
                verified_opening=verified_opening,
                resolve_source_conflict=resolve_source_conflict,
                authored_update=authored_update,
            )
            if result and result.get("deleted") and not discovery_observation:
                raise AppError("job_deleted", "Restore the saved job before capturing or refreshing this locator.", 409)
            return result
        except ValueError:
            raise AppError("invalid_posting", "The posting fields are invalid.") from None

    def ingest(self, data: dict, *, receipt_key=None, guard=None, connection=None, existing_only=False, verified_opening=None) -> dict | None:
        """Public Discovery adapter port; all canonical writes still belong here."""
        return self.capture(
            data, receipt_key=receipt_key, guard=guard, connection=connection, discovery_observation=True,
            existing_only=existing_only, verified_opening=verified_opening,
        )

    async def _verify_locator(self, locator):
        if isinstance(locator, GreenhousePost):
            return await self.acquirer.verify_greenhouse_post(locator)
        return await self.acquirer.verify_ashby_post(locator)

    is_verified_employer_posting = staticmethod(is_verified_employer_posting)

    async def verify_discovery_opening(self, posting, *, source_activity=None):
        # This port is called by the Discovery adapter on its own observed fields.
        # Neither the JSON capture endpoint nor a caller's provenance can invoke it.
        locator = opening_locator(posting["url"]) or opening_locator(posting.get("application_url") or "")
        if locator is None:
            return None
        prior = self.repository.verified_sighting(posting, locator)
        if prior is not None:
            return prior
        try:
            async with (source_activity() if source_activity else nullcontext()):
                return await self._verify_locator(locator)
        except AppError as error:
            if error.code not in {"employer_posting_unverified", "posting_fetch_unavailable", "posting_fetch_failed",
                                  "posting_fetch_blocked", "posting_provider_unavailable", "posting_provider_invalid_response"}:
                raise
            return None

    async def capture_external(
        self, payload: dict, *, cancelled=None, guard=None, receipt_fingerprint=None, on_accepted=None, import_calls=None,
        expected_description=None,
    ) -> dict:
        if not isinstance(payload, dict):
            raise AppError("invalid_posting", "The capture must be a JSON object.")
        receipt_key = payload.get("receipt_key") or payload.get("receiptKey") or payload.get("captureId")
        receipt_fingerprint = receipt_fingerprint or digest(payload)
        if receipt_key:
            accepted = self.read_capture_receipt(receipt_key, expected_fingerprint=receipt_fingerprint)
            if accepted is not None:
                return accepted
        try:
            url = posting_url(payload.get("url") or payload.get("postingUrl") or "")
        except (ValueError, TypeError):
            raise AppError("invalid_posting_url", "Supply a public HTTP(S) posting URL.") from None
        existing = self.resolve_url(url) if url else None
        employer_locator = opening_locator(url)
        if existing is not None and existing.get("deleted"):
            raise AppError("job_deleted", "Restore the saved job before capturing or refreshing this locator.", 409)
        expected = payload.get("expectedRevision", payload.get("expected_revision"))
        if existing and expected is None:
            expected = existing["revision"]
        try:
            posting = await self.acquire_posting(payload, cancelled=cancelled, import_calls=import_calls)
            if expected_description is not None and posting["description"] != expected_description:
                raise AppError("chrome_posting_description_mismatch", "The parser could not bind the exact captured LinkedIn description.", 409)
            if cancelled and cancelled():
                raise AppError("action_cancelled", "Capture was cancelled.", 409)
            if posting.pop("quarantine", False):
                quarantine_id = self.repository.quarantine(
                    posting,
                    job_id=existing["job_id"] if existing else None,
                    expected_revision=expected,
                    reason="low_confidence_extraction",
                    guard=guard,
                )
                raise AppError(
                    "posting_quarantined",
                    "The extracted posting needs explicit review.",
                    409,
                    {"quarantineId": quarantine_id},
                )
            verified_opening = None
            if employer_locator is not None:
                captured = opening_locator(posting["canonical_url"])
                if captured is None or captured.record_url != employer_locator.record_url:
                    raise AppError("employer_posting_unverified", "The captured employer page identifies a different posting.", 409)
                verified_opening = await self._verify_locator(employer_locator)
            elif posting["provenance"].get("observedEmployerRedirect"):
                verified_opening = await self._verify_locator(opening_locator(posting["canonical_url"]))
            elif posting["provenance"].get("observedApplicationLink"):
                verified_opening = await self.verify_discovery_opening(posting)
            if existing is not None and verified_opening is None:
                posting = await self.acquirer.verify_refresh_identity(existing, posting, import_calls=import_calls)
            if expected_description is not None and existing and existing["company"] and not posting["company"]:
                # This exact Chrome refresh established new description evidence. An absent
                # employer field carries no new evidence about the saved company's identity.
                posting["company"] = existing["company"]
                posting["provenance"]["retainedFields"] = {
                    "company": {"postingRevision": existing["revision"], "sourceHash": existing["source_hash"]},
                }
            if cancelled and cancelled():
                raise AppError("action_cancelled", "Capture was cancelled.", 409)
            result = self.capture(
                posting,
                job_id=existing["job_id"] if existing else None,
                expected_revision=expected,
                receipt_key=receipt_key,
                receipt_fingerprint=receipt_fingerprint,
                guard=guard,
                on_accepted=on_accepted,
                verified_opening=verified_opening,
            )
            self.repository.record_attempt(job_id=result["job_id"], url=url, state="accepted")
            return result
        except Exception as error:
            capture_failure = _capture_failure_evidence(error)
            self.repository.record_attempt(
                job_id=existing["job_id"] if existing else None,
                url=url,
                failure_code=getattr(error, "code", "capture_failed"),
                data={"captureEvidence": (getattr(error, "details", None) or {}).get("captureEvidence"),
                      **({"captureFailure": capture_failure} if capture_failure else {})},
            )
            raise

    async def refresh(
        self, job_id: str, *, expected_revision=None, expected_source_hash=None, receipt_key=None, cancelled=None, guard=None,
        observe_navigation=None, before_acquire=None, chrome_capture=None,
    ) -> dict:
        receipt_fingerprint = digest({"operation": "refresh", "job_id": job_id, "expected_revision": expected_revision})
        if receipt_key:
            if expected_revision is None:
                raise AppError(
                    "expected_revision_required", "A restart-safe refresh needs its original posting revision."
                )
            accepted = self.read_capture_receipt(receipt_key, expected_fingerprint=receipt_fingerprint)
            if accepted is not None:
                return accepted
        current = self.get_job(job_id)
        if expected_revision is not None:
            self.assert_posting_current(job_id, expected_revision, expected_source_hash)
        if before_acquire is not None:
            await before_acquire()
            self.assert_posting_current(job_id, current["revision"], expected_source_hash)
            if cancelled and cancelled():
                raise AppError("action_cancelled", "Capture was cancelled.", 409)
        payload = {
            "url": current["url"],
            "source_id": current["source_id"],
            "source_native_id": current.get("source_native_id") or "",
            "expectedRevision": current["revision"],
            "receipt_key": receipt_key,
        }
        if chrome_capture is not None:
            payload.update(
                html="<pre>" + escape(chrome_capture["postingText"]) + "</pre>",
                finalUrl=chrome_capture["capturedUrl"],
                capturedAt=chrome_capture["receivedAt"],
                provenance={"sourceKind": "paired_chrome_posting_capture", "taskId": chrome_capture["taskId"],
                            **({"captureMode": "existing_page"} if chrome_capture.get("captureMode") == "existing_page" else {})},
            )
        token = navigation_observer.set(observe_navigation)
        try:
            return await self.capture_external(
                payload,
                cancelled=cancelled,
                guard=guard,
                receipt_fingerprint=receipt_fingerprint,
                expected_description=chrome_capture["description"] if chrome_capture is not None else None,
            )
        finally:
            navigation_observer.reset(token)

    async def check_availability(self, job_id, *, expected_revision=None, receipt_key=None, cancelled=None):
        fingerprint = digest({"operation": "availability", "job_id": job_id, "expected_revision": expected_revision})
        if receipt_key:
            accepted = self.read_capture_receipt(receipt_key, expected_fingerprint=fingerprint)
            if accepted:
                return {**accepted, "availability": accepted.get("capture_provenance", {}).get("availability")}
        current = self.get_job(job_id)
        if expected_revision is not None:
            self.assert_posting_current(job_id, expected_revision)
        try:
            captured = await self.acquirer.availability(current, cancelled=cancelled)
            accepted = self.capture(
                captured,
                job_id=job_id,
                expected_revision=current["revision"],
                receipt_key=receipt_key,
                receipt_fingerprint=fingerprint,
            )
            return {**accepted, "availability": accepted["capture_provenance"]["availability"]}
        except Exception as error:
            self.record_capture_attempt(
                job_id=job_id,
                url=current["url"],
                failure_code=getattr(error, "code", "availability_check_failed"),
                data={"operation": "availability"},
            )
            raise

    def get_availability(self, job_id, connection=None):
        return self.repository.availability(job_id, connection=connection)

    def update(self, job_id, changes):
        expected = changes.get("expectedRevision", changes.get("expected_revision"))
        if expected is None:
            raise AppError("expected_revision_required", "Supply the saved posting revision.")
        current = self.assert_posting_current(job_id, expected)
        allowed = {
            "title",
            "company",
            "description",
            "text",
            "location",
            "salary",
            "application_url",
            "applicationUrl",
            "url",
        }
        edited = {k: v for k, v in changes.items() if k in allowed}
        if "applicationUrl" in edited:
            edited["application_url"] = edited.pop("applicationUrl")
        if "text" in edited:
            edited["description"] = edited.pop("text")
        if "description" in edited:
            edited["full_description"] = edited["enriched_description"] = edited["description"]
        payload = {
            **current,
            **edited,
            "provenance": {"authority": "user_authored", "previousRevision": current["revision"]},
        }
        # Do not retain a conflicting hash/clock from the snapshot being edited.
        payload.pop("observed_at", None)
        return self.capture(payload, job_id=job_id, expected_revision=expected, authored_update=True, resolve_source_conflict=bool(edited.get("description")))

    def history(self, job_id):
        return self.repository.history(job_id)

    def employer_postings(self, job_id):
        return self.repository.employer_postings(job_id)

    async def verify_employer_posting(self, job_id, payload):
        expected = payload.get("expectedRevision")
        if type(expected) is not int or expected < 1:
            raise AppError("expected_revision_required", "Supply the saved posting revision.")
        url = self.validate_posting_url(payload.get("url"))
        locator = opening_locator(url)
        if locator is None:
            raise AppError("unsupported_employer_posting", "Enter the exact HTTPS URL of a Greenhouse or Ashby job post.")
        self.assert_posting_current(job_id, expected)
        return self.repository.attach_verified_post(job_id, expected, await self._verify_locator(locator))

    def set_visibility(self, job_ids, action, **options):
        return self.repository.set_visibility(job_ids, action, **options)

    def create_delete_selection(self, job_ids=None, filters=None):
        if job_ids is not None and (
            not isinstance(job_ids, list)
            or len(job_ids) > 1000
            or not all(isinstance(job_id, str) for job_id in job_ids)
        ):
            raise AppError("invalid_job_selection", "Select at most 1,000 saved Jobs.")
        if filters is not None and not isinstance(filters, dict):
            raise AppError("invalid_job_query", "The saved-job selection filters must be an object.")
        return self.repository.create_delete_selection(job_ids, filters)

    def get_analysis(self, job_id, connection=None):
        return self.repository.analysis(job_id, connection=connection)

    def current_analysis_bindings(self, postings, *, connection):
        return self.repository.current_analysis_bindings(postings, connection=connection)

    async def analyze(
        self, job_id, *, expected_revision=None, models=None, force=False, cancelled=None, operation_id=None
    ):
        operation_fingerprint = digest(
            {"job_id": job_id, "expected_revision": expected_revision, "models": models, "force": force}
        )
        if operation_id:
            accepted = self.repository.analysis_operation(operation_id, operation_fingerprint)
            if accepted:
                return accepted
        posting = self.get_job(job_id)
        if expected_revision is not None:
            self.assert_posting_current(job_id, expected_revision)
        previous = self.get_analysis(job_id)
        if previous["current"] and not force and self.role_analysis.can_reuse(posting, previous["accepted"], models=models):
            return (
                self.repository.bind_analysis_operation(operation_id, operation_fingerprint, posting, previous)
                if operation_id
                else previous
            )
        if not posting["description"]:
            raise AppError("posting_description_missing", "Capture the complete posting before role analysis.", 409)
        try:
            result = await self.role_analysis.analyze(
                posting, models=models, cancelled=cancelled,
                refresh_identity=(operation_id or str(uuid.uuid4())) if force else None,
            )
            result.update(operation_id=operation_id, operation_fingerprint=operation_fingerprint)
            return self.repository.save_analysis(posting, result, cancelled=cancelled)
        except Exception as error:
            failure_evidence = _analysis_failure_evidence(error)
            self.record_capture_attempt(
                job_id=job_id,
                url=posting["url"],
                failure_code=getattr(error, "code", "role_analysis_failed"),
                data={"operation": "role_analysis", **failure_evidence},
            )
            raise
