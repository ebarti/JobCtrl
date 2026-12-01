---
description: "Interpret the structured JobCtrl doctor and setup readiness report."
---

# Doctor diagnostic coverage

`jobctrl doctor --json` executes the same setup-status handler as
`GET /v1/setup/status` using an in-process application for the selected
workspace. The CLI does not need a listening HTTP server. Both entry points
need an admitted workspace database. CLI bootstrap errors have a typed error
and a nonzero exit. An HTTP process that cannot bootstrap cannot serve this
report. A report with `ok: true` can contain unavailable or blocked checks.

| Check ID | Meaning |
| --- | --- |
| `profile` | `ready` reports a readable snapshot with its revision and counts for roles, evidence sources and explicit attestations. `missing` reports the snapshot error and `disabled` reports a disabled Profile feature. |
| `postgresql` | `ready` means PostgreSQL passed application bootstrap and workspace identity admission. A bootstrap failure prevents a report instead of producing an `unavailable` row. |
| `dbos` | `ready` means the workflow-status relation was visible in the configured system schema. `unavailable` means that observation failed or the relation was absent. The row also reports `available`, `engine` and `systemSchema`. |
| `worker` | `healthy` requires a fresh heartbeat, matching live process identity and workspace/build, registered DBOS queues and the expected workflow version. `unavailable` includes the observed reason, such as a missing worker, an incompatible worker or unavailable workflow service. This check does not enqueue a workflow. |
| `model-policy` | `enabled` or `disabled` reflects settings. This row reports the default provider, daily budget and lane token/concurrency limits. |
| `model-accounting` | `blocked` means a positive monetary cap is configured without available accounting for the selected provider/model. `ready` means accounting is available or no positive monetary cap requires it. Read `available`, `costSource` and `pricingQuote` for the underlying capability. |
| `telemetry` | `configured` means both Langfuse credential environment variables are present. `disabled` means at least one is absent. Both return `configuration_only_no_export_probe`. |

`providers`, `browserCapabilities`, `llmSpend` and `externalActions` are
separate response fields. Provider entries describe local credential and runtime
readiness. Browser entries report local executable and capability state. Spend
reports the application's recorded accounting. The external-action policy
describes exact-payload approval and reconciliation requirements.

Qualify configured providers with a separately authorized live request using
the selected model and effort. Qualify browser launch, rendering, durable
dispatch and recovery through their normal product entry points. Telemetry
export and acquisition from job boards need their own observations. Source
checks cannot establish the capabilities available in an installed payload or
in a particular native credential store.

## Observed CLI and HTTP behavior

On source `875b5886b`, macOS 27.2.1 arm64, CPython 3.12.12 and
PostgreSQL 17.12, an owned workspace with a loopback provider catalog returned
the same seven check statuses and worker details from both entry points.

| Observed state | PostgreSQL | DBOS | Worker | Telemetry |
| --- | --- | --- | --- | --- |
| Fresh database, worker absent | `ready` | `unavailable` | `unavailable` | `disabled` |
| Worker started | `ready` | `ready` | `healthy` | `disabled` |
| Worker killed | `ready` | `ready` | `unavailable` | `disabled` |
| API restarted, new worker PID, dummy telemetry keys | `ready` | `ready` | `healthy` | `configured` |

Both unavailable worker rows gave `worker_unavailable`. Profile was
`missing`, the policy was `enabled`, and accounting reported `ready`
without a positive monetary cap in all four states. The CLI returned the
degraded report with the HTTP server stopped. A missing database URL refused
with exit 1 and `database_url_required`.

Use an owned synthetic workspace for failure and recovery testing. See
[Reliability & QA](../../local-reliability-qa.md) and
[Python application journeys](python-journeys.md).
