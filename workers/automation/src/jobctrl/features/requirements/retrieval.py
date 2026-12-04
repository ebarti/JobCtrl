"""Candidate inventory for source-bound catalog adjudication."""

from jobctrl.semantic.retrieval import nearest


def catalog_candidates(database, *, catalog_revision, documents, queries, limit=8):
    result = nearest(database, corpus="requirement-catalog-v1", documents=documents, queries=queries, limit=limit)
    ranked = result.pop("ranked")
    full = result["status"] != "available"
    candidates = {
        key: sorted(documents) if full else [ident for ident, _ in ranked.get(key, ())]
        for key in queries
    }
    return {
        **result, "catalog_revision": catalog_revision, "mode": "full_catalog" if full else "semantic",
        "candidates": candidates, "candidate_count": sum(map(len, candidates.values())),
    }
