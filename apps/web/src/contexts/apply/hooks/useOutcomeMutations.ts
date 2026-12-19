import { compareOutcomeSuggestionDecision, type ApplicationOutcomeWriteResponse, type ManualApplicationOutcomeRequest, type OutcomeCorrectionRequest, type OutcomeCorrectionResponse, type OutcomeSuggestionDecisionRequest, type OutcomeSuggestionDecisionResponse } from "@jobctrl/contracts";
import { useMutation, useQueryClient, type UseMutationResult } from "@tanstack/react-query";

import { invalidateQueriesWithOptimisticOwnership } from "../../../shared/lib/createOptimisticMutation.js";
import { createUnconfirmedWriteError } from "../../../shared/lib/unconfirmed-write.js";
import { usePorts } from "../../../shared/providers/PortsProvider.js";
import { useTenantId } from "../../../shared/providers/TenantProvider.js";
import { analyticsKeys, outcomesKeys } from "../outcomes.js";
import { applyKeys } from "../queryKeys.js";

export interface ManualApplicationOutcomeVariables {
  readonly jobId: string;
  readonly body: ManualApplicationOutcomeRequest;
}
export interface OutcomeSuggestionDecisionVariables {
  readonly suggestionId: string;
  readonly jobId?: string;
  readonly expectedVersion: number;
  readonly body: OutcomeSuggestionDecisionRequest;
}

export function useRecordManualApplicationOutcomeMutation(): UseMutationResult<ApplicationOutcomeWriteResponse, Error, ManualApplicationOutcomeVariables> {
  const tenantId = useTenantId();
  const { http } = usePorts();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ jobId, body }) => {
      const path = `/v1/jobs/${encodeURIComponent(jobId)}/outcomes`;
      const response = await http.json<ApplicationOutcomeWriteResponse & { disposition: "applied" | "replayed" }>("POST", path, { body });
      const outcome = response?.outcome;
      const pin = body.submittedAttachment;
      const recorded = outcome?.submittedAttachment;
      const pinConfirmed = !pin || (recorded?.status === "known" &&
        recorded.resumeId === pin.resumeId && recorded.revisionId === pin.revisionId &&
        recorded.artifactId === pin.artifactId && recorded.sha256 === pin.sha256);
      if (response?.ok !== true || !pinConfirmed || !["applied", "replayed"].includes(response.disposition) || !outcome?.outcomeId ||
          outcome.jobKey !== jobId || outcome.kind !== body.kind || outcome.source !== "manual" ||
          outcome.note !== (body.note ?? null) || outcome.interviewPrepGeneration !== (body.interviewPrepGeneration ?? null) ||
          (body.occurredAt !== undefined && outcome.occurredAt !== body.occurredAt)) {
        throw createUnconfirmedWriteError("POST", path, new TypeError("The outcome response did not confirm the submitted facts"));
      }
      return response;
    },
    onSettled: (_data, _error, { jobId, body }) => {
      if (body.kind === "applied_confirmation") void client.invalidateQueries({ queryKey: applyKeys.application(tenantId, jobId) });
      void invalidateQueriesWithOptimisticOwnership(client, outcomesKeys.detail(tenantId, jobId));
      void invalidateQueriesWithOptimisticOwnership(client, outcomesKeys.list(tenantId));
      void invalidateQueriesWithOptimisticOwnership(client, analyticsKeys.all(tenantId));
    },
  });
}

export function useOutcomeSuggestionDecisionMutation(): UseMutationResult<OutcomeSuggestionDecisionResponse, Error, OutcomeSuggestionDecisionVariables> {
  const tenantId = useTenantId();
  const { http } = usePorts();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ suggestionId, jobId, expectedVersion, body }) => {
      const path = `/v1/outcomes/suggestions/${encodeURIComponent(suggestionId)}/decision`;
      const response = await http.json<OutcomeSuggestionDecisionResponse>("POST", path, { body: { ...body, expectedVersion } });
      let decisionMatches = false;
      try {
        decisionMatches = Boolean(response?.suggestion) &&
          compareOutcomeSuggestionDecision(body, response.suggestion, response.outcome, body.occurredAt !== undefined) === "replayed";
      } catch { /* A malformed acknowledgement cannot prove the write. */ }
      if (response?.ok !== true || !["applied", "replayed"].includes(response.disposition) ||
          !response.suggestion || response.suggestion.suggestionId !== suggestionId ||
          (jobId !== undefined && response.suggestion.jobKey !== jobId) ||
          !decisionMatches) {
        throw createUnconfirmedWriteError("POST", path, new TypeError("The suggestion response did not confirm the submitted decision"));
      }
      return response;
    },
    onSettled: (_data, _error, { jobId }) => {
      if (jobId) void invalidateQueriesWithOptimisticOwnership(client, outcomesKeys.detail(tenantId, jobId));
      void invalidateQueriesWithOptimisticOwnership(client, outcomesKeys.list(tenantId));
      void invalidateQueriesWithOptimisticOwnership(client, analyticsKeys.all(tenantId));
    },
  });
}

export function useCorrectApplicationOutcomeMutation() {
  const tenantId = useTenantId();
  const { http } = usePorts();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ databaseId, jobId, originalId, body }: {
      databaseId: string; jobId: string; originalId: string; body: OutcomeCorrectionRequest;
    }) => {
      const path = `/v1/jobs/${encodeURIComponent(jobId)}/outcomes/${encodeURIComponent(originalId)}/corrections`;
      const response = await http.json<OutcomeCorrectionResponse>("POST", path, { body, expectedDatabaseInstanceId: databaseId });
      const correction = response?.correction;
      const replacement = correction?.replacement;
      const replacementMatches = body.action === "void" ? replacement === null :
        Boolean(replacement?.outcomeId && replacement.jobKey === jobId && replacement.source === "manual" &&
          replacement.kind === body.replacement.kind && replacement.note === body.replacement.note &&
          replacement.occurredAt === body.replacement.occurredAt);
      if (response?.ok !== true || !["applied", "replayed"].includes(response.disposition) ||
          !correction?.correctionId || correction.jobId !== jobId || correction.originalOutcomeId !== originalId ||
          correction.requestId !== body.requestId || correction.priorCorrectionId !== body.expectedHeadId ||
          correction.action !== body.action || correction.reason !== body.reason || correction.recordedBy !== "user" ||
          !replacementMatches) {
        throw createUnconfirmedWriteError("POST", path, new TypeError("The response did not confirm the reviewed correction"));
      }
      return response;
    },
    onSettled: (_data, _error, { jobId }) => {
      void invalidateQueriesWithOptimisticOwnership(client, outcomesKeys.detail(tenantId, jobId));
      void invalidateQueriesWithOptimisticOwnership(client, outcomesKeys.list(tenantId));
      void invalidateQueriesWithOptimisticOwnership(client, analyticsKeys.all(tenantId));
      void invalidateQueriesWithOptimisticOwnership(client, applyKeys.all(tenantId));
    },
  });
}
