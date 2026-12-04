"""Transactional publication and current-head validation for reusable qualified mappings."""

import json

from .domain import RequirementError, canonical_json, fingerprint, now
from .qualified_catalog import QUALIFIED_MATCH_PROMPT, binding_fingerprint, candidate_ref, legacy_inventory

SCHEMA = """
CREATE TABLE requirements_checked_inventories (
    inventory_id TEXT PRIMARY KEY,
    candidate_refs_json TEXT NOT NULL
);
CREATE TABLE requirements_qualified_mappings (
    mapping_key TEXT PRIMARY KEY,
    requirement_id TEXT NOT NULL,
    revision INTEGER NOT NULL,
    binding_fingerprint TEXT NOT NULL,
    legacy_inventory TEXT NOT NULL,
    authority_json TEXT NOT NULL,
    FOREIGN KEY(requirement_id,revision) REFERENCES requirements_meanings(requirement_id,revision) ON DELETE CASCADE
);
"""


class QualifiedMappingStore:
    def record_checked_inventories(self, offers):
        records, ids = {}, {}
        for local_id, refs in offers.items():
            ordered = tuple(sorted(refs))
            if ordered not in records:
                records[ordered] = fingerprint(ordered)
            ids[local_id] = records[ordered]
        with self.database.transaction() as connection:
            for refs, digest in records.items():
                connection.execute("INSERT INTO requirements_checked_inventories VALUES (?,?) ON CONFLICT DO NOTHING",
                                   (digest, canonical_json(refs)))
        return ids

    def qualified_mappings(self, keys, heads, connection):
        if not keys:
            return {}
        by_id = {head["requirement_id"]: head for head in heads}
        legacy = legacy_inventory(heads)
        mappings = {}
        for record in connection.execute(
            "SELECT * FROM requirements_qualified_mappings WHERE mapping_key=ANY(?::text[]) AND legacy_inventory=?",
            (keys, legacy),
        ):
            head = by_id.get(record["requirement_id"])
            if head and head["revision"] == record["revision"] and binding_fingerprint(head) == record["binding_fingerprint"]:
                mappings[record["mapping_key"]] = {"target": candidate_ref(head), "authority": json.loads(record["authority_json"])}
        return mappings

    def publish_qualified(self, snapshot, meanings, records, epoch, legacy, attempt_id, cancelled, connection):
        job_id = snapshot["job_id"]
        for head in meanings:
            ident, revision, document = head["requirement_id"], head["revision"], self._document(head)
            connection.execute("INSERT INTO requirements_meanings VALUES (?,?,?,?,?)",
                (ident, revision, document, canonical_json(head["provenance"]), head["created_at"]))
            connection.execute("INSERT INTO requirements_heads VALUES (?,?)", (ident, revision))
            connection.execute("INSERT INTO requirements_retrieval(requirement_id,revision,document) VALUES (?,?,?)",
                               (ident, revision, document))
        if meanings:
            connection.execute("UPDATE requirements_catalog SET revision=revision+1, "
                               "indexed_revision=CASE WHEN indexed_revision=revision THEN indexed_revision+1 ELSE indexed_revision END "
                               "WHERE singleton=1")
            epoch += 1
        for key, record in records.items():
            connection.execute("INSERT INTO requirements_qualified_mappings VALUES (?,?,?,?,?,?) "
                "ON CONFLICT(mapping_key) DO UPDATE SET requirement_id=excluded.requirement_id,revision=excluded.revision,"
                "binding_fingerprint=excluded.binding_fingerprint,legacy_inventory=excluded.legacy_inventory,"
                "authority_json=excluded.authority_json",
                (key, record["requirement_id"], record["revision"], record["binding_fingerprint"], legacy,
                 canonical_json(record["authority"])))
        snapshot["catalog_revision"] = epoch
        connection.execute("INSERT INTO requirements_snapshots VALUES (?,?,?,?,?,?,?,?,?)", (job_id, snapshot["revision"],
            snapshot["posting_revision"], snapshot["posting_hash"], epoch, snapshot["extraction_determination_id"],
            canonical_json(snapshot), attempt_id, snapshot["created_at"]))
        connection.execute("INSERT INTO requirements_accepted VALUES (?,?) ON CONFLICT(job_id) DO UPDATE SET revision=excluded.revision",
                           (job_id, snapshot["revision"]))
        for row in snapshot["requirements"]:
            connection.execute("INSERT INTO requirements_occurrences VALUES (?,?,?,?,?,?)",
                (row["occurrence_id"], job_id, snapshot["revision"], row["requirement_id"], row["requirement_revision"], canonical_json(row)))
        connection.execute("UPDATE requirements_attempts SET state='accepted',completed_at=? WHERE attempt_id=?", (now(), attempt_id))
        if cancelled():
            raise RequirementError("cancelled")
        self.events.append(connection, "RequirementsUpdated", {"jobId": job_id, "revision": snapshot["revision"],
            "catalogRevision": epoch}, feature="requirements", aggregate_id=job_id)
        if meanings:
            self.events.append(connection, "RequirementsConsolidated", {"catalogRevision": epoch,
                "scope": QUALIFIED_MATCH_PROMPT, "affectedJobCount": 1}, feature="requirements", aggregate_id="catalog")
        return snapshot
