import { test, expect, json } from "../harness/fixtures.js";

test("reviewed employer connections and pasted replies preserve their separate sources", async ({ api, app, page }) => {
  const company = "Synthetic Shared Employer Label";
  async function posting(slug: string) {
    return json<{ job_id: string }>(api, "post", "/v1/jobs/capture", {
      url: `https://example.com/jobs/${slug}`, title: `Synthetic ${slug}`, company,
      description: "Maintain the scheduling service.",
    });
  }
  async function configure(jobId: string, homepage: string) {
    const result = await app.cli(["company-briefing", "configure", jobId,
      "--company-url", homepage, "--source", `${homepage}about`, "--confirm-identity", "--json"]);
    expect(result.exitCode, result.stderr).toBe(0);
  }

  const first = await posting("support-engineer");
  const peer = await posting("release-engineer");
  const mistaken = await posting("data-engineer");
  const connections = (jobId: string) => `/v1/jobs/${jobId}/contact-connections`;
  const employer = (jobId: string) => `/v1/jobs/${jobId}/employer-workspace`;
  const target = connections(first.job_id);
  const imports = await json<{ contactIds: string[] }>(api, "post", "/v1/contacts/import", {
    filename: "synthetic-connection.csv", format: "csv", mode: "commit",
    content: `name,employer,title\nSynthetic Contact,${company},Release coordinator\n`,
  });
  const contactId = imports.contactIds[0]!;
  const contactPath = `/v1/contacts/${contactId}`;
  const savedContact = await json<{ contact: { fingerprint: string; attributes: unknown[] } }>(api, "get", contactPath);
  expect(savedContact.contact.attributes).toContainEqual(expect.objectContaining({
    kind: "title", value: "Release coordinator",
    provenance: expect.objectContaining({ sourceRef: "synthetic-connection.csv", userConfirmed: true }),
  }));
  expect(await json(api, "get", target)).toMatchObject({
    identity: null, contacts: [{ candidate: false, current: false, replyContextFingerprint: null }],
  });

  await configure(first.job_id, "https://organization.example/");
  await configure(peer.job_id, "https://organization.example/");
  await configure(mistaken.job_id, "https://distinct-organization.example/");
  expect(await json(api, "get", employer(peer.job_id))).toMatchObject({ contacts: [] });
  await page.goto(`/jobs/${first.job_id}?jobTab=people`);
  const contacts = page.getByRole("region", { name: "Contacts", exact: true })
    .and(page.locator("section.job-contacts-section"));
  await contacts.getByText("Employer connections and replies", { exact: true }).click();
  await expect(contacts.getByText(/Unconfirmed employer connection/)).toBeVisible();
  await expect(contacts.getByRole("button", { name: "Paste reply", exact: true })).toHaveCount(0);
  await contacts.getByRole("button", { name: "Review employer connection" }).click();
  await expect(contacts.getByText(/https:\/\/organization\.example\//).last()).toBeVisible();
  await contacts.getByRole("button", { name: "Confirm connection", exact: true }).click();
  await expect(contacts.getByText("Employer connection confirmed.")).toBeVisible();

  const review = await json<{ identity: unknown; contacts: { connection: { id: string }; current: boolean; replyContextFingerprint: string }[] }>(api, "get", target);
  expect(review.contacts[0]?.current).toBe(true);
  expect(await json(api, "get", connections(peer.job_id))).toMatchObject({
    contacts: [{ current: true, connection: { id: review.contacts[0]!.connection.id } }],
  });
  expect(await json(api, "get", connections(mistaken.job_id))).toMatchObject({
    contacts: [{ candidate: true, current: false, connection: null }],
  });
  expect(await json(api, "get", employer(peer.job_id))).toMatchObject({
    contacts: [{ contactId, displayName: "Synthetic Contact", reviewedJobId: first.job_id,
      reviewId: review.contacts[0]!.connection.id }],
  });
  expect(await json(api, "get", employer(mistaken.job_id))).toMatchObject({ contacts: [] });

  await page.goto(`/jobs/${peer.job_id}`);
  const employerWorkspace = page.getByRole("region", { name: "Employer workspace" });
  await employerWorkspace.getByText("Reviewed contacts (1)", { exact: true }).click();
  await expect(employerWorkspace.getByText("Synthetic Contact", { exact: true })).toBeVisible();
  await employerWorkspace.getByRole("link", { name: "Synthetic support-engineer" }).click();
  await expect(contacts).toBeVisible();
  await contacts.getByText("Employer connections and replies", { exact: true }).click();

  const message = "  Thanks for your message.\nWe will review your application.  ";
  const corrected = "Thanks for your message.\nWe will review your application next week.";
  await contacts.getByRole("button", { name: "Paste reply", exact: true }).click();
  await contacts.getByLabel("Paste an employer reply").fill(message);
  await contacts.getByRole("button", { name: "Save pasted reply" }).click();
  await expect(contacts.getByText("Pasted reply saved.")).toBeVisible();
  await contacts.getByRole("button", { name: "Correct reply" }).click();
  await contacts.getByLabel("Correct pasted reply").fill(corrected);
  await contacts.getByRole("button", { name: "Save pasted reply" }).click();
  await expect(contacts.getByText(/Earlier version/)).toBeVisible();
  const replyState = await json<{ replies: { id: string; text: string; supersedesId: string | null }[] }>(api, "get", target);
  const original = replyState.replies.find((item) => item.supersedesId === null)!;
  expect(original.text).toBe(message);
  expect(replyState.replies).toContainEqual(expect.objectContaining({ text: corrected, supersedesId: original.id,
    source: expect.objectContaining({ kind: "user_pasted_reply", connectionReviewId: review.contacts[0]!.connection.id }),
  }));
  const replyPath = `/v1/jobs/${first.job_id}/pasted-contact-replies`;
  const retry = { id: original.id, contactId, text: message, supersedesId: null,
    expectedContactFingerprint: savedContact.contact.fingerprint,
    expectedContextFingerprint: review.contacts[0]!.replyContextFingerprint };
  expect(await json(api, "post", replyPath, retry)).toEqual(original);
  expect((await api.post(replyPath, { data: { ...retry, text: "A different reply." } })).status()).toBe(409);
  expect(await json(api, "get", contactPath)).toEqual(savedContact);

  await configure(first.job_id, "https://organization.example/");
  const staleDecision = await api.post(target, { data: {
    contactId, expectedContactFingerprint: savedContact.contact.fingerprint, expectedIdentity: review.identity,
    expectedReviewId: review.contacts[0]!.connection.id, decision: "confirmed",
  } });
  expect(staleDecision.status()).toBe(409);
  expect(await json(api, "get", connections(peer.job_id))).toMatchObject({
    contacts: [{ current: false, connection: { id: review.contacts[0]!.connection.id } }],
  });
  expect(await json(api, "get", employer(peer.job_id))).toMatchObject({ contacts: [] });
  expect(await json(api, "get", `${target}/${contactId}/history`)).toMatchObject({
    reviews: [{ id: review.contacts[0]!.connection.id, decision: "confirmed" }],
  });
  expect(await json(api, "get", target)).toMatchObject({ replies: replyState.replies });
});
