"""PlaywrightDetailPageFetcher — local-mode adapter for ``DetailPageFetcherPort``.

Wraps a Playwright session to load a job detail page and return a
``DetailPage`` value object. The fetcher takes care of:

  * navigation + ``domcontentloaded`` / ``networkidle`` waits,
  * collecting JSON-LD ``<script>`` payloads,
  * extracting the cleaned main-content HTML chunk used by Tier-3 LLM
    extraction,
  * reading the HTTP status code so the use case can short-circuit on
    permanent failures.

The fetcher does NOT decide which tier succeeds — that's the
extractors' job. It also does NOT write anything to the database — the
use case is responsible for persistence via ``EnrichmentRepository``.
"""

from __future__ import annotations

import asyncio
from concurrent.futures import Future, ThreadPoolExecutor
from contextlib import asynccontextmanager, suppress
from contextvars import copy_context
import json
import hashlib
import logging
import math
import re
import threading
import time
from datetime import datetime, timezone
from typing import Any
from urllib.parse import urlsplit

from bs4 import BeautifulSoup, Comment

from jobctrl.network.async_routes import AsyncPublicHttpUrlRouteGuard, await_owned, start_blocking
from jobctrl.network.policy import ENRICHMENT_CRAWL_POLICY
from jobctrl.network.ports import PolitenessOutcome, default_honest_user_agent
from jobctrl.features.jobs.domain.capture import DetailPage, navigation_observer, report_navigation
from jobctrl.network import (
    PolitenessGateway,
    PolitenessSession,
    PolitenessSourceContext,
    PublicHttpUrlRouteGuard,
    RunBudgetCounter,
    validate_public_http_url,
)
from jobctrl.network.http_client import record_rate_limited_response
from jobctrl.network.proxy import ProxyConfig
from jobctrl.network.fetch_failures import PublicFetchFailureKind

log = logging.getLogger(__name__)


_NAV_TIMEOUT_MS = 45000
_DCL_TIMEOUT_MS = 15000
_IDLE_TIMEOUT_MS = 10000
_MAIN_CONTENT_HTML_LIMIT = 50000
_EMBEDDED_PAGE_LIMIT = 8
# Waiting for a paced host must leave the ordinary executor available for
# already-admitted captures to resolve their final URLs or read pinned sockets.
_HOST_ADMISSIONS = ThreadPoolExecutor(max_workers=8, thread_name_prefix="posting-host")


class DetailPageFetchBlocked(RuntimeError):
    """A policy or destination guard explicitly prevented navigation."""

    def __init__(self, reason_code: str, detail: str = "") -> None:
        super().__init__(detail or reason_code)
        self.reason_code = reason_code


class DetailPageHostCooldown(DetailPageFetchBlocked):
    """The local host gate refused navigation before an HTTP response existed."""

    def __init__(self, remaining, detail=""):
        super().__init__(PolitenessOutcome.RATE_LIMITED.value, detail)
        self.retry_at = time.time() + remaining if remaining and remaining > 0 and math.isfinite(remaining) else None


class DetailPageFetchUnavailable(RuntimeError):
    """The browser could not acquire a page for a transient runtime reason."""


def _observe_top_level_navigation(page, observer):
    # HTTP redirects have separate Playwright Request objects. Attribute the
    # final main-document response to its own host and actual dispatch time.
    started = {}
    retry_deadlines = {}

    def dispatched(request):
        if request.is_navigation_request() and request.resource_type == "document":
            started[request] = datetime.now(timezone.utc)

    def received(response):
        requested = started.pop(response.request, None)
        if requested is None or response.frame != page.main_frame:
            return
        if 300 <= response.status < 400 and "location" in response.headers:
            return
        page.remove_listener("request", dispatched)
        page.remove_listener("response", received)
        retry_at = report_navigation(observer, response.url, response.status, requested, datetime.now(timezone.utc),
                                     response.headers.get("retry-after"))
        if retry_at is not None:
            retry_deadlines[response.url] = retry_at

    page.on("request", dispatched)
    page.on("response", received)
    return retry_deadlines


def _route_block_error(guard: PublicHttpUrlRouteGuard) -> DetailPageFetchBlocked:
    kind = getattr(guard, "failure_kind", None)
    code = "unsafe_redirect" if not isinstance(kind, PublicFetchFailureKind) or kind.destination_denied else kind.value
    return DetailPageFetchBlocked(code, guard.blocked_reason or "Public page acquisition blocked")


