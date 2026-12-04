import { getBrowserApi } from "./browser";
import type { CheckResult, LeverPage, Observation } from "./lever-controls";
import { API_ORIGIN_STORAGE_KEY, normalizeLoopbackBaseUrl, readReviewedForm } from "./local-api";

export interface ReviewedPacket {
  jobId: string; title: string; pageUrl: string; payloadSha256: string; approvalId: string;
  fields: ReviewedValue[]; answers: ReviewedValue[];
  resume: { revisionId: string; acceptanceId: string; pdf: { sha256: string; sizeBytes: number } };
}
interface ReviewedValue { id: string; label: string; value: string }
type Review = { tab: number; page: LeverPage; packet: ReviewedPacket };
const browser = getBrowserApi();
const job = document.querySelector<HTMLInputElement>("#lever-job")!;
const details = document.querySelector<HTMLElement>("#lever-details")!;
const packetSummary = document.querySelector<HTMLElement>("#lever-summary")!;
const field = document.querySelector<HTMLSelectElement>("#lever-control")!;
const answer = document.querySelector<HTMLSelectElement>("#lever-answer")!;
const answerLabel = document.querySelector<HTMLElement>("#lever-answer-label")!;
const check = document.querySelector<HTMLButtonElement>("#lever-check")!;
const inspect = document.querySelector<HTMLButtonElement>("#lever-inspect")!;
const observe = document.querySelector<HTMLButtonElement>("#lever-observe")!;
const previous = document.querySelector<HTMLButtonElement>("#lever-last")!;
const status = document.querySelector<HTMLOutputElement>("#lever-status")!;
const observationKey = "jobctrlLastLeverPageObservation";
let review: Review | undefined;
let generation = 0;

async function activeTab() {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) throw new Error("Open a supported Lever page first.");
  return tab.id;
}

async function pageRead<T extends object>(tab: number, message: object): Promise<T> {
  const result = await browser.tabs.sendMessage<T | { error: string }>(tab, message);
  if (!result || "error" in result) throw new Error(result?.error ?? "The Lever page is unavailable.");
  if (await activeTab() !== tab) throw new Error("The active tab changed. Inspect the form again.");
  return result;
}

function reset() {
  review = undefined;
  details.hidden = true;
  field.replaceChildren();
  answer.replaceChildren();
  packetSummary.textContent = "";
  status.textContent = "";
  generation++;
}
job.addEventListener("input", reset);

function action(button: HTMLButtonElement, run: (request: number) => Promise<void>) {
  button.addEventListener("click", async () => {
    const request = ++generation;
    status.textContent = "";
    button.disabled = true;
    try {
      await run(request);
    } catch (error) {
      if (request === generation) {
        reset();
        status.textContent = error instanceof Error ? error.message : "The inspection failed.";
      }
    } finally {
      button.disabled = false;
      selectionChanged(false);
    }
  });
}

function selectionChanged(clear: boolean) {
  const control = review?.page.controls[Number(field.value)];
  const needsAnswer = control?.kind === "answer";
  answerLabel.hidden = !needsAnswer;
  answer.hidden = !needsAnswer;
  check.disabled = !field.value || !control || control.kind === "unsupported" || (needsAnswer && !answer.value);
  if (clear) { generation++; status.textContent = ""; }
}
field.addEventListener("change", () => selectionChanged(true));
answer.addEventListener("change", () => selectionChanged(true));

async function packetFor(jobId: string, pageUrl: string) {
  const key = "jobctrlExtensionCapabilityToken";
  const token = (await browser.storage.local.get(key))[key];
  if (typeof token !== "string" || !token) throw new Error("Pair the extension with JobCtrl first.");
  const baseUrl = normalizeLoopbackBaseUrl((await browser.storage.local.get(API_ORIGIN_STORAGE_KEY))[API_ORIGIN_STORAGE_KEY]);
  return readReviewedForm(token, jobId, pageUrl, baseUrl);
}

action(inspect, async request => {
  details.hidden = true;
  review = undefined;
  const jobId = job.value.trim();
  if (!jobId) throw new Error("Enter the job ID from the selected JobCtrl job URL.");
  const tab = await activeTab();
  const page = await pageRead<LeverPage>(tab, { type: "jobctrl.lever.inspect" });
  const packet = await packetFor(jobId, page.pageUrl);
  if (request !== generation) return;
  review = { tab, page, packet };
  packetSummary.textContent = [packet.title, `Accepted resume revision ${packet.resume.revisionId}`,
    `Approval ${packet.approvalId}`].join(" · ");
  field.replaceChildren(new Option("Select a control", ""));
  page.controls.forEach((row, i) => {
    const option = new Option(`${row.label} (${row.type}${row.kind === "unsupported" ? ", manual only" : ""})`, String(i));
    option.disabled = row.kind === "unsupported";
    field.add(option);
  });
  answer.replaceChildren(new Option("Select an approved value", ""));
  [...packet.fields, ...packet.answers].forEach((value, i) => {
    answer.add(new Option(`${value.label} — ${value.value}`, String(i)));
  });
  details.hidden = false;
  status.textContent = `${page.controls.length} visible control(s) inspected. Select one to check.`;
});

action(check, async request => {
  const selected = review;
  if (!selected || !field.value || await activeTab() !== selected.tab) throw new Error("Inspect this form again.");
  const index = Number(field.value);
  const control = selected.page.controls[index];
  if (!control || control.kind === "unsupported") throw new Error("Select a supported control.");
  const value = [...selected.packet.fields, ...selected.packet.answers][Number(answer.value)];
  if (control.kind === "answer" && (!answer.value || !value)) throw new Error("Select the approved value to check.");
  const observed = await pageRead<Exclude<CheckResult, { error: string }>>(selected.tab, {
    type: "jobctrl.lever.check", snapshotId: selected.page.snapshotId, index, pdfSize: selected.packet.resume.pdf.sizeBytes,
  });
  const current = await packetFor(selected.packet.jobId, selected.page.pageUrl);
  if (current.approvalId !== selected.packet.approvalId || current.payloadSha256 !== selected.packet.payloadSha256)
    throw new Error("The approved packet changed. Inspect the form again.");
  // Recheck the page snapshot after waiting for the local authority.
  await pageRead(selected.tab, { type: "jobctrl.lever.validate", snapshotId: selected.page.snapshotId });
  if (request !== generation) return;
  const matches = observed.value === (control.kind === "pdf" ? current.resume.pdf.sha256 : value!.value);
  status.textContent = `${new Date().toLocaleTimeString()} · ${control.label}: ${matches ? "exact match" : "does not match"} with the ${control.kind === "pdf" ? "accepted PDF bytes" : "selected approved value"}. Final submission is manual.`;
});

action(observe, async request => {
  const tab = await activeTab();
  const observation = await pageRead<Observation>(tab, { type: "jobctrl.lever.observe" });
  if (request !== generation) return;
  await browser.storage.session.set({ [observationKey]: observation });
  if (request === generation) displayObservation(observation);
});
action(previous, async request => {
  const stored = (await browser.storage.session.get(observationKey))[observationKey] as Observation | undefined;
  if (request !== generation) return;
  if (stored) displayObservation(stored);
  else status.textContent = "No page observation saved in this browser session.";
});
function displayObservation(row: Observation) {
  status.textContent = `Page observation · ${row.observedAt} · ${row.pageUrl}\n${row.text}\nSubmission unverified.`;
}
