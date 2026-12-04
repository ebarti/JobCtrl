"""Current search outcomes. Preparation history retains each attempt as it happened."""

from jobctrl.app.errors import AppError
from jobctrl.features.resumes import ResumeError


def search_progress(service, search):
    with service.shared.database.connect() as conn:
        run = service.checkpoints.get_run(search, connection=conn)
        if run["recipe"] != "search" or "sharedAssessments" not in run:
            return run
        failed = {s["jobId"] for s in run["steps"] if s["status"] == "failed" and s["jobId"] in run["jobIds"]}
        if not failed:
            return run
        # The retry request pins its original acquisition, including retries of retries.
        # A wording continuation pins the exact original (or retry) run/job and exported revision.
        rows = conn.execute(
            "SELECT h.job_id,h.search_id,h.status,h.posting_revision,h.source_hash "
            "FROM preparation_search_jobs original JOIN preparation_search_jobs h "
            "ON h.job_id=original.job_id AND h.posting_revision=original.posting_revision AND h.source_hash=original.source_hash "
            "JOIN preparation_runs r ON r.run_id=h.search_id "
            "WHERE original.search_id=? AND original.job_id=ANY(?::text[]) "
            "AND original.status<>'redirected' AND h.status<>'redirected' "
            "AND (h.search_id=original.search_id OR r.request_json::jsonb->>'retry_acquisition_run_id'=original.search_id) "
            "ORDER BY r.created_at DESC", (search, sorted(failed))).fetchall()
        resolved = {}
        for row in rows:
            job = row["job_id"]
            if job in resolved:
                continue
            artifact = None
            if service.wording_drafts.available:
                artifact = conn.execute(
                    "SELECT resume_id,revision_id,artifact_id FROM preparation_wording_waits "
                    "WHERE run_id=? AND job_id=? AND status='succeeded'",
                    (row["search_id"], job)).fetchone()
            if not artifact and (row["search_id"] == search or row["status"] != "succeeded"):
                continue
            try:
                replacement = _current_steps(service, row, artifact, conn)
            except ResumeError:
                continue
            except AppError as error:
                if error.status_code not in (404, 409):
                    raise
                continue
            if replacement:
                resolved[job] = replacement
        if not resolved:
            return run
        steps = [s for s in run["steps"] if s["stage"] not in resolved.get(s["jobId"], {})]
        steps.extend(step for stages in resolved.values() for step in stages.values())
        summary = service._search_result({**run, "steps": steps}, {"status": "completed"})["preparation"]
        return {**run, "currentPreparation": summary}


def _current_steps(service, row, artifact, conn):
    job, owner = row["job_id"], row["search_id"]
    service.jobs.assert_assessment_source(job, vacancy_id=job, posting_revision=row["posting_revision"],
                                          posting_hash=row["source_hash"], connection=conn)
    requirements, score = service.shared._accepted(job, conn)
    if not requirements or not score or score["score"] is None:
        return None
    prior = {stage: service.checkpoints.step(owner, job, stage, connection=conn) for stage in ("requirements", "fit")}
    fit = (prior["fit"] or {}).get("result") or {}
    if not fit or not prior["requirements"]:
        return None
    request = service.checkpoints.request(owner, connection=conn)
    binding = service._draft_fit_binding(job, request, prior)
    if (binding["posting_revision"], binding["posting_hash"]) != (row["posting_revision"], row["source_hash"]):
        return None
    if artifact:
        # A wording choice can legitimately publish against a newer eligible Fit.
        # Revalidate that very draft and its recorded file against today's Fit.
        artifact = dict(artifact)
        binding = {**binding, "revision": score["revision"]}
    else:
        if fit.get("revision") != score["revision"]:
            return None
        if not request.get("prepare_search_drafts"):
            return prior
        render = service.checkpoints.step(owner, job, "render", connection=conn)
        if not render or not service._ready_search_render(render):
            return None
        artifact = render["result"]
    service.resumes.assert_draft_reusable(job, artifact["resume_id"], artifact["revision_id"], artifact["artifact_id"],
                                         _draft_fit_binding=binding, connection=conn)
    prior["fit"] = {**prior["fit"], "result": {**fit, "revision": score["revision"], "score": score["score"]}}
    for stage in ("compose", "render"):
        prior[stage] = {"jobId": job, "stage": stage, "status": "succeeded", "result": artifact, "errorCode": None}
    return prior
