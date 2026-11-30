"""PostgreSQL records tied by foreign keys to one immutable workbook edition."""

import json


SCHEMA = """
CREATE TABLE interview_rehearsals (
  job_id TEXT NOT NULL, round_id TEXT NOT NULL, workbook_revision INTEGER NOT NULL, session_id TEXT NOT NULL,
  version INTEGER NOT NULL, updated_at TEXT NOT NULL, state_json TEXT NOT NULL,
  PRIMARY KEY(job_id,round_id,workbook_revision,session_id),
  FOREIGN KEY(job_id,round_id,workbook_revision) REFERENCES interview_rounds(job_id,round_id,revision) ON DELETE CASCADE
);
CREATE TABLE interview_rehearsal_turns (
  job_id TEXT NOT NULL, round_id TEXT NOT NULL, workbook_revision INTEGER NOT NULL, session_id TEXT NOT NULL,
  version INTEGER NOT NULL, turn_json TEXT NOT NULL, PRIMARY KEY(job_id,round_id,workbook_revision,session_id,version),
  FOREIGN KEY(job_id,round_id,workbook_revision,session_id) REFERENCES interview_rehearsals ON DELETE CASCADE
);
CREATE TABLE interview_debriefs (
  job_id TEXT NOT NULL, round_id TEXT NOT NULL, workbook_revision INTEGER NOT NULL, version INTEGER NOT NULL,
  document TEXT NOT NULL, PRIMARY KEY(job_id,round_id,workbook_revision,version),
  FOREIGN KEY(job_id,round_id,workbook_revision) REFERENCES interview_rounds(job_id,round_id,revision) ON DELETE CASCADE
);
CREATE TABLE interview_round_reviews (
  job_id TEXT NOT NULL, round_id TEXT NOT NULL, workbook_revision INTEGER NOT NULL,
  subject TEXT NOT NULL, subject_version INTEGER NOT NULL, run_id TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL, source_digest TEXT NOT NULL, input_fingerprint TEXT NOT NULL, receipt_id TEXT, failure TEXT, created_at TEXT NOT NULL,
  PRIMARY KEY(job_id,round_id,workbook_revision,subject,subject_version,run_id),
  FOREIGN KEY(job_id,round_id,workbook_revision) REFERENCES interview_rounds(job_id,round_id,revision) ON DELETE CASCADE
);
"""


def encode(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


ROUND = "job_id=? AND round_id=? AND workbook_revision=?"
SESSION = ROUND + " AND session_id=?"


class PracticeRecords:
    def __init__(self, session):
        self.db = session.source_context
        self.events = session.events

    def changed(self, key, event, **ids):
        self.events.append(self.db, event, {"jobId": key[0], "roundId": key[1], "workbookRevision": key[2], **ids},
                           feature="interviews", aggregate_id=key[0])

    def sessions(self, key):
        return [{"sessionId": row[0], "version": row[1], "updatedAt": row[2], "status": row[3], "mode": row[4]} for row in self.db.execute(
            f"SELECT session_id,version,updated_at,state_json::jsonb->>'status' AS status,state_json::jsonb->>'mode' AS mode "
            f"FROM interview_rehearsals WHERE {ROUND} ORDER BY updated_at DESC,session_id", key)]

    def session(self, key):
        row = self.db.execute(f"SELECT state_json FROM interview_rehearsals WHERE {SESSION}", key).fetchone()
        return json.loads(row[0]) if row else None

    def turns(self, key):
        return [json.loads(row[0]) for row in self.db.execute(
            f"SELECT turn_json FROM interview_rehearsal_turns WHERE {SESSION} ORDER BY version", key)]

    def put_session(self, key, state, turn, *, new=False):
        if new:
            self.db.execute("INSERT INTO interview_rehearsals VALUES(?,?,?,?,?,?,?)",
                            (*key, state["version"], state["updatedAt"], encode(state)))
        else:
            self.db.execute(f"UPDATE interview_rehearsals SET version=?,updated_at=?,state_json=? WHERE {SESSION}",
                            (state["version"], state["updatedAt"], encode(state), *key))
        self.db.execute("INSERT INTO interview_rehearsal_turns VALUES(?,?,?,?,?,?)", (*key, state["version"], encode(turn)))
        self.changed(key, "InterviewRehearsalChanged", sessionId=key[3], version=state["version"])

    def debrief_versions(self, key):
        return [row[0] for row in self.db.execute(f"SELECT version FROM interview_debriefs WHERE {ROUND} ORDER BY version DESC", key)]

    def debrief(self, key, version):
        row = self.db.execute(f"SELECT document FROM interview_debriefs WHERE {ROUND} AND version=?", (*key, version)).fetchone()
        return json.loads(row[0]) if row else None

    def put_debrief(self, key, doc):
        self.db.execute("INSERT INTO interview_debriefs VALUES(?,?,?,?,?)", (*key, doc["version"], encode(doc)))
        self.changed(key, "InterviewDebriefSaved", version=doc["version"])

    def review_rows(self, key, subject, version):
        return [dict(row) for row in self.db.execute(
            f"SELECT run_id,status,source_digest,input_fingerprint,receipt_id,failure,created_at FROM interview_round_reviews WHERE {ROUND} "
            "AND subject=? AND subject_version=? ORDER BY created_at DESC,run_id", (*key, subject, version))]
