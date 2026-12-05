import type { DiscoverySearchFeedbackRenderer, DiscoverySearchController } from "../../contexts/discovery/index.js";
import { useSearchPreparationProgress } from "../../contexts/pipeline/index.js";
import { useMountedFeatures } from "../../contexts/runtime/index.js";

function SearchFeedbackComposition({ controller, render }: { controller: DiscoverySearchController; render: Parameters<DiscoverySearchFeedbackRenderer>[1] }) {
  const features = useMountedFeatures();
  const active = Boolean(controller.action && ["pending", "queued", "running"].includes(controller.action.status));
  const enabled = features.has("preparation") && controller.assessmentAvailable !== false;
  const progress = useSearchPreparationProgress({ runId: controller.action?.runId ?? null,
    databaseInstanceId: controller.workspace?.databaseInstanceId, enabled, active });
  return render({ checkingCurrent: progress.checkingCurrent, currentPreparation: progress.data?.currentPreparation, resumeProgress: progress.data?.resumeProgress, phase: progress.isError ? null : progress.data?.phase ?? null, assessedJobs: progress.data?.assessedJobs ?? null,
    failedJobs: progress.data?.failedJobs ?? null, totalJobs: progress.data?.totalJobs ?? null,
    readyResumes: progress.data?.readyResumes ?? null, joined: progress.data?.joined ?? 0,
    reused: progress.data?.reused ?? 0, belowCutoff: progress.data?.belowCutoff ?? 0,
    skippedJobs: progress.data?.skippedJobs ?? null, skipped: progress.data?.skipped ?? [], checkpoint: progress.isError ? null : progress.data?.checkpoint ?? null,
    postingRetryAt: progress.isError ? null : progress.data?.postingRetryAt ?? null,
    failures: progress.data?.failures ?? [], unavailable: enabled && Boolean(progress.error) });
}

/** Shell composition joins exact public run identities without cross-feature private imports. */
export const renderSearchFeedback: DiscoverySearchFeedbackRenderer = (controller, render) => <SearchFeedbackComposition controller={controller} render={render} />;
