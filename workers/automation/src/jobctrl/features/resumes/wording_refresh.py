"""Coalesced approval-driven rendering. Draft publication and submission share the workspace writer fence."""

from copy import deepcopy
import json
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


def sync_role_bullets(plate, prior_role, updated_role, protected):
    if plate is None:
        return
    before = [row["id"] for row in prior_role["bullets"]]
    after = {row["id"]: row for row in updated_role["bullets"]}
    if before == list(after):
        return
    changed = set(before) ^ after.keys()
    if protected & changed:
        raise manual_conflict(protected & changed)

    def visit(nodes):
        for node in nodes:
            children = node.get("children", [])
            if any(child.get("semanticId") == "experience:" + prior_role["id"] + ":heading" for child in children):
                group = next((child for child in children if "resume-bullets" in (child.get("className") or "").split()), None)
                listed = {item.get("semanticId"): item for item in group["children"]} if group else {}
                if list(listed) != before:
                    raise manual_conflict(changed)
                if group is None:
                    group = {"type": "resume_block", "tagName": "ul", "className": "resume-bullets", "children": []}
                    children.append(group)
                group["children"] = [listed[key] if key in listed else {
                    "type": "resume_block", "tagName": "li", "className": "resume-line",
                    "semanticId": key, "children": [{"text": bullet["text"]}]} for key, bullet in after.items()]
                if not after:
                    children.remove(group)
                classes = [item for item in (node.get("className") or "").split() if item != "resume-entry--no-bullets"]
                node["className"] = " ".join(classes if after else [*classes, "resume-entry--no-bullets"])
                return True
            if visit(children):
                return True
        return False

    if not visit(plate):
        raise manual_conflict(changed)


def merge_edited_value(before, edited, after, key):
    """Retain a local edit unless this exact field also changed in its source."""
    if edited == before:
        return deepcopy(after)
    if after == before or edited == after:
        return deepcopy(edited)
    if all(isinstance(value, dict) for value in (before, edited, after)) and before.keys() == edited.keys() == after.keys():
        return {k: merge_edited_value(v, edited[k], after[k], k) for k, v in before.items()}
    raise manual_conflict([key])


def rendered_text_fields(document, theme):
    from bs4 import BeautifulSoup
    from .html_renderer import build_resume_html
    source = BeautifulSoup(build_resume_html(document, resume_theme=theme), "html.parser")
    return {node["data-resume-layout-target"]: node.get_text() for node in source.select("[data-resume-layout-target]")
            if node.find() is None}


def preserve_editor(previous, revision, renderer):
    edits = deepcopy(previous.get("edit_draft"))
    if not edits:
        return None, None
    edits.pop("verified_revision_id", None)
    approved, selected = revision["document"], revision["selected_variants"]
    base = assemble(previous["profile_snapshot"], previous["selected_variants"])
    edited = previous["document"]
    before = {row["achievement_id"]: row for row in previous["selected_variants"]}
    after = {row["achievement_id"]: row for row in selected}
    changed = {key for key in before if before[key] != after.get(key)}
    protected = edited_sections(previous) | set(edits.get("manual_achievement_ids", ()))
    if protected & changed:
        raise manual_conflict(protected & changed)
    plate = edits.get("plate_document")
    old_roles = {role["id"]: role for role in base["experience"]}
    edited_roles = {role["id"]: role for role in edited["experience"]}
    new_roles = {role["id"]: role for role in approved["experience"]}
    if old_roles.keys() != new_roles.keys() and plate is not None:
        raise manual_conflict(old_roles.keys() ^ new_roles.keys())
    if old_roles.keys() != edited_roles.keys():
        raise manual_conflict(old_roles.keys() ^ edited_roles.keys())
    removed_edits = {key for key in old_roles.keys() - new_roles.keys() if old_roles[key] != edited_roles[key]}
    if removed_edits:
        raise manual_conflict(removed_edits)
    staged = {key: merge_edited_value(base.get(key), edited.get(key), value, key)
              for key, value in approved.items() if key != "experience"}
    staged["experience"] = []
    for key, role in new_roles.items():
        if key not in old_roles:
            staged["experience"].append(deepcopy(role))
            continue
        old, local = old_roles[key], edited_roles[key]
        sync_role_bullets(plate, old, role, protected)
        result = {k: merge_edited_value(old.get(k), local.get(k), v, key) for k, v in role.items() if k != "bullets"}
        old_bullets = {r["id"]: r for r in old["bullets"]}
        local_bullets = {r["id"]: r for r in local["bullets"]}
        if old_bullets.keys() != local_bullets.keys():
            raise manual_conflict(old_bullets.keys() ^ local_bullets.keys())
        result["bullets"] = [merge_edited_value(old_bullets.get(r["id"]), local_bullets.get(r["id"]), r, r["id"]) for r in role["bullets"]]
        staged["experience"].append(result)
    if plate is not None:
        # Keep marks on unchanged sections and on single-text fields that acquired new source text.
        old = rendered_text_fields(edited, previous["theme"])
        new = rendered_text_fields(staged, revision["theme"])
        changes = {key: (old[key], new[key]) for key in old.keys() & new.keys() if old[key] != new[key]}
        update_plate(plate, changes)
        try:
            renderer.html(staged, revision["theme"], plate, (revision.get("template") or {}).get("layout"))
        except ResumeError as error:
            if error.code != "editor_source_binding_invalid":
                raise
            raise manual_conflict(old.keys() ^ new.keys() | changes.keys()) from error
    return edits, staged if staged != approved else None


