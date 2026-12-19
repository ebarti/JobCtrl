# Observability and Model Accounting

Operational status, durable model receipts and diagnostic telemetry are
separate from canonical feature state. The Python transformation is in progress:
this page identifies the current source boundaries and target privacy rules,
not completed telemetry or provider coverage.

## Model receipts and spend

The Python `app/model.py` gateway records operation, provider/model, lane,
prompt version, input fingerprint, receipt identity, timing, status and available
usage. A feature validates and binds a receipt to its own source revisions before
accepting a semantic result; a receipt alone does not approve a document or
external action. Lane and spend admission precede provider work.

The gateway distinguishes provider-reported values where available,
`sdk_estimate` values and estimates from explicitly configured model prices.
The Claude SDK's dollar total is an SDK estimate, not a billed provider total;
its receipt records SDK/version provenance and leaves an unknown CLI version
null. A transport interruption can leave provider execution or spend uncertain;
the gateway retains that uncertainty rather than inventing zero cost.
A call known to fail before dispatch is distinct from a call with unknown
provider execution. Unresolved accounting can block subsequent budgeted work.
A Codex `turn/completed` observation for the exact native thread and turn
can establish an unsuccessful terminal execution even when the provider
supplies no tokens or cost. The gateway commits that execution observation
with the failed receipt and retains missing metering as unavailable. A lost
stream without a matching terminal observation remains unresolved, even if a
usage sample arrived before the stream failed.
Before opening a Codex generation thread, the native adapter checks the
workspace's saved account and requests one managed refresh if the account is
absent. An unavailable account stops before dispatch. The explicit credential
verification action remains available to reuse a supported Codex CLI login.
When the provider adapter supplies a sanitized failure, the local gateway log
records the receipt ID, error category and code, HTTP status when available,
and whether provider execution started. Codex terminal diagnostics can also
record the exact turn status and allowlisted upstream error type, code and
output-schema validation layer. A bound upstream refusal and a lost stream
have distinct diagnostics when the provider supplies that evidence. The log
excludes raw exception text and leaves uncertain accounting unresolved.
Consult `app/model.py` and [settings](../user/configuration.md) for current
availability and policy; controlled-provider tests do not prove actual provider
billing or semantic accuracy.

For a Codex subscription with a weekly limit, the gateway binds account
observations to the workspace, the account binding and the provider's actual
weekly window. Admission stores the settings revision and its observation with
the model receipt. The gateway retains each binding's last usage and reset
while its window remains active. A contradictory reading cannot lower usage
or clear a refusal of included usage. Only a consistent window with explicit
permission clears that refusal. Other bindings remain private to admission.
One workspace serializes affected Codex dispatches. A check
during a running call can request interruption. Any usage still unsettled
retains that status across restart. Per-thread credit estimates and total
account usage have different units and ownership. The public usage read
exposes each policy's measurement status. [Codex weekly limits](../user/configuration.md#codex-weekly-limits).

Durable job preparation tracks grouped coverage by Profile achievement and
wording authoring by the Profile origin. Each receipt belongs to its preparation
stage and retains the exact input fingerprint. An interrupted Search stage
reuses results already recorded under that stage. An explicit preparation retry
checks the earlier stage and its child receipts for unsettled calls before
admission.

An explicit saved-job reassessment can replace the qualification keys held by
one retired Fit request. The application requires the exact failed preparation
action, job, receipt, current saved sources and original literal-citation
request digest. The user must acknowledge that this starts a new assessment
and the previous provider usage remains unknown. The gateway compares and
replaces only the reviewed shared keys in the transaction that admits the new
call. The old action, receipt, tokens and cost are retained. The usual daily,
weekly and scoring-lane gates still apply. Diagnostic log lines cannot
retroactively settle a model receipt.

## Local operations telemetry

Action/run identity, status, cancellation, committed event IDs and feature-owned
receipts support local operations. They must distinguish requested cancellation,
terminal completion and an ambiguous external effect. A progress or health
probe cannot fabricate a receipt or prove an external send. Operational views
contain bounded allowlisted metadata rather than raw inputs, credentials,
documents, mail bodies, paths or exception text.

## Diagnostic export

Existing opt-in OpenTelemetry/Langfuse capability is part of the retained
baseline, but its wiring and privacy on the transformed Python candidate require
integrated verification. Do not infer active spans, trace propagation, exporter
availability or hosted-provider cost from legacy JSON-RPC instrumentation.
Any enabled export must be disableable and privacy-bounded; prompts,
completions, Profile evidence, job descriptions and generated documents must not
be exported as general telemetry. Diagnostic spans do not replace canonical
source, decision or review records.

## Verification

Exercise model admission, failure, source binding, resolved and unresolved spend,
redacted operations and configured export through real target entry points with
owned synthetic state. Separately verify live provider and installed-runtime
behavior before making those claims. See [Python journey ledger](../developer/qa/python-journeys.md)
and [security](../developer/security.md).

### Codex run usage estimates

The activity run detail joins model receipts by the durable run ID recorded
at admission. A receipt reused from an earlier run adds no tokens or quota
usage to the new run. Historical runs without these links have no run-level
meter. An unresolved token component stays unavailable.

For a signed-in Codex subscription, JobCtrl can collect read-only weekly
account observations around a run's model calls using the existing login.
The provider's estimated thread microcredits supply the JobCtrl numerator.
Calibration uses at least two nonoverlapping intervals from other successful
local calls within the same verified account and Codex weekly window. Each
interval includes the credits for contiguous calls even when the displayed
percentage stays flat. An interval needs at least two percentage points of
movement below 100% and excludes any other recorded Codex calls. The median
observed percentage change per microcredit supplies the estimate. The
displayed spread is the range across those samples.
Outside clients, quota reporting delay and rounding can still affect all
samples. The estimate never supplies the exact allowance denominator or a
value for enforcement.

Credential refresh preserves a subscription binding when the saved workspace
account and user are unchanged. Neither raw identifier nor credential
material appears in run details or the usage ledger. A running Codex call
checks for policy changes even when it started with the reserve disabled.
It requests best-effort interruption if the newly enabled policy blocks it.

The optional estimated weekly stop uses the same calibration intervals,
with the highest observed conversion rather than the median used in Run
detail. The gateway counts each eligible receipt once for the verified
account and weekly window and serializes protected calls. Unknown receipts
that could belong to the window, missing estimates, and missing calibration
block admission. Conversion changes and provider reporting lag affect the
estimate. No provider-side reservation applies to an in-flight turn.
