import type { ReviewedPacket } from "./lever-review";
import { FormSnapshotSchema, FormMappingResponseSchema, type FormSnapshot, type FormMappingResponse } from "@jobctrl/contracts";
import {
  ExtensionCaptureIngestSchema,
  type ExtensionAutofillProfileResponse,
  type ExtensionCaptureIngestRequest,
  type ExtensionCaptureIngestResponse,
} from "@jobctrl/contracts";

import { isDescriptionStage, POSTING_CAPTURE_DIAGNOSTIC_PROTOCOL, type DescriptionDiagnostic, type PostingCaptureResult } from "./posting-capture-protocol";
import { isPostingLayoutDiagnostic } from "./posting-layout-diagnostic";

export const DEFAULT_API_ORIGIN = "http://127.0.0.1:8766";
export const API_ORIGIN_STORAGE_KEY = "jobctrlExtensionApiOrigin";

const DEFAULT_TIMEOUT_MS = 120_000;

export class LocalApiError extends Error {
  readonly status: number | null;

  constructor(message: string, status: number | null = null) {
    super(message);
    this.name = "LocalApiError";
    this.status = status;
  }
}

export class ExtensionCaptureSupersededError extends LocalApiError {
  constructor() {
    super("A superseded capture remains saved locally.", 409);
    this.name = "ExtensionCaptureSupersededError";
  }
}

export interface LocalApiOptions {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

const POSTING_CAPTURE_API_TIMEOUT_MS = 5_000;
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export interface PostingCaptureTask {
  taskId: string;
  leaseId: string;
  url: string;
  expiresAt: string;
  mode?: "existing_page";
}

export interface PostingCaptureClaim {
  databaseInstanceId: string;
  task: PostingCaptureTask | null;
  reportDiagnostics: boolean;
}

type PostingCaptureLease = { installationId: string; taskId: string; leaseId: string };

export async function claimPostingCapture(
  token: string,
  installationId: string,
  expectedDatabaseInstanceId?: string,
  baseUrl?: string,
): Promise<PostingCaptureClaim> {
  const body = await postPostingCapture("claim", token, { installationId }, expectedDatabaseInstanceId, baseUrl);
  if (typeof body.databaseInstanceId !== "string" || !/^[a-f0-9]{64}$/.test(body.databaseInstanceId) ||
      !(body.task === null || isPostingCaptureTask(body.task))) {
    throw new LocalApiError("Local JobCtrl API returned an invalid posting capture lease.");
  }
  return {
    databaseInstanceId: body.databaseInstanceId, task: body.task,
    reportDiagnostics: body.protocol === POSTING_CAPTURE_DIAGNOSTIC_PROTOCOL,
  };
}

export async function authorizePostingDispatch(
  token: string,
  databaseInstanceId: string,
  lease: PostingCaptureLease,
  baseUrl?: string,
): Promise<number> {
  const body = await postPostingCapture("dispatch", token, lease, databaseInstanceId, baseUrl);
  const deadline = typeof body.dispatchExpiresAt === "string" ? Date.parse(body.dispatchExpiresAt) : NaN;
  if (body.authorized !== true || !Number.isFinite(deadline)) {
    throw new LocalApiError("Local JobCtrl API did not authorize posting navigation.");
  }
  return deadline;
}

export async function completePostingCapture(
  token: string,
  databaseInstanceId: string,
  completion: PostingCaptureResult & PostingCaptureLease,
  baseUrl?: string,
  diagnostic?: DescriptionDiagnostic,
): Promise<void> {
  if (completion.outcome === "unavailable") {
    const { reason, ...receipt } = completion;
    const query = reason ? new URLSearchParams({ reason }) : new URLSearchParams();
    if (reason === "description_not_ready" && isDescriptionStage(diagnostic?.stage)) {
      query.set("stage", diagnostic.stage);
      if (diagnostic.stage === "boundary_unrecognized" && isPostingLayoutDiagnostic(diagnostic.layout)) {
        query.set("layout", diagnostic.layout);
      }
    }
    await postPostingCapture("complete", token, receipt, databaseInstanceId, baseUrl,
      query.size ? `?${query}` : "");
  } else {
    await postPostingCapture("complete", token, completion, databaseInstanceId, baseUrl);
  }
}

function isPostingCaptureTask(value: unknown): value is PostingCaptureTask {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const task = value as Record<string, unknown>;
  return typeof task.taskId === "string" && UUID.test(task.taskId) &&
    typeof task.leaseId === "string" && UUID.test(task.leaseId) &&
    typeof task.url === "string" && typeof task.expiresAt === "string" && Number.isFinite(Date.parse(task.expiresAt)) &&
    (task.mode === undefined || task.mode === "existing_page");
}

async function postPostingCapture(
  action: "claim" | "dispatch" | "complete",
  token: string,
  payload: object,
  databaseInstanceId?: string,
  baseUrl?: string,
  completionQuery = "",
): Promise<Record<string, unknown>> {
  const query = action === "claim" ? `?existingPage=1&protocol=${POSTING_CAPTURE_DIAGNOSTIC_PROTOCOL}` : completionQuery;
  const result = await fetchJsonBodyWithTimeout(fetch, `${normalizeLoopbackBaseUrl(baseUrl)}/v1/extension/posting-capture/${action}${query}`, {
    method: "POST",
    credentials: "omit",
    redirect: "error",
    headers: {
      authorization: `Bearer ${requireBearerToken(token)}`,
      "content-type": "application/json",
      ...(databaseInstanceId ? { "expected-database-instance-id": databaseInstanceId } : {}),
    },
    body: JSON.stringify(payload),
  }, POSTING_CAPTURE_API_TIMEOUT_MS);
  if (!result || typeof result !== "object" || Array.isArray(result) || !("ok" in result) || result.ok !== true) {
    throw new LocalApiError("Local JobCtrl API did not acknowledge posting capture.");
  }
  return result as Record<string, unknown>;
}

export async function checkLocalApiReady(options: LocalApiOptions = {}): Promise<boolean> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const baseUrl = normalizeLoopbackBaseUrl(options.baseUrl);
  try {
    const health = await fetchJsonBodyWithTimeout(
      fetchImpl,
      `${baseUrl}/v1/health`,
      { method: "GET" },
      options.timeoutMs ?? 5_000,
    );
    return Boolean(health && typeof health === "object" && "ok" in health && health.ok === true
      && "application" in health && health.application === "jobctrl-python");
  } catch {
    return false;
  }
}

