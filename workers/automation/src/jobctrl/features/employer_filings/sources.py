"""Literal validation of the two supported publisher extracts."""

from __future__ import annotations

import calendar
import csv
from dataclasses import dataclass
from datetime import date
from enum import StrEnum
import hashlib
from io import StringIO
import os
from pathlib import Path
import re
import stat
from unicodedata import category
from urllib.parse import urlsplit

from jobctrl.app.errors import AppError

MAX_EXTRACT_BYTES = 2 * 1024 * 1024
MAX_WORKBOOK_BYTES = 512 * 1024 * 1024
MAX_ROWS = 5_000
MAX_SELECTED_ROWS = 500
MAX_CELL_LENGTH = 240
CA_DATASET = "90fed587-1364-4f33-a9ee-208181dc0b97"
UUID = r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}"
IDENTITY_COLUMNS = ("employer_name", "locality", "region", "postal_code")
COMMON_COLUMNS = ("source_row", *IDENTITY_COLUMNS)
US_COLUMNS = (*COMMON_COLUMNS, "case_number", "case_status", "decision_date", "visa_class")
CA_COLUMNS = (*COMMON_COLUMNS, "program_stream", "noc", "approved_lmias", "approved_positions")


class Provider(StrEnum):
    US_LCA = "us-lca"
    CA_LMIA = "ca-positive-lmia"

    @property
    def jurisdiction(self) -> str:
        return "US" if self == Provider.US_LCA else "CA"


@dataclass(frozen=True)
class LegalEmployer:
    name: str
    locality: str
    region: str
    postal_code: str

    def fields(self) -> tuple[str, str, str, str]:
        return self.name, self.locality, self.region, self.postal_code


def _invalid(message: str) -> AppError:
    return AppError("employer_filing_extract_invalid", message, 422)


def _publisher(provider: Provider, url: str, period: str) -> None:
    try:
        parts = urlsplit(url)
        if url != parts.geturl() or parts.scheme != "https" or parts.query or parts.fragment:
            raise ValueError
        if provider == Provider.US_LCA:
            year, quarter = period.split("Q")
            # DOL publishes both Media URLs and downloads below its OFLC files.
            path = rf"/(?:media|sites/dolgov/files/ETA/oflc/pdfs/FY{year[-2:]}Q{quarter})/LCA_(?:Disclosure_Data_)?{year}_Q{quarter}\.xlsx"
            if parts.netloc != "www.dol.gov" or not re.fullmatch(path, parts.path):
                raise ValueError
        else:
            path = rf"/data/(?:en/)?dataset/{CA_DATASET}/resource/{UUID}/download/tfwp_{period.lower()}_pos_en\.xlsx"
            if parts.netloc != "open.canada.ca" or not re.fullmatch(path, parts.path):
                raise ValueError
    except ValueError:
        raise _invalid("Use the matching official H-1B LCA or English positive LMIA workbook URL.") from None


def _period(provider: Provider, period: str) -> tuple[date, date]:
    prefix = "FY" if provider == Provider.US_LCA else ""
    match = re.fullmatch(prefix + r"(20[0-9]{2})Q([1-4])", period)
    if not match:
        raise _invalid("Use FYyyyyQn for a US fiscal period or yyyyQn for a Canadian calendar quarter.")
    year, quarter = map(int, match.groups())
    if provider == Provider.US_LCA and quarter == 1:
        year, month = year - 1, 10
    else:
        month = (quarter - (2 if provider == Provider.US_LCA else 1)) * 3 + 1
    last_month = month + 2
    return date(year, month, 1), date(year, last_month, calendar.monthrange(year, last_month)[1])


def _date(value: str) -> date:
    try:
        parsed = date.fromisoformat(value)
        if parsed.isoformat() != value:
            raise ValueError
        return parsed
    except ValueError:
        raise _invalid("Use YYYY-MM-DD for publication and filing dates.") from None


def _local_file(path: Path, limit: int, *, contents: bool) -> tuple[str, bytes]:
    """Hash local bytes without parsing the workbook or following network references."""
    digest = hashlib.sha256()
    data = bytearray()
    try:
        if not stat.S_ISREG(path.stat().st_mode):
            raise _invalid("Choose nonempty regular files within the documented size limits.")
        # Where supported, nonblocking open also refuses a pipe substituted
        # between the path check and the descriptor check.
        flags = os.O_RDONLY | getattr(os, "O_NONBLOCK", 0) | getattr(os, "O_BINARY", 0)
        fd = os.open(path, flags)
        with os.fdopen(fd, "rb") as stream:
            before = os.fstat(stream.fileno())
            if not stat.S_ISREG(before.st_mode) or not 1 <= before.st_size <= limit:
                raise _invalid("Choose nonempty regular files within the documented size limits.")
            remaining = before.st_size
            if not contents:
                signature = stream.read(4)
                if path.suffix.lower() != ".xlsx" or signature != b"PK\x03\x04":
                    raise _invalid("Choose the original publisher XLSX workbook.")
                digest.update(signature)
                remaining -= len(signature)
            while remaining:
                chunk = stream.read(min(remaining, 1024 * 1024))
                if not chunk:
                    raise _invalid("The local file changed while it was read. Review it again.")
                remaining -= len(chunk)
                digest.update(chunk)
                if contents:
                    data.extend(chunk)
            after = os.fstat(stream.fileno())
            if (before.st_size, before.st_mtime_ns) != (after.st_size, after.st_mtime_ns):
                raise _invalid("The local file changed while it was read. Review it again.")
    except OSError:
        raise _invalid("The selected workbook or extract could not be read.") from None
    return digest.hexdigest(), bytes(data)


