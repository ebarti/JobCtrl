import type { BrowserApi, BrowserStorageArea } from "./browser";
import {
  API_ORIGIN_STORAGE_KEY, authenticateExtension, authorizePostingDispatch, claimPostingCapture, completePostingCapture,
  LocalApiError, normalizeLoopbackBaseUrl,
  type PostingCaptureTask,
} from "./local-api";
import { isDescriptionStage, linkedinPosting, POSTING_CAPTURE_MESSAGE, POSTING_CAPTURE_TEXT_LIMIT,
  type DescriptionDiagnostic, type DescriptionExpansion, type PostingCaptureResult, type PostingReadDelay } from "./posting-capture-protocol";
import { isPostingLayoutDiagnostic } from "./posting-layout-diagnostic";

import {
  ARM_POSTING_INSPECTION, POSTING_INSPECTION_ARM_MS, POSTING_INSPECTION_KEY, POSTING_INSPECTION_PAGE, POSTING_READ_TIMEOUT_MS,
  type PostingInspectionEvidence, type PostingInspectionState,
} from "./posting-inspection-protocol";
import type { RenderedPostingSample } from "./posting-inspection-evidence";

const CAPTURE_ALARM = "jobctrlLinkedInPostingCapture";
const INSTALLATION_KEY = "jobctrlPostingCaptureInstallationId";
const DATABASE_PIN_KEY = "jobctrlPostingCaptureDatabaseInstanceId";
const WORK_KEY = "jobctrlPendingPostingCapture";
const UNAVAILABLE = { outcome: "unavailable" } as const;

type CaptureWork = {
  task: PostingCaptureTask;
  databaseInstanceId: string;
  installationId: string;
  stagingKey: string;
  reportDiagnostics?: boolean;
  inspectionArmId?: string;
} & (
  | { phase: "opening" }
  | { phase: "reading"; tabId: number; readUntil: number; expandDescription?: boolean }
  | ({ phase: "reporting"; tabId: number | null; result: PostingCaptureResult } & DescriptionDiagnostic)
);

