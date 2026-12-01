"""User-reviewed links to confirmed company identities and local reply sources."""

from __future__ import annotations

from jobctrl.app.errors import NotFoundError

from . import domain
from .domain import InvalidContact, StaleContact


class ContactConnections:
    def __init__(self, store, jobs, companies):
        self.store = store
        self.jobs = jobs
        self.companies = companies

    def _identity(self, job_id, connection):
        if self.companies is None:
            return None
        try:
            return self.companies.confirmed_identity(job_id, connection=connection)
        except NotFoundError:
            return None

    def _posting(self, job_id, connection):
        if self.jobs is None:
            raise NotFoundError("The Jobs feature is unavailable.")
        return self.jobs.get_posting_snapshot(job_id, connection=connection)

    def _current(self, record, contact, connection):
        if record is None or record["decision"] != "confirmed" or contact is None:
            return False
        return (record["source"]["contactFingerprint"] == domain.fingerprint(contact)
                and record["source"]["identity"] == self._identity(record["source"]["jobId"], connection))

    @staticmethod
    def _candidate(contact, job_id, employer):
        return contact["jobId"] == job_id or (bool(employer) and contact["employer"] == employer)

    def _reply_source(self, job_id, identity, contact, review, connection):
        direct = contact["jobId"] == job_id
        if not direct and not self._current(review, contact, connection):
            return None
        return {
            "kind": "user_pasted_reply", "contactRevision": contact["revision"],
            "contactFingerprint": domain.fingerprint(contact), "identity": identity,
            "connectionReviewId": None if direct else review["id"],
        }

    def confirmed_for_employer(self, company_id, job_ids, *, connection=None):
        eligible_jobs = set(job_ids)
        if not eligible_jobs:
            return []
        with self.store.read(connection) as session:
            contacts = []
            for review in session.connection_heads(company_id):
                source = review["source"]
                if source["jobId"] not in eligible_jobs or review["decision"] != "confirmed":
                    continue
                contact = session.contact(review["contactId"])
                if self._current(review, contact, session.connection):
                    contacts.append({
                        "contactId": contact["contactId"], "displayName": domain.detail(contact)["displayName"],
                        "reviewId": review["id"], "reviewedAt": review["recordedAt"],
                        "reviewedJobId": source["jobId"], "contactRevision": source["contactRevision"],
                        "companyLinkRevision": source["identity"]["linkRevision"],
                    })
            return contacts

    def read(self, job_id):
        with self.store.read() as session:
            posting = self._posting(job_id, session.connection)
            identity = self._identity(job_id, session.connection)
            employer = posting.get("company")
            reviews = session.connection_heads(identity["companyId"]) if identity else []
            contacts = {item["contactId"]: item for item in session.connection_candidates(job_id, employer)}
            by_contact = {item["contactId"]: item for item in reviews}
            for review in reviews:
                contact_id = review["contactId"]
                if contact_id not in contacts:
                    contact = session.contact(contact_id)
                    if contact is not None:
                        contacts[contact_id] = contact
            visible = []
            for contact_id, contact in contacts.items():
                review = by_contact.get(contact_id)
                current = self._current(review, contact, session.connection)
                candidate = bool(identity and self._candidate(contact, job_id, employer))
                reply_source = self._reply_source(job_id, identity, contact, review, session.connection)
                visible.append({
                    "contact": domain.summary(contact), "candidate": candidate,
                    "connection": review, "current": current,
                    "replyContextFingerprint": domain.fingerprint(reply_source) if reply_source else None,
                })
            return {"identity": identity, "contacts": visible, "replies": session.job_replies(job_id)}

    def history(self, job_id, contact_id):
        with self.store.read() as session:
            self._posting(job_id, session.connection)
            identity = self._identity(job_id, session.connection)
            if identity is None or session.contact(contact_id) is None:
                return []
            return session.connection_history(identity["companyId"], contact_id)

    def review(self, job_id, payload):
        if set(payload) != {"contactId", "expectedContactFingerprint", "expectedIdentity", "expectedReviewId", "decision"}:
            raise InvalidContact("The connection review must name the exact contact and employer identity.")
        decision = payload["decision"]
        if decision not in ("confirmed", "removed"):
            raise InvalidContact("Choose whether to confirm or remove this connection.")
        contact_id = self._identifier(payload, "contactId")
        with self.store.write() as session:
            posting = self._posting(job_id, session.connection)
            identity = self._identity(job_id, session.connection)
            if identity is None or domain.fingerprint(identity) != domain.fingerprint(payload["expectedIdentity"]):
                raise StaleContact("Review the current confirmed company identity before saving.")
            contact = self._contact(session, contact_id, payload["expectedContactFingerprint"])
            previous = session.connection_head(identity["companyId"], contact_id)
            source = {
                "jobId": job_id, "identity": identity,
                "contactEmployer": contact["employer"], "contactJobId": contact["jobId"],
                "contactRevision": contact["revision"], "contactFingerprint": domain.fingerprint(contact),
            }
            if previous and previous["decision"] == decision and previous["source"] == source:
                return previous
            if (previous["id"] if previous else None) != payload["expectedReviewId"]:
                raise StaleContact("This connection has changed. Review the current decision before saving.")
            if decision == "confirmed" and not self._candidate(contact, job_id, posting.get("company")):
                raise InvalidContact("Choose a contact linked to this job or with the same saved employer label.")
            if decision == "removed" and (previous is None or previous["decision"] == "removed"):
                raise InvalidContact("There is no connection decision to remove.")
            record = {
                "id": domain.new_id(), "contactId": contact_id, "decision": decision,
                "source": source, "recordedAt": domain.now(),
            }
            session.record_connection(record)
            self._notify(session, job_id)
            return record

    def record_reply(self, job_id, payload):
        if set(payload) != {"id", "contactId", "expectedContactFingerprint", "expectedContextFingerprint", "text", "supersedesId"}:
            raise InvalidContact("A pasted reply must include its text and reviewed contact context.")
        identifier = self._identifier(payload, "id")
        contact_id = self._identifier(payload, "contactId")
        supersedes_id = domain.job_id(payload["supersedesId"])
        text = payload["text"]
        if not isinstance(text, str) or not text.strip() or len(text) > 4000 or "\x00" in text:
            raise InvalidContact("Paste a reply of 1 to 4,000 characters.")
        with self.store.write() as session:
            self._posting(job_id, session.connection)
            earlier = session.job_reply(identifier)
            if earlier is not None:
                if (earlier["jobId"], earlier["contactId"], earlier["text"], earlier["supersedesId"],
                    earlier["source"]["contactFingerprint"], domain.fingerprint(earlier["source"])) != (
                        job_id, contact_id, text, supersedes_id, payload["expectedContactFingerprint"],
                        payload["expectedContextFingerprint"]
                    ):
                    raise StaleContact("This reply identity already belongs to a different capture.")
                return earlier
            contact = self._contact(session, contact_id, payload["expectedContactFingerprint"])
            identity = self._identity(job_id, session.connection)
            review = session.connection_head(identity["companyId"], contact_id) if identity else None
            source = self._reply_source(job_id, identity, contact, review, session.connection)
            if source is None or domain.fingerprint(source) != payload["expectedContextFingerprint"]:
                raise StaleContact("Review the current contact connection before recording a reply.")
            if supersedes_id is not None:
                prior = session.job_reply(supersedes_id)
                if (prior is None or prior["jobId"] != job_id or prior["contactId"] != contact_id
                        or session.reply_is_superseded(supersedes_id)):
                    raise StaleContact("Review the latest saved reply before correcting it.")
            record = {
                "id": identifier, "jobId": job_id, "contactId": contact_id, "supersedesId": supersedes_id,
                "text": text, "recordedAt": domain.now(), "contactDisplayName": domain.summary(contact)["displayName"],
                "source": source,
            }
            session.record_reply(record)
            self._notify(session, job_id)
            return record

    def delete_job_data(self, job_id, connection=None):
        with self.store.write(connection) as session:
            session.delete_job_replies(job_id)
            self._notify(session, job_id)

    @staticmethod
    def _contact(session, contact_id, fingerprint):
        record = session.contact(contact_id)
        if record is None:
            raise NotFoundError("The selected saved contact no longer exists.")
        if domain.fingerprint(record) != fingerprint:
            raise StaleContact("The saved contact changed. Review its latest version before saving.")
        return record

    @staticmethod
    def _identifier(payload, name):
        identifier = domain.job_id(payload[name])
        if identifier is None:
            raise InvalidContact("A canonical identifier is required.")
        return identifier

    @staticmethod
    def _notify(session, job_id):
        session.event("ContactConnectionsChanged", job_id, {"jobId": job_id})
