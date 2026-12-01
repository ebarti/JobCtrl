"""Reviewed literal predicates for the text supplied by a posting."""

from unicodedata import normalize

FIELDS = ("employer", "description")
EFFECTS = ("include", "exclude")
EMPTY_POSTING_RULE_POLICY = {"version": 1, "rules": []}


def _literal(field, value):
    value = normalize("NFC", value).casefold()
    return " ".join(value.split()) if field == "description" else value.strip()


def validate_posting_rules(policy):
    if (not isinstance(policy, dict) or set(policy) != {"version", "rules"}
            or type(policy["version"]) is not int or policy["version"] != 1
            or not isinstance(policy["rules"], list) or len(policy["rules"]) > 40):
        raise ValueError("Invalid posting rule policy")
    seen = set()
    for rule in policy["rules"]:
        if (not isinstance(rule, dict) or set(rule) != {"field", "effect", "literal"}
                or rule["field"] not in FIELDS or rule["effect"] not in EFFECTS
                or not isinstance(rule["literal"], str) or not rule["literal"].strip()
                or len(rule["literal"]) > 250
                or any(ord(char) < 32 or ord(char) == 127 or 0xD800 <= ord(char) <= 0xDFFF for char in rule["literal"])):
            raise ValueError("Invalid posting rule")
        identity = (rule["field"], rule["effect"], _literal(rule["field"], rule["literal"]))
        if identity in seen:
            raise ValueError("Duplicate posting rule")
        seen.add(identity)
    return policy


def has_description_rules(settings):
    return any(rule["field"] == "description" for rule in settings.get("postingRulePolicy", EMPTY_POSTING_RULE_POLICY)["rules"])


def posting_description(posting):
    return (posting.get("full_description") or "").strip() or (posting.get("description") or "").strip()


def evaluate_posting_rules(policy, posting, *, fields=FIELDS):
    """Report one-based rule positions without inferring an employer identity."""
    active_fields = {rule["field"] for rule in policy["rules"]}.intersection(fields)
    description = posting_description(posting) if "description" in active_fields else ""
    provenance = posting.get("provenance") or {}
    if description and provenance.get("authority") == "provider" and provenance.get("provider") == "jobstreaming":
        # JobStreaming's Markdown formatter escapes these two literal characters.
        description = description.replace(r"\*", "*").replace(r"\_", "_")
    text = {"employer": posting.get("company") or "", "description": description}
    normalized = {field: _literal(field, text[field]) for field in active_fields}
    matched, excluded = [], []
    required = set()
    included = set()
    for position, rule in enumerate(policy["rules"], 1):
        field, effect = rule["field"], rule["effect"]
        if field not in normalized:
            continue
        if effect == "include":
            required.add(field)
        term = _literal(field, rule["literal"])
        value = normalized[field]
        if (term == value if field == "employer" else term in value):
            matched.append(position)
            if effect == "exclude":
                excluded.append(position)
            else:
                included.add(field)
    unmet = [field for field in fields if field in required - included]
    return {
        "matchedRules": matched,
        "excludedByRules": excluded,
        "unmetIncludes": unmet,
        "missingFields": [field for field in unmet if not normalized[field]],
    }


def blocked_by_posting_rules(result):
    return bool(result["excludedByRules"] or result["unmetIncludes"])