def _partial_resource_failure(guard: PublicHttpUrlRouteGuard) -> bool:
    """Retain readable content without asserting complete availability evidence."""
    kind = getattr(guard, "failure_kind", None)
    return (
        isinstance(kind, PublicFetchFailureKind)
        and kind.retryable
        and getattr(guard, "failure_resource_type", None)
        in {"script", "stylesheet", "image", "font", "media", "xhr", "fetch", "ping"}
    )


@asynccontextmanager
async def _host_slot(session, url):
    stop = threading.Event()
    guard = session.guard(url, cancel_event=stop)
    admission = _HOST_ADMISSIONS.submit(copy_context().run, guard.__enter__)
    acquiring = asyncio.wrap_future(admission)
    try:
        decision = await asyncio.shield(acquiring)
    except asyncio.CancelledError:
        stop.set()
        if admission.cancel():
            raise
        # A simultaneous grant still belongs to this request. Join the gate
        # and release it before allowing cancellation to leave the capture.
        async def release_when_ready():
            try:
                await acquiring
            except Exception:
                return
            guard.__exit__(None, None, None)

        await await_owned(release_when_ready())
        raise
    try:
        yield decision
    finally:
        guard.__exit__(None, None, None)


async def _public_destination(url):
    return await await_owned(start_blocking(validate_public_http_url, url))


@asynccontextmanager
async def _browser_driver():
    from playwright.async_api import async_playwright

    # Playwright starts its driver process before start() returns a handle.
    # Finish the handshake even if Stop arrives, then close that exact handle.
    starting = asyncio.create_task(async_playwright().start())
    try:
        yield await await_owned(starting)
    finally:
        if starting.done() and not starting.cancelled() and starting.exception() is None:
            await await_owned(starting.result().stop())


async def _run_browser(capture, *args, **kwargs):
    """Give this browser's driver and transport a loop with one cancellation owner."""
    ready, settled = Future(), Future()

    def render():
        try:
            with asyncio.Runner() as runner:
                loop = runner.get_loop()
                task = loop.create_task(capture(*args, **kwargs))
                ready.set_result((loop, task))
                value = loop.run_until_complete(task)
        except BaseException as error:
            settled.set_exception(error)
        else:
            settled.set_result(value)

    # Start only after the host gate admits the capture. DBOS shuts down its
    # loop by cancelling all Tasks; the browser driver must remain available to
    # close its subprocess after a concurrent Stop or an interrupted handshake.
    worker = threading.Thread(target=copy_context().run, args=(render,), name="posting-browser", daemon=True)
    worker.start()
    result = asyncio.wrap_future(settled)
    try:
        return await asyncio.shield(result)
    except asyncio.CancelledError:
        def interrupt(started):
            loop, task = started.result()
            with suppress(RuntimeError):  # The capture may have already finished.
                loop.call_soon_threadsafe(task.cancel)

        ready.add_done_callback(interrupt)
        with suppress(asyncio.CancelledError, Exception):
            await await_owned(result)
        raise
    finally:
        if settled.done():
            worker.join()


