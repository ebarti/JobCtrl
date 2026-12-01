import { useForm } from "@tanstack/react-form";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useState } from "react";
import { z } from "zod";

import { formatDateTime } from "../../../shared/lib/formatters.js";
import { createUnconfirmedWriteError, isUnconfirmedWrite } from "../../../shared/lib/unconfirmed-write.js";
import { useRetryableAction } from "../../../shared/lib/useRetryableAction.js";
import { requestWorkspace } from "../../../shared/lib/useSessionRequestIdentity.js";
import { usePorts } from "../../../shared/providers/PortsProvider.js";
import { useTenantId } from "../../../shared/providers/TenantProvider.js";
import { Button } from "../../../shared/ui/button.js";
import { Input } from "../../../shared/ui/input.js";
import { actionReceiptSchema } from "../contracts.js";
import { outcomesKeys } from "../outcomes.js";
import { useApplicationActionRun } from "../readQueries.js";

const action = "applications.recruiting_mail_scan";
const submissionPath = `/v1/actions/${action}`;
const scanInput = z.object({
  mailboxEmail: z.email().max(254),
  recipientEmail: z.union([z.literal(""), z.email().max(254)]),
  startDate: z.iso.date(),
  endDate: z.iso.date(),
}).refine(({ startDate, endDate }) => {
  const duration = Date.parse(endDate) - Date.parse(startDate);
  return duration >= 0 && duration < 45 * 86_400_000;
}, { message: "Choose up to 45 inclusive dates in UTC." });
const reviewSchema = z.object({
  ok: z.literal(true),
  jobId: z.string(),
  latestScanRunId: z.string().nullable(),
  hasMore: z.boolean(),
  unavailableEvidenceCount: z.number().int().nonnegative(),
  messages: z.array(z.object({
    threadKey: z.string(), evidenceId: z.string(), suggestionId: z.string(),
    receivedAt: z.string(), subject: z.string().max(160), excerpt: z.string().min(1).max(360),
    excerptTruncated: z.boolean(), kind: z.string(),
    reviewStatus: z.enum(["pending", "accepted", "corrected", "ignored"]),
    linkReceiptId: z.string(), outcomeReceiptId: z.string(),
  })).max(20),
});
const scanResult = z.object({
  jobId: z.string(),
  startDate: z.iso.date(), endDate: z.iso.date(),
  coverage: z.enum(["scanned", "page_limited", "partial", "unavailable"]),
  suggestionsCreatedCount: z.number().int().nonnegative(),
  unlinkedCandidateCount: z.number().int().nonnegative(),
  failureCode: z.string().optional(),
});
const activeStatuses = ["pending", "queued", "running"];
const scanInputs = { mailboxEmail: "", recipientEmail: "", startDate: "", endDate: "" };
type ScanRequest = { requestId: string; databaseInstanceId: string; fields: z.infer<typeof scanInput> & { jobId: string } };
const failureMessages: Record<string, string> = {
  gmail_mailbox_mismatch: "The connected Gmail mailbox differs from the account you entered.",
  gmail_auth_required: "Authorize or reconnect Gmail, then start a new scan.",
  recruiting_scan_requires_anchor: "Choose dates within 180 days of a recorded application or outcome.",
  recruiting_scan_window_too_broad: "Too many applications overlap these dates. Choose a narrower date range.",
};

export function RecruitingMailPanel({ jobId }: { readonly jobId: string }) {
  const [open, setOpen] = useState(false);
  return <details onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>Recruiting mail</summary>
    {open ? <RecruitingMailReview key={jobId} jobId={jobId} /> : null}
  </details>;
}

