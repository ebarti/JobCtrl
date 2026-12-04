"""Read-only comparison of current full descriptions. Jobs owns their revision and visibility."""

from time import perf_counter

from jobctrl.semantic.retrieval import nearest


def posting_neighbors(repository, job_id, limit):
    start = perf_counter()
    with repository.database.connect() as connection:
        source = repository.snapshot(job_id, connection=connection)
        if (source.get("content_state") not in {"accepted_detail", "provider_detail"}
                or not source.get("full_description") or source["quarantined"] or source["hidden"]):
            return {
                "job_id": job_id, "posting_revision": source["revision"], "status": "posting_unavailable",
                "neighbors": [], "index_version": None, "encoder_version": None, "document_count": 0,
                "cache_hits": 0, "retrieval_ms": round((perf_counter() - start) * 1000, 3),
            }
        rows = connection.execute("""
            SELECT j.job_id, p.revision, fields.title, fields.company, fields.full_description
            FROM jobs_jobs j JOIN jobs_postings p ON p.job_id=j.job_id AND p.revision=j.revision
            CROSS JOIN LATERAL json_to_record(p.data_json::json) AS fields(
                title text, company text, full_description text, content_state text)
            WHERE j.deleted_at IS NULL AND j.hidden_at IS NULL
              AND fields.content_state IN ('accepted_detail','provider_detail') AND fields.full_description <> ''
              AND NOT EXISTS (SELECT 1 FROM jobs_quarantine q WHERE q.job_id=j.job_id AND q.state='pending')
            """)
        documents, jobs = {}, {}
        for ident, revision, title, company, text in rows:
            key = f"{ident}:{revision}"
            documents[key] = text
            jobs[key] = {"job_id": ident, "posting_revision": revision, "title": title, "company": company}
    source_key = f"{job_id}:{source['revision']}"
    search = nearest(repository.database, corpus="job-descriptions-v1", documents=documents,
                     queries={source_key: source["full_description"]}, limit=limit, exclude_self=True)
    matches = search.pop("ranked").get(source_key, ())
    search.pop("elapsed_ms")
    return {
        "job_id": job_id, "posting_revision": source["revision"],
        "neighbors": [{**jobs[key], "similarity": score} for key, score in matches],
        "retrieval_ms": round((perf_counter() - start) * 1000, 3), **search,
    }
