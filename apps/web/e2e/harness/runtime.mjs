import { spawn, execFile as execFileCallback } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { externalBoundaries } from "./external-boundaries.mjs";
import { draftReceiptPredecessor, fitQuoteRefusalPredecessor, groupedSearchWordingPredecessor, requirementsRetryPredecessor, resumeWordingIdPredecessor, standaloneFitReceiptPredecessor, sharedSearchPredecessor, upgradeRevisions } from "./upgrade-revisions.mjs";

const execFile = promisify(execFileCallback);
export const repo = fileURLToPath(new URL("../../../../", import.meta.url));
const groupScript = fileURLToPath(
  new URL("process-group.mjs", import.meta.url),
);
export const python = path.join(repo, "workers/automation/.venv/bin/python");
const pgBin = process.env.JOBCTRL_POSTGRES_BIN_DIR ?? "";
const pgCommand = (name) => pgBin ? path.join(pgBin, name) : name;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
class ProcessExited extends Error {}

export async function waitFor(
  probe,
  description,
  { timeout = 30_000, interval = 100 } = {},
) {
  const deadline = Date.now() + timeout;
  let last;
  do {
    try {
      if (await probe()) return;
    } catch (error) {
      if (error instanceof ProcessExited) throw error;
      last = error;
    }
    await delay(Math.min(interval, Math.max(0, deadline - Date.now())));
  } while (Date.now() < deadline);
  throw new Error(
    `Timed out waiting for ${description}${last ? `: ${last.message}` : ""}`,
  );
}

