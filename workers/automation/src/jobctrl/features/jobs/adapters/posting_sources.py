"""Canonical rendered and declared posting sources shared by automatic and manual intake."""

import json
import math
from typing import Any
from urllib.parse import urljoin, urlsplit

from bs4 import BeautifulSoup, Tag
from datetime import datetime, timezone
import hashlib
import html

from jobctrl.features.jobs.domain.postings import normalize_url, posting_url
from jobctrl.features.jobs.domain.capture import DetailPage


def same_posting_url(left, right):
    try:
        return normalize_url(left) == normalize_url(right)
    except ValueError:
        return False


def live_posting_page(result, url):
    """Preserve the extension's captured page without interpreting its content."""
    html = result.body_html or result.body_text
    soup = BeautifulSoup(html, "html.parser")
    declared = []
    for element in soup.select('script[type="application/ld+json"]'):
        try:
            declared.append(json.loads(element.get_text()))
        except (TypeError, json.JSONDecodeError):
            continue
    return DetailPage(
        url=url,
        final_url=result.final_url,
        page_title=result.title,
        html=html[:1_000_000],
        status_html=html[:1_000_000],
        status_evidence_complete=len(html) <= 1_000_000,
        raw_html_hash=hashlib.sha256(html.encode()).hexdigest(),
        json_ld=tuple(declared),
        status=result.status_code,
        fetched_at=datetime.now(timezone.utc).isoformat(),
    )


def declared_job_postings(value: Any) -> tuple[dict[str, Any], ...]:
    found: list[dict[str, Any]] = []
    if isinstance(value, dict):
        type_value = value.get("@type")
        types = type_value if isinstance(type_value, list) else [type_value]
        if "JobPosting" in types:
            found.append(value)
        graph = value.get("@graph")
        if isinstance(graph, list):
            found.extend(declared_job_postings(graph))
    elif isinstance(value, (list, tuple)):
        for item in value:
            found.extend(declared_job_postings(item))
    return tuple(found)


def _employer_name(posting: dict[str, Any] | None) -> str:
    if not posting:
        return ""
    organization = posting.get("hiringOrganization")
    return _text(organization.get("name")) if isinstance(organization, dict) else ""


def _location_text(posting: dict[str, Any] | None) -> str:
    if not posting:
        return ""
    if _text(posting.get("jobLocationType")).casefold() == "telecommute":
        return "Remote"
    locations = posting.get("jobLocation")
    values = locations if isinstance(locations, list) else [locations]
    parts: list[str] = []
    for value in values:
        if not isinstance(value, dict):
            continue
        address = value.get("address")
        if not isinstance(address, dict):
            continue
        formatted = ", ".join(
            part
            for part in (
                _text(address.get("addressLocality")),
                _text(address.get("addressRegion")),
                _text(address.get("addressCountry")),
            )
            if part
        )
        if formatted and formatted not in parts:
            parts.append(formatted)
    return "; ".join(parts)


def _salary_text(posting: dict[str, Any] | None) -> str:
    if not posting:
        return ""
    salary = posting.get("baseSalary")
    if not isinstance(salary, dict):
        return ""
    currency = _text(salary.get("currency"))
    value = salary.get("value")
    if isinstance(value, dict):
        minimum = _number_text(value.get("minValue"))
        maximum = _number_text(value.get("maxValue"))
        exact = _number_text(value.get("value"))
        amount = f"{minimum}-{maximum}" if minimum and maximum else minimum or maximum or exact
        unit = _text(value.get("unitText")).casefold()
    else:
        amount = _number_text(value)
        unit = ""
    if not amount:
        return ""
    period = {"year": "year", "month": "month", "week": "week", "day": "day", "hour": "hour"}.get(unit)
    priced = " ".join(part for part in (currency, amount) if part)
    return f"{priced}/{period}" if period else priced


def _number_text(value: Any) -> str:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return ""
    numeric = float(value)
    if not math.isfinite(numeric):
        return ""
    return str(int(value)) if numeric.is_integer() else str(value)


def _text(value: Any) -> str:
    raw = str(value or "")
    return BeautifulSoup(raw, "html.parser").get_text(" ", strip=True) if "<" in raw else html.unescape(raw).strip()


# These names parse declared HTML formatting, never posting meaning.
_DESCRIPTION_FORMAT_TAGS = frozenset(
    {
        "p",
        "div",
        "section",
        "article",
        "br",
        "ul",
        "ol",
        "li",
        "dl",
        "dt",
        "dd",
        "h1",
        "h2",
        "h3",
        "h4",
        "h5",
        "h6",
        "strong",
        "em",
        "b",
        "i",
        "span",
        "table",
        "thead",
        "tbody",
        "tr",
        "th",
        "td",
        "blockquote",
    }
)