function RecruitingMailReview({ jobId }: { readonly jobId: string }) {
  const tenantId = useTenantId();
  const { http } = usePorts();
  const client = useQueryClient();
  const formId = useId();
  const pendingRequest = useRetryableAction<ScanRequest>(`recruiting-mail:${jobId}`);
  const [runId, setRunId] = useState<string | null>(null);
  const [inputError, setInputError] = useState("");
  const query = useQuery({
    queryKey: [...outcomesKeys.detail(tenantId, jobId), "recruiting-mail"],
    queryFn: async () => {
      const parsed = reviewSchema.safeParse(await http.json<unknown>("GET", `/v1/jobs/${encodeURIComponent(jobId)}/recruiting-mail`));
      if (!parsed.success || parsed.data.jobId !== jobId) throw new Error("Recruiting mail could not be verified.");
      return parsed.data;
    },
    meta: { suppressGlobalErrorToast: true },
  });
  const run = useApplicationActionRun(runId ?? query.data?.latestScanRunId ?? null);
  const status = run.data?.action === action ? run.data.status : null;
  const result = scanResult.safeParse(run.data?.result);
  const summary = status && result.success && result.data.jobId === jobId ? result.data : null;
  const active = Boolean(status && activeStatuses.includes(status));
  const checkingRun = Boolean((runId || query.data?.latestScanRunId) && !run.data);
  const hasRun = Boolean(runId || query.data?.latestScanRunId);
  const scan = useMutation({
    mutationFn: async (fields: ScanRequest["fields"]) => {
      const previous = pendingRequest.pending;
      const databaseInstanceId = previous ? "" : (await requestWorkspace(http)).databaseInstanceId;
      const request = pendingRequest.prepare({ requestId: pendingRequest.requestId, databaseInstanceId, fields });
      const { recipientEmail, ...body } = request.fields;
      const response = await http.json<unknown>("POST", submissionPath, {
        body: { ...body, ...(recipientEmail ? { recipientEmail } : {}) },
        idempotencyKey: request.requestId,
        expectedDatabaseInstanceId: request.databaseInstanceId,
      });
      const parsed = actionReceiptSchema.safeParse(response);
      if (!parsed.success) throw createUnconfirmedWriteError("POST", submissionPath, parsed.error);
      return parsed.data;
    },
    onSuccess: (receipt) => {
      pendingRequest.newAction();
      setRunId(receipt.runId);
    },
    onError: (error) => { if (!isUnconfirmedWrite(error)) pendingRequest.newAction(); },
    onSettled: () => { void query.refetch(); },
    meta: { suppressGlobalErrorToast: true },
  });
  const form = useForm({ defaultValues: scanInputs, onSubmit: ({ value }) => {
    const parsed = scanInput.safeParse(value);
    if (!parsed.success) {
      setInputError("Enter valid email addresses and a range of up to 45 inclusive dates.");
      return;
    }
    setInputError("");
    scan.mutate({ jobId, ...parsed.data });
  } });
  useEffect(() => {
    if (status && !active && run.data?.runId) {
      void client.invalidateQueries({ queryKey: outcomesKeys.detail(tenantId, jobId) });
      void client.invalidateQueries({ queryKey: outcomesKeys.list(tenantId) });
    }
  }, [active, client, jobId, run.data?.runId, status, tenantId]);
  const groups = new Map<string, z.infer<typeof reviewSchema>["messages"]>();
  for (const message of query.data?.messages ?? []) {
    const thread = groups.get(message.threadKey) ?? [];
    thread.push(message);
    groups.set(message.threadKey, thread);
  }
  const disabled = scan.isPending || active || checkingRun || query.isError || run.isError || !query.data;

  return <section aria-label="Recruiting mail review" className="grid gap-3">
    <p>Scan Gmail for replies about this application. JobCtrl uses your configured AI provider to link messages and suggest outcomes for you to review.</p>
    <form className="grid gap-2" onSubmit={(event) => { event.preventDefault(); void form.handleSubmit(); }}>
      <fieldset disabled={disabled || pendingRequest.pending} className="grid gap-2">
        {([
          ["mailboxEmail", "Connected Gmail address", "email"],
          ["recipientEmail", "Recipient alias (optional)", "email"],
          ["startDate", "Start date (UTC)", "date"],
          ["endDate", "End date (UTC)", "date"],
        ] as const).map(([name, label, type]) => <form.Field name={name} key={name}>
          {(field) => <label htmlFor={`${formId}-${name}`}>
            {label}
            <Input id={`${formId}-${name}`} type={type} required={name !== "recipientEmail"}
              value={field.state.value} onBlur={field.handleBlur}
              onChange={(event) => field.handleChange(event.currentTarget.value)} />
          </label>}
        </form.Field>)}
      </fieldset>
      <Button type="submit" variant="outline" disabled={disabled && !pendingRequest.pending || scan.isPending}>
        {pendingRequest.pending ? "Retry the same mail scan" : "Scan recruiting mail"}
      </Button>
    </form>
    {inputError ? <p role="alert">{inputError}</p> : null}
    {scan.error ? <p role="alert">{pendingRequest.pending
      ? "Scan admission could not be confirmed. You can retry the same request."
      : "The scan could not be queued. Check connection and worker status before retrying."}</p> : null}
    {query.isError || run.isError ? <p role="alert">Scan status or saved mail could not be refreshed.</p> : null}
    <Button type="button" variant="outline" onClick={() => { void query.refetch(); if (hasRun) void run.refetch(); }}>
      Refresh recruiting mail
    </Button>
    <p role="status">{summary ? <>
      {summary.coverage === "scanned" ? "Scan complete." : summary.coverage === "page_limited"
        ? "Partial scan. Additional messages exist outside the first page." : summary.coverage === "partial"
          ? "Partial scan. Earlier verified messages remain available." : "Scan unavailable."}{" "}
      {summary.startDate} through {summary.endDate} UTC. {summary.suggestionsCreatedCount} new suggestions,{" "}
      {summary.unlinkedCandidateCount} messages skipped because they were outside scope or could not be linked to this job.{" "}
      {summary.failureCode ? failureMessages[summary.failureCode] ?? `Scan stopped (${summary.failureCode}).` : null}
    </> : active ? "Mail scan in progress." : status === "cancelled" ? "Mail scan cancelled."
      : status || run.isError ? "Scan result unavailable." : hasRun || query.isPending ? "Checking scan status…" : "Recruiting mail unscanned."}</p>
    {query.data?.unavailableEvidenceCount ? <p role="alert">{query.data.unavailableEvidenceCount} saved messages could not be verified.</p> : null}
    {query.data?.hasMore ? <p>Showing the latest 20 saved messages for this job.</p> : null}
    {groups.size ? <p>Review and record the suggested outcomes under Application outcomes.</p> : null}
    {Array.from(groups, ([threadKey, messages]) => <details key={threadKey}>
      <summary>{messages[0]?.subject || "Recruiting message"} · {messages.length} {messages.length === 1 ? "message" : "messages"}</summary>
      {messages.map((message) => <article key={message.evidenceId}>
        <p><time dateTime={message.receivedAt}>{formatDateTime(message.receivedAt)}</time> · {message.kind.replaceAll("_", " ")} · {message.reviewStatus}</p>
        <blockquote className="whitespace-pre-wrap break-words">{message.excerpt}{message.excerptTruncated ? "…" : ""}</blockquote>
        <details>
          <summary>Evidence references</summary>
          <p>Message evidence {message.evidenceId}</p>
          <p>Link receipt {message.linkReceiptId}</p>
          <p>Outcome receipt {message.outcomeReceiptId}</p>
        </details>
      </article>)}
    </details>)}
  </section>;
}
