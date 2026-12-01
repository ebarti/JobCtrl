"""Check the final generated PDF against the exact source and chosen print order."""

from __future__ import annotations

from hashlib import sha256
from importlib.metadata import PackageNotFoundError, version
from io import BytesIO
from unicodedata import normalize

from .domain import ResumeError, digest, document_lines
from .html_renderer import normalize_resume_date_range, printed_sections

POLICY = "resume-pdf-text-v1"
MAX_PDF_BYTES = 32 * 1024 * 1024
MAX_CONTENT_BYTES = 32 * 1024 * 1024
MAX_PAGES = 128
MAX_OPERATIONS = 1_000_000
CHECKS = ("extraction", "source_text", "reading_order", "sections", "contacts", "dates", "unicode", "text_visibility")


def whitespace(text):
    return " ".join(text.split())


def _spans(document, theme):
    contacts = document.get("personal", {}).get("contact_items", [])
    icons = {"email": "✉", "phone": "☎", "website": "◉", "linkedin": "in", "github": "gh"}
    spans = []
    for row in document_lines(document, print_sections=printed_sections(document, theme)):
        key, text = row["source_id"], row["text"]
        prefix = ("",)
        group = "source_text"
        if key.startswith("heading:"):
            group, text = "sections", text.upper()
        elif key.startswith("personal:contact:"):
            group = "contacts"
            index = int(key.rsplit(":", 1)[1])
            icon = icons.get(contacts[index].get("kind"), "") if index < len(contacts) else ""
            separator = "•" if spans and spans[-1][3] == "contacts" else ""
            # Chromium may paint the icon as a shape instead of selectable text.
            prefix = tuple(dict.fromkeys((separator + icon, separator + " " + icon, separator)))
        elif key.endswith(":date_range") and key.startswith("role:"):
            group, text = "dates", normalize_resume_date_range(text)
        elif key.startswith("education:") and key.endswith(":date"):
            group = "dates"
        elif key.startswith("education:") and key.endswith(":location"):
            prefix = ("|",)
        elif key.startswith("language:") and key.endswith(":proficiency"):
            prefix = ("—",)
        elif key.startswith("credential:") and not key.endswith(":name"):
            prefix = ("—",)
        elif key.startswith("skills:"):
            if key.endswith(":label"):
                text = text.rstrip() + ":"
            elif spans and not spans[-1][0].endswith(":label"):
                prefix = (",",)
        elif key.startswith("achievement:"):
            prefix = ("•", "")
        spans.append((key, whitespace(text), tuple(p.strip() for p in prefix), group))
    return spans


def _exact_sequence(text, spans):
    position = 0
    for _, expected, prefixes, _ in spans:
        previous = position
        while position < len(text) and text[position] == " ":
            position += 1
        for prefix in prefixes:
            if text.startswith(prefix, position):
                start = position + len(prefix)
                if start < len(text) and text[start] == " ":
                    start += 1
                if start == previous and start and text[start - 1].isalnum() and expected[0].isalnum():
                    continue
                if text.startswith(expected, start):
                    position = start + len(expected)
                    break
        else:
            return False
    return position == len(text)


def _compare(report, pages, spans):
    raw = whitespace(" ".join(pages))
    text = normalize("NFC", raw)
    canonical = [(key, normalize("NFC", value), prefixes, group) for key, value, prefixes, group in spans]
    checks = report["checks"]
    raw_equal = _exact_sequence(raw, spans)
    if raw_equal or _exact_sequence(text, canonical):
        for group in ("source_text", "reading_order", "unicode", *(kind for _, _, _, kind in spans)):
            checks[group] = "checked"
        report["unicode_comparison"] = "exact_codepoints" if raw_equal else "canonically_equivalent"
        return None, []

    # Diagnose a failed comparison using literal source IDs. Repeated equal
    # lines have to survive separately, even if they belong to different jobs.
    expected_corpus = "\0".join(value for _, value, _, _ in canonical)
    ids_by_value = {}
    for key, value, _, _ in canonical:
        ids_by_value.setdefault(value, []).append(key)
    missing = []
    shortfalls = []
    for value, ids in ids_by_value.items():
        # A date such as 2020 can also occur inside an unrelated job's range.
        expected, observed = expected_corpus.count(value), text.count(value)
        if observed < expected:
            missing.extend(ids)
            shortfalls.append({"source_ids": ids, "expected_occurrences": expected, "observed_occurrences": observed})
    if shortfalls:
        report["occurrence_shortfalls"] = shortfalls
    checks["source_text"] = "failed" if missing else "checked"
    position = 0
    unordered = []
    for key, value, _, _ in canonical:
        start = text.find(value, position)
        if start < 0:
            unordered.append(key)
        else:
            position = start + len(value)
    checks["reading_order"] = "skipped" if missing else "failed" if unordered else "checked"
    affected = set(missing or unordered)
    for key, value, _, group in canonical:
        if group != "source_text" and key in affected:
            checks[group] = "failed"
        if key in missing and not value.isascii():
            checks["unicode"] = "failed"
    if missing:
        return "resume_pdf_source_text_missing", missing
    if unordered:
        return "resume_pdf_reading_order_changed", unordered
    checks["source_text"] = "failed"
    return "resume_pdf_unexpected_text", []


