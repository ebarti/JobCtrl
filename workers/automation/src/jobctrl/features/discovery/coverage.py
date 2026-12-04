"""Public search coverage from committed board units and posting receipts."""

from collections import Counter, defaultdict
import json


def posting_summary(counts):
    return {"received": sum(counts.values()), **{key: counts.get(key, 0) for key in
            ("saved", "duplicate", "excluded", "pending", "operator_deleted", "beyond_limit")}}


def run_coverage(conn, rows):
    if not rows:
        return {}
    run_ids = [r["run_id"] for r in rows]
    outcomes = defaultdict(Counter)
    other_stops = defaultdict(Counter)
    updated = {}
    for run_id, board, reason, sdk_stop, count, last_update in conn.execute("""
        WITH units AS (
          SELECT run_id, status, updated_at, data_json::jsonb->'sites' AS sites, result_json::jsonb AS result
          FROM discovery_units WHERE run_id=ANY(?)
        ), board_units AS (
          SELECT run_id, status, updated_at, board, jsonb_array_length(sites)=1 AS single_board,
                 result->'sourceTerminations'->>board AS sdk_stop,
                 COALESCE(result->'sourceTerminations'->>board,
                     CASE WHEN jsonb_array_length(sites)=1 THEN result->>'termination' END) AS termination,
                 CASE WHEN jsonb_array_length(sites)=1 OR (result#>'{failure,boards}') @> jsonb_build_array(board)
                     THEN result#>>'{failure,code}' END AS failure
          FROM units CROSS JOIN LATERAL jsonb_array_elements_text(sites) AS boards(board)
        )
        SELECT run_id, board, CASE
          WHEN status='failed' AND failure IS NOT NULL AND failure IS DISTINCT FROM 'discovery_provider_' || termination THEN failure
          WHEN single_board AND status='budget_exhausted' THEN 'budget_exhaustion'
          WHEN termination IS NOT NULL AND (NOT single_board OR status IN ('failed','completed')) THEN termination
          WHEN single_board THEN status
          ELSE 'unattributed'
        END AS reason, sdk_stop, COUNT(*), MAX(updated_at)
        FROM board_units GROUP BY run_id,board,reason,sdk_stop ORDER BY run_id,board,reason,sdk_stop
    """, (run_ids,)):
        outcomes[run_id, board][reason] += count
        # The SDK can exhaust enumeration while a subsequent detail or intake
        # stops on the final page. Count the unit once and retain both facts.
        if sdk_stop and sdk_stop != reason:
            other_stops[run_id, board][sdk_stop] += count
        updated[run_id, board] = max(last_update, updated.get((run_id, board), last_update))

    intake_issues = defaultdict(lambda: defaultdict(dict))
    for run_id, board, kind, reason, count in conn.execute("""
        SELECT p.run_id,p.site,issue.kind,i.data_json::jsonb->>issue.kind,COUNT(*)
        FROM discovery_postings p JOIN discovery_intake_receipts i USING(receipt_key)
        CROSS JOIN (VALUES ('detailUnavailable'), ('assessmentHeld')) AS issue(kind)
        WHERE p.run_id=ANY(?) AND i.data_json::jsonb->>issue.kind IS NOT NULL GROUP BY 1,2,3,4
    """, (run_ids,)):
        intake_issues[run_id, board][kind][reason] = count
    board_postings = defaultdict(dict)
    totals = defaultdict(Counter)
    for run_id, board, status, count in conn.execute("""
        SELECT run_id,site,status,COUNT(*) FROM discovery_postings WHERE run_id=ANY(?) GROUP BY run_id,site,status
    """, (run_ids,)):
        board_postings[run_id, board][status] = count
        totals[run_id][status] += count

    # A provider may recover before the run settles, or a peer's cooldown may
    # delay this search. Only refusals recorded against this run count here.
    limits = {(run_id, board): count for run_id, board, count in conn.execute("""
        SELECT aggregate_id,payload_json::jsonb->>'board' AS board,COUNT(*) FROM app_events
        WHERE feature='discovery' AND event_type='DiscoverySourceRateLimited' AND aggregate_id=ANY(?)
        GROUP BY aggregate_id,board
    """, (run_ids,))}
    boards_by_run = defaultdict(set)
    for run_id, board in outcomes.keys() | board_postings.keys() | limits.keys():
        if board:
            boards_by_run[run_id].add(board)

    coverage = {}
    for row in rows:
        run_id = row["run_id"]
        request = json.loads(row["request_json"])
        settings = request.get("settings", {})
        has_postings = bool(request.get("pageWorkflowVersion"))
        boards = boards_by_run[run_id].union(settings.get("boards", []))
        source_states = {s["sourceId"]: s["state"] for s in request.get("sources", []) if "sourceId" in s and "state" in s}
        board_rows = []
        for board in sorted(boards):
            key = run_id, board
            source_id = "jobstreaming:" + board
            entry = {"sourceId": source_id, "outcomes": outcomes.get(key, {}), "rateLimitCount": limits.get(key, 0)}
            entry.update(intake_issues.get(key, {}))
            if key in other_stops:
                entry["additionalProviderStops"] = other_stops[key]
            if key in updated:
                entry["lastUnitUpdatedAt"] = updated[key]
            if source_id in source_states:
                entry["sourceStateAtStart"] = source_states[source_id]
            if key in board_postings or (has_postings and key in outcomes):
                entry["postings"] = posting_summary(board_postings.get(key, {}))
            board_rows.append(entry)
        summary = {"boardCoverage": board_rows}
        if "newJobLimit" in settings:
            summary["newJobLimit"] = settings["newJobLimit"]
        if has_postings or run_id in totals:
            summary["postings"] = posting_summary(totals[run_id])
        coverage[run_id] = summary
    return coverage
