# Decisions (ADRs)

This is JobCtrl's log of Architecture Decision Records (ADRs): short, dated,
append-only notes on why the codebase is shaped the way it is. Once written, an
entry stays verbatim — a reversed decision earns a new entry that supersedes the
old one, and later refinements are appended inline as dated amendments.

**Read this if** you are about to make an architectural change and want to know
what was already decided, when, and why — or you are reviewing a change against
prior decisions.

The index below groups the records by area; the records themselves follow in
chronological order. For the full inventory of every plan and spec that produced
these decisions — tracked plans and the untracked private planning corpus — see
the Historical Spec Ledger in `plans/README.md`.

**Transformation precedence (2026-11-06):** the accepted
[Python modular application decision](#_2026-11-06-python-modular-application-and-approved-wording-composition)
supersedes the affected historical runtime, ownership, tailoring and verification
decisions listed in that entry. Those earlier entries remain historical; their
`accepted` status at the time is not evidence that the old architecture remains
the target. The transformation is under implementation and has not yet proved
integrated parity.

## Index

**Product strategy & repository shape**

- [Requirement-Led Current Wording And Proposed Revisions](#_2026-11-11-requirement-led-current-wording-and-proposed-revisions) · 2026-11-11
- [Python Modular Application And Approved-Wording Composition](#_2026-11-06-python-modular-application-and-approved-wording-composition) · 2026-11-06

- [Local-First Before SaaS Hardening](#_2026-05-01-local-first-before-saas-hardening) · 2026-05-01
- [TypeScript Product API, Python Workers](#_2026-05-01-typescript-product-api-python-workers) · 2026-05-01
- [pnpm Workspace With Python Automation Worker](#_2026-05-04-pnpm-workspace-with-python-automation-worker) · 2026-05-04
- [Desktop Packaging Decision Pending Owner TTFV Evidence](#_2026-07-06-desktop-packaging-decision-pending-owner-ttfv-evidence) · 2026-07-06
- [Bundled JobCtrl Distribution With One Public Command](#_2026-07-10-bundled-jobctrl-distribution-with-one-public-command) · 2026-07-10

**Local API & runtime**

- [Agent Runtime Kit Owns Provider Execution](#_2026-10-21-agent-runtime-kit-owns-provider-execution) · 2026-10-21
- [Fastify For The Local API](#_2026-05-02-fastify-for-the-local-api) · 2026-05-02
- [Loopback API Binding By Default](#_2026-05-02-loopback-api-binding-by-default) · 2026-05-02
- [Stage State Is The Operational Source Of Truth](#_2026-05-02-stage-state-is-the-operational-source-of-truth) · 2026-05-02
- [Copyable Commands Stay, Buttons Use Structured Actions](#_2026-05-03-copyable-commands-stay-buttons-use-structured-actions) · 2026-05-03
- [Pipeline Operations Use Immutable Execution Lineage And Privacy-Safe Runtime Telemetry](#_2026-07-14-pipeline-operations-use-immutable-execution-lineage-and-privacy-safe-runtime-telemetry) · 2026-07-14

**Backend domain model (DDD + hexagonal)**

- [Bounded Cold-Search Cohort Preparation](#_2026-11-17-bounded-cold-search-cohort-preparation) · 2026-11-17
- [DDD + Hexagonal Architecture Adopted](#_2026-05-06-ddd-hexagonal-architecture-adopted) · 2026-05-06
- [Per-Aggregate Repositories](#_2026-05-06-per-aggregate-repositories) · 2026-05-06
- [In-Process EventPublisher + Read-Model Projections](#_2026-05-06-in-process-eventpublisher-read-model-projections) · 2026-05-06
- [JSON-RPC 2.0 for the TS API ↔ Python Worker](#_2026-05-06-json-rpc-2-0-for-the-ts-api-↔-python-worker) · 2026-05-06
- [Stable Job Identity And Human-Approved Feedback Learning](#_2026-07-29-stable-job-identity-and-human-approved-feedback-learning) · 2026-07-29
- [Contact and Outreach Bounded Context With No Auto-Send](#_2026-07-06-contact-and-outreach-bounded-context-with-no-auto-send) · 2026-07-06

**Frontend architecture**

- [React With Vite For The Frontend](#_2026-05-02-react-with-vite-for-the-frontend) · 2026-05-02
- [TanStack Family Adopted For The Frontend](#_2026-05-06-tanstack-family-adopted-for-the-frontend) · 2026-05-06
- [Frontend Hexagonal Ports With Local + Hosted Adapters Named](#_2026-05-06-frontend-hexagonal-ports-with-local-hosted-adapters-named) · 2026-05-06
- [SSE Realtime Via `GET /v1/events/stream` + Invalidation Router](#_2026-05-06-sse-realtime-via-get-v1-events-stream-invalidation-router) · 2026-05-06
- [View-vs-Context Dichotomy + 1:1 Backend Bounded-Context Mirror](#_2026-05-06-view-vs-context-dichotomy-1-1-backend-bounded-context-mirror) · 2026-05-06
- [shadcn Rhea/Base Wrappers Are The Frontend Primitive Boundary](#_2026-07-15-shadcn-rheabase-wrappers-are-the-frontend-primitive-boundary) · 2026-07-15
- [Saved Table Views Stay Client-Persisted Templates](#_2026-07-05-saved-table-views-stay-client-persisted-templates) · 2026-07-05
- [Daily Digest Stays Local And Explicitly Acknowledged](#_2026-07-05-daily-digest-stays-local-and-explicitly-acknowledged) · 2026-07-05

**Orchestration & workflow reliability (Temporal)**

- [Collapse `apply_runs` into the Temporal workflow run](#_2026-05-07-collapse-apply-runs-into-the-temporal-workflow-run) · 2026-05-07
- [Temporal Loop Closure — Finalize Activities + Describe Reconciler, Deterministic Workflow IDs](#_2026-07-03-temporal-loop-closure-—-finalize-activities-describe-reconciler-deterministic-workflow-ids) · 2026-07-03
- [DiscoverWorkflow And Default-Off Temporal Schedules](#_2026-07-03-discoverworkflow-and-default-off-temporal-schedules) · 2026-07-03
- [One Temporal Execution Path For Long-Running Work](#_2026-07-03-one-temporal-execution-path-for-long-running-work) · 2026-07-03
- [Heavy Sync RPC Handlers Become Workflows](#_2026-07-03-heavy-sync-rpc-handlers-become-workflows) · 2026-07-03
- [Classified Errors Drive Temporal Retry; Bounded Attempts](#_2026-07-03-classified-errors-drive-temporal-retry-bounded-attempts) · 2026-07-03
- [Per-Job JobPreparationWorkflow Replaces The Preparation Queue](#_2026-07-03-per-job-jobpreparationworkflow-replaces-the-preparation-queue) · 2026-07-03
- [Score-As-You-Discover Streaming In DiscoverWorkflow](#_2026-07-05-score-as-you-discover-streaming-in-discoverworkflow) · 2026-07-05

**Scoring, materials & tailoring**

- [Resume Tailoring Quality Is A Product System, Not Prompt Wording](#_2026-06-03-resume-tailoring-quality-is-a-product-system-not-prompt-wording) · 2026-06-03
- [Employer Analysis Via A 3-SDK Agent Ensemble](#_2026-06-09-employer-analysis-via-a-3-sdk-agent-ensemble) · 2026-06-09
- [Generated-Materials Audit Is Served From Canonical Provenance Rows](#_2026-06-09-generated-materials-audit-is-served-from-canonical-provenance-rows) · 2026-06-09
- [Requirement-Fit Ledger — Scores Resolve From Weighted Requirement Fit](#_2026-06-15-requirement-fit-ledger-—-scores-resolve-from-weighted-requirement-fit) · 2026-06-15
- [HTML/CSS Resume Rendering Replaces LaTeX](#_2026-06-24-html-css-resume-rendering-replaces-latex) · 2026-06-24
- [Requirement-Led Resume Tailoring](#_2026-06-30-requirement-led-resume-tailoring) · 2026-06-30
- [Career Evidence Map Is An Operations Read Model Over Existing Facts](#_2026-07-05-career-evidence-map-is-an-operations-read-model-over-existing-facts) · 2026-07-05
- [Interview Preparation Is Grounded, Gated, Generation-Versioned Material](#_2026-07-05-interview-preparation-is-grounded-gated-generation-versioned-material) · 2026-07-05

**Discovery & compensation**

- [Saved role targets govern discovery admission](#_2026-11-19-saved-role-targets-govern-discovery-admission) · 2026-11-19
- [Compensation Is Warning-Only Evidence From Reported Company-Role Observations](#_2026-06-20-compensation-is-warning-only-evidence-from-reported-company-role-observations) · 2026-06-20
- [Cross-Source Deduplication By Content Identity](#_2026-07-02-cross-source-deduplication-by-content-identity) · 2026-07-02
- [Caller-Owned Search Units Make JobStreaming Resumable](#_2026-07-17-caller-owned-search-units-make-jobstreaming-resumable) · 2026-07-17

**Apply safety & outcomes**

- [Application-Outcome Feedback Loop With Bounded Gmail Ingestion](#_2026-06-01-application-outcome-feedback-loop-with-bounded-gmail-ingestion) · 2026-06-01
- [At-Most-Once Apply With Binding Approval Gate](#_2026-07-03-at-most-once-apply-with-binding-approval-gate) · 2026-07-03
- [Confirmed Facts And Canonical Identity Gate Repeat Applications](#_2026-07-20-confirmed-facts-and-canonical-identity-gate-repeat-applications) · 2026-07-20
- [Keep Final Browser Submit Below The Page-Reading Model](#_2026-07-29-keep-final-browser-submit-below-the-page-reading-model) · 2026-07-29

**Data durability & spend**

- [SQLite Backup Command + Schema-Version Guard](#_2026-07-02-sqlite-backup-command-schema-version-guard) · 2026-07-02
- [Source Startup Preserves Temporal History Identity](#_2026-10-29-source-startup-preserves-temporal-history-identity) · 2026-10-29
- [Local LLM Spend Ceiling](#_2026-07-03-local-llm-spend-ceiling) · 2026-07-03

## 2026-11-25: Local PostgreSQL and DBOS

The source candidate uses one local PostgreSQL database per workspace for
application tables and DBOS system tables. Acceptance and durable enqueue share
a transaction. Stable action identities, cancellation, external-effect fences,
model accounting and accepted artifacts remain feature-owned. The current
Python SQLite workspace is the supported import source; a consistent snapshot,
staged verification and preserved source are required. Predecessor Temporal
history is retained but is not replayed. This supersedes earlier SQLite and
Temporal runtime decisions where they conflict; those entries remain historical.
The [migration plan](plans/2026-11-25-postgres-dbos.md) defines proof gates;
source changes alone do not establish a release or live migration.

## 2026-05-01: Local-First Before SaaS Hardening

Status: accepted

Decision: validate JobCtrl as a reliable local product before building hosted
multi-tenant infrastructure.

Rationale:

- the automation loop is the core product risk
- local SQLite and local artifacts already exist
- hosted auth, billing, tenancy, object storage, and deployment would distract
  from proving the workflow

Consequences:

- local data remains in `~/.jobctrl`
- SaaS hardening belongs in `docs/backlog.md`
- local safety and reliability tests gate near-term work

## 2026-05-01: TypeScript Product API, Python Workers

Status: accepted

Decision: use a TypeScript product API for frontend-facing local JSON contracts
and keep Python for automation workers.

Rationale:

- the frontend and product API benefit from shared TypeScript contracts
- Python already owns the automation implementation
- this avoids rewriting discovery, scoring, tailoring, PDF, and apply logic
  before the product is locally validated

Consequences:

- `apps/api` owns the local TypeScript API
- `packages/contracts` owns shared DTOs and schemas
- `packages/api-client` owns typed API transport
- `workers/automation/src/jobctrl` remains the automation engine

## 2026-05-02: Fastify For The Local API

Status: accepted

Decision: use Fastify for the local TypeScript API.

Rationale:

- small local service surface
- fast startup
- straightforward route registration
- compatible with schema-first request/response validation

Consequences:

- do not introduce SaaS-scale framework structure yet
- revisit the framework only if hosted product modules require it

## 2026-05-02: React With Vite For The Frontend

Status: accepted

Decision: use React with Vite for the local web UI.

Rationale:

- existing UI complexity has outgrown generated Python strings
- React gives a cleaner path for dashboard, jobs, artifacts, profile, and style
  editing flows
- Vite keeps local development fast

Consequences:

- Node.js `>=22.13.0` is required by the source web dependency graph
- `apps/web` owns the React app
- `pnpm test` must include web typecheck and build

## 2026-05-02: Loopback API Binding By Default

Status: accepted

Decision: the local TypeScript API refuses non-loopback bind hosts unless the
user explicitly opts in.

Rationale:

- the API exposes local job, profile, and artifact metadata
- CORS does not protect against non-browser clients on the same network

Consequences:

- default host is `127.0.0.1`
- remote bind requires `JOBCTRL_API_ALLOW_REMOTE_BIND=1`

## 2026-05-02: Stage State Is The Operational Source Of Truth

Status: accepted

Decision: `job_stage_states` should drive UI/API truth, retries, next
actions, failure state, and blocked state.

Rationale:

- wide nullable columns made stage progress hard to inspect and retry
- per-stage state makes failures actionable
- legacy fields remain useful for migration and fallback

Consequences:

- read paths materialize and hydrate stage rows
- retry operations target one stage
- tests must cover legacy-to-explicit state parity

## 2026-05-03: Copyable Commands Stay, Buttons Use Structured Actions

Status: accepted

Decision: keep copyable CLI commands in the UI, but make primary action buttons
call structured local action endpoints.

Rationale:

- copyable commands are useful for transparency and manual debugging
- button behavior should not depend on shell parsing
- long-running actions need explicit action status

Consequences:

- local UI actions use TypeScript API action endpoints
- Python action wrappers return structured JSON-safe results

## 2026-05-04: pnpm Workspace With Python Automation Worker

Status: accepted

Decision: organize the repository as a pnpm TypeScript workspace with runnable
apps under `apps/`, shared TypeScript packages under `packages/`, and the
Python automation worker under `workers/automation`.

Rationale:

- the product surface is now a TypeScript frontend plus local TypeScript API
- pnpm workspace filters make package ownership and commands explicit
- Python remains an independently packaged worker/CLI runtime managed by uv
- splitting `packages/contracts` from `packages/api-client` keeps schemas free
  of transport concerns

Consequences:

- `apps/api` and `apps/web` are the runnable TypeScript apps
- `packages/contracts` is schemas/DTOs/types only
- `packages/api-client` owns fetch/client behavior
- `workers/automation/pyproject.toml` owns Python packaging and CLI metadata
- `pnpm-lock.yaml` is the canonical JavaScript lockfile

## 2026-05-06: DDD + Hexagonal Architecture Adopted

Status: accepted

Decision: restructure the worker (and the read-side of the TS API) around the
eight bounded contexts defined in `docs/architecture/domain-model/` — Job Discovery,
Job Enrichment, Candidate Profile, Scoring, Materials Generation, Apply
Automation, Pipeline Orchestration, and Operations / Read-Side. Each context
has an aggregate root, value objects, domain events, driving use cases, and
driven ports; adapters live behind those ports.

Rationale:

- the dict-passing / SQLite-as-domain-model shape captured in the DDD briefing
  was preventing meaningful refactor and making the TS↔Python seam fragile
- explicit aggregates make invariants enforceable in one place per context
- ports + adapters give us a clean evolution path to the hosted architecture
  named in `docs/architecture/domain-model/` §5 / §9 (Postgres, S3, SQS, Browserbase,
  Temporal) without dual-writes

Consequences:

- `workers/automation/src/jobctrl/{domain,infrastructure}/<context>/`
  layout becomes the canonical worker shape
- pure types live in `packages/domain-types` (mirror of Python) — TS code
  derives state-machine logic from the same authority
- old "everything imports `database.py` directly" coupling is replaced by
  per-aggregate repositories
- migration was rip-and-replace (no strangler) per the single-user constraint;
  see `docs/plans/implemented/2026-05-06-ddd-migration.md`

## 2026-05-06: Per-Aggregate Repositories

Status: accepted

Decision: every aggregate root has a dedicated repository port (`JobRepository`,
`ProfileRepository`, `ScoreRepository`, `MaterialsRepository`,
`EnrichmentRepository`, `ApplyRunRepository`, `PipelineStateRepository`).
Local adapters are SQLite-backed; hosted adapters (Postgres) are named in
`docs/architecture/domain-model/` but not implemented yet.

Rationale:

- domain code now sees a typed, in-memory-collection-style interface; SQLite
  schema details live in the adapter
- swapping SQLite → Postgres becomes an adapter swap, not a domain rewrite
- per-aggregate tables (`job_scores`, `job_materials`, `job_enrichments`,
  `apply_runs`, `apply_run_events`, `job_stage_states`) decouple aggregates
  from the legacy wide `jobs` row

Consequences:

- the legacy `jobs.fit_score` / `jobs.tailored_resume_path` /
  `jobs.full_description` / `jobs.applied_at` columns are read-only fallback
  for un-backfilled rows; new writes target the per-aggregate tables
- read-side joins were canonicalised through projection tables in Phase 9
  (see next ADR)

Amended (2026-07-04): the bespoke `apply_runs` and `apply_run_events` tables
listed above were dropped (see the 2026-05-07 apply-run decision below); apply
lifecycle state now persists as domain events in `job_events` and is read back
through `apply_run_projections`. The other per-aggregate tables remain.

## 2026-05-06: In-Process EventPublisher + Read-Model Projections

Status: accepted

Decision: integrate bounded contexts via domain events on a synchronous
in-process bus (`InProcessEventBus`); maintain five denormalised read-model
projections (`job_list_projections`, `dashboard_projections`,
`job_detail_projections`, `artifact_list_projections`,
`apply_run_projections`) that the TS read-model and dashboards query
directly. The hosted-future cutover is a SQS-FIFO transactional outbox per
`docs/architecture/domain-model/` §6.3.

Rationale:

- inter-context coupling through DB column reads (e.g. scoring reads
  `jobs.full_description` written by enrichment) is replaced by named events
  with documented payloads
- the read model used to LEFT-JOIN-with-COALESCE across six tables on every
  request; projections cache the join shape once per write so reads are
  flat SELECTs
- both the Python worker and the TS API maintain projections idempotently
  via the shared `event_watermarks.operations_projections` watermark, so
  either process catching up after restart produces the same projection state

Consequences:

- `record_job_event` may also publish through the bus; the
  `ProjectionBuilder` wildcard-subscribes on worker bootstrap
- `apps/api/src/projections.ts` is the TS-side mirror of the Python builder;
  read endpoints invoke it before SELECTing
- the legacy LEFT-JOIN-with-COALESCE helpers (`_LATEST_SCORE_JOIN`,
  `_LATEST_MATERIALS_JOIN`, `_LATEST_ENRICHMENT_JOIN`,
  `_LATEST_APPLY_RUN_JOIN`) are deleted from `read-model.ts`

Amended (2026-07-04): the projection set has grown from five to **seven**. The
Temporal work added `workflow_run_projections` (Python-sole-writer; the unified
Workflow Runs list) and `source_quality_stats` (per-source discovery health).
The canonical list is `PROJECTION_TABLES` in
`infrastructure/projections/sqlite_projection_store.py`: `job_list_projections`,
`dashboard_projections`, `job_detail_projections`, `artifact_list_projections`,
`apply_run_projections`, `workflow_run_projections`, `source_quality_stats`.

## 2026-05-06: JSON-RPC 2.0 for the TS API ↔ Python Worker

Status: accepted

Decision: the integration protocol between the TS API process and the Python
worker is JSON-RPC 2.0 over a long-lived `jobctrl rpc` subprocess. The
`SubprocessJsonRpcAdapter` (`apps/api/src/json-rpc-adapter.ts`) speaks to
the `JsonRpcServer` (`workers/automation/src/jobctrl/infrastructure/rpc/`).
Method schemas are defined once in `packages/contracts/src/rpc.ts` and
mirrored in `workers/automation/src/jobctrl/domain/rpc/messages.py`.

Rationale:

- the previous pattern spawned a fresh `uv run jobctrl action ...`
  subprocess per request (~400 ms cold start), with stringly-typed action
  names parsed via Typer and stdout-scraped for results
- JSON-RPC gives us typed request/response envelopes, three dispatch modes
  (`sync`, `workflow`, `streaming`), and a single long-lived worker
  per API process
- the protocol matches what we'd ship to a hosted gRPC / HTTP transport
  later — §9 of `docs/architecture/domain-model/cloud.md` names the swap

Consequences:

- `apps/api/src/local-actions.ts` no longer spawns subprocesses for actions;
  it routes through the JSON-RPC adapter
- the worker ships the `jobctrl rpc` Typer command (Phase 3 / S-11)
- TS-side JSON-RPC dispatcher is testable in isolation without spawning the
  Python worker (`apps/api/test/json-rpc-adapter.test.ts`)

2026-05-07 update (PR #36): the `fire_and_forget` dispatch mode is deleted
in favour of `workflow`. The JSON-RPC server now starts a Temporal workflow
through an injected `WorkflowStarter` and returns
`{runId, workflowId, firstExecutionRunId}`; cooperative cancellation is
handled by a new `cancel_run` method that signals the in-flight workflow.
The supported modes are now `(sync, workflow, streaming)`.

2026-07-03 update: `workflow` dispatch is Python-native. The TS API speaks
JSON-RPC to the Python worker; Python handlers build `WorkflowStartSpec`s and
start Temporal through the injected starter. TS does not enqueue Temporal work
directly in local mode. The remaining heavy methods (`profile_import`,
`refresh_compensation`, `apply`, batch/current-policy stage commands) return
workflow handles instead of doing blocking work inside the JSON-RPC request
thread.

## 2026-05-06: TanStack Family Adopted For The Frontend

Status: accepted

Decision: standardise the `apps/web` frontend on the TanStack family —
**TanStack Router** (file-based via `@tanstack/router-vite-plugin`),
**TanStack Query v5**, **TanStack Table v8**, and **TanStack Form** — originally
paired with shadcn/ui primitives over Radix and Tailwind CSS 4. That historical
primitive choice is superseded by the 2026-07-15 Rhea/Base decision below. The pre-migration
2,527-line `App.tsx` with `useState<View>` switching, `useEffect`-driven
fetches, manual `requestSeq` ref dedup, and `window.dispatchEvent`
cross-component coordination is gone.

Rationale:

- URL-first state is the right default: filters, sort, page index, and selected
  detail state all need to survive refresh and be shareable. The historical
  implementation called this drawer state; the current product renders route
  workspaces. A
  router with typed search-param schemas (Zod-derived) makes this the path
  of least resistance; ad-hoc `useState` makes URL drift the path of least
  resistance.
- TanStack Query is the industry-standard server-state cache and is
  unmatched at hierarchical invalidation, optimistic updates, and stale /
  GC tuning. The eight backend `DomainEvent` invalidation handlers in
  `contexts/operations/invalidation-router.ts` build on its
  `invalidateQueries` / `setQueryData` primitives.
- TanStack Table v8 is headless: column models live with the consuming view,
  cell renderers compose context-owned components, and we get sort /
  pagination / column-resize without buying into chrome we cannot restyle.
- TanStack Form + Zod gives us the same "schema is the source of truth"
  discipline the backend has, with `safeParse` handling at every form
  boundary.
- Cohesion: all four primitives share idioms (router + query coordination
  via route loaders delegating to context-owned read helpers), and the SSR /
  RSC evolution path is **TanStack Start** — the same router and query
  layer with a different bootstrap.

Alternatives considered:

- **Redux Toolkit Query + Wouter / React Router v6.** Workable but loses
  the URL-first ergonomics that file-based TanStack Router provides; RTKQ
  is heavier than Query for the same job; no native form story.
- **SWR + React Router.** SWR is fine for read caches but its mutation /
  invalidation model is thinner; no form story; no table.
- **Plain `useState` + custom fetch hooks.** What we had. Cannot scale past
  one user without becoming the next 2,527-line `App.tsx`.

Consequences:

- The frontend carries four TanStack runtime dependencies plus the Vite
  router-plugin (codegen for the route tree). The complexity is bounded
  and the pieces compose; the cohesion benefit outweighs the dependency
  count.
- TanStack Router's `routeTree.gen.ts` is generated and gitignored;
  developers must run `pnpm web:dev` once after pulling new routes for
  the codegen to settle.
- The hosted SSR / RSC evolution path (§9.1, §9.2 of
  `docs/architecture/frontend/`) is TanStack Start — same primitives, named
  not built.
- Cites: `docs/architecture/frontend/` §4.1, §4.3, §4.5, §4.6.

Amended (2026-07-04): three details above have drifted. (1) The router codegen
plugin is `@tanstack/router-plugin` — the `@tanstack/router-vite-plugin` package
was renamed; the Vite integration is imported from it. (2) `routeTree.gen.ts` is
**committed** to the repo (`apps/web/src/routeTree.gen.ts`), not gitignored. (3)
The invalidation router wires aggregate-context `DomainEvent` handlers
(`contexts/{discovery,enrichment,profile,scoring,materials,apply,pipeline}/handlers.ts`);
`operations/` hosts the router itself rather than a domain handler. Registry
and parity tests, rather than prose counts, enforce complete coverage.

Amended (2026-07-15): the primitive-layer part of this decision is superseded
by [shadcn Rhea/Base Wrappers Are The Frontend Primitive Boundary](#_2026-07-15-shadcn-rheabase-wrappers-are-the-frontend-primitive-boundary).
The TanStack and Tailwind decisions remain accepted.

## 2026-05-06: Frontend Hexagonal Ports With Local + Hosted Adapters Named

Status: accepted

Amended (2026-11-06): the Python transformation replaces the historical
`ApiClientPort` / `JobCtrlApiClient` transport named below with the shared
`HttpPort` and local `BrowserHttpAdapter`. Feature modules own their paths,
DTOs and validation; browser-local demo adapters also implement `HttpPort`.
The old adapter table and 2026-09-05 amendment remain here as historical
context, not a current contract or a guarantee of a hosted adapter. Integrated
behavior remains subject to the transformation's verification gates.

Amended (2026-09-05): `JobCtrlApiClient` satisfies `ApiClientPort` directly.
The forwarding `FetchApiClientAdapter` has been removed; the interface and
local/demo composition retain the test and replacement boundary. Future
authentication does not justify forwarding every client method today.

Decision: the frontend ships its own hexagonal architecture. Components and
feature hooks depend only on **port interfaces**; concrete adapters bind in
`shared/providers/PortsProvider.tsx`. Eight ports are named, with the
local-mode adapter in `shared/adapters/local/` today and the hosted-mode
adapter named-not-built per the cloud-evolution path:

| Port              | Local-mode adapter                             | Hosted-mode adapter (named)                              |
| ----------------- | ---------------------------------------------- | -------------------------------------------------------- |
| `ApiClientPort`   | `JobCtrlApiClient`                             | Transport with hosted authentication when implemented.  |
| `EventStreamPort` | `SseEventStreamAdapter`                        | `WebSocketEventStreamAdapter`.                           |
| `StoragePort`     | `LocalStorageAdapter`                          | `IndexedDbAdapter`.                                      |
| `SessionPort`     | `LocalSessionAdapter` (returns `LOCAL_TENANT`) | `JwtSessionAdapter` (Auth0 / Cognito).                   |
| `ClipboardPort`   | `NavigatorClipboardAdapter`                    | Same adapter.                                            |
| `OpenInOsPort`    | `OpenArtifactAdapter`                          | Disabled in hosted mode; presigned-URL download instead. |
| `TelemetryPort`   | `ConsoleTelemetryAdapter`                      | `OpenTelemetryWebAdapter` → OTLP.                        |
| `FeatureFlagPort` | `StaticFeatureFlagAdapter`                     | Backend-served, cached in Query.                         |

Rationale:

- Mirrors the backend's hexagonal architecture (`docs/architecture/domain-model/` §3,
  §5) so the same vocabulary applies on both sides of the wire.
- Cloud-evolution seams are in place from day one: every port that needs
  to swap when JobCtrl goes hosted (auth, storage, telemetry, event
  transport) has its named adapter, and feature code is already coded
  against the interface. The migration is an adapter swap, not a
  feature-code rewrite. Per the no-strangler memo
  (`feedback_no_strangler.md`), each swap is rip-and-replace; the seam
  exists because a future swap will be a single PR.
- Port discipline kills the `window.dispatchEvent` /
  `navigator.clipboard.writeText` / `new EventSource(...)` calls that
  used to be sprinkled through feature code. Tests pass mocks to
  `<PortsProvider />` instead of installing per-test MSW handlers for
  every browser API.
- "Frontend driving ports" (use cases) are the per-context hooks
  themselves (`useApplyJobMutation`, etc.); React conventions are the
  de-facto driving-port representation, so we do not formalise a
  `UseCase` interface (§6.7).

Alternatives considered:

- **Direct `fetch` + `window.localStorage` + `new EventSource`.** What we
  had. Couples feature code to the host environment, makes hosted-mode
  swap a sweeping refactor, and forces every test to install browser-API
  mocks instead of passing a port adapter.

Consequences:

- One additional indirection layer through `usePorts()`. The cost is one
  hook call; the benefit is a hosted-mode swap that is bounded to the
  adapter file.
- The `OpenInOsPort` is the only port whose hosted-mode behaviour
  _cannot_ be the same as local-mode (browsers cannot open local files);
  the hosted adapter returns `Unsupported` and the UI surfaces a
  presigned-URL download affordance instead.
- Cites: `docs/architecture/frontend/` §6, §9.

## 2026-05-06: SSE Realtime Via `GET /v1/events/stream` + Invalidation Router

Status: accepted

Decision: realtime updates flow over a Server-Sent Events stream
(`GET /v1/events/stream` on `apps/api`) into a pure-function
`InvalidationRouter` in `contexts/operations/invalidation-router.ts`. The
endpoint contract:

- `text/event-stream`; `Cache-Control: no-cache`; `X-Accel-Buffering: no`.
- Server tails `job_events` with the COALESCE on the _event row's_
  extracted tenant — `COALESCE(JSON_EXTRACT(payload_json, '$.tenantId'),
'local') = :tenantId` — so legacy rows missing `$.tenantId` still match
  the local-mode filter without a write-side backfill. Emits each row as
  `id: <event_id>` + `event: <event_type>` + `data: <payload_json>`.
- Resume precedence: `Last-Event-ID` HTTP header (sent by the browser's
  native `EventSource` auto-reconnect) wins over `?since=<lastEventId>`
  query string (used only for IndexedDB warm-start hydration). Default
  is the current `MAX(event_id)` tail (no backfill).
- `retry: 5000` baseline reconnect; `: keepalive` comment every 15 s; an
  `event: heartbeat` carrying the current watermark every 30 s.
- Tenant scope is mandatory: in hosted mode, the server resolves
  `tenantId` from the JWT and rejects mismatched query-string values.

The frontend's `EventStreamProvider` opens a single `EventSource` per tab,
parses each frame against the `DomainEvent` Zod-discriminated union, and
dispatches to the invalidation router. The router maps
`DomainEvent → Set<QueryKey>` and either calls `invalidateQueries` (default)
or `setQueryData` (high-volume `ApplyRunEventRecorded` patches the in-memory
event list of the active apply-run query). On 30 s of "closed" status the
AppShell renders a "connection lost" banner; on reconnect the provider
fires a one-shot `invalidateQueries()` backstop.

Rationale:

- Unidirectional fits the use case: the frontend only consumes events. SSE
  is exactly this — no library, native `EventSource`, automatic reconnect
  with `Last-Event-ID`, plays nicely with HTTP/2 multiplexing, and Fastify
  streams `text/event-stream` natively with backpressure.
- CDN / proxy friendliness: plain HTTP, one long-lived response, debuggable
  in the network panel.
- Auth is the same path as REST (cookies or `Authorization` via a small
  polyfill).
- The router is testable in isolation: `handleEvent(event,
mockQueryClient)` for each event type, asserting the exact set of
  `invalidateQueries` / `setQueryData` calls. Per `docs/architecture/frontend/`
  §10.2, this is "the most important unit test in the app" — the
  contract surface between the backend's events and the frontend's cache.
- The `Record<DomainEvent["eventType"], InvalidationHandler>` typing makes
  a missing handler a TypeScript compile error; the
  `every-event-has-handler.test.ts` parity test catches obvious empty
  stubs at runtime.

Alternatives considered:

- **WebSocket.** Bidirectional and adds framing overhead, harder to cache
  and edge-debug. Named-not-built as `WebSocketEventStreamAdapter` behind
  the same `EventStreamPort` if SSE proves limiting (e.g., reverse-proxy
  drops, or a future need to send messages over the same channel).
- **Polling.** Wasteful (event arrival is sparse but bursty), poor
  latency for long-running apply runs.

Consequences:

- The frontend gains a single point of cross-context invalidation. A new
  backend event is one PR touching the schema (`DomainEvent` discriminated
  union) plus one row in `invalidation-router.ts`.
- `EventSource`'s 6-connection-per-origin browser limit is not a concern
  for a single-user local app; it would matter under hosted multi-tenant
  scale, which is exactly when the WebSocket adapter's fitness function
  fires.
- Cites: `docs/architecture/frontend/` §7, §8.4.

Amended (2026-07-04): the `DomainEvent` type is a **plain TypeScript
discriminated union**, not a Zod schema. It lives in
`packages/domain-types/src/events/index.ts` (`DomainEventUnion`, the canonical event types
in `DOMAIN_EVENT_TYPES`), mirrored by the Python registry — it is not in
`packages/contracts`. The SSE adapter validates each frame by set-membership on
the known event types plus `JSON.parse`
(`apps/web/src/shared/ports/lib/parseDomainEvent.ts`), not by Zod parsing. The
`Record<DomainEvent["eventType"], InvalidationHandler>` typing and the
`every-event-has-handler.test.ts` parity test still hold.

Amended (2026-07-15): the current runtime registry includes the
execution-scoped `PipelineStep*` lifecycle events. The Python parity test
requires its registry to match the same ordered tuple. Durable `Stage*`,
`PreparationWorkItem*`, `PipelineStep*`, and
`Workflow*` changes invalidate `pipelineKeys.operations`; narrow polling of the
operations snapshot remains necessary for worker-heartbeat and task-queue facts
that do not emit domain events.

## 2026-05-06: View-vs-Context Dichotomy + 1:1 Backend Bounded-Context Mirror

Status: accepted

Decision: the frontend folder structure is **two siblings**:

- `apps/web/src/contexts/<name>/` — eight folders, **1:1 with the backend's
  bounded contexts** (Discovery, Enrichment, Profile, Scoring, Materials,
  Apply, Pipeline Orchestration, Operations). Each context owns its hooks,
  components, mutations, query-key factory, event handlers, selectors, and
  (for `operations/`) read queries + the SSE invalidation router. The
  ubiquitous language matches the backend verbatim — `JobId`, `Stage`,
  `MaterialsSet`, `ApplyRun`, `JobScored`, `ResumeApproved`, …
- `apps/web/src/views/<name>/` — three folders (`dashboard/`, `jobs/`,
  `artifacts/`) — **composers, not contexts.** A view file imports
  components and hooks from contexts and assembles them into a layout.
  Views own layout and view-local ephemeral UI (e.g., bulk-selection
  sets); they do **not** own query keys, mutations, or persistent state
  stores.

Dependency rules:

- Views depend on contexts; contexts never depend on views.
- A view never depends on another view (cross-view navigation goes
  through the URL).
- A context never imports another context's hooks or stores;
  cross-context coordination happens in (a) the view that composes them
  or (b) the invalidation router (§7.4) for cache fan-out.
- The view's only direct hook call into Operations is the read-side
  query (`useJobDetailQuery`); every other context the view shows
  appears as a component (`<ScoreBreakdown>`, `<StageTimeline>`,
  `<ApplyHistory>`, …) that encapsulates its own data dependency.

Rationale:

- "Tab" or "view" is a presentation concept; it is not a domain concept.
  When the backend says `JobScored` and the frontend says "score
  updated," the team carries two glossaries. When both say `JobScored`
  the team carries one.
- Eight context folders match the eight backend contexts so every UI
  feature has an unambiguous home. Even thin contexts (Discovery,
  Enrichment have minimal UI today) get a folder so the hook for
  `ImportJobUseCase` or a manual re-enrichment trigger lands without
  restructure when it ships.
- The composer / context split makes it impossible to accidentally
  introduce read-side coupling across contexts: only `operations/` owns
  reads, and only views import from multiple contexts.

Alternatives considered:

- **Feature folders by view (`features/dashboard/`,
  `features/jobs/`).** Conflates presentation surface with domain
  surface; "delete job" lives in jobs/ and dashboard/ both, or in some
  shared catch-all. Loses the 1:1 backend mirror.
- **Atomic CSS-style `components/`, `hooks/`, `pages/` flat folders.**
  The 2,527-line `App.tsx` is the limit case of this; it is exactly the
  shape we are leaving.

Consequences:

- One more folder layer than a flat `components/` layout; the cost is
  minimal and the discoverability benefit is large.
- Reviewers can verify in seconds whether a PR respects the dichotomy:
  any import of `views/*` from a `contexts/*` file is a violation; any
  import of one `contexts/*` from another (other than `operations/`) is
  a violation.
- Cites: `docs/architecture/frontend/` §3.10, §11.

Amended (2026-07-04): the view layer has grown from three folders to **eight**
under `apps/web/src/views/`: `apply-review`, `artifacts`, `dashboard`, `debug`,
`discovery`, `jobs`, `pipelines`, `runs`. The composer-not-context rule and the
eight-context-folder mirror above are unchanged.

## 2026-05-07: Collapse `apply_runs` into the Temporal workflow run

Status: accepted

Decision: drop the bespoke `apply_runs` + `apply_run_events` SQLite
tables. The Temporal workflow run is the canonical record of an apply
lifecycle; `apply_run_projections` (sourced from `job_events` by the
Python `ProjectionBuilder`) is the read-side. The TypeScript API
reads `apply_run_projections` directly and no longer materialises it.

Rationale:

- The bespoke `apply_runs` write path duplicated state already kept in
  `job_stage_states` (the canonical "is this job locked / succeeded /
  failed" row) and `job_events` (the durable event stream).
- A single source of truth for `apply_run_projections` removes the
  dual-write that the no-strangler memo forbids.
- The TS `apply_runs → apply_run_projections` projector and the Python
  `SqliteApplyRunRepository` are deleted, not feature-flagged.

Consequences:

- Existing local apply-run history is wiped on the next `init_db`
  (single-user codebase, no production users — accepted per
  `feedback_no_strangler.md`).
- The launcher's queue locks now live on
  `job_stage_states.apply.state == 'running'`; `acquire_job` /
  `mark_result` / `release_lock` / `reset_failed` write canonical
  stage state plus an `ApplyRunStarted` / `ApplicationSubmitted` /
  `ApplicationFailed` / `DryRunCompleted` event whose payload feeds
  the projection.
- The `ApplyRun` aggregate stays in-memory inside
  `SubmitApplicationUseCase` / `ApplySaga`; persistence happens via
  `record_job_event`.

Cites: `docs/plans/implemented/2026-05-07-temporal-and-worker-reliability-stack.md` PR 4.

Amended (2026-07-04): the decision above is accurate that the bespoke
`apply_runs` / `apply_run_events` tables were dropped, but the Python
`SqliteApplyRunRepository` class was **not** deleted — it is retained in
`apply/launcher.py` and now persists apply lifecycle facts through
`record_job_event` into the `job_events` event store (consistent with
"persistence happens via `record_job_event`" above). Only the bespoke tables and
the TS `apply_runs → apply_run_projections` projector were removed.

## 2026-06-01: Application-Outcome Feedback Loop With Bounded Gmail Ingestion

Status: accepted

Decision: JobCtrl tracks what happens to a submitted application and closes the
loop with a bounded, Gmail-only email feedback path. A local review/outcome model
(review decisions, reviewed outcomes, linked email evidence, outcome suggestions)
lives in SQLite behind the existing Apply, Pipeline, Operations, and
Profile/Gmail boundaries — no new CRM context. A dedicated Gmail feedback module
(`infrastructure/gmail/feedback.py`, separate from the verification-only MCP
server) searches for messages that match a known application, scores confidence,
and fetches a full message body only after the message is linked to an
application; deterministic v1 classification maps bodies to confirmation,
recruiter reply, interview, assessment, rejection, offer, bounce, or unknown, and
produces outcome suggestions the user accepts or declines.

Rationale:

- outcome data is the signal that shows whether discovery, scoring, and tailoring
  are actually working; without it the pipeline is open-loop
- reusing the existing bounded contexts avoids a premature CRM abstraction for a
  single-user product
- a bounded feedback scanner (not a general mailbox reader) plus
  fetch-body-only-after-link keeps mailbox access proportionate to the feature

Consequences:

- raw Gmail bodies stay out of event payloads, telemetry, logs, and dashboard
  projections; only safe evidence identifiers are written into `job_events`
- email evidence is stored locally with body text and a body hash so duplicate
  Gmail message ids dedupe
- outcomes are suggestions until a user commits them; manual outcomes remain
  available without any mailbox scan
- the Apply Review queue (`views/apply-review/`) and the Jobs detail-workspace outcome
  timeline read these local models through Operations hooks

Cites: `docs/plans/implemented/2026-06-01-apply-review-outcome-feedback.md`;
PRs #115, #116, #117.

### Amendment 2026-10-07

Amended 2026-10-07 by [Semantic Judgments Are LLM Determinations](#_2026-10-07-semantic-judgments-are-llm-determinations). A bounded scan starts from confirmed application anchors and applies exact recipient/date/thread/domain checks. A model determines linking from bounded metadata before a body is read, then classifies the linked body into the closed outcome enum with verbatim evidence, confidence and rationale. Both determinations persist provenance. Provider or validation failure records an actionable blocked scan and creates no suggestion. Human acceptance/correction alone creates a reviewed outcome. Raw bodies remain in local canonical evidence and never enter broad projections or logs.

## 2026-06-03: Resume Tailoring Quality Is A Product System, Not Prompt Wording

Status: accepted

Decision: resume quality is controlled by typed evidence, deterministic checks,
and a tiered review gate rather than by prompt wording alone. Achievement evidence
becomes a typed profile value object with a claim mode (verified,
evidence-reframing, adjacent translation, draft-requiring-confirmation); only
verified and evidence-reframed claims may be auto-approved. Deterministic quality
checks (`domain/materials/quality.py`) enforce standard sections, required
evidence IDs, verified-metric sourcing, keyword coverage / anti-stuffing, and
seniority-appropriate scope before and after generation. High-fit jobs
(fit >= 8/10) additionally run a six-persona adversarial review
(`domain/materials/adversarial.py`) after the normal judge; any blocker keeps the
resume unapproved.

Rationale:

- "creativity" cannot be one boolean — the system needs claim modes so evidence
  reframing is auto-approvable while adjacent/draft claims require confirmation
- ATS readability, keyword stuffing, and seniority mismatch are partly
  deterministic and should be caught without spending an LLM judge call
- high-fit opportunities justify extra adversarial scrutiny; low-fit jobs should
  not pay that latency and cost
- quality needs golden failure fixtures (unsupported metric, AI voice, weak
  seniority, ATS-unfriendly, keyword stuffing, missing evidence, high-fit blocker)
  so regressions are caught locally without live LLM credentials

Consequences:

- profiles store typed achievement evidence and per-claim auto-approval policy;
  profiles without it stay valid
- deterministic quality failures feed the repair loop; warnings can trigger a
  retry but never silently approve unsupported claims
- the adversarial gate is skipped below the threshold and only runs after the
  judge passes
- a fixture-driven eval corpus under
  `workers/automation/tests/fixtures/tailoring_quality/` runs with fake ports; no
  fixture contains a real resume, profile, or application

Cites: `docs/plans/implemented/2026-06-03-resume-tailoring-quality.md`;
PRs #124, #125, #126, #127, #128.

### Amendment 2026-10-07

Amended 2026-10-07 by [Semantic Judgments Are LLM Determinations](#_2026-10-07-semantic-judgments-are-llm-determinations). Materials retain strict generation schemas, canonical profile/requirement IDs, verbatim source binding, exact values, structural rendering and version fences. A separate claim-verification determination judges support, prohibited claims, voice and self-talk; the existing quality judge remains a separate model call. The model decides seniority alignment and whether required evidence is represented. Unsupported findings drive repair or failure without altering the last accepted generation. Acceptance depends on typed verdicts, never a score threshold or phrase list. Tests prove model authority and failure handling, without evaluation corpora.

## 2026-06-09: Employer Analysis Via A 3-SDK Agent Ensemble

Status: accepted

Decision: canonical employer/company analysis that feeds scoring and materials
is produced by a three-SDK agent ensemble behind the hexagonal
`AnalysisDraftPort` / `AnalysisSynthesizerPort` (`domain/ports/materials.py`).
`ClaudeAnalysisAdapter` (Claude Agent SDK), `CodexAnalysisAdapter` (Codex SDK),
and `AntigravityAnalysisAdapter` (Google Antigravity / Gemini SDK) draft in
parallel; `ClaudeAnalysisSynthesizer` merges them via `run_ensemble`
(`infrastructure/analysis/`). This is a separate LLM path from the
prefix-dispatched `LlmPort` used for scoring and tailoring generation.

Rationale:

- multiple independent drafts plus a synthesis pass reduce single-model
  hallucination and improve grounding on employer facts
- each adapter lazy-imports its SDK, so a missing SDK degrades to the available
  legs instead of failing the run
- an explicit port keeps the ensemble swappable and testable with fixtures

Consequences:

- the Codex leg isolates `CODEX_HOME` so ensemble runs do not pollute the user's
  own Codex chats (#149)
- ensemble legs, the synthesizer, and the voice pass are traced as Langfuse
  generation spans (#213)
- adding or removing a leg is an adapter change behind the port, not a change to
  the materials domain

Cites: PRs #145, #147 (3-way leg), #149, #205, #213.

### Amendment 2026-10-13

The isolated credential home remains stable and imports only `auth.json`.
Generation threads are ephemeral, and every generation/catalog app-server
client redirects SQLite state and diagnostic logs to private temporary
storage removed after shutdown. This prevents repeated provider calls from
accumulating runtime databases and conversation rollouts beside credentials.
JobCtrl-owned provider errors, usage and provenance remain durable; existing
provider files and the user's normal Codex home are preserved.


## 2026-07-12: One Ready Provider Serves Core LLM And Analysis Paths

Status: accepted; supersedes the mandatory Claude-synthesis and separate
prefix-dispatched-HTTP portions of the 2026-06-09 ensemble decision.

Decision: Codex, Claude, and Google are the three release providers. Any one
ready provider must support plain and schema-constrained `LlmPort` calls,
employer-analysis drafting, and employer-analysis synthesis. The draft ensemble
remains N-leg and partial-failure safe, but `LlmAnalysisSynthesizer` uses a ready
provider-neutral backend; no vendor is a universal prerequisite. A stale
optional-leg list cannot exclude the sole ready provider.

Authentication follows the provider SDK boundaries: Codex requires persisted
CLI authentication in JobCtrl's stable isolated home; raw OpenAI keys are only
stdin enrollment input. Claude accepts an Anthropic API key or the supported
Vertex, Bedrock, Claude Platform on AWS, and Foundry credential chains, not
consumer CLI OAuth. Google accepts a Gemini key or verified Vertex Application
Default Credentials. Local/custom HTTP and direct OpenAI routes are deferred.

Rationale:

- first-run success must require one provider, not a particular vendor or a
  three-account matrix
- the same typed port and telemetry contract should govern scoring, materials,
  and analysis instead of preserving two incompatible provider paths
- multiple independent drafts remain useful, but diversity is a recommendation
  rather than a launch blocker
- provider credentials remain in vendor-owned stores or local Keychain, never
  in SQLite or prompt-readable state

Consequences:

- the default pipeline model is `default` and resolves through a ready provider
- setup, doctor, status, and tier gating share the one-provider readiness rule
- Settings exposes three guided provider cards and provider-level revocation
- local/custom-provider support requires a future explicit product contract
  before it can re-enter setup or runtime routing

Amended 2026-10-20: Settings may persist one exact `default_llm_model` route.
It takes precedence over automatic provider selection and provider-scoped model
preferences for newly acquired core adapters, while explicit workflow models
retain precedence. Its provider/model binding also owns the optional writing
pass. Failed pinned routes never silently substitute another model. Model
pickers contain only current authenticated runtime catalog options; saved IDs
absent from the catalog remain visible solely as configuration status. SDK and
CLI versions are upgraded together with their verified provider-pack metadata.
Per-model Codex reasoning effort follows the same live capability boundary.
An explicit saved effort overrides legacy per-call numeric thinking budgets;
clearing it restores the previous call policy. Adapters capture it at
construction, new acquisitions rebind after edits, and new determinations record
it in provenance and cache identity without changing historical receipts.

## 2026-06-09: Generated-Materials Audit Is Served From Canonical Provenance Rows

Status: accepted

Decision: every audit claim shown for a generated resume is computed against the
shipped rendered text and served from canonical rows, never inferred from the job
description or derived on read. Accepted generations record per-bullet provenance
(`provenance_builder.py`) whose `generated_text` matches the rendered resume;
keyword coverage is computed by a rendered-text audit (`coverage_audit.py`) so a
keyword counts as covered only when a provenance-backed bullet demonstrates it;
coverage-bearing claims are bound to shipped lines by `claim_grounding.py` before
they count; and a formatting-tolerant grounding pass (normalize + snap-to-source)
tolerates whitespace and markup drift. The read model serves this audit data from
canonical rows only.

Rationale:

- the auditability discipline in `CLAUDE.md` requires every displayed claim to
  have an explicit source of truth; inferring coverage from job keywords or from
  LEFT-JOIN-derived guesses violates that
- provenance computed against the same payload that ships to the user keeps the
  audit faithful to the artifact, not to an intermediate draft
- serving audit from canonical rows (rip-and-replace of the derived read paths)
  removes the class of bug where the UI shows a value no source can defend

Consequences:

- failed re-tailor attempts never destroy the last accepted generation's artifact
  or provenance rows; failures remain audit history
- post-generation warnings are lifecycle-labeled (used-to-repair,
  accepted-residual, or produced-after-acceptance) so the audit says whether a
  warning influenced the shipped artifact
- Apply Review labels the coverage basis (`grounded_shipped_text_v1` vs
  `judge_claimed_legacy`) instead of hiding it
- adding an audit field means persisting it at the owning layer first, then
  projecting it — not computing it on read

Cites: PRs #142 (per-bullet provenance), #143 (voice pass + final audit against
rendered text), #144 (serve audit from canonical rows), #148 (formatting-tolerant
grounding). See `docs/architecture/tailoring.md`.

### Amendment 2026-10-07

Amended 2026-10-07 by [Semantic Judgments Are LLM Determinations](#_2026-10-07-semantic-judgments-are-llm-determinations). Generation emits per-line IDs, evidence IDs, requirement IDs, transforms and reasons. Claim verification independently records source contributions, served requirements and findings against those line IDs. Code validates ID membership and verbatim spans, then commits the accepted artifact, envelope references and anchors together. The API and Apply Review join by ID. They never reconstruct sources or findings with substring/token similarity. A historical or edited line without an accepted anchor displays “No recorded source”. Coverage arithmetic uses the verifier's typed requirement bindings.

## 2026-06-15: Requirement-Fit Ledger — Scores Resolve From Weighted Requirement Fit

Status: historical arithmetic, superseded for the current source contract by
[Typed Requirements and Equal-Item Fit](#typed-requirements-v2). Historical
accepted reports retain their recorded formula and bytes. The original decision
and subsequent amendments remain below for provenance.

Amended (2026-11-03): explicit re-tailoring may run with a stale score and never
implicitly requests re-scoring. Manual score corrections carry the existing
requirement report and items to the new score version atomically. The evidence
retains its original profile, analysis and policy provenance until separately
updated; the corrected score remains authoritative for the user's rating.
Older missing correction bindings can be repaired only through their recorded
scoring determination identity. Automatic preparation retains scoring gates.

Decision: a job's fit score is derived deterministically from a per-requirement
ledger, not from independent free-text signals. The Materials employer analysis
supplies grounded requirements (tier, weight, verbatim job-evidence span); the
Scoring context assesses candidate fit per requirement, resolves `FitScore` from
the weighted requirement contributions (`domain/scoring/requirement_fit.py`), and
persists a `RequirementFitReport` keyed by score version, employer-analysis
generation, profile snapshot, and scoring policy. Employer analysis is a hard
prerequisite: scoring requires it before it runs. The same requirement facts then
drive tailoring directives and Apply Review coverage, so one requirement matrix
explains score, tailoring action, and resume coverage across Jobs and Apply
Review.

Rationale:

- the previous implementation had three overlapping truths (broad scoring
  dimensions, canonical employer requirements, post-generation coverage) with no
  single canonical answer for why a score happened or what the tailor should
  optimize
- deriving the score from a weighted, evidence-referenced ledger makes each score
  explainable and makes high-weight missing requirements provably lower the score
- reusing the same requirement IDs end to end lets tailoring optimize exactly what
  scoring measured and lets Apply Review show coverage against the same
  requirements

Consequences:

- legacy `matched` / `missing` / `transferable` signals become derived summaries
  of the report rather than independent inputs
- old jobs without a report show `not_assessed` with a re-score path; the
  heuristic requirement matcher was retired once the report was available
  everywhere (no dual read model retained)
- unsupported missing requirements are prohibited claims for tailoring; hard
  blockers cap the score independently of the weighted average
- the report is projected onto job detail with Python/TypeScript projection parity

Cites: `docs/plans/implemented/2026-06-15-requirement-fit-ledger.md`;
PRs #162–#177, #189.

2026-10-20 update: `requirement-fit-v2-scoped` counts only requirements whose
accepted model-owned job interpretation assigns resume scope. Scoring joins
exact requirement IDs, persists the scope and interpretation determination ID
with each contribution, and excludes eligibility, logistics and employer
conditions from capability coverage and its blocker cap. Their assessments and
downstream eligibility gates remain intact. No lexical classifier or new
semantic determination is introduced. Missing/foreign scope bindings or no
weighted capability requirements fail without replacing the accepted score.
Historical v1 reports retain their bytes and formula until an explicit rescore.

## 2026-06-20: Compensation Is Warning-Only Evidence From Reported Company-Role Observations

Status: accepted

Decision: JobCtrl surfaces compensation as auditable, warning-only evidence and
never lets it change ranking, scoring, apply-readiness, or apply dispatch. A
deterministic source-access policy registry gates which observation sources are
usable; posted-salary facts are parsed from discovery text and stored canonically
without mutating `jobs.salary`; market estimates are computed only from reported
company-role observations (opt-in/licensed provider feeds and permitted public
community data), keyed by company/role/level with freshness, sample count, source
agreement, and company tier. Estimates are projected through the canonical read
model (`compensationSummary` / `compensationAudit` on job list and detail) with
EUR-normalized ranges, confidence intervals, and safe source attribution.

Rationale:

- compensation is decision-support, not an eligibility gate; letting weak salary
  data silently move ranking or apply-readiness would be unsafe
- estimating only from reported company-role observations (never title/location
  public aggregates) keeps estimates defensible, per the auditability discipline
- a source-access policy plus safe attribution keeps unlicensed scraping out and
  keeps provider payloads out of events, projections, and logs

Consequences:

- no automated third-party provider scrape or cache path and no US salary
  baseline; unavailable sources render as explicit unavailable-licensed seams
- weak evidence degrades to wider intervals or non-range states instead of
  overconfident precise ranges; fallback tiers are seniority-aware
- `CompensationFactsUpdated` events carry safe state markers only and route
  through Operations invalidation; event payloads never contain source text,
  credentials, or local paths
- a maintenance refresh (CLI `compensation-refresh`, plus job-scoped and all-jobs
  web/API actions) reparses and re-estimates existing jobs without rerunning
  discovery

Cites: PRs #180, #181, #182, #183, #184, #185, #187.

### Amendment 2026-10-07

Amended 2026-10-07 by [Semantic Judgments Are LLM Determinations](#_2026-10-07-semantic-judgments-are-llm-determinations). Pay-in-prose extraction determines period, component, currency and bounds with exact numeric/quote checks. Job and provider-row interpretations use the shared occupation/seniority/place codes. Matching uses code equality and arithmetic; Levels.fyi routes use static code-to-slug maps and fixed-format source parsing. Each displayed row cites its classification determination. Compensation remains warning-only. A provider, spend or schema failure withholds a new estimate and preserves a previously accepted one; it cannot guess from salary cues or title/location words.

## 2026-06-24: HTML/CSS Resume Rendering Replaces LaTeX

Status: accepted

Decision: the resume renderer is HTML/CSS printed to PDF through Playwright
(`html_pdf`). The older TeX-based renderer is retired; `latex_pdf` remains only
as a historical render-format value for existing artifact rows and migration.

Rationale:

- HTML/CSS + Playwright emits layout boxes that Apply Review consumes, so edits,
  comments, validation, and final PDF rendering stay tied to one generation
- the previous hand-rolled PDF writer truncated content; rendering through a real
  HTML renderer keeps the PDF faithful to the reviewed text (#210)
- TeX Live is large and awkward to ship; HTML/CSS avoids that dependency for the
  default path and any future container

Consequences:

- Playwright Chromium is a runtime requirement for resume PDF rendering
- historical `latex_pdf` artifacts can be inspected or migrated to HTML/CSS
  siblings, but new renders do not invoke a TeX engine
- tailoring fails closed if the resume PDF render fails, rather than shipping a
  degraded artifact

Cites: PRs #188, #210.

## 2026-06-30: Requirement-Led Resume Tailoring

Status: accepted

Decision: resume tailoring is driven by the job's extracted requirements. The
pipeline derives a requirement-fit view and grounds keyword coverage in the
shipped resume text, surfacing a requirement-fit report in job detail and Apply
Review. The original OpenSpec proposal, design, requirements, and task archive
were consolidated into
[`docs/plans/implemented/2026-06-30-requirement-led-resume-tailoring.md`](plans/implemented/2026-06-30-requirement-led-resume-tailoring.md)
on 2026-07-12.

Rationale:

- tailoring against concrete requirements produces more relevant, less generic
  resumes than tailoring against the raw job description
- coverage claims are only meaningful when computed over the actual generated
  resume text, not inferred from job keywords (per the auditability discipline in
  `CLAUDE.md`)
- one implemented-plan record keeps the decisions, acceptance contract,
  delivery evidence, and deviations of a non-trivial materials change
  reviewable without a duplicate planning tree

Consequences:

- job detail exposes a requirement-fit report when the data exists
- keyword coverage is counted only when evidence-grounded in the shipped resume
  (#216, #224, #228)
- Apply Review labels coverage basis and revision semantics from the grounded
  audit (#229)

Cites: PRs #201 (proposal), #202 (implementation); follow-ups #216, #224, #228,
#229.

## 2026-07-02: SQLite Backup Command + Schema-Version Guard

Status: accepted

Decision: the local database ships a first-class backup command and a
schema-version guard. `jobctrl backup` (`cli.py`) writes a consistent copy via
`backup_database` (`database.py`); every connection runs `_ensure_schema_version`,
which stamps `PRAGMA user_version` to the code's `SCHEMA_VERSION` and refuses to
open a database whose schema is newer than the running code.

Rationale:

- the SQLite database is the single durable store of profile, jobs, events,
  projections, and review drafts; it needs a safe backup path
- opening a database written by newer code risks silent corruption, so the guard
  fails fast instead
- a stamped version gives future migrations a deterministic starting point

Consequences:

- users can snapshot the workspace before destructive or upgrade operations
- a newer-than-code database raises a clear error rather than being written
- an older or unstamped database is adopted by stamping the current version

Cites: PR #206.

## 2026-07-02: Cross-Source Deduplication By Content Identity

Status: superseded for vacancy identity by the verified-opening amendment below.

Decision: discovered postings are deduplicated across all sources by content
identity, not only within jobspy or by URL. `domain/job_content_identity.py`
defines the content-match basis; the discovery repository resolves an incoming
posting to an existing `Job` after native-id and URL misses
(`infrastructure/discovery/sqlite_repository.py`).

Amended 2026-12-03. Jobs uses the observed listing locator and source-scoped
native ID for revisits. Cross-source vacancy identity requires independent
verification of a specific employer posting within its provider and board.
Matching prose can support exact-input computation reuse. New observations
retain both the source copy and the accepted job revision. Historical
applications remain attached to their original Jobs and files.

Rationale:

- the same role is frequently posted on multiple boards with different URLs;
  URL-only dedup created duplicate jobs
- a genuine-employer-identity check avoids collapsing distinct roles that merely
  share superficial text
- dedup at discovery keeps duplicates out of enrichment, scoring, and materials

Consequences:

- a posting can resolve to an existing job by content identity and record how it
  matched (`ContentMatchBasis`)
- the discovery port surfaces the match basis for auditability
- cross-board duplicates are collapsed before downstream stages run

Cites: PR #212 (building on earlier dedup work #108).

### Amendment 2026-10-07

Amended 2026-10-07 by [Semantic Judgments Are LLM Determinations](#_2026-10-07-semantic-judgments-are-llm-determinations). Automatic identity uses exact ATS keys, normalized posting/application URLs or an exact fingerprint over full canonical title, employer and description. Every source observation remains attributable. Shingle and token-Jaccard matching are removed. Distinct identities remain distinct unless an accepted determination establishes a relationship. Scores cannot be reused through agency/repost wording. Exact identity and accepted duplicate links retain their canonical ownership and concurrency fences.

## 2026-07-03: At-Most-Once Apply With Binding Approval Gate

Status: accepted

Decision: live apply submission is at-most-once across Temporal retries and
worker crashes. Single-job apply uses a deterministic
`apply-{tenantId}-{jobKey}` workflow id, live apply activity retry is capped at
one attempt, and the domain records `ApplySubmitIntended` immediately before an
autonomous agent may submit. The default settings require a committed
`approve_submit` Apply Review decision before a live claim can proceed; the
approval check runs in the launcher's `BEGIN IMMEDIATE` claim transaction. Dry
run remains available without approval but is physically guarded at the browser
layer by CDP request/form interception.

Rationale:

- retrying after the agent reached a submit button can create duplicate employer
  submissions
- approval is only binding if it is enforced by the backend claim, not only by
  UI affordances
- prompt-only dry-run instructions are insufficient protection against hostile
  or surprising pages

Consequences:

- ambiguous live runs after submit intent park in `needs_verification` for
  human resolution instead of being auto-requeued
- live runs without approval stay pending and record an awaiting-approval event
- an owned email approval refusal before submit intent restores its own attempt
  allowance at settlement or recovery without erasing the claim and refusal history
- every run persists raw agent output, and successful live results persist
  confirmation evidence with conservative verification confidence

## 2026-07-20: Confirmed Facts And Canonical Identity Gate Repeat Applications

Status: accepted

Decision: every live Apply claim evaluates repeat risk from two explicit source
families: canonical job identity (including accepted duplicate links) and
confirmed application facts. A match to the same canonical opening blocks by
default. A conservative exact normalized employer plus materially equivalent
role match requires an explicit, reasoned confirmation bound to the target,
selected prior application, and current SHA-256 evidence fingerprint. That
confirmation authorizes one live claim and is consumed atomically by the worker.

Confirmed facts are `ApplicationSubmitted`, `ApplicationManuallyMarked`, a
reviewed `applied_confirmation` outcome, or a compatible historical applied
fact. Pending suggestions, free-text notes, dry runs, submit intent alone,
failed pre-submit attempts, and inferred assumptions are excluded. Employer
normalization removes only presentation differences and legal suffixes; role
normalization uses a bounded alias set and removes presentation-only work-mode
tokens. It does not fuzzy-merge employers or distinct roles.

Rationale:

- alternate source and apply URLs can rediscover one opening after an
  application has already been confirmed;
- title or employer similarity alone cannot safely rewrite application history;
- an override is meaningful only when the authoritative mutation boundary can
  prove what evidence the user inspected and consume it once; and
- repeat protection complements rather than replaces approval binding,
  submit-intent at-most-once behavior, and ambiguous-crash verification.

Consequences:

- the API and Apply Review expose the same bounded evidence, status, prior job,
  reason, override, and audit trail that the worker recomputes;
- additive override, consumption, and audit tables preserve historical facts
  unchanged while making decisions inspectable;
- the standing loop, direct API/RPC dispatch, stale UI state, and concurrent
  claims cannot bypass or reuse the confirmation; and
- the identity and audit contract can support later policy gates without adding
  those policies here.

### Amendment 2026-10-07

Amended 2026-10-07 by [Semantic Judgments Are LLM Determinations](#_2026-10-07-semantic-judgments-are-llm-determinations). Only reviewed application facts establish prior application history. Exact canonical identity and accepted duplicate links block repeat submissions. A model determines materially equivalent roles at the same employer, citing the two canonical job records; both runtimes read its persisted result. Missing and uncertain determinations are visible and block live submission. Equivalent roles require a reasoned confirmation bound to the exact evidence fingerprint, with one-attempt consumption. No employer suffix list or title aliases infer equivalence. Native write leases and explicit submission authorization remain mandatory.

## 2026-07-29: Keep Final Browser Submit Below The Page-Reading Model

Status: accepted

Decision: supersede the autonomous browser-commit portion of the 2026-07-03
decision. Model-driven browser sessions are transport-locked and may not perform
the final browser submit. Ordinary live browser-form runs stop with
`trusted_final_submit_required` before prompt rendering, browser launch, or
agent execution. The saga independently rejects an unlocked live browser
configuration before launch, and the agent adapter rejects `dry_run=False`
before writing runtime files or starting a subprocess.

The boundary may be relaxed only after JobCtrl has a canonical final-form
manifest assembled from trusted profile/material authorities, a human or
deterministic approval bound to that exact manifest, and a one-shot submit
mediator below the model. The existing owned Gmail sender remains available for
an exact-approved recipient/attachment candidate. It rechecks the active
capability and records `ApplySubmitIntended` immediately before sending.

Rationale:

- the model reads attacker-controlled ATS content, so prompt instructions
  cannot make generic final-click authority trustworthy;
- origin confinement prevents cross-origin escape but cannot prove that the
  final same-origin form fields and action are the ones the user approved; and
- a conservative manual boundary is smaller and safer than inventing an
  incomplete trusted-manifest protocol inside the agent.

Consequences:

- browser-form rehearsals remain available, but users complete final browser
  submission manually;
- direct use-case, saga, or adapter calls cannot bypass the boundary;
- `applyApprovalRequired` still gates live claims while enabled, but disabling
  it cannot grant browser-submit authority; and
- at-most-once submit intent now describes owned email sends, not model clicks.

## 2026-07-03: Temporal Loop Closure — Finalize Activities + Describe Reconciler, Deterministic Workflow IDs

Status: accepted

Decision: Temporal workflow execution becomes visible and self-terminalizing
without a TypeScript Temporal SDK and without trigger-coupled reapers.

- **`Workflow*` event family** — `WorkflowStarted`,
  `WorkflowCompleted`, `WorkflowFailed`, `WorkflowCanceled`, `WorkflowTimedOut`,
  `WorkflowTerminated` — landed in lockstep across the Python and TS event
  registries and the web invalidation router. They carry
  `workflowId`, `workflowType`, an input summary, and a terminal status within
  the existing 12-state `WORKFLOW_RUN_STATUSES`.
- **Loop closure via finalize activities.** Every workflow emits a
  `WorkflowStarted` marker at the top and records exactly one terminal event
  through a finalize activity (`infrastructure/temporal/finalize.py`) that
  reuses `record_job_event` + a projection refresh. Normal completion →
  `WorkflowCompleted`; a stage/exception failure → `WorkflowFailed`.
- **Describe-based reconciler** in the worker heartbeat loop (15s) backstops
  finalize: it `describe`s each open `workflow_run_projections` row and
  terminalizes CLOSED executions (mapped to the matching terminal event) or
  NOT_FOUND executions (dev-server history loss → `WorkflowTerminated`), leaving
  RUNNING rows alone. Cancellation and worker-crash/timeout terminalization
  flow through the reconciler because Temporal cancels newly-scheduled
  activities during workflow cancellation, so finalize cannot record from the
  cancel path.
- **`workflow_run_projections`** is a new Python-sole-writer projection (folded
  from the `Workflow*` events under the shared `operations_projections`
  watermark, mirrored read-only in `apps/api/src/projections.ts`). It is the
  unified list source for the Workflow Runs view across all workflow types;
  `apply_run_projections` remains the apply-specific detail projection and
  enriches apply rows via a LEFT JOIN.
- **Deterministic workflow IDs + overlap policy.** `WorkflowStartSpec` carries
  `id_conflict_policy` / `id_reuse_policy`; the default starter passes
  `USE_EXISTING` + `ALLOW_DUPLICATE`, so a double-start of a deterministic id
  returns the running handle instead of a duplicate execution. `apply_action`
  derives a stable `apply-{jobKey}` id for single-job applies; the pipeline
  orchestrator keeps `run-{uuid}`. Batch/continuous apply ids are deferred to
  P2.
- **JSON-RPC hang closure.** The Python `JsonRpcServer` dispatches each request
  on a bounded thread pool (stdout writes serialized under a lock), so a
  slow/hung handler no longer head-of-line-blocks cancel; the TS adapter has a
  per-request timeout; the api-client wraps every fetch in an AbortController
  timeout. Out-of-order responses correlate by JSON-RPC `id`.

Rationale: the 2026-07-02 resilience audit found Temporal wired but sidelined —
results unread, failures invisible, recovery trigger-coupled. Finalize plus a
describe reconciler make terminal state durable and self-healing while keeping
the Python-native JSON-RPC boundary (no `@temporalio/*` in TS).

Consequences:

- Cancelling a pipeline/apply workflow currently surfaces as a visible failed
  terminal (the workflows catch the cancellation `ActivityError` as a stage
  failure); true `WorkflowCanceled` status for those workflows lands with P1's
  cancellation work (CC6). The reconciler already maps genuinely-CANCELED
  executions to `WorkflowCanceled`.
- Historical apply runs that predate the `Workflow*` events do not appear in
  the unified runs list until they re-run (accepted cutover loss per
  `feedback_no_strangler.md`); the dashboard's recent-apply panel is unchanged.

Cites: `docs/plans/implemented/2026-07-03-temporal-native-rearchitecture.md` (P0).

## 2026-07-03: DiscoverWorkflow And Default-Off Temporal Schedules

Status: accepted

Decision: discovery is a tenant-scoped `DiscoverWorkflow` with deterministic id
`discover-{tenantId}`. The workflow plans source families, executes one
source-family activity per planned family with real `DiscoveryRunProgress`
heartbeats, drains enrichment in a separate activity, and then starts
`JobPreparationWorkflow` children. The legacy discover/enrich reaper is deleted;
worker death is recovered by Temporal retry/resumption and workflow finalization.
Local Temporal Schedules are supported but disabled by default. Worker startup
reconciles `jobctrl-discovery-local`: disabled settings delete the schedule;
enabled settings create or update a cron schedule with
`ScheduleOverlapPolicy.SKIP`.

Rationale:

- source-family activities give Temporal a real heartbeat and retry boundary
  without retrying the entire discovery batch
- disabled-by-default schedules avoid surprising background crawling on fresh
  installs
- concrete failed source ids are required for source-quality quarantine and
  circuit-breaker attribution

Consequences:

- `run_stage discover` returns the existing `discover-{tenantId}` workflow
  handle when a discovery run is already live
- source failures are attributed to their concrete `source_id`; repeated
  failures quarantine only the failing source
- the removed `discovery_run_projections` write-only table no longer owns any
  read-model behavior; source health is projected through `source_quality_stats`

## 2026-07-03: One Temporal Execution Path For Long-Running Work

Status: accepted

Decision: every long-running entry point starts a Temporal workflow. The CLI,
JSON-RPC handlers, local actions, and API-facing dispatch paths share workflow
spec builders; the in-process pipeline runner and compatibility re-exports are
deleted.

Rationale:

- local workflow recovery, retries, cancellation, and visibility should be the
  same whether a user starts work from the UI, CLI, or JSON-RPC
- fallback execution hid failures from the runs UI and could not survive worker
  interruption
- deterministic workflow IDs preserve idempotency where duplicate dispatch is
  unsafe

Consequences:

- `jobctrl run` and per-stage commands require a reachable Temporal server
  plus a running JobCtrl worker
- workflow start failures are reported immediately with no in-process fallback
- `_run_stage_observed` remains the stage event/metric/span boundary inside
  activities

## 2026-07-03: Local LLM Spend Ceiling

Status: accepted

Decision: record local LLM token usage into `llm_spend` and enforce a daily
budget before workflows that can spend tokens begin their heavy activity.
`dailyBudgetUsd` defaults to `25`; `0` means unlimited.

On 30 November 2026 the model gateway added an opt-in weekly account threshold
for Codex subscription billing. A provider-reported weekly window can establish
total account usage. Per-thread credit estimates cannot establish JobCtrl's
percentage of the included allowance without a total in the same units.
Requiring that percentage therefore pauses new subscription calls. Dollar and
lane-token policies continue to apply independently. [Quota observation and admission](architecture/observability.md#model-receipts-and-spend).

Rationale:

- local automation can issue many LLM calls after a broad discovery run
- the budget check needs to happen in the durable workflow path, not only in UI
  controls
- spend visibility belongs in the same operations/health surface as worker
  health because it is an operational readiness signal

Consequences:

- usage is captured at existing LLM span / SDK usage points without
  double-counting
- over-budget workflows fail fast with non-retryable `budget_exceeded`
- Preferences and health expose the configured budget and today's estimated
  spend

Amended (2026-09-22): `llm_spend` is keyed by UTC day and explicit product lane.
The global USD ceiling remains authoritative across the sum of all rows. Each
known lane also has a configurable observed input-plus-output token threshold;
omitted or `0` means unlimited, and admission stops at or above the threshold.
Provider/retry boundaries repeat workflow preflight authority. Usage persists
before downstream validation failures, while repeated callbacks for one
observation remain idempotent. Cached input and reasoning output are subsets and
are not added twice. An admitted call may overshoot because no proven maximum
call cost exists; the design does not reserve tokens or claim a strict in-flight
cap.

Amended (2026-11-03): budget admission and complete accounting reports have
separate requirements. When both the global USD budget and the current lane's
token threshold are zero, an unresolved prior observation cannot impose a
disabled limit. Admission returns unknown totals with `accounting_complete =
false` and permits new work; the receipt boundary rechecks those saved limits.
Positive limits still require resolved accounting. Health/digest reporting,
receipt integrity checks and native rollback gates remain strict, and unlimited
mode neither deletes receipts nor fabricates usage. Idempotent reconciliation
of uncertain aggregate-ledger writes remains an outstanding recovery limitation.

## 2026-07-03: Heavy Sync RPC Handlers Become Workflows

Status: accepted

Decision: `profile_import` and `refresh_compensation` are Temporal workflows.
Profile import wraps the existing implementation in an activity; compensation
refresh has a shared core under `infrastructure/compensation/` and one workflow
activity.

Rationale:

- both operations can block the long-lived JSON-RPC worker thread
- workflow conversion gives the runs UI, finalize events, cancellation, and
  reconciler the same visibility as stage/apply work
- the TS API already handles the workflow-run result shape

Consequences:

- callers receive `{runId, workflowId, firstExecutionRunId}` and observe
  completion through the workflow-runs read model
- the old synchronous handler body is not retained as a compatibility wrapper
- tests cover the extracted compensation core separately from RPC dispatch

## 2026-07-03: Classified Errors Drive Temporal Retry; Bounded Attempts

Status: accepted

Decision: worker activities raise classified domain errors that map to Temporal
retry behaviour, and activities are interruptible. Retryable failures retry
within the activity's policy; non-retryable failures (e.g. `budget_exceeded`
from `BudgetExceededError`, `domain/errors.py`) fail fast without retry. LLM
retries and per-stage score attempts are explicitly bounded.

Rationale:

- retrying a non-retryable failure (budget exceeded, permanent validation error)
  wastes spend and hides the real cause
- unbounded LLM retries and score attempts can run up cost after a broad
  discovery run
- interruptible activities let cancellation and timeouts take effect promptly

Consequences:

- Temporal retry policy is driven by error classification, not a blanket policy
- score attempts are capped and LLM retries are bounded (P1a)
- non-retryable errors surface as terminal workflow failures in the runs view

Cites: PRs #231 (P1a: bound LLM retries, cap score attempts), #235 (P1b:
classified errors into Temporal retry, interruptible activities).

## 2026-07-03: Per-Job JobPreparationWorkflow Replaces The Preparation Queue

Status: accepted

Decision: per-job preparation (enrichment → scoring → tailoring eligibility →
material generation or suppression) is a per-job Temporal workflow,
`JobPreparationWorkflow` with deterministic id `prep-{jobKey}`, exposed behind a
preparation port (`domain/ports/preparation.py`). It replaces the earlier
in-process preparation queue. `DiscoverWorkflow` starts one preparation child per
discovered job.

Rationale:

- a per-job workflow gives each job its own retry, timeout, heartbeat, and
  finalize boundary instead of one coarse queue
- deterministic ids make double-start idempotent (a live job returns the running
  handle)
- preparation lifecycle becomes visible in the runs read model like other
  workflows

Consequences:

- preparation emits `PreparationWorkItem*` lifecycle events
- per-job stage truth remains in `JobPipelineState`; preparation orchestrates, it
  does not own stage-state invariants
- the in-process preparation queue and its reaper are removed

Cites: PR #237 (P3).

## 2026-07-05: Score-As-You-Discover Streaming In DiscoverWorkflow

Status: accepted

Amendment (2026-08-03): the durable per-job commit, not source-family
completion, is the streaming boundary. `DiscoverWorkflow` now starts one
execution-scoped enrichment activity alongside source producers, stops it when
all producers finish, and retains per-family preparation fan-out plus terminal
enrichment/fan-out as idempotent backstops. This corrects the original
per-family design, which still forced every JobStreaming search unit inside a
broad-board family to finish before any of that family's jobs could enrich.

Decision: `DiscoverWorkflow` scores jobs as it discovers them. After **each
source family completes** it runs enrichment + preparation fan-out for that
family's jobs immediately, instead of once after every family. Three sub-choices
resolve the streaming plan's open decisions:

1. **Progress model.** The denominator stays fixed at plan time
   (`progress_total = len(families) + 2`) and the counter is monotonic: family
   source activities advance it, and a terminal reconcile enrichment +
   preparation finalize it to 100%. The per-family streaming passes are
   **progress-silent** (`progress_total=0`), so the Runs bar never oscillates or
   shrinks. Incremental scores reach the UI through the independent
   `JobScored` → projections → SSE path, not the progress bar. No new
   `discovery_runs` columns, so both projection builders stay in parity.
2. **Phase-1 shape.** Per-family streaming passes **plus** a terminal reconcile
   enrichment + fan-out (plan option (b)). The terminal pass remains
   authoritative for the tolerated-partial-failure folding (succeed if ≥1 family
   completed; fail as `discovery_source_failed` only if all failed) and for
   progress finalization; the streaming passes are additive and best-effort (any
   non-cancellation failure is left for the terminal pass to sweep up, deduped by
   the deterministic id). This keeps the existing folding + progress semantics
   unchanged and low-risk.
3. **Race-free repeated fan-out.** The per-job workflow id
   `prep-{idempotency_key}` + `WorkflowIDConflictPolicy.USE_EXISTING` make N
   fan-out invocations start exactly one workflow per job. Because the
   idempotency key includes `kind`, a fresh job that crosses
   `pending_score` → `pending_tailor` mid-tailor would otherwise be re-derived as
   a second `TAILOR_RESUME` workflow racing its own in-flight `SCORE_JOB`
   workflow (Phase 2's per-job handoff scores jobs the instant they are
   enriched, so this is reachable well before end-of-run). To prevent that
   double-tailor, the fan-out gains an `include_pending_tailor` flag and a
   one-time straggler sweep (`include_pending_tailor=True`) runs **before the
   family loop** — the only moment `pending_tailor` holds only pre-existing
   scored-but-not-tailored work and cannot contain a fresh job already owned by
   a this-run `SCORE_JOB` workflow. Every family + terminal fan-out is
   score-only. (Running the sweep up front, rather than on the first completed
   family, is also what keeps it correct when families run concurrently in
   Phase 3.)
4. **Phase 2 handoff mechanism (Temporal-native, event-driven).** A job's
   preparation starts the moment it is individually enriched, not after its whole
   family. The mechanism is event-driven from **inside** the enrichment activity
   (an `on_job_enriched` callback threaded to `enrichment/detail.py`, fired per
   job after its commit), chosen over ad-hoc polling. Because the start is a side
   effect inside the activity, `DiscoverWorkflow`'s command history is unchanged
   (determinism/replay safe). The per-job start uses the same deterministic
   `SCORE_JOB` id as the fan-out, so the handoff and the reconciling fan-outs
   converge on exactly one execution per job (`USE_EXISTING`); a re-enrichment
   that changes `source_event_id` legitimately forks a new workflow. Per-job
   starts are serialized by a lock (site enrichment can run in parallel threads)
   and are best-effort (a start failure is logged and left for the fan-out
   backstop, never mistaken for an enrichment failure).

Rationale:

- Time To First Score drops materially: an early family's jobs are scored while
  later families are still crawling, instead of after the whole run.
- Every prior invariant holds — fan-out idempotence (I1), tolerated
  partial-source failure (I2), determinism/replay (I3), the daily spend ceiling
  and per-job preflight (I4), the `min_score` gate (I5), cancellation/heartbeats
  (I6), and honest monotonic progress (I7).
- Reusing the existing terminal pass for folding + progress keeps the blast
  radius small and the read-model parity intact.

Consequences:

- `DiscoveryPreparationFanoutInput` / `start_discovery_preparation_workflows` /
  `derive_preparation_targets` gain an `include_pending_tailor` flag (default
  `True` preserves the pre-streaming full derive).
- Fan-out and enrichment activities now run per completed family plus once at the
  terminal reconcile; repeated invocation is safe by construction (I1).
- Phase 2 adds a `per_job_handoff` flag + prep params on the enrichment activity,
  a `start_job_preparation_workflow` single-job starter, and an opaque
  `on_job_enriched` callback threaded from the activity to `enrichment/detail.py`
  (`run_discovery_enrichment_stage` → `_run_discovery_enrichment_until_idle` →
  `_run_enrich` → `run_enrichment` → `_run_detail_scraper` → `scrape_site_batch`).
- Phase 3 (parallel source families) is **gated, default off** through the
  SQLite-backed Discovery Runtime `max_parallel_families` setting (default `1`
  = sequential = today's behavior). Values > 1 process families in batches of
  that size — the source
  crawls run concurrently (`asyncio.gather`), then the batch's enrichment +
  score-only fan-out runs once (enrichment never runs concurrently). The cap is
  resolved at planning time and threaded through the plan so the workflow stays
  deterministic; results fold in submission order; a canceled source cancels the
  whole run. Browser concurrency is the first-class risk, so the default is off
  and a worker-capacity analysis lives in
  `docs/architecture/pipeline/concurrency.md`; the owner tunes the cap and runs a
  soak before relying on it. A finer-grained cross-activity browser
  pool/semaphore is a documented follow-up if the family cap proves insufficient.

Cites: R9 streaming-pipeline-latency plan
(`docs/plans/implemented/2026-07-05-streaming-pipeline-latency-plan.md`), Phase 1.

## 2026-07-05: Career Evidence Map Is An Operations Read Model Over Existing Facts

Amended 2026-10-18 for selected-job demand: the existing map remains derived.
Operations separately owns explicit dated cohort snapshots, source-bound
`career_demand_comparison` determinations and user-chosen learning/evidence
milestones on the existing exact-v14 journal. A no-model source review precedes
browser comparison; Profile-lane spend and strict citation/fingerprint checks
precede acceptance. Milestone completion is user-attested activity with retained
origin/history, never proof of capability, a readiness score or a Profile/fit
write. Changed inputs mark historical records; failed refreshes preserve the
last accepted comparison. See [the workflow](user/scoring-and-employer-analysis.md#selected-job-demand-and-learning-milestones).

Status: accepted

Decision: the Career Evidence Map is an Operations / Read-Side model that
inverts existing canonical facts. It reads Candidate Profile proof points and
skills, Materials bullet provenance, Scoring requirement-fit items, and
generation-time coverage audits. It does not create profile facts, score facts,
or materials facts.

Rationale:

- users need to inspect where a proof point was used across resumes and fit
  reports, but those uses are already recorded per artifact and per job
- Operations is the existing owner of projection-backed read models that compose
  several bounded contexts for UI consumption
- deriving the map from canonical rows preserves the auditability rule: every
  displayed claim has one source of truth

Consequences:

- the public DTO uses camelCase read-model fields and deep-link-ready usage refs
- the implementation must not infer missing or covered evidence from job
  keywords alone; gaps come from recorded fit/coverage facts
- if the index is projected, both the Python and TypeScript builders must emit
  the same shape and parity fixtures must cover it

Cites: `docs/plans/implemented/2026-07-05-evidence-map-interview-prep-plan.md` (Phase 0).

## 2026-07-05: Interview Preparation Is Grounded, Gated, Generation-Versioned Material

Status: accepted

Decision: Interview Preparation is a generated-materials capability for
before-interview preparation only. Prep items are generated from existing
grounded data, carry evidence and requirement provenance, pass the existing
fabrication/claim-grounding/judge gates, and are persisted as
generation-versioned material. The product has no live, in-session, streaming,
transcript, microphone, or real-time answer-assistance state or endpoint.

Rationale:

- interview prep is only useful if the candidate can defend every claim from
  their real profile evidence and accepted materials
- the Materials context already has the truthfulness gates needed to reject
  invented metrics, titles, employers, and named technologies
- a dedicated no-live-assistance invariant prevents boundary drift into
  unethical in-interview assistance

Consequences:

- prep generation is explicit and user-initiated; it is not part of discovery or
  per-job preparation auto-spend
- failed or regenerated prep never destroys the last accepted generation
- post-interview reflection remains an Apply outcome note, not an interview
  assistant transcript or live-session artifact

Cites: `docs/plans/implemented/2026-07-05-evidence-map-interview-prep-plan.md` (Phase 0).

### 2026-11-30 extension for practice and post-round evidence

A candidate can rehearse before a real interview and manually supply speaker turns after it. The original boundary against in-interview answer assistance still applies. Every attempt references one stable item, exact prompt or staged probe, and immutable workbook revision. A saved debrief owns its source turns and comparative readings. Applications owns the actual outcome.

Provider feedback requires a separate deliberate request. Interviews admits the exact saved subject through a durable action, checks source, execution and receipt identities, and refuses stale, uncited or invalid responses while retaining prior accepted feedback. User recollections, transcripts and coaching are independent of confirmed Profile evidence.

### 2026-11-30 extension for private round workbooks

The Interviews owner retains each job's ordered workbook revision and explicit source labels, independently of versioned model-generated preparation. Editorial sets can seed many questions. Only the explicitly selected catalog cards and their individual evidence selections enter a generation.

### 2026-10-02 extension: Shared catalog, retained context, and separate notes

The first-release integration in [#993](https://github.com/ebarti/JobCtrl/issues/993)
keeps Materials ownership while adding a native Interviews composing view and
one packaged, versioned catalog shared by Python and TypeScript. The authored
research/metadata compiles deterministically; installed readers do not parse
repository prose or depend on a plugin. Explicit responsibility tags and answer
formats avoid deriving applicability from a title or forcing every answer into
STAR.

Question-specific evidence choices are explicit: automatic selection, a bounded
ordered set of accepted profile evidence, or an empty choice that produces gaps.
The request binds user choices to the current profile version and rejects stale
or foreign evidence before provider spending. User notes cannot become accepted
evidence through this path.

Job preparation retains selected-card snapshots, evidence-selection mode/IDs, relevant generation-time
profile excerpts, input bindings, rationale, and model/prompt/gate versions.
Current changes produce read-side stale annotations instead of rewriting old
prep. Version numbers alone are insufficient when the old source is not
retained. User notes have independent tenant/job/question revision history and
expected-revision saves; their user-statement status and edits cannot inherit
generated-audit support or mutate Profile, fit, or Apply.
The server binds a note origin to the same retained selected question and
derives its card/catalog/context provenance; client claims cannot manufacture
that association. Independent notes carry no generation context.

Exact-schema v12 uses the existing stopped, independent candidate migration and
native activation/rollback boundary. No runtime ensure-column or hidden event/
artifact-metadata storage seam is introduced. Public catalog reads remain
asset-backed without SQLite or a provider. Safe events invalidate private
prep/note reads without carrying their text.

Draft guidance and synthetic fixtures do not validate automated assessment or
content efficacy. Reusable no-job preparation and typed rehearsal/calibration
remain later phases; the existing no-live-assistance decision still applies.

Owners: [Materials](architecture/materials.md#stored-interview-preparation),
[Storage](architecture/storage.md), and the
[API contract](api/complete-contract.md#interview-catalog-preparation-and-notes).

### Amendment 2026-10-07

Amended 2026-10-07 by [Semantic Judgments Are LLM Determinations](#_2026-10-07-semantic-judgments-are-llm-determinations). The public catalog, explicit selections, immutable generation context/digest, notes and factual confirmation boundaries remain. Automatic question selection and evidence relevance/authority are model determinations with catalog/profile ID fences. Each question is generated separately using only that question's accepted evidence. An explicit empty selection produces gaps and guidance, never borrowed history. A claim verifier extracts propositions and judges support and C07 negotiation guidance. The independent quality judge remains. Unsupported or invalid output enters repair/fail handling and a failed refresh retains accepted prep. The grammar engine and sentence corpus are removed.

## 2026-07-05: Outcome Analytics Are Read-Only And Sample-Gated

Status: accepted

Decision: outcome analytics are a read-side Operations concern exposed through
`GET /v1/analytics/outcomes`. The endpoint reads integer counts from
`dashboard_projections.outcome_conversion_json`; rates are derived only in the
TypeScript read model and are `null` below `MIN_CONVERSION_SAMPLE` (`5` by
default). The analytics contract carries `n` beside every rate. The band
vocabulary decision is explicit: keep the existing parity-guarded score-band
breakdown as `byScoreBand`, and add a separate canonical requirement-fit
breakdown as `byFitBand`. Apply mode is projected as
`automated_live`, `manual_marked`, or `external_confirmed`; dry-runs are excluded
from the applied denominator. Accepted resume template and tailoring policy are
projected onto `job_list_projections` for `byTemplate` and `byPolicy`.
Response-time medians are derived from `applied_at` and response-kind outcome
timestamps; suggestion review counts come from decided
`application_outcome_suggestions` rows.

Rationale:

- integer-only projection keeps the Python and TypeScript builders byte-parity
  friendly and avoids cross-runtime float drift
- low-volume single-user data needs counts-only rendering below the sample floor
- score band and fit band use different vocabularies, so merging them would make
  the read model ambiguous
- analytics describe recorded outcomes and stay outside scoring, ranking,
  thresholds, discovery scheduling, and apply eligibility

Consequences:

- new dimensions require updates in both projection builders and the shared
  parity fixture
- clients consume already-gated rates and cannot compute sub-threshold
  percentages from the analytics response
- template/policy/time-to-response analytics reuse the same threshold and
  read-only boundary

Cites: PR #273 (`MIN_CONVERSION_SAMPLE` baseline) and R4 outcome analytics.

## 2026-07-05: Saved Table Views Stay Client-Persisted Templates

Status: accepted

Decision: saved table-view definitions and table presentation state live in a
versioned Zustand `persist` store (`jh:saved-table-views`). Active Jobs filters,
sort, page, and page size remain URL state. Applying a saved view writes those
URL-owned dimensions through router navigation and applies only presentation
dimensions directly from the client store.

Rationale:

- filters and sort are already bookmarkable URL state and feed the route loader
  query key
- table views are local UI templates, not backend domain data or cross-device
  settings
- the client store follows the same migration-safe pattern as other persisted
  UI preferences and can drop renamed/removed column ids without corrupting a
  view

Consequences:

- a saved view is not a live second copy of the current URL filters/sort
- editing filters after applying a view does not mutate the saved template
  unless the user explicitly saves/updates that view
- server-side or shareable saved views would require a separate future
  aggregate/API decision rather than repurposing this local store

## 2026-07-05: Daily Digest Stays Local And Explicitly Acknowledged

Status: accepted

Decision: the daily digest is an on-demand local read model exposed through the
dashboard and CLI. Passive reads never advance `digest_state`; only an explicit
acknowledge action records the reviewed watermark. Digest deep links carry
filters and sort in the URL, and acknowledge emits `DigestReviewed` so the SSE
router refreshes the local digest query.

Rationale:

- the digest summarizes sensitive local job/application state and should not
  introduce email, push, webhook, SMS, or hosted delivery in this scope
- timestamp watermarks make "new since last review" auditable across the web
  app and CLI
- UTC follow-up cutoffs keep the TypeScript and Python digest reads in parity
  and resolve the local-vs-UTC boundary inconsistency in favor of one rule

Consequences:

- dashboard load and `jobctrl digest` are passive until the operator chooses
  "mark reviewed" or `--acknowledge`
- future scheduled or external delivery needs a separate opt-in design and
  safety decision
- TypeScript/Python parity fixtures guard count drift between the API and CLI

## 2026-07-06: Crawl Politeness / Third-Party-Control Compliance Layer

Status: accepted; robots enforcement superseded by the 2026-09-13 decision below;
request identity amended on 2026-10-23 below

Decision: every outbound discovery/enrichment fetch — the `urllib` client, the
`python-jobspy` invocation boundary, and every Playwright navigation — routes
through one process-shared politeness gateway (`infrastructure/network/`). The
gateway honors `robots.txt` for page-rendering methods (D6: fail-closed on an
inconclusive fetch — `5xx` or timeout — but fail-open with a warning when the
robots endpoint is definitively absent — DNS failure or refused connection),
paces per host (min-interval + concurrency cap), bounds each
run's request budget, and stamps a single honest, owner-configurable
`User-Agent` that never impersonates a browser. Robots-deny, rate-limit, and
budget-exhaustion are recorded as first-class **outcomes** (never scrape errors)
and surfaced per source in the discovery UI.

Rationale:

- pre-R10, fetch paths ran with no robots handling, no shared rate limiting, and
  some browser-spoofed identities — publishing that is the exact risk gate G1
  exists to close
- one choke point means a new fetch surface cannot silently reintroduce a bypass
  (an AST tripwire test enforces this), and pacing survives `ThreadPoolExecutor`
  fan-out because the limiter is a process singleton
- recording blocks as outcomes (not errors) keeps root-cause signal honest: a
  source that yields nothing shows _why_ without inflating scrape-failure counts

Consequences:

- documented public JSON APIs (Greenhouse/Lever/Ashby/Workday CXS) are
  robots-exempt at their API host (D2); page-rendering methods are robots-checked
- robots unreachability follows the D6 split: a `4xx`/`404` is _no restrictions_
  (allow), a `5xx`/timeout fails closed and re-checks on a short TTL, and a DNS
  failure / refused connection fails open with a warning — so a host that refuses
  `/robots.txt` while still serving content is crawled unenforced (the accepted
  D6 trade-off)
- broad boards fetched by `python-jobspy` are policed only at the invocation
  boundary (budget + pacing) because that library owns its internal transport;
  `jobctrl doctor` discloses when they are active
- the authenticated LinkedIn path is an owner-scoped exception (real logged-in
  session, its own browser identity) that still applies rate + budget
- a server `Retry-After` is clamped at the limiter sink so a hostile header
  cannot freeze a pooled worker; an over-clamp value is recorded as rate-limited
  and skipped rather than slept
- the honest UA's product token and contact are owner-tunable in Discovery
  Runtime's SQLite-backed policy; per-host rate/concurrency/budget defaults live
  on each `SourcePolicy` (a registry policy editor is deferred, D4)

Cites: R10 crawl-politeness train (PRs #297 → #315); plan
`docs/plans/implemented/2026-07-05-crawl-politeness-plan.md`; gate G1 in
`docs/plans/2026-07-03-oss-release-remediation-spec.md` §5.

Amended (2026-07-17): JobStreaming 0.0.2 replaced `python-jobspy` at the
broad-board provider boundary. The invocation-level politeness exception is
unchanged because JobStreaming still owns the internal board transports. The
caller/provider durability split is recorded in the 2026-07-17 ADR below.

## 2026-07-06: Contact and Outreach Bounded Context With No Auto-Send

Status: accepted

Decision: add a ninth bounded context, **Contact & Outreach** (Supporting
Domain), that owns durable **contact records** (recruiter, hiring manager,
referrer, warm intro) linked to a company and/or an application, with
**inspectable provenance on every stored fact**. Phase 1 ships the `Contact`
aggregate only — create, update, CSV import, soft-delete, provenance, projections,
read APIs, and the Contacts UI. This adds a context; it does not fork or
strangle an existing one.

The context is deliberately stricter than every send-capable design in the
backlog: **it has no send transport of any kind, and the product never sends.**
Contacts are records; JobCtrl drafts nothing and sends nothing in this scope.
Contact data is advisory — it never feeds apply eligibility, scoring, ranking, or
thresholds.

Two supporting decisions land with it:

- **User-imported contact lists.** Initially CSV-only. Amended 2026-09-22
  for [issue #900](https://github.com/ebarti/JobCtrl/issues/900): the existing
  workflow also accepts a bounded vCard 3.0/4.0 subset, with a read-only preview,
  visible unsupported/malformed outcomes, duplicate detection, and explicit
  confirmation. Every imported fact still uses `sourceKind = user_imported_list`,
  `sourceRef = <filename>`, `captureMethod = manual`. The
  [contact import guide](user/contacts-and-outreach.md#contact-import) owns the
  supported fields and limitations. No send or enrichment transport is added.
- **Generic event-log identity (schema v2).** `job_events` gains generic
  `entity_kind` / `entity_ref` columns so contact-only events carry honest
  identity (`entity_kind = 'contact'`, `entity_ref = <contactId>`) instead of
  overloading the nullable `job_url`; application-linked contact events still key
  on the job's `job_url`. The SQLite `user_version` is bumped to `2` on both
  runtimes (`SCHEMA_VERSION` in `database.py`, `SUPPORTED_SCHEMA_VERSION` in
  `apps/api/src/db.ts`).

Rationale:

- contacts have their own vocabulary (person, role, relationship), lifecycle, and
  data that none of the existing eight contexts own; bolting them onto Discovery
  (which owns `Employer` only as a value object) or Apply (which owns `ApplyRun`)
  would blur those languages
- **auditability:** every displayed contact fact must have a source of truth, so
  provenance is a mandatory value object on every attribute (INV-2), persisted at
  the owning aggregate, projected into `contact_projections`, and rendered in the
  UI — a displayed fact with no provenance is a defect to compute, not a field to
  hide
- **sensitivity:** attribute _values_ (names, emails, notes) are treated like raw
  email bodies in the apply-feedback design — they live only in
  `contact_attributes.value_json`; events, projections, logs, and telemetry carry
  only safe references
- **no-auto-send is the product's stated stance**, not an omission: the repository
  has zero send paths today and this context adds none

Consequences:

- every canonical doc that stated "eight bounded contexts" is updated to nine
  (`docs/architecture/index.md`, `docs/architecture/domain-model/`,
  `docs/architecture/frontend/`, `docs/developer/README.md`); this record
  supersedes the eight-context counts in the 2026-05-06 DDD and frontend ADRs
  above, which stay verbatim per this log's append-only rule
- contact create / update / CSV import / soft-delete are simple state transitions
  hosted directly in the TypeScript API (`apps/api/src/contacts.ts`) per the
  domain-model §6.8 hosting rule; the Python worker's `SqliteContactRepository`
  writes the same canonical tables and event types, guarded by a cross-runtime
  projection parity fixture
- later phases (supervised research, outreach drafts, send logging + follow-ups)
  build on this context; the no-auto-send invariant holds for all of them

Delivered (2026-07-06, Phases 4-5): send logging + follow-ups landed and the
no-auto-send invariant is held by **four enforcement layers** (plan §8.3): (a) the
`OutreachThread` aggregate can only reach a "sent" state through a user-attested
`OutreachSendLog` over an _approved_ draft — mirroring the `ApplyRun`
dry-run/evidence coherence guard — so "approve draft" and "log send" are distinct
actions; (b) a no-send-transport grep guard over the outreach code on both
runtimes; (c) an adapter-never-called test asserting the full lifecycle opens no
transport; (d) a use-case + API gate test that approving records a fact and never
sends. Follow-ups are **surfaced-only**: a conservative suggested date (7 days
after submission, 14 for a subsequent no-reply nudge) that is fully user-editable,
never auto-acted, and never sent; the `due_follow_up_projections` read model
computes "due" over schedule + clock at read time, and any optional recurring
reminder defaults OFF (mirroring discovery `scheduling_enabled = false`). No send
transport, `gmail.send` scope, or dependency on the OSS spec §W1.7 owned-send was
added. Product QA landed a seeded Playwright smoke for the full contact/outreach
path (Jobs detail-workspace contacts, supervised candidate review, `/outreach` draft review,
user-attested send log, due follow-up reminders) plus a regression-matrix row for
the event/projection no-value-leak boundary.

Cites: plan `docs/plans/implemented/2026-07-05-outreach-planner-plan.md`
(§1.1 invariants, §3 owning context, §8 no-auto-send, §9 follow-ups, §16
resolved decisions 1 / 2b / 4 / 5); domain model
`docs/architecture/domain-model/` (§3.11, §4.9, §5.9);
`docs/architecture/read-model.md`; `docs/local-ts-api.md`.

## 2026-07-06: Desktop Packaging Decision Pending Owner TTFV Evidence

Status: pending owner decision

Decision: no go/defer/no-go verdict has been taken yet. The owner will decide
after the real-path first-run TTFV baseline is measured with
`docs/developer/first-run-ttfv.md`.

Options under consideration:

- **Go:** create a future dated plan for a packaged desktop install.
- **Defer:** keep source install as the supported path and set a concrete
  re-evaluation trigger.
- **No-go:** record that packaging does not remove enough first-run friction to
  justify the maintenance burden.

Measured inputs required before the owner records a verdict:

| Input                                                             | Evidence source                                                                                                    | Current state          |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ---------------------- |
| TTFV-1, clean environment to first post-T0 discovered scored job  | three gateable owner-run records from `scripts/ttfv-real.mjs run`, summarized by `scripts/ttfv-real.mjs summarize` | pending owner baseline |
| TTFV-2, clean environment to first reviewable tailored resume PDF | same gateable measurement records and summary                                                                      | pending owner baseline |
| Friction map by phase                                             | `install`, `workspace_init`, `stack_start`, `real_job_pipeline`, and probe timings in each measurement record      | pending owner baseline |
| Platform matrix                                                   | owner's Apple-silicon macOS run is the gate; Linux is optional owner sanity data                                   | pending owner baseline |
| Auth scenario                                                     | owner notes `warm-auth` or `cold-auth` for each run outside committed records                                      | pending owner baseline |

Evidence already known:

- the source install path remains the baseline until the measured TTFV records
  prove otherwise
- a package cannot redistribute vendor binaries; Claude Code remains
  proprietary/no-redistribution, and Codex/Antigravity runtimes arrive through
  pinned PyPI wheels
- a package can wrap setup, launch, shortcuts, code signing, notarization, and
  updates, but it cannot remove real vendor auth, real model latency, or the
  PyPI-delivered runtime install

Owner verdict template:

- **Verdict:** go / defer / no-go
- **Rationale:** measured TTFV table, dominant friction phases, platform
  coverage, and no-redistribution impact
- **Re-evaluation trigger:** for defer/no-go, state the condition that reopens
  the packaging question; for go, link the new dated package plan

Consequences until the owner fills the verdict:

- do not build or design a packaged desktop installer in this workstream
- do not publish a packaging claim based on synthetic or fixture timing
- keep `scripts/ttfv-real.mjs` measurement records outside commits unless they
  have been reviewed for sensitive data

## 2026-07-10: Bundled JobCtrl Distribution With One Public Command

Status: accepted; P0–P7 landed, signed/notarized publication and
published-artifact product QA pending

Decision: proceed with the bundled distribution (the “Go” verdict named in the
2026-07-06 ADR). Curl and Homebrew will acquire the same signed platform
artifact, and every installed user will start and operate JobCtrl through one
native `jobctrl` executable. The launcher will also dispatch the existing
Python CLI through the private runtime, so uv, pnpm, Git, and checkout-relative
commands become contributor-only.

This decision supersedes the unresolved posture in the 2026-07-06 desktop
packaging ADR. Real-path TTFV measurements remain release and regression
evidence; they are no longer a prerequisite for deciding whether the production
distribution boundary should exist.

The production contract is:

- one public executable plus a private versioned payload, not a forced
  monolithic Mach-O;
- the same runtime artifact and `jobctrl start` command after either acquisition
  channel;
- no production dependency on user-installed Git, Node, pnpm, Corepack, uv,
  Python, Temporal, Poppler, Playwright, or npx;
- one managed Playwright Chromium headless-shell revision for core scraping and
  PDF rendering, with no full Chrome/Chromium application in the core payload;
- system Chrome and authenticated browser-profile access are disabled unless
  the user explicitly enables auto-apply or authenticated LinkedIn resolution;
- all legally redistributable runtimes ship in the artifact, while
  non-redistributable provider components are installed and verified by JobCtrl
  from their official channels without exposing package-manager commands;
- versioned, signed updates and rollback preserve the independent
  `~/.jobctrl` state directory.

The first release target is Apple-silicon macOS. Other platforms follow the same
manifest, lifecycle, capability, and clean-machine QA contract without blocking
that initial artifact.

Cites: implemented plan
`docs/plans/implemented/2026-07-10-bundled-jobctrl-distribution-plan.md`; the superseded
pending-decision record immediately above; `docs/developer/first-run-ttfv.md`.

## 2026-07-14: Pipeline Operations Use Immutable Execution Lineage And Privacy-Safe Runtime Telemetry

Status: accepted

Decision: pipeline operations are reported from one current snapshot that
joins immutable Discover execution lineage, durable projection-backed progress,
and fresh privacy-safe worker/runtime observations. It does not infer a run from
mutable source observations, flatten unlike queues into one denominator, or
offer historical point-in-time reconstruction.

The execution identity is `(tenant, Discover workflow ID, Temporal run ID)`.
`discovery_execution_jobs` owns one membership per job and exact run, split into
`observed_this_run` and `existing_backlog`; an observed swept job is promoted,
never duplicated. Explicit plan states distinguish unresolved work from planned
or not-eligible work. Both cohorts participate in the delivered
`discovering`/`draining`/terminal phase calculation.

Progress has two durable authorities:

- canonical `job_stage_states` remains authoritative for per-job
  enrich/score/tailor/cover lifecycle;
- the four `PipelineStep*` events fold attempt-aware execution-owned source
  planning/family, reconciliation, preparation fan-out, backlog-sweep, and PDF
  lifecycle into `pipeline_step_projections`.

`GET /v1/pipeline/operations` keeps `current_execution`, `execution_sweep`, and
`global_outside_execution` scopes distinct. It reports source-family progress
separately from reconciliation and downstream stages. The API selects an active
or draining execution, otherwise the latest terminal execution. At request
time, it derives the app directory from the configured database path, selects
the task queue named by the newest heartbeat for that database/app-dir identity,
and overlays fresh schema-valid rows from that queue plus its freshest typed
Temporal task-queue observation.

Runtime telemetry counts every active activity slot but exposes only a bounded
allowlisted active-item inventory. The interceptor never reads activity
arguments. Unsafe identifiers become non-reversible local opaque references;
raw URLs, descriptions, profile data, prompts, provider output, artifact paths,
payloads, credentials, and exception text are excluded. Unsupported,
unavailable, stale, and invalid runtime observations remain explicit states.

The `pipeline-eta-v1` overall estimator returns a low/high range only when
execution membership is closed, fresh usable capacity exists, every remaining
stage has enough recent successful duration evidence, and shared contention can
be bounded. Per-stage and source-family estimates can price their already-known
scoped backlog before membership closes, subject to the same capacity, evidence,
and contention gates. Otherwise the relevant estimate returns a typed
calibrating, paused, stale, or unavailable state. A numeric range is an
operational estimate, not a completion promise.

Rationale:

- deterministic workflow IDs can be reused, while source observations and job
  stage rows alone cannot prove which Temporal run owns work;
- source-family completion is not whole-pipeline completion, and task-queue
  backlog is an infrastructure unit rather than a job count;
- durable events cannot reconstruct current worker slots or queue pressure;
- operational visibility must not create a new path for private job/profile or
  provider content to enter broad read models or telemetry.

Consequences:

- the current snapshot intentionally mixes rebuildable durable projections with
  freshness-labeled runtime observations; it cannot answer historical capacity
  questions;
- SSE invalidates durable lifecycle changes, while 15-second active / 60-second
  idle foreground polling refreshes heartbeat and task-queue state;
- numeric ETA may remain unavailable under shared-queue contention or sparse
  samples; the UI must render the typed reason rather than invent a countdown;
- `PipelinesView` calls the Operations-owned read hook and passes its typed
  result into Pipeline-owned presentation and controls, using the shared
  redesign layout primitives.

Cites: `docs/api/operations-and-events.md`;
`docs/architecture/pipeline/operations.md`;
`docs/architecture/read-model.md`;
`docs/architecture/observability.md`;
`docs/architecture/frontend/integration.md`.

## 2026-07-15: shadcn Rhea/Base Wrappers Are The Frontend Primitive Boundary

Status: accepted

Decision: the frontend primitive layer uses shadcn's `base-rhea` preset over
Base UI. Generated components are copied into `apps/web/src/shared/ui/` and
become owned JobCtrl wrappers. Bounded contexts and views consume those
wrappers; they do not import `@base-ui/react/*` or `@radix-ui/*` directly.
Radix is not a compatibility layer and direct Radix imports are forbidden.

The boundary is executable. `base-ui-migration-boundary.test.ts` parses all
frontend TypeScript import forms and fails on any direct `@radix-ui/*` import;
its allowlist is empty. It also rejects raw `<select>` elements in favor of the
shared Base UI-backed Select and verifies the isolated root stacking context
used by portaled primitives. Owned wrappers retain focused unit and
accessibility tests for their public behavior; upstream Base UI tests do not
substitute for those wrapper contracts.

Rationale:

- one primitive family prevents incompatible focus, portal, and controlled-state
  semantics from leaking into product contexts;
- the Rhea preset matches the implemented neutral, information-dense visual
  grammar while keeping the Tailwind token contract;
- copied wrappers provide a narrow migration seam and make generated code
  reviewable, editable, and testable as product code.

Consequences:

- future shadcn updates are reviewed as changes to owned code, not accepted as
  an opaque dependency upgrade;
- a future primitive migration begins inside `shared/ui/` and its tests;
- new direct Radix imports, raw select bypasses, or undocumented wrapper
  allowlists fail the migration-boundary fitness test.

Cites: `docs/architecture/frontend/patterns.md`;
`docs/architecture/frontend/testing.md`;
`apps/web/src/shared/ui/base-ui-migration-boundary.test.ts`.

## 2026-07-17: Caller-Owned Search Units Make JobStreaming Resumable

Status: accepted

Amended 2026-11-12 for the current Python implementation and pinned JobStreaming
0.0.5: new plans isolate each selected board into its own immutable unit. Request
adaptation retains authored settings, a run-frozen age reference and conservative
publication-date admission receipts. Terminal source failures and fulfilled
bounded units are read from canonical storage when settling a resumed run;
an exhausted shared job budget must not erase failures or imply upstream
completion. Existing running units may settle as `budget_exhausted`, while
unstarted or scoped-out sources do not count as completed. See the
[Discovery owner](../workers/automation/src/jobctrl/features/discovery/README.md)
for exact source restrictions and precision rules. The historical migration
decision below retains its original dependency version.

Amended 2026-11-16: newly admitted requests freeze
`sourceFetchPolicy=source-native-v1`. Their SDK requests use
`results_wanted=None`, preserving connector-native page volume and bounded
pagination; legacy `resultsPerSite` inputs cannot cap new acquisition. Unmarked
admitted requests keep their original finite units and fingerprints. Discovery
requires explicit SDK support rather than substituting an arbitrary large count.
The transaction committing the last allowed new job also determines that the
shared quota is full. Its receipt is acknowledged before acquisition stops;
other families cannot admit beyond that transaction boundary. Persist
`budget_exhaustion` separately from user cancellation and typed provider
termination. Source completion reasons commit before their acknowledgements;
page/provider limits and unknown termination never establish source exhaustion.
Authentication, source intent, pacing and provider safety bounds remain intact.

Decision: replace the `python-jobspy` provider with pinned JobStreaming 0.0.2,
but keep execution reliability in JobCtrl. For Temporal-backed broad-board
discovery, JobCtrl persists one immutable query/location/board unit under the
exact Discover workflow/run identity. It stores accepted facts and an
idempotent unit receipt before explicitly acknowledging each provider event.
The JobStreaming checkpoint advances only after that acknowledgement.

Every unit claim carries the current Temporal activity attempt and a monotonic
lease epoch. A newer attempt may reclaim unfinished work and fences the older
owner from checkpoints, job writes, and cancellation. Retryable provider
failures resume from the provider checkpoint; an expired cursor is cleared only
after the corresponding error event's checkpoint revision is acknowledged.
Request-fingerprint and cursor-schema incompatibilities fail explicitly.
Cooperative cancellation is terminal and is not a resumable stale state.

JobStreaming owns board adapters/transports, stable job keys, cursor state,
typed errors, cancellation-aware waits, and the explicit-ack event protocol.
JobCtrl owns plan identity, target/provider location separation, acceptance,
deduplication, durable counts and limits, lifecycle, attempt fencing,
checkpoint storage, partial-failure evidence, and the user-visible resumed-unit
count. The internal `jobspy` family/module/source-ID names remain compatibility
identifiers; they do not identify the provider dependency.

Rationale:

- a provider checkpoint proves delivery position, not that JobCtrl committed
  the job and its product-side evidence;
- Temporal retry alone does not make a multi-step activity safe when an older
  worker can finish after its replacement;
- store-before-ack gives at-least-once replay with no accepted-work loss, while
  stable provider keys and receipts make replay idempotent;
- board-specific units isolate cursor reset and typed failure evidence without
  discarding a healthy board's progress; and
- explicit cancellation must preserve user intent instead of being mistaken
  for a killed worker.

Consequences:

- `discovery_search_units`, `discovery_search_unit_jobs`, and hashed
  `discovery_search_unit_filtered_events` are canonical local authorities and
  advance the guarded SQLite schema;
- broad-board query/location/board units run sequentially inside one source
  activity today; parallel durable-unit scheduling is a separate future change;
- the existing non-Temporal compatibility collector can still consume a
  multi-board JobStreaming stream, but it does not claim durable resume;
- Pipelines may show `N resumed`; raw checkpoints, provider payloads, owner
  tokens, and exception text stay out of the read model; and
- the final stack gate must kill a worker after durable storage but before
  acknowledgement, start a fresh worker, and prove exactly-once product counts
  over at-least-once provider delivery.

Cites: `docs/plans/implemented/2026-07-17-resumable-jobstreaming-discovery-plan.md`;
`docs/architecture/pipeline/envelope.md`; `docs/architecture/storage.md`;
`workers/automation/tests/test_jobstreaming_resumable_discovery.py`.

Amended (2026-08-10): the provider pin advances to JobStreaming 0.0.3. Its
normalized, cursor-free `ProviderProgress` observations are projected under the
exact Discover workflow/run identity, while provider totals remain nullable and
separate from JobCtrl acceptance counts and whole-pipeline ETA evidence.

Amended (2026-08-13): a null provider total still forbids a provider-progress
percentage or remaining-page estimate. It does not forbid a separate
source-family range derived from recent completed-family durations when the
planned family count, source concurrency, runtime inventory, and Temporal queue
are bounded. Dormant global rows outside the selected execution become source
contention only when they are queued or observed as active work. Selected-run
sweep demand reserves one slot per remaining preparation workflow and blocks
the source range only when those workflows exceed currently spare capacity.

Amended (2026-08-28): the provider pin advances to JobStreaming 0.0.4 without
changing JobCtrl's request, typed-event, or checkpoint ownership. The provider
release reduces LinkedIn continuation pacing, uses the observed ten-card page
contract, stops after a partial final page, and avoids detail work for identities
already present in the current or resumed provider checkpoint.

Amended (2026-08-29): the provider pin advances to JobStreaming 0.0.5. Provider
search remains listing-only by default. JobCtrl may request detail for one
already-known LinkedIn card after applying saved literal title exclusions,
and only when the sparse card could collide with another stored job on
normalized title and genuine employer. JobStreaming owns that targeted
transport without changing the search checkpoint; JobCtrl owns the decision,
content-identity comparison, durable receipt, limit, and acknowledgement. A
typed detail failure preserves the sparse lead and safely under-merges it rather
than becoming a suitability filter or a title/employer-only merge.

## 2026-07-29: Stable Job Identity And Human-Approved Feedback Learning

Status: accepted

Decision: `JobId` is an opaque, system-generated UUID and the canonical
tenant-scoped identity of a job. Posting and application URLs are external
locators; content and duplicate observations are explicit deduplication
evidence rather than identity. Canonical storage, cross-context references,
events, projections, API contracts, and routes move to `JobId`. A guarded
locator boundary may resolve a posting URL during the one forward migration or
an explicit user/API/import lookup, but current repositories and contracts must
not inspect legacy schema shapes or emit URL-shaped identity.

JobCtrl unifies its existing score-correction calibration anchors, approved
role-match title exclusions, and structured tailoring-review feedback through
typed, provenance-backed `FeedbackSignal` facts and deterministic, versioned
`LearningRecommendation` proposals. The shipped scoring and discovery paths
remain intact and become visible through the shared audit contract rather than
being duplicated. Only explicit reviewed actions become signals.
Recommendations are inspectable and rejectable, show support and contradiction,
and cannot execute. Accepting one creates a new versioned policy or preference
revision; a direct score correction or role-rule approval already constitutes
that explicit user action. Neither path rewrites the profile, prior scores,
accepted artifacts, thresholds, outcomes, or Apply decisions. Existing work
changes only through the normal explicit rescore, re-tailor, or future-work
path. Outcome associations stay sample-gated, descriptive, and insufficient on
their own to generate a policy recommendation.

Rationale:

- URLs change and can have multiple source observations, so they cannot safely
  own durable aggregate identity;
- source board and employer are different facts and must not be inferred from
  each other;
- canonical projection inputs and DB-backed artifacts prevent read models from
  presenting fabricated state;
- explicit user feedback can improve future work without granting an inferred
  or model-authored signal authority over user data; and
- versioned recommendations preserve provenance, review, rollback, and the
  difference between correlation and causation.

Consequences:

- the locally installed application advances once from shipped schema v6 to
  exact schema v7: stop the old runtime, require old-identity workflows to be
  idle, take a paired SQLite/Temporal backup, run one transactional migration,
  verify it, and start only the v7 runtime;
- review PR boundaries never create schema versions or mixed-version runtime
  modes; historical event upcasting runs only inside the migration, and current
  repositories perform no dual reads, dual writes, legacy-column fallback, or
  runtime table-shape detection;
- `Source.board`, `Employer.name`, and normalized scoring keywords become
  separately persisted canonical fields;
- Discover, JobPreparation, and Apply use one run-history and cancellation
  contract, while exact SSE patches preserve active list context;
- raw notes, resumes, job descriptions, mail bodies, prompts, model output,
  credentials, and local paths stay outside the learning ledger and broad
  projections; and
- Scoring, Discovery, and Materials retain ownership of their own closed
  revision types; Operations exposes only a read union, and tailoring
  recommendations require allowlisted structured facts plus deterministic
  quality/privacy fixtures; and
- the accepted work ships as small stacked PRs with cumulative Tier 3
  migration, privacy, workflow, and product QA on the final branch.

Cites:
`docs/plans/2026-07-29-stable-job-identity-workflow-feedback-learning.md`;
`docs/architecture/domain-model/tactical.md`;
`docs/user/outcomes-and-feedback.md`.

Amended (2026-08-11): exact schema v8 is now the sole runtime contract. The
native stopped-runtime lifecycle accepts retained v6 and exact-v7 sources: v6
is transformed through a private, never-installed exact-v7 intermediate before
the additive v8 schema is applied, while v7 receives only that additive step.
Both routes preserve the paired-backup, atomic activation, rollback, and
no-mixed-runtime invariants above. V8 adds versioned role-family taxonomy and
physically separate append-only authorities for direct benchmarks, price-level
inputs, and geographic extrapolations; per-job market estimates remain derived
materialized output rather than benchmark authority.

Amended (2026-08-20): exact schema v9 supersedes v8 as the sole runtime
contract. Exact-v8 sources receive an additive stopped-runtime migration that
adds the optional per-position summary field. Retained v6 and exact-v7 sources
compose their existing private migrations through an exact-v8 intermediate and
then apply the same v9 step; no intermediate becomes the live database. Every
route preserves the paired backup, owner-private candidate and intermediate
files, atomic activation, exact-source rollback, interrupted-transition
cleanup, and no-mixed-runtime invariants above.

Amended (2026-09-12): exact schema v10 supersedes v9 as the sole runtime
contract. V10 removes `jobs.application_url`; `job_enrichments.application_url`
is the canonical application target, and the new `job_application_locators`
relation retains the union of nonempty legacy and canonical URLs as
tenant-scoped lookup aliases. The stopped-runtime migration keeps a nonempty
canonical value, otherwise promotes the nonempty legacy value into enrichment
(creating a pending enrichment row when none exists), and retains differing
historical URLs as aliases. Aliases support historical lookup only; they never
drive projections, approval binding, or submission. Job lookup by application
URL resolves posting identity first and otherwise returns a job only when
exactly one job in the tenant matches, so a shared application endpoint fails
closed. Retained v6, exact-v7, and exact-v8 sources compose their existing
private migrations through an exact-v9 intermediate before this step; exact v9
receives only the transfer. Every route preserves the paired backup,
owner-private candidate and intermediate files, atomic activation,
exact-source rollback, interrupted-transition cleanup, and no-mixed-runtime
invariants above. `docs/architecture/storage.md` and
`docs/architecture/application-url-authority.md` carry the migration contract
and the reader/writer inventory.

Amended (2026-09-22): exact schema v11 supersedes v10 as the sole runtime
contract. V11 extends `llm_spend` to a `(day, lane)` primary key and preserves
every v10 historical total in the explicit migration-only `legacy` lane.
Legacy contributes to global totals, while runtime writes cannot target it.
Exact-v10 sources receive this stopped-runtime step directly; older admitted
sources compose their frozen migration chain through a private exact-v10
intermediate. Candidate creation retains paired backup, exact-manifest,
source-preservation, integrity, rollback, and owner-private file guarantees.

## 2026-08-20: Profile Plate Direct-Text Projection Uses The Canonical Form Draft

Status: accepted

Decision: the Profile Plate surface may project only rendered text with an
unambiguous Candidate Profile semantic owner—full name, executive profile,
position summary, and experience bullet—into the existing TanStack Profile
form draft. It does not create a second profile store or bypass validation,
undo, autosave, mutation invalidation, profile versioning, or downstream
replacement safeguards. Composite display lines are not parsed back into
multiple facts, and rich formatting remains local to the Plate document. The
**Export PDF** command has no additional persistence side effect.

Rationale: a direct edit to a canonical bullet must remain visible in the
boxed Profile editor and follow the same save boundary, while splitting a
rendered company/location/title/date row or treating visual formatting as a
candidate fact would be ambiguous and unsafe. Semantic IDs provide a stable,
explicit bridge for the direct fields without introducing a shadow profile.

Amended (2026-08-21): projection is driven by committed Plate model values,
not native DOM `input` events. Each update carries only semantic text that
differs from the mounted HTML baseline, including ordered duplicate semantic
IDs created by a bullet split. The form applies those deltas as a per-target
three-way merge. Unrelated boxed draft changes survive; if the same target or
its bullet structure no longer matches the rendered baseline or the last
Plate-applied value, the boxed value wins and the UI surfaces the conflict.

## 2026-08-20: Profile Experience Sequence Owns Resume Presentation Order

Status: accepted

Decision: `resume.experience_entries` order in the saved Candidate Profile is
the single presentation order for baseline HTML, canonical resume text,
tailored HTML/PDF, and the Profile Plate preview. The Profile editor exposes
accessible move-up and move-down controls plus an explicit newest-first action;
all three update the existing TanStack form draft and normal Profile save path.
Resume assembly and rendering preserve the resulting sequence and do not apply
an implicit date sort. An experience with no rendered bullets is marked as
such by the semantic renderer so browser and server CSS omit empty-list and
full bullet-bearing spacing.

Rationale: SQLite already persists each experience's `position_index`, so an
output-time date sort discarded deliberate user state and made UI reordering
impossible. Keeping the ordering operation at the Profile boundary gives the
user both a one-click chronological default and a durable custom override,
while one canonical sequence keeps text, HTML, Plate, and PDF artifacts in
parity.

## 2026-08-20: Plate PDF Export Uses Browser-Raster Visual Fidelity

Status: accepted

Decision: direct Plate exports use the browser-rendered page as the PDF's
visible layer, sliced at physical A4 or Letter page boundaries without cutting
through a text line. A separate invisible, normalized text layer preserves
search and extraction. The clean render clone carries the mounted template
context and removes editor-only selection, comment, and audit chrome before
capture.

Rationale: routing HTML through jsPDF's text renderer substituted its built-in
fonts for the browser's active fonts. Unsupported glyphs changed or vanished,
and the substituted glyph metrics did not match the browser-positioned words,
so punctuation-adjacent spacing could collapse. Making the browser render the
visual authority preserves the exact mounted appearance; keeping text as a
separate invisible layer avoids trading that fidelity for a picture-only PDF.

Consequences: `PdfExportPort` remains browser-local and receives only the
currently mounted Plate element. Export does not persist the editor, call a
generation endpoint, register or replace an artifact, or change approval state.

## 2026-09-02: Integrated Discovery Uses The Extension In The User's Live Chrome Profile

Status: superseded by the 2026-09-12 optional acquisition decision below.

Decision: every job-source acquisition owned by `DiscoverWorkflow` is delegated
to the installed JobCtrl extension in the user's currently running Chrome profile.
The boundary includes JobStreaming provider sessions, canonical ATS/API and
Workday requests, Smart Extract rendering, and the integrated
detail-enrichment drain. The API mediates bounded execution-bound tasks; it does
not launch Chrome, copy a profile, or offer a direct-network, Playwright,
adopted-browser, or copied-profile fallback. A current extension heartbeat—not
pairing-token existence—is a Discover launch prerequisite.

Rationale: a copied profile is a stale snapshot whose cookies and settings
diverge as soon as the user changes the real profile. Launching a separate
automation profile also fails the user's expectation that Discovery sees the
same authenticated state they can see in Chrome. One explicit live-profile
transport removes that ambiguity and makes offline behavior fail closed instead
of silently changing identity.

Consequences:

- saving the token in an extension explicitly selects that extension-local
  installation UUID; other Chrome profiles holding the same token cannot lease
  until the user replaces the selection there;
- the extension runs four bounded loopback polling executors inside the profile
  where it is installed. HTTP/API work executes in the service worker;
  rendered-page work uses temporary inactive tabs. The broker admits at most
  four tasks, workers retry capacity under a separate admission deadline, and
  execution timeouts begin on lease;
- each active lease heartbeats independently and is abortable; worker
  cancellation or hard timeout closes a temporary tab when one exists and
  invalidates stale completion;
- the API validates public DNS at creation and immediately before lease.
  Service-worker HTTP/API fetches disable redirect following; tab-scoped
  exact-origin DNR rules block cross-origin main-frame redirects for rendered
  pages before dispatch, leaving page-owned fetch/XHR under Chrome's normal policy;
- Chrome owns cookies, session, proxy, and user agent. Browser-owned headers do
  not cross the worker task contract, and the returned browser user agent is
  retained as transport metadata;
- the broker retains task payloads/results only in API process memory. Temporal
  execution identity, source checkpoints, accepted observations, and normal
  workflow persistence remain the durable authorities;
- Pipelines and the API reject a new Discover launch while the heartbeat is
  offline; scheduled runs reach the same fail-closed worker boundary;
- wildcard HTTP(S) content-script and host-permission reach are required for
  source diversity and API origins that cannot host an injectable HTML page.
  Capture/autofill traffic stays loopback-only, and remote service-worker
  requests exist only for active broker leases; response/request contracts use
  UTF-8 byte bounds and stream responses rather than buffering beyond the
  limit; and
- copied-profile capabilities remain available only for separately consented
  compatibility paths outside integrated Discovery.

## 2026-09-12: Prefer A Connected Extension And Allow Anonymous Acquisition

Status: accepted

Decision: Discovery and Enrich can launch with or without a paired extension.
Each acquisition setup makes one availability choice: a bounded one-second
loopback status probe must return literal `connected: true` to select the
extension. Offline, unavailable, or malformed status selects the existing
public HTTP or anonymous Playwright path. Cancellation and programming errors
propagate; a site, DNS, access, or selected-extension failure never
causes a second transport to acquire the same request. A subsequent setup can
select anonymous access after an extension disconnects.

Rationale: the extension supplies the user's current Chrome session when
available, while public acquisition remains useful without installing or
running Chrome. Choosing before acquisition makes that behavior predictable
without using a failure as a reason to bypass access controls.

Consequences: JobStreaming, ATS/API, Workday, Smart Extract, and enrichment
retain their Discovery execution reference, source policy, persistence,
checkpoints, leases, fences, and cohorts regardless of transport. The existing
extension broker authentication, selected-installation ownership, bounds,
cancellation, and authorization remain unchanged. Integrated anonymous access
never opens the copied-profile resolver, even when standalone consent is set.
Standalone browser capabilities keep their separate consent boundary. The
2026-09-13 decision below removes robots enforcement in both modes; previously
blocked rows remain retryable without requiring an extension connection. Pipelines
and Settings show connection status without globally blocking launch or retry;
worker readiness, stage eligibility, and authorization gates still apply.

Anonymous JobStreaming uses guarded Requests transport for all integrated
providers, including native tls-client providers: initial requests, redirects,
replacement search sessions and per-detail sessions validate public destinations,
and direct sockets pin numeric public addresses with the shared connector.
Headers, cookies, bodies, query parameters and timeout options retain their
provider semantics. Native TLS fingerprinting is not used in anonymous mode.
Configured or environment proxy routes fail closed because the worker cannot
pin a proxy's target DNS; connected acquisition retains Chrome's proxy behavior.

## 2026-09-13: No Robots Consultation During Acquisition

Status: accepted

Decision: Discovery and Enrich do not request, evaluate or enforce `robots.txt`
for any supported source or acquisition transport. This supersedes the robots
portion of the earlier crawl-politeness decision, including its anonymous
fail-closed default and authenticated-session exception. The shared gateway
continues to enforce host pacing, concurrency and request budgets; destination,
redirect, authentication and cancellation guards remain at their owning layers.

Rationale: robots enforcement contradicted the acquisition contract and could
prevent anonymous enrichment of an otherwise readable public posting.

Consequences: source policy defaults to `ignore`. Historical `honor` and
`exempt_documented_api` values and old robots-blocked outcomes remain readable
but cannot reactivate consultation. Existing blocked jobs retry through the
normal audited stage lifecycle in either mode, without destructive migration
or resetting unrelated work. Current UI guidance identifies historical blocks
and exposes the ordinary retry action.

## 2026-09-13: Render LinkedIn Jobs In An Unfocused Window

Status: accepted

Decision: extension-rendered LinkedIn job pages use the task's known blank tab
moved into an unfocused window. The tab is active in that window, allowing
visibility-dependent hydration without focusing the window or changing the
user's selected tab. Other rendered sources retain inactive tabs. The existing
exact-origin DNR guard is installed before target navigation and final results
must still match the source origin.

Rationale: a guarded native-browser comparison left the hidden control without
a description after thirty seconds, while the unfocused active tab rendered the
description without a focus change. Increasing the readiness timeout or using
raw HTML would not address the observed visibility dependency.

Consequences: cleanup removes only the known task-owned tab and rule pair,
including resources that finish creating after cancellation. It never closes a
whole window that may contain user-added tabs. Window creation failure fails the
task without switching acquisition transport. No new extension permission or
personal-profile copy is needed. Browser fixtures must distinguish Playwright's
focus emulation from native visibility proof.

## 2026-10-04: Persist Bounded Saved-Posting Availability Separately

**November 2026 amendment.** Saved postings use manual availability checks.
Job Detail warns when a confirmation is 24 hours old. Periodic sweeps, catch-up
and automated retries described in the original decision below are superseded.
Scheduled discovery of new jobs and approval checks have separate contracts.

Status: accepted

Decision: Enrichment owns recurring and explicit posting observations in the
existing indexed event ledger, preserving schema v12 and accepted content.
Latest attempt uncertainty and prior successful verification have independent
clocks/evidence. Known active checks are due after 24 hours, unavailable after
seven days and unknown after five-minute exponential backoff capped at 24 hours.
Startup/reconnect/heartbeat catch-up is bounded; durable job/actual-host
leases and completion fences protect concurrent processes and crash recovery.

Exact Greenhouse/Lever (including EU) API records and source-bound current page
signals can establish availability. Ashby board absence cannot establish
closure. Guarded public HTTP and anonymous Playwright reserve redirects and
subresources at the actual host. Paired-extension capture is deliberately unused
for this capability because it cannot traverse the same actual-host reservation
boundary without changing Discovery ownership. Ordinary Discovery/Enrich
extension preference and authorization remain intact. Authenticated/challenge/
access-limited availability stays unknown; pairing alone is not fresh evidence.

Rationale: external employer state varies independently of saved content,
materials, user visibility and application outcomes. Body presence, historical
closure text, malformed dates and lost posting identity cannot safely prove
active availability. Preparation refreshes evidence after six hours and preserves
a path through unknown results; bound human-reviewed/manual Apply and rehearsals
also remain available. Unattended Apply requires active success within 15 minutes.
Confirmed closure stops all paths. An unknown path requires an exact approval
recorded within the preceding 15 minutes, independently of the automation approval
setting. Claim, run and submit use the same rule and skipped candidates cannot
starve an eligible peer. Existing review bindings independently authorize
submission; uncertainty never invents employer evidence. Network checks run outside
SQLite writer transactions.

Consequences: Jobs GET remains network-free, failed refreshes retain accepted
artifacts/approvals/outcomes, and closure never invokes Discovery policy deletion.
Job-scoped ownership allows unrelated work to overlap, with 25 jobs/sweep, 100
posting acquisitions/hour (80 for sweeps and 20 reserved for foreground work),
once/minute job starts, at least two-second host spacing and
five-minute leases. Posting acquisition has a cumulative 120-second budget,
including browser cleanup. Independent page-model interpretation pauses the
network clock without renewing the original job lease; cancellation and ownership
are rechecked before browser fallback. Each acquisition charges the quota once;
local refusals do not increase evidence backoff, including guarded
browser-resource refusals.
Availability uncertainty does not quarantine medium/high-confidence content or
create a content-review queue item. Failed/redirected required rendered dependencies
cannot prove closure; only passive resources tolerate failures. Sweeps stop at
quota exhaustion and within a 20-minute budget below the activity timeout, with
cooperative acquisition cancellation. Explicit commands alone own coalesced deferral
feedback. Runtime-offline time leaves freshness honest. Live external
ATS reliability is not inferred from deterministic transport QA.


Preparation freshness clarification (2026-10-25): Score, Tailor and Cover reuse
an exact-URL observation attempted within the preceding six hours, including an
uncertain observation. They refresh missing or older observations. A cache hit
preserves the recorded verdict and both observation clocks; it cannot renew
positive verification, suppress background/explicit retries or change Apply's
independent freshness and approval gates. Known unavailability, deletion,
tenant/URL changes and the stage writer's candidate fence still stop preparation.

## Required-Bullet Coaching Uses LLM Determinations (2026-10-05)

Grammar, relevance, achieved-result framing and evidence support require a
configured model call. Code owns canonical source binding, payload/identity
validation, version fencing and safe whitespace acceptance. Provider failures
remain failures and preserve reviewed output; no lexical or canned-question
fallback is allowed. The offline demo therefore reports this capability
unavailable. See [the API contract](api/complete-contract.md) and
[source ownership](developer/repository-and-ownership-map.md).


## 2026-10-07: Semantic Judgments Are LLM Determinations

Every decision that depends on understanding text is a typed LLM determination. This generalizes Required-Bullet Coaching (2026-10-05) to job and candidate interpretation, claim support, voice, requirement scope, evidence relevance, email intent/linking, page state, edit intent, form mapping and role equivalence. Regexes and lists describe formats, identifiers, security rules and literal user filters; they never determine meaning.

The owning context supplies minimized canonical IDs and texts to `LlmPort.chat_json` in a Temporal activity or interactive sync RPC. A strict schema rejects extra fields and unknown enums. Each judgment carries source IDs, verbatim quotes and a rationale. Code checks membership, quote/number/date/currency binding, version fences and arithmetic. One shared versioned codes-and-labels taxonomy lives in Contracts, with no synonyms or aliases.

An accepted envelope persists its kind, schema and prompt versions, provider/model, input fingerprint and typed result. Identical inputs and versions reuse the stored determination without another call. The lane and BR-050 spend preflight run before a new call. Provider unavailability, spend denial, malformed JSON, schema violations, foreign IDs and invalid quotes/numbers have distinct safe failure codes. A failed refresh preserves the last accepted artifact and records the blocked attempt. There is no lexical fallback; affected offline-demo capabilities report unavailable.

Manual Capture applies the cited page-identity and access verdict before intake,
and selects the requested posting's fields and description from bound captured
sources. An unavailable, ambiguous or invalid determination retains the draft;
structured field order, CSS selectors and prose length do not select meaning.
Historical receipts lacking a matching snapshot are labelled unverified rather
than attributing an old source-level failure to a particular capture.
Manual Capture binds review, import and dismissal to one capture lifetime;
reopening a dismissed item invalidates stale requests and local edits even when
the deterministic item ID is reused. An in-progress conflict does not
acknowledge the losing submission. A workflow's terminal status does not prove
that a timed-out activity thread has stopped. An explicit, reviewed-lifecycle
recovery action advances the capture generation atomically before allowing a
retry, preventing earlier attempts from publishing while retaining the draft.

Gmail feedback scans report those safe failure codes and the progress observed
after each committed message. A failed later determination or provider call
does not erase accepted evidence, and retry uses message deduplication. Source
citations remain in their canonical determination records; scan responses and
events do not carry message text. A lost worker response leaves progress unknown.

Saved search controls are already authoritative when the user saves them. Source/query planning executes their literal values and performs no model reinterpretation or second approval. Downstream determinations assess posting meaning against the supplied saved criteria without replacing those choices. Scoring receives the exact saved target-source snapshot and profile version; later profile edits cannot rewrite earlier determinations’ sources. Provider search/filter execution belongs to JobStreaming. Structurally valid fetched listings proceed through canonical ingestion to full-posting analysis and scoring without a separate intake model gate. Source-native listing flags, exact identity, limits, security rules and literal user-authored title exclusions remain mechanical.

Owner correction (2026-10-07): remove the separate metadata-only intake filter, its queue and batch/model settings. JobStreaming executes saved provider searches; supported filters and unsupported-filter warnings belong to its adapters. Company ATS feeds may expose all listed vacancies and currently use JobCtrl’s direct API adapters; their suitability is assessed from full postings downstream. Historical intake captures and envelopes remain under the frozen native schema. Unconsumed source payloads recover through canonical ingestion in bounded source-family batches, with current literal exclusions and limits; the retired verdict, preferences and envelope are never consulted. Each new determination uses one provider. Employer analysis retains its optional ensemble; BR-058 permits one ready provider. Claim verification is a separate call alongside the existing quality judge. Generators record line IDs, evidence/requirement IDs, transform and reason; the verifier affirms source contributions and findings by line ID. Readers join recorded IDs; unanchored lines say “No recorded source”.

Owner correction (2026-10-21): arbitrary-site feed cards are locators, not structurally valid job postings. Smart Extract must capture and verify an individual posting, extract source-bound actual role/employer/description/location fields, and record a full-posting qualification against the saved location/work-model rows before creating a Job. It reuses the manual URL-import source preparation and strict extractor. Specific-role identity, description quality and location compatibility come from cited determinations; no headline parsing, company guessing, geographic phrase tables or lexical fallback is permitted. Unresolved captures remain in the existing Manual Capture queue; confirmed mismatches remain outside Jobs with persisted determination references and progress events. Accepted snapshots retain those references and seed enrichment from that same capture. This does not reintroduce the removed metadata-only filter for structured board/ATS postings, reinterpret saved search queries, or restrict explicitly requested manual URL imports. Source availability does not prove a user's selection; disabled/rejected intent remains authoritative. See [Discovery](user/discovery.md#how-target-search-controls-are-used).

Candidate interpretations are pending suggestions until the owner confirms selected values in a version-fenced profile save. Inferred seniority or strength never becomes an authored evidence fact. Job interpretation owns requirement scope and posting taxonomy; scoring resolves arithmetic over model verdicts and typed blockers. Scoring limits use recency and stable IDs rather than vocabulary overlap. Exact listing identity or a verified employer opening establishes vacancy identity. Non-exact role equivalence requires a determination.

Exact schema 13 removed inferred seniority fields and withdrew unconfirmed old classification, provenance, pay and benchmark outputs for recomputation. Authored profile text, reviewed outcomes, comments and accepted artifact content remain; the paired backup is recoverable. No startup lexical reparse or silent admission repairs old records. Exact schema 14 follows the same stopped-runtime native backup/candidate/activation boundary. The v13-to-v14 cutover removes the redundant preference-approval foreign key, supersedes earlier intake decisions and retains their raw posting captures and historical determination envelopes. Canonical jobs, authored profile cells and accepted files are preserved.

Owner correction (2026-10-27, #1281): legacy confirmation booleans have no
recorded author authority. Cutover preserves all original evidence fields and
confirmation history, and records explicit pending review in the private
`job_events` ledger. Neither matching prose nor an exact or partial value shape
can classify a record as system-derived. These non-model inventory/human review
records are disjoint from semantic determinations. Canonical source generation
fails explicitly while review is unresolved and preserves accepted artifacts.
Current-state-bound human decisions and paired-backup recovery preserve newer
edits and refuse conflicts; missing authority stays visible and never triggers
automatic reconfirmation. See [Storage](architecture/storage.md#legacy-achievement-confirmation-history).


Validation uses fake-model authority tests, strict failure/binding tests, one-off deletion searches and owned synthetic product-path QA. No eval sets, labeled sentence corpora, baseline comparisons or recorded-output replay fixtures are permitted. Temporal replay consumes persisted results; it does not call a provider. Merge and release remain owner decisions.

## Screening Answer Revisions on the Existing Ledger

Materials owns source-bound screening drafting and reusable reviewed revisions; Apply owns application-bound questions, reviews and manual-use snapshots. Persist these in scoped existing exact-v14 ledger entries with tenant idempotency, expected-revision comparisons and atomic accepted replacements. Use persisted source-bound determinations plus independent claim/quality owners and human review, without lexical equivalence/fallback. Screening history confers no browser or submission authority. See [Reviewed Screening Answers](architecture/reviewed-screening-answers.md).

## Optional company context uses explicit identity and existing owners

Materials owns source-cited company briefings; Operations composes their read-only presentation in jobs, interviews and the existing digest. This bounded capability uses explicit CLI company-link confirmation and opt-in public-page refresh. It has no automatic company-name resolution, scheduler, private research input or separate digest. Company facts, reported events and hypotheses are model determinations with verbatim source references and uncertainty; job-specific implications retain their existing owners. Accepted artifacts remain immutable across failures. Existing indexed exact-v14 ledger records provide atomic revision fences without a migration. See [the owning guide](user/company-briefings.md) and [Materials](architecture/materials.md#optional-company-briefings).

## 2026-10-17: Frontend Consumers Import Canonical DTOs Directly

Unchanged wire DTOs, schemas and constants are imported from
`@jobctrl/contracts`; domain vocabulary and events come from
`@jobctrl/domain-types`. Remove transparent Operations facade exports and the
obsolete contracts exemption group (179 file entries). Re-exporting an unchanged
shape never insulated consumers from canonical schema changes and is not an
anti-corruption mapping.

Operations retains read hooks, query keys and genuine frontend input refinements,
including readonly Jobs stage selections, partial list queries and UI sentinels.
Existing string identifier compatibility remains; this decision does not convert
all identifiers to domain brands or duplicate schemas. The endpoint-derived
availability acknowledgement stays tied to its endpoint definition.

Capability ports, context-owned API/query/store usage, dependency direction and
barrel resolution remain independent enforced boundaries. Remaining capability
and dependency exemptions still require scoped reasons and fail when stale.
See [frontend type ownership](architecture/frontend/state-and-ports.md#_6-5-canonical-dtos-and-frontend-input-refinements).


## 2026-10-18: Actual Offers Belong To Outcomes; Communications Reuse Outreach

Status: accepted

Store user-confirmed actual offer terms and accepted/declined decisions as
immutable private revisions on the existing exact-v14 ledger. Terms preserve
currency/time-base clarity and explicit unknowns. A correction names the prior
ID, supplies a reason and retains all history. The first terms write records
one offer milestone when needed; later decisions/corrections never grant submit authority,
change pipeline state or require an interview-prep session.

Reuse Outreach's contact lane, spend preflight, strict claim determination,
independent quality judgment, human approval, clipboard and manual-send log.
Offer communications read canonical terms, achievements and recorded
compensation evidence. Unknown terms, unsupported ROI or employer leverage
cannot be invented. Persist the actual source snapshot and terms/decision
binding, fence changes before saving, and refuse stale approval/copy/send
logging while retaining the previous approved text. General events/projections
expose safe references only. No new CRM context, send transport or lexical
semantic fallback is introduced. See [Outcomes](user/outcomes-and-feedback.md#actual-offer-terms-and-decisions)
and [offer read model](architecture/read-model.md#offer-read-model).

## 2026-10-21: Complete Model Stages Use The Long-Work Activity Budget

Status: accepted

Score, Tailor and Cover activities have a six-hour operational execution budget
in per-job preparation and pipeline batches. A stage includes sequential model
calls, verification and bounded correction; valid Max-effort work can exceed
the former thirty-minute coarse deadline. PDF rendering keeps thirty minutes,
and selected Enrich batches keep their existing worker-wave budget.

The two-minute heartbeat timeout, explicit cancellation, spend preflight,
bounded retry counts and acceptance gates remain enforced. This is a whole-stage
Temporal deadline, not an additional provider-call limit. Existing scheduled
timers remain recorded in history; synthetic regression runs prove a healthy
stage crosses the old budget without retry, old histories replay under the new
policy, and missing heartbeats and cancellation still stop work. See the
[workflow envelope](architecture/pipeline/envelope.md#run_blocking_with_heartbeat).

## 2026-10-21: Material Context Is Optional In Generated Claims

Status: accepted

Canonical role metadata and other context remain source facts, but a selected
fit edge cannot force their repetition in mutable resume prose. The generation
manifest requires selected achievements and explicit user pins. Omitted context
receives no generated-coverage credit; declared context must still be affirmed
by the source-bound verifier. Structural source ownership supplies this flag,
without classifying meaning from source text.

After the content-correction budget is exhausted, a recorded material rejection
is non-retryable `material_rejected`. It cannot consume another complete budget
under a transient-provider retry. Accepted artifacts and rejected audit history
remain preserved. Real transport/provider failures retain their existing retry
contract. See [Tailoring](architecture/tailoring.md).

## 2026-10-21: Bounded Material Reviews Retain Decision History

Status: accepted

Resume and cover correction carry the recorded quality/persona determination
IDs and complete typed results into subsequent generation and review. Changed
voice proposals retain the selected candidate's review context and receive the
existing fresh factual, quality and applicable six-persona checks. Reviewers
consider prior repairs and explain reversals while judging the current artifact
independently.

This ledger is untrusted historical context, not new candidate evidence or a
current citation source. Current source/line allowlists, generation permissions,
typed verdict authority, attempt/spend limits and accepted-artifact preservation
remain enforced. Review context participates in determination fingerprints and
is retained with the artifact/attempt audit. See
[Tailoring](architecture/tailoring.md#attempt-loop-and-candidate-selection).

## 2026-10-21: Binding Repairs Receive Complete Mechanical Feedback

Status: accepted

Literal citation validation reports the current failure inventory across typed
model, sequence and mapping fields. Scoring inventory errors identify their
fields, canonical requirement spans and allowed IDs. This lets one bounded
correction address the known mechanical violations together. Non-empty verbatim
spans, exact values, current source membership and semantic verdict authority
remain enforced; code does not normalize text, choose substitute evidence or
infer meaning.

The first safe error code remains stable. Canonical text and rejected values
stay in request-local repair context, outside exception text and stored failure
state. The existing three-call limit, lane/spend preflight, cache binding and
accepted-artifact preservation remain unchanged. See
[Scoring](architecture/scoring.md) and
[Materials](architecture/materials.md#source-bound-claim-verification).


## 2026-10-21: Agent Runtime Kit Owns Provider Execution

Provider generation, analysis and voice delegate to agent-runtime-kit rather
than each adapter owning a new SDK process. A process-owned async service keeps
clients on one event loop. Runtime leases preserve existing admitted fanout;
the cache bounds idle retention, not active pipeline concurrency. Codex reuses
its process with a fresh ephemeral thread per task. Claude queries and
Antigravity task isolation preserve independent semantic conversations.

JobCtrl retains credential isolation, exact model/effort selection, native
permissions, spend/lane admission, structured failure classification and all
artifact acceptance rules. The Codex facade consumes the public turn stream to
retain typed failures and joins SDK startup before cancellation teardown.
Provider catalog/setup introspection remains native where the kit has no
matching operation. [Agent Runtime Ownership](architecture/agent-runtime.md)
owns the lifecycle and verification contract.

Provider installation identity also includes the signed wheel specification,
since adopting the kit moves shared dependencies into core without changing
vendor SDK versions. Closure-addressed directories and activation schema 2
preserve previous installations; verified schema-1 paths remain supported.
Mutable activation metadata cannot authorize a different directory or tree.

## 2026-10-22: Promote A Sole Verified Employer-Analysis Draft

Status: accepted; supersedes mandatory synthesis for the single-admitted-leg
case of the one-ready-provider analysis contract.

Decision: when exactly one draft adapter is admitted, its successful grounded,
source-verified draft is copied into the strict canonical `JobAnalysis` schema,
excluding only `model_id`. The canonical boundary still performs source-bound
verification, records its determination ID, and interprets requirements before
persistence. Identical draft/canonical verification inputs may share the same
durable determination. Multiple admitted legs retain agreement and synthesis,
including degraded runs with one survivor. Zero successful drafts still fail.

Rationale: a sole source-verified strict draft needs no reconciliation with
another perspective. Removing its additional generation pass avoids one model
request plus any fresh review caused by that rewrite, while preserving the
independent source-verification gate. This deliberately foregoes that additional
rewrite; equivalent prose quality and whole-workflow speedups are not inferred
from call counts.

Consequences: analysis execution cache identity moves to the
`v3-verified-single` policy revision. Model, effort, lane/spend preflight, bounded
repairs, interpretation provenance, generation allocation and preservation of
accepted analysis during failed refreshes remain unchanged. Use owned synthetic
sources and a configured-provider run for integration proof; do not introduce
quality baselines, labeled corpora or recorded-output replay.

## 2026-10-22: Extra Resume Polish Is Opt-In

Status: accepted

A selected résumé that has passed required factual, quality and applicable
persona reviews is an accepted candidate. The production factory previously
requested another writing pass whenever its provider was available; changed
wording then required the same independent reviews again. This extra work can
improve wording but is not necessary to establish the original approval.

The saved boolean `resume_voice_polish` defaults to false and is editable under
Settings → Model selection. A disabled pass retains the exact approved text
and review identities with a truthful skipped audit. Opt-in and explicit voice
ports keep the complete existing rewrite and fresh-review behavior. Model and
effort choices, original review gates, source/version fences, cancellation,
spend admission and failed-refresh preservation remain unchanged. Existing
accepted materials and work already running are not rewritten by a setting edit.
See [Materials](architecture/materials.md) and
[Configuration](user/configuration.md).


## 2026-10-23: Optional Generated Browser Request Headers

Status: accepted

Discovery Runtime replaces the crawler product/contact text fields with **Use
browser headers**, off by default. The typed boolean is persisted in SQLite as
`crawl_user_agent.use_browser_headers`. Existing product/contact settings and
API compatibility remain intact so disabling the option restores the previous
product/version/contact construction.

The shared gateway snapshots the setting at construction. Only literal `true`
enables `ua-generator`; it produces a desktop Chrome identity using the latest
versions bundled with the installed library and matching client hints, retained
for the gateway lifetime. Controlled HTTP and anonymous Playwright requests
carry those headers. JobStreaming accepts the selected User-Agent but owns its
other headers; connected Chrome keeps its own browser identity. Operation-specific
Accept, Content-Type and encoding headers, URL/redirect validation, request
budgets, pacing, and Retry-After behavior are unchanged. This replaces the
mandatory non-browser identity portion of the 2026-07-06 decision. It does not
change source access policy or imply that a denied request will be accepted.

## 2026-10-23: Profile Saves Do Not Admit Scoring

Refined by [Full Catalog Matching and Manual Affected-Match Refresh](#_2026-11-10-full-catalog-matching-and-manual-affected-match-refresh).
The per-job significance step below is historical; the current refresh uses
one complete-catalog impact decision and shared requirement assessments.

Profile edits persist a version and audit event without starting Score or material
preparation. Explicit score refresh first uses a strict source-bound LLM
determination to assess changed-profile significance for the selected job.
Insignificant edits retain the original accepted score/date/profile provenance and
record a review bound to both versions; significant edits proceed through normal
scoring. Provider, spend, structure and missing-baseline failures stay explicit
and preserve accepted data. No word lists, similarity thresholds or lexical
fallback decide significance. See [Scoring](architecture/scoring.md#profile-edits-and-explicit-refresh).

## 2026-10-24: Recovery Shares Capacity Across Independently Owned Cohorts

Status: accepted

Automatic recovery can overlap exact, independently owned per-job preparation
and one-stage automatic batches. Each live cohort is read from its execution's
immutable start event; its jobs stay excluded even between activities. Admission
rechecks canonical ownership and frozen queue manifests under the SQLite write
lock. Discovery, imports, unscoped/manual batches, foreign workspace bindings,
missing history and conflicting owners retain the dispatch gate.

Automatic batches share the saved internal concurrency budget. A batch accounts
for the smaller of its immutable worker count and unfinished cohort membership;
the next dispatch receives only remaining parallelism. Existing workflow input
and frozen cohort identities are preserved. A recorded queued owner requires its
exact execution before settlement, and missing history cannot start a replacement.
Attempt limits, cooldowns, spend preflight, source politeness, cancellation/skip
decisions and accepted artifacts remain protected. Worker activity slots remain
an independent bound. No workflow command sequence changes. See
[Operations](architecture/pipeline/operations.md#automatic-preparation-recovery).


## 2026-10-25: Bound Generated Persona Review Diagnostics

Status: accepted

The six-persona high-fit review retains the complete supplied résumé, rubric,
explicit per-persona pass/fail decisions and its separate acceptance gate.
Only its new structured response format is narrowed: each persona returns at
most three short citations and six prioritized actionable findings, with finite
nested quote, rationale, repair and literal-value strings. Repeated defects
may be grouped; unresolved defects still require fail even when summarized
rather than individually enumerated. Diagnostic size and scores never decide
meaning or override a model verdict.

This prevents unnecessarily expansive diagnostic output from exhausting a
provider response before returning a usable review. It does not lower effort,
change the model, skip a persona, truncate model text after generation or
fabricate an accepted result. Existing source-binding checks and the bounded
structural-correction budget remain authoritative. New requests use prompt
`resume-adversarial-v3`; old accepted receipts retain their wider canonical
reader and original bytes. The response schema and prompt participate in the
request fingerprint. Failed refreshes preserve accepted artifacts. Measure any
latency benefit through the normal UI and recorded model calls; a finite schema
alone does not prove a faster or more accurate review.


## 2026-10-25: Share Temporary Provider SQLite Storage

Status: accepted

Native Codex clients in one process and credential home share a temporary
SQLite store. A separate SQLite home per client makes the runtime import the
same retained provider history repeatedly, multiplying startup work and disk
use. The pinned runtime also keeps its SQLite logs in that directory, so moving
metadata into persistent storage would change log retention as well.

Keep metadata and SQLite logs temporary. Reference-counted client leases remove
the shared store only after every client has closed. Each client keeps an
independent temporary text-log directory. A process-owned OS lease protects
active stores; later startup reclaims only unlocked, private stores whose
ownership version, exact credential-home identity and recognized directory
layout match. Linked ownership files, redirected paths and unfamiliar contents
remain untouched. A forced shutdown therefore does not require duplicating or
deleting the original provider history to recover disk space.

Authentication stays in its stable isolated home; generation requests remain
ephemeral. Workspace permissions, native policy validation, selected model/effort,
process reuse, lane/spend admission and all semantic acceptance rules remain
unchanged. Structural regressions exercise overlapping clients/threads, real
process exit without cleanup, active-store protection and foreign-path
preservation. The pinned native SDK check must prove shared temporary state,
independent ephemeral threads and the existing credential-read fence.


## 2026-10-25: Retain Applicable Accomplishments Within The Saved Bullet Limit

Status: accepted

Tailoring keeps as many applicable baseline accomplishments as possible within
the configured maximum bullets per role. The maximum is a hard cap and is never
raised from baseline length. Role presence alone does not establish completeness,
and an absent target keyword or selected fit edge does not justify an omission.

The generation response accounts for each selected role's baseline source IDs
through a kept experience claim or a typed, source-bound omission proposal.
Code rejects unknown/duplicate/conflicting decisions, dropped literal pins and
cap omissions from an underfilled role. Independent quality review evaluates
every omission, applicability and relative evidence selection. Independent
factual review still verifies all source contributions and preserved substance.
Neither generator rationale nor ID presence establishes semantic correctness.

The source inventory, omission proposals and review receipt remain inspectable
in the ordinary attempt audit. This uses existing generation and review calls;
it adds no model stage. Optional role selection, immutable metadata, explicit
pins, selected model/effort and accepted-artifact preservation remain in force.
The owning contract is [Tailoring](architecture/tailoring.md).

## 2026-10-27: Native Execution Ownership Uses Per-User Jobs

Decision: start native runtime and Python CLI content in ephemeral per-user
launchd jobs and durably record their kernel coalition identities before
execution. Descendant ownership must survive detached sessions, platform exec,
environment replacement and parent exit. Environment tags and PID/group probes
alone cannot establish that contract. No root service, VM or automatic startup
is introduced.

The command root gets the first clean-shutdown signal. Verified timed-out
leftovers are terminated and observed exited before restart or paired database
work. Admission and stop share a control lock; durable stopped proof precedes
receipt retirement. Unknown or legacy-untracked ownership is an explicit failure
that preserves the registry and live data. Reboot remains last-resort manual
troubleshooting, never the normal lifecycle contract.

QA must exercise actual same-user scopes, detached platform and writer cases,
other-instance preservation, interruption recovery and native Python network
isolation. Release and genuine signed/notarized first-use qualification remain
separate gates. See [runtime ownership](architecture/runtime.md) and
[Reliability & QA](local-reliability-qa.md).

## 2026-10-29: Source Startup Preserves Temporal History Identity

Source development and installed releases share a workspace and select
`$JOBCTRL_DIR/temporal.db` for new histories. A sole existing source history
under `$JOBCTRL_DIR/temporal/temporal.db` stays at that path. Multiple histories
or orphaned SQLite companions block startup rather than selecting either.

On macOS, a source fleet uses the native workspace locks and process scope.
For a verified owned schema-14 pair, its next startup automatically backs up
both databases and activates the sealed schema-15 migration. Interrupted
attempts are resumed forward using a fresh backup, preserving later writes.
An older untracked runtime does not establish cleanup authority. Unsupported or
unverified migrations leave the default source diagnostic API and web interface
available without the worker or Temporal. Older application versions do not
automatically downgrade the workspace. See
[Local Development](local-development.md#schema-migrations-and-source-updates).

## 2026-11-06: Python Modular Application And Approved-Wording Composition

Status: accepted for implementation; integrated delivery and verification pending.

The weighted composition clause below is superseded by
[Typed Requirements and Equal-Item Fit](#typed-requirements-v2), which uses one
policy point per eligible canonical requirement. The original transition
and full-baseline ownership contract remain historical context.

**Decision.** Replace the split business backend with a single Python modular
application. HTTP, CLI and the durable worker call the same application actions
and canonical writers. Explicit composition injects small public ports between
feature owners; SQLite, React and durable execution remain. At cutover, remove
Fastify business routes, the TypeScript/Python JSON-RPC bridge, mixed backend
and alternate business writers. No compatibility forwarding bridge is part of
the target.

Preserve the full Profile and its supporting sources, evidence, attachments,
confirmations, preferences, provenance and authored baseline during a deliberate
fresh-state transition. All other JobCtrl-owned data starts fresh. Keep every
currently implemented capability except Cover Letters; parked expansion remains
parked. A development or QA run does not reset a real user workspace.

Profile owns facts and approved wording; Requirements owns qualified requirement
meaning and occurrences; Fit owns person qualification and requirement-to-wording
coverage relations; Resumes owns deterministic document composition, review,
acceptance and rendering. Person qualification cannot be lowered by a wording
gap. Resumes retains every baseline role and achievement, chooses exactly one
approved wording per achievement, and maximizes weighted distinct requirement
coverage followed by complementary depth with stable ties. There is no hidden
brevity penalty or silent omission. Supported new wording requires explicit
Profile approval; known requirements and rejected or deferred proposals are
reused without regenerating the same proposal for every job.

Semantic meaning, equivalence, evidence support and wording coverage require
strict source-bound model determinations, persisted provenance, lane/spend
preflight and no lexical fallback. Retrieval selects candidates but cannot
establish semantic novelty. One assembled-resume coherence review is advisory.
A user may explicitly accept a mechanically valid, source-bound document despite
a review finding or timeout, with honest separate review and acceptance
records. Baseline-copy/off mode makes zero resume model calls.

Retain source/revision fencing, optimistic concurrency, explicit approval,
cancellation/restart recovery, last-accepted-artifact preservation and
at-most-once external effects with honest ambiguous outcomes. The recurring
target suite is fresh and E2E-only: real application, API, database, worker
and renderer, with controlled external LLM, job and provider boundaries. Static
checks and builds remain; a synthetic one-off Profile transfer proof is separate.

**Supersession.** This decision replaces the split-backend and transport portions
of **TypeScript Product API, Python Workers**, **Fastify For The Local API**,
**JSON-RPC 2.0 for the TS API ↔ Python Worker**, and **Heavy Sync RPC Handlers
Become Workflows**. It replaces dual TypeScript/Python business projection
writers in **In-Process EventPublisher + Read-Model Projections** and exact
legacy storage/migration topology where inconsistent with the fresh-state
transition. It also supersedes mandatory per-job rewrite, multi-stage
judge/persona/polish loops and saved-bullet-limit omissions in the earlier
resume-tailoring, quality-review, binding-repair and accomplishment-limit
records. Earlier guarantees remain in force to the extent they are compatible
with the feature ownership, safety and auditability boundaries above.

**Consequences and evidence.** Every retained feature must be reachable through
the integrated application and have its capability inventory reconciled.
Moving files or declaring routes alone is not delivery. The accepted
[transformation plan](plans/2026-11-06-python-transformation.md) and
[foundation contract](plans/2026-11-06-python-contracts.md) record the
workstream interfaces and acceptance gates. No real-user reset, release or
deployment follows from this decision.

## 2026-11-10: Full Catalog Matching and Manual Affected-Match Refresh

The [shared posting assessment plan](plans/2026-12-03-shared-posting-assessments.md)
revises candidate selection for new posting assessments. The original full-catalog
contract below continues to describe requests pinned to that generation.

**Decision.** At the current product scale, Requirements sends every incoming
qualified requirement and the entire canonical catalog in one source-bound
matching request after extraction. Stable IDs, revisions, definitions, scopes
and qualifiers remain explicit. That response identifies equivalent existing
meanings, new meanings or uncertainty, including equivalence inside the incoming
batch. Search indexes serve browsing only; retrieval subsets, chunk/widen loops
and a separate novelty judge do not belong to this path. A complete input or
valid complete response that cannot be processed is refused without truncation
or fallback. Catalog and posting changes fence publication.

Profile and requirement saves record changes without starting model work.
Post-edit intelligence refresh is an explicit Fit-owned action over saved
inputs. Its input stamp, complete catalog, source and approved-wording versions,
explicit job selection and work limits are fixed. One source-bound impact
decision considers the full catalog, prior assessments and changed evidence,
including new support for requirements previously missing or unlinked. Only
affected requirements receive new qualification. Unaffected authority retains
its original semantic receipt with a recorded current-source revalidation;
jobs sharing a qualified requirement reuse that authority.

Current requirement/achievement/approved-wording bindings are direct reuse.
Expression gaps are collected by achievement with their relevant requirement
set. Prefer approved wording reuse and a coherent consolidation before adding
another maintained alternative. New text requires its exact sources, coverage
and remaining gaps to be available for explicit Profile review. A rejected or
deferred proposal remains a retained decision. Factual qualification and fit
are independent of whether approved text already expresses the evidence.

Admission prevents overlapping refreshes for one profile, including queued
actions. Operation identity, finite call/item/deadline limits and completed work
survive worker retries. Lane and spend admission remains in the model gateway;
work limits do not imply a guaranteed maximum external monetary charge. No
operation may expand itself after an edit, repeat until every gap is covered,
or be scheduled by its own coverage/proposal writes or a subsequent approval.
Stale input, refusal, cancellation and failure retain previously accepted
records. Initial assessment of a newly admitted job remains part of its
authorized preparation task; it cannot trigger retroactive profile-wide work.

**Scope.** This refines the 2026-10-23 save policy and supersedes catalog paging,
per-requirement post-edit impact calls and per-requirement wording generation.
It leaves the current full-baseline composition rule intact. Whether a resume
may use multiple occurrences of one achievement remains a separate open design
question in [#1129](https://github.com/ebarti/JobCtrl/issues/1129).

**Owning references.** [Scoring architecture](architecture/scoring.md),
[Profile workflow](user/candidate-profile.md),
[Fit API](../workers/automation/src/jobctrl/features/fit/README.md), and
[auditability checks](developer/qa/regression-catalog.md#auditability-checks).
[#1464](https://github.com/ebarti/JobCtrl/issues/1464) tracks implementation and
integrated verification; this decision alone does not establish released behavior.

## 2026-11-11: Requirement-Led Current Wording And Proposed Revisions

**Decision.** Maintain one current wording for an achievement that serves one
canonical requirement. An edit proposes a revision and retains exact earlier
text, source pins, approval and history. Do not maintain another wording merely
for a different editorial focus or presentation label. Additional maintained
wording requires distinct requirement coverage that cannot reuse or consolidate
the existing expression. Its label names the canonical requirement or
requirements it serves, rather than an arbitrary alternative number.

Profile owns the proposed revision, lineage and exact approval. Fit owns the
recorded requirement/achievement/current-wording relationship and semantic
coverage authority. Requirements owns the definition, scope, qualifiers and
revision. User-authored intended-requirement IDs and manual associations remain
unassessed intent; exact wording approval alone cannot establish coverage.
Meaning, support and coverage continue to require source-bound determinations
with persisted provenance, structural source/version fences and no lexical
fallback.

A current wording may serve several requirements. Preserve prior alternatives
and rejected/deferred proposals as history instead of flattening them into one
mutable record or silently deleting them. A proposed revision is not current
until the owning exact review and recorded coverage/current-assignment rules
permit it. Failed refresh, authoring, review or rendering preserves the last
accepted wording and resume bytes. Ordinary saves, approvals and reads launch no
model work; the explicit bounded affected-match refresh remains the admission
path.

**Scope and precedence.** This is the owner's 11 November correction to the
Original redesign. It supersedes the earlier private-preview treatment of
independently maintained editorial alternatives. It refines the reuse and
consolidation policy in the 10 November decision; it does not itself change the
complete-baseline resume occurrence rule, authorize data deletion, transfer
approval or choose a new global preferred wording. The existing composer keeps
its documented cardinality until an explicit composition decision changes it.

**Delivery evidence.** The [whole-product redesign ledger](plans/2026-11-11-original-app-redesign.md)
tracks implementation and integrated verification. This accepted contract alone
establishes no current-wording migration result, provider quality, release or
hosted deployment. See [Profile](user/candidate-profile.md#approved-wording-library),
[Requirements Library](user/requirements-library.md) and
[Fit/scoring ownership](architecture/scoring.md#requirements-library-and-user-intent).

## 2026-11-13: Batch Missing Qualifications And Separate Exact Reuse From Publication

**Decision.** Fit resolves the complete current requirement set against accepted
person authority before inference. The reuse key remains Profile ID, canonical
requirement ID/revision and the complete factual source/achievement fingerprint.
All missing qualifications enter one source-bound batch with complete facts
supplied once and one namespaced source per requirement. The exact requested
IDs/revisions must appear once each, with independent source-valid decisions.
All new assessment rows validate and publish atomically. Rows retain independent
assessment identities and exact row fingerprints while sharing the immutable
raw-batch receipt and its fingerprint. An all-current set makes no qualification
call. No score arithmetic or provider/model/effort policy changes.

Initial authorization is determined by the destination job's score history.
A job with no prior score may reuse current authority and batch the remainder
of its fixed requirement set, even when earlier shared qualifications predate
saved Profile changes. Compare captured prior assessment heads before atomic
publication and preserve all history. No other job's score is rewritten. A
previously scored job needing post-edit qualification still requires explicit
manual affected-match refresh; saves and reads admit no work. This preserves
the 10 November distinction between initial job preparation and retroactive
Profile-wide work.

Requirements extraction and Jobs role analysis identify semantic content by the
complete exact text, separate from destination Job/posting identity. Catalog
matching also binds the entire incoming inventory and current catalog. Exact
model-call reuse freezes provider/model, effective reasoning effort and
allowlisted nonsecret configuration for both fingerprint lookup and invocation;
prompt/schema, complete sources and context remain part of that identity.
Feature owners validate immutable succeeded receipts before reuse. The gateway
does not impose a blanket result cache. A forced refresh has a new action-bound
identity; retries of the same action can reuse its settled result.

Each destination records an explicit semantic-source-to-posting binding and
passes its original publication/version/cancellation guards. Reuse cannot merge
openings, fabricate an observation or rewrite a shared provider receipt.
Gateway schema success alone is not owner acceptance. Failed or invalid results
preserve accepted artifacts; a separately admitted retry is distinct from a
within-attempt repair loop. No lexical fallback, normalized-text similarity,
truncation or automatic chunking establishes semantic identity or support.

**Scope.** This refines the 10 November complete-catalog and manual-refresh
decision. Explicit affected-match admission, full-catalog impact selection,
fixed scope, call/item/deadline limits and durable checkpoints remain. Selected
uncheckpointed qualification work uses one batch and one call reservation.
Saves, reads and wording approvals start no work. Factual fit, exact approved
wording coverage and resume acceptance remain independent.

**Owning references and evidence.** [Scoring architecture](architecture/scoring.md),
[Fit](../workers/automation/src/jobctrl/features/fit/README.md#batched-qualification-authority),
[Requirements](../workers/automation/src/jobctrl/features/requirements/README.md#exact-result-reuse-and-posting-publication),
[Jobs](../workers/automation/src/jobctrl/features/jobs/README.md#exact-role-analysis-reuse)
and the [QA ledger](developer/qa/python-journeys.md). Issue
[#1473](https://github.com/ebarti/JobCtrl/issues/1473) tracks implementation and
operational improvement. This contract alone establishes no passing journey,
new timing, real-provider judgment quality, installed release or deployment.


<a id="typed-requirements-v2"></a>

## 2026-11-13: Typed Requirements and Equal-Item Fit

Status: accepted for implementation; integrated journeys and live rollout are
not established by this decision. [#1477](https://github.com/ebarti/JobCtrl/issues/1477)
is stacked above [#1475](https://github.com/ebarti/JobCtrl/issues/1475).

**Decision.** The `requirements-v2` reusable catalog contains Skills and
Professional Experience only. Education and Languages are direct job-local
demands; they never enter catalog matching, achievement links or wording
authoring. Personal traits, certifications and licenses, job conditions and
detailed years-of-experience analysis are excluded from this iteration.
Structured certification support remains separate in
[#1476](https://github.com/ebarti/JobCtrl/issues/1476).

A source-bound model language decision precedes extraction. Non-English
postings are skipped without translation or a zero fit score. Extraction retains
exact excerpts, original occurrence meaning, source-bound notes, meaningful
alternatives and unresolved ambiguity without generated importance weights,
mandatory labels or a demand for every task. Canonical rows carry category,
name and definition. Each occurrence retains its original meaning/evidence
alongside its binding. The complete incoming Skills/Professional Experience
batch and entire active catalog enter one matching determination. Ordinary
facets of one competence may reuse a meaning; materially different capabilities
remain distinct. Partial, invalid or uncertain decisions cannot authorize
novelty. There is no lexical fallback.

Fit reuses valid current authority, then qualifies the entire missing set across
all four categories in one source-bound batch. Skills may cite structured Skills
and factual roles/achievements. Professional Experience may cite factual
roles/achievements. Education uses Education records, or professional experience
only when the posting explicitly offers that alternative; the route is recorded
without asserting a degree. Languages uses structured Language / Proficiency
records only. Code validates permitted evidence categories, exact IDs, source
revisions and citations; the model owns support, equivalence and proficiency.
Direct demands bind their job and exact posting revision and cannot reuse
another job's assessment.

A current section-backed match creates no achievement-wording gap. Reuse
existing approved expression. New achievement wording requires an actual
unsupported expression need and factual achievement support; stylistic
variation cannot justify rewriting covered content. One wording may serve
several requirements. Tailoring retains all baseline sections, roles and
achievements and changes only approved achievement wording. Each eligible
canonical requirement receives one composition policy point, followed by
complementary achievement depth and stable ties. That coefficient is internal
policy, never importance metadata attributed to the posting.

`requirement-fit-v3-equal` assigns one item to each distinct canonical requirement
and each distinct job-local demand. Repeated canonical occurrences do not
multiply points, and an alternatives group is one demand. Credits are direct
`1`, strong `0.85`, transferable `0.6` and missing/blocked `0`. For `N > 0`,
`score = clamp(1 + floor(9 * sum(credits) / N + 0.5), 1, 10)`; for `N = 0`, no
score is calculated. Persist formula version, assessed count and qualification
coverage. No source weights, must-have multiplier, blocker cap or invented
source priority applies; source notes do not affect arithmetic. Confidence and
downstream eligibility remain separate.

Profile owns stable-ID authored Language / Proficiency rows in
`resume.language_entries`. They use the existing validated autosave flow and
remain in baseline rendering, Plate and supported text/PDF/DOCX/locale exports.
Existing four-section templates remain valid. An empty default does not create
a factual revision or remove earlier content. No Skills group or prose source
is inferred into a language record.

Post-edit refresh remains manually admitted and bounded. Saves, approvals,
reads and the operation's writes start no cascades. The operation freezes the
complete active catalog, Profile and wording versions, selected jobs' direct
demands and finite limits. Reuse valid current assessments; stale inputs refuse
the captured work rather than expanding it. Factual publication, wording
proposals and document acceptance remain separate.

New documents and all dependent model identities, operations and publication/
currentness guards carry `contract_version: requirements-v2`. Missing versions
are legacy. Existing SQL schema strings stay byte-identical; new canonical IDs
are namespaced and the active catalog starts empty. Old fields that look
compatible cannot promote a meaning into this generation. Preserve historical
accepted rows, job revision ordering and accepted resume bytes, while old
results require refresh and cannot prove current ranking or composition
readiness. Reject incompatible operation resumption/replay. Replacement
accepted pointers publish only on success, with prior accepted state retained
on failure, cancellation or stale input.

Operational rollout stops old writers and takes a verified consistent workspace
backup first. After new-generation writes, rollback restores that backup with
compatible workflow/application state; installing an older binary alone is
unsafe. No live rollout occurred as part of this implementation decision.

**Scope and precedence.** This replaces the current source arithmetic from the
15 June / 20 October requirement-fit decisions and the weighted composition
clause of the 6 November decision. It refines the 10 November complete-catalog
and manual-refresh decision and the 13 November batch/exact-reuse decision with
typed evidence and generation fences. Earlier accepted records retain their
original policy, provenance and artifact bytes. Plans and archived decisions
remain historical evidence.

**Owning references and proof.** [Typed-requirements plan](plans/typed-requirements.md),
[Scoring architecture](architecture/scoring.md),
[Requirements library](user/requirements-library.md),
[Profile](user/candidate-profile.md), [typed API](api/jobs-and-materials.md#typed-job-requirements)
and [QA](local-reliability-qa.md). Completion requires actual owned synthetic
upgrade, failure/concurrency, language/Plate/export and four-category application
journeys; this contract alone establishes no passing result, real-provider
judgment quality, installed release or deployment.

<a id="capability-consolidation-and-source-demand"></a>

## 2026-11-15: Mandatory Capability Consolidation and Source-Demand Authority

Status: accepted correction, tracked in
[#1488](https://github.com/ebarti/JobCtrl/issues/1488). Implementation, application
verification and real-provider interpretation remain separate evidence.

**Problem.** Copying a posting's complete extracted definition into a canonical
identity lets ordinary phases, audiences, checks and outcomes become separate
skills. Comparing only incoming entries with the catalog leaves earlier splits
intact. These extra identities affect equal-item Fit and resume selection, so
removing repeated rows in a reader cannot repair the defect. Conversely, merging
their definitions into a global union can impose one posting's genuine demands
on another; dropping those demands weakens the assessment.

**Decision.** Requirements owns one reusable capability identity and a separate
source-bound normalized demand for each job/capability. Original extraction and
posting evidence remain immutable. Ordinary facets share capability identity;
independently demanded expertise and named technologies remain distinct. Technical
practice remains a Skill even when the posting calls it experience. There is no
target catalog size or name-based merge rule.

Original posting evidence outranks fallible derived definitions. Policy
`requirements-capability-demand-v2` records an explicit correction witness when
a retained historical member attributes an unsupported scope or relationship.
This bounded correction requires no accepted occurrence of that member,
including on deleted jobs; an exact prior claim, its own original source
authority, its retained group and a valid group preserving the separately
established demand remain pinned. The witness and receipt survive in
reconciliation and root-revision provenance. It cannot split current occurrences,
create a one-to-many alias, invent an unspecified subtype or remove a genuine
job demand. Cases needing a broader source correction remain explicit review.

An ordinary job refresh makes one determination over the complete incoming
batch and every retained canonical capability, including hidden meanings and
their exact revisions. Retained capabilities and reusable demand definitions
are read-only candidates. The response accounts for every incoming member and
occurrence and can select an existing core unchanged or establish a new one.
If the posting is materially ambiguous, a versioned selected-job decision
records the affected source items separately and resolves the remaining
independently assessable demands. Fit uses the same equal-item formula over
those assessed demands, identifies the result as provisional, and keeps it
outside downstream readiness for wording, tailoring and applications. A
complete accepted result for the same posting survives a later partial check.
The action advances only the selected job's Requirements. It records scoped
reconciliation authority while preserving the previous full-catalog certificate.
Explicit consolidation and semantic corrections use the full repair partition
over retained meanings and accepted occurrences. Equivalent demands can share
their exact normalized signature. Materially different demands require separate
qualification even when they share a capability.

Code validates complete partitions, exact source citations, recorded IDs,
revisions and the captured catalog/snapshot/posting identities. It chooses a
stable surviving ID after the model decides the group. This selection is an
identity rule, not a semantic classifier. Uncertainty in full-catalog repair
and invalid, unsupported, oversized, cancelled or stale actions preserve
accepted state. No lexical fallback, automatic chunking, per-requirement call
fanout or retry-until-success loop is permitted.

Publication appends capability revisions, explicit aliases, a reconciliation
receipt/certificate and replacement Requirements snapshots atomically. Historical
meaning/occurrence IDs and accepted artifacts remain available. Exact historical
reads do not silently follow an alias or relabel an assessment. Current
navigation can follow a recorded alias. A separately initialized schema extension
stores reconciliation authority; previously registered schema strings are not
edited. The normalization policy participates in action, cache and currentness
bindings, so an old accepted snapshot cannot masquerade as normalized authority.

**Citation selection.** Normalization's citation transport has its own explicit
prompt/wire version. It does not change the capability/demand semantic policy.
The single determination selects supplied source-segment references rather than
generating evidence text. The complete sources and structural segment catalog
are part of the fingerprinted input. Locations and lossless subdivisions follow
source format and size boundaries; they do not classify meaning or omit text.

The raw selection remains unchanged in the gateway receipt and feature cache.
A separate deterministic binding derives the existing quote display from exact
same-source segments and records binder version, selection fingerprint,
segment-catalog fingerprint and derived-result fingerprint. It cannot alter a
semantic decision, join fields or repair a paraphrased quote. Required-source,
allowed-source, correction-witness, complete-partition and publication fences
remain. Unknown, foreign or incompatible references refuse publication. A failed
literal-citation receipt remains historical; it is not edited, partially accepted
or repaired through another model call within the same operation.

**Exhaustive terminal-group assignments.** The v5 provider response schema requires
one property for every supplied member ID and occurrence ID. Each slot selects a
pre-offered independent capability/demand handle or explicit unresolved meaning.
Required group maps contain terminal semantic definitions for used handles and
null for unused handles. No group can reference another group. This replaces the
v4 recursive root/same-as wire, which permitted schema-valid all-alias cycles with
no normalized definitions. Such v4 results remain rejected; code never chooses a
root, collapses cycles or manufactures semantic authority.

The model owns all memberships, normalized prose, citations and reuse choices.
The binder only joins selected handles to recorded inputs. Used-but-undefined or
unused-defined groups, demands across capabilities and conflicting demands for one
job/capability refuse publication. Required properties guarantee accounting, not
semantic correctness. The one-determination operation budget, complete source
inventory, citation/reuse validators and atomic publication fences remain.

Prompt v5, partition binder v2 and report envelope v3 separate this transport from
v4. Explicit historical dispatch retains v4 graph validation and older envelopes;
old accepted artifacts remain readable and unchanged. Incompatible durable action
replay is refused. Raw receipts remain immutable; raw, intermediate and exact-quote
fingerprints stay distinct. Semantic policy v2, demand fingerprints and SQL schemas
do not change, so accepted catalog certificates are not staled by the new wire.

**Role-specific citation references.** V6 retains the terminal-group shape and
uses finite offered source-ID enums matching the existing citation authority.
Demand evidence may select inventory, occurrence sources and eligible posting
sources, with the final bound-group subset checked by the owner. Supplied accepted
demand-definition documents support exact reuse selection, not original demand
truth. They remain in the complete input and are excluded from demand citations.
Other citation fields retain their broader source vocabulary and mandatory-source
or correction-witness checks. Source roles follow recorded IDs/revisions; no prose
classification is introduced. Exact source/segment binding is unchanged.

This closes a mismatch in v5: the global citation vocabulary allowed real supplied
prior definitions as extra demand evidence while publication correctly rejected
their evidence role. The fix constrains the offered protocol; it neither strips
citations from raw authority nor widens the validator. Exact v5 schemas remain in
explicit historical dispatch. Prompt/schema v6 changes new request/action identity;
partition binder v2, citation binder v1, envelope v3, semantic v2 and SQL remain.

**Member-bound capability reuse.** V14 selects a reused capability core on the
retained member's own assignment. A reused group requires exactly one marked
member assigned to that group. Its category, name and definition come from
that member's recorded canonical source. An authored group supplies its own
core and requires ordinary assignments for all its members. The provider schema
offers reuse only on retained members and accepts no separate canonical ID or
copied definition on a reused group. Group evidence, exhaustive assignments and
the existing stable survivor rule still apply. The receipt records the raw
selection, and a separate binding records the resolved core.

**Source keys for response slots.** V15 offers the existing short source IDs
as capability-member and occurrence slot keys. The binder resolves each key
through the exact supplied inventory before it checks the complete partition.
The request gives the model the same original evidence. The receipt records
the short-key response and the audit records the resulting durable identities
separately.

**Fit and wording.** Qualification reuse binds Profile, capability ID/revision,
normalized demand, permitted factual sources and qualification-policy/prompt
version. The existing complete missing-item batch handles all applicable demands;
there is no second scoring layer or extra per-item inference. One job counts a
capability once even when several source occurrences express it. Direct
Education and Languages retain their job-local contracts.

The library has one capability row and exposes demand-specific support. It never
chooses the strongest or latest sibling assessment as global authority. Exact
coverage binds the applicable demand and assessment as well as approved text.
One maintained wording head per achievement/capability can retain several exact
demand bindings under the same approved variant. An uncovered sibling stays a
gap; it neither inherits coverage nor invalidates an unchanged sibling's exact
binding. No alias transfers approval, qualification or coverage.

Changed authority makes affected Fit and composition results historical. Updating
them remains an explicitly admitted, finite manual operation. Catalog repair,
Profile saves, reads, approvals and their own writes never launch downstream
work. The last accepted resume bytes remain available on failure or staleness.

**Proof.** Exercise existing-only repair, hidden retained members, source-demand
reuse/separation, one-item scoring, exact wording bindings, predecessor upgrade,
complete-output refusal, concurrent source/catalog changes, cancellation and
recovery through real application entrypoints in owned synthetic workspaces.
Controlled external choices establish structural/authority behavior; a separate
configured-provider run is needed to assess the reported semantic failure.
Neither schema validation nor a passing browser suite proves semantic infallibility.

## 2026-11-17: Resolve Exact Fit Authority Before Impact Inference

Explicit manual refresh still freezes and accounts for the complete active
reusable catalog and selected jobs' direct demands. Resolve each exact current
qualification unchanged, and mark items with the existing mandatory dependency
predicate for reassessment, before constructing model sources. One source-bound
impact determination covers only genuinely unresolved changed-fact items with
all current facts and each included item's own prior baseline. This refines the
10/13 November full-catalog policy: complete accounting does not require a model
to repeat already fixed work decisions. No lexical rule, omission, truncation,
chunking, relaxed input guard or semantic fallback is introduced.

Keep fixed structural authority distinct from the raw model-subset receipt and
the composed complete partition. Recompute the frozen predicates, exact binding
partition, request/receipt joins and fingerprints on checkpoint recovery before
qualification. All selected affected items remain one qualification batch, and
publication retains the complete source/head/cancellation fences and unchanged
unrelated scores.

Pin impact scope and qualification transport independently per operation. Older
operations retain the exact original impact call key. Reconstruct both historical
inline and shared-scope qualification keys from frozen inputs when recovering an
unpinned call-only operation: exactly one retained match replays its completed
raw result or retains an unsettled-call refusal. Mismatched/conflicting calls
cannot spend another allowance. No call means atomically pinning the current
wire before reservation. Do not infer a wire from missing derived provenance or
attach a scope binding to an inline result. Qualification policy/currentness,
accepted receipts, operation counters and existing batch checkpoints remain
unchanged.

The [scoring reference](architecture/scoring.md#profile-edits-and-explicit-refresh),
[Fit owner](../workers/automation/src/jobctrl/features/fit/README.md#manual-bounded-refresh)
and [QA ledger](developer/qa/python-journeys.md) own implementation and observed
proof. This decision alone does not establish real-provider recovery or hosted
qualification of a future head.

## 2026-11-17: Bounded Cold-Search Cohort Preparation

**Decision.** Treat a fixed cohort of up to ten newly discovered jobs as one
Requirements and qualification scope. Larger cohorts retain per-job
preparation. Persist the route with the discovered target IDs before admitting
assessment work. Per-job enrichment, role context and
source-bound extraction remain independently inspectable. One normalization
determination receives every incoming cohort member and the complete retained
catalog; it publishes all affected Requirements snapshots atomically. Incoming
member identities include their job/extraction/local identity so two jobs' local
`r1` values cannot collide. Direct-only and unsupported-language results retain
their own explicit outcomes without fabricated matching receipts.

Freeze the final accepted demands, Profile/guidance, assessment heads and score
heads after the Requirements producer barrier. Reuse exact current person
authority and submit the distinct missing qualification bindings together.
Publish new qualifications atomically under every captured source/head guard.
Individual score commits then use only those frozen accepted assessments and
existing deterministic arithmetic. They must not call the ordinary recapturing
assessment path: changed or missing authority fails stale without another
model call. Valid earlier score commits remain accepted if a later job fails;
the outer action reports partial work truthfully.

Persist the new execution policy only during first action admission, using the
same transaction connection as the action insertion. Idempotent existing-action
lookup returns before that hook. Pre-stored pending preparations explicitly
promote to running and can finalize cancellation. Old queued/running requests
and their retries retain their prior policy, operation IDs and request wires;
deploying new code does not authorize new paid attempts.

Durable cohort manifests distinguish staged extraction, frozen model inputs,
completed raw receipts, domain publication and per-job score publication.
Recovery checks accepted owner publication before recapturing inputs and
retains the exact original request/call identity. Completed calls recover;
unsettled, mismatched or conflicting calls refuse without another allowance.
Transport compaction may share exact IDs/citations through explicit mappings;
raw model selections and expanded owner decisions retain separate provenance,
and the existing complete-partition/category/source validators still apply.

Independent stages may overlap across distinct model lanes with bounded
workers, ordered inputs and retained prerequisite/claim/cancellation guards.
Saved lane capacities, selected model/effort, payload limits and live spend
admission remain unchanged. Finite daily spending caps retain serial model
execution. This does not parallelize durable source consumers, introduce a
semantic repair loop, remove a source or move required work after completion.

**Reason.** Per-requirement batching alone left repeated full-catalog
normalization and per-job qualification on the fresh-search critical path.
Whole-job serialization also exceeded the actual dependency between different
lanes. A zero-call unchanged-cohort result cannot prove this path's speed.

**Proof and limits.** Measure a public fresh five-new-job search using the real
configured Profile/provider after owned application failure/recovery/race
journeys pass. Include acquisition, every required stage, failures/recovery
gaps and final canonical currentness on the clock; report actual new/reused
qualification counts and model receipts. Do not describe one operational
sample as a universal latency guarantee. The [concurrency reference](architecture/pipeline/concurrency.md#new-search-cohort-preparation),
[Requirements owner](../workers/automation/src/jobctrl/features/requirements/README.md),
[Fit owner](../workers/automation/src/jobctrl/features/fit/README.md) and
[QA ledger](developer/qa/python-journeys.md) own the implementation and observed
evidence for [#1473](https://github.com/ebarti/JobCtrl/issues/1473).

## 2026-11-19: Saved role targets govern discovery admission

**2026-12-05.** New searches on every source use the effective queries for their
enabled sources as the role criteria. A complete posting enters Requirements, where
one model response judges role relevance and, for relevant jobs, extracts the
employer’s requirements. An explicit mismatch excludes the posting from that
search. Discovery still applies the board query and the operator’s explicit
rules. An inconclusive assessment stays distinguishable from a mismatch.
Earlier runs retain the policies described below.

**LinkedIn update (2026-12-04).** New searches trust the location and remote
filters sent to LinkedIn. A conflicting or absent location in the description
does not reject the listing. For searches from saved preferences, an exact saved
role title can pass directly. Discovery screens other titles in parallel batches
and resolves ambiguous titles against their descriptions. Independent postings
do not need each other’s verdict. Approved posting rules, deduplication and
obtaining a complete description for Fit remain part of intake. The earlier
decision below still applies to runs frozen with its policy and to other boards.

New searches that use a saved target plan freeze a role admission policy.
Boards can return keyword hits outside the role a person asked for, and corporate
feeds can list several unrelated functions. Before consuming a new-job place,
Discovery requires a typed role determination supported by the posting
description and the user's authored role criteria. A native detail fetch can
complete a board card. Missing evidence, an unresolved role and a confirmed
mismatch are separate outcomes. Candidate career history enters the subsequent
person Fit workflow. The frozen request, exact sources and model receipt bind
the decision across worker recovery. Historical run admission and manual job
capture retain their original scopes.

**Remote scope for exploratory searches.** An explicit query can search beyond
the saved role targets. A remote request independently requires affirmative
source-bound work-location evidence from the posting description or an authored
or source-verified location field on the accepted posting revision. If the saved
Profile has Remote rows, a one-run location override also applies the saved
work-location scope. A local decision must cite a local row in each applicable
scope. Eligibility is a semantic decision, and receipt validation checks the
offered source IDs and exact quotes. A prior Remote request without a frozen
qualification policy must be restarted to admit further jobs.


## 2026-11-20 — JobStreaming owns automatic discovery

**Accepted.** JobStreaming supplies the list of boards, their native query operations, pagination and posting details. JobCtrl stores the user’s selections, per-board state, run checkpoints and admitted jobs. Search sends complete postings to Requirements for a source-bound role decision and sends relevant jobs to person Fit.

A workspace upgrade keeps its previous jobs, run receipts and board selections. An unfinished request that selected an active employer feed from an earlier version reports the retired source and requires a new search. **Import posting URL** belongs to Jobs and uses its durable request receipt when model capacity is occupied. The browser extension supports user-initiated capture and form assistance.

## 2026-12-01: Structured Certifications and Licenses

JobCtrl stores authored credentials as distinct Profile records and retains them
in baseline and tailored resumes. A later extraction wire captures explicitly
sought credentials as job-local demands with exact posting evidence. A direct
match binds one saved credential source and its revision. Credential records
cannot be synthesized from possession of a skill or from experience. These
demands use section evidence and do not enter the reusable catalog or
achievement wording generation. Retained earlier extraction wires keep their
recorded scope. The requirements view identifies snapshots that lack the
credential check and allows a new extraction.


## 2026-12-03: Employer priority and evidence-bound Fit

The `requirement-fit-v4-priority` policy superseded the equal-item arithmetic in [Typed Requirements
and Equal-Item Fit](#typed-requirements-v2). Each posting owns its cited
must-haves, preferences and unspecified priorities. Factual judgments bind the
qualified standard, permitted evidence, scoring guidance and qualification
policy. The same judgment can serve different employer priorities. An
unassessed fact remains unknown. Preserve the accepted judgment and score
history, including applicable manual corrections, when a refresh fails.

The v4 policy used a seven-point passing band and evaluated the full plausible
range against the requester’s cutoff. Its original scores retain this meaning.

## 2026-12-04: Weighted evidence and inclusive résumé cutoffs

`requirement-fit-v5-weighted` counts employer-stated must-haves and unlabelled
requirements at full weight. Each explicit preference receives half weight or
less, with their combined weight capped at half of any full-weight set. Partial
support earns proportional credit. A single missing requirement need not erase
strong evidence elsewhere. Priority labels and their citations stay specific
to the posting.

Use the current displayed score, including an applicable user correction,
for automated preparation. A score of 7 qualifies at a cutoff of 7.
Unassessed evidence widens the reported range. Explicit eligibility blockers,
stale inputs and the absence of a numeric score still hold a draft. The
[scoring architecture](architecture/scoring.md#deterministic-score-resolution)
defines the calculation and its inputs.


## 2026-12-04 — Job-specific achievement selection

The full baseline remains the complete Profile document. This decision supersedes
the full-inventory rule for tailored résumés. They retain each role and section
and use exact approved wording for achievements relevant to the job. A tailored
revision records its selection and the sources behind it. Current Fit evidence
and positive wording relations are reused first. Competing examples and missing
achievement links across Skills and Professional Experience requirements share
one source-bound selection call.
A recorded missing or blocked qualification cannot acquire achievement credit
through composition. There is no page target or bullet quota. See the
[tailoring contract](architecture/tailoring.md).