async function port(root) {
  for (let attempt = 0; attempt < 32; attempt++) {
    const server = net.createServer();
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    try {
      const value = server.address().port;
      // Preserve the lease across worker processes and API restarts. Claim
      // while the kernel socket is still bound, before starting the child.
      await writeFile(path.join(root, `.port-${value}`), "", { flag: "wx", mode: 0o600 });
      return value;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  }
  throw new Error("Could not reserve a unique port for the owned E2E run");
}

/** New runtimes inherit tool locations, never provider keys, user's HOME or
 * ambient JobCtrl configuration. All supported external boundaries are explicit. */
function environment(home) {
  const result = {
    PATH: process.env.PATH,
    HOME: home,
    USERPROFILE: home,
    TMPDIR: home,
    XDG_CONFIG_HOME: path.join(home, ".config"),
    XDG_CACHE_HOME: path.join(home, ".cache"),
    LANG: "en_US.UTF-8",
    TZ: "UTC",
    PYTHONUNBUFFERED: "1",
    PYTHONDONTWRITEBYTECODE: "1",
    PYTHONNOUSERSITE: "1",
    UV_LOCKED: "1",
    LANGFUSE_DISABLE: "1",
    HTTP_PROXY: "http://127.0.0.1:9",
    HTTPS_PROXY: "http://127.0.0.1:9",
    ALL_PROXY: "http://127.0.0.1:9",
    NO_PROXY: "127.0.0.1,localhost,::1",
    no_proxy: "127.0.0.1,localhost,::1",
  };
  result.PLAYWRIGHT_BROWSERS_PATH =
    process.env.PLAYWRIGHT_BROWSERS_PATH ??
    path.join(
      os.homedir(),
      process.platform === "darwin"
        ? "Library/Caches/ms-playwright"
        : ".cache/ms-playwright",
    );
  return result;
}

async function verifyAllocated(directory, identity) {
  const current = await lstat(directory, { bigint: true });
  if (
    current.isSymbolicLink() ||
    !current.isDirectory() ||
    current.dev !== identity.dev ||
    current.ino !== identity.ino ||
    (await realpath(directory)) !== directory
  )
    throw new Error("Owned E2E directory identity changed; cleanup refused");
}

export async function removeAllocated(directory, identity) {
  await verifyAllocated(directory, identity);
  await rm(directory, { recursive: true });
}

async function launch(name, executable, args, {
  directory, env, cwd = repo, logPath = path.join(directory, `${name}.log`),
}) {
  const log = createWriteStream(logPath, { mode: 0o600 });
  let bytes = 0;
  const leader = spawn(process.execPath, [groupScript, executable, ...args], {
    cwd,
    env,
    detached: true,
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  // Keep consuming streams after the bound to avoid blocking a real service.
  for (const stream of [leader.stdout, leader.stderr])
    stream.on("data", (data) => {
      if (bytes < 2_000_000) {
        log.write(data.subarray(0, 2_000_000 - bytes));
        bytes += data.length;
      }
    });
  let payloadPid;
  let outcome;
  let failure;
  leader.on("message", (message) => {
    if (message?.type === "spawn") payloadPid = message.pid;
    if (message?.type === "exit") outcome = message;
    if (message?.type === "error")
      failure = new Error(`${name}: ${message.message}`);
  });
  leader.on("error", (error) => {
    failure = error;
  });
  try {
    await waitFor(
      () => {
        if (failure) throw new ProcessExited(failure.message);
        if (leader.exitCode !== null)
          throw new ProcessExited(`${name} group exited during launch`);
        return Boolean(payloadPid);
      },
      `${name} process start`,
      { timeout: 10_000, interval: 10 },
    );
  } catch (error) {
    if (leader.connected) leader.send({ type: "stop" });
    await waitFor(
      () => leader.exitCode !== null || leader.signalCode !== null,
      `${name} failed-launch cleanup`,
      { timeout: 7_000 },
    );
    log.end();
    throw error;
  }
  return {
    name,
    get pid() {
      return payloadPid;
    },
    assertRunning() {
      if (failure) throw new ProcessExited(failure.message);
      if (leader.exitCode !== null || leader.signalCode !== null)
        throw new ProcessExited(
          `${name} lost its process-group leader; inspect ${logPath}`,
        );
      if (outcome)
        throw new ProcessExited(
          `${name} exited (${outcome.code ?? outcome.signal}); inspect ${logPath}`,
        );
    },
    crash() {
      this.assertRunning();
      process.kill(payloadPid, "SIGKILL");
    },
    async stop() {
      if (leader.exitCode !== null || leader.signalCode !== null) {
        log.end();
        throw new Error(`${name} lost its owned group leader before cleanup`);
      }
      leader.send({ type: "stop" });
      try {
        await waitFor(
          async () => {
            const { stdout } = await execFile(
              "ps",
              ["-e", "-o", "pid=,pgid="],
              { timeout: 2_000 },
            );
            return !stdout.split("\n").some((line) => {
              const [pid, pgid] = line.trim().split(/\s+/).map(Number);
              return pgid === leader.pid && pid !== leader.pid;
            });
          },
          `${name} process group exit`,
          { timeout: 4_000 },
        );
        leader.send({ type: "finish" });
      } catch {
        // The live leader still reserves this exact group; kill only that group.
        if (leader.exitCode === null && leader.signalCode === null)
          process.kill(-leader.pid, "SIGKILL");
      }
      await waitFor(
        () => leader.exitCode !== null || leader.signalCode !== null,
        `${name} leader exit`,
        { timeout: 3_000, interval: 10 },
      );
      log.end();
    },
  };
}

export async function ownedRun() {
  const value = process.env.JOBCTRL_E2E_RUN_DIR;
  if (!value)
    throw new Error(
      "Run the suite with corepack pnpm e2e so it owns its evidence directory",
    );
  const target = await realpath(value);
  const metadata = await lstat(value);
  if (
    metadata.isSymbolicLink() ||
    !metadata.isDirectory() ||
    target !== value ||
    !path.basename(target).startsWith("e2e-")
  ) {
    throw new Error(
      "E2E evidence directory must be a newly allocated, canonical run directory",
    );
  }
  const marker = JSON.parse(
    await readFile(path.join(target, ".e2e-owned.json"), "utf8"),
  );
  const identity = await lstat(target, { bigint: true });
  if (
    marker.directory !== target ||
    marker.token !== process.env.JOBCTRL_E2E_RUN_TOKEN ||
    !/^[a-f0-9]{64}$/.test(marker.token ?? "") ||
    marker.device !== identity.dev.toString() ||
    marker.inode !== identity.ino.toString()
  ) {
    throw new Error("E2E evidence ownership has changed");
  }
  return target;
}

export async function postgresStack() {
  const root = await ownedRun();
  const directory = await mkdtemp(path.join(root, "postgres-"));
  const identity = await lstat(directory, { bigint: true });
  const home = path.join(directory, "home");
  const data = path.join(directory, "data");
  await mkdir(home, { mode: 0o700 });
  const env = environment(home);
  // Each private socket directory is unique, so workers can share this port.
  const pgPort = 5432;
  await execFile(pgCommand("initdb"), ["-D", data, "-U", "jobctrl", "-A", "trust", "--no-locale", "--encoding=UTF8"], { env, timeout: 60_000 });
  const dataIdentity = await lstat(data, { bigint: true });
  async function start() {
    const service = await launch("postgres", pgCommand("postgres"),
      ["-D", data, "-h", "", "-p", String(pgPort), "-k", directory], {
        directory,
        env,
        // Cluster cleanup can outlive Playwright’s global deadline. Keep the
        // hosted artifact path outside the directory that teardown deletes.
        logPath: `${directory}.log`,
      });
    try {
      await waitFor(async () => {
        service.assertRunning();
        await execFile(pgCommand("pg_isready"), ["-h", directory, "-p", String(pgPort), "-U", "jobctrl"], { env, timeout: 2_000 });
        return true;
      }, "owned PostgreSQL readiness", { timeout: 40_000 });
    } catch (error) {
      await service.stop();
      throw error;
    }
    return service;
  }
  let service = await start();
  async function stop() {
    if (!service) return;
    if (await ownedRun() !== root) throw new Error("PostgreSQL fixture run directory changed");
    await verifyAllocated(directory, identity);
    await verifyAllocated(data, dataIdentity);
    service.assertRunning();
    const pidFile = path.join(data, "postmaster.pid");
    const [pid, directoryInFile, , portInFile, socketInFile] = (await readFile(pidFile, "utf8")).split("\n");
    if (pid !== String(service.pid) || directoryInFile !== data || portInFile !== String(pgPort) || socketInFile !== directory) {
      throw new Error("Owned PostgreSQL process identity changed; shutdown refused");
    }
    // PostgreSQL children create their own process groups. Wait for the
    // postmaster to confirm shutdown before reaping the launcher or deleting WAL.
    await execFile(pgCommand("pg_ctl"), ["-D", data, "-m", "fast", "-t", "25", "-w", "stop"], { env, timeout: 30_000 });
    await service.stop();
    service = null;
  }
  let retainState = false;
  const allocated = new Map();
  return {
    async createDatabase() {
      const name = `e2e_${randomUUID().replaceAll("-", "")}`;
      await execFile(pgCommand("createdb"), ["-h", directory, "-p", String(pgPort), "-U", "jobctrl", name], { env, timeout: 10_000 });
      const url = `postgresql://jobctrl@/${name}?host=${encodeURIComponent(directory)}&port=${pgPort}`;
      allocated.set(url, name);
      return url;
    },
    async withCommitConstraint(url, operation, attempt) {
      // A deferred FK fails at the real transaction commit, after domain
      // and event writes. Only this worker's new database may be modified.
      const name = allocated.get(url);
      if (!name || await ownedRun() !== root) throw new Error("Unowned commit fixture");
      const execute = async (sql) => {
        await verifyAllocated(directory, identity);
        service.assertRunning();
        return execFile(pgCommand("psql"), ["-XAtw", "-v", "ON_ERROR_STOP=1",
          "-h", directory, "-p", String(pgPort), "-U", "jobctrl", "-d", name, "-c", sql],
        { env, timeout: 10_000 });
      };
      const deletion = operation === "delete";
      const tables = deletion ? [
        "jobs_jobs", "jobs_postings", "jobs_observations", "jobs_identity_keys",
        "jobs_delete_selections", "resumes_documents", "resumes_artifact_retirements",
      ] : [
        "application_feedback_outcomes", "application_feedback_corrections", "application_feedback_receipts",
      ];
      const inspect = async () => {
        const { stdout } = await execute(tables.map((table) =>
          `SELECT '${table}', count(*), md5(jsonb_agg(t ORDER BY to_jsonb(t))::text) FROM ${table} t`).join(";"));
        return stdout;
      };
      await execute(deletion ? `CREATE TABLE qa_protected_jobs (
        job_id text REFERENCES jobs_jobs(job_id) DEFERRABLE INITIALLY DEFERRED
      ); INSERT INTO qa_protected_jobs SELECT job_id FROM jobs_jobs WHERE deleted_at IS NOT NULL`
        : `CREATE TABLE qa_allowed_corrections (id text PRIMARY KEY);
          ALTER TABLE application_feedback_corrections ADD CONSTRAINT qa_refuse_correction
          FOREIGN KEY (correction_id) REFERENCES qa_allowed_corrections(id)
          DEFERRABLE INITIALLY DEFERRED NOT VALID`);
      try {
        const before = await inspect();
        await attempt();
        if (await inspect() !== before) throw new Error(`${operation} rollback changed the saved records`);
      } finally {
        await execute(deletion ? "DROP TABLE qa_protected_jobs" :
          `ALTER TABLE application_feedback_corrections DROP CONSTRAINT qa_refuse_correction;
          DROP TABLE qa_allowed_corrections`);
      }
    },
    pause: stop,
    async resume() { service = await start(); },
    retainForDiagnosis() { retainState = true; },
    async close() {
      await stop();
      if (!retainState) await removeAllocated(directory, identity);
    },
  };
}

export async function applicationStack(
  databaseURL,
  {
    features,
    discoveryTransport = "jobstreaming",
    nativeAccountingPreflight = false,
    sourceRevision,
    fitRecoveryDebugger = false,
    cohortBoundaryDebugger = false,
    modelReceiptDebugger = false,
    searchTimerDebugger = false,
    atsRehearsalFixture = false,
    preflight = false,
    sqlitePredecessor = false,
    predecessorPython: explicitPredecessorPython,
    createDatabase,
    pythonExecutable = process.env.JOBCTRL_E2E_PYTHON ?? python,
    staticDir = process.env.JOBCTRL_E2E_STATIC_DIR ??
      path.join(repo, "dist/web"),
  } = {},
) {
  const started = performance.now();
  const root = await ownedRun();
  const directory = await mkdtemp(path.join(root, "application-"));
  let predecessorPython = explicitPredecessorPython;
  const home = path.join(directory, "home");
  const workspace = path.join(directory, "workspace");
  await mkdir(home, { mode: 0o700 });
  await mkdir(workspace, { mode: 0o700 });
  const homeIdentity = await lstat(home, { bigint: true });
  const workspaceIdentity = await lstat(workspace, { bigint: true });
  const token = randomBytes(32).toString("hex");
  await writeFile(
    path.join(workspace, ".jobctrl-e2e-owned.json"),
    JSON.stringify({ version: 1, workspace, token }),
    { flag: "wx", mode: 0o600 },
  );
  const external = await externalBoundaries(token);
  const baseURL = `http://127.0.0.1:${await port(root)}`;
  const env = {
    ...environment(home),
    // Only the composition preflight writes bytecode. Fresh interpreters in
    // this run may read it, including after worker or server replacement.
    PYTHONPYCACHEPREFIX: path.join(root, "python-cache"),
    JOBCTRL_DIR: workspace,
    JOBCTRL_API_HOST: "127.0.0.1",
    JOBCTRL_API_PORT: baseURL.split(":")[2],
    JOBCTRL_DATABASE_URL: databaseURL,
    ...(pgBin ? { JOBCTRL_POSTGRES_BIN_DIR: pgBin } : {}),
    JOBCTRL_SYNTHETIC_BOUNDARIES: "1",
    JOBCTRL_E2E_TOKEN: token,
    JOBCTRL_E2E_PROVIDER_URL: `${external.url}/model`,
    JOBCTRL_GMAIL_API_ROOT: `${external.url}/gmail/v1`,
    ...(atsRehearsalFixture ? { JOBCTRL_E2E_ATS_URL: `${external.url}/ats-document` } : {}),
    JOBCTRL_E2E_COMPANY_PAGE_URL: `${external.url}/company-page`,
    JOBCTRL_E2E_COMPENSATION_URL: `${external.url}/compensation`,
    JOBCTRL_E2E_DNS_URL: `${external.url}/dns`,
    JOBCTRL_POSTING_PROVIDER_ENDPOINT: `${external.url}/posting-page`,
  };
  if (preflight) delete env.PYTHONDONTWRITEBYTECODE;
  if (nativeAccountingPreflight) {
    // Exercise the ordinary native cost gate, never a model execution. The
    // journey uses only settings/profile/Discovery and denies credential and
    // provider routes; HOME is owned and outbound proxy access remains denied.
    for (const key of Object.keys(env)) {
      if (key === "JOBCTRL_SYNTHETIC_BOUNDARIES" || key.startsWith("JOBCTRL_E2E_")
          || key === "JOBCTRL_GMAIL_API_ROOT" || key.startsWith("JOBCTRL_DISCOVERY_PROVIDER_")
          || key === "JOBCTRL_POSTING_PROVIDER_ENDPOINT") delete env[key];
    }
  }
  if (!nativeAccountingPreflight) {
    env.JOBCTRL_JOBSTREAMING_PROVIDER_ENDPOINT = `${external.url}/jobstreaming`;
    if (discoveryTransport !== "jobstreaming") env.JOBCTRL_E2E_BOARD_ACCESS = discoveryTransport;
  }
  if (features !== undefined) env.JOBCTRL_FEATURES = features;
  if (
    process.env.JOBCTRL_E2E_INSTALLED !== "1" &&
    pythonExecutable === python &&
    process.env.JOBCTRL_E2E_SOURCE_PATH
  ) {
    env.PYTHONPATH = process.env.JOBCTRL_E2E_SOURCE_PATH;
  }
  const renderFailure = path.join(directory, "fail-chromium-launch");
  const printResponse = path.join(directory, "synthetic-print-response.pdf");
  const services = [];
  let worker;
  let server;
  let expectedWorkspaceId;
  let serverGeneration = 0;
  let replacementWorkspace;
  let upgraded = false;
  let workerGeneration = 0;
  let recoveryDebuggerEnabled = fitRecoveryDebugger;
  const recoveryArm = path.join(directory, "fit-recovery-arm");
  const recoveryPaused = path.join(directory, "fit-recovery-paused.json");
  const cohortArm = path.join(directory, "cohort-boundary-arm");
  const cohortPaused = path.join(directory, "cohort-boundary-paused.json");
  const modelReceiptArm = path.join(directory, "model-receipt-arm");
  const modelReceiptPaused = path.join(directory, "model-receipt-paused.json");
  const searchTimerPaused = path.join(directory, "search-timer-paused.json");
  async function startWorker(workerFeatures, selected = workspace, selectedEnv = env) {
    worker = await launch(
      `worker-${++workerGeneration}`,
      pythonExecutable,
      [
        ...(recoveryDebuggerEnabled ? [path.join(repo, "apps/web/e2e/harness/fit-recovery-debugger.py"), recoveryArm, recoveryPaused]
          : cohortBoundaryDebugger ? [path.join(repo, "apps/web/e2e/harness/cohort-boundary-debugger.py"), cohortArm, cohortPaused]
          : modelReceiptDebugger ? [path.join(repo, "apps/web/e2e/harness/model-receipt-debugger.py"), modelReceiptArm, modelReceiptPaused]
          : searchTimerDebugger && workerGeneration === 1 ? [path.join(repo, "apps/web/e2e/harness/search-timer-debugger.py"), searchTimerPaused]
          : ["-m", "jobctrl.app.worker"]),
        "--workspace",
        selected,
      ],
      { directory, env: workerFeatures === undefined ? selectedEnv : { ...selectedEnv, JOBCTRL_FEATURES: workerFeatures } },
    );
    services.push(worker);
    return worker.pid;
  }
  async function ownedHealth() {
    server.assertRunning();
    const response = await fetch(`${baseURL}/v1/health`, { signal: AbortSignal.timeout(2_000) });
    if (!response.ok) return null;
    const health = await response.json();
    server.assertRunning();
    if (health.workspaceId !== expectedWorkspaceId)
      throw new ProcessExited(`Python HTTP listener does not match the owned workspace at ${baseURL}`);
    return health;
  }
  async function startServer(selected = workspace, selectedEnv = env) {
    expectedWorkspaceId = createHash("sha256").update(await realpath(selected)).digest("hex");
    server = await launch(
      ++serverGeneration === 1 ? "api" : `api-${serverGeneration}`,
      sqlitePredecessor && !upgraded ? predecessorPython : pythonExecutable,
      ["-m", "jobctrl.app.server", "--host", "127.0.0.1", "--port", env.JOBCTRL_API_PORT,
        "--workspace", selected, ...(preflight ? [] : ["--static-dir", staticDir])],
      { directory, env: selectedEnv },
    );
    services.push(server);
    // A cold installed interpreter imports the application before Uvicorn can answer health.
    await waitFor(ownedHealth, "owned Python HTTP health", { timeout: 60_000 });
  }
  async function waitForWorkerRegistration(description) {
    // The worker has a 30-second queue probe after initializing its database and queues.
    await waitFor(async () => {
      worker.assertRunning();
      const status = (await ownedHealth())?.worker;
      if (status?.healthy === true) return true;
      throw new Error(status?.reason ?? status?.status ?? "no worker health response");
    }, description, { timeout: 60_000 });
  }
  async function disableCompensationAutomation() {
    // Isolate unrelated background work through the ordinary Settings boundary.
    const settings = await (await fetch(`${baseURL}/v1/settings`)).json();
    const configured = await fetch(`${baseURL}/v1/settings`, {
      method: "PATCH",
      headers: { Origin: baseURL, "Content-Type": "application/json" },
      body: JSON.stringify({
        expectedRevision: settings.revision,
        compensationAutomationEnabled: false,
      }),
    });
    if (!configured.ok)
      throw new Error(`Could not isolate compensation automation through Settings (${configured.status})`);
  }
  try {
    if (sqlitePredecessor && sourceRevision)
      throw new Error("SQLite migration cannot combine an older source revision.");
    const predecessorRevision = sqlitePredecessor ? "db8043d5f86389e1427d5335e3da336dc35437f6" : sourceRevision;
    if (predecessorRevision) {
      if (!sqlitePredecessor && !upgradeRevisions.includes(predecessorRevision))
        throw new Error("The source upgrade journey requires its exact fixed predecessor.");
      const resolved = await execFile("git", ["rev-parse", "--verify", `${predecessorRevision}^{commit}`], { cwd: repo, timeout: 5_000 });
      if (resolved.stdout.trim() !== predecessorRevision)
        throw new Error("The predecessor source identity did not resolve exactly.");
      const archive = path.join(directory, "predecessor-source.tar");
      const extracted = path.join(directory, "predecessor-source");
      await mkdir(extracted, { mode: 0o700 });
      await execFile("git", ["archive", "--format=tar", "--output", archive, predecessorRevision, ...(sqlitePredecessor ? ["workers/automation"] : ["workers/automation/src"])], { cwd: repo, timeout: 10_000 });
      await execFile("tar", ["-xf", archive, "-C", extracted], { timeout: 10_000 });
      await rm(archive);
      env.PYTHONPATH = path.join(extracted, "workers/automation/src");
      if (sqlitePredecessor) {
        delete env.JOBCTRL_DATABASE_URL;
        if (!predecessorPython) {
          const project = path.join(extracted, "workers/automation");
          const venv = path.join(directory, "predecessor-venv");
          const setupEnv = { PATH: process.env.PATH, HOME: home, UV_PROJECT_ENVIRONMENT: venv, UV_LOCKED: "1", UV_PYTHON: process.env.UV_PYTHON ?? "3.12" };
          await execFile("uv", ["sync", "--project", project, "--locked", "--all-extras", "--no-install-project"], { env: setupEnv, timeout: 180_000, maxBuffer: 1_000_000 });
          predecessorPython = path.join(venv, "bin/python");
        }
      }
    }
    if (fitRecoveryDebugger && !["df06b08ae201f7a73dc2c359944c06daf517c69e", "b49dc52e3d727356870317069304ac6ceb9f1237"].includes(sourceRevision))
      throw new Error("The durable-gap debugger requires an exact declared Fit predecessor.");
    if (cohortBoundaryDebugger && (sqlitePredecessor || fitRecoveryDebugger || sourceRevision && ![requirementsRetryPredecessor, sharedSearchPredecessor, draftReceiptPredecessor, resumeWordingIdPredecessor].includes(sourceRevision)))
      throw new Error("The cohort debugger requires the exact current candidate or a declared compatible predecessor.");
    if (modelReceiptDebugger && (sqlitePredecessor || fitRecoveryDebugger || sourceRevision && ![standaloneFitReceiptPredecessor, groupedSearchWordingPredecessor, sharedSearchPredecessor, fitQuoteRefusalPredecessor].includes(sourceRevision)))
      throw new Error("The model receipt debugger requires the exact current candidate or a declared predecessor.");
    if (cohortBoundaryDebugger && modelReceiptDebugger)
      throw new Error("Only one candidate debugger can be installed.");
    if (process.env.JOBCTRL_E2E_INSTALLED === "1") {
      const payloadRoot = await realpath(process.env.JOBCTRL_E2E_PAYLOAD_DIR);
      const [executable, assets] = await Promise.all([
        realpath(pythonExecutable),
        realpath(staticDir),
      ]);
      if (
        ![executable, assets].every((value) =>
          value.startsWith(`${payloadRoot}${path.sep}`),
        )
      ) {
        throw new Error(
          "Installed runtime paths must stay inside their extracted payload",
        );
      }
      env.JOBCTRL_RUNTIME_MODE = "bundled";
      env.JOBCTRL_PAYLOAD_DIR = payloadRoot;
      env.JOBCTRL_WEB_DIR = assets;
    }
    // The renderer's EXTERNAL browser process is real Chromium normally. A
    // journey can fail a launch without replacing the JobCtrl renderer.
    if (!preflight) {
      const browser = await execFile(
        pythonExecutable,
        [
          "-c",
          "import json, os, pathlib, playwright\nroot = pathlib.Path(playwright.__file__).parent / 'driver' / 'package'\nregistry = json.loads((root / 'browsers.json').read_text())['browsers']\nrevision = next(row['revision'] for row in registry if row['name'] == 'chromium-headless-shell')\ncache = pathlib.Path(os.environ['PLAYWRIGHT_BROWSERS_PATH']) / ('chromium_headless_shell-' + revision)\ncandidates = [path for path in cache.rglob('*') if path.name in {'chrome-headless-shell', 'headless_shell'} and path.is_file() and os.access(path, os.X_OK)]\nif len(candidates) != 1: raise RuntimeError('The locked managed Chromium headless shell is missing or ambiguous')\nprint(candidates[0])",
        ],
        { env, timeout: 10_000 },
      );
      const shellQuote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
      const chromiumWrapper = path.join(directory, "chromium");
      await writeFile(
        chromiumWrapper,
        `#!/bin/sh\nif [ -e ${shellQuote(renderFailure)} ]; then exit 79; fi\n` +
        `if [ -e ${shellQuote(printResponse)} ]; then exec ${shellQuote(process.execPath)} ${shellQuote(path.join(repo, "apps/web/e2e/harness/pdf-print-boundary.mjs"))} ${shellQuote(printResponse)} ${shellQuote(browser.stdout.trim())} "$@"; fi\n` +
        `exec ${shellQuote(browser.stdout.trim())} "$@"\n`,
        { mode: 0o700, flag: "wx" },
      );
      env.JOBCTRL_CHROMIUM_EXECUTABLE = chromiumWrapper;
    }
    // The EXTERNAL OS credential command is also a real owned process, with
    // synthetic values held only in this workspace. No native store is read.
    // Credential subprocesses filter Python env vars, so disable bytecode
    // on the helper interpreter itself to keep the installed payload intact.
    const credentialHelper = path.join(workspace, "credential-helper");
    await writeFile(
      credentialHelper,
      `#!${pythonExecutable} -B\nimport json, os, pathlib, sys\nroot = pathlib.Path(__file__).parent\noperation, key = sys.argv[1:]\nstore = root / 'synthetic-credential-store.json'\nvalue = json.loads(store.read_text()) if store.exists() else {}\nif (root / 'fail-credential-helper').exists(): sys.exit(70)\nif operation in ('inspect', 'read'):\n if key not in value: sys.exit(44)\n if operation == 'read': sys.stdout.write(value[key])\nelif operation == 'set':\n value[key] = sys.stdin.read()\n temporary = store.with_suffix('.pending')\n fd = os.open(temporary, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)\n with os.fdopen(fd, 'w') as stream:\n  json.dump(value, stream); stream.flush(); os.fsync(stream.fileno())\n os.replace(temporary, store)\nelif operation == 'delete':\n value.pop(key, None)\n store.write_text(json.dumps(value)); store.chmod(0o600)\nelse: sys.exit(64)\n`,
      { mode: 0o700, flag: "wx" },
    );
    if (!nativeAccountingPreflight) env.JOBCTRL_E2E_CREDENTIAL_HELPER = credentialHelper;
    await startServer();
    if (!preflight && !sqlitePredecessor) {
      await startWorker();
      await waitForWorkerRegistration("live Python worker registration");
    }
    if (!preflight) await disableCompensationAutomation();
    async function inspectProviderReceipts(operation) {
      const inspected = await execFile(pythonExecutable, ["-c", `
import json, os, pathlib, sys
import psycopg
root = pathlib.Path(sys.argv[1])
marker = root / ".jobctrl-e2e-owned.json"
assert root.resolve() == root and not marker.is_symlink()
owner = json.loads(marker.read_text())
assert owner["workspace"] == str(root) and owner["token"] == os.environ["JOBCTRL_E2E_TOKEN"]
with psycopg.connect(os.environ["JOBCTRL_DATABASE_URL"], options="-c default_transaction_read_only=on") as conn:
    rows = conn.execute("""SELECT m.receipt_id,c.owner_key,m.status,m.input_fingerprint,m.cost_usd
                           FROM app_model_calls m LEFT JOIN app_model_operation_receipts c
                             ON c.receipt_id=m.receipt_id
                           WHERE m.operation=%s ORDER BY m.receipt_id""", (sys.argv[2],)).fetchall()
print(json.dumps([dict(zip(("receiptId","ownerKey","status","inputFingerprint","costUsd"), row)) for row in rows]))
`, workspace, operation], { env, timeout: 5_000, maxBuffer: 100_000 });
      return JSON.parse(inspected.stdout);
    }
    return {
      baseURL,
      workspace,
      directory,
      external,
      setupMs: Math.round(performance.now() - started),
      get workerPid() {
        return worker?.pid;
      },
      async restartApi({ freshWorkspace = false, afterExit } = {}) {
        if (replacementWorkspace || preflight || sourceRevision)
          throw new Error("Only the original ordinary synthetic workspace can restart its API.");
        let selected = workspace;
        let selectedEnv = env;
        if (freshWorkspace) {
          selected = await mkdtemp(path.join(directory, "workspace-replacement-"));
          replacementWorkspace = { path: selected, identity: await lstat(selected, { bigint: true }) };
          await writeFile(path.join(selected, ".jobctrl-e2e-owned.json"),
            JSON.stringify({ version: 1, workspace: selected, token }), { flag: "wx", mode: 0o600 });
          if (!createDatabase) throw new Error("A fresh workspace requires an owned database allocator");
          selectedEnv = { ...env, JOBCTRL_DIR: selected, JOBCTRL_DATABASE_URL: await createDatabase() };
          if (env.JOBCTRL_E2E_CREDENTIAL_HELPER) {
            const helper = path.join(selected, "credential-helper");
            await writeFile(helper, await readFile(env.JOBCTRL_E2E_CREDENTIAL_HELPER), { flag: "wx", mode: 0o700 });
            selectedEnv.JOBCTRL_E2E_CREDENTIAL_HELPER = helper;
          }
        }
        const previous = server;
        previous.crash();
        await previous.stop();
        services.splice(services.indexOf(previous), 1);
        await afterExit?.();
        await startServer(selected, selectedEnv);
        if (freshWorkspace) {
          await startWorker(undefined, selected, selectedEnv);
          await waitForWorkerRegistration("replacement workspace worker registration");
          await disableCompensationAutomation();
        }
      },
      async waitForSearchTimerPause(runId) {
        await waitFor(async () => {
          try {
            const pause = JSON.parse(await readFile(searchTimerPaused, "utf8"));
            return pause.pid === worker.pid && pause.workflowId.endsWith(`-${runId}`);
          } catch (error) { if (error.code === "ENOENT") return false; throw error; }
        }, "owned search workflow paused before timer registration");
      },
      async armCohortBoundaryPause(boundary = "final-currentness-guard") {
        if (!cohortBoundaryDebugger) throw new Error("The cohort guard debugger is not enabled.");
        await writeFile(cohortArm, boundary, { mode: 0o600, flag: "wx" });
      },
      async waitForCohortBoundaryPause(boundary = "final-currentness-guard") {
        await waitFor(async () => {
          try { const pause = JSON.parse(await readFile(cohortPaused, "utf8")); return pause.pid === worker.pid && pause.boundary === boundary; }
          catch (error) { if (error.code === "ENOENT") return false; throw error; }
        }, `owned cohort ${boundary} pause`);
      },
      async resumeCohortBoundary() {
        if (!cohortBoundaryDebugger) throw new Error("The cohort guard debugger is not enabled.");
        const pause = JSON.parse(await readFile(cohortPaused, "utf8"));
        if (pause.pid !== worker.pid) throw new Error("The paused cohort worker identity did not match.");
        if (!pause.threadOnly) process.kill(worker.pid, "SIGCONT");
        await rm(cohortPaused);
      },
      async armModelReceiptPause(operation = "fit.qualification-batch") {
        if (!modelReceiptDebugger || !["discovery.role_target_match", "fit.qualification-batch", "fit.wording-coverage-grouped", "fit.assessments-published", "fit.wording-proposal-published"].includes(operation))
          throw new Error("Only declared model and Fit checkpoints can be observed with this debugger.");
        await writeFile(modelReceiptArm, operation, { mode: 0o600, flag: "wx" });
      },
      async waitForModelReceiptPause() {
        let receiptId;
        await waitFor(async () => {
          try {
            const pause = JSON.parse(await readFile(modelReceiptPaused, "utf8"));
            if (pause.pid === worker.pid) receiptId = pause.receiptId;
            return typeof receiptId === "string";
          } catch (error) {
            if (error.code === "ENOENT" || error instanceof SyntaxError) return false;
            throw error;
          }
        }, "owned model receipt pause");
        return receiptId;
      },
      fitProviderReceipts: () => inspectProviderReceipts("fit.qualification-batch"),
      async fitSharedReservations() {
        const inspected = await execFile(pythonExecutable, ["-c", `
import json, os, pathlib, sys
import psycopg
root = pathlib.Path(sys.argv[1])
owner = json.loads((root / ".jobctrl-e2e-owned.json").read_text())
assert owner["workspace"] == str(root) and owner["token"] == os.environ["JOBCTRL_E2E_TOKEN"]
with psycopg.connect(os.environ["JOBCTRL_DATABASE_URL"], options="-c default_transaction_read_only=on") as conn:
    rows = conn.execute("""SELECT s.binding_key,s.receipt_id,s.validation_error FROM app_shared_model_work s
        JOIN app_model_calls c ON c.receipt_id=s.receipt_id WHERE c.operation='fit.qualification-batch'
        ORDER BY s.binding_key""").fetchall()
print(json.dumps([{"bindingKey": key, "receiptId": receipt, "validationError": error} for key, receipt, error in rows]))
`, workspace], { env, timeout: 5_000, maxBuffer: 10_000 });
        return JSON.parse(inspected.stdout);
      },
      wordingCoverageReceipts: () => inspectProviderReceipts("fit.wording-coverage-grouped"),
      requirementsExtractionReceipts: () => inspectProviderReceipts("requirements.extract"),
      requirementsMatchingReceipts: () => inspectProviderReceipts("requirements.match_catalog"),
      roleAnalysisReceipts: (synthesis = false) => inspectProviderReceipts(synthesis ? "jobs.role_analysis_synthesis" : "jobs.role_analysis"),
      async interviewPracticeCounts(jobId) {
        const inspected = await execFile(pythonExecutable, ["-c", `
import json, os, pathlib, sys
import psycopg
from psycopg import sql
root = pathlib.Path(sys.argv[1])
marker = root / ".jobctrl-e2e-owned.json"
assert root.resolve() == root and not marker.is_symlink()
owner = json.loads(marker.read_text())
assert owner["workspace"] == str(root) and owner["token"] == os.environ["JOBCTRL_E2E_TOKEN"]
tables = {"rounds": "interview_rounds", "sessions": "interview_rehearsals", "turns": "interview_rehearsal_turns",
          "debriefs": "interview_debriefs", "reviews": "interview_round_reviews"}
with psycopg.connect(os.environ["JOBCTRL_DATABASE_URL"], options="-c default_transaction_read_only=on") as conn:
    counts = {key: conn.execute(sql.SQL("SELECT count(*) FROM {} WHERE job_id=%s").format(sql.Identifier(table)),
                                (sys.argv[2],)).fetchone()[0] for key, table in tables.items()}
print(json.dumps(counts))
`, workspace, jobId], { env, timeout: 5_000 });
        return JSON.parse(inspected.stdout);
      },
      async armFitRecoveryPause(operation) {
        if (!recoveryDebuggerEnabled || !["fit.catalog-impact", "fit.qualification-batch"].includes(operation))
          throw new Error("Only the declared predecessor external-call gap can be armed.");
        await writeFile(recoveryArm, operation, { mode: 0o600, flag: "wx" });
      },
      async waitForFitRecoveryPause() {
        await waitFor(async () => {
          try { return JSON.parse(await readFile(recoveryPaused, "utf8")).pid === worker.pid; }
          catch (error) { if (error.code === "ENOENT") return false; throw error; }
        }, "owned predecessor debugger pause");
      },
      async renderLinkedInGuestFixture(url, document) {
        const result = await execFile(pythonExecutable, ["-c", `
import asyncio, json, sys

from playwright.async_api import async_playwright
from jobctrl.features.jobs.adapters.page_fetcher import _collect_posting_content, _collect_status_html

async def main():
    url, document = sys.argv[1:]
    async with async_playwright() as driver:
        browser = await driver.chromium.launch(headless=True)
        page = await browser.new_page()
        async def route_request(route):
            if route.request.url == url and route.request.is_navigation_request():
                await route.fulfill(status=200, content_type="text/html", body=document)
            else:
                await route.abort()
        await page.route("**/*", route_request)
        await page.goto(url)
        title = await page.title()
        html, recovered = await _collect_posting_content(page)
        visibility = []
        status, complete, _ = await _collect_status_html(page, visibility_out=visibility)
        stale_root = await page.locator("main").get_attribute("aria-hidden") == "true"
        print(json.dumps({"finalUrl": page.url, "title": title, "html": status if complete and not recovered else html,
                          "statusCode": 200, "evidenceComplete": complete and not recovered,
                          "visibilityVerified": bool(visibility), "staleRootUnchanged": stale_root}))
        await browser.close()

asyncio.run(main())
`, url, document], { env, timeout: 12_000 });
        return JSON.parse(result.stdout);
      },
      async fitRefreshCheckpoint(operationId) {
        const result = await execFile(pythonExecutable, ["-c", `
import json, os, pathlib, sys
import psycopg
root = pathlib.Path(sys.argv[1])
owned = json.loads((root / '.jobctrl-e2e-owned.json').read_text())
if owned['workspace'] != str(root): raise RuntimeError('Workspace ownership mismatch')
connection = psycopg.connect(os.environ['JOBCTRL_DATABASE_URL'], options='-c default_transaction_read_only=on')
row = connection.execute('SELECT state_json FROM fit_refresh_operations WHERE operation_id=%s', (sys.argv[2],)).fetchone()
if row is None: raise RuntimeError('The admitted refresh has no checkpoint')
state = json.loads(row[0])
print(json.dumps({key: state[key] for key in ('calls', 'checkpoints', 'impact_selection_scope_version', 'qualification_transport_version') if key in state}))
`, workspace, operationId], { env, timeout: 5_000, maxBuffer: 4 * 1024 * 1024 });
        return JSON.parse(result.stdout);
      },
      async upgradeSqliteToPostgres() {
        if (!sqlitePredecessor || upgraded || preflight)
          throw new Error("Only the exact owned SQLite predecessor can migrate once.");
        await server.stop();
        services.splice(services.indexOf(server), 1);
        const backup = path.join(directory, "pre-upgrade.db");
        await execFile(predecessorPython, ["-m", "jobctrl", "--workspace", workspace, "backup", "--output", backup], { env, cwd: repo, timeout: 15_000 });
        if (process.env.JOBCTRL_E2E_INSTALLED === "1") delete env.PYTHONPATH;
        else env.PYTHONPATH = process.env.JOBCTRL_E2E_SOURCE_PATH ?? path.join(repo, "workers/automation/src");
        env.JOBCTRL_DATABASE_URL = databaseURL;
        const args = ["-m", "jobctrl.app.postgres_upgrade", "--sqlite", backup, "--workspace", workspace];
        const first = JSON.parse((await execFile(pythonExecutable, args, { env, cwd: repo, timeout: 60_000 })).stdout);
        const repeated = JSON.parse((await execFile(pythonExecutable, args, { env, cwd: repo, timeout: 60_000 })).stdout);
        if (first.receipt_sha256 !== repeated.receipt_sha256 || first.rows !== repeated.rows)
          throw new Error("Repeated import changed the source receipt or row count.");
        upgraded = true;
        await startServer();
        await startWorker();
        await waitForWorkerRegistration("migrated Python worker registration");
        return { first, repeated };
      },
      async upgradeSource({ whileWorkerSuspended } = {}) {
        if (!sourceRevision || upgraded || preflight)
          throw new Error("Only the fixed owned predecessor runtime can upgrade once.");
        const previous = worker.pid;
        if (whileWorkerSuspended) {
          worker.assertRunning();
          process.kill(previous, "SIGSTOP");
          try {
            await whileWorkerSuspended();
          } finally {
            worker.crash();
          }
        } else {
          for (const marker of [recoveryPaused, modelReceiptPaused, cohortPaused]) {
            try {
              if (JSON.parse(await readFile(marker, "utf8")).pid === previous) {
                worker.crash();
                break;
              }
            } catch (error) { if (error.code !== "ENOENT") throw error; }
          }
        }
        for (const service of [worker, server]) {
          await service.stop();
          services.splice(services.indexOf(service), 1);
        }
        // The real public predecessor CLI takes the consistent backup after its
        // HTTP/worker writers have stopped. No domain tables are seeded.
        const backup = path.join(directory, "pre-upgrade.db");
        await execFile(pythonExecutable, ["-m", "jobctrl", "--workspace", workspace, "backup", "--output", backup], { env, cwd: repo, timeout: 15_000 });
        const installed = process.env.JOBCTRL_E2E_INSTALLED === "1";
        if (installed) delete env.PYTHONPATH;
        else env.PYTHONPATH = process.env.JOBCTRL_E2E_SOURCE_PATH ?? path.join(repo, "workers/automation/src");
        recoveryDebuggerEnabled = false;
        const origin = (await execFile(pythonExecutable, ["-c", "import pathlib,jobctrl\nprint(pathlib.Path(jobctrl.__file__).resolve())"], { env, cwd: directory, timeout: 5_000 })).stdout.trim();
        if (installed ? !origin.startsWith(`${env.JOBCTRL_PAYLOAD_DIR}${path.sep}`)
          : origin !== path.join(env.PYTHONPATH, "jobctrl/__init__.py"))
          throw new Error("The upgraded application did not load its exact candidate source or installed payload.");
        await startServer();
        await startWorker();
        await waitForWorkerRegistration("upgraded Python worker registration");
        upgraded = true;
        return { previous, current: worker.pid, backup, candidateOrigin: origin, mode: installed ? "installed" : "source" };
      },
      async databaseSchemaFingerprint() {
        const inspected = await execFile(pythonExecutable, ["-c", `
import hashlib, json, os, pathlib, sys
import psycopg
root = pathlib.Path(sys.argv[1])
owner = json.loads((root / ".jobctrl-e2e-owned.json").read_text())
assert owner["workspace"] == str(root) and owner["token"] == os.environ["JOBCTRL_E2E_TOKEN"]
with psycopg.connect(os.environ["JOBCTRL_DATABASE_URL"], options="-c default_transaction_read_only=on") as conn:
    rows = conn.execute("SELECT 'table', tablename, tablename, NULL FROM pg_catalog.pg_tables WHERE schemaname='public' UNION ALL SELECT 'index', indexname, tablename, indexdef FROM pg_catalog.pg_indexes WHERE schemaname='public' ORDER BY 1,2").fetchall()

print(hashlib.sha256(json.dumps(rows, sort_keys=True, separators=(",", ":")).encode()).hexdigest())
`, workspace], { env, timeout: 5_000, maxBuffer: 10_000 });
        return inspected.stdout.trim();
      },
      async databaseSchemaInventory() {
        const inspected = await execFile(pythonExecutable, ["-c", `
import json, os, pathlib, sys
import psycopg
root = pathlib.Path(sys.argv[1])
owner = json.loads((root / ".jobctrl-e2e-owned.json").read_text())
assert owner["workspace"] == str(root) and owner["token"] == os.environ["JOBCTRL_E2E_TOKEN"]
with psycopg.connect(os.environ["JOBCTRL_DATABASE_URL"], options="-c default_transaction_read_only=on") as conn:
    rows = conn.execute("SELECT 'table', tablename, tablename, NULL FROM pg_catalog.pg_tables WHERE schemaname='public' UNION ALL SELECT 'index', indexname, tablename, indexdef FROM pg_catalog.pg_indexes WHERE schemaname='public' ORDER BY 1,2").fetchall()

print(json.dumps([dict(zip(("type", "name", "table", "sql"), row)) for row in rows], sort_keys=True))
`, workspace], { env, timeout: 5_000, maxBuffer: 200_000 });
        return JSON.parse(inspected.stdout);
      },
      async inspectPredecessorJobHistory(jobId) {
        if (!sourceRevision || upgraded || preflight)
          throw new Error("History inspection requires an owned predecessor workspace before upgrade.");
        const candidate = { ...env };
        if (process.env.JOBCTRL_E2E_INSTALLED === "1") delete candidate.PYTHONPATH;
        else candidate.PYTHONPATH = process.env.JOBCTRL_E2E_SOURCE_PATH ?? path.join(repo, "workers/automation/src");
        const inspected = await execFile(pythonExecutable, ["-c", `
import asyncio, json, os, sys
from pathlib import Path
from uuid import UUID
import httpx
from jobctrl.app.bootstrap import create_application
from jobctrl.app.http import create_http_app
root = Path(sys.argv[1])
owner = json.loads((root / '.jobctrl-e2e-owned.json').read_text())
assert owner['workspace'] == str(root) and owner['token'] == os.environ['JOBCTRL_E2E_TOKEN']
async def inspect():
    app = create_application(root, enabled_features=['jobs'], inspect_only=True)
    try:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=create_http_app(app)), base_url='http://127.0.0.1:8787') as client:
            response = await client.get(f'/v1/jobs/{UUID(sys.argv[2])}/snapshots')
            print(json.dumps(response.raise_for_status().json()))
    finally:
        app.close()
asyncio.run(inspect())
`, workspace, jobId], { env: candidate, cwd: directory, timeout: 10_000, maxBuffer: 1_000_000 });
        return JSON.parse(inspected.stdout);
      },
      async requirementsReconciliation(operationId) {
        const inspected = await execFile(pythonExecutable, ["-c", `
import json, os, pathlib, sys
import psycopg
from psycopg.rows import dict_row
root = pathlib.Path(sys.argv[1])
assert root.is_dir() and root.resolve() == root
marker = root / ".jobctrl-e2e-owned.json"
assert not marker.is_symlink()
owner = json.loads(marker.read_text())
assert owner["workspace"] == str(root) and owner["token"] == os.environ["JOBCTRL_E2E_TOKEN"]
operation_id = sys.argv[2]
assert 0 < len(operation_id) <= 240
with psycopg.connect(os.environ["JOBCTRL_DATABASE_URL"], options="-c default_transaction_read_only=on", row_factory=dict_row) as conn:
    row = conn.execute("SELECT operation_id,action_fingerprint,input_fingerprint,captured_catalog_revision,published_catalog_revision,decision_json,receipt_json,report_json FROM requirements_reconciliations WHERE operation_id=%s", (operation_id,)).fetchone()
    assert row is not None
    result = {key: row[key] for key in ("operation_id", "action_fingerprint", "input_fingerprint", "captured_catalog_revision", "published_catalog_revision")}
    result.update(selection=json.loads(row["decision_json"]), authority_receipt=json.loads(row["receipt_json"]), stored_report=json.loads(row["report_json"]))
print(json.dumps(result, sort_keys=True))
`, workspace, operationId], { env, timeout: 5_000, maxBuffer: 2_000_000 });
        return JSON.parse(inspected.stdout);
      },
      async failRendering() {
        await writeFile(renderFailure, "external browser process failure\n", {
          flag: "wx",
          mode: 0o600,
        });
      },
      async supplyPrintedPdf(bytes) {
        if (bytes === null) await rm(printResponse);
        else await writeFile(printResponse, bytes, { flag: "wx", mode: 0o600 });
      },
      async restoreRendering() {
        await rm(renderFailure);
      },
      async inspectLogicalBackup(archiveName, runId) {
        if (!createDatabase || !/^[a-z0-9-]+\.pgdump$/.test(archiveName))
          throw new Error("Inspect only an archive created by this owned application stack.");
        const archive = path.join(directory, archiveName);
        const archiveInfo = await lstat(archive);
        if (!archiveInfo.isFile() || archiveInfo.isSymbolicLink() || archiveInfo.mode & 0o077)
          throw new Error("The logical archive must be a private regular file from this journey.");
        const scratchUrl = await createDatabase();
        const scratchEnv = { ...env, JOBCTRL_DATABASE_URL: scratchUrl };
        await execFile(pgCommand("pg_restore"), ["--exit-on-error", "--single-transaction", "--no-owner", "--no-acl",
          "--dbname", scratchUrl, archive], { env: scratchEnv, timeout: 45_000 });
        const inspection = `import json, os, sys
import psycopg
with psycopg.connect(os.environ['JOBCTRL_DATABASE_URL']) as connection:
    row = connection.execute('SELECT a.status, w.status FROM app_action_runs a JOIN dbos.workflow_status w ON a.workflow_id=w.workflow_uuid WHERE a.run_id=%s', (sys.argv[1],)).fetchone()
    print(json.dumps(row))`;
        const readArchive = async () => JSON.parse((await execFile(pythonExecutable,
          ["-c", inspection, runId], { env: scratchEnv, timeout: 10_000 })).stdout);
        const archived = await readArchive();
        const clonePort = String(await port(root));
        async function trial(args) {
          try {
            await execFile(pythonExecutable, args, { env: scratchEnv, cwd: repo, timeout: 25_000 });
            return { exitCode: 0, stderr: "" };
          } catch (error) {
            if (!Number.isInteger(error.code)) throw error;
            return { exitCode: error.code, stderr: error.stderr };
          }
        }
        const cli = await trial(["-m", "jobctrl", "--workspace", workspace, "pipeline-status"]);
        const api = await trial(["-m", "jobctrl.app.server", "--workspace", workspace, "--port", clonePort]);
        const worker = await trial(["-m", "jobctrl.app.worker", "--workspace", workspace]);
        return { archived, afterTrial: await readArchive(), cli, api, worker };
      },
      async cli(args, { input, exchange } = {}) {
        try {
          const pending = execFile(
            sqlitePredecessor && !upgraded ? predecessorPython : pythonExecutable,
            ["-m", "jobctrl", "--workspace", workspace, ...args],
            {
              cwd: repo,
              env,
              timeout: 40_000,
              maxBuffer: 2_000_000,
            },
          );
          // This is real stdin to the public CLI subprocess. Never interpolate
          // synthetic secrets into argv, shell commands or captured logs.
          if (exchange) {
            const lines = createInterface({ input: pending.child.stdout });
            const replies = lines[Symbol.asyncIterator]();
            // The exchange can block on stdout while execFile enforces the process lifetime.
            pending.catch(() => {});
            try {
              await exchange(async (message, reply = true) => {
                pending.child.stdin.write(JSON.stringify(message) + "\n");
                if (!reply) return undefined;
                const line = await replies.next();
                if (line.done) throw new Error("The CLI closed before its stdio reply.");
                return JSON.parse(line.value);
              });
            } finally {
              lines.close();
              pending.child.stdin.end();
              await pending.catch(() => {});
            }
          } else {
            pending.child.stdin.end(input);
          }
          const result = await pending;
          return { ...result, exitCode: 0 };
        } catch (error) {
          if (Number.isInteger(error.code))
            return {
              stdout: error.stdout,
              stderr: error.stderr,
              exitCode: error.code,
            };
          throw error;
        }
      },
      async inspectPdf(bytes, { selectWithPdfKit = false, pasteFromPreview = false } = {}) {
        const pdf = path.join(directory, `export-${randomUUID()}.pdf`);
        await writeFile(pdf, bytes, { flag: "wx", mode: 0o600 });
        const inspected = await execFile(
          pythonExecutable,
          [
            "-c",
            "import json, sys\nfrom pypdf import PdfReader\nr = PdfReader(sys.argv[1])\nprint(json.dumps({'pages': len(r.pages), 'text': '\\n'.join(p.extract_text() or '' for p in r.pages)}))",
            pdf,
          ],
          { env, timeout: 10_000, maxBuffer: 2_000_000 },
        );
        const prefix = pdf.slice(0, -4);
        await execFile("pdftoppm", ["-png", "-scale-to", "1100", pdf, prefix], {
          timeout: 20_000,
          maxBuffer: 100_000,
        });
        const result = JSON.parse(inspected.stdout);
        const images = [];
        for (let page = 1; page <= result.pages; page += 1)
          images.push(
            await readFile(
              `${prefix}-${String(page).padStart(String(result.pages).length, "0")}.png`,
            ),
          );
        if (selectWithPdfKit && process.platform === "darwin") {
          const script = `import Foundation
import PDFKit
let document = PDFDocument(url: URL(fileURLWithPath: CommandLine.arguments[1]))!
for index in 0..<document.pageCount {
    let page = document.page(at: index)!
    print(page.selection(for: page.bounds(for: .cropBox))?.string ?? "")
}`;
          const selected = await execFile(
            "/usr/bin/swift",
            ["-module-cache-path", path.join(directory, "swift-cache"), "-e", script, pdf],
            { timeout: 30_000, maxBuffer: 2_000_000 },
          );
          result.pdfKitSelection = selected.stdout;
        }
        if (pasteFromPreview) {
          if (process.platform !== "darwin") throw new Error("The Preview clipboard journey requires macOS.");
          const selected = await execFile("/usr/bin/swift", [
            "-module-cache-path", path.join(directory, "swift-cache"),
            fileURLToPath(new URL("preview-clipboard.swift", import.meta.url)), pdf,
          ], { timeout: 60_000, maxBuffer: 2_000_000 });
          result.previewPaste = selected.stdout;
        }
        return { ...result, images };
      },
      async inspectDocx(bytes) {
        const file = path.join(directory, `export-${randomUUID()}.docx`);
        await writeFile(file, bytes, { flag: "wx", mode: 0o600 });
        const inspected = await execFile(pythonExecutable, ["-c", "import sys, zipfile, xml.etree.ElementTree as ET\nwith zipfile.ZipFile(sys.argv[1]) as archive:\n document = ET.fromstring(archive.read('word/document.xml'))\n print('\\n'.join(node.text or '' for node in document.iter('{http://schemas.openxmlformats.org/wordprocessingml/2006/main}t')))\n", file], { env, timeout: 10_000, maxBuffer: 2_000_000 });
        return inspected.stdout;
      },
      async linkedInReservationDeadline() {
        const inspected = await execFile(pythonExecutable, ["-c", `
import json, os, pathlib, sys
import psycopg
root = pathlib.Path(sys.argv[1])
owner = json.loads((root / ".jobctrl-e2e-owned.json").read_text())
assert owner["workspace"] == str(root) and owner["token"] == os.environ["JOBCTRL_E2E_TOKEN"]
with psycopg.connect(os.environ["JOBCTRL_DATABASE_URL"], options="-c default_transaction_read_only=on") as conn:
    deadline, = conn.execute("SELECT next_request_at FROM discovery_provider_cooldowns WHERE board='linkedin'").fetchone()
print(round(deadline * 1000))
`, workspace], { env, timeout: 5000 });
        return Number(inspected.stdout);
      },
      async chromeCaptureReceipts(runId) {
        const inspected = await execFile(pythonExecutable, ["-c", `
import json, os, pathlib, sys
import psycopg
root = pathlib.Path(sys.argv[1])
owner = json.loads((root / ".jobctrl-e2e-owned.json").read_text())
assert owner["workspace"] == str(root) and owner["token"] == os.environ["JOBCTRL_E2E_TOKEN"]
with psycopg.connect(os.environ["JOBCTRL_DATABASE_URL"], options="-c default_transaction_read_only=on") as conn:
    protocol, last_seen, reader = conn.execute(
        """SELECT e.version,e.last_seen,o.result_json::jsonb->>'protocol'
           FROM extension_installation e LEFT JOIN discovery_operations o
             ON o.operation_id='posting-capture:reader'
             AND (o.result_json::jsonb->>'lastSeen')::double precision=e.last_seen WHERE e.id=1""").fetchone()
    tasks = [{"taskId": ident, "state": state, "authorized": authorized, "outcome": outcome, "reason": reason,
              "diagnosticsInReceipt": in_receipt, **({"stage": stage} if stage else {}),
              **({"layout": layout} if layout is not None else {})}
             for ident, state, authorized, outcome, reason, stage, layout, in_receipt in conn.execute(
                 """SELECT b.task_id,b.state,d.operation_id IS NOT NULL,
                          b.result_json::jsonb->>'outcome',d.result_json::jsonb->>'reason',
                          d.result_json::jsonb->>'stage',d.result_json::jsonb->'layout',
                          COALESCE(b.result_json::jsonb ?| ARRAY['navigationAuthorized','reason','stage','layout'],false)
                    FROM extension_browser_tasks b LEFT JOIN discovery_operations d
                      ON d.operation_id='posting-capture:task:' || b.task_id
                    WHERE b.run_id=%s AND b.source_id='jobctrl:linkedin-posting-capture'
                    ORDER BY b.created_at""", (sys.argv[2],))]
    print(json.dumps({"protocol": protocol, "readerProtocol": reader, "lastSeen": last_seen, "tasks": tasks}))
`, workspace, runId], { env, timeout: 5000 });
        return JSON.parse(inspected.stdout);
      },
      async discoveryCheckpoint(runId) {
        // Read actual committed SDK checkpoints/receipts; never seed domain
        // state or infer an acknowledgement from the next outbound request.
        const inspected = await execFile(pythonExecutable, ["-c", `
import hashlib, json, os, pathlib, sys
import psycopg
root = pathlib.Path(sys.argv[1])
owner = json.loads((root / ".jobctrl-e2e-owned.json").read_text())
assert owner["workspace"] == str(root) and owner["token"] == os.environ["JOBCTRL_E2E_TOKEN"]
run_id = sys.argv[2]
adapters = []
with psycopg.connect(os.environ["JOBCTRL_DATABASE_URL"], options="-c default_transaction_read_only=on") as conn:
    for unit_id, raw in conn.execute("SELECT unit_id,state_json FROM discovery_provider_checkpoints WHERE run_id=%s ORDER BY unit_id", (run_id,)):
        checkpoint = json.loads(raw)
        for site, adapter in checkpoint["adapters"].items():
            keys = [row[0] for row in conn.execute("SELECT job_key FROM discovery_provider_keys WHERE run_id=%s AND unit_id=%s AND site=%s ORDER BY ordinal", (run_id, unit_id, site))]
            assert len(keys) == adapter["emitted_count"]
            adapters.append({"unitId": unit_id, "site": site, "state": adapter["state"], "emittedCount": adapter["emitted_count"], "completed": adapter["completed"], "requestFingerprint": checkpoint["request_fingerprint"], "acknowledgedKeys": keys})
    received = [{"unitId": unit_id, "site": site, "jobKey": job_key, "status": status} for unit_id, site, job_key, status in conn.execute("SELECT unit_id,site,job_key,status FROM discovery_postings WHERE run_id=%s ORDER BY received_order", (run_id,))]
    receipts = dict(conn.execute("SELECT outcome,COUNT(*) FROM discovery_intake_receipts WHERE run_id=%s GROUP BY outcome", (run_id,)))
    receipt_keys = []
    for unit_id, data in conn.execute("SELECT unit_id,data_json FROM discovery_intake_receipts WHERE run_id=%s ORDER BY created_at,receipt_key", (run_id,)):
        data = json.loads(data)
        receipt = {"unitId": unit_id, "site": data["sourceId"].removeprefix("jobstreaming:"), "jobKey": data["sourceNativeId"], "isNew": data["isNew"]}
        if (role := data.get("roleTargetMatch")) and (screen := data.get("titleScreen")):
            title = next(c["quote"] for c in screen["citations"] if c["source_id"].startswith("title:"))
            receipt["roleCheck"] = {"title": title, "verdict": role["verdict"], "receiptId": role["provenance"]["receipt_id"]}
        if decision := data.get("postingRuleDecision"):
            receipt["postingRuleDecision"] = {key: decision[key] for key in ("policyFingerprint", "excludedByRules", "unmetIncludes")}
        receipt_keys.append(receipt)
    saved = conn.execute("SELECT request_json FROM discovery_runs WHERE run_id=%s", (run_id,)).fetchone()
    frozen_request = json.loads(saved[0]) if saved else {}
    posting_rule_policy = frozen_request.get("settings", {}).get("postingRulePolicy")
    request = {
        "fingerprint": hashlib.sha256(json.dumps(frozen_request, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest(),
        "settings": {key: frozen_request.get("settings", {}).get(key) for key in ("resultsPerSite", "newJobLimit")},
        **({"sourceFetchPolicy": frozen_request["sourceFetchPolicy"]} if "sourceFetchPolicy" in frozen_request else {}),
        **({"postingRulePolicyFingerprint": hashlib.sha256(json.dumps(posting_rule_policy, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()} if posting_rule_policy is not None else {}),
    }
    units = []
    from jobstreaming import build_search_request
    for unit_id, status, data, result in conn.execute("SELECT unit_id,status,data_json,result_json FROM discovery_units WHERE run_id=%s ORDER BY unit_id", (run_id,)):
        data = json.loads(data)
        if "sites" not in data:
            continue
        sdk = build_search_request(site_name=data["sites"], search_term=data["query"], location=data["location"] or None,
            results_wanted=data["results_per_site"], hours_old=data["hours_old"], is_remote=data["remote_only"],
            country_indeed=data["country_indeed"], description_format="markdown", linkedin_fetch_description=data["linkedin_fetch_description"])
        units.append({"unitId": unit_id, "status": status, "resultsPerSite": data["results_per_site"], "sdkFingerprint": sdk.fingerprint(),
            "sdkResultsWanted": sdk.results_wanted, "sdkMaxPages": sdk.max_pages, "result": json.loads(result) if result else None})
print(json.dumps({"adapters": adapters, "received": received, "receipts": receipts, "receiptKeys": receipt_keys, "request": request, "units": units}))
`, workspace, runId], { env, timeout: 5000, maxBuffer: 4 * 1024 * 1024 });
        return JSON.parse(inspected.stdout);
      },
      async restartWorker(workerFeatures, afterExit) {
        const previous = worker;
        previous.crash();
        await previous.stop();
        services.splice(services.indexOf(previous), 1);
        await afterExit?.();
        const next = await startWorker(workerFeatures);
        if (next === previous.pid)
          throw new Error("Worker restart did not change process identity");
        await waitForWorkerRegistration("replacement Python worker registration");
        return { previous: previous.pid, current: next };
      },
      async file(relative) {
        const target = path.resolve(workspace, relative);
        if (!target.startsWith(`${workspace}${path.sep}`))
          throw new Error("Artifact escaped the owned workspace");
        if ((await realpath(target)) !== target)
          throw new Error("Artifact path follows a symlink");
        return readFile(target);
      },
      async close({ retainState = false } = {}) {
        const problems = [];
        // API and worker own separate process groups. Reap both before
        // checking external calls or releasing any shared workspace state.
        const stopped = await Promise.allSettled(services.map((service) => service.stop()));
        for (const result of stopped)
          if (result.status === "rejected") problems.push(result.reason);
        try {
          external.assertDrained();
        } catch (error) {
          problems.push(error);
        }
        await external.close();
        // Failed synthetic state stays local for diagnosis. It is explicitly
        // excluded from artifact upload, including its private native HOME.
        if (!retainState) {
          await removeAllocated(workspace, workspaceIdentity);
          if (replacementWorkspace) await removeAllocated(replacementWorkspace.path, replacementWorkspace.identity);
          await removeAllocated(home, homeIdentity);
        }
        if (problems.length)
          throw new AggregateError(problems, "E2E cleanup failed");
      },
    };
  } catch (error) {
    for (const service of services.reverse())
      await service.stop().catch(() => {});
    await external.close();
    throw error;
  }
}

export async function startRuntime({ databaseURL, ...options }) {
  if (!databaseURL)
    throw new Error("startRuntime requires its owned PostgreSQL database URL");
  return applicationStack(databaseURL, options);
}

export async function demoStack() {
  const started = performance.now();
  const root = await ownedRun();
  const directory = await mkdtemp(path.join(root, "demo-"));
  const home = path.join(directory, "home");
  const staticDir = path.join(directory, "web");
  await mkdir(home, { mode: 0o700 });
  const identity = await lstat(home, { bigint: true });
  const apiPort = await port(root);
  const env = {
    ...environment(home),
    VITE_JOBCTRL_APP_MODE: "demo",
    VITE_JOBCTRL_API_BASE_URL: "",
    VITE_GOOGLE_MAPS_API_KEY: "",
    VITE_JOBCTRL_HIDE_DEVTOOLS: "1",
    VITE_DEMO_API_PROXY_TARGET: `http://127.0.0.1:${apiPort}`,
    WRANGLER_SEND_METRICS: "false",
    CI: "1",
  };
  const services = [];
  async function stopAll() {
    const failures = [];
    for (const service of [...services].reverse()) {
      try {
        await service.stop();
      } catch (error) {
        failures.push(error);
      }
    }
    return failures;
  }
  try {
    const wrangler = path.join(
      repo,
      "apps/demo-edge/node_modules/wrangler/bin/wrangler.js",
    );
    const config = path.join(repo, "apps/demo-edge/wrangler.api.jsonc");
    const state = path.join(directory, "edge-state");
    const migration = await execFile(
      process.execPath,
      [
        wrangler,
        "d1",
        "migrations",
        "apply",
        "DEMO_TELEMETRY_DB",
        "--local",
        "--config",
        config,
        "--persist-to",
        state,
      ],
      {
        cwd: path.join(repo, "apps/demo-edge"),
        env,
        timeout: 45_000,
        maxBuffer: 1_000_000,
      },
    );
    await writeFile(
      path.join(directory, "migrations.log"),
      migration.stdout + migration.stderr,
      { mode: 0o600 },
    );
    const edge = await launch(
      "edge",
      process.execPath,
      [
        wrangler,
        "dev",
        "--config",
        config,
        "--local",
        "--ip",
        "127.0.0.1",
        "--port",
        String(apiPort),
        "--inspector-port",
        "0",
        "--persist-to",
        state,
      ],
      { directory, env, cwd: path.join(repo, "apps/demo-edge") },
    );
    services.push(edge);
    await waitFor(async () => {
      edge.assertRunning();
      return (
        await fetch(`http://127.0.0.1:${apiPort}/api/demo-consent`, {
          headers: {
            "Sec-Fetch-Site": "same-origin",
            "CF-Connecting-IP": "127.0.0.1",
          },
          signal: AbortSignal.timeout(2_000),
        })
      ).ok;
    }, "real local consent Worker");
    const vite = path.join(repo, "apps/web/node_modules/vite/bin/vite.js");
    const buildStarted = performance.now();
    const build = await execFile(
      process.execPath,
      [vite, "build", "--outDir", staticDir, "--emptyOutDir"],
      {
        cwd: path.join(repo, "apps/web"),
        env,
        timeout: 90_000,
        maxBuffer: 2_000_000,
      },
    );
    await writeFile(
      path.join(directory, "build.log"),
      build.stdout + build.stderr,
      { mode: 0o600 },
    );
    const buildMs = Math.round(performance.now() - buildStarted);
    const webPort = await port(root);
    const baseURL = `http://127.0.0.1:${webPort}`;
    const preview = await launch(
      "demo",
      process.execPath,
      [
        vite,
        "preview",
        "--host",
        "127.0.0.1",
        "--port",
        String(webPort),
        "--strictPort",
        "--outDir",
        staticDir,
      ],
      { directory, env, cwd: path.join(repo, "apps/web") },
    );
    services.push(preview);
    await waitFor(async () => {
      preview.assertRunning();
      return (await fetch(baseURL, { signal: AbortSignal.timeout(2_000) })).ok;
    }, "compiled local demo");
    return {
      baseURL,
      directory,
      buildMs,
      setupMs: Math.round(performance.now() - started),
      async close() {
        const failures = await stopAll();
        await removeAllocated(home, identity);
        if (failures.length)
          throw new AggregateError(failures, "Demo process cleanup failed");
      },
    };
  } catch (error) {
    const failures = await stopAll();
    if (failures.length)
      throw new AggregateError(
        [error, ...failures],
        "Demo startup and cleanup failed",
      );
    throw error;
  }
}