class PlaywrightDetailPageFetcher:
    """Local-mode ``DetailPageFetcherPort`` implementation.

    The fetcher is **stateless across calls** — every ``fetch`` opens a
    fresh Playwright context, navigates, captures the page, and tears
    down. This is wasteful per-call but keeps the port surface clean
    for the cloud cutover (Browserbase issues a session per request).

    For batch enrichment, callers should instead drive the legacy
    ``scrape_site_batch`` path which reuses one Playwright browser
    across many URLs; the use case wraps individual one-off fetches
    where the per-call overhead is acceptable.
    """

    def __init__(
        self,
        *,
        proxy: ProxyConfig | None = None,
        headless: bool = True,
        session: PolitenessSession | None = None,
        raise_on_unavailable: bool = False,
    ) -> None:
        self._proxy = proxy
        self._headless = headless
        # R10: every navigation is gated by the politeness gateway. Callers may
        # inject a session bound to a run budget + recording connection; a
        # standalone fetcher self-provisions one per call. The honest User-Agent
        # is resolved from that gateway per fetch (never an import-time constant),
        # so an owner UA override reaches the browser and the identity robots is
        # evaluated with is exactly the identity the page fetch presents.
        self._session = session
        self._raise_on_unavailable = raise_on_unavailable

    def _politeness_session(self) -> PolitenessSession:
        if self._session is not None:
            return self._session
        return PolitenessSession(
            PolitenessGateway(user_agent=default_honest_user_agent()),
            policy=ENRICHMENT_CRAWL_POLICY,
            budget=RunBudgetCounter(ENRICHMENT_CRAWL_POLICY.max_requests_per_run),
            context=PolitenessSourceContext(stage="enrich", adapter="enrichment_detail_fetcher"),
        )

    # ------------------------------------------------------------------
    # Public API — implements ``DetailPageFetcherPort.fetch``
    # ------------------------------------------------------------------

    def fetch(self, url: str) -> DetailPage:
        return asyncio.run(self.fetch_async(url))

    async def fetch_async(self, url: str) -> DetailPage:
        # Deliver one interrupt to the driver. Later cancellation signals must
        # wait for its pinned sockets, browser and host slot to be released.
        return await await_owned(self._capture(url), cancel_on_stop=True)

    async def _capture(self, url: str) -> DetailPage:
        fetched_at = datetime.now(timezone.utc).isoformat()
        initial_safety = await _public_destination(url)
        if not initial_safety.allowed:
            log.warning("PlaywrightDetailPageFetcher: unsafe navigation skipped %s: %s", url, initial_safety.reason)
            return DetailPage(
                url=url,
                final_url=url,
                page_title="",
                html="",
                json_ld=(),
                status=None,
                fetched_at=fetched_at,
            )
        # R10 pre-navigation gate: a robots-deny / budget-exhaustion performs
        # zero navigation and returns an empty page rather than fetching.
        session = self._politeness_session()
        async with _host_slot(session, url) as decision:
            if not decision.allowed:
                log.warning(
                    "PlaywrightDetailPageFetcher: navigation skipped by politeness gate %s: %s",
                    url,
                    decision.reason,
                )
                if self._raise_on_unavailable:
                    if decision.outcome == PolitenessOutcome.RATE_LIMITED:
                        raise DetailPageHostCooldown(decision.retry_after_seconds, decision.reason)
                    raise DetailPageFetchBlocked(
                        decision.outcome.value,
                        decision.reason or "navigation blocked by crawl policy",
                    )
                return DetailPage(
                    url=url,
                    final_url=url,
                    page_title="",
                    html="",
                    json_ld=(),
                    status=None,
                    fetched_at=fetched_at,
                )
            # Carry the same selected identity and client hints into the browser.
            return await _run_browser(
                self._fetch_page, url,
                fetched_at,
                user_agent=decision.user_agent,
                request_headers=dict(decision.request_headers),
                session=session,
            )

    async def _fetch_page(
        self,
        url: str,
        fetched_at: str,
        *,
        user_agent: str,
        request_headers: dict[str, str],
        session: PolitenessSession | None = None,
    ) -> DetailPage:
        async with _browser_driver() as p:
            launch_opts: dict[str, Any] = {"headless": self._headless}
            if self._proxy is not None:
                launch_opts["proxy"] = self._proxy.playwright
            browser = await p.chromium.launch(**launch_opts)
            try:
                context = await browser.new_context(user_agent=user_agent, extra_http_headers=request_headers)
                page = await context.new_page()
                route_guard = await AsyncPublicHttpUrlRouteGuard(page).install_async()
                observer = navigation_observer.get()
                retry_deadlines = _observe_top_level_navigation(page, observer) if observer is not None else {}
                status: int | None = None
                resp = None
                try:
                    try:
                        resp = await page.goto(url, wait_until="domcontentloaded", timeout=_NAV_TIMEOUT_MS)
                        if resp is not None:
                            status = resp.status
                        await page.wait_for_load_state("domcontentloaded", timeout=_DCL_TIMEOUT_MS)
                        try:
                            await page.wait_for_load_state("networkidle", timeout=_IDLE_TIMEOUT_MS)
                        except Exception:
                            # networkidle is best-effort; many pages keep
                            # a long-poll connection open and that's fine
                            # for our purposes.
                            pass
                    except Exception as exc:
                        if route_guard.blocked and not _partial_resource_failure(route_guard):
                            log.warning(
                                "PlaywrightDetailPageFetcher: unsafe navigation blocked %s: %s",
                                route_guard.blocked_url or url,
                                route_guard.blocked_reason,
                            )
                            if self._raise_on_unavailable:
                                raise _route_block_error(route_guard)
                            return DetailPage(
                                url=url,
                                final_url=route_guard.blocked_url or url,
                                page_title="",
                                html="",
                                json_ld=(),
                                status=status,
                                fetched_at=fetched_at,
                            )
                        if not _partial_resource_failure(route_guard):
                            log.warning("PlaywrightDetailPageFetcher: navigation error %s: %s", url, exc)
                            if self._raise_on_unavailable:
                                raise DetailPageFetchUnavailable(
                                    "The browser could not load the posting page."
                                ) from exc
                            return DetailPage(
                                url=url,
                                final_url=url,
                                page_title="",
                                html="",
                                json_ld=(),
                                status=status,
                                fetched_at=fetched_at,
                            )

                    if route_guard.blocked and not _partial_resource_failure(route_guard):
                        log.warning(
                            "PlaywrightDetailPageFetcher: unsafe navigation blocked %s: %s",
                            route_guard.blocked_url or url,
                            route_guard.blocked_reason,
                        )
                        if self._raise_on_unavailable:
                            raise _route_block_error(route_guard)
                        return DetailPage(
                            url=url,
                            final_url=route_guard.blocked_url or url,
                            page_title="",
                            html="",
                            json_ld=(),
                            status=status,
                            fetched_at=fetched_at,
                        )

                    final_url = page.url
                    final_safety = await _public_destination(final_url)
                    if not final_safety.allowed:
                        log.warning(
                            "PlaywrightDetailPageFetcher: unsafe final URL skipped %s: %s",
                            final_url,
                            final_safety.reason,
                        )
                        if self._raise_on_unavailable:
                            raise DetailPageFetchBlocked(
                                "unsafe_redirect",
                                final_safety.reason or "unsafe final URL blocked",
                            )
                        return DetailPage(
                            url=url,
                            final_url=final_url,
                            page_title="",
                            html="",
                            json_ld=(),
                            status=status,
                            fetched_at=fetched_at,
                        )
                    retry_after = record_rate_limited_response(
                        session or self._politeness_session(),
                        final_url,
                        status,
                        getattr(resp, "headers", None),
                        retry_at=retry_deadlines.get(final_url) if status == 429 else None,
                    )
                    if retry_after is not None:
                        message = f"HTTP {status}: the server deferred this request; retry after the host cooldown."
                        if self._raise_on_unavailable:
                            if status == 429:
                                raise DetailPageFetchBlocked("rate_limited", message)
                            raise DetailPageFetchUnavailable(message)
                        return DetailPage(
                            url=url,
                            final_url=final_url,
                            page_title="",
                            html="",
                            json_ld=(),
                            status=status,
                            fetched_at=fetched_at,
                        )
                    html, guest_main = await _collect_posting_content(page)
                    page_title = ""
                    try:
                        page_title = await page.title() or ""
                    except Exception:
                        pass

                    json_ld_payloads = await _collect_json_ld(page)
                    visibility = []
                    status_html, status_complete, raw_hash = await _collect_status_html(page, visibility_out=visibility)
                    embedded_pages, embedded_complete = await _collect_embedded_pages(page, fetched_at=fetched_at)

                    if route_guard.blocked and not _partial_resource_failure(route_guard):
                        log.warning(
                            "PlaywrightDetailPageFetcher: unsafe navigation blocked %s: %s",
                            route_guard.blocked_url or url,
                            route_guard.blocked_reason,
                        )
                        if self._raise_on_unavailable:
                            raise _route_block_error(route_guard)
                        return DetailPage(
                            url=url,
                            final_url=route_guard.blocked_url or final_url,
                            page_title="",
                            html="",
                            json_ld=(),
                            status=status,
                            fetched_at=fetched_at,
                        )

                    if _partial_resource_failure(route_guard):
                        log.warning(
                            "PlaywrightDetailPageFetcher: incomplete public resource acquisition (%s); availability remains unknown",
                            route_guard.failure_kind.value,
                        )
                    _assert_capture_url(page, final_url)
                    return DetailPage(
                        url=url,
                        final_url=final_url,
                        page_title=page_title,
                        html=html,
                        json_ld=tuple(json_ld_payloads),
                        status=status,
                        fetched_at=fetched_at,
                        status_html=status_html,
                        status_evidence_complete=status_complete and embedded_complete and not route_guard.blocked and not guest_main,
                        status_evidence_reason=(
                            f"public_resource_{route_guard.failure_kind.value}"
                            if route_guard.blocked
                            else "linkedin_guest_dialog_background_aria_hidden"
                            if guest_main
                            else "embedded_capture_incomplete"
                            if not embedded_complete
                            else ""
                        ),
                        raw_html_hash=(
                            hashlib.sha256(
                                json.dumps(
                                    {
                                        "root": raw_hash,
                                        "embedded": [
                                            {"url": frame.url, "raw_html_hash": frame.raw_html_hash}
                                            for frame in embedded_pages
                                        ],
                                    },
                                    sort_keys=True,
                                ).encode()
                            ).hexdigest()
                            if embedded_pages
                            else raw_hash
                        ),
                        status_visibility_verified=bool(visibility),
                        embedded_pages=embedded_pages,
                    )
                finally:
                    await route_guard.close_async()
            finally:
                await browser.close()


