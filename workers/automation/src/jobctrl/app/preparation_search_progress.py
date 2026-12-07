"""Current search outcomes. Preparation history retains each attempt as it happened."""

from jobctrl.app.errors import AppError
from jobctrl.app.preparation_shared import LANGUAGE_SKIPS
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
            "SELECT h.job_id,h.search_id,h.status,h.posting_revision,h.source_hash,a.status AS action_status,a.cancellation_requested "
            "FROM preparation_search_jobs original JOIN preparation_search_jobs h "
            "ON h.job_id=original.job_id JOIN preparation_runs r ON r.run_id=h.search_id "
            "JOIN app_action_runs a ON a.run_id=h.action_run_id "
            "WHERE original.search_id=? AND original.job_id=ANY(?::text[]) "
            "AND original.status<>'redirected' AND h.status<>'redirected' "
            "AND ((h.posting_revision=original.posting_revision AND h.source_hash=original.source_hash) "
            "OR (a.payload_json::jsonb->>'shared'='search_role' AND a.payload_json::jsonb->>'acquisition'=original.search_id "
            "AND (a.payload_json::jsonb->>'posting_revision')::int=h.posting_revision AND a.payload_json::jsonb->>'source_hash'=h.source_hash)) "
            "AND (h.search_id=original.search_id OR r.request_json::jsonb->>'retry_acquisition_run_id'=original.search_id) "
            "ORDER BY r.created_at DESC", (search, sorted(failed))).fetchall()
        wordings = {}
        if rows and service.wording_drafts.available:
            owners = list({row["search_id"] for row in rows})
            wordings = {(row["run_id"], row["job_id"]): row
                        for row in conn.execute(
                            "SELECT * FROM preparation_wording_waits "
                            "WHERE run_id=ANY(?::text[]) AND job_id=ANY(?::text[]) AND status<>'inspect'", (owners, sorted(failed)))}
        resolved = {}
        resume_progress = {}
        for row in rows:
            job = row["job_id"]
            if job in resolved:
                continue
            wording = wordings.get((row["search_id"], job))
            artifact = ({key: wording[key] for key in ("resume_id", "revision_id", "artifact_id")}
                        if wording and wording["status"] == "succeeded" else None)
            active_retry = (row["search_id"] != search and row["status"] == "pending"
                            and row["action_status"] == "running" and not row["cancellation_requested"])
            if not wording and not active_retry and (row["search_id"] == search or row["status"] not in ("succeeded", "failed")):
                continue
            try:
                replacement = _current_steps(service, row, artifact, conn, active_retry=active_retry, wording=wording)
            except ResumeError:
                continue
            except AppError as error:
                if error.status_code not in (404, 409):
                    raise
                continue
            if replacement:
                resolved[job] = replacement
                compose = replacement.get("compose", {})
                render = replacement.get("render", {})
                if wording and wording["status"] in ("waiting", "queued") and compose.get("errorCode") == "wording_choice_required":
                    resume_progress[job] = "awaiting_wording" if wording["status"] == "waiting" else "resuming_wording"
                elif active_retry and "running" in (compose.get("status"), render.get("status")):
                    resume_progress[job] = "retrying"
        if not resolved:
            return run
        # A retry starts Compose before it has a new Render checkpoint. The old downstream
        # Render failure belongs to the previous composition, which this retry replaces.
        steps = [s for s in run["steps"] if s["stage"] not in resolved.get(s["jobId"], {})
                 and not (s["stage"] == "render" and resume_progress.get(s["jobId"]) == "retrying")]
        steps.extend(step for stages in resolved.values() for step in stages.values())
        summary = service._search_result({**run, "steps": steps}, {"status": "completed"})["preparation"]
        summary["belowCutoff"] = sum(s["stage"] == "compose" and (s.get("result") or {}).get("skip") == "below_fit_threshold" for s in steps)
        # A waiting first draft retains its failed Compose checkpoint in the historical run.
        # Remove only that exact checkpoint from current failures; another stage can still be stopped.
        unresolved = [f for f in summary["failures"] if not (
            f["stage"] == "compose" and f["code"] == "wording_choice_required"
            and resume_progress.get(f["jobId"]) in ("awaiting_wording", "resuming_wording"))]
        stopped_jobs = {f["jobId"] for f in unresolved}
        summary.update(failures=unresolved, failedJobs=len(stopped_jobs))
        if resume_progress:
            summary["status"] = "partial"
        return {**run, "currentPreparation": summary,
                "resumeProgress": {job: state for job, state in resume_progress.items() if job not in stopped_jobs}}


