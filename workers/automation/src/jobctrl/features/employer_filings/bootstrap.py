"""Compose the local employer filing service with the confirmed Companies port."""

from jobctrl.app.contracts import Feature
from jobctrl.features.employer_filings.service import SCHEMA, EmployerFilings


def build_feature(runtime, *, companies):
    runtime.database.initialize_feature("employer_filings", SCHEMA)
    return Feature(name="employer_filings", service=EmployerFilings(runtime.database, companies))
