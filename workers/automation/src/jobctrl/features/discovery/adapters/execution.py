"""JobStreaming search execution, checkpoints and durable admission."""

from __future__ import annotations

import asyncio

from collections.abc import Awaitable, Callable
from contextlib import nullcontext
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
import re
import threading
from urllib.parse import parse_qsl, urlsplit

from jobctrl.app.errors import AppError
from jobctrl.features.discovery.adapters.board_diagnostics import board_access_error, board_rate_limit_error
from jobctrl.features.discovery.chrome_capture import ChromeCapturePending
from jobctrl.features.discovery.domain import REQUIREMENTS_ROLE_POLICY, LINKEDIN_REQUEST_INTERVAL_SECONDS, excluded_title, posting_receipt_key, retry_after_seconds, with_provider_detail
from jobctrl.features.discovery.qualification import ROLE_TARGET_POLICIES
from jobctrl.features.discovery.remote_search import posting_age_evidence, provider_scope, validate_remote_search_scope
from jobctrl.features.discovery.adapters.checkpoints import ProviderCheckpointStore


# A zero-result guest fragment can consist of the doctype and empty comments.
_EMPTY_LINKEDIN_LISTINGS = re.compile(r"\s*(?:<!doctype\s+html\s*>\s*)?(?:<!--\s*-->\s*)*", re.IGNORECASE)


# These fields come from the complete job record or the individual job page
# in pinned JobStreaming 0.1.0. Other adapters can return card excerpts under
# the same JobPost.description field.
_COMPLETE_DESCRIPTION_FIELDS = {
    "indeed": "job.description.html",
    "glassdoor": "jobview.job.description",
    "bdjobs": "job_detail.description",
}


@dataclass
class _Listing:
    key: str
    posting: dict
    excluded_by_age: bool
    needs_role_check: bool
    fetch_detail: Callable[[], Awaitable[str | None]]
    title_decision: dict | None = None
    screen_error: AppError | None = None


class _BoardRequests:
    def __init__(self, repository, lease, unit_id, board, stop, context):
        self.repository = repository
        self.lease = lease
        self.unit_id = unit_id
        self.board = board
        self.stop = stop
        self.context = context
        self.interval = LINKEDIN_REQUEST_INTERVAL_SECONDS if board == "linkedin" else 0
        self.limited = False
        self.advertised = False
        self.transient_delay = None
        self.linkedin_listing_ending = None

    def _coordinates(self, url):
        from jobctrl.features.discovery.adapters.jobstreaming import detail_job_key

        if self.board != "linkedin":
            return "listing", None
        path = urlsplit(url or "").path
        if path.endswith("/jobs-guest/jobs/api/seeMoreJobPostings/search"):
            return "listing", None
        if "/jobs/view/" in path:
            key = detail_job_key.get()
            receipt = posting_receipt_key(self.lease["run_id"], self.unit_id, self.board, key) if key else None
            return "detail", receipt
        return "other", None

    def _pace(self, phase, receipt, *, reserve):
        from jobstreaming.exception import RateLimitError

        slot = self.repository.reserve_board_request(self.lease, self.board, self.interval,
                                                     unit_id=self.unit_id, phase=phase, receipt_key=receipt, reserve=reserve)
        if slot["cooldown"] > 0:
            self.limited = self.advertised = True
            raise RateLimitError("The source is cooling down.", retry_after=slot["cooldown"])
        return slot["pace"]

    def request(self, send_request, method, url, **kwargs):
        from jobstreaming.exception import StreamCancelledError

        phase, receipt = self._coordinates(url)

        def cancelled():
            return self.stop.is_set() or self.context.cancelled()

        while not cancelled():
            # Pacing precedes admission. Recheck under the permit because a
            # concurrent request (including a Chrome capture) can claim the turn.
            pace = self._pace(phase, receipt, reserve=False) if self.interval else 0
            if not pace:
                gate = self.context.source_transport
                with gate(cancelled) if gate else nullcontext(True) as granted:
                    if not granted or cancelled():
                        break
                    pace = self._pace(phase, receipt, reserve=True)
                    if not pace:
                        requested = datetime.now(timezone.utc)
                        response = send_request(method, url, **kwargs)
                        self.observe(response, requested, url, kwargs.get("params"))
                        return response
            self.stop.wait(pace)
        raise StreamCancelledError("Discovery stopped.")

    def observe(self, response, requested, original_url, params):
        response_url = getattr(response, "url", None)
        phase, receipt = self._coordinates(response_url)
        observed = datetime.now(timezone.utc)
        delay = retry_after_seconds(response.headers.get("Retry-After"), observed)
        if self.board == "linkedin" and self._coordinates(original_url)[0] == "listing":
            original, final = urlsplit(original_url), urlsplit(response_url or "")
            expected_query = parse_qsl(original.query, keep_blank_values=True)
            expected_query.extend((str(key), str(value)) for key, value in (params or {}).items())
            same_endpoint = (
                not getattr(response, "history", ())
                and (original.scheme, original.netloc, original.path) == (final.scheme, final.netloc, final.path)
                and sorted(expected_query) == sorted(parse_qsl(final.query, keep_blank_values=True))
            )
            self.linkedin_listing_ending = {"httpStatus": response.status_code,
                "emptyDocument": _EMPTY_LINKEDIN_LISTINGS.fullmatch(response.text) is not None, "sameEndpoint": same_endpoint}
        if response.status_code == 429:
            self.limited = True
            self.advertised = delay is not None and delay > 0
        elif response.status_code in {408, 425} or 500 <= response.status_code < 600:
            self.transient_delay = delay
        self.repository.provider_response(self.lease, self.board, self.unit_id, phase,
                                          response.status_code, observed, delay, self.interval, requested, receipt)


