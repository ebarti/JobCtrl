import { useForm } from "@tanstack/react-form";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { z } from "zod";

import { formatDateTime } from "../../../shared/lib/formatters.js";
import { isUnconfirmedWrite } from "../../../shared/lib/unconfirmed-write.js";
import { useRetryableAction } from "../../../shared/lib/useRetryableAction.js";
import { usePorts } from "../../../shared/providers/PortsProvider.js";
import { useTenantId } from "../../../shared/providers/TenantProvider.js";
import { Button } from "../../../shared/ui/button.js";
import { Textarea } from "../../../shared/ui/textarea.js";
import { outreachKeys } from "../queryKeys.js";

const identitySchema = z.object({
  companyId: z.string(), name: z.string(), homepageUrl: z.string(), linkRevision: z.number().int(),
});
const reviewSchema = z.object({
  id: z.string(), contactId: z.string(), decision: z.enum(["confirmed", "removed"]), recordedAt: z.string(),
  source: z.object({ jobId: z.string(), identity: identitySchema, contactEmployer: z.string().nullable(),
    contactJobId: z.string().nullable(), contactRevision: z.number().int(), contactFingerprint: z.string() }),
});
const contactSchema = z.object({
  contactId: z.string(), employer: z.string().nullable(), jobId: z.string().nullable(), displayName: z.string(),
  fingerprint: z.string(), revision: z.number().int(),
});
const replySchema = z.object({
  id: z.string(), contactId: z.string(), contactDisplayName: z.string(), recordedAt: z.string(),
  text: z.string(), supersedesId: z.string().nullable(),
  source: z.object({ kind: z.literal("user_pasted_reply"), contactRevision: z.number().int(),
    contactFingerprint: z.string(), identity: identitySchema.nullable(), connectionReviewId: z.string().nullable() }),
});
const connectionsSchema = z.object({
  identity: identitySchema.nullable(),
  contacts: z.array(z.object({ contact: contactSchema, candidate: z.boolean(),
    current: z.boolean(), replyContextFingerprint: z.string().nullable(), connection: reviewSchema.nullable() })),
  replies: z.array(replySchema),
});
const replyTextSchema = z.string().refine(
  (value) => value.trim().length > 0 && [...value].length <= 4000 && !value.includes("\0"),
  "Paste a reply of 1 to 4,000 characters.",
);

type Identity = z.infer<typeof identitySchema>;
type ContactRow = z.infer<typeof connectionsSchema>["contacts"][number];
type PastedReply = z.infer<typeof replySchema>;
type ConnectionDecision = {
  contactId: string; expectedContactFingerprint: string; expectedIdentity: Identity;
  expectedReviewId: string | null; decision: "confirmed" | "removed";
};
type ReplyRequest = {
  requestId: string; contactId: string; expectedContactFingerprint: string;
  supersedesId: string | null; text: string; expectedContextFingerprint: string;
};

function connectionPath(jobId: string) {
  return `/v1/jobs/${encodeURIComponent(jobId)}/contact-connections`;
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "The contact review could not be saved.";
}

function DecisionHistory({ jobId, contactId }: { jobId: string; contactId: string }) {
  const tenant = useTenantId();
  const { http } = usePorts();
  const [open, setOpen] = useState(false);
  const history = useQuery({
    queryKey: [...outreachKeys.connections(tenant), jobId, "history", contactId],
    queryFn: async () => z.object({ reviews: z.array(reviewSchema) }).parse(
      await http.json<unknown>("GET", `${connectionPath(jobId)}/${encodeURIComponent(contactId)}/history`)),
    enabled: open,
  });
  return <details onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>Connection history</summary>
    {history.isFetching ? <p>Loading review history.</p> : null}
    {history.error ? <p role="alert">{errorMessage(history.error)}</p> : null}
    <ul>{history.data?.reviews.map((item) => <li key={item.id}>
      <strong>{item.decision === "confirmed" ? "Confirmed" : "Removed"}</strong>
      {" · "}{formatDateTime(item.recordedAt)}
      {" · "}{item.source.identity.name}
      {" · "}{item.source.identity.homepageUrl}
      {" · "}Contact revision {item.source.contactRevision}, company link revision {item.source.identity.linkRevision}
      {item.source.contactEmployer ? <p>Saved employer label: {item.source.contactEmployer}</p> : null}
    </li>)}</ul>
  </details>;
}

