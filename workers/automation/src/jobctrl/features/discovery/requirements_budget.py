"""Settle each Search's reserved openings against their exact Requirements owner."""

import json
from collections import Counter

from jobctrl.app.errors import ConflictError
from jobctrl.features.discovery.domain import fingerprint, now


def operation_id(run_id, job_id, revision):
    return "requirements-role:" + fingerprint([run_id, job_id, revision])


def operation(connection, key):
    row = connection.execute(
        "SELECT input_fingerprint,result_json FROM discovery_operations WHERE operation_id=? AND kind='requirements_role'",
        (key,),
    ).fetchone()
    return (row[0], json.loads(row[1])) if row else (None, None)


def write_state(connection, key, state):
    connection.execute("UPDATE discovery_operations SET result_json=? WHERE operation_id=?",
                       (json.dumps(state), key))


def enroll(connection, key, source_hash, source_id, plan_id, *, retry_of=None):
    saved_hash, state = operation(connection, key)
    if state is not None:
        if source_hash != saved_hash:
            raise ConflictError("The acquired posting revision changed before its role check.")
        return state
    state = {"status": "pending", "sourceId": source_id, "planId": plan_id}
    if retry_of:
        state["retryOf"] = retry_of
    connection.execute("INSERT INTO discovery_operations VALUES(?,'requirements_role',?,?,?)",
                       (key, source_hash, json.dumps(state), now()))
    return None


def enroll_retry(connection, run_id, job_id, revision, source_hash, prior_revision, prior_hash):
    """Bind the edited posting for an explicit retry without reserving another search slot."""
    prior_key = operation_id(run_id, job_id, prior_revision)
    saved_hash, prior = operation(connection, prior_key)
    if not prior or saved_hash != prior_hash or revision <= prior_revision:
        raise ConflictError("This retry has no earlier role check for the acquired opening.")
    if prior["status"] not in {"unassessed", "match"}:
        raise ConflictError("The earlier role check cannot authorize this retry.")
    key = operation_id(run_id, job_id, revision)
    enroll(connection, key, source_hash, prior["sourceId"], prior["planId"], retry_of=prior_key)


def pending(connection, run_id):
    return connection.execute(
        """SELECT 1 FROM discovery_intake_receipts i JOIN discovery_operations o
             ON o.operation_id=i.data_json::jsonb->>'requirementsRoleOperation'
           WHERE i.run_id=? AND o.result_json::jsonb->>'status'='pending' LIMIT 1""", (run_id,),
    ).fetchone() is not None


def exclude_observations(connection, run_id, key):
    # Keep the original creation and source evidence. Only a transition from
    # accepted may release its charge, even if the same posting arrives again.
    observations = connection.execute(
        """UPDATE discovery_intake_receipts SET outcome='off_target' WHERE run_id=? AND outcome='accepted'
           AND data_json::jsonb->>'requirementsRoleOperation'=?
           RETURNING receipt_key,(data_json::jsonb->>'isNew')::boolean AS charged,data_json::jsonb->>'sourceId' AS source""",
        (run_id, key),
    ).fetchall()
    if not observations:
        return
    connection.execute("UPDATE discovery_postings SET status='excluded' WHERE run_id=? AND receipt_key=ANY(?)",
                       (run_id, [row["receipt_key"] for row in observations]))
    charges = Counter(row["source"] for row in observations if row["charged"])
    if charges:
        stamp = now()
        connection.execute("UPDATE discovery_runs SET new_jobs=new_jobs-?,updated_at=? WHERE run_id=?",
                           (sum(charges.values()), stamp, run_id))
        for source, count in charges.items():
            connection.execute("UPDATE discovery_source_runs SET new_jobs=new_jobs-?,updated_at=? WHERE run_id=? AND source_id=?",
                               (count, stamp, run_id, source))


def record(connection, run_id, job_id, revision, source_hash, decision):
    key = operation_id(run_id, job_id, revision)
    saved_hash, state = operation(connection, key)
    if (state is None or saved_hash != source_hash or decision.get("verdict") not in {"match", "mismatch"}
            or not decision.get("receipt_id") or decision.get("target_plan", {}).get("plan_id") != state["planId"]):
        raise ConflictError("The Requirements role decision does not belong to this acquired opening.")
    if prior := state.get("decision"):
        if prior != decision:
            raise ConflictError("This acquired opening already has a different accepted role decision.")
    else:
        write_state(connection, key, {**state, "status": decision["verdict"], "decision": decision})
    if decision["verdict"] != "mismatch":
        return False
    run = connection.execute("SELECT status,cancel_requested FROM discovery_runs WHERE run_id=?", (run_id,)).fetchone()
    # A later operator retry may establish a verdict after the acquisition
    # closed. It cannot change that action's sealed limits or restart its cursor.
    if run["status"] == "running" and not run["cancel_requested"]:
        exclude_observations(connection, run_id, key)
    return connection.execute(
        """SELECT 1 FROM discovery_intake_receipts i WHERE i.run_id=? AND i.job_id=?
           AND i.data_json::jsonb->>'requirementsRoleOperation'=? AND (i.data_json::jsonb->>'isNew')::boolean
           AND NOT EXISTS (SELECT 1 FROM discovery_intake_receipts other
               WHERE (other.job_id=i.job_id OR other.data_json::jsonb->>'assessedJobId'=i.job_id)
               AND (other.run_id<>i.run_id OR other.job_id<>i.job_id
                   OR other.data_json::jsonb->>'sourceId'<>i.data_json::jsonb->>'sourceId')) LIMIT 1""",
        (run_id, job_id, key),
    ).fetchone() is not None


def finish(connection, run_id, job_id, revision, source_hash, status, code):
    key = operation_id(run_id, job_id, revision)
    saved_hash, state = operation(connection, key)
    if state and state["status"] == "pending" and saved_hash == source_hash:
        write_state(connection, key, {**state, "status": "unassessed", "actionStatus": status, "code": code})
