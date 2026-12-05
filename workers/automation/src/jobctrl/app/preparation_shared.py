"""One durable assessment per vacancy and Profile, with one delivery per search.

The database is workspace-scoped. The ordinary feature write transaction fences
admission, election and publication across API/worker processes. Requirements
and Fit own their source checks, immutable artifacts and paid operation receipts.
"""

import asyncio
import hashlib
import json
import time

from jobctrl.app.contracts import ActionContext
from jobctrl.app.errors import AppError, ConflictError, NotFoundError
from jobctrl.app.model_capacity import wait_for_model_capacity
from jobctrl.app.model_custody import assert_retryable_owners, model_call_scope
from jobctrl.features.requirements import RequirementError, raise_application_error

SCHEMA = """
CREATE TABLE preparation_assessment_generations (
 vacancy_id TEXT NOT NULL, profile_id TEXT NOT NULL, generation BIGINT NOT NULL,
 posting_revision INTEGER NOT NULL, source_hash TEXT NOT NULL, posting_text_hash TEXT NOT NULL, input_key TEXT NOT NULL,
 action_run_id TEXT NOT NULL UNIQUE REFERENCES app_action_runs(run_id),
 predecessor_id TEXT REFERENCES app_action_runs(run_id),
 requirements_expected INTEGER, fit_expected INTEGER, accepted_requirements INTEGER,
 status TEXT NOT NULL, stage TEXT NOT NULL, error_code TEXT,
 PRIMARY KEY(vacancy_id,profile_id,generation)
);
CREATE TABLE preparation_assessment_requests (
 search_id TEXT NOT NULL, job_id TEXT NOT NULL, vacancy_id TEXT NOT NULL, profile_id TEXT NOT NULL,
 generation BIGINT NOT NULL, disposition TEXT NOT NULL,
 PRIMARY KEY(search_id,job_id),
 FOREIGN KEY(search_id,job_id) REFERENCES preparation_search_jobs(search_id,job_id),
 FOREIGN KEY(vacancy_id,profile_id,generation) REFERENCES preparation_assessment_generations(vacancy_id,profile_id,generation)
);
CREATE INDEX preparation_assessment_subscribers ON preparation_assessment_requests(vacancy_id,profile_id,generation);
"""


LANGUAGE_SKIPS = {'unsupported_language': 'unsupported_posting_language', 'language_undetermined': 'posting_language_undetermined'}


def _key(*parts):
    return 'shared:' + hashlib.sha256(json.dumps(parts, separators=(',', ':')).encode()).hexdigest()


def _wait():
    return {'done': False, 'wakeAt': time.time() + 2.0}