function ReplyForm({ jobId, row, correction, onSave, onCancel }: {
  jobId: string; row: ContactRow; correction?: PastedReply; onSave: () => void; onCancel: () => void;
}) {
  const { http } = usePorts();
  const tenant = useTenantId();
  const queries = useQueryClient();
  const textId = useId();
  const [reviewedFingerprint] = useState(row.contact.fingerprint);
  const [reviewedContext] = useState(row.replyContextFingerprint);
  const sourceChanged = reviewedFingerprint !== row.contact.fingerprint || reviewedContext !== row.replyContextFingerprint;
  const action = useRetryableAction<ReplyRequest>(JSON.stringify([jobId, row.contact.contactId, correction?.id]));
  const mutation = useMutation({
    mutationFn: async ({ requestId, ...body }: ReplyRequest) => replySchema.parse(await http.json<unknown>(
      "POST", `/v1/jobs/${encodeURIComponent(jobId)}/pasted-contact-replies`, { body: { ...body, id: requestId } },
    )),
    onSettled: async () => queries.invalidateQueries({ queryKey: outreachKeys.connections(tenant) }),
  });
  const uncertain = action.pending && isUnconfirmedWrite(mutation.error);
  const form = useForm({
    defaultValues: { text: correction?.text ?? "" },
    validators: {
      onSubmit: ({ value }) => {
        const result = replyTextSchema.safeParse(value.text);
        return result.success ? undefined : result.error.issues[0]?.message;
      },
    },
    onSubmit: async ({ value }) => {
      const result = replyTextSchema.safeParse(value.text);
      if (!result.success || !reviewedContext || (sourceChanged && !uncertain)) return;
      try {
        await mutation.mutateAsync(action.prepare({
          contactId: row.contact.contactId, expectedContactFingerprint: reviewedFingerprint,
          expectedContextFingerprint: reviewedContext, requestId: action.requestId, supersedesId: correction?.id ?? null, text: result.data,
        }));
        onSave();
      } catch (error) {
        if (!isUnconfirmedWrite(error)) action.newAction();
      }
    },
  });
  return <form onSubmit={(event) => { event.preventDefault(); void form.handleSubmit(); }}>
    <form.Field name="text">{(field) => <div>
      <label htmlFor={textId}>{correction ? "Correct pasted reply" : "Paste an employer reply"}</label>
      <Textarea id={textId} value={field.state.value} rows={4} disabled={mutation.isPending || uncertain}
        onBlur={field.handleBlur} onChange={(event) => field.handleChange(event.target.value)} />
    </div>}</form.Field>
    {sourceChanged && !uncertain ? <p role="status">The contact changed. Reopen this form to review the latest contact.</p> : null}
    <p>Saved locally as quoted text. Contact details and application outcomes are reviewed separately.</p>
    {mutation.error ? <p role="alert">{uncertain
      ? "The save couldn’t be confirmed. Retry to check the same reply."
      : errorMessage(mutation.error)}</p> : null}
    <form.Subscribe selector={(state) => [state.isSubmitting, state.errors] as const}>
      {([submitting, errors]) => <>
        {errors.filter(Boolean).length ? <p role="alert">{errors.filter(Boolean).join(" ")}</p> : null}
        <Button type="submit" size="sm" disabled={submitting || (sourceChanged && !uncertain)}>{uncertain ? "Retry reply save" : "Save pasted reply"}</Button>
        <Button type="button" size="sm" variant="outline" disabled={submitting || uncertain} onClick={onCancel}>Cancel reply</Button>
      </>}
    </form.Subscribe>
  </form>;
}

