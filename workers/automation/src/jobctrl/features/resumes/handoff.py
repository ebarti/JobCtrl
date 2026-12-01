"""Read-only, literal copy and packaging of one accepted resume."""

from hashlib import sha256
from io import BytesIO
from zipfile import ZipFile

from .domain import ResumeError, canonical, document_section_lines
from .html_renderer import printed_sections


def accepted_materials(job_id, resume_id, revision, acceptance, pdf, freshness, *, format, include):
    status = "current"
    if "accepted_profile_unavailable" in freshness["failures"]:
        status = "unknown"
    elif freshness["status"] != "current" or freshness["coverage_stale"]:
        status = "stale"

    document = revision["document"]
    lines = document_section_lines(document, print_sections=printed_sections(document, revision["theme"]))
    identity = {
        "jobId": job_id, "resumeId": resume_id, "revisionId": revision["revision_id"],
        "revisionNumber": revision["number"], "acceptanceId": acceptance["acceptance_id"],
        "documentSha256": acceptance["document_sha256"],
    }
    if format == "json" and not include:
        sections = []
        for key, rows in lines:
            if key == "personal" or not rows:
                continue
            label, body = key.capitalize(), rows
            if rows[0]["source_id"] == f"heading:{key}":
                label, body = rows[0]["text"], rows[1:]
            if body:
                sections.append({"id": key, "label": label, "text": "\n".join(row["text"] for row in body)})
        return {**identity, "sourceStatus": status, "sections": sections}
    if (format != "zip" or not include or len(set(include)) != len(include)
            or set(include) - {"pdf", "txt"}):
        raise ResumeError("invalid_accepted_materials_selection", "Select the accepted PDF, text, or both.")
    if status != "current":
        raise ResumeError("accepted_resume_source_changed", "Review the resume sources before downloading a packet.")

    text = "\n".join(row["text"] for _, rows in lines for row in rows).encode()
    files = {"pdf": pdf, "txt": text}
    selected = {f"resume.{kind}": files[kind] for kind in sorted(include)}
    manifest = {
        "version": 1, **identity, "acceptedPdfArtifactId": acceptance["pdf"]["artifact_id"],
        "acceptedPdfSha256": acceptance["pdf"]["sha256"],
        "files": [{"path": name, "sha256": sha256(contents).hexdigest()} for name, contents in selected.items()],
    }
    buffer = BytesIO()
    with ZipFile(buffer, "w") as archive:
        archive.writestr("manifest.json", canonical(manifest))
        for name, contents in selected.items():
            archive.writestr(name, contents)
    return buffer.getvalue()