class SharedAssessments:
    def __init__(self, database, preparation):
        self.database = database
        self.preparation = preparation

    def _requirements(self, job, connection=None):
        try:
            return self.preparation.requirements.get_job_requirements(job, connection=connection)
        except NotFoundError:
            return None

    def _accepted(self, job, connection):
        requirements = self._requirements(job, connection)
        if not self.preparation.requirements.reusable_for_assessment(requirements, connection=connection):
            return None, None
        if requirements['status'] in LANGUAGE_SKIPS:
            return requirements, None
        fit = self.preparation.fit.get_job_fit(job, connection=connection, include_coverage=False)
        return requirements, fit['score'] if fit['current'] and fit['qualifications_current'] else None

    @staticmethod
    def _head(conn, vacancy, profile):
        return conn.execute("SELECT g.*, (a.payload_json::jsonb->'role_binding' IS NOT NULL) AS role_bound "
                            "FROM preparation_assessment_generations g JOIN app_action_runs a ON a.run_id=g.action_run_id "
                            "WHERE g.vacancy_id=? AND g.profile_id=? ORDER BY g.generation DESC LIMIT 1",
                            (vacancy, profile)).fetchone()

    def _input_key(self, posting, profile, prompt, conn):
        try:
            revision = self.preparation.profile.snapshot(profile, connection=conn).fact_semantics_version
        except NotFoundError:
            revision = None
        return _key(hashlib.sha256(posting['full_description'].encode()).hexdigest(), revision, prompt,
                    self.preparation.requirements.assessment_execution_policy())

    def subscribe(self, search, observed, conn, *, existing_delivery=False, role_binding=None):
        p = self.preparation
        profile = 'default'  # The Discovery action currently binds this Profile.
        job = observed.get('vacancy_id') or observed['job_id']
        posting = p.jobs.get_posting_snapshot(job, connection=conn)
        if not self.preparation.jobs.assessment_admissible(posting):
            return False
        request = p.checkpoints.request(search, connection=conn)
        existing = conn.execute('SELECT h.status FROM preparation_assessment_requests r JOIN preparation_search_jobs h USING(search_id,job_id) '
                                'WHERE r.search_id=? AND r.job_id=?', (search, job)).fetchone()
        if existing and existing['status'] != 'pending':
            return True
        if (not existing and not existing_delivery and
                conn.execute("SELECT count(*) FROM preparation_search_jobs WHERE search_id=? AND status<>'redirected'",
                             (search,)).fetchone()[0] >= request['limit']):
            return False
        prompt = request['refresh_catalog_prompt_version']
        input_key = self._input_key(posting, profile, prompt, conn)
        head = self._head(conn, job, profile)
        current_req, current_score = self._accepted(job, conn)
        current = current_req and (current_req['status'] in LANGUAGE_SKIPS or current_score is not None)
        active = bool(head and head['status'] == 'pending' and not p.run_reader(
            head['action_run_id'], connection=conn)['cancellationRequested'])
        same = bool(head and head['input_key'] == input_key)
        same_text = head and head['posting_text_hash'] == hashlib.sha256(posting['full_description'].encode()).hexdigest()
        if (active and (head['role_bound'] or role_binding)
                and (head['posting_revision'], head['source_hash']) != (posting['revision'], posting['source_hash'])):
            active = False
        bound_payload = {'role_binding': role_binding} if role_binding else {}
        if active and (same or same_text and head['stage'] == 'requirements'):
            disposition = 'joined'
        elif same_text and head['status'] == 'succeeded' and current:
            disposition = 'reused'
        else:
            generation = head['generation'] + 1 if head else 1
            predecessor = head['action_run_id'] if head else None
            owner = p.action_admitter('preparation.assess_discovered', {
                'shared': 'assessment', 'vacancy_id': job, 'profile_id': profile, 'generation': generation,
                'catalog_prompt_version': prompt, **bound_payload,
            }, connection=conn, idempotency_key=_key('assessment', job, profile, generation))['runId']
            conn.execute('INSERT INTO preparation_assessment_generations '
                         '(vacancy_id,profile_id,generation,posting_revision,source_hash,posting_text_hash,input_key,action_run_id,predecessor_id,status,stage) '
                         "VALUES(?,?,?,?,?,?,?,?,?,'pending','requirements')",
                         (job, profile, generation, posting['revision'], posting['source_hash'], hashlib.sha256(posting['full_description'].encode()).hexdigest(), input_key, owner, predecessor))
            # Unfinished subscribers follow the desired inputs. Finished searches retain their history.
            conn.execute('UPDATE preparation_assessment_requests r SET generation=?,disposition=\'joined\' '
                         'FROM preparation_search_jobs h WHERE h.search_id=r.search_id AND h.job_id=r.job_id '
                         "AND h.status='pending' AND r.vacancy_id=? AND r.profile_id=?", (generation, job, profile))
            conn.execute('UPDATE preparation_search_jobs h SET posting_revision=?,source_hash=? FROM preparation_assessment_requests r '
                         'WHERE h.search_id=r.search_id AND h.job_id=r.job_id AND r.vacancy_id=? AND r.profile_id=? '
                         "AND r.generation=? AND h.status='pending'", (posting['revision'], posting['source_hash'], job, profile, generation))
            head = self._head(conn, job, profile)
            disposition = 'reused' if current else 'started'
        generation = head['generation']
        if not existing:
            payload = {'shared': 'delivery', 'search_id': search, 'job_id': job, 'posting_revision': posting['revision'],
                       'source_hash': posting['source_hash'], **bound_payload}
            if not existing_delivery:
                receipt = p.action_admitter('preparation.assess_discovered', payload, connection=conn,
                                            idempotency_key=_key('deliver', search, job))
                p.checkpoints.add_handoff(payload, receipt['runId'], conn)
            conn.execute('INSERT INTO preparation_assessment_requests VALUES(?,?,?,?,?,?)',
                         (search, job, job, profile, generation, disposition))
        else:
            conn.execute('UPDATE preparation_assessment_requests r SET generation=?,disposition=? FROM preparation_search_jobs h '
                         'WHERE h.search_id=r.search_id AND h.job_id=r.job_id AND r.search_id=? AND r.job_id=? '
                         "AND h.status='pending' AND r.generation<>?", (generation, disposition, search, job, generation))
        if current_req is not None:
            self._project_requirements(search, job, head, current_req, conn)
        return True

    def cancel_children(self, search, connection):
        # Called inside the parent's Stop transaction. Only its last interested
        # requester can stop a shared provider operation. Other parents retain it.
        return [r[0] for r in connection.execute(
            'SELECT DISTINCT g.action_run_id FROM preparation_assessment_requests r '
            'JOIN preparation_assessment_generations g USING(vacancy_id,profile_id,generation) '
            'JOIN preparation_search_jobs h USING(search_id,job_id) '
            "WHERE r.search_id=? AND g.status='pending' AND NOT EXISTS ("
            'SELECT 1 FROM preparation_assessment_requests other JOIN preparation_search_jobs h2 USING(search_id,job_id) '
            'JOIN app_action_runs a ON a.run_id=other.search_id WHERE other.vacancy_id=r.vacancy_id AND other.profile_id=r.profile_id '
            'AND other.generation=r.generation AND other.search_id<>r.search_id '
            "AND h2.status='pending' AND a.status IN ('queued','running') AND a.cancellation_requested=0)", (search,))]

    @staticmethod
    def assert_retry_admissible(search, jobs, conn):
        # A stopped subscriber can rejoin an assessment that still serves
        # another search. Fence stopped or failed owners before spending a retry.
        owners = conn.execute(
            "SELECT DISTINCT g.action_run_id FROM preparation_assessment_requests r "
            "JOIN preparation_assessment_generations g ON g.vacancy_id=r.vacancy_id AND g.profile_id=r.profile_id "
            "AND g.generation<=r.generation JOIN app_action_runs a ON a.run_id=g.action_run_id "
            "WHERE r.search_id=? AND r.job_id=ANY(?::text[]) "
            "AND (g.status IN ('failed','cancelled') OR a.cancellation_requested=1)",
            (search, jobs),
        )
        assert_retryable_owners((_key(owner[0], stage) for owner in owners for stage in ("requirements", "fit")), conn)

    @staticmethod
    def links(search, conn):
        return [dict(row) for row in conn.execute(
            'SELECT r.job_id AS "jobId", r.vacancy_id AS "vacancyId", r.profile_id AS "profileId", '
            'r.generation,r.disposition,g.stage, CASE WHEN a.status=\'running\' AND g.requirements_expected IS NULL '
            'AND g.fit_expected IS NULL THEN \'queued\' ELSE a.status END AS "assessmentStatus", '
            'h.posting_revision AS "postingRevision",g.action_run_id AS "assessmentRunId", h.status '
            'FROM preparation_assessment_requests r JOIN preparation_assessment_generations g USING(vacancy_id,profile_id,generation) '
            'JOIN preparation_search_jobs h USING(search_id,job_id) JOIN app_action_runs a ON a.run_id=g.action_run_id '
            "WHERE r.search_id=? AND h.status<>'redirected' ORDER BY h.admitted_order", (search,))]

    def _vacancy(self, job, conn):
        return self.preparation.jobs.assert_assessment_source(job, vacancy_id=job, connection=conn)

    def _authority(self, owner, payload, conn):
        row = self._head(conn, payload['vacancy_id'], payload['profile_id'])
        if row is None or row['action_run_id'] != owner or row['generation'] != payload['generation']:
            raise ConflictError('A newer generation owns this vacancy assessment.')
        self.preparation.search_roles.assert_transferred_source(payload, conn)
        posting = self._vacancy(row['vacancy_id'], conn)
        if hashlib.sha256(posting['full_description'].encode()).hexdigest() != row['posting_text_hash']:
            raise ConflictError('The accepted vacancy or Profile inputs changed during this assessment.')
        return row

    def _pin(self, context, payload, stage):
        job = payload['vacancy_id']
        with self.database.transaction() as conn:
            row = self._authority(context.run_id, payload, conn)
            requirements, score = self._accepted(job, conn)
            if stage == 'requirements':
                if requirements:
                    return None
                snapshot = self._requirements(job, conn)
                expected = snapshot['revision'] if snapshot else 0
            else:
                if requirements is None:
                    raise ConflictError('The assessed requirements are no longer current.')
                conn.execute('UPDATE preparation_assessment_generations SET accepted_requirements=? WHERE action_run_id=?',
                             (requirements['revision'], context.run_id))
                subscribers = conn.execute('SELECT r.search_id FROM preparation_assessment_requests r JOIN preparation_search_jobs h USING(search_id,job_id) '
                                           "WHERE r.vacancy_id=? AND r.profile_id=? AND r.generation=? AND h.status='pending'",
                                           (job, row['profile_id'], row['generation'])).fetchall()
                for subscriber in subscribers:
                    self._project_requirements(subscriber[0], job, row, requirements, conn)
                if score is not None or requirements['status'] in LANGUAGE_SKIPS:
                    return None
                previous = self.preparation.fit.get_job_fit(job, connection=conn, include_coverage=False)['score']
                expected = previous['revision'] if previous else 0
            # Both operations recover the exact pre-call revision after a worker crash.
            column = 'requirements_expected' if stage == 'requirements' else 'fit_expected'
            return conn.execute(f'UPDATE preparation_assessment_generations SET {column}=COALESCE({column},?),stage=? '
                                f'WHERE action_run_id=? RETURNING {column}', (expected, stage, context.run_id)).fetchone()[0]

    async def assess(self, context, payload):
        owner, job = context.run_id, payload['vacancy_id']
        with self.database.connect() as conn:
            row = self._authority(owner, payload, conn)
            if predecessor := row['predecessor_id']:
                old = self.preparation.run_reader(predecessor, connection=conn)
                if old['status'] not in {'failed','cancelled','succeeded'}:
                    return _wait()
                owners = conn.execute('SELECT action_run_id FROM preparation_assessment_generations WHERE vacancy_id=? '
                                      'AND profile_id=? AND generation<?', (job, payload['profile_id'], payload['generation']))
                assert_retryable_owners((_key(prior[0], stage) for prior in owners for stage in ('requirements','fit')), conn)

        def cancelled():
            if context.cancelled():
                return True
            with self.database.connect() as conn:
                try:
                    self._authority(owner, payload, conn)
                except AppError:
                    return True
            return False

        try:
            for stage in ('requirements', 'fit'):
                expected = self._pin(context, payload, stage)
                if expected is None:
                    continue
                op = _key(owner, stage)
                context.heartbeat({'jobId': job, 'stage': stage})
                def report_wait(reason):
                    self.preparation.checkpoints.record_capacity_wait(owner, job, stage, reason)

                with model_call_scope(op, allow_settled_replacement=bool(row['predecessor_id'])), wait_for_model_capacity(
                    cancelled, lane='scoring' if stage == 'fit' else None, on_wait=report_wait,
                ):
                    if stage == 'requirements':
                        await self.preparation.requirements.refresh(job, expected_posting_revision=row['posting_revision'],
                            expected_revision=expected, operation_id=op, catalog_prompt_version=payload['catalog_prompt_version'],
                            cancelled=cancelled, heartbeat=context.heartbeat)
                    else:
                        await self.preparation.fit.assess_job(job, profile_id=row['profile_id'], expected_revision=expected,
                            reassess_stale=True, prepare_wording=False, prepare_coverage=False, operation_id=op,
                            recover_evidence_categories=True, cancelled=cancelled)
        except RequirementError as failure:
            raise_application_error(failure)
        except asyncio.CancelledError:
            if not context.cancelled():
                with self.database.connect() as conn:
                    self._authority(owner, payload, conn)
            raise
        with self.database.transaction() as conn:
            self._authority(owner, payload, conn)
            requirements, score = self._accepted(job, conn)
            if requirements is None or (score is None and requirements['status'] not in LANGUAGE_SKIPS):
                raise ConflictError('The shared assessment inputs changed before publication.')
            conn.execute("UPDATE preparation_assessment_generations SET status='succeeded',accepted_requirements=? WHERE action_run_id=?",
                         (requirements['revision'], owner))
        return {'done': True, 'result': {'vacancyId': job, 'generation': payload['generation']}}

    def verify_render(self, job, resume, revision, artifact, binding):
        with self.database.connect() as conn:
            self.preparation.resumes.assert_draft_reusable(job, resume, revision, artifact,
                                                          _draft_fit_binding=binding, connection=conn)

    def finalize(self, owner, status, code, conn):
        updated = conn.execute("UPDATE preparation_assessment_generations SET status=?,error_code=? WHERE action_run_id=? AND status='pending'",
                               (status, code, owner)).rowcount
        if updated or status != 'succeeded':
            return
        subscriber = conn.execute('SELECT r.search_id,r.job_id,g.action_run_id,a.payload_json::jsonb AS payload '
                                  'FROM preparation_assessment_requests r JOIN preparation_search_jobs h USING(search_id,job_id) '
                                  'JOIN preparation_assessment_generations g USING(vacancy_id,profile_id,generation) '
                                  'JOIN app_action_runs a ON a.run_id=h.action_run_id '
                                  "WHERE h.action_run_id=? AND h.status<>'redirected'", (owner,)).fetchone()
        if not subscriber:
            return
        p = self.preparation
        search, job = subscriber['search_id'], subscriber['job_id']
        p.search_roles.assert_transferred_source(subscriber['payload'], conn)
        posting = p.jobs.get_posting_snapshot(job, connection=conn)
        if self._follow_verified_vacancy(search, job, posting, conn):
            return
        self._vacancy(job, conn)
        evaluated = p.checkpoints.step(search, job, 'fit', connection=conn) or {}
        delivered = evaluated.get('result') or {}
        requirements, score = self._accepted(job, conn)
        if (delivered.get('assessmentRunId') != subscriber['action_run_id'] or requirements is None
                or (score is not None and delivered.get('revision') != score['revision'])
                or (score is None and (requirements['status'] not in LANGUAGE_SKIPS
                    or delivered.get('skip') != LANGUAGE_SKIPS[requirements['status']]))):
            raise ConflictError('The effective Fit changed during this search delivery.')
        rendered = p.checkpoints.step(search, job, 'render', connection=conn)
        if rendered and p._ready_search_render(rendered):
            result = rendered['result']
            prior = {'fit': evaluated, 'requirements': p.checkpoints.step(search, job, 'requirements', connection=conn)}
            binding = p._draft_fit_binding(job, p.checkpoints.request(search, connection=conn), prior)
            p.resumes.assert_draft_reusable(job, result['resume_id'], result['revision_id'], result['artifact_id'],
                                           _draft_fit_binding=binding, connection=conn)

    def _follow_verified_vacancy(self, search, member, posting, conn):
        """Transfer an active request after Jobs verified a shared opening.

        Preserve the originating action, its stage history and applications.
        The successor uses this search's existing policy. A second observation
        of the representative coalesces with its existing subscription.
        """
        vacancy = posting.get('vacancy_id') or posting['job_id']
        if vacancy == member:
            return False
        representative = self._vacancy(vacancy, conn)
        role_binding = self.preparation.search_roles.bind_redirect_source(search, posting, representative, conn)
        changed = conn.execute("UPDATE preparation_search_jobs SET status='redirected' WHERE search_id=? AND job_id=? "
                               "AND status<>'redirected'", (search, member)).rowcount
        if changed:
            self.preparation.checkpoints.finish_step(search, member, 'vacancy_redirect', 'succeeded',
                result={'vacancyId': vacancy}, connection=conn)
            if not self.subscribe(search, representative, conn, role_binding=role_binding):
                raise ConflictError('The verified opening could not take over this search request.')
            previous = conn.execute('SELECT request_json,targets_json FROM preparation_runs WHERE run_id=?', (search,)).fetchone()
            if previous['targets_json'] is not None:
                targets = list(dict.fromkeys(vacancy if job == member else job for job in json.loads(previous['targets_json'])))
                request = json.loads(previous['request_json'])
                if request.get('search_retry'):
                    request['job_ids'] = targets
                conn.execute('UPDATE preparation_runs SET targets_json=?,request_json=? WHERE run_id=?',
                             (json.dumps(targets), json.dumps(request, ensure_ascii=False, sort_keys=True, separators=(',', ':')), search))
        return True

    def redeliver_changes(self, search, conn):
        """Settle the parent's draft decisions against one final effective-Fit read.

        A correction can arrive after a child evaluated its cutoff but before
        the enclosing search finishes. Reuse the accepted assessment and give
        the revised decision its own durable delivery and composition operations.
        """
        p = self.preparation
        changed = False
        rows = conn.execute('SELECT r.job_id, h.action_run_id, h.status, h.posting_revision, h.source_hash, '
                            's.status AS fit_status, s.error_code AS fit_error_code, '
                            's.result_json,a.payload_json::jsonb AS payload '
                            'FROM preparation_assessment_requests r JOIN preparation_search_jobs h USING(search_id,job_id) '
                            'JOIN app_action_runs a ON a.run_id=h.action_run_id '
                            "JOIN preparation_steps s ON s.run_id=r.search_id AND s.job_id=r.job_id AND s.stage='fit' "
                            "WHERE r.search_id=? AND h.status IN ('failed','succeeded') AND s.result_json IS NOT NULL AND s.status IN ('skipped','succeeded','failed')",
                            (search,)).fetchall()
        for row in rows:
            job = row['job_id']
            previous = json.loads(row['result_json'])
            role_binding = row['payload'].get('role_binding')
            try:
                p.search_roles.assert_transferred_source(row['payload'], conn)
                posting = p.jobs.get_posting_snapshot(job, connection=conn)
                if self._follow_verified_vacancy(search, job, posting, conn):
                    changed = True
                    continue
                if not p.jobs.assessment_admissible(posting):
                    continue
                if role_binding is None:
                    # Even a replacement delivery belongs to the source this Search admitted.
                    p.search_roles.assert_admitted_source(search, job, conn)
            except AppError as error:
                if error.code != 'posting_source_changed' and not (role_binding
                        and error.code in {'vacancy_identity_changed', 'posting_assessment_inadmissible'}):
                    raise
                # Preserve the accepted Fit record and report this delivery
                # refusal for its member without discarding other results.
                if row['fit_status'] != 'failed' or row['fit_error_code'] != error.code:
                    p.checkpoints.finish_step(search, job, 'fit', 'failed', result=previous, error_code=error.code, connection=conn)
                if row['status'] != 'failed':
                    conn.execute("UPDATE preparation_search_jobs SET status='failed' WHERE search_id=? AND job_id=?", (search, job))
                continue
            if not previous.get('assessmentRunId'):
                continue
            # A settled delivery can revisit a score or cutoff for its admitted
            # source. A manually edited posting needs its own assessment request.
            if (posting['revision'], posting['source_hash']) != (row['posting_revision'], row['source_hash']):
                if row['fit_status'] != 'failed' or row['fit_error_code'] != 'revision_conflict':
                    p.checkpoints.finish_step(search, job, 'fit', 'failed', result=previous,
                                             error_code='revision_conflict', connection=conn)
                if row['status'] != 'failed':
                    conn.execute("UPDATE preparation_search_jobs SET status='failed' WHERE search_id=? AND job_id=?", (search, job))
                continue
            requirements, score = self._accepted(job, conn)
            if score is not None and previous.get('revision') == score['revision']:
                continue
            if requirements is not None and previous.get('skip') == LANGUAGE_SKIPS.get(requirements['status']) and previous.get('requirements_revision') == requirements['revision']:
                continue
            if row['status'] == 'failed' and score is None:
                continue
            payload = {'shared': 'delivery', 'search_id': search, 'job_id': job, 'posting_revision': posting['revision'],
                       'source_hash': posting['source_hash']}
            if role_binding:
                payload['role_binding'] = role_binding
            compose = p.checkpoints.step(search, job, 'compose', connection=conn)
            if compose and previous.get('revision') is not None:
                prior = {'fit': {'result': previous}, 'requirements': p.checkpoints.step(search, job, 'requirements', connection=conn)}
                binding = p._draft_fit_binding(job, p.checkpoints.request(search, connection=conn), prior)
                render = p.checkpoints.step(search, job, 'render', connection=conn)
                if committed := p.resumes.committed_search_draft(compose, render, binding, conn):
                    payload['committed_draft'] = committed
            receipt = p.action_admitter('preparation.assess_discovered', payload, connection=conn,
                                        idempotency_key=_key('redeliver', search, job, row['action_run_id']))
            conn.execute("UPDATE preparation_search_jobs SET status='pending',action_run_id=?,posting_revision=?,source_hash=? "
                         'WHERE search_id=? AND job_id=?', (receipt['runId'], posting['revision'], posting['source_hash'], search, job))
            conn.execute("DELETE FROM preparation_steps WHERE run_id=? AND job_id=? AND stage IN ('compose','render')", (search, job))
            self.subscribe(search, posting, conn, role_binding=role_binding)
            changed = True
        return changed

    def _project_requirements(self, search, job, generation, requirements, conn):
        origin = {'assessmentRunId': generation['action_run_id'], 'generation': generation['generation']}
        bound = {key: requirements[key] for key in ('revision','posting_revision','posting_hash')}
        result = {**origin, 'revision': requirements['revision'], 'postingRevision': requirements['posting_revision'],
                  'postingHash': requirements['posting_hash'], 'status': requirements['status']}
        self.preparation.checkpoints.project_shared_step(search, job, 'requirements', 'succeeded',
            {'expected_posting_revision': bound['posting_revision']}, result, conn)
        return origin, bound

    def _project(self, search, job, generation, requirements, score, conn):
        origin, bound = self._project_requirements(search, job, generation, requirements, conn)
        checkpoints = self.preparation.checkpoints
        skip = LANGUAGE_SKIPS.get(requirements['status'])
        if skip:
            summary = {**origin, 'skip': skip, 'requirements_revision': bound['revision']}
        else:
            summary = {**origin, 'score': score['score'], 'revision': score['revision'],
                       'undeterminedCount': len(score.get('undetermined_requirements') or []),
                       'correctionId': (score.get('correction') or {}).get('correction_id')}
        checkpoints.project_shared_step(search, job, 'fit', 'skipped' if skip else 'succeeded',
                                        {'_requirements_binding': bound}, summary, conn)

    async def deliver(self, context, payload):
        p = self.preparation
        search, job = payload['search_id'], payload['job_id']
        with self.database.transaction() as conn:
            if not conn.execute('SELECT 1 FROM preparation_search_jobs WHERE action_run_id=? AND search_id=? AND job_id=?',
                                (context.run_id, search, job)).fetchone():
                raise ConflictError('This search does not own the vacancy delivery.')
            if p.run_reader(search, connection=conn)['cancellationRequested']:
                raise AppError('search_cancelled', 'The search was stopped.', 409)
            row = conn.execute('SELECT g.* FROM preparation_assessment_requests r JOIN preparation_assessment_generations g '
                               'USING(vacancy_id,profile_id,generation) WHERE r.search_id=? AND r.job_id=?', (search,job)).fetchone()
            if row is None:
                raise ConflictError('The search has no shared assessment subscription.')
            p.search_roles.assert_transferred_source(payload, conn)
            posting = p.jobs.get_posting_snapshot(job, connection=conn)
            if self._follow_verified_vacancy(search, job, posting, conn):
                return {'done': True, 'result': {'searchId': search, 'jobId': job, 'vacancyId': posting['vacancy_id']}}
            if row['status'] == 'pending':
                return _wait()
            request = p.checkpoints.request(search, connection=conn)
            posting = self._vacancy(job, conn)
            requirements, score = self._accepted(job, conn)
            current = requirements is not None and (requirements['status'] in LANGUAGE_SKIPS or score is not None)
            same_input = self._input_key(posting, row['profile_id'], request['refresh_catalog_prompt_version'], conn) == row['input_key']
            same_source = posting['source_hash'] == row['source_hash']
            if not current and (row['status'] == 'succeeded' or not same_input or not same_source):
                # A Profile/source edit between a provider call and its final
                # CAS can reject that call. Advance every pending subscription
                # under the same write fence without requiring a new sighting.
                self.subscribe(search, posting, conn, role_binding=payload.get('role_binding'))
                return _wait()
            if row['status'] != 'succeeded' and not current:
                stage = row['stage']
                code = row['error_code'] or 'assessment_failed'
                failed_attempt = (p.requirements.refusal_receipt(job, _key(row['action_run_id'], stage), code, connection=conn)
                                  if stage == 'requirements' else None)
                if stage == 'requirements':
                    # The prior Fit remains in Job history. It is not a step
                    # of the replacement generation that failed Requirements.
                    conn.execute(
                        "DELETE FROM preparation_steps WHERE run_id=? AND job_id=? AND stage='fit' "
                        "AND result_json::jsonb->>'assessmentRunId'<>?",
                        (search, job, row['action_run_id']),
                    )
                    result = {**(failed_attempt or {}), 'assessmentRunId': row['action_run_id'],
                              'generation': row['generation']}
                    p.checkpoints.project_shared_step(search, job, stage, 'failed',
                        {'expected_posting_revision': row['posting_revision']}, result, conn, error_code=code)
                else:
                    p.checkpoints.finish_step(search, job, stage, 'failed', result=failed_attempt, error_code=code, connection=conn)
                failed = True
            else:
                failed = False
                self._project(search, job, row, requirements, score, conn)
        if failed:
            raise AppError(row['error_code'] or 'assessment_failed', 'The shared assessment needs attention.', 409)
        if request.get('prepare_search_drafts'):
            parent = ActionContext(search, context.request_id, lambda: context.cancelled() or p.run_reader(search)['cancellationRequested'], context.heartbeat)
            try:
                request = {**request, '_shared_delivery': True, '_committed_draft': payload.get('committed_draft')}
                failed = await p._run_job(parent, job, request, stages=('compose','render'))
            except AppError as error:
                if error.code in {'preparation_job_busy', 'search_draft_profile_advanced'}:
                    return _wait()
                raise
            except asyncio.CancelledError:
                if p.run_reader(search)['cancellationRequested']:
                    raise AppError('search_cancelled', 'The search was stopped.', 409) from None
                raise
            if failed:
                with self.database.transaction() as conn:
                    p.search_roles.assert_transferred_source(payload, conn)
                    posting = p.jobs.get_posting_snapshot(job, connection=conn)
                    if self._follow_verified_vacancy(search, job, posting, conn):
                        return {'done': True, 'result': {'searchId': search, 'jobId': job, 'vacancyId': posting['vacancy_id']}}
                raise AppError('preparation_partial', 'The Fit was delivered. The requested draft needs attention.', 409)
        return {'done': True, 'result': {'searchId': search, 'jobId': job, 'assessmentRunId': row['action_run_id']}}