export function registerPostingCapture(browser: BrowserApi, tokenKey: string): (token: string, baseUrl?: string) => Promise<void> {
  let tickQueued = false;
  let queue = Promise.resolve();
  const local = browser.storage.local;
  const session = browser.storage.session;

  function enqueue(operation: () => Promise<void>): Promise<void> {
    const next = queue.then(operation);
    queue = next.catch(() => undefined);
    return next;
  }

  const startPolling = () => {
    void (async () => {
      if ((await local.get(tokenKey))[tokenKey] && !await browser.alarms.get(CAPTURE_ALARM)) {
        await browser.alarms.create(CAPTURE_ALARM, { periodInMinutes: 0.5 });
      }
    })().catch(() => undefined);
  };
  browser.runtime.onInstalled.addListener(startPolling);
  browser.runtime.onStartup.addListener(startPolling);
  browser.alarms.onAlarm.addListener(({ name }) => {
    if (name !== CAPTURE_ALARM || tickQueued) return;
    tickQueued = true;
    // Keep ownership and any prepared response in session storage. The next
    // alarm can continue after an API outage or worker eviction.
    void enqueue(tick).catch(() => undefined).finally(() => { tickQueued = false; });
  });
  browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || typeof message !== "object" || !("type" in message) || message.type !== ARM_POSTING_INSPECTION ||
        !("jobId" in message) || typeof message.jobId !== "string" || !/^[0-9]{1,30}$/.test(message.jobId) ||
        sender.url?.split("#", 1)[0] !== browser.runtime.getURL(POSTING_INSPECTION_PAGE)) return;
    const jobId = message.jobId;
    void enqueue(async () => {
      const arm: PostingInspectionState = {
        status: "armed", jobId, armId: crypto.randomUUID(), expiresAt: Date.now() + POSTING_INSPECTION_ARM_MS,
      };
      await session.set({ [POSTING_INSPECTION_KEY]: arm });
    }).then(() => sendResponse({ ok: true }), () => sendResponse({ ok: false }));
    return true;
  });
  startPolling();
  return (token, baseUrl) => enqueue(async () => {
    const origin = normalizeLoopbackBaseUrl(baseUrl);
    await authenticateExtension(token, { baseUrl: origin });
    const work = await readWork();
    if (work) {
      const tabId = work.phase === "opening" ? await findStagingTab(stagingUrl(work)) : work.tabId;
      if (tabId !== null && tabId !== undefined) await closeOwnedTab(browser, tabId);
      await session.remove(WORK_KEY);
    }
    // Both values change together after cleanup. An alarm cannot carry an old
    // lease across pairing, even when the new token text matches the old token.
    await local.set({ [tokenKey]: token, [API_ORIGIN_STORAGE_KEY]: origin, [DATABASE_PIN_KEY]: null });
    startPolling();
    void enqueue(tick).catch(() => undefined);
  });

  async function tick(): Promise<void> {
    const saved = await local.get([tokenKey, API_ORIGIN_STORAGE_KEY, DATABASE_PIN_KEY]);
    const baseUrl = normalizeLoopbackBaseUrl(saved[API_ORIGIN_STORAGE_KEY]);
    const token = typeof saved[tokenKey] === "string" ? saved[tokenKey].trim() : "";
    let databasePin = typeof saved[DATABASE_PIN_KEY] === "string" ? saved[DATABASE_PIN_KEY] : undefined;
    const pending = await session.get([WORK_KEY, POSTING_INSPECTION_KEY]);
    const inspection = pending[POSTING_INSPECTION_KEY] as PostingInspectionState | undefined;
    let work = pending[WORK_KEY] as CaptureWork | undefined;
    const freshClaim = !work;
    if (!work) {
      if (!token) return;
      const installationId = await getInstallationId(local);
      const { databaseInstanceId, task, reportDiagnostics } = await claimPostingCapture(token, installationId, databasePin, baseUrl);
      if (databasePin !== undefined && databaseInstanceId !== databasePin) return;
      if (databasePin === undefined) {
        await local.set({ [DATABASE_PIN_KEY]: databaseInstanceId });
        databasePin = databaseInstanceId;
      }
      if (!task) return;
      const inspectionArmId = task.mode !== "existing_page" && inspection?.status === "armed" &&
        inspection.jobId === linkedinPosting(task.url)?.jobId && Date.now() < inspection.expiresAt ? inspection.armId : undefined;
      work = {
        task, databaseInstanceId, installationId, reportDiagnostics,
        ...(inspectionArmId ? { inspectionArmId } : {}),
        stagingKey: crypto.randomUUID(), phase: "opening",
      };
      await store(work);
    }

    const { task: { taskId, leaseId, expiresAt, url: taskUrl }, installationId, databaseInstanceId } = work;
    const lease = { installationId, taskId, leaseId };
    const leaseDeadline = Date.parse(expiresAt);
    const posting = linkedinPosting(taskUrl);
    const authorized = Boolean(token) && databasePin === work.databaseInstanceId && Date.now() < leaseDeadline;
    const wasReporting = work.phase === "reporting";
    const inspect = !wasReporting && inspection?.status === "armed" &&
      work.inspectionArmId === inspection.armId && inspection.jobId === posting?.jobId;
    let sample: PostingInspectionEvidence["sample"] = null;
    let expansion: DescriptionExpansion | undefined;
    if (work.phase === "opening" && work.task.mode === "existing_page") {
      const result = authorized && posting ? await readExistingPosting(browser, posting.jobId) : UNAVAILABLE;
      work = { ...work, phase: "reporting", tabId: null, result };
    }
    if (work.phase === "opening") {
      const url = stagingUrl(work);
      // The staging URL identifies a tab created just before worker eviction.
      // Claiming or reopening a posting is unnecessary when that tab exists.
      let tabId = freshClaim && authorized && posting
        ? (await browser.tabs.create({ url, active: false }).catch(() => null))?.id
        : undefined;
      tabId ??= await findStagingTab(url);
      if (!posting || !authorized || tabId === undefined || Date.now() >= leaseDeadline) {
        work = { ...work, phase: "reporting", tabId: tabId ?? null, result: UNAVAILABLE };
      } else {
        work = { ...work, phase: "reading", tabId, readUntil: Math.min(Date.now() + POSTING_READ_TIMEOUT_MS, leaseDeadline) };
        // Chrome tab IDs stay unique for this browser session. Persist the ID
        // before navigating, so a resumed read never issues a second navigation.
        await store(work);
        let started = false;
        let dispatchGranted = false;
        try {
          const dispatchDeadline = await authorizePostingDispatch(token, databaseInstanceId, lease, baseUrl);
          dispatchGranted = true;
          if (Date.now() < Math.min(dispatchDeadline, leaseDeadline)) {
            await browser.tabs.update(tabId, { url: posting.url });
            started = true;
          }
        } catch { /* Report the staging lease as unavailable on refusal or uncertainty. */ }
        if (started) {
          work = { ...work, expandDescription: true };
          await store(work);
        } else {
          work = { ...work, phase: "reporting",
            result: dispatchGranted ? { outcome: "unavailable", reason: "navigation_not_started" } : UNAVAILABLE };
        }
      }
    }

    if (work.phase === "reading") {
      const read: OwnedPostingRead = authorized && posting && Date.now() < leaseDeadline
        ? await readOwnedPosting(browser, work.tabId, posting.jobId, work.readUntil, inspect ? {} : undefined, work.expandDescription)
        : UNAVAILABLE;
      // Older workers can resume the same reporting record with its original receipt.
      const { stage, layout, sample: renderedSample, expansion: descriptionExpansion, ...result } = read;
      sample = renderedSample ?? null;
      expansion = descriptionExpansion;
      work = { ...work, phase: "reporting", result, ...(stage ? { stage } : {}), ...(layout ? { layout } : {}) };
    }

    if (inspect && posting) {
      const evidence = await inspectionEvidence(posting.jobId, work.tabId, {
        ...work.result, ...(work.stage ? { stage: work.stage } : {}), ...(work.layout ? { layout: work.layout } : {}),
        ...(expansion ? { expansion } : {}), sample,
      });
      const ready: PostingInspectionState = { status: "ready", jobId: posting.jobId, evidence };
      // Persist the paired evidence with the reporting record before tab cleanup.
      await session.set({ [WORK_KEY]: work, [POSTING_INSPECTION_KEY]: ready });
    } else if (!wasReporting) await store(work);

    if (work.tabId !== null) await closeOwnedTab(browser, work.tabId);
    if (token && authorized) {
      const result = work.result.outcome === "unavailable" && !work.reportDiagnostics ? UNAVAILABLE : work.result;
      const completion = { ...lease, ...result };
      for (let attempt = 0; attempt < 2; attempt++) {
        if (Date.now() >= leaseDeadline) break;
        try {
          await completePostingCapture(token, databaseInstanceId, completion, baseUrl, work);
          break;
        } catch (error) {
          if (error instanceof LocalApiError && [400, 401, 403, 404, 409, 410, 422].includes(error.status ?? 0)) break;
          if (attempt > 0) throw error;
          await new Promise((resolve) => setTimeout(resolve, 350));
        }
      }
    }
    await session.remove(WORK_KEY);
  }

  async function readWork(): Promise<CaptureWork | undefined> {
    return (await session.get(WORK_KEY))[WORK_KEY] as CaptureWork | undefined;
  }

  async function store(work: CaptureWork): Promise<void> {
    await session.set({ [WORK_KEY]: work });
  }

  function stagingUrl(work: CaptureWork): string {
    return browser.runtime.getURL(`posting-capture.html#${work.stagingKey}`);
  }

  async function findStagingTab(url: string): Promise<number | undefined> {
    return (await browser.tabs.query({})).find((tab) => tab.url === url || tab.pendingUrl === url)?.id;
  }
}

