"""Workspace-local candidate search over versioned records supplied by their owning feature."""

from __future__ import annotations

from collections import OrderedDict
from hashlib import sha256
from heapq import nsmallest
import json
from operator import mul
from threading import Lock
from time import perf_counter
from weakref import WeakKeyDictionary

from .apple_sentence_embedding import AppleSentenceEmbedding, EmbeddingUnavailable


_lock = Lock()
_workspaces = WeakKeyDictionary()
_model = None


def _context(database, corpus):
    global _model
    with _lock:
        if _model is None:
            try:
                _model = AppleSentenceEmbedding()
            except (OSError, AttributeError) as error:
                raise EmbeddingUnavailable from error
        indexes = _workspaces.setdefault(database, {})
        if corpus not in indexes:
            indexes[corpus] = _VectorCache()
        return _model, indexes[corpus]


class _VectorCache:
    """Retain vectors and source digests only. Never mix workspaces, corpora or encoder versions."""

    def __init__(self):
        self._vectors = OrderedDict()
        self._lock = Lock()

    def get(self, model, digest, text):
        key = (model.version, digest)
        with self._lock:
            if key in self._vectors:
                self._vectors.move_to_end(key)
                return self._vectors[key], True
            # A second reader of this workspace/corpus can reuse an in-flight cold encode.
            vector = model.encode(text)
            self._vectors[key] = vector
            if len(self._vectors) > 4096:
                self._vectors.popitem(last=False)
            return vector, False


def nearest(database, *, corpus, documents, queries, limit, exclude_self=False):
    """Rank the caller's exact snapshot. Incomplete embeddings cannot yield a ranked shortlist."""
    start = perf_counter()
    digests = {key: sha256(value.encode()).hexdigest() for key, value in documents.items()}
    ranked = {}
    hits = 0
    encoder_version = None
    status = "available"
    if documents and queries:
        try:
            model, cache = _context(database, corpus)
            encoder_version = model.version
            vectors = {}
            for key, digest in digests.items():
                vectors[key], hit = cache.get(model, digest, documents[key])
                hits += hit
            for key, query in queries.items():
                target, hit = cache.get(model, sha256(query.encode()).hexdigest(), query)
                hits += hit
                # Both sides have unit norm. Equal cosine values keep deterministic source ID order.
                ranked[key] = nsmallest(limit, (
                    (ident, min(1.0, max(-1.0, sum(map(mul, target, vector)))))
                    for ident, vector in vectors.items() if not exclude_self or key != ident
                ), key=lambda row: (-row[1], row[0]))
        except EmbeddingUnavailable:
            status = "model_unavailable" if encoder_version is None else "index_incomplete"
            ranked = {}
    version_input = [corpus, encoder_version, sorted(digests.items())]
    index_version = sha256(json.dumps(version_input, separators=(",", ":"), ensure_ascii=False).encode()).hexdigest()
    return {
        "status": status, "ranked": ranked, "encoder_version": encoder_version, "index_version": index_version,
        "document_count": len(documents), "cache_hits": hits, "elapsed_ms": round((perf_counter() - start) * 1000, 3),
    }
