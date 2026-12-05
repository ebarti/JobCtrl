"""Saved authored targets and deterministic provider execution policy."""

from __future__ import annotations

from copy import deepcopy
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
import hashlib
import json
from math import ceil

from croniter import croniter

from jobctrl.features.discovery.posting_rules import EMPTY_POSTING_RULE_POLICY, validate_posting_rules


LINKEDIN_REQUEST_INTERVAL_SECONDS = 4.0
LINKEDIN_CHROME_DETAIL_METHOD = "paired_chrome.posting_capture"
LINKEDIN_MAX_ORDINARY_INTERVAL_SECONDS = 16.0
BOARD_RATE_LIMIT_CODE = "discovery_provider_rate_limited"
BOARD_RATE_LIMIT_MESSAGE = "The board rate-limited this search. Wait before running another search on this board."


def with_provider_detail(posting, description, *, method=None):
    """Attach the exact description returned for the requested provider posting."""
    return {**posting, "description": description, "full_description": description,
            "provenance": {**posting["provenance"], "sourceKind": "provider_detail",
                           "detailMethod": method or (LINKEDIN_CHROME_DETAIL_METHOD if posting["provenance"].get("chromePostingCapture")
                                            else "jobstreaming.fetch_job_detail"), "sourceUrl": posting["url"]}}


def retry_after_seconds(value, received_at):
    if not value or len(value) > 128:
        return None
    value = value.strip()
    if value.isascii() and value.isdecimal():
        return int(value)
    try:
        retry_at = parsedate_to_datetime(value)
        if retry_at.tzinfo is not None:
            return max(0, ceil((retry_at - received_at).total_seconds()))
    except (TypeError, ValueError, OverflowError):
        pass
    return None


def public_board_failure(failure):
    """Explain a typed rate limit in historical summaries without changing the saved receipt."""
    if failure.get("code") == BOARD_RATE_LIMIT_CODE and failure.get("message") in (
        None,
        "A search provider could not complete its request.",
        "The source could not complete its search; review its connection before retrying.",
    ):
        return {**failure, "message": BOARD_RATE_LIMIT_MESSAGE, "diagnostic": "rate_limited"}
    return failure


DEFAULT_SETTINGS = {
    "minFitScore": 7,
    "autoApply": False,
    "applyApprovalRequired": True,
    "boards": ["linkedin"],
    "resultsPerSite": 50,
    "hoursOld": 72,
    "schedulingEnabled": False,
    "scheduleCron": "0 7 * * *",
    "maxParallelFamilies": 1,
    "useBrowserHeaders": False,
    "crawlUserAgentProduct": "JobCtrl",
    "crawlUserAgentContact": "https://github.com/ebarti/JobCtrl",
    "source": "database",
    "queries": [],
    "locations": [],
    "exactTitleExclusions": [],
    "postingRulePolicy": EMPTY_POSTING_RULE_POLICY,
    "newJobLimit": 100,
}


def now():
    return datetime.now(timezone.utc).isoformat()


def excluded_title(settings, title):
    return (title or "").strip().casefold() in {str(item).strip().casefold() for item in settings["exactTitleExclusions"]}


def fingerprint(value):
    return hashlib.sha256(
        json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()
    ).hexdigest()


def posting_receipt_key(run_id, unit_id, site, job_key):
    return "jobstreaming:" + fingerprint([run_id, unit_id, site, job_key])


def valid_schedule_cron(cron):
    # DBOS runs its schedules with the same parser and second-field convention.
    return (isinstance(cron, str) and len(cron) <= 200 and len(cron.split()) == 5
            and croniter.is_valid(cron, second_at_beginning=True))


