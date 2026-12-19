# Configuration & Credentials

Use **Settings** for shared connections, budgets, automation, appearance and
workspace diagnostics. Feature-specific saved targets and source scope live in
**My profile → Search preferences** and the Jobs search task. Those screens
compose the existing owners; they do not establish a second business authority.

This page follows the Original redesign source candidate. Its
[acceptance ledger](../plans/2026-11-11-original-app-redesign.md) records actual
implementation and verification. The
[published release](https://github.com/ebarti/JobCtrl/releases/latest) establishes
installed availability, not a source build or demo illustration.

Shared non-secret runtime settings are revisioned `app_settings` records in
`jobctrl.db`. Profile, Discovery, Compensation and other features retain their
own PostgreSQL settings. Secrets use the native credential/provider boundary.
Appearance and presentation preferences save in this browser. The historical
`config.json` file is not an alternate current Python settings authority.

::: info Command spelling
Commands use `jobctrl <command>`. The native executable handles installed
lifecycle and domain commands; contributor commands are in
[Local Development](../local-development.md).
:::

## Start Here

| You want to change… | Use |
| --- | --- |
| Candidate facts, evidence and exact wording | **My profile → Experience**, **Skills**, **Education** or **Personal details**; [Candidate Profile](candidate-profile.md). |
| Target roles, career tracks/levels, locations/work arrangements, boards and search limits | **My profile → Search preferences**, or **Edit search preferences** from Jobs; [Discovery](discovery.md). |
| Application/writing preferences and document templates | Retained Profile/search preference tools and the actual resume editor; template appearance is document-local. |
| Provider credentials/cloud mode, live preferred models or browser/extension | **Settings → Connections** (`/settings`). Existing `/settings/credentials`, `/settings/models` and `/settings/browser` deep links reveal their corresponding panel. |
| Daily spend, per-application budget and exact-model pricing quotes | **Settings → Budgets** (`/settings/budgets`). |
| Deliberate standing work, runtime capacity, scoring guidance or compensation-source policy | **Settings → Automation** (`/settings/automation`). Saving does not grant a new application approval. |
| App mode, density, color or fonts | **Settings → Appearance** (`/settings/appearance`); browser-local presentation only. |
| Workspace controls, retained history or operational inspection | **Settings → Data & diagnostics** (`/settings/data`). |

### How a setting becomes effective

The effective owner applies explicit per-action input, its saved value and its
packaged default in that order where that field supports overrides. A saved
revision is not proof of effective dispatch or provider readiness. Read the
field's saved/effective/pending state; normal schedule edits are reconciled by
the worker rather than requiring a restart. Worker activity slots remain a
process-start capacity setting.

<script setup>
import SettingsPrecedence from "../.vitepress/theme/SettingsPrecedence.vue";
</script>

<SettingsPrecedence />

A nonempty environment secret can remain authoritative for a running process.
Hard deny switches can force a feature off; they cannot enable it. Credentials
are never ordinary settings. A stale save refuses rather than overwriting a
newer revision; failed saves retain the draft and previous saved state.

| Surface | Authority | When it applies |
| --- | --- | --- |
| Connections, Budgets and shared Automation policy | Revisioned PostgreSQL settings plus separate credential/capability owners | New work or owning reconciliation, as labeled; process-start capacity is explicit. |
| Profile and Search preferences | Profile or Discovery's versioned PostgreSQL records | Next explicitly admitted task; reads/saves launch no search or matching. |
| Compensation-source permissions | Compensation-owned records | Next explicitly authorized refresh or enabled reconciliation. |
| Appearance | Browser UI preferences | Immediately in this browser; no Profile/document mutation. |

## Appearance

![Source candidate Appearance settings using Graphite and Geist](../assets/screenshots/original-appearance.png)

The default is **Graphite + Geist**. Color choices are Graphite, Cobalt, Teal,
Forest, Indigo, Plum, Rose, Terracotta, Amber and Ocean. Font choices are Geist,
Inter, Manrope, DM Sans, IBM Plex Sans, Source Sans 3, Work Sans, Lato,
Merriweather + Inter and Newsreader + DM Sans. The app loads actual font resources;
the choice is not just a renamed CSS fallback.

Light/dark mode, compact/regular/comfy density and scheme changes apply
immediately and save automatically in this browser. **Restore Graphite & Geist**
restores the defaults. Resume typography, template layout and accepted export
bytes stay under the document owner, independent from app appearance.

### If this browser cannot save

When storage is full, JobCtrl keeps your current appearance, navigation
and table settings in the open tab. The warning identifies which settings
need attention. Free space or allow browser storage, then choose **Retry
save** before reloading. You can continue making changes while the warning
is visible. The retry saves the latest changes together.

If JobCtrl could not read the previous settings or another tab changed them
before a retry, it leaves the stored version alone. Make a note of any
changes you want to keep, then reload to read the saved version. Closing
or reloading the tab discards unsaved preferences.

## Configuration Sources

| Source | Purpose |
| --- | --- |
| `~/.jobctrl/jobctrl.db` | Profile, Discovery controls, sources, Compensation permissions, jobs, events, projections and document metadata in their owning feature tables. |
| [`app_settings` in `~/.jobctrl/jobctrl.db`](../api/profile-and-settings.md#config-json-field-reference) | Shared non-secret budgets/capacity, application runtime, scoring guidance and provider/model policy with one settings revision. Other feature preferences retain their own public owner. |
| This browser's UI preferences | Appearance, density, table presentation and separately scoped private recovery drafts. These are not shared runtime settings or accepted documents. |
| `~/.jobctrl/.env` | Legacy plaintext provider keys until migration, plus runtime environment configuration. |
| repo `.env` | Development-only overrides for the current checkout. |
| shell environment | Ephemeral overrides for commands, CI, and headless operation; not the normal persistent credential store. |
| JobStreaming board catalog | The installed SDK supplies the boards. Discovery stores selected board IDs, availability and versioned settings in PostgreSQL. |

The development launcher loads `$JOBCTRL_DIR/.env` (default `~/.jobctrl/.env`),
repo `.env`, and `JOBCTRL_USER_ENV_PATH` (default `~/JobCtrl/.env`) before
starting local services.

**Settings → Connections** is the preferred guided provider setup. It stores
API keys in macOS Keychain, Windows Credential Manager, or Linux Secret Service.
Non-secret provider-mode settings are stored in revisioned PostgreSQL settings. Codex uses an
authenticated Codex CLI, and AWS, Google, and Azure credentials stay in their native CLI-managed stores; JobCtrl records only
the activation flags and non-secret identifiers needed to select those routes
in revisioned PostgreSQL settings.

The in-progress Python target resolves native-store credentials for each new
provider execution. A nonempty value in the launch environment takes precedence
and is read-only in Settings; changing that launch environment requires
restarting the affected process. An in-flight request retains its existing
credentials. Integrated provider verification is still required.

Environment ownership is scoped to the active secret or auth route, not to the
whole provider card. While an environment-owned route is active, its secret
field and provider-removal control remain read-only, but Settings still lets you
prepare another supported auth route. Saving that alternative does not override
the active environment value. Remove the environment value and restart the
relevant process before expecting the saved route to become effective.

The Credentials screen groups readiness, ownership, secret input, and actions
as one responsive row for each supported route. At narrow widths those actions
move below the field instead of squeezing it. Stored secret values are never
rendered; the screen shows a human-readable configured/readiness state and a
sanitized error when inspection fails. Settings section headers likewise use
their product names and explanations rather than internal context tags or raw
configuration keys as decorative metadata.

Windows and Linux use their native credential-store adapters. A host without
a usable native store reports unavailable; it does not save submitted secrets
to a plaintext fallback. `jobctrl doctor` reports the effective source without
printing secrets. **Status unknown** (`inspection_failed`) is distinct from
**not configured**: it means JobCtrl could not inspect the native store. Provider-mode
replacement is all-or-nothing from the web contract; a failed change preserves
the previous configuration or reports an explicit sanitized recovery failure.
If credential inspection fails during an open provider edit, JobCtrl keeps the
unsaved form and its save or removal result visible. Guided changes stay paused
until credential inspection succeeds again.
If you enter a newer CapSolver value while a save or removal is pending, it
remains in the form as an unsaved edit.
Credential updates from JobCtrl API processes for the same OS user are
serialized. If another update or its native helper is still active, retry
after it finishes. A timed-out update whose helper has not stopped reports an
incomplete recovery; inspect the credential status before retrying.
If JobCtrl cannot verify a previous helper's process identity, it reports
`ownership_unverified` and preserves its coordination record. Restore the
packaged Python runtime, or the prepared worker virtual environment in a source
checkout, and retry. If inspection remains unavailable, stop all JobCtrl API
processes, verify that the recorded helper has exited, and only then remove
the `.jobctrl-credential-mutations.sqlite3.inflight` record in the OS user's
home. Do not signal a process solely because its PID matches the record.

Linux requires `/usr/bin/secret-tool` and an accessible Secret Service in the
current user's D-Bus session, with its collection unlocked. Windows requires
Windows PowerShell and a logon session with access to Credential Manager. A
headless session without a native store can use inherited environment values;
JobCtrl does not create an unencrypted store as a substitute. macOS continues
to use `/usr/bin/security` and the user's Keychain.

Native writes enforce each helper's byte limit before changing a stored value:
128 UTF-8 bytes on macOS, 2,560 UTF-16 bytes on Windows, and 8,191 UTF-8 bytes on
Linux. A character can occupy multiple bytes. Oversized input is rejected,
never truncated. Migration refuses such a value and preserves its source.

### Migrating legacy plaintext secrets

Start JobCtrl once to initialize the selected workspace. Stop it before
migrating, since running services can retain credentials inherited from their
launch environment. The migration temporarily starts the workspace's private
PostgreSQL server to record the credential change. The API, worker, and
scheduled jobs stay stopped. PostgreSQL shuts down when the command finishes.
Restart JobCtrl after migration completes.

Use the installed launcher to migrate the selected workspace's environment file.

```bash
jobctrl stop
jobctrl credentials migrate
```

The installed command defaults to the selected workspace's `.env` file and
does not search the current directory. To include another persistent file,
repeat `--env-file /absolute/path/to/file` in the intended precedence order;
later assignments win. Select the complete source set on the first run. The
secret-free `.native-credentials-migrated.json` marker under `JOBCTRL_DIR`
makes a completed migration a no-op on subsequent runs. This marker is not a
backup of credential values.

If the directory for a configured JobCtrl-owned environment file does not yet
exist or cannot be locked, migration stops without writing its completion
marker. Configure a provider with `jobctrl setup`, or create the directory or
correct its permissions, then retry the migration.

A migration lock prevents overlapping invocations using the same completion
marker. Do not run migrations with different markers concurrently or edit
credentials while migrating. A malformed marker fails closed. If a process is
interrupted and leaves its lock behind, confirm that it has stopped and inspect
the recovery state before removing only that stale migration lock; elapsed
time alone does not establish that a migration is inactive.

From a source checkout, use the same `JOBCTRL_DIR` as the development stack.

```bash
scripts/dev stop
scripts/dev migrate-credentials
```

The source command considers the workspace `.env`, the checkout `.env`, then
the file selected by `JOBCTRL_USER_ENV_PATH` (default `~/JobCtrl/.env`). Later
assignments win. Use the same checkout and environment as the development
stack. [Source credential configuration](../local-development.md#native-credential-migration)

Only the guided secret allowlist moves: `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`,
`GEMINI_API_KEY`, and `CAPSOLVER_API_KEY`. Other settings and secret families,
including Langfuse and Gmail files, remain where they were; this is not a
promise to remove every plaintext secret from the machine. Native provider
logins and cloud credential files are not imported. Inherited shell values are
never copied into persistent storage.

The migration verifies every native write before removing its source
assignment. An existing equal native value is safe to reuse; a different value
is a conflict that must be resolved deliberately. An unavailable store,
unsupported input, changed source file, or failed write must not be reported as
success. Errors and the completion record contain no secret values. Do not
paste `.env` contents or raw native-store output into a support report.

Migration removes selected assignments from the current source files; it does
not securely erase old filesystem blocks, backups, shell history, or copies in
other locations. Protect those separately.

## Local Data

JobCtrl stores its local database and feature settings, provider environment file,
generated artifacts, logs, and browser state under `~/.jobctrl` by default.
Most users should leave this location unchanged. Advanced users can set
`JOBCTRL_DIR` before starting JobCtrl to relocate the entire local data
directory. See
[Data, Privacy & Safety](data-and-safety.md) for what stays local and what may
leave the machine. Contributors who need custom data paths, ports, PostgreSQL
settings, API/Vite proxy targets, or isolated stacks should use
[Local Development → Runtime Overrides](../local-development.md#runtime-overrides).

## LLM Providers

Local/custom endpoints are not currently supported or configurable. The
[design-only local/custom provider contract](../plans/local-custom-provider-contract.md)
defines the containment, capability, accounting, and product proof required
before any such provider can become available; it does not enable one.

Choose one provider in **Settings → Connections** and check its readiness. The pipeline model spec defaults to `default`, which resolves
through a ready provider. Explicit model specs use `codex:`, `claude:`, or
`google:`; `gemini:` remains an alias for the Google SDK route.

After first setup or whenever provider authentication changes, run:

```bash
jobctrl setup
jobctrl doctor
```

`jobctrl setup` detects existing authentication before prompting and writes
only local configuration; it never commits or ships credentials. `jobctrl
doctor` then reports which providers are ready without printing their secrets.

Model selection becomes available only after the corresponding provider is
ready. Codex, Claude, and Google choices come from the same authenticated
provider runtimes that execute the work: Codex App Server `model/list`, Claude
Agent SDK initialization metadata, and the Google SDK model list. JobCtrl does
not maintain a second hard-coded model registry. The picker shows the exact
runtime model ID alongside a friendly name when they differ. Only provider and
model IDs are written to revisioned PostgreSQL settings; credentials remain on the credential
boundary. A model absent from the active runtime catalog is intentionally not
selectable, even if that model exists in the provider's broader product lineup.
Use **Refresh model catalog** to check current provider availability. A saved ID
missing from that catalog remains visibly saved/unavailable; displaying it does
not claim that the active runtime can use it. A pinned provider client can expose a different catalog from a newer
installed client using the same account; check the active JobCtrl runtime before
concluding the account lacks a model.

Model preference and AI execution-policy controls pause editing while their
save is pending. After a failed save, the chosen values remain available to
review and retry.

Provider setup forms let you continue editing during a save. A later key,
service-account path, or mode choice remains in the form for a separate save;
an acknowledged key or path is cleared only if it still matches the submitted
value. A provider-status change does not replace a form with unsaved edits.

A saved preference is scoped to its provider and cannot change which provider
JobCtrl selects. Newly constructed adapters use this precedence:

1. explicit non-default workflow model;
2. **Default model** saved under Settings → Connections → Models and providers;
3. saved preference for the selected ready provider;
4. that provider's default.

A saved default is a provider-qualified route such as `codex:gpt-6.1-sol`.
Clear it to restore automatic provider selection. A pinned default fails visibly
on provider failure rather than silently selecting a different model.

**Reasoning effort** appears for each selected Codex model whose live catalog
reports supported efforts. Options come from that model's
`supportedReasoningEfforts`; JobCtrl does not invent options from another model.
The selected effort applies to every new call using that model, including
analysis, generation and review. Higher efforts may take more
time and tokens. The provider's option description is shown beside the choice.

**Existing call settings** clears the override and preserves the earlier policy:
High for Codex analysis and ordinary model calls, and Low for tailoring drafts
whose generation policy supplies a zero thinking budget. A selected effort
overrides that numeric-budget mapping. Existing adapters retain their captured
effort; newly acquired adapters use the saved choice without a worker restart.
Determinations record an explicit effort and bind their cache identity to it;
changing effort never relabels or erases an accepted result. Other providers
retain their existing SDK controls.

Without a saved default, provider selection keeps the readiness order Claude, then
Codex, then Google. Explicit `provider:model` workflow values select the named
provider. Existing adapters and in-flight work keep their resolved model. Newly
started work rechecks the effective selection when it acquires the shared
adapter and receives a new adapter object when the saved preference changed; no worker
restart is required for a preferred-model edit. The initially selected ready
provider stays process-stable on warm acquisitions so status checks do not rerun
for every workflow until a real SDK call reports an availability failure.
Authentication rejection excludes that provider from subsequent automatic
attempts in the same process. An explicit exhausted usage allowance or an
unavailable SDK execution excludes the failed model route. Temporary rate
limits, overloads, server errors and connection failures do not exclude it:
the failed call stays visible and existing bounded retries may use the same
provider/model again. This also preserves concurrent jobs and explicit model
pins after a temporary failure. When a route is unavailable, an automatic
durable retry can acquire another ready route. Claude SDK query and
message-collection
exceptions are classified at that execution boundary, including otherwise
untyped SDK exceptions; the current analysis leg stops after that failure.
Parsing and reviewing returned content remain outside this boundary. The
retry's recorded provider/model identify the call that actually ran. Existing
adapters and accepted determinations are never relabeled. Explicit model pins
remain bound and fail visibly when their
route is unavailable. Response/schema/citation failures and spend denial do
not discard a provider. Restart or an explicit adapter reset clears observed
availability failures.

The **Employer analysis perspectives** selection is also saved here. Its
execution behavior belongs to the Discover preparation workflow and is
documented under
[Discovery → Employer Analysis Perspectives](discovery.md#employer-analysis-perspectives).

### Codex

JobCtrl requires an already authenticated Codex CLI and reuses that
authentication. Install Codex CLI and complete its supported sign-in flow
before verifying it in JobCtrl.

The explicit reuse action refreshes JobCtrl's private auth cache from valid
local CLI credentials, including when an older cache already exists. It writes
and validates a private temporary file before replacing the cache. Missing or
invalid source credentials leave an existing login intact; write failures report
failure without exposing credentials. Status checks do not import credentials.
Before opening a generation thread, JobCtrl checks its saved account. If the
account is unavailable, the native CLI can try one managed refresh. If the
account is still unavailable, JobCtrl stops before sending the prompt. Verify
the Codex sign-in in Settings to reuse an active CLI login, or sign in again
if needed. **Check connections** verifies that the managed runtime recognizes
the saved account. It does not import credentials or send a generation prompt.

Advanced operators can set `JOBCTRL_CODEX_BIN` to override the Codex runtime.
By default, JobCtrl uses its pinned, bundled `openai-codex-cli-bin` binary.
Authentication reuse copies only `auth.json`. Generation chats are ephemeral;
provider databases and logs use private temporary storage removed when the
client closes, while authentication remains in the stable JobCtrl home.

### Claude

Choose exactly one Claude Agent SDK route. Consumer Claude CLI login/OAuth does
not count as provider readiness. The supported routes follow the official
[Agent SDK authentication guidance](https://code.claude.com/docs/en/agent-sdk/quickstart):

| Route | Settings stored by JobCtrl | Credential owned outside JobCtrl |
| --- | --- | --- |
| Anthropic API | `ANTHROPIC_API_KEY` | None |
| Google Vertex AI | `CLAUDE_CODE_USE_VERTEX=1`, `ANTHROPIC_VERTEX_PROJECT_ID`, `CLOUD_ML_REGION` | Google Application Default Credentials (`gcloud auth application-default login`) or `GOOGLE_APPLICATION_CREDENTIALS` naming an existing service-account JSON file |
| Amazon Bedrock | `CLAUDE_CODE_USE_BEDROCK=1`, optional `AWS_PROFILE` / `AWS_REGION` | AWS credential chain ([Bedrock setup](https://code.claude.com/docs/en/amazon-bedrock)) |
| Claude Platform on AWS | `CLAUDE_CODE_USE_ANTHROPIC_AWS=1`, `ANTHROPIC_AWS_WORKSPACE_ID`, optional `AWS_PROFILE` / `AWS_REGION` | AWS credential chain ([Claude Platform on AWS](https://code.claude.com/docs/en/claude-platform-on-aws)) |
| Microsoft Foundry | `CLAUDE_CODE_USE_FOUNDRY=1`, `ANTHROPIC_FOUNDRY_RESOURCE` | Azure credential chain (`az login`; [Foundry setup](https://code.claude.com/docs/en/microsoft-foundry)) |

The Vertex route is documented separately in the official
[Claude on Vertex AI guide](https://code.claude.com/docs/en/google-vertex-ai).

### Google

Choose one:

| Route | Configuration |
| --- | --- |
| Gemini API | `GEMINI_API_KEY` (the runtime also accepts `GOOGLE_API_KEY` from the environment) |
| Vertex AI | `GOOGLE_GENAI_USE_VERTEXAI=1`, `GOOGLE_CLOUD_PROJECT`, `GOOGLE_CLOUD_LOCATION`, plus valid Google Application Default Credentials |

Vertex project and location values select the target; they are not credentials.
If `GOOGLE_APPLICATION_CREDENTIALS` is set, it must name an existing regular,
loadable service-account JSON file. The path is write-only and is not shown again.
Otherwise JobCtrl checks the standard local gcloud ADC location, whose
officially loadable ADC types (including `authorized_user`) remain supported.

## LLM Spend Budgets

### Codex weekly limits

In **Settings → Budgets → Codex weekly limits**, select **Limit shared account
usage** and enter the percentage **used** at which JobCtrl should pause. For
example, entering `80` reserves roughly the final 20% of the shared weekly
allowance for other uses. The setting starts off. The daily dollar budget and
each lane's token limit remain independent.

**Check weekly usage** asks Codex for the current account reading and shows
when it was checked and when the provider expects the window to reset. Opening
Budgets reads the last observation locally. During model work JobCtrl checks the
weekly window reported by Codex before dispatch and checks again during long
calls. When the threshold is reached, or the account or window cannot be
verified, new Codex subscription work pauses. An in-flight call or another app
can still consume allowance before a pause takes effect. After checking usage or
turning the limit off, retry the task you want to continue.

Switching accounts and switching back preserves the earlier weekly check.
If the percentage drops or the reset time changes before that window ends,
JobCtrl pauses work under the shared limit. Check again after Codex reports
a consistent reading. If Codex denied included usage, a new check must also
explicitly confirm it is available.

**JobCtrl-only allowance** requires a percentage attributable solely to this app.
The current Codex sign-in exposes account-wide percentages and per-thread credit
estimates, with no comparable weekly total in credits. JobCtrl displays this
measure as unavailable. Requiring it pauses subscription work until you turn it
off or the measurement becomes available. API-key sessions use their monetary
and token settings. JobCtrl leaves credit purchases and fallback permissions with
the account owner. [Manage usage in ChatGPT](https://chatgpt.com/settings/usage).

OpenAI also documents provider-managed app caps on eligible plans. A separate
JobCtrl registration would require initial user consent and an issued client ID.
This integration uses the existing Codex sign-in. [App usage limits](https://help.openai.com/en/articles/20001542-using-your-chatgpt-plan-in-other-apps-and-sites) · [Open-source client registration](https://developers.openai.com/siwc/token-sharing-open-source/sign-in).

### Daily LLM budget {#runtime-setting-daily-llm-budget}

The daily LLM budget is stored in revisioned PostgreSQL settings and edited in **Settings →
Budgets** (`dailyBudgetUsd`, default `25`; `0` means unlimited). Workflows that spend LLM tokens run a
budget preflight before their heavy activities and stop with a non-retryable
budget error once the estimated daily spend reaches the ceiling.

A finite monetary budget requires provider-reported cost or a sourced quote for
the exact selected provider/model. **Model pricing quotes** retains input/output
USD rates, source and revision; JobCtrl does not guess missing prices. Unknown or
unsettled cost remains unknown and may refuse new budgeted work. Per-operation
item/call/deadline limits are separate from an externally guaranteed charge cap.
`laneTokenLimits` adds an independent daily observed-token threshold for each
product lane: `discovery`, `enrichment`, `scoring`, `tailoring`, `apply`,
`contact`, `interview`, `profile`, and `compensation`. Omitted lanes and a value
of `0` are unlimited. Each value must be a non-negative integer; unknown lane
names are rejected. A lane stops admitting new provider attempts when its UTC
daily input-plus-output total is at or above its threshold. Other lanes remain
available while the global USD ceiling allows them.

Admission uses observations already recorded by providers. An admitted call may
therefore finish above its lane threshold because JobCtrl has no proven maximum
token cost for an in-flight call. The limit is not a reservation or strict
in-flight cap. `GET /v1/health` and `jobctrl doctor` report the global USD total
and each lane's observed tokens, configured threshold, and status.

While a provider call is in progress, usage is pending until the call settles.
A completed call can report token usage without a dollar price, as can happen
with a subscription provider. This is **cost unavailable**, not an interrupted
call or a reconciliation task. With the daily dollar limit disabled, the header
shows **LLM · No daily limit** and Jobs does not show a spending attention item
solely because the price is unavailable. A finite dollar limit still requires
monetary evidence before further calls. Token availability is tracked separately:
a known dollar receipt remains valid even when its token counts are unavailable.

Past model usage can remain unknown after cancellation or interruption. This
knowledge state is separate from whether a saved limit blocks new work. With no
daily dollar limit and no affected finite token lane, the header shows running
work or **LLM · No daily limit**; unknown history is informational rather than a
reconciliation task. **Settings → Budgets → Today's model usage** retains the
unknown total, recorded subtotal, running-call count and unknown-call count.
The running count includes calls started on earlier UTC days. Daily dollars,
tokens and unknown usage belong to the UTC date when each call started. The
header and digest continue to show model activity across midnight even when
the new day's recorded spend is zero.
The original receipts are preserved. No cancellation cause is inferred from a
receipt that lacks an exact action link.

**Daily limit needs cost tracking** means unknown historical cost prevents the
configured dollar limit from being enforced. **Token limit needs usage tracking**
means unknown tokens prevent an affected lane's finite limit from being enforced;
other lanes remain available when their policies allow work. Both retain the
existing admission refusal. Changing a pricing quote does not recover past
missing usage. A limit can be explicitly changed in its owning settings, but
JobCtrl never changes it automatically or reports unknown usage as zero.
Running work remains passive progress, and interrupted actions retain their
separate canonical execution/recovery status. There is no automatic
reconciliation action for missing final usage. Provider records may be useful
for inspection, but account-wide totals do not establish an individual call's
consumption.

## Provider sessions

JobCtrl uses agent-runtime-kit to execute provider requests. Codex can keep its
SDK process warm while each request starts a fresh conversation. This preserves
independent generation and review. Saved models, reasoning effort, budgets and
provider availability still determine which requests run.

The runtime keeps a bounded number of idle clients. It does not add another
queue below the pipeline's configured concurrency. Model reasoning and required
artifact reviews can still take time even when the SDK process is already warm.

## Execution Concurrency

Settings separates pipeline parallelism from the worker capacity that executes
it. Increasing either value does not create provider quota or bypass the daily
budget.

In **Settings → Automation**, an edited draft is autosaved
after five seconds without an edit. If saving fails, the unsaved values and
error remain visible. JobCtrl does not automatically repeat the unchanged
draft; choose **Save changes** to retry, or edit it to schedule another attempt.

### Concurrent applications {#runtime-setting-concurrent-applications}

**Concurrent applications** (`applyConcurrency`, default `1`) limits how many
application jobs the standing Apply loop may process at the same time. The loop
re-reads the saved value from revisioned PostgreSQL settings on its next poll. It does not control
Score, Tailor, or the number of durable tasks the worker can run.

### Pipeline internal concurrency {#runtime-setting-pipeline-internal-concurrency}

This retained documentation anchor no longer denotes a separate
`pipelineInternalConcurrency` shared setting in the Python application. Bounded
preparation recipes, feature-owned item/call limits, lane concurrency and worker
activity slots govern their actual execution scopes. Ordinary preparation uses
one **Prepare resume** action rather than stage-by-stage concurrency setup.
Existing admitted work retains its own captured input and allowance.

In **Runtime and provider limits**, Requirements and scoring have no lane cap
unless set in **Lane concurrency**. Scoring includes supplemental résumé wording
checks. Other model lanes default to one concurrent call. An uncapped lane with
a token limit settles each call before starting another in that lane. A daily
monetary model budget settles one call at a time across lanes. The Pipelines
page shows current lane activity and capacity.

### Worker activity slots {#runtime-setting-worker-activity-slots}

**Worker activity slots** (`workerActivitySlots`, default `8`) sets how many
ordinary actions, per-posting search assessments and runnable Search source
acquisitions can execute at the same time. Restart the worker to load a changed value.

Search assessments can use all eight default slots while the boards are idle,
including during source cooldowns and ordinary pacing. Across active searches,
one runnable board or employer-source request at a time gets the next available
slot. Waiting ordinary actions, including URL imports, have priority over
queued assessments. Already running actions finish their turns.

Previously saved workspace slot counts remain in effect. Per-host access rules,
model lane capacity and spend limits continue to apply inside each action.

## Compensation Sources

**Settings → Automation → Compensation sources** stores source and
access-policy choices in Compensation-owned PostgreSQL records. Saving the setting changes policy only;
it does not connect to a provider or fetch a feed.

[Compensation Evidence](compensation-evidence.md) owns the source modes,
licensing boundaries, refresh behavior, provenance, normalization, and
confidence rules. Provider payloads, restricted datasets, and credentials are
not general settings and must never be committed.

## Observability

| Variable | What it does |
| --- | --- |
| `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY`, `LANGFUSE_BASE_URL` | Enable OpenTelemetry export of LLM and workflow spans to Langfuse. |
| `LANGFUSE_DISABLE=1` | Disable export even when credentials are present. |
| `LANGFUSE_OTEL_TIMEOUT_SECONDS` | OTLP/HTTP export timeout, default `5.0`. |
| `JOBCTRL_TRACE_CONTENT=1` | Explicit debugging opt-in to capture LLM messages, returned output and adapter-supplied schema/runtime instructions at the configured tracing destination. Off by default; may contain private profile/job/material text. |
| `JOBCTRL_ENV` | Environment attribute stamped on exported traces, default `local`. |

When enabled, export defaults to provider/model identifiers, operation or stage,
success/failure, token counts and safe size metrics. Prompt/completion capture
requires the separate `JOBCTRL_TRACE_CONTENT` opt-in above. Credentials, arbitrary
parameters, runtime paths, logs, database content and exception messages remain
excluded; captured input/output text can itself contain private user data. See
[Telemetry](data-and-safety.md#telemetry) for the destination and retention boundary.

The **Run detail** page shows recorded input and output tokens. For Codex
subscription calls, it can also estimate that run's share of the weekly
allowance after JobCtrl has enough comparable account readings and
provider-estimated thread usage. The range shows how the calibration
samples differed. Other clients can affect the estimate. The shared
account reserve uses the usage reported by Codex, and exact JobCtrl-only
enforcement still requires a provider-issued weekly denominator.

Use **Limit estimated JobCtrl weekly usage** for an optional stop based on
Codex usage recorded in this JobCtrl workspace. The setting has no authority
over other installs and does not provide exact global enforcement. When
calibrated, JobCtrl converts thread usage using the highest rate in the
qualifying samples. The estimate shows how many intervals between account
readings supplied those samples, when the account was checked and when
the weekly window resets. The shared meter shows total account usage.
Other clients and provider rounding can skew those samples. A running model
call can also exceed the threshold before its usage settles. The setting is
off by default and separate from the shared reserve and the exact allowance.
New calls pause if the current window lacks enough calibration or a call
that might count toward it has no usable usage record. Each weekly reset requires two new calibration intervals. Leave the
setting off while JobCtrl gathers evidence, then turn it back on.
