"""Jobs' PostgreSQL adapter: one canonical writer for all intake paths."""

from __future__ import annotations

from contextlib import nullcontext
from datetime import datetime, timedelta, timezone
import json
from uuid import uuid4

from jobctrl.app.errors import AppError, ConflictError, NotFoundError
from jobctrl.features.jobs.domain.ashby import VerifiedAshbyPost
from jobctrl.features.jobs.domain.greenhouse import GreenhousePost, VerifiedGreenhousePost
from jobctrl.features.jobs.domain.openings import VerifiedOpening, is_verified_employer_posting, opening_key, opening_locator
from jobctrl.features.jobs.domain.postings import canonical_posting, digest, identity_keys, legacy_url_key, normalize_url, utc_now


EXTERNAL_POSTING_FIELD_LIMIT = 256
EXTERNAL_POSTING_SEARCH_FIELDS = ("title", "company", "location", "source_id")
_PENDING_QUARANTINE = "EXISTS(SELECT 1 FROM jobs_quarantine q WHERE q.job_id=j.job_id AND q.state='pending')"
_CONTENT_AUTHORITY = {"listing_only": 0, "provider_detail": 1, "accepted_detail": 2}


class PostgresJobsRepository:
    def __init__(self, database, events, *, greenhouse_sources: bool = False, ashby_sources: bool = False, verified_vacancies: bool = False):
        self.database, self.events = database, events
        self.greenhouse_sources = greenhouse_sources
        self.ashby_sources = ashby_sources
        self.verified_vacancies = verified_vacancies
        self.deletion_ports = []
        self.post_commit_deletion_ports = []

    def register_deletion_port(self, callback):
        if callback not in self.deletion_ports:
            self.deletion_ports.append(callback)

    def register_post_commit_deletion_port(self, callback, feature=None):
        registered = (callback, feature)
        if registered not in self.post_commit_deletion_ports:
            self.post_commit_deletion_ports.append(registered)

    def _vacancy_fields(self):
        if not self.verified_vacancies:
            return "j.job_id AS vacancy_id, false AS vacancy_source_conflict"
        owner = "coalesce((SELECT m.vacancy_id FROM jobs_vacancy_members m WHERE m.job_id=j.job_id),j.job_id)"
        return (f"{owner} AS vacancy_id, EXISTS(SELECT 1 FROM jobs_vacancy_conflicts c WHERE "
                f"c.vacancy_id={owner} AND c.resolved_at IS NULL) AS vacancy_source_conflict")

    def _snapshot(self, conn, job_id, *, include_deleted=False):
        row = conn.execute(
            f"SELECT j.*,p.data_json,{self._vacancy_fields()},EXISTS(SELECT 1 FROM jobs_quarantine q WHERE q.job_id=j.job_id AND q.state='pending') AS quarantined FROM jobs_jobs j JOIN jobs_postings p "
            "ON p.job_id=j.job_id AND p.revision=j.revision WHERE j.job_id=?",
            (job_id,),
        ).fetchone()
        if row is None or row["deleted_at"] is not None and not include_deleted:
            raise NotFoundError("The saved job does not exist.")
        return {
            **json.loads(row["data_json"]),
            "job_id": row["job_id"], "vacancy_id": row["vacancy_id"], "vacancy_source_conflict": bool(row["vacancy_source_conflict"]),
            "revision": row["revision"],
            "source_revision": row["revision"],
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
            "hidden": row["hidden_at"] is not None,
            "deleted": row["deleted_at"] is not None,
            "state_revision": row["state_revision"],
            "quarantined": bool(row["quarantined"]),
        }

    def snapshot(self, job_id, *, connection=None, include_deleted=False):
        with nullcontext(connection) if connection is not None else self.database.connect() as conn:
            return self._snapshot(conn, job_id, include_deleted=include_deleted)

    def posting_text_at_revision(self, job_id, revision, connection):
        row = connection.execute(
            "SELECT p.data_json FROM jobs_postings p JOIN jobs_jobs j USING(job_id) "
            "WHERE p.job_id=? AND p.revision=? AND j.deleted_at IS NULL", (job_id, revision),
        ).fetchone()
        if row is None:
            return None
        posting = json.loads(row["data_json"])
        return posting.get("text") or posting.get("description")

    def posting_revisions(self, identities, *, connection):
        if not identities:
            return {}
        if len(identities) > 1000:
            raise AppError("invalid_job_batch", "Read at most 1,000 posting revisions per batch.")
        values = ",".join("(?,?)" for _ in identities)
        rows = connection.execute(
            "SELECT p.job_id,p.revision,p.data_json,j.deleted_at FROM jobs_postings p "
            "JOIN jobs_jobs j USING(job_id) WHERE (p.job_id,p.revision) IN (" + values + ")",
            [value for identity in identities for value in identity],
        )
        return {(row["job_id"], row["revision"]): {
            **json.loads(row["data_json"]), "job_id": row["job_id"], "revision": row["revision"],
            "source_revision": row["revision"], "deleted": row["deleted_at"] is not None,
        } for row in rows}

    def snapshots(self, job_ids, *, connection=None, include_deleted=False):
        ids = list(dict.fromkeys(job_ids))
        if len(ids) > 1000 or not all(isinstance(job_id, str) for job_id in ids):
            raise AppError("invalid_job_batch", "Read at most 1,000 saved jobs per batch.")
        if not ids:
            return {}
        with nullcontext(connection) if connection is not None else self.database.connect() as conn:
            rows = conn.execute(
                f"SELECT j.*,p.data_json,{self._vacancy_fields()},EXISTS(SELECT 1 FROM jobs_quarantine q WHERE q.job_id=j.job_id AND q.state='pending') AS quarantined "
                "FROM jobs_jobs j JOIN jobs_postings p ON p.job_id=j.job_id AND p.revision=j.revision "
                "WHERE j.job_id IN ("
                + ",".join("?" for _ in ids)
                + ")"
                + ("" if include_deleted else " AND j.deleted_at IS NULL"),
                ids,
            ).fetchall()
            mapped = {
                row["job_id"]: {
                    **json.loads(row["data_json"]),
                    "job_id": row["job_id"], "vacancy_id": row["vacancy_id"], "vacancy_source_conflict": bool(row["vacancy_source_conflict"]),
                    "revision": row["revision"],
                    "source_revision": row["revision"],
                    "created_at": row["created_at"],
                    "updated_at": row["updated_at"],
                    "hidden": row["hidden_at"] is not None,
                    "deleted": row["deleted_at"] is not None,
                    "state_revision": row["state_revision"],
                    "quarantined": bool(row["quarantined"]),
                }
                for row in rows
            }
            return {job_id: mapped[job_id] for job_id in ids if job_id in mapped}

    def assert_current(self, job_id, revision, source_hash=None, *, connection=None):
        snapshot = self.snapshot(job_id, connection=connection)
        if snapshot["revision"] != revision or source_hash is not None and snapshot["source_hash"] != source_hash:
            raise ConflictError(
                "The posting changed while this action was running.",
                job_id=job_id,
                expected_revision=revision,
                current_revision=snapshot["revision"],
            )
        return snapshot

    def resolve_url(self, url, *, connection=None):
        with nullcontext(connection) if connection is not None else self.database.connect() as conn:
            return self._resolved_listing(conn, {"url": url})

    def possibly_known_listings(self, postings):
        # This is an indexed prefilter at the Discovery new-job cap. A positive
        # only admits an exact source check; it never claims ownership.
        by_key, possible = {}, set()
        for index, posting in enumerate(postings):
            try:
                keys = [*identity_keys(posting, native=True), legacy_url_key(posting["url"])]
            except (TypeError, ValueError):
                continue
            if native := posting.get("source_native_id"):
                keys.append("native:" + digest([posting.get("source_id"), native]))
            if opening_locator(posting["url"]) or opening_locator(posting.get("application_url") or ""):
                possible.add(index)
            for key in keys:
                by_key.setdefault(key, []).append(index)
        if by_key:
            with self.database.connect() as conn:
                for (key,) in conn.execute("SELECT identity_key FROM jobs_identity_keys WHERE identity_key=ANY(?::text[])",
                                           (list(by_key),)):
                    possible.update(by_key[key])
        return possible

    def resolve_posting(self, data, *, connection=None, verified_opening=None):
        posting = canonical_posting(data)
        with nullcontext(connection) if connection is not None else self.database.connect() as conn:
            return self._resolved_listing(conn, posting, verified_opening, native=True)

    def _resolved_listing(self, conn, posting, verified_opening=None, *, native=False):
        job_id = self._listing_owner(conn, posting, native=native)
        alias = self._opening_owner(conn, verified_opening)
        if job_id and alias:
            self._assert_compatible(conn, job_id, verified_opening)
        return self._snapshot(conn, job_id or alias, include_deleted=True) if job_id or alias else None

    def _listing_owner(self, conn, posting, *, native=False):
        keys = identity_keys(posting, native=native)
        owners = {row[0] for key in keys for row in conn.execute(
            "SELECT job_id FROM jobs_identity_keys WHERE identity_key=?", (key,))}
        # Predecessors wrote aliases for asserted canonical tags and content-only
        # matches, even recording observations for those matches. Only the original
        # primary listing establishes legacy ownership without fresh employer proof.
        url = posting["url"]
        candidates = conn.execute(
            "SELECT k.job_id,p.data_json FROM jobs_identity_keys k JOIN jobs_postings p USING(job_id) "
            "WHERE k.identity_key=? AND p.revision=1", (legacy_url_key(url),))
        owners.update(job_id for job_id, data in candidates if normalize_url(json.loads(data)["url"]) == normalize_url(url))
        if len(keys) > 1:
            legacy_native = "native:" + digest([posting["source_id"], posting["source_native_id"]])
            for job_id, data in conn.execute(
                "SELECT k.job_id,p.data_json FROM jobs_identity_keys k JOIN jobs_postings p USING(job_id) "
                "WHERE k.identity_key=? AND p.revision=1", (legacy_native,),
            ):
                if keys[1] in identity_keys(json.loads(data), native=True):
                    owners.add(job_id)
        if len(owners) > 1:
            raise ConflictError("Posting identity points to different saved jobs; review the source identity.")
        return next(iter(owners), None)

    def verified_sighting(self, posting, locator):
        """Reuse only an earlier provider receipt for this exact listing and destination."""
        if not posting.get("source_native_id") or not self.verified_vacancies:
            return None
        with self.database.connect() as conn:
            table = "jobs_greenhouse_sources" if isinstance(locator, GreenhousePost) else "jobs_ashby_sources"
            proof = conn.execute(
                f"SELECT s.* FROM jobs_observations o JOIN jobs_observation_postings p USING(observation_id) JOIN {table} s "
                "ON s.job_id=o.job_id AND s.record_url=p.verified_record_url "
                "WHERE o.source_id=? AND o.source_native_id=? AND o.observed_url=? AND p.verified_record_url=? "
                "AND o.run_id IS NOT NULL ORDER BY o.insertion_order DESC LIMIT 1",
                (posting.get("source_id"), posting["source_native_id"], posting["url"], locator.record_url),
            ).fetchone()
            if proof is None:
                return None
            if isinstance(locator, GreenhousePost):
                return VerifiedGreenhousePost(locator, proof["internal_job_id"], proof["requisition_id"], proof["observed_at"])
            return VerifiedAshbyPost(locator, proof["evidence_hash"], proof["observed_at"])

    def _opening_owner(self, conn, source):
        if source is None:
            return None
        row = conn.execute(
            "SELECT vacancy_id FROM jobs_vacancy_aliases WHERE provider=? AND board=? AND opening_id=?",
            opening_key(source),
        ).fetchone()
        return row[0] if row else None

    def _assert_compatible(self, conn, job_id, source):
        provider, board, opening_id = opening_key(source)
        incompatible = conn.execute(
            "SELECT 1 FROM jobs_greenhouse_sources WHERE job_id=? AND "
            "(?<>'greenhouse' OR board<>? OR internal_job_id::text<>?) UNION ALL "
            "SELECT 1 FROM jobs_ashby_sources WHERE job_id=? AND (?<>'ashby' OR board<>? OR post_id::text<>?)",
            (job_id, provider, board, opening_id, job_id, provider, board, opening_id),
        ).fetchone()
        if incompatible:
            raise AppError("employer_posting_identity_conflict",
                           "The verified employer opening conflicts with another verified source for this job.", 409)

    def _bind_opening(self, conn, job_id, posting_revision, source):
        self._assert_compatible(conn, job_id, source)
        owner = self._opening_owner(conn, source)
        if owner is None:
            owner = job_id
            conn.execute("INSERT INTO jobs_vacancy_aliases VALUES(?,?,?,?)", (*opening_key(source), owner))
        conn.execute("INSERT INTO jobs_vacancy_members VALUES(?,?) ON CONFLICT(job_id) DO NOTHING", (job_id, owner))
        if isinstance(source, VerifiedGreenhousePost):
            self._save_greenhouse_post(conn, job_id, posting_revision, source)
        else:
            self._save_ashby_post(conn, job_id, posting_revision, source)
        return owner

    def _save_greenhouse_post(self, conn, job_id, posting_revision, source: VerifiedGreenhousePost):
        locator = source.locator
        conflict = conn.execute(
            "SELECT 1 FROM jobs_greenhouse_sources WHERE internal_job_id<>? AND (job_id=? OR (board=? AND post_id=?))",
            (source.internal_job_id, job_id, locator.board, locator.post_id),
        ).fetchone()
        if conflict:
            raise AppError("employer_posting_identity_conflict",
                           "This Greenhouse record identifies a different vacancy from the verified source already saved.", 409)
        inserted = conn.execute(
            """INSERT INTO jobs_greenhouse_sources
               (job_id,posting_revision,board,post_id,internal_job_id,requisition_id,url,record_url,observed_at)
               VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(job_id,board,post_id) DO NOTHING RETURNING post_id""",
            (job_id, posting_revision, locator.board, locator.post_id, source.internal_job_id,
             source.requisition_id, locator.url, locator.record_url, source.observed_at),
        ).fetchone()
        if inserted:
            self.events.append(conn, "JobEmployerPostingVerified", {"jobId": job_id, "postingRevision": posting_revision},
                               feature="jobs", aggregate_id=job_id)

    def attach_verified_post(self, job_id, expected_revision, source: VerifiedOpening):
        with self.database.transaction() as conn:
            current = self.assert_current(job_id, expected_revision, connection=conn)
            current_locator = opening_locator(current["url"]) or opening_locator(current["application_url"])
            if current_locator and current_locator.record_url != source.locator.record_url:
                # A different Greenhouse posting can be a location variant only if
                # its own official internal ID has already established that identity.
                prior = conn.execute("SELECT 1 FROM jobs_greenhouse_sources WHERE job_id=? AND record_url=?",
                                     (job_id, current_locator.record_url)).fetchone()
                if not prior:
                    raise AppError("employer_posting_identity_conflict",
                                   "The opening differs from the specific employer posting already saved.", 409)
            owner = self._bind_opening(conn, job_id, expected_revision, source)
            if owner != job_id:
                head = self._snapshot(conn, owner, include_deleted=True)
                if (head["full_description"] and current["full_description"]
                        and head["full_description"] != current["full_description"]
                        and not self._verified_direct_record(conn, head)):
                    # Preserve the accepted bytes for both pre-existing Jobs. A
                    # confirmed link proves identity but cannot choose between texts.
                    observation = conn.execute(
                        "SELECT observation_id FROM jobs_observations WHERE job_id=? AND posting_revision=? "
                        "AND observed_url=? ORDER BY insertion_order LIMIT 1", (job_id, expected_revision, current["url"]),
                    ).fetchone()
                    if observation:
                        retained = conn.execute("SELECT data_json FROM jobs_postings WHERE job_id=? AND revision=?",
                                                (job_id, expected_revision)).fetchone()
                        conn.execute("INSERT INTO jobs_observation_postings VALUES(?,?,'accepted',NULL,false) ON CONFLICT DO NOTHING",
                                     (observation[0], retained[0]))
                        conn.execute("INSERT INTO jobs_vacancy_conflicts VALUES(?,?,NULL) ON CONFLICT DO NOTHING",
                                     (observation[0], owner))
            return self.employer_postings(job_id, connection=conn)

    def _save_ashby_post(self, conn, job_id, expected_revision, source):
        locator = source.locator
        inserted = conn.execute(
            """INSERT INTO jobs_ashby_sources
               (job_id,posting_revision,board,post_id,url,record_url,application_url,evidence_hash,observed_at)
               VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(job_id,board,post_id) DO NOTHING RETURNING post_id""",
            (job_id, expected_revision, locator.board, locator.post_id, locator.url, locator.record_url,
             locator.application_url, source.evidence_hash, source.observed_at),
        ).fetchone()
        if inserted:
            self.events.append(conn, "JobEmployerPostingVerified", {"jobId": job_id, "postingRevision": expected_revision},
                               feature="jobs", aggregate_id=job_id)
    def employer_postings(self, job_id, *, connection=None):
        with nullcontext(connection) if connection is not None else self.database.connect() as conn:
            current = self._snapshot(conn, job_id)
            conflicts = []
            if current["vacancy_source_conflict"]:
                conflicts = [dict(row) for row in conn.execute(
                    "SELECT o.observation_id,o.observed_url,o.observed_at, p.data_json::jsonb->>'url' AS accepted_url "
                    "FROM jobs_vacancy_conflicts c JOIN jobs_observations o USING(observation_id) "
                    "JOIN jobs_jobs j ON j.job_id=c.vacancy_id JOIN jobs_postings p ON p.job_id=j.job_id AND p.revision=j.revision "
                    "WHERE c.vacancy_id=? AND c.resolved_at IS NULL ORDER BY o.insertion_order", (current["vacancy_id"],))]
            sources, peer_queries = [], []
            if self.greenhouse_sources:
                sources.extend(dict(row) for row in conn.execute(
                    """SELECT 'greenhouse' AS provider,posting_revision,board,post_id::text,internal_job_id::text,
                              requisition_id,url,record_url,observed_at
                       FROM jobs_greenhouse_sources WHERE job_id=? ORDER BY observed_at,board,post_id""", (job_id,),
                ))
                peer_queries.append("""SELECT related.job_id FROM jobs_greenhouse_sources own
                    JOIN jobs_greenhouse_sources related ON related.board=own.board AND related.internal_job_id=own.internal_job_id WHERE own.job_id=?""")
            if self.ashby_sources:
                sources.extend(dict(row) for row in conn.execute(
                    """SELECT 'ashby' AS provider,posting_revision,board,post_id::text,url,record_url,
                              application_url,evidence_hash,observed_at FROM jobs_ashby_sources WHERE job_id=?""", (job_id,),
                ))
                peer_queries.append("""SELECT related.job_id FROM jobs_ashby_sources own
                    JOIN jobs_ashby_sources related ON related.board=own.board AND related.post_id=own.post_id WHERE own.job_id=?""")
            if self.verified_vacancies:
                peer_queries = ["SELECT peer.job_id FROM jobs_vacancy_members own JOIN jobs_vacancy_members peer "
                                "USING(vacancy_id) WHERE own.job_id=?"]
            if not peer_queries:
                return {"sources": [], "related_jobs": []}
            related_jobs = [dict(row) for row in conn.execute(
                f"""SELECT j.job_id,p.data_json::jsonb->>'title' AS title,p.data_json::jsonb->>'company' AS company,
                           p.data_json::jsonb->>'location' AS location
                   FROM jobs_jobs j
                   JOIN jobs_postings p ON p.job_id=j.job_id AND p.revision=j.revision
                   WHERE j.deleted_at IS NULL AND j.job_id<>? AND j.job_id IN ({' UNION '.join(peer_queries)})
                   ORDER BY title,company,j.job_id""", (job_id,) * (len(peer_queries) + 1),
            )]
        return {"sources": sources, "related_jobs": related_jobs, **({"source_conflicts": conflicts} if conflicts else {})}

    def capture_receipt(self, receipt_key, *, expected_fingerprint=None, connection=None):
        with nullcontext(connection) if connection is not None else self.database.connect() as conn:
            row = conn.execute(
                "SELECT job_id,posting_revision,receipt_fingerprint,observation_id,provenance_json FROM jobs_observations WHERE receipt_key=?",
                (receipt_key,),
            ).fetchone()
            if not row:
                return None
            if expected_fingerprint is not None and row["receipt_fingerprint"] != expected_fingerprint:
                raise ConflictError("This capture receipt belongs to different input.")
            current = self._snapshot(conn, row["job_id"], include_deleted=True)
            posting = conn.execute(
                "SELECT data_json FROM jobs_postings WHERE job_id=? AND revision=?",
                (row["job_id"], row["posting_revision"]),
            ).fetchone()
            if not posting:
                raise ConflictError("The capture receipt is missing its immutable posting revision.")
            return {
                **current,
                **json.loads(posting[0]),
                "revision": row["posting_revision"],
                "source_revision": row["posting_revision"],
                "observation_id": row["observation_id"],
                "capture_provenance": json.loads(row["provenance_json"]),
            }

    def _verified_direct_record(self, conn, posting):
        row = conn.execute(
            "SELECT p.verified_record_url FROM jobs_verified_employer_heads h JOIN jobs_observation_postings p USING(observation_id) "
            "WHERE h.job_id=? AND h.revision=?", (posting["job_id"], posting["revision"]),
        ).fetchone()
        return row[0] if row else None

    def _accept_source(self, conn, job_id, previous, incoming, *, direct_record, timestamp, existing_only, discovery, edited):
        # Both a historical member and its representative use the identical
        # precedence rule. URL, source rank, capture time and immutable bytes are
        # structural evidence; equal-rank differences require human review.
        stale = previous and datetime.fromisoformat(incoming["observed_at"]) < datetime.fromisoformat(previous["observed_at"])
        complete = incoming["content_state"] != "listing_only"
        previous_complete = previous and previous["content_state"] != "listing_only"
        prior_record = previous and self._verified_direct_record(conn, previous)
        same_employer_record = direct_record and direct_record == prior_record
        different_listing = previous and normalize_url(previous["url"]) != normalize_url(incoming["url"])
        different_source = different_listing and not same_employer_record
        same_text = previous_complete and incoming["full_description"] == previous["full_description"]
        employer_precedence = direct_record and complete and (not prior_record or same_employer_record)
        conflict = bool(different_source and not edited and not stale and complete and previous_complete and not same_text
                        and bool(direct_record) == bool(prior_record))
        retain = previous and (
            stale or existing_only and not employer_precedence or
            prior_record and not direct_record and not edited or
            different_listing and same_text and not edited or
            different_source and previous_complete and not employer_precedence and not edited or
            discovery and _CONTENT_AUTHORITY[previous["content_state"]] > _CONTENT_AUTHORITY[incoming["content_state"]] or
            previous["description"] and not incoming["description"]
        )
        accepted = previous if retain else incoming
        changed = previous is None or previous["source_hash"] != accepted["source_hash"]
        revision = (previous["revision"] if previous else 0) + int(changed)
        if changed:
            conn.execute("INSERT INTO jobs_postings VALUES(?,?,?,?,?,?)",
                         (job_id, revision, accepted["source_id"], accepted["source_hash"], accepted["observed_at"],
                          json.dumps(accepted, ensure_ascii=False)))
            conn.execute("UPDATE jobs_jobs SET revision=?,updated_at=? WHERE job_id=?", (revision, timestamp, job_id))
            conn.execute("UPDATE jobs_quarantine SET state='superseded',reviewed_at=? WHERE job_id=? AND state='pending' AND expected_revision<?",
                         (timestamp, job_id, revision))
        employer_head = bool(direct_record and complete and not stale and incoming["full_description"] == accepted["full_description"])
        return revision, changed, conflict, employer_head

    def _observed_direct_owner(self, conn, source):
        # Predecessors may have saved the other public Greenhouse hostname, with a
        # tracking query; an asserted canonical tag never proves that direct visit.
        locators = source.locator.public_urls if isinstance(source, VerifiedGreenhousePost) else (
            source.locator.record_url, source.locator.application_url)
        owners = set()
        for locator in locators:
            owners.update(row[0] for row in conn.execute(
                "SELECT job_id FROM jobs_identity_keys WHERE identity_key=?", (identity_keys({"url": locator})[0],)))
            key = "url:" + locator
            candidates = conn.execute(
                "SELECT k.job_id,p.data_json FROM jobs_identity_keys k JOIN jobs_postings p USING(job_id) "
                "WHERE p.revision=1 AND (k.identity_key=? OR k.identity_key LIKE ? ESCAPE '!')",
                (key, key.replace("_", "!_") + "?%"),
            )
            owners.update(job_id for job_id, data in candidates if (actual := opening_locator(json.loads(data)["url"]))
                          and actual.record_url == source.locator.record_url)
        if len(owners) > 1:
            raise ConflictError("Several historical jobs claimed the employer posting. Verify the intended source.")
        return next(iter(owners), None)

    def capture(
        self,
        data,
        *,
        expected_revision=None,
        job_id=None,
        receipt_key=None,
        receipt_fingerprint=None,
        guard=None,
        on_accepted=None,
        connection=None,
        discovery_observation=False,
        existing_only=False,
        verified_opening: VerifiedOpening | None = None,
        resolve_source_conflict=False,
        authored_update=False,
    ):
        incoming = canonical_posting(data)
        receipt_fingerprint = receipt_fingerprint or digest(data)
        keys = identity_keys(incoming, native=discovery_observation)
        timestamp = utc_now()
        with nullcontext(connection) if connection is not None else self.database.transaction() as conn:
            if guard:
                guard(conn)
            if receipt_key:
                receipt = self.capture_receipt(receipt_key, expected_fingerprint=receipt_fingerprint, connection=conn)
                if receipt:
                    return receipt
            listing_owner = self._listing_owner(conn, incoming, native=discovery_observation)
            if job_id and listing_owner and listing_owner != job_id:
                raise ConflictError("The capture URL belongs to a different saved job.")
            alias_owner = self._opening_owner(conn, verified_opening)
            if verified_opening and not listing_owner and not alias_owner:
                listing_owner = self._observed_direct_owner(conn, verified_opening)
            existing_id = job_id or listing_owner or alias_owner
            if verified_opening and existing_id:
                self._assert_compatible(conn, existing_id, verified_opening)
            previous = self._snapshot(conn, existing_id, include_deleted=True) if existing_id else None
            if existing_only and previous is None:
                return None
            if previous and expected_revision is not None and previous["revision"] != expected_revision:
                raise ConflictError(
                    "The posting changed before the capture was saved.", current_revision=previous["revision"]
                )
            if job_id and previous is None:
                raise NotFoundError("The job to refresh does not exist.")
            if previous and previous["deleted"]:
                # Discovery cannot restore an operator-deleted job implicitly.
                return previous
            job_id = existing_id or str(uuid4())
            if not previous:
                conn.execute(
                    "INSERT INTO jobs_jobs(job_id,created_at,updated_at) VALUES(?,?,?)", (job_id, timestamp, timestamp)
                )
            direct_record = (verified_opening.locator.record_url
                             if is_verified_employer_posting(incoming, verified_opening) else None)
            revision, changed, conflict, employer_head = self._accept_source(
                conn, job_id, previous, incoming, direct_record=direct_record, timestamp=timestamp,
                existing_only=existing_only, discovery=discovery_observation, edited=authored_update,
            )
            for key in keys:
                conn.execute("INSERT INTO jobs_identity_keys VALUES(?,?,?) ON CONFLICT(identity_key) DO NOTHING",
                             (key, job_id, timestamp))
            vacancy_id = self._bind_opening(conn, job_id, revision, verified_opening) if verified_opening else (
                previous["vacancy_id"] if previous else job_id)
            observation_id = str(uuid4())
            conn.execute(
                "INSERT INTO jobs_observations(observation_id,job_id,source_id,source_native_id,observed_url,observed_at,"
                "run_id,receipt_key,provenance_json,posting_revision,receipt_fingerprint) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                (
                    observation_id,
                    job_id,
                    incoming["source_id"],
                    incoming["source_native_id"],
                    incoming["url"],
                    incoming["observed_at"],
                    data.get("run_id") if discovery_observation else None,
                    receipt_key,
                    json.dumps(incoming["provenance"], ensure_ascii=False),
                    revision,
                    receipt_fingerprint if receipt_key else None,
                ),
            )
            if employer_head:
                conn.execute("INSERT INTO jobs_verified_employer_heads VALUES(?,?,?) ON CONFLICT DO NOTHING",
                             (job_id, revision, observation_id))
            if vacancy_id != job_id:
                head = self._snapshot(conn, vacancy_id, include_deleted=True)
                if not head["deleted"]:
                    shared_revision, shared_changed, conflict, employer_head = self._accept_source(
                        conn, vacancy_id, head, incoming, direct_record=direct_record, timestamp=timestamp,
                        existing_only=True, discovery=discovery_observation, edited=False,
                    )
                    if employer_head:
                        conn.execute("INSERT INTO jobs_verified_employer_heads VALUES(?,?,?) ON CONFLICT DO NOTHING",
                                     (vacancy_id, shared_revision, observation_id))
                    if shared_changed:
                        self.events.append(conn, "JobSourceObserved", {
                            "jobId": vacancy_id, "revision": shared_revision, "observationId": observation_id,
                            "sourceJobId": job_id, "sourceId": incoming["source_id"], "postingChanged": True,
                        }, feature="jobs", aggregate_id=vacancy_id)
            disposition = "conflicting_source" if conflict else "accepted" if changed else "observed"
            conn.execute("INSERT INTO jobs_observation_postings VALUES(?,?,?,?,?)",
                         (observation_id, json.dumps(incoming, ensure_ascii=False), disposition,
                          verified_opening.locator.record_url if verified_opening else None, bool(direct_record)))
            if conflict:
                conn.execute("INSERT INTO jobs_vacancy_conflicts VALUES(?,?,NULL)", (observation_id, vacancy_id))
            elif previous and employer_head:
                # A syndicated contradiction yields to verified employer detail.
                # Two disagreeing official posts need convergence from the
                # conflicting source itself or an explicit source resolution.
                conn.execute("UPDATE jobs_vacancy_conflicts c SET resolved_at=? FROM jobs_observation_postings p "
                             "WHERE c.observation_id=p.observation_id AND c.vacancy_id=? AND c.resolved_at IS NULL "
                             "AND (NOT p.verified_direct OR p.verified_record_url=?)", (timestamp, vacancy_id, direct_record))
            elif previous and vacancy_id == job_id and resolve_source_conflict and expected_revision == previous["revision"]:
                conn.execute("UPDATE jobs_vacancy_conflicts SET resolved_at=? WHERE vacancy_id=? AND resolved_at IS NULL",
                             (timestamp, vacancy_id))
            self.events.append(
                conn,
                "JobCaptured" if previous is None else "JobSourceObserved",
                {
                    "jobId": job_id,
                    "revision": revision,
                    "observationId": observation_id,
                    "sourceId": incoming["source_id"],
                    "postingChanged": changed,
                },
                feature="jobs",
                aggregate_id=job_id,
            )
            result = {
                **self._snapshot(conn, job_id),
                "capture_created": previous is None,
                "observation_id": observation_id,
                "capture_provenance": incoming["provenance"],
            }
            if on_accepted:
                on_accepted(conn, result)
            return result

    def list_external_postings(self, query, *, limit, offset, connection):
        return self.list({"q": query, "limit": limit, "offset": offset}, connection=connection, external_scope=True)

    def external_posting(self, job_id, *, connection):
        posting = self.snapshot(job_id, connection=connection)
        if posting["hidden"] or posting["quarantined"]:
            raise NotFoundError("The saved job does not exist.")
        return posting

    def list(self, filters=None, *, connection=None, ids_only=False, external_scope=False):
        filters = filters or {}
        clauses, values = [], []
        if not filters.get("include_deleted") and filters.get("status") not in {"deleted", "all"}:
            clauses.append("j.deleted_at IS NULL")
        elif filters.get("status") == "deleted":
            clauses.append("j.deleted_at IS NOT NULL")
        if filters.get("status") == "hidden":
            clauses.append("j.hidden_at IS NOT NULL")
        elif not filters.get("include_hidden") and filters.get("status") != "all":
            clauses.append("j.hidden_at IS NULL")
        if external_scope:
            clauses.append("NOT " + _PENDING_QUARANTINE)
        if filters.get("since"):
            since = str(filters["since"])
            if "\0" in since:
                clauses.append("FALSE")
            else:
                clauses.append("CASE WHEN pg_input_is_valid(?, 'timestamptz') THEN j.created_at::timestamptz>?::text::timestamptz END")
                values.extend((since, since))
        search = filters.get("q") or filters.get("query") or filters.get("search")
        literal = str(search).casefold() if search else None
        fields = EXTERNAL_POSTING_SEARCH_FIELDS if external_scope else ("title", "company", "location", "url", "source_id")
        search_limit = EXTERNAL_POSTING_FIELD_LIMIT if external_scope else None
        limit = max(1, min(1000, int(filters.get("limit") or 100)))
        offset = max(0, int(filters.get("offset") or 0))
        sort = {"discoveredAt": "created_at", "discovered_at": "created_at"}.get(
            filters.get("sort"), filters.get("sort")
        ) or "created_at"
        posting_sort = sort in {"title", "company", "location", "salary", "source_id", "active_state"}
        if sort in {"created_at", "updated_at", "revision"}:
            order = "j." + sort
        elif posting_sort:
            order = f"lower((p.data_json::jsonb ->> '{sort}') COLLATE \"C\")"
        else:
            raise AppError("invalid_job_sort", "Choose a supported saved-job sort field.")
        direction = str(filters.get("direction") or filters.get("sortDirection") or "desc").lower()
        if direction not in {"asc", "desc"}:
            raise AppError("invalid_job_sort", "Choose ascending or descending sorting.")
        base = " FROM jobs_jobs j JOIN jobs_postings p ON p.job_id=j.job_id AND p.revision=j.revision"
        where = " WHERE " + " AND ".join(clauses) if clauses else ""
        with nullcontext(connection) if connection is not None else self.database.connect() as conn:
            if (literal is not None or posting_sort) and (
                literal is not None and "\0" in literal
                or conn.execute(
                    "SELECT 1" + base + where + (" AND " if where else " WHERE ")
                    + "NOT pg_input_is_valid(p.data_json, 'jsonb') LIMIT 1", values,
                ).fetchone()
            ):
                # PostgreSQL jsonb cannot project an escaped zero even if that
                # character lives in an unrelated free-text field. Preserve
                # exact retained text when filtering this exceptional result set.
                candidates = conn.execute(
                    "SELECT j.job_id,j.created_at,j.updated_at,j.revision,p.data_json" + base + where, values,
                )
                job_ids, total = self._list_unqueryable_postings(
                    candidates, literal, fields, sort, posting_sort, direction, limit, offset, search_limit,
                )
            else:
                if literal is not None:
                    values_to_search = (f"(p.data_json::jsonb ->> '{field}')" for field in fields)
                    if search_limit is not None:
                        values_to_search = (f"left({value},{search_limit})" for value in values_to_search)
                    clauses.append("(" + " OR ".join(
                        f"strpos(lower({value} COLLATE \"C\"),?)>0" for value in values_to_search
                    ) + ")")
                    values.extend([literal] * len(fields))
                    where = " WHERE " + " AND ".join(clauses)
                total = conn.execute("SELECT count(*)" + base + where, values).fetchone()[0]
                rows = conn.execute(
                    "SELECT j.job_id" + base + where + " ORDER BY " + order + " " + direction
                    + (" NULLS FIRST" if direction == "asc" else " NULLS LAST")
                    + ",j.job_id LIMIT ? OFFSET ?",
                    (*values, limit, offset),
                )
                job_ids = [row[0] for row in rows]
            if ids_only:
                return {"job_ids": job_ids, "total": total, "offset": offset, "limit": limit}
            jobs = [self._snapshot(conn, job_id, include_deleted=True) for job_id in job_ids]
        return {"jobs": jobs, "total": total, "offset": offset, "limit": limit}

    @staticmethod
    def _list_unqueryable_postings(candidates, literal, fields, sort, posting_sort, direction, limit, offset, search_limit=None):
        ascii_lower = str.maketrans("ABCDEFGHIJKLMNOPQRSTUVWXYZ", "abcdefghijklmnopqrstuvwxyz")
        matches = []
        for row in candidates:
            data = json.loads(row["data_json"])
            if literal is not None and not any(literal in (data.get(field) or "")[:search_limit].translate(ascii_lower)
                                               for field in fields):
                continue
            value = data.get(sort) if posting_sort else row[sort]
            if posting_sort and value is not None:
                value = value.translate(ascii_lower)
            matches.append((row["job_id"], value))
        matches.sort(key=lambda row: row[0])
        matches.sort(key=lambda row: (row[1] is not None, row[1]), reverse=direction == "desc")
        return [row[0] for row in matches[offset:offset + limit]], len(matches)

    def history(self, job_id):
        with self.database.connect() as conn:
            self._snapshot(conn, job_id)
            snapshots = [
                {
                    **json.loads(row["data_json"]),
                    "revision": row["revision"],
                    "source_revision": row["revision"],
                    "job_id": job_id,
                }
                for row in conn.execute("SELECT * FROM jobs_postings WHERE job_id=? ORDER BY revision DESC", (job_id,))
            ]
            observations = [
                {**dict(row), "provenance": json.loads(row["provenance_json"])}
                for row in conn.execute(
                    "SELECT observation_id,job_id,source_id,source_native_id,observed_url,observed_at,run_id,receipt_key,"
                    "provenance_json,posting_revision,receipt_fingerprint FROM jobs_observations WHERE job_id=? ORDER BY observed_at DESC",
                    (job_id,)
                )
            ]
            if self.verified_vacancies:
                captures = {row[0]: (json.loads(row[1]), row[2]) for row in conn.execute(
                    "SELECT p.observation_id,p.data_json,p.disposition FROM jobs_observation_postings p "
                    "JOIN jobs_observations o USING(observation_id) WHERE o.job_id=?", (job_id,))}
                for item in observations:
                    if source := captures.get(item["observation_id"]):
                        item["posting"], item["disposition"] = source
            attempts = [
                {**dict(row), "data": json.loads(row["data_json"])}
                for row in conn.execute(
                    "SELECT attempt_id,job_id,url,started_at,finished_at,state,failure_code,data_json FROM jobs_capture_attempts "
                    "WHERE job_id=? ORDER BY started_at DESC LIMIT 100", (job_id,)
                )
            ]
            employer_postings = self.employer_postings(job_id, connection=conn)
        return {"snapshots": snapshots, "observations": observations, "attempts": attempts,
                "employer_postings": employer_postings}

    def availability(self, job_id, *, connection=None):
        with nullcontext(connection) if connection is not None else self.database.connect() as conn:
            current = self._snapshot(conn, job_id)
            observations = conn.execute(
                """SELECT o.observation_id,o.observed_at,o.observed_url,o.posting_revision,o.provenance_json,
                          p.observed_at AS posting_observed_at,p.data_json
                   FROM jobs_observations o JOIN jobs_postings p
                     ON p.job_id=o.job_id AND p.revision=o.posting_revision
                   WHERE o.job_id=? AND (o.posting_revision=? OR o.observed_url=?)
                   ORDER BY o.observed_at::timestamptz DESC,o.insertion_order DESC""",
                (job_id, current["revision"], current["url"]),
            )
            attempts = conn.execute(
                """SELECT started_at,data_json FROM jobs_capture_attempts WHERE job_id=? AND url=?
                   ORDER BY started_at::timestamptz DESC,insertion_order DESC""",
                (job_id, current["url"]),
            )
            last_attempt = next((
                {"at": at, "outcome": "failed"} for at, data in attempts
                if json.loads(data).get("operation") == "availability"
            ), None)
            last_confirmed = latest = None
            for observed in observations:
                provenance = json.loads(observed["provenance_json"])
                availability = provenance.get("availability")
                when = datetime.fromisoformat(observed["observed_at"])
                identity = (when, observed["observation_id"])
                if isinstance(availability, dict) and observed["posting_revision"] == current["revision"]:
                    if latest is None or identity > latest[0]:
                        latest = (identity, observed["observed_at"], availability)
                if observed["observed_url"] != current["url"] or last_confirmed is not None:
                    continue
                # Profile edits, listing guesses and copied observations do
                # not renew the verification time of the exact captured URL.
                reported_at = None
                if isinstance(availability, dict) and isinstance(availability.get("metadata"), dict):
                    if availability["metadata"].get("requested_url") == observed["observed_url"]:
                        timestamp = availability.get("observedAt")
                        if isinstance(timestamp, str):
                            try:
                                reported_at = datetime.fromisoformat(timestamp)
                                if reported_at.tzinfo is None:
                                    reported_at = reported_at.replace(tzinfo=timezone.utc)
                            except ValueError:
                                pass
                interpreted = (
                    "availability" not in provenance and provenance.get("authority") == "source_bound_model"
                    and isinstance(provenance.get("pageInterpretation"), dict)
                    and observed["posting_observed_at"] == observed["observed_at"]
                )
                if reported_at != when and not interpreted:
                    continue
                outcome = availability.get("state") if isinstance(availability, dict) else None
                if outcome is None:
                    outcome = json.loads(observed["data_json"]).get("active_state")
                outcome = outcome or "unknown"
                if last_attempt is None or when > datetime.fromisoformat(last_attempt["at"]):
                    last_attempt = {"at": observed["observed_at"], "outcome": outcome}
                if outcome != "unknown":
                    last_confirmed = {"at": observed["observed_at"], "state": outcome}
            return {
                "job_id": job_id,
                "revision": current["revision"],
                "active_state": current["active_state"],
                "last_confirmed": last_confirmed,
                "last_attempt": last_attempt,
                "observation_id": latest[0][1] if latest else None,
                "checked_at": latest[1] if latest else None,
                "availability": latest[2] if latest else current.get("provenance", {}).get("availability"),
            }

    def create_delete_selection(self, job_ids=None, filters=None):
        with self.database.transaction() as conn:
            if job_ids is None:
                query = {**(filters or {}), "status": "deleted", "include_hidden": True, "limit": 1000}
                jobs, offset = [], 0
                while True:
                    page = self.list({**query, "offset": offset}, connection=conn)
                    jobs.extend(page["jobs"])
                    offset += len(page["jobs"])
                    if offset >= page["total"] or not page["jobs"]:
                        break
            else:
                jobs = [self._snapshot(conn, job_id, include_deleted=True) for job_id in dict.fromkeys(job_ids)]
            if not jobs or any(not job["deleted"] for job in jobs):
                raise ConflictError("Select deleted jobs for permanent removal.")
            selection = [
                {"job_id": job["job_id"], "revision": job["revision"], "state_revision": job["state_revision"]}
                for job in jobs
            ]
            ident, created = str(uuid4()), datetime.now(timezone.utc)
            conn.execute(
                "INSERT INTO jobs_delete_selections VALUES(?,?,?,NULL,?)",
                (ident, created.isoformat(), (created + timedelta(minutes=15)).isoformat(), json.dumps(selection)),
            )
        return {
            "ok": True,
            "selectionId": ident,
            "jobIds": [job["job_id"] for job in jobs],
            "count": len(jobs),
            "jobs": [
                {
                    "job_id": job["job_id"],
                    "title": job["title"],
                    "company": job["company"],
                    "revision": job["revision"],
                    "state_revision": job["state_revision"],
                }
                for job in jobs
            ],
            "retentionNotice": "This removes the selected Jobs and their job-owned records. Requirements used only by those Jobs and their links are permanently removed. Shared requirements, Profile facts and approved wording, independently saved learning plans and cohorts, company research, source-review history, and model audit history remain.",
            "retainedIndependentData": [
                "learning_plans_and_cohorts",
                "company_research_history",
                "source_review_history",
                "model_audit_history",
            ],
            "expiresAt": (created + timedelta(minutes=15)).isoformat(),
        }

    def hide_search_mismatch(self, job_id, search, revision, source_hash, conn):
        posting = self.assert_current(job_id, revision, source_hash, connection=conn)
        if posting["vacancy_id"] != job_id or posting["state_revision"] != 1 or posting["hidden"] or posting["deleted"]:
            return False
        # A manual/imported observation, another acquisition or another vacancy member
        # independently owns this saved job. Only this Search's untouched capture may be hidden.
        if conn.execute("SELECT 1 FROM jobs_observations WHERE job_id=? AND (run_id IS DISTINCT FROM ? OR source_id<>?) "
                        "UNION ALL SELECT 1 FROM jobs_vacancy_members WHERE vacancy_id=? AND job_id<>? "
                        "UNION ALL SELECT 1 FROM jobs_reviews WHERE job_id=? LIMIT 1",
                        (job_id, search, posting["source_id"], job_id, job_id, job_id)).fetchone():
            return False
        at = utc_now()
        changed = conn.execute("UPDATE jobs_jobs SET hidden_at=?,updated_at=?,state_revision=state_revision+1 "
                               "WHERE job_id=? AND revision=? AND state_revision=1 AND hidden_at IS NULL AND deleted_at IS NULL",
                               (at, at, job_id, revision)).rowcount
        if changed:
            # Visibility commands increment state_revision, even a repeated manual Hide.
            # Only this exact system-owned state may be restored by a subsequent search.
            receipt = {"job_id": job_id, "search": search, "state_revision": posting["state_revision"] + 1}
            conn.execute("INSERT INTO jobs_operations VALUES(?,'search_role_hide',?,?,?)",
                         (f"search-role-hide:{job_id}", source_hash, json.dumps(receipt), at))
            self.events.append(conn, "JobUpdated", {"jobId": job_id, "action": "hide", "reason": "off_target_role",
                                                    "searchId": search}, feature="jobs", aggregate_id=job_id)
        return bool(changed)

    @staticmethod
    def _search_hide_receipt(conn, job_id, state_revision):
        # The initial receipt predates revision-specific keys. A delete or
        # restore can carry its authority forward, but a manual Hide never can.
        root = f"search-role-hide:{job_id}"
        return conn.execute(
            "SELECT input_fingerprint,result_json FROM jobs_operations "
            "WHERE kind='search_role_hide' AND operation_id IN (?,?) "
            "AND result_json::jsonb->>'job_id'=? AND result_json::jsonb->>'state_revision'=? "
            "AND NOT EXISTS (SELECT 1 FROM jobs_reviews WHERE job_id=?)",
            (root, f"{root}:{state_revision}", job_id, str(state_revision), job_id),
        ).fetchone()

    def restore_search_match(self, job_id, search, revision, source_hash, conn):
        posting = self.assert_current(job_id, revision, source_hash, connection=conn)
        if not posting["hidden"] or not self._search_hide_receipt(conn, job_id, posting["state_revision"]):
            return False
        changed = conn.execute("UPDATE jobs_jobs SET hidden_at=NULL,updated_at=?,state_revision=state_revision+1 "
                               "WHERE job_id=? AND revision=? AND state_revision=? AND hidden_at IS NOT NULL AND deleted_at IS NULL",
                               (utc_now(), job_id, revision, posting["state_revision"])).rowcount
        if changed:
            self.events.append(conn, "JobUpdated", {"jobId": job_id, "action": "unhide", "reason": "matched_search_role",
                                                    "searchId": search}, feature="jobs", aggregate_id=job_id)
        return bool(changed)

    def set_visibility(
        self,
        job_ids,
        action,
        *,
        expected_revision=None,
        expected_state_revision=None,
        expected_revisions=None,
        expected_state_revisions=None,
        selection_id=None,
    ):
        if action not in {"hide", "unhide", "delete", "restore", "permanent-delete"}:
            raise AppError("invalid_job_action", "Unknown job action.")
        changed = []
        replayed = False
        with self.database.transaction() as conn:
            if action == "permanent-delete":
                if not selection_id:
                    raise AppError(
                        "reviewed_selection_required",
                        "Review the exact permanent-delete selection before confirming.",
                        409,
                    )
                selected = conn.execute(
                    "SELECT * FROM jobs_delete_selections WHERE selection_id=?", (selection_id,)
                ).fetchone()
                if not selected:
                    raise ConflictError("The reviewed deletion selection does not exist.")
                saved = json.loads(selected["selection_json"])
                selected_ids = {job["job_id"] for job in saved}
                if job_ids and set(job_ids) != selected_ids:
                    raise ConflictError("The confirmed deletion does not match the reviewed selection.")
                replayed = selected["consumed_at"] is not None
                if not replayed and datetime.fromisoformat(selected["expires_at"]) <= datetime.now(timezone.utc):
                    raise ConflictError("The reviewed deletion selection expired.")
                job_ids = [] if replayed else [job["job_id"] for job in saved]
                if replayed:
                    changed = [job["job_id"] for job in saved]
                for job in saved if not replayed else []:
                    current = self._snapshot(conn, job["job_id"], include_deleted=True)
                    if (
                        current["revision"] != job["revision"]
                        or current["state_revision"] != job["state_revision"]
                        or not current["deleted"]
                    ):
                        raise ConflictError("A reviewed job changed; review the deletion selection again.")
            for job_id in dict.fromkeys(job_ids):
                current = self._snapshot(conn, job_id, include_deleted=True)
                if expected_revision is not None and current["revision"] != expected_revision:
                    raise ConflictError()
                if expected_state_revision is not None and current["state_revision"] != expected_state_revision:
                    raise ConflictError()
                if expected_revisions is not None and (
                    job_id not in expected_revisions or expected_revisions[job_id] != current["revision"]
                ):
                    raise ConflictError("A selected posting changed.", job_id=job_id)
                if expected_state_revisions is not None and (
                    job_id not in expected_state_revisions
                    or expected_state_revisions[job_id] != current["state_revision"]
                ):
                    raise ConflictError("A selected job's visibility changed.", job_id=job_id)
                if action == "permanent-delete":
                    if not current["deleted"]:
                        raise ConflictError("Move the job to deleted items before permanently deleting it.")
                    for callback in self.deletion_ports:
                        try:
                            callback(job_id, connection=conn)
                        except AppError:
                            raise
                        except Exception as error:
                            code = getattr(error, "code", None)
                            if (
                                getattr(error, "conflict", False) is True
                                and isinstance(code, str)
                                and 0 < len(code) <= 160
                                and all(
                                    character.islower() or character.isdigit() or character == "_" for character in code
                                )
                            ):
                                message = {
                                    "application_submission_history_protected": "Application submission history protects this job from permanent deletion.",
                                    "application_run_active": "An application action still owns this job; wait for its safe settlement before permanent deletion.",
                                }.get(
                                    code,
                                    "A dependent feature requires review before this job can be permanently deleted.",
                                )
                                raise AppError(code, message, 409, {"jobId": job_id}) from None
                            raise
                    conn.execute("DELETE FROM jobs_operations WHERE (result_json::jsonb ->> 'job_id')=?", (job_id,))
                    conn.execute("DELETE FROM jobs_capture_attempts WHERE job_id=?", (job_id,))
                    conn.execute("DELETE FROM jobs_quarantine WHERE job_id=?", (job_id,))
                    # A permanent deletion can remove the original representative
                    # while other verified jobs and their application history survive.
                    survivor = conn.execute(
                        "SELECT m.job_id FROM jobs_vacancy_members m JOIN jobs_jobs j USING(job_id) "
                        "WHERE m.vacancy_id=? AND m.job_id<>? ORDER BY (j.deleted_at IS NOT NULL),j.created_at,m.job_id LIMIT 1",
                        (job_id, job_id),
                    ).fetchone()
                    if survivor:
                        conn.execute("UPDATE jobs_vacancy_aliases SET vacancy_id=? WHERE vacancy_id=?", (survivor[0], job_id))
                        conn.execute("UPDATE jobs_vacancy_conflicts SET vacancy_id=? WHERE vacancy_id=?", (survivor[0], job_id))
                        # The former representative's accepted text was removed.
                        # Drop disagreements already satisfied by the surviving head.
                        retained = self._snapshot(conn, survivor[0], include_deleted=True)
                        for row in conn.execute(
                            "SELECT c.observation_id,p.data_json FROM jobs_vacancy_conflicts c "
                            "JOIN jobs_observation_postings p USING(observation_id) WHERE c.vacancy_id=? AND c.resolved_at IS NULL",
                            (survivor[0],),
                        ):
                            if json.loads(row[1])["full_description"] == retained["full_description"]:
                                conn.execute("UPDATE jobs_vacancy_conflicts SET resolved_at=? WHERE observation_id=?", (utc_now(), row[0]))

                    conn.execute("DELETE FROM jobs_jobs WHERE job_id=?", (job_id,))
                else:
                    column = "hidden_at" if action in {"hide", "unhide"} else "deleted_at"
                    value = None if action in {"unhide", "restore"} else utc_now()
                    updated = conn.execute(
                        f"UPDATE jobs_jobs SET {column}=?,updated_at=?,state_revision=state_revision+1 "
                        "WHERE job_id=? RETURNING state_revision,hidden_at",
                        (value, utc_now(), job_id),
                    ).fetchone()
                    if action in {"delete", "restore"} and updated["hidden_at"] is not None:
                        # Use the revision actually replaced under the row lock. A
                        # concurrent operator change breaks the chain of receipts.
                        version = updated["state_revision"]
                        prior = self._search_hide_receipt(conn, job_id, version - 1)
                        if prior:
                            carried = {**json.loads(prior["result_json"]), "state_revision": version}
                            conn.execute(
                                "INSERT INTO jobs_operations VALUES(?,'search_role_hide',?,?,?)",
                                (f"search-role-hide:{job_id}:{version}", prior["input_fingerprint"], json.dumps(carried), utc_now()),
                            )
                self.events.append(
                    conn, "JobUpdated", {"jobId": job_id, "action": action}, feature="jobs", aggregate_id=job_id
                )
                changed.append(job_id)
            if action == "permanent-delete" and not replayed:
                conn.execute(
                    "UPDATE jobs_delete_selections SET consumed_at=? WHERE selection_id=?", (utc_now(), selection_id)
                )
        result = {"ok": True, "jobIds": changed, "affected": len(changed)}
        if action == "permanent-delete":
            cleanup = []
            for callback, feature in self.post_commit_deletion_ports:
                try:
                    receipt = callback(changed)
                    if not isinstance(receipt, dict) or receipt.get("status") not in {"complete", "pending"}:
                        receipt = {"status": "pending", "code": "cleanup_receipt_invalid"}
                except Exception:
                    receipt = {"status": "pending", "code": "post_commit_cleanup_failed"}
                cleanup.append({**({"feature": feature} if feature else {}), **receipt})
            result.update(
                deletionCommitted=True,
                replayed=replayed,
                cleanupReceipts=cleanup,
                cleanupPending=any(receipt["status"] == "pending" for receipt in cleanup),
            )
        return result

    def record_attempt(self, *, job_id=None, url, failure_code=None, data=None, state="failed"):
        with self.database.transaction() as conn:
            attempt_id, now = str(uuid4()), utc_now()
            conn.execute(
                "INSERT INTO jobs_capture_attempts(attempt_id,job_id,url,started_at,finished_at,state,failure_code,data_json) VALUES(?,?,?,?,?,?,?,?)",
                (
                    attempt_id,
                    job_id,
                    url,
                    now,
                    now,
                    state,
                    failure_code,
                    json.dumps(data or {}, ensure_ascii=False),
                ),
            )
            self.events.append(
                conn,
                "JobCaptureAttempted",
                {"jobId": job_id, "attemptId": attempt_id, "state": state, "failureCode": failure_code},
                feature="jobs",
                aggregate_id=job_id or attempt_id,
            )
        return attempt_id

    def quarantine(self, data, *, job_id=None, expected_revision=None, reason, guard=None):
        with self.database.transaction() as conn:
            if guard:
                guard(conn)
            ident = str(uuid4())
            conn.execute(
                "INSERT INTO jobs_quarantine VALUES(?,?,?,?,?,?,?,?)",
                (
                    ident,
                    job_id,
                    expected_revision,
                    reason,
                    "pending",
                    utc_now(),
                    None,
                    json.dumps(data, ensure_ascii=False),
                ),
            )
            self.events.append(
                conn,
                "PostingQuarantined",
                {"jobId": job_id, "quarantineId": ident, "reason": reason},
                feature="jobs",
                aggregate_id=job_id or ident,
            )
        return ident

    def list_quarantine(self):
        with self.database.connect() as conn:
            return [
                {**dict(row), "posting": json.loads(row["data_json"])}
                for row in conn.execute("SELECT * FROM jobs_quarantine WHERE state='pending' ORDER BY created_at")
            ]

    def decide_quarantine(self, quarantine_id, decision):
        if decision not in {"approve", "reject", "discard"}:
            raise AppError("invalid_quarantine_decision", "Choose approve or reject.")
        with self.database.transaction() as conn:
            row = conn.execute("SELECT * FROM jobs_quarantine WHERE quarantine_id=?", (quarantine_id,)).fetchone()
            if row is None:
                raise NotFoundError("The quarantined posting does not exist.")
            if row["state"] != "pending":
                raise ConflictError("This posting has already been reviewed.")
            result = None
            if decision == "approve":
                data = json.loads(row["data_json"])
                data["provenance"] = {
                    **data.get("provenance", {}),
                    "operatorContentOverride": {"quarantineId": quarantine_id, "reviewedAt": utc_now()},
                }
                result = self.capture(
                    data, job_id=row["job_id"], expected_revision=row["expected_revision"], connection=conn
                )
            conn.execute(
                "UPDATE jobs_quarantine SET state=?,reviewed_at=?,job_id=coalesce(?,job_id) WHERE quarantine_id=?",
                (decision, utc_now(), result["job_id"] if result else None, quarantine_id),
            )
            self.events.append(
                conn,
                "PostingQuarantineReviewed",
                {
                    "quarantineId": quarantine_id,
                    "decision": decision,
                    "jobId": result["job_id"] if result else row["job_id"],
                },
                feature="jobs",
                aggregate_id=quarantine_id,
            )
        return {"ok": True, "decision": decision, "posting": result}

    def analysis(self, job_id, *, connection=None):
        with nullcontext(connection) if connection is not None else self.database.connect() as conn:
            current = self._snapshot(conn, job_id)
            row = conn.execute(
                "SELECT * FROM jobs_analysis WHERE job_id=? ORDER BY revision DESC LIMIT 1", (job_id,)
            ).fetchone()
            if row is None:
                return {"job_id": job_id, "accepted": None, "current": False}
            return {
                "job_id": job_id,
                "revision": row["revision"],
                "posting_revision": row["posting_revision"],
                "source_hash": row["source_hash"],
                "accepted": json.loads(row["data_json"]),
                "created_at": row["created_at"],
                "current": row["posting_revision"] == current["revision"]
                and row["source_hash"] == current["source_hash"],
            }

    def current_analysis_bindings(self, postings, *, connection):
        if not postings:
            return {}
        rows = connection.execute(
            "SELECT DISTINCT ON (job_id) job_id,posting_revision,source_hash "
            "FROM jobs_analysis WHERE job_id=ANY(?::text[]) ORDER BY job_id,revision DESC", (list(postings),),
        )
        return {row["job_id"]: {key: row[key] for key in ("posting_revision", "source_hash")}
                for row in rows if row["posting_revision"] == postings[row["job_id"]]["revision"]
                and row["source_hash"] == postings[row["job_id"]]["source_hash"]}

    def save_analysis(self, posting, result, *, cancelled=None):
        with self.database.transaction() as conn:
            if result.get("operation_id"):
                replay = self.analysis_operation(
                    result["operation_id"], result["operation_fingerprint"], connection=conn
                )
                if replay:
                    return replay
            self.assert_current(posting["job_id"], posting["revision"], posting["source_hash"], connection=conn)
            if cancelled and cancelled():
                raise AppError("action_cancelled", "Role analysis was cancelled.", 409)
            last = conn.execute(
                "SELECT max(revision) FROM jobs_analysis WHERE job_id=?", (posting["job_id"],)
            ).fetchone()[0]
            revision = (last or 0) + 1
            conn.execute(
                "INSERT INTO jobs_analysis VALUES(?,?,?,?,?,?)",
                (
                    posting["job_id"],
                    revision,
                    posting["revision"],
                    posting["source_hash"],
                    utc_now(),
                    json.dumps(result, ensure_ascii=False),
                ),
            )
            self.events.append(
                conn,
                "JobAnalysisUpdated",
                {"jobId": posting["job_id"], "analysisRevision": revision, "postingRevision": posting["revision"]},
                feature="jobs",
                aggregate_id=posting["job_id"],
            )
            saved = {
                "job_id": posting["job_id"],
                "revision": revision,
                "posting_revision": posting["revision"],
                "source_hash": posting["source_hash"],
                "accepted": result,
                "created_at": utc_now(),
                "current": True,
            }
            if result.get("operation_id"):
                self._record_analysis_operation(conn, result["operation_id"], result["operation_fingerprint"], saved)
        return saved

    def _record_analysis_operation(self, conn, operation_id, input_fingerprint, analysis):
        conn.execute(
            "INSERT INTO jobs_operations VALUES(?,'analysis',?,?,?)",
            (
                operation_id,
                input_fingerprint,
                json.dumps({"job_id": analysis["job_id"], "analysis_revision": analysis["revision"]}),
                utc_now(),
            ),
        )

    def bind_analysis_operation(self, operation_id, input_fingerprint, posting, analysis):
        with self.database.transaction() as conn:
            previous = self.analysis_operation(operation_id, input_fingerprint, connection=conn)
            if previous:
                return previous
            self.assert_current(posting["job_id"], posting["revision"], posting["source_hash"], connection=conn)
            self._record_analysis_operation(conn, operation_id, input_fingerprint, analysis)
        return analysis

    def analysis_operation(self, operation_id, operation_fingerprint, *, connection=None):
        with nullcontext(connection) if connection is not None else self.database.connect() as conn:
            operation = conn.execute("SELECT * FROM jobs_operations WHERE operation_id=?", (operation_id,)).fetchone()
            if not operation:
                return None
            if operation["kind"] != "analysis" or operation["input_fingerprint"] != operation_fingerprint:
                raise ConflictError("This role-analysis operation belongs to different input.")
            binding = json.loads(operation["result_json"])
            row = conn.execute(
                "SELECT * FROM jobs_analysis WHERE job_id=? AND revision=?",
                (binding["job_id"], binding["analysis_revision"]),
            ).fetchone()
            if not row:
                raise ConflictError("The role-analysis receipt is missing its immutable accepted artifact.")
            accepted = json.loads(row["data_json"])
            current = self._snapshot(conn, row["job_id"])
            return {
                "job_id": row["job_id"],
                "revision": row["revision"],
                "posting_revision": row["posting_revision"],
                "source_hash": row["source_hash"],
                "created_at": row["created_at"],
                "accepted": accepted,
                "current": row["posting_revision"] == current["revision"]
                and row["source_hash"] == current["source_hash"],
            }