# ---------------------------------------------------------------------------
# Helpers — pure functions called by the fetcher
# ---------------------------------------------------------------------------


async def _collect_embedded_pages(page: Any, *, fetched_at: str) -> tuple[tuple[DetailPage, ...], bool]:
    """Capture bounded public child documents already loaded under the route guard."""
    frames = getattr(page, "frames", ())
    main = getattr(page, "main_frame", None)
    captured = []
    complete = True
    for frame in frames:
        if frame is main:
            continue
        url = str(getattr(frame, "url", "") or "")
        if not url.lower().startswith(("https://", "http://")):
            continue
        try:
            element = getattr(frame, "frame_element", None)
            if callable(element) and not await (await element()).is_visible():
                continue
        except Exception:
            complete = False
            continue
        if not (await _public_destination(url)).allowed:
            complete = False
            continue
        if len(captured) >= _EMBEDDED_PAGE_LIMIT:
            complete = False
            break
        try:
            visibility = []
            status_html, status_complete, raw_hash = await _collect_status_html(frame, visibility_out=visibility)
            captured.append(
                DetailPage(
                    url=url,
                    final_url=url,
                    page_title=await frame.title(),
                    html=await _collect_main_content(frame),
                    json_ld=tuple(await _collect_json_ld(frame)),
                    fetched_at=fetched_at,
                    status_html=status_html,
                    status_evidence_complete=status_complete,
                    status_visibility_verified=bool(visibility),
                    raw_html_hash=raw_hash,
                )
            )
            complete = complete and status_complete
        except Exception:
            complete = False
    return tuple(captured), complete


