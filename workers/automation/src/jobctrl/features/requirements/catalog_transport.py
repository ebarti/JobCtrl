"""Lossless, model-readable tables for one complete single-job catalog comparison."""

from collections import Counter
import json

from .domain import RequirementError, canonical_json, fingerprint


TABLE_CATALOG_PROMPT_VERSION = "requirements-capability-demand-partition-v9-tables"
_TABLE_FORMAT = """
CATALOG TABLE FORMAT. Every original posting, capability, occurrence and accepted demand is supplied.
In context collections and source JSON, a row beginning "~rN" contains the values for the named
fields in context.catalog_tables.row_fields[N], in that exact order. A string "~N" selects the
entire original string in catalog_tables.strings[N]. A literal beginning "~~" drops just its first
tilde. Read references in place. Read every source in its original role, without transferring
evidence between sources.
"""
_TABLE_CITATIONS = """In context.citation_segments each source offers [layout number, space-separated segment IDs].
Pair the offered IDs, in order, with the entries of catalog_tables.segment_layouts[layout number].
Each entry selects its exact JSON path/range in catalog_tables.segment_paths. Cite only the
explicitly offered source and segment IDs; table positions and dictionary strings are not citations.
"""
_TABLE_REUSE = """For reuse_requirement_id choose an assigned retained member's non-null requirement_id only when
its accepted category, name and definition apply verbatim. Otherwise choose null.
"""


TABLE_CATALOG_INSTRUCTIONS = _TABLE_FORMAT + _TABLE_CITATIONS + _TABLE_REUSE
RANGE_CATALOG_FORMAT_INSTRUCTIONS = _TABLE_FORMAT + """In sources, text is the packed JSON object or row itself.
In context.citation_segments each source offers [layout number, first segment ordinal].
For each entry at zero-based offset i in catalog_tables.segment_layouts[layout number],
the offered segment ID is "c" followed by (first segment ordinal + i) as a decimal with
at least four digits, padded with leading zeros as needed. For example, [2, 17] starts
with c0017, c0018, c0019 if layout 2 has three entries. Each layout entry selects its
exact JSON path/range in catalog_tables.segment_paths. Cite only that source and its
generated segment IDs. Table positions and dictionary strings are not citations.
"""
RANGE_CATALOG_INSTRUCTIONS = RANGE_CATALOG_FORMAT_INSTRUCTIONS + _TABLE_REUSE
SOURCE_PATH_CATALOG_INSTRUCTIONS = _TABLE_FORMAT + """In sources, text is the packed JSON object or row itself.
Read context.citation_segments[source_id][0] to get that source's layout number.
Every integer in context.catalog_tables.segment_layouts[layout number] is an offered path_id for the chosen source.
Read the exact JSON path or range at context.catalog_tables.segment_paths[path_id].
Return the source_id and the path_id copied directly from that source's layout. Never calculate an ordinal,
return a layout position, or select a path outside the source's layout.
"""


def _segment_ids(first, count):
    if type(first) is not int or first < 1:
        raise ValueError("Invalid citation ordinal")
    return (f"c{ordinal:04d}" for ordinal in range(first, first + count))


def _citation_paths(segments, *, stable=False):
    paths = {}
    offered = {}
    for source, entries in segments.items():
        offered[source] = {}
        for segment, descriptor in entries.items():
            key = canonical_json(descriptor)
            paths.setdefault(key, descriptor)
            offered[source][segment] = key
    keys = sorted(paths) if stable else paths
    indexes = {key: position for position, key in enumerate(keys)}
    return [paths[key] for key in keys], {
        source: {segment: indexes[key] for segment, key in entries.items()} for source, entries in offered.items()
    }


def bind_source_citation_paths(selection, catalog):
    # A recorded JSON object can be serialized in any key order.
    _, offered = _citation_paths(catalog, stable=True)
    by_source = {source: {path: segment for segment, path in entries.items()} for source, entries in offered.items()}
    if any(len(by_source[source]) != len(entries) for source, entries in offered.items()):
        raise RequirementError("citation_segment_catalog_invalid")
    for collection in ("member_slots", "occurrence_slots", "capability_groups", "demand_groups"):
        for row in selection[collection].values():
            if row is None:
                continue
            for citation in row.get("citations", ()):
                segment = by_source.get(citation["source_id"], {}).get(citation.pop("path_id"))
                if segment is None:
                    raise RequirementError("foreign_citation_segment_id")
                citation["segment_id"] = segment