class DiscoveryExecutionAdapter:
    def __init__(self, repository, *, jobs, workspace, chrome_capture):
        self.repository, self.jobs = repository, jobs
        self.workspace = Path(workspace)
        self.chrome_capture = chrome_capture
        self._signals = {}
        self._admit = None
        self._screen_titles = None

    def bind_admission(self, admission, screen_titles):
        self._admit, self._screen_titles = admission, screen_titles

    def begin(self, lease):
        key = (lease["run_id"], lease["epoch"])
        self._signals[key] = threading.Event()

    def stop(self, lease):
        key = (lease["run_id"], lease["epoch"])
        signal = self._signals.pop(key, None)
        if signal is not None:
            signal.set()

    async def run_board_unit(self, context, lease, unit, settings, previous, turn=None, *, existing_page_receipt=None, known_only=False):
        """Receive at most one SDK page and drain its saved listings before advancing."""
        from jobstreaming.exception import JobStreamingError
        from jobctrl.features.discovery.adapters.jobstreaming import JobStreamingGateway, JobStreamingSearchSpec
        from jobctrl.features.discovery.adapters.synthetic_jobstreaming import controlled_registry

        spec = JobStreamingSearchSpec(**{k: tuple(v) if k == "sites" else v for k, v in unit.items()
                                         if k not in {"unit_id", "cursor", "source_family", "source_id"}})
        if known_only:
            # The last admission may already have committed before a restart.
            # Only inspect cards on disk, without resuming any source requests.
            pending = self.repository.pending_postings(lease, unit)
            if not pending:
                return
            locators = [{"url": listing["job"]["job_url"], "source_id": "jobstreaming:" + listing["site"],
                         "source_native_id": listing["key"],
                         "application_url": (cached or {}).get("application_url") or listing["job"].get("job_url_direct")}
                        for _, listing, cached in pending]
            known = [pending[index] for index in sorted(self.jobs.possibly_known_listings(locators))]
            items = [self._restore_listing(lease, unit["unit_id"], settings, spec, JobStreamingGateway(), None, *row)
                     for row in known]
            await self._screen_titles(context, lease, unit, settings, items, known_only=True)
            for item, receipt in zip(items, known):
                if item.screen_error:
                    continue
                posting = item.posting
                if receipt[2] and (description := await item.fetch_detail()):
                    posting = with_provider_detail(posting, description)
                await self._admit(context, lease, unit, settings, posting, item.key,
                                  forced_exclusion=item.excluded_by_age, known_only=True, title_decision=item.title_decision)
            if error := next((item.screen_error for item in items if item.screen_error), None):
                raise error
            return
        validate_remote_search_scope(spec.sites, location=spec.location, remote_only=spec.remote_only, hours_old=spec.hours_old)
        scopes = [provider_scope(site, location=spec.location, remote_only=spec.remote_only, hours_old=spec.hours_old)
                  for site in spec.sites]
        if not settings.get("_criteriaAsOf") and any(scope["localAgeCheck"] for scope in scopes):
            raise AppError("discovery_criteria_reference_missing", "Restart this search to bind its posting-age reference.", 409)
        key = lease["run_id"], lease["epoch"]
        stop = self._signals[key]
        gateway = JobStreamingGateway()
        registry = controlled_registry(self.workspace)
        transports = {}
        for site in spec.sites:
            observer = _BoardRequests(self.repository, lease, unit["unit_id"], site, stop, context)
            transports[site] = observer
            registry = gateway.configure_transport(registry, site, observer)
        recorded = dict((previous or {}).get("result") or {})
        recorded.pop("chromeCaptureWakeAt", None)
        pending = self.repository.pending_postings(lease, unit)
        try:
            if existing_page_receipt is not None:
                receipt = next((row for row in pending if row[0] == existing_page_receipt and row[2]), None)
                if receipt is not None:
                    item = self._restore_listing(lease, unit["unit_id"], settings, spec, gateway, registry, *receipt)
                    await self._screen_titles(context, lease, unit, settings, [item])
                    result = await self._process_listing(context, lease, unit, settings, item, None)
                    if result["budget_reached"]:
                        self.repository.save_unit(lease, unit, status="budget_exhausted", result={**recorded, "termination": "budget_exhaustion"})
                    else:
                        self.repository.save_unit(lease, unit, status="page_received", result=recorded)
                return
            if not pending and not recorded.get("sourceTerminations"):
                self.repository.save_unit(lease, unit, status="running", result=recorded)
                await asyncio.to_thread(self._receive_page, context, lease, unit, spec, registry, gateway, stop, recorded, transports)
                pending = self.repository.pending_postings(lease, unit)
            items = [self._restore_listing(lease, unit["unit_id"], settings, spec, gateway, registry, *row) for row in pending]
            await self._screen_titles(context, lease, unit, settings, items)
            disposition = await self._drain_page(context, lease, unit, settings, items, turn, stop)
            if disposition == "budget_exhausted":
                self.repository.save_unit(lease, unit, status=disposition, result={**recorded, "termination": "budget_exhaustion"})
                return
            if disposition == "waiting_for_query_turn":
                self.repository.save_unit(lease, unit, status=disposition, result=recorded)
                return True
        except ChromeCapturePending as capture:
            self.repository.save_unit(lease, unit, status="waiting_for_source",
                                      result={**recorded, "chromeCaptureWakeAt": capture.wake_at})
            return True
        except JobStreamingError as error:
            if context.cancelled() or stop.is_set():
                raise AppError("action_cancelled", "Discovery was cancelled.", 409) from None
            board = getattr(error, "board", unit["sites"][0])
            transport = transports[board]
            if error.code.value == "transient_network" and recorded.get("networkRetries", 0) < 2:
                count = recorded.get("networkRetries", 0) + 1
                recorded["networkRetries"] = count
                advertised_delay = transport.transient_delay
                delay = max(5 * 2 ** (count - 1), advertised_delay or 0, error.retry_after or 0)
                self.repository.defer_transient(lease, unit, recorded, board, delay, advertised=advertised_delay == delay)
                return True
            if error.code.value != "rate_limited":
                raise AppError("discovery_provider_" + error.code.value, "The search source could not complete the request.", 502) from None
            if transport.limited:
                advertised = transport.advertised
            else:
                advertised = bool(error.retry_after)
                self.repository.record_rate_limit_response(lease, {"board": board, "unitId": unit["unit_id"],
                    "phase": "acquisition", "retryAfterSeconds": error.retry_after, "leaseEpoch": lease["epoch"]})
            # LinkedIn's cooldown is persisted even when the response omits a retry time.
            if board == "linkedin" or advertised:
                self.repository.save_unit(lease, unit, status="waiting_for_source", result=recorded)
                return True
            raise board_rate_limit_error() from None
        recorded.pop("networkRetries", None)
        reasons = recorded.get("sourceTerminations", {})
        if reasons:
            for site, reason in reasons.items():
                if spec.results_per_site is None and reason != "source_exhausted":
                    raise AppError("discovery_provider_" + reason, "The source stopped before confirmed exhaustion.", 502)
                self.repository.source_result(lease, "jobstreaming:" + site, "completed")
                self.repository.source_recovered(lease, site)
            self.repository.save_unit(lease, unit, status="completed", result=recorded)
            return
        self.repository.save_unit(lease, unit, status="page_received", result=recorded)
        return True

    def _receive_page(self, context, lease, unit, spec, registry, gateway, stop, recorded, transports):
        from jobstreaming import ErrorEvent, JobEvent, ProgressEvent, SearchCompleteEvent, SiteCompleteEvent
        from jobstreaming.exception import RateLimitError, TransientNetworkError

        store = ProviderCheckpointStore(self.repository, lease, unit["unit_id"])
        page_reviewed = threading.Event()
        with gateway.open_stream(spec, checkpoint_store=store, cancel_event=stop, registry=registry,
                                 page_accepted=page_reviewed, max_retries=0) as stream:
            def acknowledge(connection):
                with store.writing(connection):
                    stream.ack(event)
                if isinstance(event, (ProgressEvent, SiteCompleteEvent)) and event.site.value == "linkedin":
                    self.repository.commit_linkedin_retry_progress(connection, lease, unit["unit_id"], "listing", "page_acknowledged")

            for event in stream:
                if context.cancelled():
                    raise AppError("action_cancelled", "Discovery was cancelled.", 409)
                self.repository.heartbeat(lease)
                if isinstance(event, JobEvent):
                    site = event.site.value
                    receipt = posting_receipt_key(lease["run_id"], unit["unit_id"], site, event.job_key)
                    listing = {"job": event.job.model_dump(mode="json"), "site": site, "key": event.job_key,
                               "emittedAt": event.emitted_at.isoformat()}
                    self.repository.record_listing(lease, unit, receipt, site, event.job_key, listing, acknowledge)
                    continue
                if isinstance(event, ErrorEvent):
                    if event.reset_checkpoint:
                        raise AppError("discovery_checkpoint_incompatible", "The provider requires an explicit cursor reset.", 409)
                    if event.code.value in {"rate_limited", "transient_network"}:
                        # Keep the last acknowledged page and its pending jobs.
                        kind = RateLimitError if event.code.value == "rate_limited" else TransientNetworkError
                        error = kind("A search source could not complete this page.", retry_after=event.retry_after)
                        error.board = event.site.value
                        raise error
                    if event.code.value == "authentication_configuration":
                        raise board_access_error(event)
                    raise AppError("discovery_provider_" + event.code.value, "The source could not complete its search.", 502)
                if isinstance(event, SiteCompleteEvent):
                    reason = event.reason.value if event.reason else "unknown"
                    if reason == "unknown" and event.site.value == "linkedin":
                        # JobStreaming 0.1.0 leaves its reason unset on a zero-card response.
                        # A successful empty guest fragment must belong to this exact request.
                        ending = transports["linkedin"].linkedin_listing_ending
                        if ending is not None:
                            recorded["linkedinListingEnding"] = ending
                            if ending["emptyDocument"] and ending["sameEndpoint"] and ending["httpStatus"] in (200, 204):
                                reason = "source_exhausted"
                    recorded.setdefault("sourceTerminations", {})[event.site.value] = reason
                    recorded["termination"] = reason
                    with self.repository.database.transaction() as conn:
                        self.repository.save_unit(lease, unit, status="page_received", result=recorded, connection=conn)
                        acknowledge(conn)
                    continue
                if isinstance(event, ProgressEvent):
                    with self.repository.database.transaction() as conn:
                        self.repository.save_unit(lease, unit, status="page_received", result=recorded, connection=conn)
                        acknowledge(conn)
                    progress = event.progress
                    if (progress.has_more is not False and progress.completed_units < gateway.build_request(spec).max_pages
                            and (spec.results_per_site is None or progress.jobs_emitted < spec.results_per_site)):
                        return
                    page_reviewed.set()
                    continue
                stream.ack(event)
                if isinstance(event, SearchCompleteEvent) and event.completed:
                    return
            raise AppError("discovery_provider_incomplete", "The provider search has not completed.", 502)

    async def _drain_page(self, context, lease, unit, settings, items, turn, stop):
        first_error = next((item.screen_error for item in items if item.screen_error), None)
        for index, current in enumerate(items):
            if context.cancelled():
                raise AppError("action_cancelled", "Discovery was cancelled.", 409)
            if current.screen_error:
                continue
            reading = None

            async def read_next_detail():
                if context.cancelled() or self.repository.budget_remaining(lease, settings["newJobLimit"]) < 2:
                    return
                upcoming = items[index + 1]
                accepts_detail = (upcoming.title_decision["verdict"] in {"match", "ambiguous"}
                                  if settings.get("_linkedinTitlePolicy") and upcoming.title_decision else upcoming.needs_role_check)
                if (accepts_detail and not upcoming.screen_error and not upcoming.excluded_by_age
                        and not upcoming.posting["description"].strip()
                        and not excluded_title(settings, upcoming.posting["title"])
                        and self.jobs.resolve_posting(upcoming.posting) is None):
                    await upcoming.fetch_detail()

            def start_read():
                nonlocal reading
                if index + 1 < len(items) and (turn is None or turn.allowance - turn.created >= 2):
                    reading = asyncio.create_task(read_next_detail())

            try:
                result = await self._process_listing(
                    context, lease, unit, settings, current, start_read if current.needs_role_check else None,
                )
                # Admission of the reviewed posting commits before a later detail error can defer the unit.
                if reading is not None:
                    await asyncio.shield(reading)
            except BaseException:
                if reading is not None:
                    if not reading.done():
                        stop.set()
                    await asyncio.gather(reading, return_exceptions=True)
                raise
            if result["budget_reached"]:
                if first_error:
                    raise first_error
                return "budget_exhausted"
            if turn and turn.record(result):
                return "waiting_for_query_turn"
        if first_error:
            raise first_error
        return None

    def _restore_listing(self, lease, unit_id, settings, spec, gateway, registry, key, listing, cached):
        from jobstreaming import JobEvent, Site
        from jobstreaming.exception import DetailFetchUnsupportedError, JobStreamingError

        event = JobEvent(sequence=0, emitted_at=datetime.fromisoformat(listing["emittedAt"]), site=Site(listing["site"]),
                         job=gateway.restore_posting(listing["job"]), job_key=listing["key"], resume_state={})
        row = gateway.frame_for_job_event(event, spec).iloc[0].to_dict()
        def text(field):
            value = row.get(field)
            return str(value) if value is not None and str(value).lower() not in {"nan","none","<na>"} else ""
        posting = {"url": text("job_url"), "title": text("title"), "company": text("company"),
                   "description": text("description"), "location": text("location"),
                   "salary": " ".join(filter(None, (text("min_amount"), text("max_amount"), text("currency"), text("interval")))),
                   "application_url": text("job_url_direct"), "source_id": "jobstreaming:" + listing["site"],
                   "source_native_id": event.job_key, "observed_at": listing["emittedAt"],
                   "provenance": {"authority": "provider", "provider": "jobstreaming", "sourceKind": "search_result", "jobKey": event.job_key}}
        description_field = _COMPLETE_DESCRIPTION_FIELDS.get(listing["site"])
        if description_field and posting["description"].strip():
            posting = with_provider_detail(posting, posting["description"], method="jobstreaming.job_record")
            posting["provenance"]["descriptionField"] = description_field
        scope = provider_scope(listing["site"], location=spec.location, remote_only=spec.remote_only, hours_old=spec.hours_old)
        if settings.get("_roleAdmissionPolicy") == REQUIREMENTS_ROLE_POLICY or (listing["site"] == "linkedin" and settings.get("_linkedinTitlePolicy")):
            posting["provenance"]["providerSearchScope"] = {"query": spec.query, "location": scope["location"],
                                                            "remoteOnly": scope["remote_only"]}
        age = None
        if scope["localAgeCheck"]:
            age = posting_age_evidence(listing["site"], event.job.date_posted, hours_old=spec.hours_old, reference=settings["_criteriaAsOf"])
            posting["provenance"].update(postingAge=age, providerHoursOld=scope["hours_old"])

        async def fetch_detail():
            nonlocal cached
            if cached is None:
                if event.site == Site.LINKEDIN and event.job.id:
                    cached = self.repository.reusable_linkedin_detail(lease, event.job_key)
                if cached is None and event.site == Site.LINKEDIN:
                    cached = self.chrome_capture.detail(lease, unit_id, key)
                    if cached and "wakeAt" in cached:
                        raise ChromeCapturePending(cached["wakeAt"])
                if cached is None:
                    try:
                        detail = await asyncio.to_thread(gateway.fetch_detail_for_job_event, event, registry=registry)
                    except DetailFetchUnsupportedError:
                        detail = None
                        cached = {"reason": "posting_detail_unsupported"}
                    except JobStreamingError as error:
                        if error.code.value in {"invalid_request", "adapter_failure"}:
                            detail = None
                            cached = {"reason": "posting_detail_" + error.code.value}
                        else:
                            if check_role and event.site == Site.LINKEDIN and error.code.value == "rate_limited":
                                self.chrome_capture.offer_open_detail(lease, unit_id, key)
                            raise
                    if detail and detail.job_url == event.job.job_url and detail.id == event.job.id:
                        cached = {"description": detail.description, "application_url": detail.job_url_direct}
                    elif cached is None:
                        cached = {"reason": "posting_detail_identity_mismatch" if detail else "posting_description_missing"}
                self.repository.save_posting_detail(lease, key, cached)
            if not (cached.get("description") or "").strip():
                posting["provenance"]["detailUnavailable"] = cached.get("reason", "posting_description_missing")
            if capture := cached.get("chromePostingCapture"):
                posting["provenance"]["chromePostingCapture"] = capture
            if cached.get("application_url"):
                posting["application_url"] = cached["application_url"]
            return cached.get("description")

        check_role = listing["site"] == "linkedin" and settings.get("_roleTargetPolicy") in ROLE_TARGET_POLICIES
        return _Listing(key, posting, age is not None and not age["accepted"],
                        check_role and not settings.get("_linkedinTitlePolicy") and settings.get("_roleAdmissionPolicy") != REQUIREMENTS_ROLE_POLICY, fetch_detail)

    async def _process_listing(self, context, lease, unit, settings, item, on_role_review):
        if item.screen_error:
            raise item.screen_error
        return await self._admit(
            context, lease, unit, settings, item.posting, item.key, forced_exclusion=item.excluded_by_age,
            fetch_detail=item.fetch_detail, on_role_review=on_role_review, title_decision=item.title_decision,
        )
