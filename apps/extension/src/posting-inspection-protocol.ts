import type { DescriptionExpansion, DescriptionStage, PostingCapturePageResponse, PostingCaptureResult } from "./posting-capture-protocol.js";
import type { RenderedPostingSample } from "./posting-inspection-evidence.js";

export const POSTING_INSPECTION_KEY = "jobctrlPostingInspection";
export const ARM_POSTING_INSPECTION = "jobctrl.armPostingInspection";
export const POSTING_INSPECTION_PAGE = "posting-inspection.html";
export const POSTING_READ_TIMEOUT_MS = 12_000;
export const POSTING_INSPECTION_ARM_MS = 10 * 60_000;

type ReaderResult = Exclude<PostingCapturePageResponse, { outcome: "captured" }> | { outcome: "captured" };

export type PostingInspectionEvidence = {
  version: 1;
  jobId: string;
  tabId: number | null;
  result: Exclude<PostingCaptureResult, { outcome: "captured" }> & { stage?: DescriptionStage } |
    {
      outcome: "captured";
      capturedUrl: string;
      descriptionSha256: string;
      descriptionLength: number;
      normalizedDescriptionSha256: string;
      descriptionWordCount: number;
      descriptionFirstWordsSha256: string;
      descriptionLastWordsSha256: string;
      postingTextSha256?: string;
      postingTextLength?: number;
      expansion?: DescriptionExpansion;
    };
  sample: (RenderedPostingSample & { reader: ReaderResult }) | null;
};

export type PostingInspectionState =
  | { status: "armed"; jobId: string; armId: string; expiresAt: number }
  | { status: "ready"; jobId: string; evidence: PostingInspectionEvidence };
