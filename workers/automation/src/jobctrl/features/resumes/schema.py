"""Resumes owns these aggregates; no sibling tables appear here."""

SCHEMA = """
CREATE TABLE IF NOT EXISTS resumes_documents (
    resume_id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL,
    version INTEGER NOT NULL CHECK(version > 0),
    state_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS resumes_documents_job ON resumes_documents(job_id, updated_at);
CREATE TABLE IF NOT EXISTS resumes_templates (
    template_id TEXT PRIMARY KEY,
    version INTEGER NOT NULL CHECK(version > 0),
    state_json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS resumes_template_preferences (
    singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
    revision INTEGER NOT NULL,
    state_json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS resumes_operation_receipts (
    operation_id TEXT PRIMARY KEY,
    input_hash TEXT NOT NULL,
    result_json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS resumes_artifact_retirements (
    artifact_id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL,
    artifact_json TEXT NOT NULL,
    status TEXT NOT NULL,
    reason TEXT NOT NULL,
    claim_name TEXT,
    owner_pid INTEGER,
    failure_code TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS resumes_retirements_job_status ON resumes_artifact_retirements(job_id,status);
"""


POSITIONING_SCHEMA = """
CREATE TABLE resumes_positioning_drafts (
    draft_id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL,
    state_json TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX resumes_positioning_job ON resumes_positioning_drafts(job_id,created_at,draft_id);
"""


WORDING_REFRESH_SCHEMA = """
CREATE FUNCTION resumes_selected_approvals(document jsonb)
RETURNS jsonb LANGUAGE SQL IMMUTABLE STRICT PARALLEL SAFE AS $$
    SELECT COALESCE(jsonb_object_agg(v->>'achievement_id', v->>'approval_id'), '{}'::jsonb)
    FROM jsonb_array_elements(document->'revisions') r
    CROSS JOIN LATERAL jsonb_array_elements(r->'selected_variants') v
    WHERE r->>'revision_id' = document->>'current_revision'
$$;
CREATE FUNCTION resumes_selected_achievements(document jsonb)
RETURNS text[] LANGUAGE SQL IMMUTABLE STRICT PARALLEL SAFE AS $$
    SELECT ARRAY(SELECT jsonb_object_keys(public.resumes_selected_approvals(document)))
$$;
CREATE INDEX resumes_current_achievements ON resumes_documents USING gin
    (resumes_selected_achievements(state_json::jsonb));
CREATE TABLE resumes_wording_refresh (
    resume_id TEXT PRIMARY KEY REFERENCES resumes_documents(resume_id) ON DELETE CASCADE,
    token TEXT NOT NULL, desired_json TEXT NOT NULL, status TEXT NOT NULL,
    failure_code TEXT, conflicts_json TEXT
);
"""