def _description_text(value: Any) -> str:
    """Normalize one extra escaped markup layer before source-span selection.

    Parse only text nodes beginning with declared rich-text formatting. Keep
    literal technical angle brackets and code/pre examples as captured; do not
    repeatedly unescape the whole posting or render its HTML in the UI.
    """
    soup = BeautifulSoup(str(value or ""), "html.parser")
    for node in list(soup.find_all(string=True)):
        if node.find_parent(["code", "pre", "script", "style"]):
            continue
        fragment = BeautifulSoup(str(node), "html.parser")
        first = next((child for child in fragment.contents if str(child).strip()), None)
        if isinstance(first, Tag) and first.name in _DESCRIPTION_FORMAT_TAGS:
            node.replace_with(*list(fragment.contents))
    return soup.get_text(" ", strip=True)


def _remove_nonvisible(soup):
    for element in soup.select("script,style,noscript,template,[hidden],[inert],[aria-hidden='true']"):
        if element.parent is not None:
            element.decompose()
    return soup


def _resolve_posting_reference(base_url, reference):
    reference = reference.strip()
    if not reference or "\\" in reference or reference.startswith("///") or any(char.isspace() for char in reference):
        return None
    try:
        parsed = urlsplit(reference)
        if (parsed.scheme or reference.startswith("//")) and not parsed.netloc:
            return None
        # URL parsers can disagree on empty segments and encoded dot segments.
        path = parsed.path
        if "//" in path or not path.isascii() or any(not char.isalnum() and char not in "/-._" for char in path):
            return None
        return posting_url(urljoin(base_url, reference))
    except ValueError:
        return None


def visible_posting_links(page):
    if not page.status_visibility_verified or not page.status_evidence_complete:
        return
    soup = BeautifulSoup(page.status_html, "html.parser")
    # Capture marks <head> hidden. Its document base still resolves rendered anchors.
    bases = soup.select("base[href]")
    if len(bases) > 1 or (bases and bases[0].parent.name != "head"):
        return
    base_url = _resolve_posting_reference(page.final_url, str(bases[0]["href"])) if bases else page.final_url
    if not base_url:
        return
    # A closed disclosure exposes only its first direct summary, regardless of
    # the computed visibility styles of its other descendants.
    for details in soup.select("details:not([open])"):
        summary = details.find("summary", recursive=False)
        for child in list(details.children):
            if child is not summary:
                child.extract()
    for link in _remove_nonvisible(soup).select("a[href]"):
        if target := _resolve_posting_reference(base_url, str(link["href"])):
            yield target


def rendered_page_text(page):
    status = getattr(page, "status_html", "")
    captured = (
        status
        if status and getattr(page, "status_evidence_complete", True)
        else getattr(page, "html", "") or status or ""
    )
    soup = _remove_nonvisible(BeautifulSoup(str(captured), "html.parser"))
    return str(getattr(page, "page_title", "") or "") + "\n" + soup.get_text("\n", strip=True)


def posting_page_sources(page, *, entity_id):
    from jobctrl.semantic import Source

    sources, origins = [], {}
    links_remaining = 100

    def add(ident, text, origin):
        sources.append(Source(source_id=ident, text=text))
        origins[ident] = origin

    components = [
        ("", page),
        *((f"embedded:{index}:", frame) for index, frame in enumerate(getattr(page, "embedded_pages", ()))),
    ]
    for prefix, component in components:
        origin = str(getattr(component, "final_url", "") or getattr(component, "url", "") or entity_id)
        add(prefix + "rendered_page", rendered_page_text(component), origin)
        add(prefix + "page_url", origin, origin)
        # Interpret declared fields through the model; URL fences exclude neighbors.
        for index, posting in enumerate(declared_job_postings(getattr(component, "json_ld", ()) or ())):
            posting_url = _text(posting.get("url"))
            if posting_url and not same_posting_url(posting_url, origin):
                continue
            add(f"{prefix}posting:{index}:structured", json.dumps(posting, ensure_ascii=False), origin)
            fields = {
                "title": _text(posting.get("title")),
                "employer": _employer_name(posting),
                "description": _description_text(posting.get("description")),
                "location": _location_text(posting),
                "salary": _salary_text(posting),
            }
            for name, value in fields.items():
                if value:
                    add(f"{prefix}posting:{index}:{name}", value, origin)
        soup = BeautifulSoup(getattr(component, "html", "") or "", "html.parser")
        links = soup.find_all("a", href=True)[:links_remaining]
        links_remaining -= len(links)
        for index, link in enumerate(links):
            add(f"{prefix}link:{index}:url", urljoin(origin, str(link["href"])), origin)
            label = link.get_text(" ", strip=True)
            if label:
                add(f"{prefix}link:{index}:label", label, origin)
    return sources, origins
