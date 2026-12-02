"""Keep interrupted LinkedIn requests ahead of fresh queries, with a turn for peers."""


def select_retry_turn(fair_units, state):
    eligible = {unit["unit_id"]: unit for unit in fair_units if "linkedin" in unit["sites"]}
    queued = [item["unitId"] for item in state.get("pending", []) if item["unitId"] in eligible]
    if not queued:
        return None, None
    yielded = state.get("yieldToPeerOf")
    if yielded in queued:
        # A courtesy can reach a query without a pending retry. Otherwise two
        # repeatedly throttled queries can keep passing the turn between them.
        peers = [identifier for identifier in (*queued, *eligible) if identifier != yielded]
        if peers:
            queued_queries = {eligible[identifier]["query"] for identifier in queued}
            peer = next((identifier for identifier in eligible if eligible[identifier]["query"] not in queued_queries), None)
            if peer is None:
                query = eligible[yielded]["query"]
                peer = next((identifier for identifier in peers if eligible[identifier]["query"] != query), peers[0])
            return eligible[peer], yielded
    return eligible[queued[0]], None


def due_retry(state, unit_id, phase, receipt_key, requested_at):
    return next((item for item in state.get("pending", []) if item["unitId"] == unit_id
                 and item["phase"] in (phase, "acquisition")
                 and (not item.get("receiptKey") or item["receiptKey"] == receipt_key)
                 and requested_at >= item["retryAtEpochSeconds"]), None)


def record_retry_turn(state, unit_id, phase, receipt_key, requested_at, deadline, *, awaiting_progress=False):
    pending = list(state.get("pending", []))
    previous = due_retry(state, unit_id, phase, receipt_key, requested_at)
    yielded = state.get("yieldToPeerOf")
    if yielded != unit_id and any(item["unitId"] == yielded and requested_at >= item["retryAtEpochSeconds"] for item in pending):
        yielded = None
    if previous and awaiting_progress and yielded == unit_id:
        yielded = None
    if previous and not awaiting_progress:
        pending.remove(previous)
    if deadline is not None:
        pending.append({"unitId": unit_id, "phase": phase, "retryAtEpochSeconds": deadline,
                        **({"receiptKey": receipt_key} if receipt_key else {})})
        if previous:
            yielded = unit_id
    return {"pending": pending, **({"yieldToPeerOf": yielded} if yielded and pending else {})}, previous
