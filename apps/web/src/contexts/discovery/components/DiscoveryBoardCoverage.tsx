import { boardLabel } from "../boards.js";
import type { DiscoverySearchController } from "../hooks/useDiscoverySearchController.js";

const reasons: Readonly<Record<string, string>> = {
  source_exhausted: "Provider confirmed exhaustion",
  budget_exhaustion: "New-job limit reached",
  page_limit: "SDK page limit reached",
  result_limit: "SDK result limit reached",
  provider_limit: "Provider limit reached",
  unknown: "Provider stopped without confirming exhaustion",
  unsupported_remote_search: "Board does not support these search preferences",
  discovery_provider_incomplete: "Provider stopped before completing the search",
  discovery_provider_authentication_configuration: "Board authentication unavailable",
  discovery_provider_rate_limited: "Board rate-limited the search",
  rate_limited: "Board rate-limited the search",
  waiting_for_source: "Waiting for the board at last update",
  waiting_for_query_turn: "Waiting for another query at last update",
  page_received: "Page received",
  running: "In progress at last update",
  completed: "Finished without a recorded provider stop reason",
  failed: "Search unit failed",
  cancelled: "Search unit cancelled",
  unattributed: "Board outcome unavailable for shared search unit",
};

function formatOutcomes(counts: Record<string, number>) {
  return Object.entries(counts).map(([code, count]) =>
    `${reasons[code] ?? code} (${count} ${count === 1 ? "search unit" : "search units"})`).join(" · ");
}

function timestamp(value: string) {
  return <time dateTime={value}>{new Date(value).toLocaleString()}</time>;
}

export function DiscoveryBoardCoverage({ run }: { run: DiscoverySearchController["history"][number] }) {
  if (!run.boardCoverage?.length) return null;
  return <section aria-label="Board coverage">
    <p>Run started {timestamp(run.createdAt)} · Last recorded update {timestamp(run.updatedAt)}
      {run.newJobLimit !== undefined ? ` · New-job limit ${run.newJobLimit}` : ""}</p>
    <ul>{run.boardCoverage.map(({ sourceId, sourceStateAtStart, lastUnitUpdatedAt, outcomes, additionalProviderStops, postings, rateLimitCount }) => {
      const recorded = formatOutcomes(outcomes);
      return <li key={sourceId}><strong>{boardLabel(sourceId.replace(/^jobstreaming:/, ""))}</strong>
        <p>{recorded || "No search unit recorded"}{!recorded && sourceStateAtStart ? ` · Board was ${sourceStateAtStart} at run start` : ""}</p>
        {additionalProviderStops ? <p>Listing stage · {formatOutcomes(additionalProviderStops)}</p> : null}
        {lastUnitUpdatedAt ? <p>Last board update {timestamp(lastUnitUpdatedAt)}</p> : null}
        {postings ? <p>{postings.received} received{postings.saved !== undefined ? ` · ${postings.saved} newly saved` : ""} · {postings.duplicate} already saved · {postings.excluded} excluded
          {postings.pending ? ` · ${postings.pending} pending` : ""}{postings.beyond_limit ? ` · ${postings.beyond_limit} beyond the limit` : ""}
          {postings.operator_deleted ? ` · ${postings.operator_deleted} deleted` : ""}</p> : null}
        {rateLimitCount > 0 ? <p>{rateLimitCount} recorded rate-limit {rateLimitCount === 1 ? "event" : "events"}</p> : null}
      </li>;
    })}</ul>
  </section>;
}
