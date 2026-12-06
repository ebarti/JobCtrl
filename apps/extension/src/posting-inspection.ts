import { getBrowserApi } from "./browser";
import { inspectExistingPosting } from "./posting-capture";
import {
  ARM_POSTING_INSPECTION, POSTING_INSPECTION_KEY,
  type PostingInspectionEvidence, type PostingInspectionState,
} from "./posting-inspection-protocol";

const TARGET_WAIT_MS = 90_000;
const STATUS_INTERVAL_MS = 400;
const browser = getBrowserApi();
const start = document.querySelector<HTMLButtonElement>("#start")!;
const expand = document.querySelector<HTMLButtonElement>("#expand")!;
const status = document.querySelector<HTMLParagraphElement>("#status")!;
const result = document.querySelector<HTMLElement>("#result")!;
const field = document.querySelector<HTMLTextAreaElement>("#evidence")!;
const download = document.querySelector<HTMLAnchorElement>("#download")!;
let evidenceUrl: string | undefined;

void open().catch(showError);

async function open(): Promise<void> {
  const target = /^#(?:([0-9]{1,10})\/)?([0-9]{1,30})$/.exec(location.hash);
  const [, tabId, jobId] = target ?? [];
  if (!jobId) {
    showStatus("error", "Open this page with #tabId/postingId to watch an existing tab, or #postingId to arm the next owned capture.");
    return;
  }
  if (tabId !== undefined) {
    start.textContent = "Watch selected tab";
    start.hidden = false;
    expand.hidden = false;
    showStatus("idle", `Inspect Chrome tab ${tabId} for posting ${jobId}.`);
    const watch = (allowExpansion: boolean) => {
      start.hidden = true;
      expand.hidden = true;
      showStatus("waiting", "Waiting for the selected tab to show the expected posting.");
      void inspectExistingPosting(browser, Number(tabId), jobId, Date.now() + TARGET_WAIT_MS, () => {
        showStatus("reading", "Reading the selected posting.");
      }, allowExpansion).then(showEvidence, showError);
    };
    start.addEventListener("click", () => watch(false), { once: true });
    expand.addEventListener("click", () => watch(true), { once: true });
    return;
  }

  start.textContent = "Arm next capture";
  start.addEventListener("click", () => {
    start.disabled = true;
    void arm(jobId).catch(showError);
  });
  await showArm(jobId);
}

async function arm(jobId: string): Promise<void> {
  const response = await browser.runtime.sendMessage<{ ok: boolean }>({ type: ARM_POSTING_INSPECTION, jobId });
  if (!response.ok) throw new Error("Unable to arm inspection");
  result.hidden = true;
  field.value = "";
  clearEvidenceUrl();
  await showArm(jobId);
}

async function showArm(jobId: string): Promise<void> {
  const state = (await browser.storage.session.get(POSTING_INSPECTION_KEY))[POSTING_INSPECTION_KEY] as PostingInspectionState | undefined;
  if (state?.jobId === jobId && state.status === "armed" && Date.now() < state.expiresAt) {
    start.hidden = true;
    showStatus("waiting", `Armed for the next owned capture of posting ${jobId}.`);
    window.setTimeout(() => { void showArm(jobId).catch(showError); }, STATUS_INTERVAL_MS);
    return;
  }
  start.disabled = false;
  start.hidden = false;
  if (state?.jobId === jobId && state.status === "ready") {
    showEvidence(state.evidence);
    return;
  }
  showStatus("idle", `Arm a one-time inspection for posting ${jobId}.`);
}

function showEvidence(evidence: PostingInspectionEvidence): void {
  clearEvidenceUrl();
  const json = JSON.stringify(evidence, null, 2);
  field.value = json;
  evidenceUrl = URL.createObjectURL(new Blob([json], { type: "application/json" }));
  download.href = evidenceUrl;
  download.download = `jobctrl-posting-${evidence.jobId}-evidence.json`;
  result.hidden = false;
  const { outcome } = evidence.result;
  const reason = evidence.result.outcome === "unavailable" ? evidence.result.stage ?? evidence.result.reason : undefined;
  showStatus("ready", `Result: ${outcome}${reason ? ` (${reason})` : ""}.`);
}

function showStatus(state: string, message: string): void {
  document.title = `JobCtrl posting inspection — ${state}`;
  status.textContent = message;
}

function showError(): void {
  start.disabled = false;
  showStatus("error", "Chrome could not complete the posting inspection.");
}

function clearEvidenceUrl(): void {
  if (evidenceUrl) URL.revokeObjectURL(evidenceUrl);
  evidenceUrl = undefined;
}