async function getInstallationId(storage: BrowserStorageArea): Promise<string> {
  const saved = (await storage.get(INSTALLATION_KEY))[INSTALLATION_KEY];
  if (typeof saved === "string" && saved) return saved;
  const id = crypto.randomUUID();
  await storage.set({ [INSTALLATION_KEY]: id });
  return id;
}

type OwnedPostingRead = PostingCaptureResult & DescriptionDiagnostic & {
  sample?: PostingInspectionEvidence["sample"];
  expansion?: DescriptionExpansion;
};
type InspectionOptions = { onMatched?: () => void };

export async function inspectExistingPosting(
  browser: BrowserApi, tabId: number, jobId: string, waitForTargetUntil: number, onMatched: () => void, expandDescription: boolean,
): Promise<PostingInspectionEvidence> {
  const read = await readOwnedPosting(browser, tabId, jobId, waitForTargetUntil, { onMatched }, expandDescription);
  return inspectionEvidence(jobId, tabId, read);
}

async function inspectionEvidence(jobId: string, tabId: number | null, read: OwnedPostingRead): Promise<PostingInspectionEvidence> {
  const result = read.outcome === "captured"
    ? await capturedEvidence(read)
    : read.outcome === "unavailable"
      ? { outcome: read.outcome, ...(read.reason ? { reason: read.reason } : {}), ...(read.stage ? { stage: read.stage } : {}),
        ...(read.layout ? { layout: read.layout } : {}) }
      : { outcome: read.outcome };
  return { version: 1, jobId, tabId, result, sample: read.sample ?? null };
}

