export const POSTING_CAPTURE_MESSAGE = "jobctrl.linkedin.capturePosting";
export const POSTING_CAPTURE_TEXT_LIMIT = 32_000;

export type PostingCaptureResult =
  | { outcome: "captured"; capturedUrl: string; description: string; postingText?: string }
  | { outcome: "rate_limited" }
  | { outcome: "unavailable" };

export type PostingCapturePageResponse = PostingCaptureResult | { outcome: "loading" };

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
