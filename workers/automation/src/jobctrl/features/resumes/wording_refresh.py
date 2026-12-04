"""Coalesced approval-driven rendering. Draft publication and submission share the workspace writer fence."""

from copy import deepcopy
from uuid import uuid4

from .domain import ResumeError, assemble, compose, current_choices, document_lines, mechanical_check


def head(state):
    return next(row for row in state["revisions"] if row["revision_id"] == state["current_revision"])


def manual_conflict(ids):
    return ResumeError("manual_edit_conflict", "Review the edited sections before refreshing this draft.",
                       details={"achievement_ids": sorted(ids)})


def edited_sections(revision):
    """Compare exact section IDs and authored values, including earlier client revisions."""
    if not (revision.get("edit_draft") or {}).get("user_authored"):
        return set()
    baseline = assemble(revision["profile_snapshot"], revision["selected_variants"])
    expected = {line["source_id"]: line["text"] for line in document_lines(baseline)}
    actual = {line["source_id"]: line["text"] for line in document_lines(revision["document"])}
    return {key.removeprefix("achievement:") for key in expected.keys() | actual.keys()
            if expected.get(key) != actual.get(key)}


def update_plate(plate, changes):
    if plate is None:
        return
    visited = set()

    def update(nodes):
        for node in nodes:
            ident = node.get("semanticId")
            children = node.get("children", [])
            if ident in changes:
                old, new = changes[ident]
                if ident in visited or len(children) != 1 or children[0].get("text") != old:
                    raise manual_conflict([ident])
                children[0]["text"] = new
                visited.add(ident)
            else:
                update(children)

    update(plate)
    if visited != changes.keys():
        raise manual_conflict(changes.keys() - visited)


def preserve_editor(previous, approved, selected):
    edits = deepcopy(previous.get("edit_draft"))
    if not edits:
        return None, None
    edits.pop("verified_revision_id", None)
    prior = {row["achievement_id"]: row for row in previous["selected_variants"]}
    new_ids = {row["achievement_id"] for row in selected}
    membership_changed = prior.keys() ^ new_ids
    if membership_changed and (edits.get("user_authored") or edits.get("manual_achievement_ids")):
        raise manual_conflict(membership_changed)
    if membership_changed:
        return None, None
    updated = {row["achievement_id"] for row in selected if prior.get(row["achievement_id"]) != row}
    local = edited_sections(previous)
    protected = (local | set(edits.get("manual_achievement_ids", ()))).intersection(updated)
    if protected:
        raise manual_conflict(protected)
    changes = {row["achievement_id"]: (prior[row["achievement_id"]]["text"], row["text"])
               for row in selected if row["achievement_id"] in prior and prior[row["achievement_id"]]["text"] != row["text"]}
    update_plate(edits.get("plate_document"), changes)
    base = assemble(previous["profile_snapshot"], previous["selected_variants"])
    if previous["document"] == base:
        return edits, None
    # Copy only the changed, approved bullets onto the actual edited document.
    # All other JSON sections and the full edited Plate tree remain under user control.
    staged = deepcopy(previous["document"])
    replacements = {row["id"]: row for role in approved["experience"] for row in role["bullets"]}
    replaced = set()
    for role in staged["experience"]:
        for index, row in enumerate(role["bullets"]):
            if row["id"] in updated:
                role["bullets"][index] = deepcopy(replacements[row["id"]])
                replaced.add(row["id"])
    if updated != replaced:
        raise manual_conflict(updated - replaced)
    return edits, staged