def _white(space, values):
    components = {"/DeviceGray": (1,), "/DeviceRGB": (1, 1, 1), "/DeviceCMYK": (0, 0, 0, 0)}.get(space)
    return None if components is None else tuple(float(value) for value in values) == components


def _collapsed(matrix):
    a, b, c, d = (float(value) for value in matrix[:4])
    return a * d == b * c


def _actual_text_matches(alternate, glyphs, resources, reader):
    # Decode the glyphs inside this marked span with the same PDF font maps.
    # Chromium uses ActualText for canonical equivalents such as e + acute.
    from pypdf import PageObject
    from pypdf.generic import ContentStream, NameObject, TextStringObject, create_string_object

    if not isinstance(alternate, str):
        alternate = create_string_object(alternate)
    if not isinstance(alternate, TextStringObject):
        raise ValueError("undecodable alternate text")
    probe = PageObject.create_blank_page(reader, width=1, height=1)
    probe[NameObject("/Resources")] = resources
    content = ContentStream(None, reader)
    content.operations = [([], b"BT"), *glyphs, ([], b"ET")]
    probe[NameObject("/Contents")] = content
    return normalize("NFC", probe.extract_text()) == normalize("NFC", alternate)


class _Visibility:
    """Inspect text paint operations in the renderer's white-page PDF, including Form XObjects."""

    def __init__(self):
        self.operations = 0
        self.content_bytes = 0
        self.hidden_pages = set()
        self.alternate_mismatches = set()

    def scan(self, stream, resources, reader, page, state=None, ancestors=()):
        from pypdf.generic import ContentStream

        if stream is None:
            return
        if len(ancestors) > 16:
            raise ValueError("form depth")
        content = ContentStream(stream, reader, forced_encoding="bytes")
        self.content_bytes += len(content.get_data())
        if self.content_bytes > MAX_CONTENT_BYTES:
            raise ValueError("content size")
        paint = dict(state) if state is not None else {
            "mode": 0, "fill_white": False, "stroke_white": False, "ca": 1, "CA": 1,
            "font_size": None, "horizontal_scale": 100, "mask": False, "collapsed": False, "text_collapsed": False,
            "fill_space": "/DeviceGray", "stroke_space": "/DeviceGray",
        }
        saved = []
        marks = []
        alternate = None
        for args, op in content.operations:
            self.operations += 1
            if self.operations > MAX_OPERATIONS:
                raise ValueError("operator limit")
            if op == b"q":
                saved.append(paint.copy())
            elif op == b"Q":
                paint = saved.pop()
            elif op == b"cm":
                paint["collapsed"] |= _collapsed(args)
            elif op == b"BT":
                paint["text_collapsed"] = False
            elif op == b"Tm":
                paint["text_collapsed"] = _collapsed(args)
            elif op == b"Tr":
                paint["mode"] = int(args[0])
            elif op == b"Tf":
                paint["font"] = args
                paint["font_size"] = float(args[1])
            elif op == b"Tz":
                paint["horizontal_scale"] = float(args[0])
            elif op in (b"g", b"G", b"rg", b"RG", b"k", b"K"):
                part = "fill" if op.islower() else "stroke"
                space = {b"g": "/DeviceGray", b"rg": "/DeviceRGB", b"k": "/DeviceCMYK"}[op.lower()]
                paint[part + "_space"] = space
                paint[part + "_white"] = _white(space, args)
            elif op in (b"cs", b"CS"):
                part = "fill" if op.islower() else "stroke"
                paint[part + "_space"] = str(args[0])
                # Selecting a device space initializes it to black.
                paint[part + "_white"] = False if str(args[0]) in ("/DeviceGray", "/DeviceRGB", "/DeviceCMYK") else None
            elif op in (b"sc", b"scn", b"SC", b"SCN"):
                part = "fill" if op.islower() else "stroke"
                paint[part + "_white"] = _white(paint[part + "_space"], args)
            elif op == b"gs":
                ext = resources["/ExtGState"][args[0]]
                for key in ("ca", "CA"):
                    if "/" + key in ext:
                        paint[key] = float(ext["/" + key])
                if "/SMask" in ext:
                    paint["mask"] = ext["/SMask"] != "/None"
            elif op in (b"BDC", b"BMC"):
                mark = None
                if op == b"BDC":
                    props = args[1]
                    if isinstance(props, str):
                        props = resources["/Properties"][props]
                    if args[0] == "/OC":
                        raise ValueError("optional content")
                    if "/ActualText" in props:
                        if alternate is not None:
                            raise ValueError("nested alternate text")
                        mark = alternate = (props["/ActualText"], [])
                marks.append(mark)
            elif op == b"EMC":
                mark = marks.pop()
                if mark is not None:
                    if not _actual_text_matches(*mark, resources, reader):
                        self.alternate_mismatches.add(page)
                    alternate = None
            elif op == b"Do":
                form = resources["/XObject"][args[0]]
                if form.get("/OC") is not None or alternate is not None:
                    raise ValueError("optional content")
                if form.get("/Subtype") == "/Form":
                    if id(form) in ancestors:
                        raise ValueError("cyclic form")
                    form_state = paint.copy()
                    if "/Matrix" in form:
                        form_state["collapsed"] |= _collapsed(form["/Matrix"])
                    self.scan(form, form.get("/Resources", resources).get_object(), reader, page, form_state, (*ancestors, id(form)))
            elif op in (b"Tj", b"TJ", b"'", b'"'):
                shown = args[-1] if isinstance(args[-1], list) else [args[-1]]
                if not any(isinstance(value, (str, bytes)) and value for value in shown):
                    continue
                if alternate is not None:
                    alternate[1].extend(((paint["font"], b"Tf"), (args, op)))
                mode = paint["mode"]
                fill = mode in (0, 2, 4, 6) and paint["ca"] > 0
                stroke = mode in (1, 2, 5, 6) and paint["CA"] > 0
                if mode not in range(8) or paint["mask"] or (
                    fill and paint["fill_white"] is None or stroke and paint["stroke_white"] is None
                ):
                    raise ValueError("unsupported text paint")
                if (paint["collapsed"] or paint["text_collapsed"] or paint["font_size"] == 0 or paint["horizontal_scale"] == 0
                        or not (fill and not paint["fill_white"] or stroke and not paint["stroke_white"])):
                    self.hidden_pages.add(page)
        if marks or saved:
            raise ValueError("unterminated PDF state")