class WordingRefresh:
    def __init__(self, resumes):
        self.resumes = resumes
        self.store = resumes.repository
        self.admit = None

    def _queue(self, conn, resume_id, desired):
        previous = self.store.refresh_request(resume_id, conn)
        waiting = previous and previous["status"] == "pending"
        if previous and previous["status"] in {"pending", "rendering", "waiting_fit", "failed", "conflict"}:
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

    def fit_published(self, job_id, *, connection):
        for row in self.store.waiting_fit(connection, job_id):
            self._queue(connection, row["resume_id"], json.loads(row["desired_json"]))

    def _wait_for_fit(self, state, token, binding):
        with self.store.transaction() as conn:
            ident = state["resume_id"]
            request = self.store.refresh_request(ident, conn)
            if request["token"] != token:
                return {"resume_id": ident, "status": "superseded"}
            if self.resumes.frozen(state["job_id"], conn):
                self.store.settle_refresh(conn, ident, token, "frozen")
                return {"resume_id": ident, "status": "frozen"}
            self.store.settle_refresh(conn, ident, token, "waiting_fit")
            try:
                # A score can publish between the failed check and this transaction.
                self.resumes._draft_fit(binding, state["job_id"], conn, latest=True)
            except ResumeError as error:
                if error.code != "fit_not_current":
                    raise
            else:
                self._queue(conn, ident, request["desired"])
                return {"resume_id": ident, "status": "pending"}
            return {"resume_id": ident, "status": "waiting_fit"}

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
            def owner_guard(conn):
                active = self.store.refresh_request(resume_id, conn)
                if active["token"] != token or self.store.get(resume_id, connection=conn)["version"] != state["version"]:
                    raise ResumeError("wording_refresh_superseded")
            requirements, coverage, relevance = self.resumes._composition_sources(
                state["job_id"], snapshot, previous["mode"], binding, cancelled, operation_id=token, owner_guard=owner_guard)
            if requirements and (previous["requirements_snapshot"] or {}).get("revision") != requirements["revision"]:
                raise ResumeError("requirements_source_changed")
            selected = current_choices(snapshot, relevance)
            if (selected == previous["selected_variants"]
                    and self.resumes._document_profile_current(previous, snapshot, None)
                    and (relevance or {}).get("requirements") == (previous.get("achievement_selection") or {}).get("requirements")):
                return self._settle(resume_id, token, "current")
            prepared = compose(snapshot, coverage or {}, mode=previous["mode"], selection=relevance, cancelled=cancelled)
            chosen, theme = self.resumes.presentation_inputs(previous)
            revision = self.resumes._revision(snapshot, prepared, requirements, coverage, theme, template=chosen)
            if binding:
                revision["draft_fit_binding"] = binding
            edits, staged = preserve_editor(previous, revision, self.resumes.renderer)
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
                self.resumes._fence_revision(revision, conn, check_selection_scope=True)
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
            if code == "fit_not_current" and (binding := head(state).get("draft_fit_binding")):
                return self._wait_for_fit(state, token, binding)
            status = {"manual_edit_conflict": "conflict", "application_submission_frozen": "frozen",
                      "wording_refresh_superseded": "superseded"}.get(code, "failed")
            return self._settle(resume_id, token, status, code=code,
                                conflicts=(getattr(error, "details", None) or {}).get("achievement_ids"))
        finally:
            if artifact:
                self.store.abandon_file_intent(artifact["artifact_id"])
