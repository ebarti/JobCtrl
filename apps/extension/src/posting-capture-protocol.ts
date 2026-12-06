export const POSTING_CAPTURE_MESSAGE = "jobctrl.linkedin.capturePosting";
export const POSTING_CAPTURE_TEXT_LIMIT = 32_000;
export const POSTING_CAPTURE_DIAGNOSTIC_PROTOCOL = "posting-capture-v3";

export type PostingReadDelay =
  | ({ reason: "description_not_ready" } & DescriptionDiagnostic)
  | { reason: "modal_open"; stage?: never };
type PostingUnavailableReason = PostingReadDelay["reason"] | "no_content_script_reply" | "reader_unavailable" | "navigation_not_started";
const DESCRIPTION_STAGES = ["section_missing", "sections_conflict", "boundary_unrecognized", "content_excluded", "visible_prose_missing"] as const;
export type DescriptionStage = typeof DESCRIPTION_STAGES[number];
export type DescriptionDiagnostic = { stage?: DescriptionStage; layout?: string };

export function isDescriptionStage(value: unknown): value is DescriptionStage {
  return DESCRIPTION_STAGES.some(stage => stage === value);
}

export type PostingCaptureResult =
  | { outcome: "captured"; capturedUrl: string; description: string; postingText?: string }
  | { outcome: "rate_limited" }
  | { outcome: "unavailable"; reason?: PostingUnavailableReason };

export type DescriptionExpansion = {
  mode: "text_revealed" | "clip_removed";
  beforeLength: number;
  afterLength: number;
  beforeHeight: number;
  afterHeight: number;
  clicks: 1;
};

export type PostingCapturePageResponse = PostingCaptureResult | ({ outcome: "loading" } & PostingReadDelay);

export function linkedinPosting(value: unknown): { jobId: string; url: string } | null {
  if (typeof value !== "string" || value.length > 4096 || /[\\\r\n\t]/.test(value)) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || !/^(?:www\.|[a-z]{2}\.)?linkedin\.com$/.test(url.host) ||
        url.username || url.password) return null;
    const match = /^\/jobs\/view\/(?:[A-Za-z0-9_-]+-)?([0-9]{1,30})\/?$/.exec(url.pathname);
    const jobId = match?.[1];
    return jobId ? { jobId, url: `${url.origin}${url.pathname}` } : null;
  } catch {
    return null;
  }
}
