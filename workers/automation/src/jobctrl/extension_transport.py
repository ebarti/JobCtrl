"""Browser extension pairing and authenticated posting capture."""

from __future__ import annotations

import base64
import hashlib
import json
import time
import uuid
from datetime import datetime, timezone
from urllib.parse import urlsplit


from starlette.responses import JSONResponse
from starlette.routing import Route

from jobctrl.app.errors import AppError, ConflictError
from jobctrl.app.security import CapabilityToken

SCHEMA = """
CREATE TABLE extension_installation (
 id INTEGER PRIMARY KEY CHECK(id=1), installation_id TEXT NOT NULL,
 version TEXT NOT NULL, last_seen DOUBLE PRECISION NOT NULL
);
CREATE TABLE extension_browser_tasks (
 task_id TEXT PRIMARY KEY, run_id TEXT NOT NULL, workflow_id TEXT NOT NULL,
 temporal_run_id TEXT NOT NULL, source_id TEXT NOT NULL, request_json TEXT NOT NULL,
 state TEXT NOT NULL, created_at DOUBLE PRECISION NOT NULL, deadline DOUBLE PRECISION NOT NULL,
 timeout_ms INTEGER NOT NULL, installation_id TEXT, lease_id TEXT,
 lease_deadline DOUBLE PRECISION, result_json TEXT
);
CREATE INDEX extension_tasks_state ON extension_browser_tasks(state,created_at);
CREATE TABLE extension_capture_receipts (
 capture_id TEXT PRIMARY KEY, input_hash TEXT NOT NULL, owner_id TEXT NOT NULL,
 state TEXT NOT NULL, lease_deadline DOUBLE PRECISION NOT NULL, acknowledgement_json TEXT
);
"""
TRUSTED_BROWSER_HOSTS = frozenset({
    "ashbyhq.com", "example.com", "example.test", "glassdoor.com", "google.com",
    "greenhouse.io", "icims.com", "indeed.com", "jobvite.com", "lever.co",
    "linkedin.com", "myworkdayjobs.com", "smartrecruiters.com", "workday.com",
})
FORBIDDEN_HEADERS = frozenset({
    "connection", "content-length", "cookie", "host", "origin", "referer",
    "user-agent", "authorization", "proxy-authorization",
})
TERMINAL = frozenset({"succeeded", "failed"})
POSTING_UNAVAILABLE_REASONS = frozenset({
    "no_content_script_reply", "description_not_ready", "modal_open", "reader_unavailable", "navigation_not_started",
})
POSTING_DESCRIPTION_STAGES = frozenset({
    "section_missing", "sections_conflict", "boundary_unrecognized", "content_excluded", "visible_prose_missing",
})
POSTING_LAYOUT_RULES = frozenset({
    "heading_wrapper", "heading_group", "group_headings", "body_position", "box_tag", "body_marker_missing",
    "body_shape", "box_container", "box_marker", "container_text", "toggle_trailing_text", "prose_tag",
    "prose_editable", "prose_marker", "prose_role", "list_text", "list_empty", "list_child", "list_parent",
    "prose_empty",
})
POSTING_LAYOUT_TAGS = frozenset({
    "a", "article", "aside", "blockquote", "br", "button", "div", "em", "footer", "form", "h1", "h2", "h3",
    "h4", "h5", "h6", "header", "input", "li", "main", "nav", "ol", "p", "section", "span", "strong",
    "table", "tbody", "td", "th", "tr", "ul", "other",
})
POSTING_LAYOUT_NODES = POSTING_LAYOUT_TAGS | {"none"}
POSTING_LAYOUT_COUNTS = {str(count): count for count in range(32)}


def _posting_layout(raw: str) -> dict:
    parts = raw.split(":") if len(raw) <= 96 else ()
    error = AppError("invalid_extension_request", "The posting layout diagnostic is unsupported.")
    if len(parts) != 5:
        raise error
    rule, parent, node, child_tags, raw_count = parts
    count = POSTING_LAYOUT_COUNTS.get(raw_count)
    children = [] if child_tags == "-" else child_tags.split(",")
    if (rule not in POSTING_LAYOUT_RULES or parent not in POSTING_LAYOUT_NODES or node not in POSTING_LAYOUT_NODES
            or count is None or len(children) != min(count, 4) or not POSTING_LAYOUT_TAGS.issuperset(children)
            or (node == "none" and count != 0)):
        raise error
    return {"rule": rule, "parent": parent, "node": node, "children": children, "count": count}