def _text(value: str) -> str:
    if not value or len(value) > MAX_CELL_LENGTH or any(category(char) == "Cc" for char in value) or value != value.strip():
        raise _invalid("Required extract fields must be nonempty and contain bounded literal text.")
    return value


def _natural(value: str, *, minimum: int, maximum: int) -> int:
    if not re.fullmatch(r"[0-9]{1,9}", value) or not minimum <= int(value) <= maximum:
        raise _invalid("A source row or published count is outside its expected range.")
    return int(value)


def _us_record(values: dict[str, str], start: date, end: date) -> dict:
    status = values["case_status"]
    decision_date = _date(values["decision_date"])
    if status not in {"Certified", "Certified-Withdrawn", "Certified - Withdrawn", "Denied", "Withdrawn"}:
        raise _invalid("Unrecognized official LCA case status.")
    if not start <= decision_date <= end:
        raise _invalid("A filing decision falls outside the declared fiscal year and quarter.")
    return {"caseNumber": _text(values["case_number"]), "caseStatus": status,
            "decisionDate": decision_date.isoformat()}


def _ca_record(values: dict[str, str]) -> dict:
    if not re.fullmatch(r"[0-9]{5}", values["noc"]):
        raise _invalid("An LMIA record requires the five-digit NOC 2021 code.")
    return {"programStream": _text(values["program_stream"]), "noc": values["noc"],
            "approvedLmias": _natural(values["approved_lmias"], minimum=1, maximum=10_000_000),
            "approvedPositions": _natural(values["approved_positions"], minimum=1, maximum=10_000_000)}


def _read_extract(
    provider: Provider, data: bytes, legal_employer: LegalEmployer, start: date, end: date,
) -> list[dict]:
    columns = US_COLUMNS if provider == Provider.US_LCA else CA_COLUMNS
    records, source_rows, case_numbers = [], set(), set()
    for field in legal_employer.fields():
        _text(field)
    try:
        reader = csv.reader(StringIO(data.decode("utf-8-sig"), newline=""), strict=True)
        if tuple(next(reader, ())) != columns:
            raise _invalid("The extract header does not match the selected publisher format.")
        for number, row in enumerate(reader, 1):
            if number > MAX_ROWS or len(row) != len(columns):
                raise _invalid("The CSV is too large or contains an incomplete row.")
            values = dict(zip(columns, row, strict=True))
            identity = tuple(_text(values[key]) for key in IDENTITY_COLUMNS)
            source_row = _natural(values["source_row"], minimum=2, maximum=1_048_576)
            if source_row in source_rows:
                raise _invalid("The extract repeats an original worksheet row.")
            source_rows.add(source_row)
            if identity != legal_employer.fields():
                continue
            if provider == Provider.US_LCA and values["visa_class"] != "H-1B":
                continue
            record = _us_record(values, start, end) if provider == Provider.US_LCA else _ca_record(values)
            if provider == Provider.US_LCA:
                if record["caseNumber"] in case_numbers:
                    raise _invalid("The extract repeats an LCA case for the reviewed employer.")
                case_numbers.add(record["caseNumber"])
            records.append({"sourceRow": source_row, **record})
            if len(records) > MAX_SELECTED_ROWS:
                raise _invalid("Choose a smaller extract for the individually reviewed employer location.")
    except (UnicodeError, csv.Error):
        raise _invalid("Use a well-formed UTF-8 CSV extract.") from None
    if not records:
        raise AppError(
            "employer_filing_identity_needs_review",
            "The extract has no exact legal employer and location selection. Review the publisher rows before accepting.",
            409,
        )
    return records


def import_extract(
    provider: Provider, *, source_url: str, period: str, published_on: str, worksheet: str,
    workbook: Path, extract: Path, legal_employer: LegalEmployer, today: date,
) -> dict:
    start, end = _period(provider, period)
    published = _date(published_on)
    if published < end or published > today:
        raise _invalid("Publication day must be between the end of the declared period and today.")
    _publisher(provider, source_url, period)
    _text(worksheet)
    extract_hash, extract_bytes = _local_file(extract, MAX_EXTRACT_BYTES, contents=True)
    records = _read_extract(provider, extract_bytes, legal_employer, start, end)
    workbook_hash, _ = _local_file(workbook, MAX_WORKBOOK_BYTES, contents=False)
    return {
        "provider": provider.value, "jurisdiction": provider.jurisdiction, "sourceUrl": source_url,
        "period": period, "periodStart": start.isoformat(), "periodEnd": end.isoformat(), "publishedOn": published_on,
        "worksheet": worksheet, "workbookSha256": workbook_hash, "extractSha256": extract_hash,
        "legalEmployer": dict(zip(("name", "locality", "region", "postalCode"), legal_employer.fields(), strict=True)),
        "records": records,
    }