def audit_pdf(data, document, theme, binding, html_content):
    report = {
        "policy": POLICY, "status": "unavailable", "sha256": sha256(data).hexdigest(),
        "resume_id": binding["resume_id"], "revision_id": binding["revision_id"],
        "document_sha256": digest(document), "html_sha256": sha256(html_content.encode()).hexdigest(),
        "extractor": {"name": "pypdf", "version": None}, "checks": dict.fromkeys(CHECKS, "skipped"),
    }

    def refuse(code, status, source_ids=()):
        report["status"] = status
        if report["checks"]["extraction"] == "skipped":
            report["checks"]["extraction"] = status
        details = {"pdf_audit": report, "source_ids": list(source_ids)}
        if "occurrence_shortfalls" in report:
            details["occurrence_shortfalls"] = report["occurrence_shortfalls"]
        raise ResumeError(code, details=details)

    try:
        report["extractor"]["version"] = version("pypdf")
        from pypdf import PdfReader
        from pypdf.errors import PdfReadError
    except (ImportError, PackageNotFoundError):
        refuse("resume_pdf_audit_unavailable", "unavailable")
    if not data.startswith(b"%PDF-"):
        refuse("resume_renderer_invalid_pdf", "failed")
    if len(data) > MAX_PDF_BYTES:
        refuse("resume_pdf_audit_unavailable", "unavailable")

    checks = report["checks"]
    try:
        reader = PdfReader(BytesIO(data), strict=True)
        if reader.is_encrypted or not 0 < len(reader.pages) <= MAX_PAGES:
            refuse("resume_pdf_audit_unavailable", "unavailable")
        visibility = _Visibility()
        pages = []
        for number, page in enumerate(reader.pages, 1):
            visibility.scan(page.get_contents(), page["/Resources"], reader, number)
            pages.append(page.extract_text() or "")
        report["page_count"] = len(pages)
        checks["extraction"] = "checked"
        checks["text_visibility"] = "failed" if visibility.hidden_pages else "checked"
        code, source_ids = _compare(report, pages, _spans(document, theme))
        if visibility.hidden_pages:
            report["hidden_text_pages"] = sorted(visibility.hidden_pages)
            refuse("resume_pdf_hidden_text", "failed", source_ids)
        if visibility.alternate_mismatches:
            checks["unicode"] = "failed"
            report["alternate_text_pages"] = sorted(visibility.alternate_mismatches)
            refuse("resume_pdf_unicode_text_changed", "failed", source_ids)
        if code:
            refuse(code, "failed", source_ids)
    except ResumeError:
        raise
    except PdfReadError:
        refuse("resume_renderer_invalid_pdf", "failed")
    except (ValueError, TypeError, KeyError, IndexError, AttributeError, RecursionError, OSError, NotImplementedError):
        checks["text_visibility"] = "unavailable"
        refuse("resume_pdf_audit_unavailable", "unavailable")
    report["status"] = "checked"
    return report, [whitespace(text) for text in pages]
