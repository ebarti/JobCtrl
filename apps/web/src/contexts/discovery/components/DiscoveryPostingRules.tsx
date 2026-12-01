import { useForm } from "@tanstack/react-form";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { z } from "zod";

import { createUnconfirmedWriteError, isUnconfirmedWrite } from "../../../shared/lib/unconfirmed-write.js";
import { usePorts } from "../../../shared/providers/PortsProvider.js";
import { useTenantId } from "../../../shared/providers/TenantProvider.js";
import { Button } from "../../../shared/ui/button.js";
import { Field, FieldGroup, FieldLabel } from "../../../shared/ui/field.js";
import { Textarea } from "../../../shared/ui/textarea.js";
import { DiscoverySettingsPythonSchema, PostingRulePolicySchema, PostingRulePreviewSchema } from "../contracts.js";
import { useDiscoverySettingsQuery } from "../hooks/useDiscoverySettingsQuery.js";
import { discoveryKeys } from "../queryKeys.js";

type Policy = z.infer<typeof PostingRulePolicySchema>;
type Preview = z.infer<typeof PostingRulePreviewSchema>;
type Proposed = { expectedRevision: number; policy: Policy };
const fields = [
  { field: "employer", effect: "include", label: "Include employer names" },
  { field: "employer", effect: "exclude", label: "Exclude employer names" },
  { field: "description", effect: "include", label: "Include description phrases" },
  { field: "description", effect: "exclude", label: "Exclude description phrases" },
] as const;
type Draft = Record<(typeof fields)[number]["label"], string>;
const emptyDraft: Draft = {
  "Include employer names": "",
  "Exclude employer names": "",
  "Include description phrases": "",
  "Exclude description phrases": "",
};

function policyFromDraft(values: Draft) {
  return PostingRulePolicySchema.safeParse({
    version: 1,
    rules: fields.flatMap(({ field, effect, label }) => values[label].split(/\r?\n/)
      .map((literal) => literal.trim()).filter(Boolean).map((literal) => ({ field, effect, literal }))),
  });
}

function draftFromPolicy(policy: Policy): Draft {
  const values = { ...emptyDraft };
  for (const { field, effect, label } of fields) {
    values[label] = policy.rules.filter((rule) => rule.field === field && rule.effect === effect)
      .map((rule) => rule.literal).join("\n");
  }
  return values;
}