function ConnectionRow({ jobId, identity, row }: { jobId: string; identity: Identity | null; row: ContactRow }) {
  const { http } = usePorts();
  const tenant = useTenantId();
  const queries = useQueryClient();
  const [review, setReview] = useState<ConnectionDecision | null>(null);
  const [pasting, setPasting] = useState(false);
  const [notice, setNotice] = useState("");
  const contact = row.contact;
  const mutation = useMutation({
    mutationFn: async (decision: ConnectionDecision) => reviewSchema.parse(
      await http.json<unknown>("POST", connectionPath(jobId), { body: decision })),
    onSuccess: (saved) => {
      setReview(null);
      setNotice(saved.decision === "confirmed" ? "Employer connection confirmed." : "Employer connection removed.");
    },
    onSettled: async () => queries.invalidateQueries({ queryKey: outreachKeys.connections(tenant) }),
  });
  const reviewChanged = review !== null && (review.expectedContactFingerprint !== contact.fingerprint
    || review.expectedIdentity.companyId !== identity?.companyId
    || review.expectedIdentity.linkRevision !== identity?.linkRevision
    || review.expectedReviewId !== (row.connection?.id ?? null));
  function decision(currentIdentity: Identity, choice: ConnectionDecision["decision"]): ConnectionDecision {
    return { contactId: contact.contactId, expectedContactFingerprint: contact.fingerprint,
      expectedIdentity: currentIdentity, expectedReviewId: row.connection?.id ?? null, decision: choice };
  }
  const status = row.current ? "Confirmed employer connection" : row.connection?.decision === "confirmed"
    ? "Connection needs review" : contact.jobId === jobId ? "Linked to this job" : "Unconfirmed employer connection";
  return <li className="job-contact-row">
    <strong>{contact.displayName || "Unnamed contact"}</strong>
    <p>{status}{contact.employer ? ` · Saved employer: ${contact.employer}` : ""}</p>
    {identity && row.candidate && !row.current && !review
      ? <Button type="button" variant="outline" size="sm" onClick={() => setReview(decision(identity, "confirmed"))}>Review employer connection</Button> : null}
    {review ? <>
      <p>Confirm this contact’s connection to {review.expectedIdentity.name} ({review.expectedIdentity.homepageUrl}). Review the saved contact and the employer identity before confirming.</p>
      {contact.jobId !== jobId ? <p>The employer names match as saved text. Check that the contact is connected to this company.</p> : null}
      {reviewChanged ? <p role="status">The reviewed contact or employer changed. Reopen the review.</p> : null}
      <Button type="button" size="sm" disabled={mutation.isPending || reviewChanged} onClick={() => mutation.mutate(review)}>Confirm connection</Button>
      <Button type="button" variant="outline" size="sm" disabled={mutation.isPending} onClick={() => setReview(null)}>Cancel review</Button>
    </> : null}
    {identity && row.connection?.decision === "confirmed" ? <Button type="button" variant="outline" size="sm"
      disabled={mutation.isPending} onClick={() => mutation.mutate(decision(identity, "removed"))}>Remove employer connection</Button> : null}
    {mutation.error ? <p role="alert">{errorMessage(mutation.error)}</p> : null}
    {row.connection ? <DecisionHistory jobId={jobId} contactId={contact.contactId} /> : null}
    {row.replyContextFingerprint && !pasting ? <Button type="button" variant="outline" size="sm" onClick={() => setPasting(true)}>Paste reply</Button> : null}
    {row.replyContextFingerprint && pasting ? <ReplyForm jobId={jobId} row={row}
      onSave={() => { setPasting(false); setNotice("Pasted reply saved."); }} onCancel={() => setPasting(false)} /> : null}
    {notice ? <p role="status">{notice}</p> : null}
  </li>;
}

function ReplyCard({ jobId, reply, row, replaced }: {
  jobId: string; reply: PastedReply; row: ContactRow | undefined; replaced: boolean;
}) {
  const [editing, setEditing] = useState(false);
  return <li className="job-contact-row">
    <strong>Reply saved for {reply.contactDisplayName || "unnamed contact"}</strong>
    <p>{formatDateTime(reply.recordedAt)} · Pasted by you · Contact revision {reply.source.contactRevision}{replaced ? " · Earlier version" : ""}</p>
    <blockquote className="whitespace-pre-wrap break-words">{reply.text}</blockquote>
    {row?.replyContextFingerprint && !replaced ? (editing
      ? <ReplyForm jobId={jobId} row={row} correction={reply} onSave={() => setEditing(false)} onCancel={() => setEditing(false)} />
      : <Button type="button" variant="outline" size="sm" onClick={() => setEditing(true)}>Correct reply</Button>) : null}
  </li>;
}

export function JobContactConnections({ jobId }: { jobId: string }) {
  const tenant = useTenantId();
  const { http, featureFlags } = usePorts();
  const [open, setOpen] = useState(false);
  const demo = featureFlags.get("demoMode", false);
  const query = useQuery({
    queryKey: [...outreachKeys.connections(tenant), jobId],
    queryFn: async () => connectionsSchema.parse(await http.json<unknown>("GET", connectionPath(jobId))),
    enabled: open && !demo,
  });
  if (demo) return null;
  const data = query.data;
  const previous = new Set(data?.replies.flatMap((reply) => reply.supersedesId ? [reply.supersedesId] : []));
  return <details onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>Employer connections and replies</summary>
    {query.isFetching && !data ? <p>Loading contacts and replies.</p> : null}
    {query.error ? <p role="alert">{errorMessage(query.error)}</p> : null}
    {data && !data.identity ? <p>Use the local <code>company-briefing configure</code> command to confirm this job’s company identity before reviewing connections across jobs.</p> : null}
    {data?.identity ? <p>Confirmed employer: {data.identity.name} ({data.identity.homepageUrl})</p> : null}
    {data && !data.contacts.length ? <p>No saved contacts are linked to this job or share its employer label.</p> : null}
    <ul className="job-contacts-list">{data?.contacts.map((row) =>
      <ConnectionRow key={row.contact.contactId} jobId={jobId} identity={data.identity} row={row} />)}</ul>
    {data?.replies.length ? <>
      <h4>Locally saved replies</h4>
      <ul className="job-contacts-list">{data.replies.map((reply) => <ReplyCard key={reply.id} jobId={jobId} reply={reply}
        row={data.contacts.find((row) => row.contact.contactId === reply.contactId)} replaced={previous.has(reply.id)} />)}</ul>
    </> : null}
  </details>;
}
