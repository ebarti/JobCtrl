"""Explicit product composition. No discovery, plugins, private SQL or RPC bridge."""

from __future__ import annotations

from collections.abc import Collection
from pathlib import Path

from jobctrl.app.actions import Application
from jobctrl.app.contracts import Runtime
from jobctrl.app.database import Database
from jobctrl.app.errors import AppError
from jobctrl.app.events import EventStore
from jobctrl.app.model import ModelGateway
from jobctrl.app.settings import Settings

FEATURE_NAMES = (
    "profile", "jobs", "requirements", "fit", "resumes", "discovery", "companies",
    "contacts", "outreach", "applications", "interviews", "learning", "digest", "compensation", "offers", "preparation",
    "employer_filings",
)


def create_application(workspace: Path | str, *, enabled_features: Collection[str] | None = None,
                       database: Database | None = None, inspect_only: bool = False) -> Application:
    selected = set(FEATURE_NAMES if enabled_features is None else enabled_features)
    if selected - set(FEATURE_NAMES):
        raise AppError("unknown_feature", "The composition contains an unknown feature.", 500)
    if database is None:
        database = Database.open_existing(workspace) if inspect_only else Database(workspace)
    elif database.workspace != Path(workspace).expanduser().resolve():
        raise AppError("workspace_changed", "The database belongs to a different workspace.", 409)
    elif database.read_only != inspect_only:
        raise ValueError("Application inspection requires a read-only database handle.")
    events = EventStore(database)
    settings = Settings(database, events)
    runtime = Runtime(database.workspace, database, settings, events, ModelGateway(database.workspace, database, settings))
    features = []
    services = {}

    def add(feature):
        features.append(feature)
        services[feature.name] = feature.service

    def need(name):
        if name not in services:
            raise AppError("missing_feature_dependency", f"The selected composition requires {name}.", 500)
        return services[name]

    if "profile" in selected:
        from jobctrl.features.profile.bootstrap import build_feature
        add(build_feature(runtime))
    if "jobs" in selected:
        from jobctrl.features.jobs.bootstrap import build_feature
        add(build_feature(runtime))
    if "requirements" in selected:
        from jobctrl.features.requirements.bootstrap import build_feature
        add(build_feature(runtime, jobs=need("jobs")))
    if "fit" in selected:
        from jobctrl.features.fit.bootstrap import build_feature
        add(build_feature(runtime, profile=need("profile"), jobs=need("jobs"), requirements=need("requirements")))
    if "resumes" in selected:
        from jobctrl.features.resumes.bootstrap import build_feature
        add(build_feature(runtime, profile=need("profile"), jobs=need("jobs"), requirements=need("requirements"), fit=need("fit")))
        services["profile"].renderer = services["resumes"].preview_profile
    if "discovery" in selected:
        from jobctrl.features.discovery.bootstrap import build_feature
        add(build_feature(runtime, jobs=need("jobs"), profile=services.get("profile")))
    if "companies" in selected:
        from jobctrl.features.companies.bootstrap import build_feature
        add(build_feature(runtime, jobs=need("jobs"), discovery=services.get("discovery")))
    if "employer_filings" in selected:
        from jobctrl.features.employer_filings.bootstrap import build_feature
        add(build_feature(runtime, companies=need("companies")))
    if "contacts" in selected:
        from jobctrl.features.contacts.bootstrap import build_feature
        add(build_feature(runtime, jobs=services.get("jobs"), profile=services.get("profile"),
                          companies=services.get("companies"), discovery=services.get("discovery"), model=runtime.model))
    if "applications" in selected:
        from jobctrl.features.applications.bootstrap import build_feature
        add(build_feature(runtime, profile=need("profile"), jobs=need("jobs"), resumes=need("resumes"), fit=need("fit")))
    if "interviews" in selected:
        from jobctrl.features.interviews.bootstrap import build_feature
        add(build_feature(runtime, profile=need("profile"), jobs=need("jobs"), requirements=services.get("requirements"),
                          fit=services.get("fit"), companies=services.get("companies"),
                          applications=services.get("applications"), resumes=services.get("resumes"), contacts=services.get("contacts")))
    if "learning" in selected:
        from jobctrl.features.learning.bootstrap import build_feature
        add(build_feature(runtime, profile=need("profile"), jobs=need("jobs"), requirements=services.get("requirements"), fit=services.get("fit")))
    if "compensation" in selected:
        from jobctrl.features.compensation.bootstrap import build_feature
        add(build_feature(runtime, jobs=need("jobs"), profile=services.get("profile")))
    if "offers" in selected:
        from jobctrl.features.offers.bootstrap import build_feature
        add(build_feature(runtime, jobs=need("jobs"), applications=services.get("applications"), compensation=services.get("compensation")))
    if "outreach" in selected:
        from jobctrl.features.outreach.bootstrap import build_feature
        add(build_feature(runtime, contacts=need("contacts"), profile=need("profile"), jobs=services.get("jobs"),
                          offers=services.get("offers"), compensation=services.get("compensation"),
                          applications=services.get("applications"), model=runtime.model))
    if "digest" in selected:
        from jobctrl.features.digest.bootstrap import build_feature
        add(build_feature(runtime, profile=services.get("profile"), jobs=services.get("jobs"), fit=services.get("fit"),
                          discovery=services.get("discovery"), companies=services.get("companies"),
                          applications=services.get("applications"), interviews=services.get("interviews"),
                          learning=services.get("learning"), resumes=services.get("resumes")))
    if "preparation" in selected:
        from jobctrl.app.preparation_bootstrap import build_feature
        add(build_feature(runtime, profile=need("profile"), jobs=need("jobs"), requirements=need("requirements"),
                          fit=need("fit"), resumes=need("resumes"), discovery=services.get("discovery"),
                          companies=services.get("companies"), compensation=services.get("compensation")))
        # The ordinary search is an application journey across public owners.
        # Discovery remains independently removable and acquisition-only on its
        # own; the complete product retains its existing public search identity.
        preparation_finalizer = features[-1].action_finalizers["preparation.run"]
        preparation_version = features[-1].action_versions["preparation.run"]
        for feature in features:
            if feature.name == "discovery":
                feature.actions["discovery.search"] = services["preparation"].search
                feature.action_finalizers["discovery.search"] = preparation_finalizer
                feature.action_versions["discovery.search"] = preparation_version
                feature.action_admissions["discovery.search"] = lambda run_id, payload, connection: services["preparation"].admit_search(
                    run_id, payload, runtime.settings.snapshot(connection), connection)
    if "jobs" in services:
        from jobctrl.extension_transport import initialize_extension_storage

        initialize_extension_storage(runtime)
        jobs = services["jobs"]
        if "fit" in services:
            jobs.bind_fit(services["fit"])
        if "discovery" in services:
            jobs.bind_crawler_settings(services["discovery"].get_crawler_settings)
            jobs.saved_refresh.discovery = services["discovery"]
        for feature in features:
            delete = getattr(feature.service, "delete_job_data", None)
            if feature.name != "jobs" and delete is not None:
                jobs.register_deletion_port(delete)
            after_delete = getattr(feature.service, "after_job_deletion", None)
            if feature.name != "jobs" and after_delete is not None:
                jobs.register_post_commit_deletion_port(after_delete, feature=feature.name)
    if "requirements" in services:
        for feature in features:
            delete = getattr(feature.service, "delete_requirement_data", None)
            if feature.name != "requirements" and delete is not None:
                services["requirements"].register_meaning_deletion_port(delete)
    application = Application(runtime, features)
    if "resumes" in services:
        services["resumes"].wording_refresh.admit = application.admit
        services["fit"].bind_score_publication(services["resumes"].wording_refresh.fit_published)
        def wording_changed(profile_id, achievement_id, approval_id, *, connection):
            services["resumes"].wording_refresh.enqueue(profile_id, achievement_id, approval_id, connection=connection)
            if "preparation" in services:
                services["preparation"].wording_drafts.approved(profile_id, achievement_id, approval_id, connection=connection)
        services["profile"].bind_wording_changes(wording_changed)
    if "preparation" in services:
        services["preparation"].bind_run_reader(application.action_run)
        services["preparation"].bind_action_admitter(application.admit)
        if not runtime.database.read_only:
            services["preparation"].wording_drafts.adopt_predecessor_waits()
    if "companies" in services and "contacts" in services:
        services["companies"].bind_confirmed_contacts(services["contacts"].connections.confirmed_for_employer)
    if "applications" in services:
        services["applications"].set_action_reader(application.list_runs, job_action_run_id=application.job_action_run_id)
        if "companies" in services:
            services["companies"].bind_response_history(services["applications"].feedback.response_history)
        if "interviews" in services:
            services["applications"].feedback.set_interview_preparation(services["interviews"].get_generation)
    return application