def _current_steps(service, row, artifact, conn, *, active_retry, wording):
    job, owner = row["job_id"], row["search_id"]
    service.jobs.assert_assessment_source(job, vacancy_id=job, posting_revision=row["posting_revision"],
                                          posting_hash=row["source_hash"], connection=conn)
    if wording and wording["status"] != "succeeded":
        compose = service.checkpoints.step(owner, job, "compose", connection=conn)
        if compose and compose.get("errorCode") == "wording_choice_required":
            # Use the continuation's own authority, which accepts a newer qualifying Fit
            # and checks that this job can still receive its first draft.
            reason = wording["reason"]
            if wording["status"] in ("waiting", "queued"):
                try:
                    service.wording_drafts.current_binding(wording, conn)
                except (ResumeError, AppError) as error:
                    if isinstance(error, AppError) and error.status_code not in (404, 409):
                        raise
                    reason = error.code
            progress = {stage: step for stage in ("requirements", "fit", "render")
                        if (step := service.checkpoints.step(owner, job, stage, connection=conn))}
            return {**progress, "compose": {**compose, "errorCode": reason or compose["errorCode"]}}
    fit_step = service.checkpoints.step(owner, job, "fit", connection=conn) or {}
    if fit_step.get("status") == "skipped" and (fit_step.get("result") or {}).get("skip") == "off_target_role":
        service.search_roles.verify_skip(job, fit_step["result"], conn)
        return {stage: step for stage in ("requirements", "fit", "compose", "render")
                if (step := service.checkpoints.step(owner, job, stage, connection=conn)) and step["status"] == "skipped"}
    requirement_step = service.checkpoints.step(owner, job, "requirements", connection=conn)
    if (row["status"] == "failed" and requirement_step and requirement_step["status"] == "failed"
            and (requirement_step.get("input") or {}).get("shared") == "search_role"):
        # A previous global snapshot cannot answer this search's role question.
        return {"requirements": requirement_step}
    requirements, score = service.shared._accepted(job, conn)
    if not requirements:
        # The handoff pins this failed attempt to the exact posting even when it
        # never produced a Requirements revision or a Fit.
        if row["status"] == "failed" and requirement_step and requirement_step["status"] == "failed":
            return {"requirements": requirement_step}
        return None
    prior = {"requirements": requirement_step, "fit": service.checkpoints.step(owner, job, "fit", connection=conn)}
    req = (prior["requirements"] or {}).get("result") or {}
    if (req.get("postingRevision"), req.get("postingHash")) != (row["posting_revision"], row["source_hash"]):
        return None
    fit_step = prior["fit"]
    if not fit_step:
        return None
    fit = fit_step.get("result") or {}
    language_skip = LANGUAGE_SKIPS.get(requirements["status"])
    if fit_step["status"] == "failed":
        # The retry repaired Requirements and encountered a different, still unresolved stage.
        return prior if not score and req.get("revision") == requirements["revision"] else None
    if language_skip:
        if (fit_step["status"] != "skipped" or fit.get("skip") != language_skip
                or fit.get("requirements_revision") != requirements["revision"]):
            return None
    elif (fit_step["status"] != "succeeded" or not score
          or (not artifact and fit.get("revision") != score["revision"])):
        return None

    request = service.checkpoints.request(owner, connection=conn)
    if not request.get("prepare_search_drafts"):
        return prior
    if not artifact:
        compose, render = (service.checkpoints.step(owner, job, stage, connection=conn) for stage in ("compose", "render"))
        if active_retry and compose and compose["status"] == "running":
            return {**prior, "compose": compose}
        if not compose or not render:
            return None
        if active_retry and compose["status"] == "succeeded" and render["status"] == "running":
            return {**prior, "compose": compose, "render": render}
        if compose["status"] == "failed" or render["status"] == "failed":
            # Keep the actual unresolved delivery stage while clearing the repaired Fit.
            return {**prior, "compose": compose, "render": render}
        if compose["status"] == render["status"] == "skipped":
            expected = language_skip or service._resume_fit_gate(job, request, prior, connection=conn).get("skip")
            if expected and compose["result"].get("skip") == expected and render["result"].get("skip") == (language_skip or "no_new_resume"):
                return {**prior, "compose": compose, "render": render}
        if not service._ready_search_render(render):
            return None
        artifact = render["result"]
    binding = service._draft_fit_binding(job, request, prior)
    # A wording choice can legitimately publish against a newer eligible Fit.
    binding["revision"] = score["revision"]
    service.resumes.assert_search_delivery_current(job, artifact["resume_id"], artifact["revision_id"],
                                                   artifact["artifact_id"], binding, conn)
    prior["fit"] = {**fit_step, "result": {**fit, "revision": score["revision"], "score": score["score"]}}
    for stage in ("compose", "render"):
        prior[stage] = {"jobId": job, "stage": stage, "status": "succeeded", "result": artifact, "errorCode": None}
    return prior