def pack_catalog_tables(context, sources, *, ranges=False, stable_paths=False):
    documents = {key: json.loads(text) for key, text in sources.items()}
    payload = dict(context)
    segments = payload.pop("citation_segments")
    # These exact hashes are derivable from the original canonical source documents.
    # The expanded context fingerprint below commits to the entire original map.
    payload.pop("citation_source_fingerprints")
    strings, shapes = Counter(), Counter()

    def count(value):
        if isinstance(value, dict):
            shapes[tuple(sorted(value))] += 1
            for child in value.values():
                count(child)
        elif isinstance(value, list):
            for child in value:
                count(child)
        elif isinstance(value, str):
            strings[value] += 1

    for value in (*payload.values(), *documents.values()):
        count(value)
    # References save bytes only for repeated complete values and field lists.
    # Identity, source inclusion and meaning never depend on length or repetition.
    texts = [word for word, count in strings.items() if count > 1 and (len(word.encode()) - 6) * (count - 1) > 12]
    text_refs = {word: f"~{index}" for index, word in enumerate(texts)}
    fields = [names for names, count in shapes.items() if len(names) > 1 and count > 1]
    row_refs = {names: f"~r{index}" for index, names in enumerate(fields)}

    def encode(value):
        if isinstance(value, dict):
            names = tuple(sorted(value))
            if names in row_refs:
                return [row_refs[names], *(encode(value[key]) for key in names)]
            return {key: encode(child) for key, child in value.items()}
        if isinstance(value, list):
            return [encode(child) for child in value]
        if isinstance(value, str):
            return text_refs.get(value, "~" + value if value.startswith("~") else value)
        return value

    paths, by_source = _citation_paths(segments, stable=stable_paths)
    layouts, offers = {}, {}
    for source, offered in by_source.items():
        layout = tuple(offered.values())
        if ranges:
            first = int(next(iter(offered))[1:])
            if list(_segment_ids(first, len(offered))) != list(offered):
                raise RequirementError("requirements_catalog_transport_invalid")
            offers[source] = [layouts.setdefault(layout, len(layouts)), first]
        else:
            offers[source] = [layouts.setdefault(layout, len(layouts)), " ".join(offered)]
    wire = {key: encode(value) if isinstance(value, (list, dict)) else value for key, value in payload.items()}
    wire["citation_segments"] = offers
    wire["catalog_tables"] = {"row_fields": fields, "strings": texts, "segment_layouts": list(layouts),
                              "segment_paths": paths, "expanded_context_fingerprint": fingerprint(context)}
    packed = {source: encode(document) for source, document in documents.items()}
    if not ranges:
        packed = {source: canonical_json(document) for source, document in packed.items()}
    if expand_catalog_tables(wire, packed, ranges=ranges, stable_paths=stable_paths) != (context, sources):
        raise RequirementError("requirements_catalog_transport_invalid")
    return wire, packed


def expand_catalog_tables(wire, packed, *, ranges=False, stable_paths=False):
    try:
        context = dict(wire)
        tables = context.pop("catalog_tables")
        offers = context.pop("citation_segments")

        def decode(value):
            if isinstance(value, dict):
                return {key: decode(child) for key, child in value.items()}
            if isinstance(value, list):
                if value and isinstance(value[0], str) and value[0].startswith("~r"):
                    number = value[0][2:]
                    if not number.isascii() or not number.isdecimal():
                        raise ValueError
                    names = tables["row_fields"][int(number)]
                    return dict(zip(names, (decode(child) for child in value[1:]), strict=True))
                return [decode(child) for child in value]
            if isinstance(value, str) and value.startswith("~"):
                if value.startswith("~~"):
                    return value[1:]
                number = value[1:]
                if not number.isascii() or not number.isdecimal():
                    raise ValueError
                return tables["strings"][int(number)]
            return value

        context = {key: decode(value) if isinstance(value, (list, dict)) else value for key, value in context.items()}
        sources = {key: canonical_json(decode(document if ranges else json.loads(document))) for key, document in packed.items()}
        segments = {}
        for source, (layout, identifiers) in offers.items():
            if type(layout) is not int or layout < 0:
                raise ValueError
            ids = tables["segment_layouts"][layout]
            if any(type(index) is not int or index < 0 for index in ids):
                raise ValueError
            segment_ids = _segment_ids(identifiers, len(ids)) if ranges else identifiers.split()
            segments[source] = dict(zip(segment_ids, (tables["segment_paths"][index] for index in ids), strict=True))
        if stable_paths and tables["segment_paths"] != _citation_paths(segments, stable=True)[0]:
            raise ValueError
        context["citation_segments"] = segments
        context["citation_source_fingerprints"] = {key: fingerprint(text) for key, text in sources.items()}
        if fingerprint(context) != tables["expanded_context_fingerprint"] or fingerprint(segments) != context["citation_catalog_fingerprint"]:
            raise ValueError
        return context, sources
    except (IndexError, KeyError, TypeError, ValueError):
        raise RequirementError("requirements_catalog_transport_invalid") from None
