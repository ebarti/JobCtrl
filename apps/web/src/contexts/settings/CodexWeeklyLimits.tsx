import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { z } from "zod";

import { formatDateTime } from "../../shared/lib/formatters.js";
import { usePorts } from "../../shared/providers/PortsProvider.js";
import { useTenantId } from "../../shared/providers/TenantProvider.js";
import { Button } from "../../shared/ui/button.js";
import { runtimeHealthKey } from "../runtime/index.js";
import { applicationSettingsKeys } from "./queryKeys.js";

const policySchema = z.object({
  status: z.enum(["disabled", "available", "limit_reached", "unavailable"]),
  limitPercent: z.number().int().min(1).max(100).nullable(),
  usedPercent: z.number().min(0).max(100).nullable(),
  source: z.literal("provider_reported").nullable(),
  reason: z.string().nullable(),
  observedAt: z.iso.datetime({ offset: true }).nullable(),
  resetsAt: z.iso.datetime({ offset: true }).nullable(),
}).refine((value) => value.usedPercent === null || value.source === "provider_reported" && value.observedAt !== null && value.resetsAt !== null);
const usageSchema = z.object({
  billingMode: z.enum(["chatgpt_subscription", "api_key", "unknown"]),
  sharedAccount: policySchema,
  jobctrl: policySchema,
  jobctrlEstimate: z.object({
    status: z.enum(["disabled", "available", "limit_reached", "unavailable"]),
    limitPercent: z.number().int().min(1).max(100).nullable(),
    usedPercent: z.number().nonnegative().nullable(),
    reason: z.string().nullable(),
    sampleCount: z.number().int().nonnegative(),
    source: z.literal("codex_account_calibrated_estimate").nullable(),
    resetsAt: z.iso.datetime({ offset: true }).nullable(),
  }).refine((value) => value.usedPercent === null || (
    value.source === "codex_account_calibrated_estimate" && value.sampleCount >= 2 && value.resetsAt !== null
  )).optional(),
});
type Policy = z.infer<typeof policySchema>;

const path = "/v1/providers/codex/subscription-usage";
const reasons: Record<string, string> = {
  not_checked: "Weekly account usage has not been checked yet.",
  stale: "The last account reading has expired.",
  weekly_window_unavailable: "Codex could not identify one weekly allowance for this account.",
  sign_in_required: "Verify your Codex sign-in in Connections.",
  account_changed: "The Codex account changed. Check usage for the current sign-in.",
  provider_unavailable: "Codex could not report weekly usage.",
  included_usage_unavailable: "Codex reports that included usage is unavailable.",
  demo: "The demo has no connected Codex account.",
};

export function WeeklyLimitInput({ label, thresholdLabel, value, onChange, onBlur }: {
  readonly label: string;
  readonly thresholdLabel: string;
  readonly value: string | null;
  readonly onChange: (value: string | null) => void;
  readonly onBlur: () => void;
}) {
  return <div className="codex-limit-input">
    <label><input type="checkbox" checked={value !== null} onBlur={onBlur}
      onChange={(event) => onChange(event.target.checked ? "" : null)} /> {label}</label>
    {value !== null ? <label>{thresholdLabel}
      <input type="number" min={1} max={100} step={1} required value={value} onBlur={onBlur}
        onChange={(event) => onChange(event.target.value)} />
    </label> : null}
  </div>;
}

function AccountReading({ policy, billingMode }: { readonly policy: Policy; readonly billingMode: string }) {
  if (billingMode === "api_key") return <p>This sign-in uses API billing. Weekly subscription limits apply to ChatGPT plans.</p>;
  const paused = policy.status === "limit_reached" || policy.status === "unavailable" && policy.limitPercent !== null && policy.reason !== "not_checked";
  const threshold = policy.limitPercent === null ? undefined : policy.limitPercent - 0.5;
  return <div className="codex-account-reading" role="status" data-paused={paused}>
    {policy.usedPercent !== null ? <p><strong>{policy.usedPercent}% weekly usage reported by Codex</strong>
      {policy.resetsAt ? <> · Resets <time dateTime={policy.resetsAt}>{formatDateTime(policy.resetsAt)}</time></> : null}
    </p> : null}
    {policy.usedPercent !== null ? <meter min={0} max={100} low={threshold} high={threshold} optimum={0} value={policy.usedPercent}
      aria-label="Last reported weekly account usage" aria-valuetext={`${policy.usedPercent}% used`} /> : null}
    {policy.observedAt ? <p>Checked <time dateTime={policy.observedAt}>{formatDateTime(policy.observedAt)}</time></p> : null}
    {paused ? <p><strong>Codex work paused.</strong>{" "}
      {policy.status === "limit_reached" ? `Account usage reached your ${policy.limitPercent}% threshold.` :
        reasons[policy.reason ?? ""] ?? "A reliable weekly reading is unavailable."}</p>
      : policy.reason && reasons[policy.reason] ? <p>{reasons[policy.reason]}</p>
      : policy.usedPercent === null ? <p>Weekly account usage has not been verified.</p> : null}
  </div>;
}

const estimatedUsageFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const estimateReasons: Record<string, string> = {
  weekly_window_unavailable: "Check weekly usage to verify the current account and window.",
  calibration_unavailable: "This weekly window needs at least two comparable calibration intervals.",
  attribution_unavailable: "Some model calls in this window lack attributable usage.",
};