async def _dismiss_optional_linkedin_dialog(page: Any) -> bool:
    """Use only LinkedIn's offered guest-dialog dismiss control before capture."""
    initial_url = None
    dismissed = False
    try:
        initial_url = str(getattr(page, "url", ""))
        current = urlsplit(initial_url)
        host = (current.hostname or "").lower()
        if (
            current.scheme not in {"http", "https"}
            or not (host == "linkedin.com" or host.endswith(".linkedin.com"))
            or not current.path.startswith("/jobs/view/")
        ):
            return False
        dismiss = None
        for candidate in await page.locator("button.contextual-sign-in-modal__modal-dismiss:visible").all():
            allowed = await candidate.evaluate("""button => {
                if (button.matches(':disabled') || button.type === 'reset'
                    || (button.form !== null && button.type === 'submit')) return false;
                if (getComputedStyle(button).visibility !== 'visible') return false;
                for (let element = button; element; element = element.parentElement) {
                    const style = getComputedStyle(element);
                    if (style.display === 'none' || style.opacity === '0'
                        || element.hasAttribute('inert') || element.getAttribute('aria-hidden') === 'true') return false;
                }
                return true;
            }""")
            if allowed:
                dismiss = candidate
                break
        if dismiss is None:
            return False
        await dismiss.click(timeout=2000, no_wait_after=True)
        await dismiss.wait_for(state="hidden", timeout=2000)
        dismissed = True
    except Exception as exc:  # Optional dismissal failure retains the actual page.
        log.debug("Optional LinkedIn guest dialog remained open: %s", type(exc).__name__)
    if initial_url is not None and str(getattr(page, "url", "")) != initial_url:
        raise DetailPageFetchUnavailable("Guest dialog dismissal navigated away from the requested posting.")
    return dismissed