async function capturedEvidence(read: Extract<OwnedPostingRead, { outcome: "captured" }>) {
  const words = read.description.trim().split(/\s+/);
  const [descriptionSha256, normalizedDescriptionSha256, descriptionFirstWordsSha256, descriptionLastWordsSha256, postingTextSha256] =
    await Promise.all([
      sha256(read.description),
      sha256(words.join(" ")),
      sha256(words.slice(0, 12).join(" ")),
      sha256(words.slice(-12).join(" ")),
      read.postingText ? sha256(read.postingText) : undefined,
    ]);
  return {
    outcome: read.outcome, capturedUrl: read.capturedUrl, descriptionSha256,
    descriptionLength: read.description.length, normalizedDescriptionSha256,
    descriptionWordCount: words.length, descriptionFirstWordsSha256, descriptionLastWordsSha256,
    ...(read.postingText && postingTextSha256 ? { postingTextSha256, postingTextLength: read.postingText.length } : {}),
    ...(read.expansion ? { expansion: read.expansion } : {}),
  };
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

async function readOwnedPosting(
  browser: BrowserApi,
  tabId: number,
  jobId: string,
  deadline: number,
  inspection?: InspectionOptions,
  expandDescription = false,
): Promise<OwnedPostingRead> {
  let delay: PostingReadDelay | undefined;
  let sample: PostingInspectionEvidence["sample"] = null;
  let waiting = inspection?.onMatched !== undefined;
  do {
    const reply = browser.tabs.sendMessage<unknown>(
      tabId, {
        type: POSTING_CAPTURE_MESSAGE, jobId, ...(inspection ? { inspect: true } : {}),
        ...(expandDescription && Date.now() < deadline ? { expandDescriptionUntil: deadline } : {}),
      }, { frameId: 0 },
    ).catch(() => undefined);
    const response = inspection ? await boundedReply(reply, deadline) : await reply;
    if (response && typeof response === "object" && "outcome" in response) {
      const rendered = inspection && "sample" in response ? response.sample as RenderedPostingSample | undefined : undefined;
      if (waiting && rendered) {
        waiting = false;
        deadline = Date.now() + POSTING_READ_TIMEOUT_MS;
        inspection?.onMatched?.();
      }
      if (!waiting && response.outcome === "rate_limited") {
        return { outcome: "rate_limited", ...(rendered ? { sample: { ...rendered, reader: { outcome: "rate_limited" } } } : {}) };
      }
      if (!waiting && response.outcome === "unavailable") {
        const reason = "reader_unavailable" as const;
        return { outcome: "unavailable", reason,
          ...(rendered ? { sample: { ...rendered, reader: { outcome: "unavailable" } } } : {}) };
      }
      if (!waiting && response.outcome === "loading") {
        const reason = "reason" in response ? response.reason : undefined;
        const stage = reason === "description_not_ready" && "stage" in response && isDescriptionStage(response.stage) ? response.stage : undefined;
        const layout = stage === "boundary_unrecognized" && "layout" in response && isPostingLayoutDiagnostic(response.layout) ? response.layout : undefined;
        delay = reason === "modal_open" ? { reason } : { reason: "description_not_ready",
          ...(stage ? { stage } : {}), ...(layout ? { layout } : {}) };
        sample = rendered ? { ...rendered, reader: { outcome: "loading", ...delay } } : null;
      }
      if (!waiting && response.outcome === "captured") {
        const observed = rendered ? { sample: { ...rendered, reader: { outcome: "captured" as const } } } : {};
        const posting = "capturedUrl" in response ? linkedinPosting(response.capturedUrl) : null;
        const description = "description" in response ? response.description : null;
        if (posting?.jobId !== jobId || typeof description !== "string" ||
            !description.trim() || description.length > POSTING_CAPTURE_TEXT_LIMIT) {
          return { outcome: "unavailable", reason: "reader_unavailable", ...observed };
        }
        const postingText = "postingText" in response ? response.postingText : undefined;
        const suffix = `\n\n${description}`;
        const validPostingText = typeof postingText === "string" &&
          postingText.length <= POSTING_CAPTURE_TEXT_LIMIT && postingText.endsWith(suffix) &&
          postingText.slice(0, -suffix.length).trim();
        const expansion = inspection && "expansion" in response ? checkedExpansion(response.expansion, description.length) : undefined;
        return {
          outcome: "captured", capturedUrl: posting.url, description,
          ...(validPostingText ? { postingText } : {}), ...observed,
          ...(expansion ? { expansion } : {}),
        };
      }
    }
    if (Date.now() >= deadline) break;
    await new Promise((resolve) => setTimeout(resolve, 300));
  } while (Date.now() < deadline);
  return { outcome: "unavailable", ...(delay ?? { reason: "no_content_script_reply" }), ...(sample ? { sample } : {}) };
}

function checkedExpansion(value: unknown, length: number): DescriptionExpansion | undefined {
  if (!value || typeof value !== "object") return undefined;
  const { mode, beforeLength, afterLength, beforeHeight, afterHeight, clicks } = value as Record<string, unknown>;
  if ((mode !== "text_revealed" && mode !== "clip_removed") || clicks !== 1 || afterLength !== length ||
      typeof beforeLength !== "number" || !Number.isInteger(beforeLength) || beforeLength <= 0 ||
      typeof beforeHeight !== "number" || !Number.isFinite(beforeHeight) || beforeHeight <= 0 ||
      typeof afterHeight !== "number" || !Number.isFinite(afterHeight) || afterHeight <= 0) return undefined;
  if (mode === "text_revealed" && beforeLength >= length) return undefined;
  if (mode === "clip_removed" && (beforeLength > length || afterHeight <= beforeHeight + 1)) return undefined;
  return { mode, beforeLength, afterLength, beforeHeight, afterHeight, clicks };
}

async function boundedReply(reply: Promise<unknown>, deadline: number): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      reply,
      new Promise(resolve => { timer = setTimeout(resolve, Math.max(0, deadline - Date.now())); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function readExistingPosting(browser: BrowserApi, jobId: string): Promise<PostingCaptureResult> {
  const tabs = (await browser.tabs.query({})).filter(tab => tab.status === "complete" && !tab.pendingUrl &&
    typeof tab.id === "number" && (tab.url === undefined || linkedinPosting(tab.url)?.jobId === jobId));
  for (const tab of tabs) {
    // Existing pages are read once through the installed content script. No
    // dispatch, page focus, reload, tab close, or source request belongs here.
    const result = await readOwnedPosting(browser, tab.id!, jobId, Date.now());
    if (result.outcome === "captured") return result;
  }
  return UNAVAILABLE;
}

async function closeOwnedTab(browser: BrowserApi, tabId: number): Promise<void> {
  try {
    await browser.tabs.remove(tabId);
  } catch (error) {
    if ((await browser.tabs.query({})).some((tab) => tab.id === tabId)) throw error;
  }
}