def _json(value, status=200):
    return JSONResponse(value, status_code=status, headers={"cache-control": "no-store"})


def _text(value, *, maximum=200, label="value"):
    if not isinstance(value, str) or not value.strip() or len(value) > maximum:
        raise AppError("invalid_extension_request", f"A valid {label} is required.")
    return value.strip()


def _identifier(value, *, maximum=160):
    value = _text(value, maximum=maximum, label="stable request identity")
    if any(character not in "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._:-" for character in value):
        raise AppError("invalid_extension_identity", "Request identities must use the documented identifier format.")
    return value


def _uuid(value):
    try:
        if not isinstance(value, str) or str(uuid.UUID(value)) != value:
            raise ValueError()
    except ValueError:
        raise AppError("invalid_extension_identity", "Supply the canonical UUID for the Chrome capture.") from None
    return value


def _url(value):
    value = _text(value, maximum=4096, label="HTTP(S) URL")
    try:
        parsed = urlsplit(value)
        if parsed.scheme not in {"http", "https"} or not parsed.hostname or parsed.username or parsed.password:
            raise ValueError()
        if parsed.port is not None and not 1 <= parsed.port <= 65535:
            raise ValueError()
    except ValueError:
        raise AppError("invalid_extension_url", "A public HTTP(S) URL is required.") from None
    return value


def _iso(timestamp):
    return datetime.fromtimestamp(timestamp, tz=timezone.utc).isoformat()


def initialize_extension_storage(runtime):
    runtime.database.initialize_feature("extension", SCHEMA)


