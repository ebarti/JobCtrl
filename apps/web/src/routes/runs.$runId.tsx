import { createFileRoute } from "@tanstack/react-router";

import { ActionRunDetail, ensureActionRun } from "../contexts/runs/index.js";
import { PreparationRunDetail } from "../contexts/pipeline/index.js";

export const Route = createFileRoute("/runs/$runId")({
  loader: ({ context, params }) => ensureActionRun(context, params.runId),
  component: RunRoute,
});

function RunRoute() {
  const { runId } = Route.useParams();
  return <ActionRunDetail runId={runId} renderFeatureDetail={(run) => {
    const search = run.action === "discovery.search";
    if ((!search && !run.action.startsWith("preparation.")) || run.action === "preparation.reassess_fit" ||
        ["pending", "queued", "start_failed"].includes(run.status)) return null;
    return <PreparationRunDetail runId={runId} showStop={false} optional={search} />;
  }} />;
}