def _assert_capture_url(page: Any, expected_url: str) -> None:
    if str(page.url) != expected_url:
        raise DetailPageFetchUnavailable("The posting changed while its capture was being collected.")


async def _collect_json_ld(page: Any) -> list[Any]:
    """Parse ``<script type="application/ld+json">`` payloads on the page."""
    payloads: list[Any] = []
    try:
        for el in await page.query_selector_all('script[type="application/ld+json"]'):
            try:
                payloads.append(json.loads(await el.inner_text()))
            except Exception:
                continue
    except Exception:
        pass
    return payloads


async def _collect_status_html(page: Any, *, visibility_out: list[bool] | None = None) -> tuple[str, bool, str]:
    """Keep current controls outside main and raw evidence within a fixed budget."""
    try:
        raw = await page.content()
        if not isinstance(raw, str):
            return "", False, ""
        status = raw
        try:
            computed = await page.evaluate("""() => {
                const clone = document.documentElement.cloneNode(true);
                const originals = [document.documentElement, ...document.documentElement.querySelectorAll('*')];
                const copies = [clone, ...clone.querySelectorAll('*')];
                originals.forEach((element, index) => {
                    const style = getComputedStyle(element);
                    if (style.display === 'none' || ['hidden', 'collapse'].includes(style.visibility) || style.opacity === '0') {
                        copies[index].setAttribute('hidden', '');
                    }
                    if (element.matches(':disabled')) copies[index].setAttribute('disabled', '');
                });
                return {statusHtml: clone.outerHTML};
            }""")
            if isinstance(computed, dict) and isinstance(computed.get("statusHtml"), str):
                status = computed["statusHtml"]
                if visibility_out is not None:
                    visibility_out.append(True)
        except Exception:
            # Static visibility attributes remain usable for non-browser ports.
            pass
        return status[:1_000_000], max(len(raw), len(status)) <= 1_000_000, hashlib.sha256(raw.encode()).hexdigest()
    except Exception:
        # Missing status capture cannot be replaced with an active body default.
        return "", False, ""


# Shared by selected-main and body-fallback capture. Visibility can be
# overridden by descendants; display:none and zero opacity hide the subtree.
_VISIBLE_CONTENT_CLEANUP = """
    for (let ancestor = originalRoot.parentElement; ancestor; ancestor = ancestor.parentElement) {
        const style = getComputedStyle(ancestor);
        if (style.display === 'none' || style.opacity === '0' || ancestor.getAttribute('aria-hidden') === 'true'
            || (retainRootAriaHidden && ancestor.hasAttribute('inert'))) {
            return '';
        }
    }
    const originals = [originalRoot, ...originalRoot.querySelectorAll('*')];
    const copies = [clone, ...clone.querySelectorAll('*')];
    const indices = new Map(originals.map((element, index) => [element, index]));
    const blocked = [];
    const visibility = [];
    const visibleContent = [];
    originals.forEach((original, index) => {
        const style = getComputedStyle(original);
        const parent = indices.get(original.parentElement);
        blocked[index] = (parent !== undefined && blocked[parent]) || style.display === 'none'
            || style.opacity === '0' || (retainRootAriaHidden && original.hasAttribute('inert'))
            || ((index !== 0 || !retainRootAriaHidden) && original.getAttribute('aria-hidden') === 'true');
        visibility[index] = style.visibility;
        visibleContent[index] = !blocked[index] && style.visibility === 'visible';
    });
    // A display:contents element has no box of its own but can render text.
    // Propagate computed visibility without requiring element client rectangles.
    for (let index = originals.length - 1; index > 0; index--) {
        const parent = indices.get(originals[index].parentElement);
        if (parent !== undefined && visibleContent[index]) visibleContent[parent] = true;
    }
    originals.forEach((original, index) => {
        if (blocked[index] || !visibleContent[index]) {
            copies[index].setAttribute('hidden', '');
        } else {
            // CSS may override the HTML hidden attribute, including on a
            // visibility:hidden parent whose child explicitly becomes visible.
            copies[index].removeAttribute('hidden');
            if (visibility[index] !== 'visible') {
                [...copies[index].childNodes].filter(child => child.nodeType === Node.TEXT_NODE)
                    .forEach(child => child.remove());
            }
        }
    });
"""