class WordingRefresh:
    def __init__(self, resumes):
        self.resumes = resumes
        self.store = resumes.repository
        self.admit = None

    def _queue(self, conn, resume_id, desired):
        previous = self.store.refresh_request(resume_id, conn)
        waiting = previous and previous["status"] == "pending"
        if previous and previous["status"] in {"pending", "rendering", "failed", "conflict"}:
            desired = {**previous["desired"], **desired}
        token = previous["token"] if waiting else self.admit(
            "resumes.refresh_wording", {"resume_id": resume_id}, connection=conn,
            idempotency_key="resume-wording:" + str(uuid4()))["runId"]
        self.store.queue_refresh(conn, resume_id, desired, token)

    def finalize(self, run_id, status, code, conn):
        if status != "succeeded":
            self.store.fail_unsettled_refresh(conn, run_id, code or "wording_refresh_interrupted")

    def enqueue(self, profile_id, achievement_id, approval_id, *, connection):
        for row in self.store.dependent_drafts(connection, profile_id, achievement_id, approval_id):
            if not self.resumes.frozen(row["job_id"], connection):
                self._queue(connection, row["resume_id"], {achievement_id: approval_id})

    def retry(self, resume_id, *, expected_version):
        with self.store.transaction() as conn:
            state = self.store.get(resume_id, connection=conn)
            if state["version"] != expected_version:
                raise ResumeError("resume_version_conflict")
            previous = self.store.refresh_request(resume_id, conn)
            if not previous or previous["status"] not in {"conflict", "failed"}:
                raise ResumeError("wording_refresh_not_retryable")
            if self.resumes.frozen(state["job_id"], conn):
                raise ResumeError("application_submission_frozen")
            self._queue(conn, resume_id, previous["desired"])
        return self.resumes.get(resume_id)

    def _settle(self, resume_id, token, status, *, code=None, conflicts=None):
        with self.store.transaction() as conn:
            self.store.settle_refresh(conn, resume_id, token, status, code=code, conflicts=conflicts)
        return {"resume_id": resume_id, "status": status, "failure_code": code}

    def run(self, resume_id, token, cancelled):
        artifact = None
        try:
            with self.store.transaction() as conn:
                request = self.store.refresh_request(resume_id, conn)
                if not request or request["token"] != token or request["status"] not in {"pending", "rendering"}:
                    return {"resume_id": resume_id, "status": "superseded"}
                state = self.store.get(resume_id, connection=conn)
                if self.resumes.frozen(state["job_id"], conn):
                    self.store.settle_refresh(conn, resume_id, token, "frozen")
                    return {"resume_id": resume_id, "status": "frozen"}
                self.store.settle_refresh(conn, resume_id, token, "rendering")
            source = self.resumes._draft_source({}, state["job_id"], None)
            previous = head(state)
            snapshot = self.resumes._snapshot(state["profile_id"])
            binding = self.resumes._draft_fit(previous.get("draft_fit_binding"), state["job_id"], None, latest=True)
            requirements, coverage, relevance = self.resumes._composition_sources(
                state["job_id"], snapshot, previous["mode"], binding, cancelled)
            if requirements and (previous["requirements_snapshot"] or {}).get("revision") != requirements["revision"]:
                raise ResumeError("requirements_source_changed")
            selected = current_choices(snapshot, relevance)
            if (selected == previous["selected_variants"]
                    and self.resumes._document_profile_current(previous, snapshot, None)
                    and (relevance or {}).get("requirements") == (previous.get("achievement_selection") or {}).get("requirements")):
                return self._settle(resume_id, token, "current")
            if previous.get("edit_draft") and not self.resumes._same_authored_inputs(previous["profile_snapshot"], snapshot):
                raise manual_conflict(request["desired"].keys())
            prepared = compose(snapshot, coverage or {}, mode=previous["mode"], selection=relevance, cancelled=cancelled)
            chosen, theme = self.resumes.presentation_inputs(previous)
            revision = self.resumes._revision(snapshot, prepared, requirements, coverage, theme, template=chosen)
            if binding:
                revision["draft_fit_binding"] = binding
            edits, staged = preserve_editor(previous, revision["document"], selected)
            revision["edit_draft"] = edits if staged is None else None
            revision["number"] = len(state["revisions"]) + 1
            editor = None
            if staged is not None:
                # The verified file has its own immutable approved source. The sibling editor can
                # continue to carry unapproved local content without misrepresenting those bytes.
                editor = deepcopy(revision)
                editor.update(revision_id=str(uuid4()), number=revision["number"] + 1, document=staged,
                              mechanical=mechanical_check(snapshot, staged, selected, relevance),
                              edit_draft={**edits, "verified_revision_id": revision["revision_id"]},
                              coverage_manifest={"status": "not_assessed", "reason": "unapproved_manual_edits",
                                                 "requirements": [], "selected_relations": [], "objective": None})
                self.resumes.renderer.html(staged, editor["theme"], edits.get("plate_document"),
                                           (editor.get("template") or {}).get("layout"))
            artifact = self.resumes.render_revision(resume_id, revision)
            if artifact.get("layout_conflicts") or not artifact.get("text_verified"):
                raise ResumeError("resume_layout_or_text_verification_failed")
            self.resumes.renderer.verify_for_acceptance(artifact, revision)
            revision["renders"].append(artifact)

            def publish(latest, conn):
                active = self.store.refresh_request(resume_id, conn)
                if active["token"] != token:
                    raise ResumeError("wording_refresh_superseded")
                self.resumes._draft_source(source, state["job_id"], conn)
                if self.resumes.frozen(state["job_id"], conn):
                    raise ResumeError("application_submission_frozen")
                if cancelled():
                    raise ResumeError("resume_action_cancelled")
                self.resumes._fence_revision(revision, conn)
                latest["revisions"].append(revision)
                if editor:
                    latest["revisions"].append(editor)
                latest["current_revision"] = (editor or revision)["revision_id"]
                self.store.settle_refresh(conn, resume_id, token, "current")

            self.store.change(resume_id, state["version"], publish, event="ResumeWordingRefreshed",
                              revision_id=previous["revision_id"])
            artifact = None
            return {"resume_id": resume_id, "revision_id": revision["revision_id"], "status": "current"}
        except Exception as error:
            code = getattr(error, "code", "resume_render_failed")
            status = {"manual_edit_conflict": "conflict", "application_submission_frozen": "frozen",
                      "wording_refresh_superseded": "superseded"}.get(code, "failed")
            return self._settle(resume_id, token, status, code=code,
                                conflicts=(getattr(error, "details", None) or {}).get("achievement_ids"))
        finally:
            if artifact:
                self.store.abandon_file_intent(artifact["artifact_id"])