def validate_settings(value):
    result = deepcopy(value)
    validate_posting_rules(result.get("postingRulePolicy", EMPTY_POSTING_RULE_POLICY))
    for key, minimum, maximum in (
        ("resultsPerSite", 1, 1000),
        ("hoursOld", 0, 24 * 365),
        ("maxParallelFamilies", 1, 4),
        ("newJobLimit", 1, 10000),
        ("minFitScore", 0, 10),
    ):
        number = result.get(key)
        if not isinstance(number, (int, float)) or isinstance(number, bool) or not minimum <= number <= maximum:
            raise ValueError(f"Invalid {key}")
        if key != "minFitScore" and type(number) is not int:
            raise ValueError(f"Invalid {key}")
    for key in ("boards", "queries", "locations", "exactTitleExclusions"):
        if not isinstance(result.get(key), list) or len(result[key]) > 1000:
            raise ValueError(f"Invalid {key}")
    for query in result["queries"]:
        if isinstance(query, str):
            valid = bool(query.strip()) and len(query) <= 1000
        elif isinstance(query, dict):
            valid = isinstance(query.get("query"), str) and bool(query["query"].strip()) and len(query["query"]) <= 1000
            scope = query.get("source_scope", [])
            valid = (
                valid and isinstance(scope, list) and len(scope) <= 30 and all(isinstance(item, str) for item in scope)
            )
            valid = valid and type(query.get("tier", 1)) is int and 1 <= query.get("tier", 1) <= 3
        else:
            valid = False
        if not valid:
            raise ValueError("Invalid query")
    for location in result["locations"]:
        if isinstance(location, str):
            valid = bool(location.strip()) and len(location) <= 4000
        elif isinstance(location, dict):
            valid = (
                isinstance(location.get("location"), str)
                and len(location["location"]) <= 4000
                and isinstance(location.get("remote", False), bool)
            )
            valid = valid and (bool(location["location"].strip()) or location.get("remote") is True)
        else:
            valid = False
        if not valid:
            raise ValueError("Invalid location")
    if len(result["queries"]) * len(result["locations"]) > 1000:
        raise ValueError("Too many search units")
    if not all(
        isinstance(title, str) and title.strip() and len(title) <= 2000 for title in result["exactTitleExclusions"]
    ):
        raise ValueError("Invalid exact title exclusion")
    if not all(isinstance(board, str) and board.strip() for board in result["boards"]):
        raise ValueError("Invalid boards")
    for key in ("schedulingEnabled", "useBrowserHeaders", "autoApply", "applyApprovalRequired"):
        if not isinstance(result.get(key), bool):
            raise ValueError(f"Invalid {key}")
    for key in ("crawlUserAgentProduct", "crawlUserAgentContact"):
        text = result.get(key)
        if not isinstance(text, str) or len(text) > 500 or any(ord(c) < 32 or ord(c) == 127 for c in text):
            raise ValueError(f"Invalid {key}")
    if not result["crawlUserAgentProduct"].strip():
        raise ValueError("Invalid crawler product")
    return result


SOURCE_FETCH_POLICY = "source-native-v1"
REQUIREMENTS_ROLE_POLICY = "requirements-role-v1"


def _query_boards(item, boards):
    scope = item.get("source_scope") if isinstance(item, dict) else None
    if not scope or set(scope).intersection({"jobspy", "jobstreaming", "broad_boards"}):
        return boards
    return [board for board in boards if board in scope or "jobstreaming:" + board in scope]


def search_role_plan(request):
    """The same opening is assessed against the same terms wherever it is found."""
    settings = request["settings"]
    states = {source["sourceId"]: source["state"] for source in request["sources"]}
    boards = [board for board in settings["boards"]
              if states.get("jobstreaming:" + board, "active") in {"active", "experimental"}]
    terms = set()
    for item in settings["queries"]:
        if _query_boards(item, boards):
            query = item if isinstance(item, str) else item["query"]
            if query.strip():
                terms.add(query.strip())
    if not terms:
        raise ValueError("No frozen search terms for this search")
    targets = {"roles": "\n".join(sorted(terms))}
    return {"planId": fingerprint([REQUIREMENTS_ROLE_POLICY, targets]), "targets": targets}


def search_units(settings, targets=None, *, isolate_boards=False, source_fetch_policy=None):
    """Execute literal authored/provider queries; never generate meaning from words."""
    if source_fetch_policy not in {None, SOURCE_FETCH_POLICY}:
        raise ValueError("Unsupported frozen source fetch policy")
    queries = settings.get("queries") or (targets or {}).get("queries") or []
    locations = settings.get("locations") or (targets or {}).get("locations") or []
    result = []
    for item in queries:
        query = item if isinstance(item, str) else item.get("query", "") if isinstance(item, dict) else ""
        if not query.strip():
            continue
        boards = _query_boards(item, settings["boards"])
        for row in locations:
            location = row if isinstance(row, str) else row.get("location", "")
            remote = row.get("remote") is True if isinstance(row, dict) else False
            spec = {
                "query": query.strip(),
                "location": location,
                "remote_only": remote,
                "sites": boards,
                "results_per_site": None if source_fetch_policy == SOURCE_FETCH_POLICY else int(settings["resultsPerSite"]),
                "hours_old": int(settings["hoursOld"]) or None,
                "country_indeed": settings.get("countryIndeed", "usa"),
                "linkedin_fetch_description": False,
                "source_family": "broad_boards",
            }
            selections = [[site] for site in spec["sites"]] if isolate_boards else [spec["sites"]]
            for sites in selections:
                if sites:
                    board_spec = {**spec, "sites": sites}
                    result.append({
                        "unit_id": fingerprint({key: value for key, value in board_spec.items() if key != "source_family"}),
                        **board_spec,
                    })
    return list({unit["unit_id"]: unit for unit in result}.values())