export async function postExtensionCapture(
  token: string,
  capture: ExtensionCaptureIngestRequest,
  options: LocalApiOptions = {},
): Promise<ExtensionCaptureIngestResponse> {
  const parsed = ExtensionCaptureIngestSchema.parse(capture);
  if (!parsed.captureId) {
    throw new LocalApiError("Capture requires a stable ID before sending.");
  }
  const bearer = token.trim();
  if (!bearer) {
    throw new LocalApiError("Missing extension capability token.");
  }
  const fetchImpl = options.fetchImpl ?? fetch;
  const baseUrl = normalizeLoopbackBaseUrl(options.baseUrl);
  const body = await fetchJsonBodyWithTimeout(
    fetchImpl,
    `${baseUrl}/v1/extension/captures`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${bearer}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(parsed),
    },
    options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  );
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(parsed.captureId));
  const expectedItemId = `extension:${Array.from(new Uint8Array(digest).slice(0, 16), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
  if (!isCaptureAcknowledgement(body, expectedItemId, parsed)) {
    throw new LocalApiError("Local JobCtrl API did not acknowledge this capture.");
  }
  return body;
}

function isCaptureAcknowledgement(
  value: unknown,
  expectedItemId: string,
  capture: ExtensionCaptureIngestRequest,
): value is ExtensionCaptureIngestResponse {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const result = value as Record<string, unknown>;
  if (result.ok !== true || result.itemId !== expectedItemId || !(typeof result.jobKey === "string" || result.jobKey === null)) return false;
  if (result.status === "dismissed") {
    return result.jobKey === null && (typeof result.dismissedAt === "string" || result.dismissedAt === null) && typeof result.message === "string";
  }
  // The documented completed-import response is untagged. Any other status
  // must not be mistaken for an import just because import fields are present.
  if (result.status !== undefined) return false;
  const provenance = result.provenance;
  if (!provenance || typeof provenance !== "object" || Array.isArray(provenance)) return false;
  const source = provenance as Record<string, unknown>;
  return typeof result.importedAt === "string" && result.importedAt.length > 0 &&
    source.sourceKind === "user_mediated_capture" && source.originatingUrl === capture.originatingUrl &&
    source.captureMode === capture.captureMode && source.futureManualActionRequired === capture.futureManualActionRequired;
}

async function fetchJsonBodyWithTimeout(
  fetchImpl: typeof fetch,
  input: RequestInfo | URL,
  init: RequestInit,
  timeoutMs: number,
): Promise<unknown> {
  const controller = new AbortController();
  const timeoutError = new LocalApiError(`Local JobCtrl API request timed out after ${timeoutMs}ms.`);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(timeoutError);
      controller.abort();
    }, timeoutMs);
  });
  const request = (async () => {
    const response = await fetchImpl(input, { ...init, credentials: "omit", redirect: "error", signal: controller.signal });
    if (controller.signal.aborted) {
      void response.body?.cancel().catch(() => undefined);
      throw timeoutError;
    }
    if (!response.ok) {
      if (response.status === 409) {
        let body: unknown;
        try { body = await response.json(); } catch { /* Preserve the generic conflict. */ }
        const error = body && typeof body === "object" && !Array.isArray(body) && "error" in body
          ? body.error : undefined;
        const code = error && typeof error === "object" && "code" in error ? error.code : error;
        if (code === "extension_capture_superseded") {
          throw new ExtensionCaptureSupersededError();
        }
      }
      throw new LocalApiError(`Local JobCtrl API rejected request: ${response.status}.`, response.status);
    }
    try {
      return await response.json() as unknown;
    } catch {
      throw new LocalApiError("Local JobCtrl API returned invalid JSON.");
    }
  })();
  try {
    // Abort stops a real fetch; the race also bounds callers if a body reader
    // or injected fetch implementation does not promptly honor the signal.
    return await Promise.race([request, deadline]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function getExtensionAutofillProfile(
  token: string,
  options: LocalApiOptions = {},
): Promise<ExtensionAutofillProfileResponse> {
  const bearer = token.trim();
  if (!bearer) {
    throw new LocalApiError("Missing extension capability token.");
  }
  const fetchImpl = options.fetchImpl ?? fetch;
  const baseUrl = normalizeLoopbackBaseUrl(options.baseUrl);
  const response = await fetchWithTimeout(
    fetchImpl,
    `${baseUrl}/v1/extension/autofill/profile`,
    {
      method: "GET",
      headers: {
        authorization: `Bearer ${bearer}`,
      },
    },
    options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  );
  if (!response.ok) {
    throw new LocalApiError(`Local JobCtrl API rejected autofill profile: ${response.status}.`, response.status);
  }
  return (await response.json()) as ExtensionAutofillProfileResponse;
}

export async function getExtensionFormMapping(token:string,snapshot:FormSnapshot,options:LocalApiOptions={}):Promise<FormMappingResponse>{
  const response=await fetchWithTimeout(options.fetchImpl??fetch,`${normalizeLoopbackBaseUrl(options.baseUrl)}/v1/extension/autofill/mapping`,{method:"POST",headers:{authorization:`Bearer ${requireBearerToken(token)}`,"content-type":"application/json"},body:JSON.stringify(FormSnapshotSchema.parse(snapshot))},options.timeoutMs??DEFAULT_TIMEOUT_MS);
  if(!response.ok)throw new LocalApiError(`Form mapping unavailable: ${response.status}.`,response.status);
  return FormMappingResponseSchema.parse(await response.json());
}

export async function authenticateExtension(token: string, options: LocalApiOptions = {}): Promise<void> {
  const result = await fetchJsonBodyWithTimeout(options.fetchImpl ?? fetch,
    `${normalizeLoopbackBaseUrl(options.baseUrl)}/v1/extension/auth/status`,
    { method: "GET", headers: { Authorization: `Bearer ${requireBearerToken(token)}` } },
    options.timeoutMs ?? 5_000);
  if (!result || typeof result !== "object" || !("authenticated" in result) || result.authenticated !== true) {
    throw new LocalApiError("JobCtrl could not verify this pairing token.");
  }
}

export function normalizeLoopbackBaseUrl(baseUrl: unknown = DEFAULT_API_ORIGIN): string {
  if (typeof baseUrl === "string" && /^http:\/\/(?:127\.0\.0\.1|localhost)(?::[0-9]{1,5})?\/?$/.test(baseUrl)) {
    try {
      const url = new URL(baseUrl);
      if (url.port !== "0") return url.origin;
    } catch { /* Invalid port. */ }
  }
  throw new LocalApiError("Enter an HTTP loopback API address using 127.0.0.1 or localhost.");
}

function requireBearerToken(token: string): string {
  const bearer = token.trim();
  if (!bearer) {
    throw new LocalApiError("Missing extension capability token.");
  }
  return bearer;
}

async function fetchWithTimeout(
  fetchImpl: typeof fetch,
  input: RequestInfo | URL,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(input, { ...init, credentials: "omit", redirect: "error", signal: controller.signal });
  } catch (error) {
    if (controller.signal.aborted) {
      throw new LocalApiError(`Local JobCtrl API request timed out after ${timeoutMs}ms.`);
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

export async function readReviewedForm(token: string, jobId: string, pageUrl: string, baseUrl?: string): Promise<ReviewedPacket> {
  const response = await fetchJsonBodyWithTimeout(fetch, `${normalizeLoopbackBaseUrl(baseUrl)}/v1/extension/reviewed-form`, {
    method: "POST", cache: "no-store", redirect: "error", credentials: "omit",
    headers: { authorization: `Bearer ${requireBearerToken(token)}`, "content-type": "application/json" },
    body: JSON.stringify({ jobId, pageUrl }),
  }, 8_000);
  const packet = response as ReviewedPacket | null;
  if (!packet || packet.jobId !== jobId || packet.pageUrl !== pageUrl || !packet.approvalId || !packet.payloadSha256 ||
      !packet.resume?.acceptanceId || !packet.resume.pdf?.sha256 || !Array.isArray(packet.fields) || !Array.isArray(packet.answers))
    throw new Error("The approved packet could not be verified.");
  return packet;
}
