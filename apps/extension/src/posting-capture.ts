import type { BrowserApi, BrowserStorageArea } from "./browser";
import {
  API_ORIGIN_STORAGE_KEY, authenticateExtension, authorizePostingDispatch, claimPostingCapture, completePostingCapture,
  LocalApiError, normalizeLoopbackBaseUrl,
  type PostingCaptureTask,
} from "./local-api";
import { isDescriptionStage, linkedinPosting, POSTING_CAPTURE_MESSAGE, POSTING_CAPTURE_TEXT_LIMIT,
  type DescriptionStage, type PostingCaptureResult, type PostingReadDelay } from "./posting-capture-protocol";

const CAPTURE_ALARM = "jobctrlLinkedInPostingCapture";
const INSTALLATION_KEY = "jobctrlPostingCaptureInstallationId";
const DATABASE_PIN_KEY = "jobctrlPostingCaptureDatabaseInstanceId";
const WORK_KEY = "jobctrlPendingPostingCapture";
const READ_TIMEOUT_MS = 12_000;
const UNAVAILABLE = { outcome: "unavailable" } as const;

type CaptureWork = {
  task: PostingCaptureTask;
  databaseInstanceId: string;
  installationId: string;
  stagingKey: string;
  reportDiagnostics?: boolean;
} & (
  | { phase: "opening" }
  | { phase: "reading"; tabId: number; readUntil: number }
  | { phase: "reporting"; tabId: number | null; result: PostingCaptureResult; stage?: DescriptionStage }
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
    let work = await readWork();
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
      work = {
        task, databaseInstanceId, installationId, reportDiagnostics,
        stagingKey: crypto.randomUUID(), phase: "opening",
      };
      await store(work);
    }

    const { task: { taskId, leaseId, expiresAt, url: taskUrl }, installationId, databaseInstanceId } = work;
    const lease = { installationId, taskId, leaseId };
    const leaseDeadline = Date.parse(expiresAt);
    const posting = linkedinPosting(taskUrl);
    const authorized = Boolean(token) && databasePin === work.databaseInstanceId && Date.now() < leaseDeadline;
    if (work.phase === "opening" && work.task.mode === "existing_page") {
      const result = authorized && posting ? await readExistingPosting(browser, posting.jobId) : UNAVAILABLE;
      work = { ...work, phase: "reporting", tabId: null, result };
      await store(work);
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
        await store(work);
      } else {
        work = { ...work, phase: "reading", tabId, readUntil: Math.min(Date.now() + READ_TIMEOUT_MS, leaseDeadline) };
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
        if (!started) {
          work = { ...work, phase: "reporting",
            result: dispatchGranted ? { outcome: "unavailable", reason: "navigation_not_started" } : UNAVAILABLE };
          await store(work);
        }
      }
    }

    if (work.phase === "reading") {
      const read: PostingCaptureResult & { stage?: DescriptionStage } = authorized && posting && Date.now() < leaseDeadline
        ? await readOwnedPosting(browser, work.tabId, posting.jobId, work.readUntil)
        : UNAVAILABLE;
      // Older workers can resume the same reporting record with its original receipt.
      const { stage, ...result } = read;
      work = { ...work, phase: "reporting", result, ...(stage ? { stage } : {}) };
      await store(work);
    }

    if (work.tabId !== null) await closeOwnedTab(browser, work.tabId);
    if (token && authorized) {
      const result = work.result.outcome === "unavailable" && !work.reportDiagnostics ? UNAVAILABLE : work.result;
      const completion = { ...lease, ...result };
      for (let attempt = 0; attempt < 2; attempt++) {
        if (Date.now() >= leaseDeadline) break;
        try {
          await completePostingCapture(token, databaseInstanceId, completion, baseUrl, work.stage);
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

async function readOwnedPosting(
  browser: BrowserApi,
  tabId: number,
  jobId: string,
  deadline: number,
): Promise<PostingCaptureResult & { stage?: DescriptionStage }> {
  let delay: PostingReadDelay | undefined;
  do {
    const response = await browser.tabs.sendMessage<unknown>(
      tabId, { type: POSTING_CAPTURE_MESSAGE, jobId }, { frameId: 0 },
    ).catch(() => undefined);
    if (response && typeof response === "object" && "outcome" in response) {
      if (response.outcome === "rate_limited") return { outcome: "rate_limited" };
      if (response.outcome === "unavailable") return { outcome: "unavailable", reason: "reader_unavailable" };
      if (response.outcome === "loading") {
        const reason = "reason" in response ? response.reason : undefined;
        delay = reason === "modal_open" ? { reason } : { reason: "description_not_ready",
          ...(reason === "description_not_ready" && "stage" in response && isDescriptionStage(response.stage) ? { stage: response.stage } : {}) };
      }
      if (response.outcome === "captured") {
        const posting = "capturedUrl" in response ? linkedinPosting(response.capturedUrl) : null;
        const description = "description" in response ? response.description : null;
        if (posting?.jobId !== jobId || typeof description !== "string" ||
            !description.trim() || description.length > POSTING_CAPTURE_TEXT_LIMIT) {
          return { outcome: "unavailable", reason: "reader_unavailable" };
        }
        const postingText = "postingText" in response ? response.postingText : undefined;
        const suffix = `\n\n${description}`;
        const validPostingText = typeof postingText === "string" &&
          postingText.length <= POSTING_CAPTURE_TEXT_LIMIT && postingText.endsWith(suffix) &&
          postingText.slice(0, -suffix.length).trim();
        return {
          outcome: "captured", capturedUrl: posting.url, description,
          ...(validPostingText ? { postingText } : {}),
        };
      }
    }
    if (Date.now() >= deadline) break;
    await new Promise((resolve) => setTimeout(resolve, 300));
  } while (Date.now() < deadline);
  return { outcome: "unavailable", ...(delay ?? { reason: "no_content_script_reply" }) };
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
