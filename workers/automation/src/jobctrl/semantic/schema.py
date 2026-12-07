"""Provider limits for model response schemas containing literal IDs."""


def literal_schema_fits(schema):
    # OpenAI Structured Outputs counts all enum values, including shared defs.
    # Count the documented name/value string budget before submitting a request.
    values, characters, pending = 0, 0, [schema]
    while pending:
        node = pending.pop()
        if isinstance(node, dict):
            enum = node.get("enum", [])
            enum_size = sum(len(value) for value in enum if isinstance(value, str))
            if len(enum) > 250 and enum_size > 15_000:
                return False
            values += len(enum)
            characters += enum_size + sum(len(name) for field in ("properties", "$defs") for name in node.get(field, {}))
            if isinstance(node.get("const"), str):
                characters += len(node["const"])
            pending.extend(node.values())
        elif isinstance(node, list):
            pending.extend(node)
    return values <= 1000 and characters <= 120_000