async def _visible_inner_html(element: Any, *, retain_root_aria_hidden=False) -> str:
    """Copy rendered content without letting hidden subtrees consume its cap."""
    if not callable(getattr(element, "evaluate", None)):
        # Static DOM ports have no computed style; the cleaner still removes
        # explicit hidden/aria-hidden markup before applying the cap.
        return await element.inner_html()
    return await element.evaluate(
        """(element, retainRootAriaHidden) => {
        const clone = element.cloneNode(true);
        const originalRoot = element;
    """
        + _VISIBLE_CONTENT_CLEANUP
        + """
        return clone.hasAttribute('hidden') || (!retainRootAriaHidden && clone.getAttribute('aria-hidden') === 'true')
            ? '' : clone.innerHTML;
    }""",
        retain_root_aria_hidden,
    )


async def _collect_dismissed_linkedin_main(page: Any) -> str:
    """Copy the visible main panel after the site's guest dialog closes."""
    try:
        # LinkedIn can leave this accessibility marker after closing the
        # optional dialog. Leave it intact on the live page and status capture.
        main = page.locator("main#main-content[aria-hidden='true']:visible")
        overlays = page.locator(
            "dialog[open]:visible, [role='dialog']:visible, [aria-modal='true']:visible, .modal__overlay--visible:visible"
        )
        if await main.count() != 1 or await overlays.count():
            return ""
        return _clean_content_html(await _visible_inner_html(main, retain_root_aria_hidden=True))[:_MAIN_CONTENT_HTML_LIMIT]
    except Exception:
        return ""


async def _collect_posting_content(page: Any) -> tuple[str, bool]:
    if await _dismiss_optional_linkedin_dialog(page):
        recovered = await _collect_dismissed_linkedin_main(page)
        if recovered:
            return recovered, True
    return await _collect_main_content(page), False


async def _collect_main_content(page: Any) -> str:
    """Select plausible main content, then bound its cleaned HTML."""
    for sel in ("main", "article", '[role="main"]', "#content", ".content"):
        try:
            el = await page.query_selector(sel)
            if not el:
                continue
            text_len = len(((await el.inner_text()) or "").strip())
            if text_len > 200:
                # Raw attributes and page chrome must not displace posting text
                # that fits within the cleaned-content budget.
                html = _clean_content_html(await _visible_inner_html(el))[:_MAIN_CONTENT_HTML_LIMIT]
                if html.strip():
                    return html
        except Exception:
            continue
    try:
        html = await page.evaluate(
            """
            () => {
                const clone = document.body.cloneNode(true);
                const originalRoot = document.body;
                const retainRootAriaHidden = false;
            """
            + _VISIBLE_CONTENT_CLEANUP
            + """
                clone.querySelectorAll('nav, header, footer, script, style, noscript, svg, iframe').forEach(el => el.remove());
                return clone.hasAttribute('hidden') || clone.getAttribute('aria-hidden') === 'true'
                    ? '' : clone.innerHTML;
            }
            """
        )
        return _clean_content_html(html)[:_MAIN_CONTENT_HTML_LIMIT]
    except Exception:
        return ""


def _clean_content_html(html: str) -> str:
    """Strip noisy attributes / chrome from a content HTML chunk."""
    soup = BeautifulSoup(html, "html.parser")
    for comment in soup.find_all(string=lambda value: isinstance(value, Comment)):
        comment.extract()
    for tag in list(
        soup.select("script, style, noscript, svg, iframe, nav, header, footer, [hidden], [aria-hidden='true']")
    ):
        if tag.parent is not None:
            tag.decompose()

    for tag in soup.find_all(True):
        new_attrs: dict = {}
        for attr, val in list(tag.attrs.items()):
            if attr in (
                "id",
                "href",
                "class",
                "role",
                "aria-label",
                "data-testid",
                "name",
                "for",
                "type",
                "disabled",
                "action",
                "value",
            ):
                if attr == "class":
                    classes = val if isinstance(val, list) else val.split()
                    kept = [c for c in classes if len(c) < 30 and not re.match(r"^[a-z]{1,2}-\d+$", c)]
                    if kept:
                        new_attrs["class"] = " ".join(kept[:3])
                else:
                    new_attrs[attr] = val
            elif attr.startswith("data-") or attr.startswith("aria-"):
                new_attrs[attr] = val
        tag.attrs = new_attrs

    return str(soup)
