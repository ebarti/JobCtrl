"""Keep Chromium's positioned glyph runs together in native PDF selection."""

from io import BytesIO
from math import isfinite

from pypdf import PdfReader, PdfWriter
from pypdf.errors import PdfReadError
from pypdf.generic import ArrayObject, ByteStringObject, ContentStream, DecodedStreamObject, FloatObject, NumberObject

from .pdf_audit import MAX_CONTENT_BYTES, MAX_OPERATIONS, MAX_PAGES, MAX_PDF_BYTES


def _widths(font):
    # Identity-H uses a two-byte CID and the descendant gives its horizontal
    # width in thousandths of the font size. Leave other font models alone.
    descendants = font.get("/DescendantFonts", ())
    if font.get("/Subtype") != "/Type0" or font.get("/Encoding") != "/Identity-H" or len(descendants) != 1:
        return None
    cid_font = descendants[0].get_object()
    if cid_font.get("/Subtype") != "/CIDFontType2" or cid_font.get("/CIDToGIDMap") != "/Identity":
        return None
    widths = {}
    defined = iter(cid_font.get("/W", ()))
    for first in defined:
        end = next(defined, None)
        if not isinstance(first, NumberObject) or not 0 <= first <= 65535:
            return None
        if isinstance(end, ArrayObject) and first + len(end) <= 65536:
            widths.update((first + offset, width) for offset, width in enumerate(end))
        elif isinstance(end, NumberObject) and first <= end <= 65535:
            widths.update(dict.fromkeys(range(first, end + 1), next(defined, None)))
        else:
            return None
    default_width = cid_font.get("/DW", 1000)
    if not all(isinstance(width, (int, float)) and isfinite(width) and width >= 0
               for width in (*widths.values(), default_width)):
        return None
    return widths, default_width


def _coalesce(block, fonts):
    font_args, font_operator = block[0]
    matrix, position_operator = block[1]
    glyph_ops = block[2:]
    if (font_operator != b"Tf" or len(font_args) != 2 or position_operator != b"Tm"
            or len(matrix) != 6 or len(glyph_ops) % 2 == 0):
        return None
    a, b, shear, d, _, _ = matrix
    # Chromium shears synthetic italics horizontally. The preserved text
    # matrix still maps every horizontal advance onto the same page-space axis.
    if (a, b, d) != (1, 0, -1) or not isinstance(shear, (int, float)) or not isfinite(shear):
        return None
    font, size = font_args
    if not isinstance(size, (int, float)) or not isfinite(size) or size <= 0 or not (metrics := fonts.get(font)):
        return None
    widths, default_width = metrics
    glyphs = ArrayObject()
    for index, (args, operator) in enumerate(glyph_ops):
        if index % 2 == 0:
            if operator != b"Tj" or len(args) != 1 or not isinstance(args[0], ByteStringObject) or len(args[0]) != 2:
                return None
            glyphs.append(args[0])
            continue
        if operator != b"Td" or len(args) != 2 or not isinstance(args[0], (int, float)) or args[1] != 0:
            return None
        advance = args[0]
        if not isfinite(advance) or advance <= 0:
            return None
        # TJ subtracts this adjustment after the nominal glyph advance. The
        # next glyph consequently starts at the same offset as the original Td.
        nominal = widths.get(int.from_bytes(glyphs[-1]), default_width)
        adjustment = nominal - 1000 * advance / size
        if not isfinite(adjustment):
            return None
        glyphs.append(FloatObject(adjustment))
    return [glyphs], b"TJ"


def _rewrite(page, writer):
    contents = page.get_contents()
    if contents is None or len(contents.get_data()) > MAX_CONTENT_BYTES:
        return False
    stream = ContentStream(contents, writer, "bytes")
    operations = stream.operations
    # These operators can set nondefault character/word spacing, scaling or
    # paint state outside a text object. Only rewrite the simple Chromium form.
    if len(operations) > MAX_OPERATIONS or any(op in {b"Tc", b"Tw", b"Tz", b"Ts", b"Tr", b'"'} for _, op in operations):
        return False
    resources = page["/Resources"] if "/Resources" in page else {}
    font_resources = resources["/Font"] if "/Font" in resources else {}
    fonts = {key: _widths(font.get_object()) for key, font in font_resources.items()}
    rewritten = []
    marks = []
    text_start = None
    changed = False
    for index, (args, operator) in enumerate(operations):
        if operator in (b"BDC", b"BMC"):
            # Only ordinary tagged content. Leave ActualText, artifacts and
            # nested marked content as Chromium emitted them.
            marks.append(operator == b"BDC" and len(args) == 2 and isinstance(args[1], dict)
                         and set(args[1]) == {"/MCID"})
        elif operator == b"EMC":
            marks.pop()
        elif operator == b"BT":
            text_start = index if marks == [True] else None
        elif operator == b"ET" and text_start is not None:
            block = operations[text_start + 1:index]
            if len(block) >= 5 and (coalesced := _coalesce(block, fonts)) is not None:
                rewritten[-len(block):] = [*block[:2], coalesced]
                changed = True
            text_start = None
        rewritten.append((args, operator))
    if changed:
        stream.operations = rewritten
        source = DecodedStreamObject()
        source.set_data(stream.get_data())
        page.replace_contents(source.flate_encode())
    return changed


def coalesce_pdf_text_runs(data: bytes) -> bytes:
    """Keep equivalent glyphs in one show-text command without editing their positions."""
    if len(data) > MAX_PDF_BYTES:
        return data
    try:
        reader = PdfReader(BytesIO(data), strict=True)
        if reader.is_encrypted or not 0 < len(reader.pages) <= MAX_PAGES:
            return data
        writer = PdfWriter(clone_from=reader)
        changed = False
        for page in writer.pages:
            changed |= _rewrite(page, writer)
        if changed:
            result = BytesIO()
            writer.write(result)
            return result.getvalue()
    except (PdfReadError, ValueError, TypeError, KeyError, IndexError, AttributeError, RecursionError, NotImplementedError):
        # The existing PDF audit still checks the original Chromium output.
        return data
    return data
