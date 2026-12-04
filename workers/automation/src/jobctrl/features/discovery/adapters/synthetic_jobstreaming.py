"""Owned loopback transports for real pinned-SDK integration journeys.

Only transport addresses/authentication are configured. SDK request construction,
parsing, events, limits, cancellation and checkpoint implementation remain real.
"""

import os
from urllib.parse import urlsplit, urlunsplit

from jobctrl.app.errors import AppError
from jobctrl.app.synthetic import synthetic_boundary


def controlled_registry(workspace):
    endpoint = os.environ.get("JOBCTRL_JOBSTREAMING_PROVIDER_ENDPOINT")
    if not endpoint:
        return None
    owner = synthetic_boundary(workspace, endpoint)
    if owner is None:
        raise AppError("synthetic_boundary_unowned", "The SDK transport requires an owned synthetic workspace.", 503)
    from jobstreaming import AdapterRegistry
    from jobstreaming.indeed import Indeed
    from jobstreaming.linkedin import LinkedIn
    from jobstreaming.ziprecruiter import ZipRecruiter

    access = os.environ.get("JOBCTRL_E2E_BOARD_ACCESS")

    def use_loopback(adapter, *, linkedin=False, ziprecruiter=False):
        loopback = urlsplit(endpoint)
        wrapped = set()

        def attach(session):
            if id(session) in wrapped:
                return session
            wrapped.add(id(session))
            native_request = session.request

            def request(method, url, **kwargs):
                parts = urlsplit(url)
                if linkedin:
                    url = endpoint + "/linkedin" + urlunsplit(("", "", parts.path, parts.query, ""))
                elif ziprecruiter and parts.netloc == "www.ziprecruiter.com" and parts.path == "/jobs/j":
                    url = endpoint + "/ziprecruiter" + urlunsplit(("", "", parts.path, parts.query, ""))
                elif parts.netloc != loopback.netloc or not parts.path.startswith(loopback.path + "/"):
                    raise AppError("synthetic_boundary_unowned", "The SDK request must stay on the synthetic listener.", 503)
                kwargs["allow_redirects"] = False
                response = native_request(method, url, **kwargs)
                if linkedin:
                    wire, final = urlsplit(url), urlsplit(response.url)
                    if (wire.scheme, wire.netloc, wire.path) == (final.scheme, final.netloc, final.path):
                        # The SDK still owns the public listing identity. Restore
                        # the logical URL only for the exact owned transport path.
                        response.url = response.final_url = parts._replace(query=final.query).geturl()
                return response

            session.request = request
            session.headers.update({"Authorization": "Bearer " + owner["token"]})
            return session

        attach(adapter.session)
        register = adapter.track_transport
        adapter.track_transport = lambda session: attach(register(session))
        return adapter

    def indeed(**kwargs):
        if access == "jobstreaming-tls-failure":
            kwargs["ca_cert"] = "synthetic-private-ca.pem"
        adapter = Indeed(api_key=owner["token"], **kwargs)
        adapter.api_url = endpoint + "/indeed"
        if access == "jobstreaming-indeed-missing":
            adapter.api_key = None
        return use_loopback(adapter)

    def zip_recruiter(**kwargs):
        authorized = access == "jobstreaming-indeed-missing"
        adapter = ZipRecruiter(authorization="Bearer " + owner["token"] if authorized else None, **kwargs)
        # Normally leave this board unconfigured to exercise the SDK refusal.
        # All SDK origins are still confined even if its request order changes.
        if not authorized:
            adapter.authorization = None
        adapter.api_url = endpoint + "/ziprecruiter"
        return use_loopback(adapter, ziprecruiter=True)

    def linkedin(**kwargs):
        return use_loopback(LinkedIn(**kwargs), linkedin=True)

    registry = AdapterRegistry()
    registry.register("indeed", indeed)
    registry.register("linkedin", linkedin)
    registry.register("zip_recruiter", zip_recruiter)
    return registry