export function CodexWeeklyLimits({ active, revision, sharedControl, jobCtrlControl, jobCtrlLimitEnabled, estimateControl }: {
  readonly active: boolean;
  readonly revision: number;
  readonly sharedControl: ReactNode;
  readonly jobCtrlControl: ReactNode;
  readonly jobCtrlLimitEnabled: boolean;
  readonly estimateControl: ReactNode;
}) {
  const tenant = useTenantId();
  const { http } = usePorts();
  const client = useQueryClient();
  const usageKey = applicationSettingsKeys.weeklyUsage(tenant);
  const query = useQuery({
    queryKey: [...usageKey, revision], enabled: active, refetchInterval: active ? 30_000 : false,
    queryFn: async () => {
      const result = usageSchema.safeParse(await http.json<unknown>("GET", path));
      if (!result.success) throw new Error("The saved usage response could not be read.");
      return result.data;
    },
    meta: { suppressGlobalErrorToast: true },
  });
  const check = useMutation({
    mutationFn: async () => {
      const result = usageSchema.safeParse(await http.json<unknown>("POST", path, { body: {} }));
      if (!result.success) throw new Error("Codex returned an unreadable usage response.");
    },
    onSettled: () => Promise.all([
      client.invalidateQueries({ queryKey: usageKey }),
      client.invalidateQueries({ queryKey: applicationSettingsKeys.current(tenant) }),
      client.invalidateQueries({ queryKey: runtimeHealthKey(tenant) }),
    ]),
    meta: { suppressGlobalErrorToast: true },
  });
  const estimate = query.data?.jobctrlEstimate;
  const observedAt = query.data?.sharedAccount.observedAt;
  return <section className="codex-weekly-limits" aria-labelledby="codex-weekly-title">
    <h3 id="codex-weekly-title">Codex weekly limits</h3>
    <p>Reserve part of your weekly ChatGPT allowance for other apps. JobCtrl checks total account usage before starting Codex work.</p>
    {sharedControl}
    {query.data ? <AccountReading policy={query.data.sharedAccount} billingMode={query.data.billingMode} /> : null}
    {query.isError ? <p role="alert">The saved weekly usage could not be loaded.</p> : null}
    {check.isError ? <p role="alert">The usage check failed. Check your Codex connection and try again.</p> : null}
    <div className="codex-usage-actions">
      <Button type="button" variant="outline" disabled={check.isPending} onClick={() => check.mutate()}>
        {check.isPending ? "Checking usage…" : "Check weekly usage"}
      </Button>
      <a href="https://chatgpt.com/settings/usage" target="_blank" rel="noreferrer">Manage usage in ChatGPT</a>
    </div>
    <div className="codex-account-reading">
      <h4>Estimated JobCtrl weekly budget</h4>
      <p>Counts only Codex usage recorded in this JobCtrl workspace. It does not enforce an exact limit across other installs.</p>
      <p>Each weekly reset requires two new calibration intervals. Other clients can skew the estimate, and a running call can exceed the threshold.</p>
      {estimateControl}
      {estimate?.usedPercent != null && estimate.resetsAt ? <div role="status">
        <p><strong>{estimatedUsageFormat.format(estimate.usedPercent)}% estimated JobCtrl usage</strong>
          {estimate.status === "limit_reached" ? " · Budget reached. New Codex calls are paused." : null}</p>
        <meter min={0} max={Math.max(100, estimate.usedPercent)} value={estimate.usedPercent}
          low={estimate.limitPercent ?? undefined} high={estimate.limitPercent ?? undefined} optimum={0}
          aria-label="Estimated JobCtrl weekly usage"
          aria-valuetext={`${estimatedUsageFormat.format(estimate.usedPercent)}% estimated`} />
        <p>Based on recorded usage and {estimate.sampleCount} intervals between Codex account readings.</p>
        <p>{observedAt ? <>Account checked <time dateTime={observedAt}>{formatDateTime(observedAt)}</time> · </> : null}
          Resets <time dateTime={estimate.resetsAt}>{formatDateTime(estimate.resetsAt)}</time></p>
      </div> : null}
      {estimate?.status === "unavailable" ? <p role="status"><strong>Estimated budget paused.</strong>{" "}
        {estimateReasons[estimate.reason ?? ""] ?? "Estimated usage is unavailable."} Leave this budget off while JobCtrl gathers evidence, then turn it back on.</p> : null}
      {query.data?.billingMode === "api_key" && estimate?.limitPercent != null ? <p>This estimate budget applies to ChatGPT subscription usage.</p> : null}
    </div>
    <details open={jobCtrlLimitEnabled || undefined}>
      <summary>JobCtrl-only allowance · unavailable with this sign-in</summary>
      <p>Codex reports total account usage. It does not report what percentage of your weekly allowance JobCtrl used. Requiring this limit pauses subscription work until JobCtrl can verify its share.</p>
      {jobCtrlControl}
      {jobCtrlLimitEnabled && query.data?.jobctrl.status === "unavailable" ? <p role="status"><strong>Codex work paused.</strong> Turn off the JobCtrl-only allowance to use this sign-in.</p> : null}
    </details>
  </section>;
}