function PostingRuleEditor({ workspaceIdentity, savedRevision, savedPolicy, refresh }: {
  workspaceIdentity: string;
  savedRevision: number;
  savedPolicy: Policy;
  refresh: () => Promise<{ data: { revision: number } | undefined; error: unknown }>;
}) {
  const { http } = usePorts();
  const client = useQueryClient();
  const tenantId = useTenantId();
  const id = useId();
  const [baseRevision, setBaseRevision] = useState(savedRevision);
  const [review, setReview] = useState<{ proposal: Proposed; preview: Preview } | null>(null);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const preview = useMutation({
    mutationFn: async (body: Proposed & { offset?: number }) => {
      const reading = PostingRulePreviewSchema.parse(await http.json<unknown>("POST", "/v1/discovery/posting-rules/preview", {
        body, expectedDatabaseInstanceId: workspaceIdentity,
      }));
      if (reading.revision !== body.expectedRevision || reading.offset !== (body.offset ?? 0)) {
        throw new Error("Discovery settings changed. Check saved rules before previewing.");
      }
      return reading;
    },
  });
  const accept = useMutation({
    mutationFn: async ({ proposal, preview: reading }: NonNullable<typeof review>) => {
      const path = "/v1/discovery/posting-rules/accept";
      const result = DiscoverySettingsPythonSchema.safeParse(await http.json<unknown>("POST", path, {
        body: { ...proposal, previewFingerprint: reading.fingerprint }, expectedDatabaseInstanceId: workspaceIdentity,
      }));
      if (!result.success || result.data.revision !== proposal.expectedRevision + 1
        || JSON.stringify(result.data.settings.postingRulePolicy) !== JSON.stringify(proposal.policy)) {
        throw createUnconfirmedWriteError("POST", path, new Error("Discovery did not confirm the reviewed policy."));
      }
      return result.data;
    },
    onSettled: async () => { await client.invalidateQueries({ queryKey: discoveryKeys.settings(tenantId) }); },
  });
  const busy = preview.isPending || accept.isPending;
  const stale = savedRevision > baseRevision;
  const form = useForm({
    defaultValues: draftFromPolicy(savedPolicy),
    onSubmit: async ({ value }) => {
      const proposed = policyFromDraft(value);
      if (!proposed.success || busy || unconfirmed || stale) return;
      const proposal = { expectedRevision: baseRevision, policy: proposed.data };
      setMessage(null);
      setReview(null);
      try {
        setReview({ proposal, preview: await preview.mutateAsync(proposal) });
      } catch {
        void client.invalidateQueries({ queryKey: discoveryKeys.settings(tenantId) });
      }
    },
  });
  const acceptReview = async () => {
    if (!review || busy || unconfirmed || stale) return;
    try {
      const saved = await accept.mutateAsync(review);
      setBaseRevision(saved.revision);
      form.reset(draftFromPolicy(saved.settings.postingRulePolicy));
      setMessage("Posting rules saved for the next search.");
    } catch (error) {
      if (isUnconfirmedWrite(error)) setUnconfirmed(true);
    } finally {
      setReview(null);
    }
  };
  const loadMore = async () => {
    if (!review || busy || stale) return;
    try {
      const reading = await preview.mutateAsync({ ...review.proposal, offset: review.preview.jobs.length });
      if (reading.fingerprint !== review.preview.fingerprint) {
        setReview(null);
        setMessage("Saved postings changed. Preview the rules again.");
        return;
      }
      setReview({ ...review, preview: { ...reading, jobs: [...review.preview.jobs, ...reading.jobs] } });
    } catch {
      void client.invalidateQueries({ queryKey: discoveryKeys.settings(tenantId) });
    }
  };
  const checkSaved = async () => {
    const fresh = await refresh();
    if (fresh.error || !fresh.data) return;
    setBaseRevision(fresh.data.revision);
    setUnconfirmed(false);
    setReview(null);
    preview.reset();
    accept.reset();
    setMessage("Saved rules checked. Preview your draft again before accepting it.");
  };
  return <form onSubmit={(event) => { event.preventDefault(); void form.handleSubmit(); }}>
    <p>Enter one name or phrase per line. Employer names match the listed company exactly apart from case and surrounding spaces. Description phrases ignore case and differences in whitespace.</p>
    <p>An exclusion blocks a posting. If an include list is filled in, a posting needs a match in that field. A missing description cannot satisfy a description include.</p>
    <FieldGroup>
      {fields.map(({ label }, index) => <form.Field name={label} key={label}>{(field) => <Field>
        <FieldLabel htmlFor={`${id}-${index}`}>{label}</FieldLabel>
        <Textarea id={`${id}-${index}`} rows={2} value={field.state.value} disabled={busy}
          onChange={(event) => { field.handleChange(event.target.value); setReview(null); setMessage(null); }} />
      </Field>}</form.Field>)}
    </FieldGroup>
    <form.Subscribe selector={(state) => state.values}>{(values) => {
      const valid = policyFromDraft(values);
      return <>
        {!valid.success ? <p role="alert">Use up to 40 rules. Each line can contain up to 250 characters.</p> : null}
        <Button type="submit" variant="outline" size="sm" disabled={busy || unconfirmed || stale || !valid.success}>Preview posting rules</Button>
      </>;
    }}</form.Subscribe>
    {stale || unconfirmed ? <div>
      <p role="status">{unconfirmed ? "The save could not be confirmed. Check saved rules before retrying." : "Search settings changed. Check saved rules before previewing again."}</p>
      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void checkSaved()}>Check saved rules</Button>
    </div> : null}
    {!stale && !unconfirmed && (accept.error || preview.error) ? <p role="alert">{(accept.error ?? preview.error)?.message}</p> : null}
    {message ? <p role="status">{message}</p> : null}
    {review && !stale ? <section aria-label="Posting rules preview">
      <h3>Posting rules preview</h3>
      <p>Checked {review.preview.scanned} saved jobs. {review.preview.changed} would change eligibility under these rules. Saved jobs and applications stay in place.</p>
      {review.preview.matching > review.preview.jobs.length ? <p>Showing {review.preview.jobs.length} of {review.preview.matching} affected or matching jobs.</p> : null}
      <ul>{review.preview.jobs.map((job) => <li key={job.jobId}>
        <strong>{job.title}</strong>{job.employer ? ` · ${job.employer}` : ""} · {job.wouldFilter ? "Filtered" : "Eligible under these rules"}
        {job.matchedRules.length ? <ul>
          {job.matchedRules.map((position) => {
            const rule = review.proposal.policy.rules[position - 1];
            return rule ? <li key={position}>{rule.effect === "include" ? "Include" : "Exclude"} {rule.field}: {rule.literal}</li> : null;
          })}
        </ul> : null}
        {job.unmetIncludes.map((field) => <p key={field}>{job.missingFields.includes(field) ? `Missing ${field}` : `No matching ${field} include rule`}</p>)}
      </li>)}</ul>
      {review.preview.matching > review.preview.jobs.length ?
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void loadMore()}>Show more jobs</Button> : null}
      <Button type="button" size="sm" disabled={busy || unconfirmed} onClick={() => void acceptReview()}>Accept posting rules</Button>
    </section> : null}
  </form>;
}

export function DiscoveryPostingRules({ workspaceIdentity }: { readonly workspaceIdentity?: string | undefined }) {
  const { featureFlags } = usePorts();
  const [opened, setOpened] = useState(false);
  if (!workspaceIdentity || featureFlags.get("demoMode", false)) return null;
  return <details className="search-tool-disclosure" onToggle={(event) => { if (event.currentTarget.open) setOpened(true); }}>
    <summary>Posting rules</summary>
    {opened ? <PostingRuleLoader key={workspaceIdentity} workspaceIdentity={workspaceIdentity} /> : null}
  </details>;
}

function PostingRuleLoader({ workspaceIdentity }: { workspaceIdentity: string }) {
  const query = useDiscoverySettingsQuery(workspaceIdentity);
  const saved = DiscoverySettingsPythonSchema.safeParse(query.data);
  if (!saved.success) return <p role="status">{query.isError ? "Posting rules could not be loaded." : "Loading saved posting rules…"}</p>;
  return <PostingRuleEditor workspaceIdentity={workspaceIdentity} savedRevision={saved.data.revision}
    savedPolicy={saved.data.settings.postingRulePolicy} refresh={query.refetch} />;
}