def build_extension_routes(runtime, jobs, *, application):
    capability = CapabilityToken(runtime.workspace)
    discovery = application.services.get("discovery") if application is not None else None
    chrome_capture = discovery.chrome_capture if discovery is not None else None

    async def token(request):
        if request.scope.get("state", {}).get("original_method", request.method) == "HEAD":
            return _json({"ok": True})
        if request.method == "POST":
            value = capability.rotate()
            with runtime.database.transaction() as connection:
                connection.execute("DELETE FROM extension_installation WHERE id=1")
        else:
            value = capability.read_or_create()
        server = request.scope.get("server")
        api_origin = f"http://127.0.0.1:{server[1]}" if server and type(server[1]) is int and 0 < server[1] < 65536 else None
        return _json({"ok": True, "token": value, "tokenPath": str(capability.path), "created": False,
                      **({"apiOrigin": api_origin} if api_origin else {})})

    async def auth(request):
        capabilities = ["capture"]
        if chrome_capture is not None:
            capabilities.append("posting_capture")
        if application is not None and "applications" in application.services:
            capabilities.append("autofill_read")
        return _json({"ok": True, "authenticated": True, "capabilities": capabilities})

    async def capture(request):
        body = await request.json()
        if not isinstance(body, dict) or set(body) - {"captureId", "originatingUrl", "captureMode", "capturedUrl", "contentText", "contentHtmlBase64", "note", "futureManualActionRequired", "captureClient", "extensionVersion"}:
            raise AppError("invalid_extension_capture", "The capture envelope is invalid.")
        capture_id = _identifier(body.get("captureId"), maximum=120)
        origin = _url(body.get("originatingUrl"))
        mode = body.get("captureMode")
        if mode not in {"current_page", "saved_html", "copied_url", "pasted_text", "email_import"}:
            raise AppError("invalid_capture_mode", "The capture mode is unsupported.")
        if type(body.get("futureManualActionRequired", False)) is not bool or body.get("captureClient", "browser_extension") != "browser_extension":
            raise AppError("invalid_extension_capture", "The capture provenance is invalid.")
        url = _url(body.get("capturedUrl", origin))
        text = body.get("contentText", "")
        if not isinstance(text, str) or len(text) > 200000:
            raise AppError("invalid_extension_capture", "Captured text exceeds the limit.")
        html = None
        if body.get("contentHtmlBase64") is not None:
            try:
                encoded = body["contentHtmlBase64"]
                if not isinstance(encoded, str) or len(encoded) > 8000000:
                    raise ValueError()
                html = base64.b64decode(encoded, validate=True).decode("utf-8")
            except (ValueError, UnicodeError):
                raise AppError("invalid_capture_html", "Captured HTML must be bounded UTF-8 base64.") from None
        if not text and not html and "capturedUrl" not in body:
            raise AppError("empty_extension_capture", "A capture URL, text or HTML is required.")
        item_id = "extension:" + hashlib.sha256(capture_id.encode()).hexdigest()[:32]
        input_hash = hashlib.sha256(json.dumps(body, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
        owner_id = uuid.uuid4().hex
        with runtime.database.transaction() as connection:
            row = connection.execute("SELECT * FROM extension_capture_receipts WHERE capture_id=?", (capture_id,)).fetchone()
            if row:
                if row["input_hash"] != input_hash:
                    raise AppError("extension_capture_superseded", "This capture ID is bound to different saved content.", 409)
                if row["state"] == "accepted":
                    return _json(json.loads(row["acknowledgement_json"]))
                if row["state"] == "importing" and row["lease_deadline"] > time.time():
                    raise AppError("extension_capture_in_progress", "This capture is still being imported.", 409)
                connection.execute("UPDATE extension_capture_receipts SET owner_id=?,state='importing',lease_deadline=? WHERE capture_id=?", (owner_id, time.time() + 120, capture_id))
            else:
                connection.execute("INSERT INTO extension_capture_receipts VALUES(?,?,?,'importing',?,NULL)", (capture_id, input_hash, owner_id, time.time() + 120))

        def guard(connection):
            row = connection.execute("SELECT owner_id,state FROM extension_capture_receipts WHERE capture_id=?", (capture_id,)).fetchone()
            if row is None or row["owner_id"] != owner_id or row["state"] != "importing":
                raise ConflictError("A newer capture attempt owns this receipt.")

        try:
            snapshot = jobs.read_capture_receipt(item_id)
            if snapshot is None:
                snapshot = await jobs.capture_external({"url": url, "html": html, "text": text, "captureId": item_id,
                                                        "source_id": "extension", "provenance": {"sourceKind": "user_mediated_capture", "originatingUrl": origin, "captureMode": mode, "futureManualActionRequired": body.get("futureManualActionRequired", False), "captureClient": "browser_extension", "extensionVersion": body.get("extensionVersion", "unknown")}}, guard=guard)
            acknowledgement = {"ok": True, "itemId": item_id, "jobKey": snapshot["job_id"], "importedAt": snapshot.get("observed_at") or _iso(time.time()),
                               "provenance": {"sourceKind": "user_mediated_capture", "originatingUrl": origin, "captureMode": mode,
                                              "futureManualActionRequired": body.get("futureManualActionRequired", False),
                                              "captureClient": "browser_extension", "extensionVersion": body.get("extensionVersion", "unknown")}}
            with runtime.database.transaction() as connection:
                guard(connection)
                connection.execute("UPDATE extension_capture_receipts SET state='accepted',acknowledgement_json=? WHERE capture_id=? AND owner_id=?", (json.dumps(acknowledgement), capture_id, owner_id))
            return _json(acknowledgement)
        except BaseException:
            with runtime.database.transaction() as connection:
                connection.execute("UPDATE extension_capture_receipts SET state='failed',lease_deadline=0 WHERE capture_id=? AND owner_id=? AND state='importing'", (capture_id, owner_id))
            raise

    async def claim_posting_capture(request):
        body = await request.json()
        if not isinstance(body, dict) or set(body) != {"installationId"}:
            raise AppError("invalid_extension_request", "A Chrome installation ID is required.")
        installation_id = _uuid(body["installationId"])
        open_page = request.query_params.get("existingPage") == "1"
        protocol = request.query_params.get("protocol")
        diagnostics = chrome_capture is not None and open_page and protocol == chrome_capture.diagnostic_protocol
        task = chrome_capture.claim(installation_id, open_page=open_page, diagnostics=diagnostics) if chrome_capture is not None else None
        return _json({"ok": True, "databaseInstanceId": runtime.database.instance_id, "task": task,
                      **({"protocol": protocol} if diagnostics else {})})

    async def dispatch_posting_capture(request):
        if request.headers.get("expected-database-instance-id") != runtime.database.instance_id:
            raise AppError("workspace_changed", "A matching workspace database identity is required.", 409)
        body = await request.json()
        if not isinstance(body, dict) or set(body) != {"installationId", "taskId", "leaseId"}:
            raise AppError("invalid_extension_request", "A Chrome capture lease is required.")
        if chrome_capture is None:
            raise ConflictError("Discovery posting capture is unavailable.")
        expires = chrome_capture.dispatch(_uuid(body["installationId"]), _uuid(body["taskId"]), _uuid(body["leaseId"]))
        return _json({"ok": True, "authorized": True, "dispatchExpiresAt": expires})

    async def complete_posting_capture(request):
        if request.headers.get("expected-database-instance-id") != runtime.database.instance_id:
            raise AppError("workspace_changed", "A matching workspace database identity is required.", 409)
        body = await request.json()
        fields = {"installationId", "taskId", "leaseId", "outcome"}
        if not isinstance(body, dict) or body.get("outcome") not in ("captured", "unavailable", "rate_limited"):
            raise AppError("invalid_extension_request", "A Chrome capture outcome is required.")
        captured = body["outcome"] == "captured"
        required = fields | {"capturedUrl", "description"} if captured else fields
        allowed = required | {"postingText"} if captured else required
        if not required <= set(body) <= allowed:
            raise AppError("invalid_extension_request", "The Chrome capture envelope is invalid.")
        result = {"outcome": body["outcome"]}
        reason = request.query_params.get("reason")
        if reason is not None and (body["outcome"] != "unavailable" or reason not in POSTING_UNAVAILABLE_REASONS):
            raise AppError("invalid_extension_request", "The posting capture reason is unsupported.")
        stage = request.query_params.get("stage")
        if stage is not None and (reason != "description_not_ready" or stage not in POSTING_DESCRIPTION_STAGES):
            raise AppError("invalid_extension_request", "The posting description stage is unsupported.")
        layouts = request.query_params.getlist("layout")
        if layouts and (stage != "boundary_unrecognized" or len(layouts) != 1):
            raise AppError("invalid_extension_request", "The posting layout diagnostic requires an unrecognized boundary.")
        layout = _posting_layout(layouts[0]) if layouts else None
        if captured:
            description = _text(body["description"], maximum=64000, label="posting description")
            if "\0" in description:
                raise AppError("invalid_extension_capture", "The posting description contains invalid characters.")
            result.update(capturedUrl=_url(body["capturedUrl"]), description=description)
            if "postingText" in body:
                pane = _text(body["postingText"], maximum=32000, label="visible posting text")
                if "\0" in pane:
                    raise AppError("invalid_extension_capture", "The visible posting text contains invalid characters.")
                result["postingText"] = pane
        if chrome_capture is None:
            raise ConflictError("Discovery posting capture is unavailable.")
        chrome_capture.complete(_uuid(body["installationId"]), _uuid(body["taskId"]), _uuid(body["leaseId"]),
                                result, reason=reason, stage=stage, layout=layout)
        return _json({"ok": True})

    return (
        Route("/v1/extension/posting-capture/claim", claim_posting_capture, methods=["POST"]),
        Route("/v1/extension/posting-capture/dispatch", dispatch_posting_capture, methods=["POST"]),
        Route("/v1/extension/posting-capture/complete", complete_posting_capture, methods=["POST"]),
        Route("/v1/extension/pairing-token", token, methods=["GET"]),
        Route("/v1/extension/pairing-token/rotate", token, methods=["POST"]),
        Route("/v1/extension/auth/status", auth, methods=["GET", "POST"]),
        Route("/v1/extension/captures", capture, methods=["POST"]),
    )
