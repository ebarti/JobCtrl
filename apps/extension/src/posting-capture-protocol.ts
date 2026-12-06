export const POSTING_CAPTURE_MESSAGE = "jobctrl.linkedin.capturePosting";
export const POSTING_CAPTURE_TEXT_LIMIT = 32_000;
export const POSTING_CAPTURE_DIAGNOSTIC_PROTOCOL = "posting-capture-v3";

type PostingReadDelay = "description_not_ready" | "modal_open";
type PostingUnavailableReason = PostingReadDelay | "no_content_script_reply" | "reader_unavailable" | "navigation_not_started";

export type PostingCaptureResult =
  | { outcome: "captured"; capturedUrl: string; description: string; postingText?: string }
  | { outcome: "rate_limited" }
  | { outcome: "unavailable"; reason?: PostingUnavailableReason };

export type PostingCapturePageResponse = PostingCaptureResult | { outcome: "loading"; reason: PostingReadDelay };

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
