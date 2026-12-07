import { readFile } from "node:fs/promises";
import { errors, type Dialog, type Locator } from "@playwright/test";
import { test, expect, json } from "../harness/fixtures.js";
import { browserStorage } from "../harness/browser-storage.js";
import { createBaseline, type Library, type Profile } from "./core-data.js";
import { evidenceMapPanelTitles, expectPanelInsets, expectPanelTitles } from "./expanded-layout-data.js";

type IdentityProfile = Omit<Profile, "profile"> & {
  profile: Omit<Profile["profile"], "resume"> & {
    resume: Omit<Profile["profile"]["resume"], "experience_entries"> & {
      experience_entries: (Profile["profile"]["resume"]["experience_entries"][number] & {
        achievement_ids: string[];
      })[];
    };
  };
};

test("Profile peer sections save complete role, summary, skills, education and language edits and restore removed experience with its original identities", async ({
  api,
  app,
  page,
}, testInfo) => {
  const { library: originalLibrary } = await createBaseline(api);
  const canonical = () => json<IdentityProfile>(api, "get", "/v1/profile");
  const callsBefore = app.external.calls.length;
  const save = async () => {
    const saved = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/v1/profile" &&
        response.request().method() === "PATCH",
    );
    await page
      .getByRole("button", { name: "Save changes", exact: true })
      .click();
    const response = await saved;
    expect(response.status(), await response.text()).toBe(200);
    return canonical();
  };
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/profile");
  const sections = page.getByRole("navigation", {
    name: "My profile sections",
    exact: true,
  });
  const peer = (name: string) =>
    sections.getByRole("link", { name, exact: true });
  for (const name of [
    "Experience",
    "Skills",
    "Education",
    "Languages",
    "Personal details",
    "Resume",
  ])
    await expect(peer(name)).toBeVisible();
  await expect(peer("Experience")).toHaveAttribute("aria-current", "page");
  for (const [hash, label] of [
    ["profile-personal", "Personal details"],
    ["profile-skills", "Skills"],
    ["profile-education", "Education"],
    ["profile-languages", "Languages"],
    ["profile-experience", "Experience"],
    ["profile-resume-editor", "Resume"],
  ]) {
    await page.goto(`/profile#${hash}`);
    await expect(peer(label!)).toHaveAttribute("aria-current", "page");
    await expect(
      page.getByRole("heading", { name: label!, level: 1, exact: true }),
    ).toBeVisible();
  }
  await page.goto("/profile?section=skills#profile-personal");
  await expect(peer("Skills")).toHaveAttribute("aria-current", "page");
  await expect(
    page.getByRole("heading", { name: "Skills", level: 1, exact: true }),
  ).toBeVisible();
  await peer("Experience").click();
  await expect(
    page.getByRole("textbox", { name: "Full name", exact: true }),
  ).toHaveCount(0);
  const original = await canonical();
  const originalIds = original.profile.resume.experience_entries.map(
    (role) => ({ id: role.id, achievements: role.achievement_ids }),
  );
  await page
    .getByRole("textbox", { name: "Position summary (optional)", exact: true })
    .fill("Owned the service recovery roadmap and its review process.");
  let saved = await save();
  expect(saved.profile.resume.experience_entries[0]!.summary).toBe(
    "Owned the service recovery roadmap and its review process.",
  );
  expect(
    saved.profile.resume.experience_entries.map((role) => ({
      id: role.id,
      achievements: role.achievement_ids,
    })),
  ).toEqual(originalIds);

  for (const label of ["Start month", "End month"]) {
    await page.getByRole("combobox", { name: label, exact: true }).click();
    await page.getByRole("option", { name: "Sep", exact: true }).click();
  }
  saved = await save();
  expect(saved.profile.resume.experience_entries[0]!.date_range).toContain(
    "Sep",
  );
  for (const viewport of [
    { width: 1440, height: 1000 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    for (const label of ["Start month", "End month"]) {
      const value = page
        .getByRole("combobox", { name: label, exact: true })
        .locator('[data-slot="select-value"]');
      await expect(value).toHaveText("Sep");
      const geometry = await value.evaluate((element) => {
        const text = document.createRange();
        text.selectNodeContents(element);
        return {
          textWidth: text.getBoundingClientRect().width,
          width: element.clientWidth,
          scrollWidth: element.scrollWidth,
        };
      });
      expect(geometry.textWidth).toBeLessThanOrEqual(geometry.width + 1);
      expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.width);
    }
    const datePath = testInfo.outputPath(
      `profile-date-range-selected-${viewport.width}.png`,
    );
    await page
      .locator(".date-range-field:visible")
      .screenshot({ path: datePath });
    await testInfo.attach(`profile-date-range-selected-${viewport.width}`, {
      contentType: "image/png",
      path: datePath,
    });
  }
  await page.setViewportSize({ width: 1440, height: 1000 });

  await page.getByRole("button", { name: "Add role", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Title", exact: true })
    .fill("Synthetic Recovery Lead");
  await page
    .getByRole("textbox", { name: "Company", exact: true })
    .fill("Synthetic New Company");
  await page
    .getByRole("textbox", { name: "Position summary (optional)", exact: true })
    .fill("Created an explicit recovery practice.");
  await page
    .getByRole("button", { name: "Add achievement", exact: true })
    .click();
  const achievementText =
    "Established a versioned recovery practice with an inspectable review record.";
  await page
    .getByRole("textbox", { name: "Achievement 1", exact: true })
    .fill(achievementText);
  saved = await save();
  const added = saved.profile.resume.experience_entries.find(
    (role) => role.title === "Synthetic Recovery Lead",
  )!;
  expect(added.id).toBeTruthy();
  expect(added.achievement_ids).toHaveLength(1);
  expect(added.achievement_ids[0]).toBeTruthy();
  const wording = await json<Library>(api, "get", "/v1/profile/wording");
  const addedLibraryRole = wording.roles.find(
    (role) => role.role_id === added.id,
  )!;
  expect(
    addedLibraryRole.achievements.map((row) => row.achievement_id),
  ).toEqual(added.achievement_ids);

  const achievementCard = page.getByRole("group", {
    name: "Achievement 1",
    exact: true,
  });
  const facts = achievementCard
    .locator("summary")
    .filter({ hasText: /^Edit facts$/ });
  // A newly added achievement starts with its facts editor open. Inspect the
  // collapsed reading state after saving, whether or not the editor remounted.
  if (
    (await achievementCard
      .locator(".profile-achievement-source")
      .getAttribute("open")) !== null
  )
    await facts.click();
  const authored = achievementCard.getByRole("article", {
    name: "Current wording",
    exact: true,
  });
  await expect(authored.locator(".profile-wording-text")).toHaveText(
    achievementText,
  );
  await expect(achievementCard.locator(".profile-wording-text")).toHaveCount(1);
  await expect(
    achievementCard.getByRole("textbox", {
      name: "Achievement 1",
      exact: true,
    }),
  ).toBeHidden();
  await expect(
    achievementCard.getByRole("checkbox", {
      name: "Include in coaching",
      exact: true,
    }),
  ).toBeHidden();
  for (const viewport of [
    { width: 1440, height: 1000 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    await expect(
      authored.getByRole("button", { name: "Edit wording", exact: true }),
    ).toBeEnabled();
    const geometry = await achievementCard.evaluate((element) => ({
      width: element.clientWidth,
      scrollWidth: element.scrollWidth,
    }));
    expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.width);
    await testInfo.attach(`achievement-saved-wording-${viewport.width}`, {
      contentType: "image/png",
      body: await achievementCard.screenshot(),
    });
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await facts.click();
  await expect(
    achievementCard.getByRole("textbox", {
      name: "Achievement 1",
      exact: true,
    }),
  ).toHaveValue(achievementText);
  await expect(achievementCard).toContainText(
    "Saving facts updates this achievement’s source",
  );
  await testInfo.attach("achievement-edit-facts", {
    contentType: "image/png",
    body: await achievementCard.screenshot(),
  });
  await facts.click();
  const options = achievementCard
    .locator("summary")
    .filter({ hasText: /^Achievement options$/ });
  await options.click();
  await expect(
    achievementCard.getByRole("checkbox", {
      name: "Include in coaching",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    achievementCard.getByRole("button", {
      name: "Remove achievement 1",
      exact: true,
    }),
  ).toBeVisible();
  await options.click();
  await authored
    .getByRole("button", { name: "Edit wording", exact: true })
    .click();
  const firstDraft =
    "Established a versioned recovery practice and kept its reviewed operating record.";
  const finalDraft =
    "Established a versioned recovery practice with a reviewed operating record.";
  // Capture identity before typing so the immediate edit/reload race stays real.
  const guardedDocument = await page.evaluateHandle(() => document);
  try {
    const dismissals: Promise<
      | { type: string; acknowledged: true }
      | { type: string; acknowledged: false; error: unknown }
    >[] = [];
    const protectPendingCopy = (dialog: Dialog) => {
      const type = dialog.type();
      dismissals.push(dialog.dismiss().then(
        () => ({ type, acknowledged: true as const }),
        (error: unknown) => ({ type, acknowledged: false as const, error }),
      ));
    };
    await authored
      .getByRole("textbox", { name: "Wording text", exact: true })
      .fill(firstDraft);
    let reloadFailed = false;
    let reloadFailure: unknown;
    page.on("dialog", protectPendingCopy);
    try {
      await page.reload();
    } catch (error) {
      reloadFailed = true;
      reloadFailure = error;
    } finally {
      page.off("dialog", protectPendingCopy);
    }
    const dismissed = await Promise.all(dismissals);
    if (dismissed.length === 0 && reloadFailed) throw reloadFailure;
    const blockedReload = dismissed.length > 0;
    if (blockedReload) {
      expect(dismissed).toHaveLength(1);
      const dismissal = dismissed[0]!;
      if (!dismissal.acknowledged) throw dismissal.error;
      expect(dismissal.type).toBe("beforeunload");
      expect(
        await page.evaluate((original) => original === document, guardedDocument),
        "Acknowledged cancellation must preserve the original document",
      ).toBe(true);
      await expect(
        authored.getByRole("textbox", { name: "Wording text", exact: true }),
      ).toHaveValue(firstDraft);
      await expect(
        authored.getByText("Saving recovery copy…", { exact: true }),
      ).toHaveCount(0);
      expect(
        await browserStorage(page),
        "The real durable copy contains the latest text before a confirmed reload",
      ).toContain(firstDraft);
      if (reloadFailed) {
        expect(
          reloadFailure instanceof errors.TimeoutError ||
            /net::ERR_ABORTED|Navigation.*interrupted/.test(String(reloadFailure)),
          "Only the proven canceled reload may report an abort or navigation timeout",
        ).toBe(true);
      }
    }
    await testInfo.attach("wording-reload-protection", {
      contentType: "application/json",
      body: JSON.stringify({
        promptCount: dismissed.length,
        dismissalAcknowledged: blockedReload,
        originalDocumentPreserved: blockedReload ? true : null,
        reloadErrorName: reloadFailure instanceof Error ? reloadFailure.name : null,
      }),
    });
    if (blockedReload) await page.reload();
  } finally {
    await guardedDocument.dispose();
  }
  await expect(
    authored.getByRole("button", {
      name: "Restore unfinished edit",
      exact: true,
    }),
  ).toBeVisible();
  await testInfo.attach("achievement-wording-recovery", {
    contentType: "image/png",
    body: await achievementCard.screenshot(),
  });
  await authored
    .getByRole("button", { name: "Restore unfinished edit", exact: true })
    .click();
  await expect(
    authored.getByRole("textbox", { name: "Wording text", exact: true }),
  ).toHaveValue(firstDraft);
  for (const viewport of [
    { width: 1440, height: 1000 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    const geometry = await authored
      .getByRole("textbox", { name: "Wording text", exact: true })
      .evaluate((element) => {
        const editor = element.getBoundingClientRect();
        const label = element.closest("label")!.getBoundingClientRect();
        return {
          editorWidth: editor.width,
          labelWidth: label.width,
          editorLeft: editor.left,
          labelLeft: label.left,
        };
      });
    expect(
      Math.abs(geometry.editorLeft - geometry.labelLeft),
    ).toBeLessThanOrEqual(1);
    expect(
      Math.abs(geometry.editorWidth - geometry.labelWidth),
    ).toBeLessThanOrEqual(1);
    await testInfo.attach(
      viewport.width === 1440
        ? "achievement-wording-edit"
        : `achievement-wording-edit-${viewport.width}`,
      {
        contentType: "image/png",
        body: await achievementCard.screenshot({ animations: "disabled" }),
      },
    );
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await authored
    .getByRole("button", { name: "Discard edit", exact: true })
    .click();
  await expect(
    authored.getByText(achievementText, { exact: true }),
  ).toBeVisible();
  await authored
    .getByRole("button", { name: "Undo discarded edit", exact: true })
    .click();
  await expect(
    authored.getByRole("textbox", { name: "Wording text", exact: true }),
  ).toHaveValue(firstDraft);
  await authored
    .getByRole("button", { name: "Save wording draft", exact: true })
    .click();
  const proposal = page.getByRole("article", {
    name: "Proposed revision 1",
    exact: true,
  });
  await expect(proposal.locator(".profile-wording-text")).toHaveText(
    firstDraft,
  );
  await expect(authored.locator(".profile-wording-text")).toHaveText(
    achievementText,
  );
  await testInfo.attach("achievement-proposed-revision", {
    contentType: "image/png",
    body: await achievementCard.screenshot(),
  });
  let proposalLibrary = await json<Library>(api, "get", "/v1/profile/wording");
  const proposed = proposalLibrary.variants.find(
    (variant) => variant.text === firstDraft,
  )!;
  expect(proposed).toMatchObject({
    status: "pending",
    approval_id: null,
    achievement_id: added.achievement_ids[0],
  });
  expect(
    proposalLibrary.variants.find(
      (variant) =>
        variant.variant_id ===
        addedLibraryRole.achievements[0]!.baseline_variant_id,
    ),
  ).toMatchObject({ status: "approved", text: achievementText });
  expect(
    (await canonical()).profile.resume.experience_entries.find(
      (role) => role.id === added.id,
    )!.bullets,
  ).toEqual([achievementText]);
  await proposal
    .getByRole("button", { name: "Edit draft", exact: true })
    .click();
  await proposal
    .getByRole("textbox", { name: "Wording text", exact: true })
    .fill(finalDraft);
  await proposal
    .getByRole("button", { name: "Save wording draft", exact: true })
    .click();
  await expect(proposal.locator(".profile-wording-text")).toHaveText(
    finalDraft,
  );
  proposalLibrary = await json<Library>(api, "get", "/v1/profile/wording");
  expect(
    proposalLibrary.variants.find(
      (variant) => variant.variant_id === proposed.variant_id,
    ),
  ).toMatchObject({
    revision: proposed.revision + 1,
    status: "pending",
    text: finalDraft,
    approval_id: null,
  });
  await proposal
    .getByRole("button", { name: "Approve exact wording", exact: true })
    .click();
  await expect
    .poll(
      async () =>
        (await json<Library>(api, "get", "/v1/profile/wording")).variants.find(
          (variant) => variant.variant_id === proposed.variant_id,
        )!.status,
    )
    .toBe("approved");
  const approvedLibrary = await json<Library>(api, "get", "/v1/profile/wording");
  const approvedRole = approvedLibrary.roles.find((role) => role.role_id === added.id)!;
  const approvedVariant = approvedLibrary.variants.find((variant) => variant.variant_id === proposed.variant_id)!;
  expect(approvedRole.achievements[0]).toEqual({
    ...addedLibraryRole.achievements[0],
    current_wording: {
      status: "current", variant_id: approvedVariant.variant_id, approval_id: approvedVariant.approval_id,
    },
  });
  const revisions = await json<{
    revisions: { revision: number; text: string }[];
  }>(api, "get", `/v1/profile/wording/${proposed.variant_id}/history`);
  expect(revisions.revisions.map((revision) => revision.text)).toEqual(
    expect.arrayContaining([firstDraft, finalDraft]),
  );
  const earlierWordings = achievementCard.locator(".profile-wording-history");
  await earlierWordings.locator("summary").first().click();
  await expect(
    earlierWordings.getByRole("article", { name: "Earlier wording 1", exact: true })
      .locator(".profile-wording-text"),
  ).toHaveText(achievementText);
  const accepted = achievementCard.getByRole("article", {
    name: "Current wording",
    exact: true,
  });
  await expect(accepted.locator(".profile-wording-text")).toHaveText(finalDraft);
  await accepted
    .locator("summary")
    .filter({ hasText: /^Approval and history$/ })
    .click();
  await expect(accepted.getByText(firstDraft, { exact: true })).toBeVisible();
  await expect(
    accepted.getByRole("button", {
      name: "Restore text as draft",
      exact: true,
    }),
  ).toBeVisible();
  await testInfo.attach("achievement-approved-wording-history", {
    contentType: "image/png",
    body: await achievementCard.screenshot(),
  });
  await earlierWordings.locator("summary").first().click();
  expect(
    (await canonical()).profile.resume.experience_entries.find(
      (role) => role.id === added.id,
    )!.bullets,
  ).toEqual([achievementText]);

  await page
    .locator("summary:visible")
    .filter({ hasText: /^Achievement options$/ })
    .click();
  await page
    .getByRole("button", { name: "Remove achievement 1", exact: true })
    .click();
  await save();
  await page.reload();
  await page
    .locator("summary")
    .filter({ hasText: /^Restore removed experience$/ })
    .click();
  const removedAchievement = page
    .locator("li")
    .filter({ hasText: achievementText });
  await removedAchievement
    .getByRole("button", { name: "Restore achievement", exact: true })
    .click();
  await expect
    .poll(
      async () =>
        (await canonical()).profile.resume.experience_entries.find(
          (role) => role.id === added.id,
        )!.achievement_ids,
    )
    .toEqual(added.achievement_ids);
  await page.reload();
  await page
    .getByRole("navigation", { name: "Career roles", exact: true })
    .getByRole("button")
    .filter({ hasText: "Synthetic Recovery Lead" })
    .click();
  await page
    .locator("summary:visible")
    .filter({ hasText: /^Edit facts$/ })
    .click();
  await expect(
    page.getByRole("textbox", { name: "Achievement 1", exact: true }),
  ).toHaveValue(achievementText);
  await page
    .getByRole("button", { name: "Remove experience", exact: true })
    .click();
  await save();
  await page.reload();
  expect(
    (await canonical()).profile.resume.experience_entries.some(
      (role) => role.id === added.id,
    ),
  ).toBe(false);
  await page
    .locator("summary")
    .filter({ hasText: /^Restore removed experience$/ })
    .click();
  const removedRole = page
    .locator("li")
    .filter({ hasText: "Synthetic Recovery Lead · Synthetic New Company" });
  await removedRole
    .getByRole("button", { name: "Restore role", exact: true })
    .click();
  await expect
    .poll(async () =>
      (await canonical()).profile.resume.experience_entries.find(
        (role) => role.id === added.id,
      ),
    )
    .toEqual(added);
  const restoredLibrary = await json<Library>(
    api,
    "get",
    "/v1/profile/wording",
  );
  expect(
    restoredLibrary.roles.find((role) => role.role_id === added.id),
  ).toEqual(approvedRole);
  expect(
    restoredLibrary.variants.find((variant) => variant.variant_id === proposed.variant_id),
  ).toEqual(approvedVariant);
  expect(
    restoredLibrary.variants.find(
      (variant) =>
        variant.variant_id ===
        addedLibraryRole.achievements[0]!.baseline_variant_id,
    )?.text,
  ).toBe(achievementText);

  await peer("Skills").click();
  await expect(peer("Skills")).toHaveAttribute("aria-current", "page");
  await expect(
    page.getByRole("textbox", { name: "Title", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("textbox", { name: "Label", exact: true }),
  ).toHaveCount(0);
  const originalCategory = original.profile.resume.skill_categories[0]!;
  const groupTitle = page
    .getByRole("group", { name: originalCategory.label, exact: true })
    .getByRole("textbox", { name: "Skill group title", exact: true });
  const renamedTitle = "Engineering & Recovery";
  const autosavedTitle = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/v1/profile" &&
      response.request().method() === "PATCH",
  );
  await groupTitle.focus();
  await groupTitle.press("ControlOrMeta+A");
  await groupTitle.pressSequentially(renamedTitle);
  const renamedCategory = page.getByRole("group", {
    name: renamedTitle,
    exact: true,
  });
  await expect(
    renamedCategory.getByRole("textbox", { name: "Skill group title", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(
    renamedCategory.getByRole("button", { name: "Remove skill category", exact: true }),
  ).toBeFocused();
  const titleResponse = await autosavedTitle;
  expect(titleResponse.status(), await titleResponse.text()).toBe(200);
  saved = await canonical();
  expect(
    saved.profile.resume.skill_categories.find((item) => item.id === originalCategory.id),
  ).toEqual({ ...originalCategory, label: renamedTitle });
  await page.reload();
  for (const viewport of [
    { width: 1440, height: 1000 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    await expect(
      renamedCategory.getByRole("textbox", { name: "Skill group title", exact: true }),
    ).toHaveValue(renamedTitle);
    const geometry = await renamedCategory.evaluate((element) => ({
      width: element.clientWidth,
      scrollWidth: element.scrollWidth,
    }));
    expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.width);
    await testInfo.attach(`skill-group-title-${viewport.width}`, {
      contentType: "image/png",
      body: await page.locator("#profile-skills").screenshot({ animations: "disabled" }),
    });
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page
    .getByRole("button", { name: "Add skill category", exact: true })
    .click();
  const category = page.getByRole("group", {
    name: "Skill category 2",
    exact: true,
  });
  await category
    .getByRole("textbox", { name: "Skill group title", exact: true })
    .fill("Synthetic Recovery Skills");
  const namedCategory = page.getByRole("group", {
    name: "Synthetic Recovery Skills",
    exact: true,
  });
  await namedCategory
    .getByRole("textbox", { name: "Skill 1", exact: true })
    .fill("Recovery review");
  saved = await save();
  const categoryId = saved.profile.resume.skill_categories.find(
    (item) => item.label === "Synthetic Recovery Skills",
  )!.id;
  await page.reload();
  await expect(
    namedCategory.getByRole("textbox", { name: "Skill 1", exact: true }),
  ).toHaveValue("Recovery review");
  await namedCategory
    .getByRole("textbox", { name: "Skill 1", exact: true })
    .fill("Recovery review and provenance");
  await namedCategory.getByRole("button", { name: "Add skill", exact: true }).click();
  await namedCategory
    .getByRole("textbox", { name: "Skill 2", exact: true })
    .fill("Synthetic incident protocols");
  saved = await save();
  expect(
    saved.profile.resume.skill_categories.find(
      (item) => item.id === categoryId,
    )!.items,
  ).toEqual(["Recovery review and provenance", "Synthetic incident protocols"]);
  await namedCategory
    .getByRole("button", { name: "Remove skill 2", exact: true })
    .click();
  saved = await save();
  expect(
    saved.profile.resume.skill_categories.find(
      (item) => item.id === categoryId,
    )!.items,
  ).toEqual(["Recovery review and provenance"]);
  await namedCategory
    .getByRole("button", { name: "Remove skill category", exact: true })
    .click();
  saved = await save();
  expect(
    saved.profile.resume.skill_categories.some(
      (item) => item.id === categoryId,
    ),
  ).toBe(false);

  await peer("Languages").click();
  await page.getByRole("button", { name: "Add language", exact: true }).click();
  const languageRow = page.getByRole("group", { name: "Language 1", exact: true });
  const languageSaved = page.waitForResponse(async (response) => new URL(response.url()).pathname === "/v1/profile" && response.request().method() === "PATCH" && response.status() === 200 && (await response.json()).profile?.resume?.language_entries[0]?.proficiency === "Professional working proficiency");
  await languageRow.getByRole("textbox", { name: "Language", exact: true }).fill("English");
  await languageRow.getByRole("textbox", { name: "Proficiency", exact: true }).fill("Professional working proficiency");
  expect((await languageSaved).status()).toBe(200);
  saved = await canonical();
  const languageId = saved.profile.resume.language_entries[0]!.id;
  expect(languageId).toBeTruthy();
  await page.reload();
  await expect(languageRow.getByRole("textbox", { name: "Language", exact: true })).toHaveValue("English");
  const proficiencySaved = page.waitForResponse(async (response) => new URL(response.url()).pathname === "/v1/profile" && response.request().method() === "PATCH" && response.status() === 200 && (await response.json()).profile?.resume?.language_entries[0]?.proficiency === "Full professional proficiency");
  await languageRow.getByRole("textbox", { name: "Proficiency", exact: true }).fill("Full professional proficiency");
  expect((await proficiencySaved).status()).toBe(200);
  saved = await canonical();
  expect(saved.profile.resume.language_entries).toEqual([{ id: languageId, language: "English", proficiency: "Full professional proficiency" }]);
  await page.getByRole("button", { name: "Add language", exact: true }).click();
  const secondLanguageSaved = page.waitForResponse(async (response) => new URL(response.url()).pathname === "/v1/profile" && response.request().method() === "PATCH" && response.status() === 200 && (await response.json()).profile?.resume?.language_entries[1]?.language === "French");
  await page.getByRole("group", { name: "Language 2", exact: true }).getByRole("textbox", { name: "Language", exact: true }).fill("French");
  expect((await secondLanguageSaved).status()).toBe(200);
  const removedLanguageSaved = page.waitForResponse(async (response) => new URL(response.url()).pathname === "/v1/profile" && response.request().method() === "PATCH" && response.status() === 200 && (await response.json()).profile?.resume?.language_entries.length === 1);
  await page.getByRole("button", { name: "Remove language 2", exact: true }).click();
  expect((await removedLanguageSaved).status()).toBe(200);
  saved = await canonical();
  expect(saved.profile.resume.language_entries).toEqual([{ id: languageId, language: "English", proficiency: "Full professional proficiency" }]);
  await testInfo.attach("profile-language-autosave", { contentType: "image/png", body: await page.locator("#profile-languages").screenshot() });
  await peer("Resume").click();
  const baselineEditor = page.getByRole("textbox", { name: "Baseline resume editor editor", exact: true });
  await expect(baselineEditor).toContainText("English");
  await expect(baselineEditor).toContainText("Full professional proficiency");
  const baselinePreview = await api.get("/v1/profile/preview.html");
  expect(baselinePreview.status(), await baselinePreview.text()).toBe(200);
  expect(await baselinePreview.text()).toContain("Full professional proficiency");

  await peer("Education").click();
  await page
    .getByRole("button", { name: "Add education", exact: true })
    .click();
  const education = page.getByRole("group", {
    name: "Education 2",
    exact: true,
  });
  await education
    .getByRole("textbox", { name: "Degree", exact: true })
    .fill("Synthetic Recovery Certificate");
  const namedEducation = page.getByRole("group", {
    name: "Synthetic Recovery Certificate",
    exact: true,
  });
  await namedEducation
    .getByRole("textbox", { name: "Institution", exact: true })
    .fill("Synthetic Recovery Institute");
  saved = await save();
  const educationId = saved.profile.resume.education_entries.find(
    (item) => item.degree === "Synthetic Recovery Certificate",
  )!.id;
  await page.reload();
  await expect(
    namedEducation.getByRole("textbox", { name: "Institution", exact: true }),
  ).toHaveValue("Synthetic Recovery Institute");
  await namedEducation
    .getByRole("textbox", { name: "Institution", exact: true })
    .fill("Synthetic Updated Institute");
  saved = await save();
  expect(
    saved.profile.resume.education_entries.find(
      (item) => item.id === educationId,
    )!.institution,
  ).toBe("Synthetic Updated Institute");
  await namedEducation
    .getByRole("button", { name: "Remove education", exact: true })
    .click();
  saved = await save();
  expect(
    saved.profile.resume.education_entries.some(
      (item) => item.id === educationId,
    ),
  ).toBe(false);
  await peer("Experience").click();
  await testInfo.attach("profile-peer-sections-and-restored-experience", {
    contentType: "image/png",
    body: await page.screenshot(),
  });
  expect(
    saved.profile.resume.experience_entries
      .filter((role) => originalIds.some((row) => row.id === role.id))
      .map((role) => ({ id: role.id, achievements: role.achievement_ids })),
  ).toEqual(originalIds);
  expect(
    originalLibrary.roles
      .flatMap((role) => role.achievements)
      .map((row) => row.achievement_id),
  ).toEqual(originalIds.flatMap((role) => role.achievements));
  expect(
    app.external.calls
      .slice(callsBefore)
      .filter((call) => call.path === "/model"),
  ).toEqual([]);
  expect(
    (
      await json<{ runs: unknown[] }>(
        api,
        "get",
        "/v1/action-runs?action=fit.refresh",
      )
    ).runs,
  ).toEqual([]);
});

test("a saved legacy resume previews and exports through the current default template", async ({ api, app, page }) => {
  await createBaseline(api);
  const before = await json<Profile>(api, "get", "/v1/profile");
  const legacyTemplate = "{% raw %}Synthetic retained template{% endraw %}";
  const saved = await json<Profile & { templateText: string }>(api, "patch", "/v1/profile", {
    expectedProfileVersion: before.profileVersion, templateText: legacyTemplate,
  });
  const templates = () => json<{ defaultTemplate: unknown; preferenceRevision: number }>(api, "get", "/v1/resume-templates");
  expect(await templates()).toMatchObject({ defaultTemplate: null, preferenceRevision: 0 });

  await page.goto("/profile?section=resume");
  const editor = page.getByRole("region", { name: "Baseline resume editor", exact: true });
  const content = editor.getByRole("textbox", { name: "Baseline resume editor editor", exact: true });
  await expect(content).toContainText("Synthetic Candidate");
  await expect(content).toContainText(before.profile.resume.experience_entries[0]!.bullets[0]!);
  await expect(content).not.toContainText("Synthetic retained template");
  const download = page.waitForEvent("download");
  await editor.getByRole("button", { name: "Export PDF", exact: true }).click();
  const exported = await readFile((await (await download).path())!);
  expect((await app.inspectPdf(exported)).text).toContain("Synthetic Candidate");

  const previewPdf = await api.get("/v1/profile/preview.pdf");
  expect(previewPdf.status()).toBe(200);
  expect((await app.inspectPdf(await previewPdf.body())).text).toContain("Synthetic Candidate");
  const after = await json<Profile & { templateText: string }>(api, "get", "/v1/profile");
  expect(after.profileVersion).toBe(saved.profileVersion);
  expect(after.templateText).toBe(legacyTemplate);
  expect(after.profile).toEqual(before.profile);
  expect(await templates()).toMatchObject({ defaultTemplate: null, preferenceRevision: 0 });
  expect(app.external.calls).toHaveLength(0);
});

test("expanded Profile transfer import coaching and source tools keep readable insets and unchanged canonical data on desktop and mobile", async ({ api, app, page }, testInfo) => {
  await createBaseline(api);
  const saved = await json<Profile>(api, "get", "/v1/profile");
  const callsBefore = app.external.calls.length;
  const writes: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.origin === app.baseURL && url.pathname.startsWith("/v1/profile")
      && ["POST", "PUT", "PATCH", "DELETE"].includes(request.method())) writes.push(`${request.method()} ${url.pathname}`);
  });
  const expectInsets = async (panel: Locator, title: Locator) => {
    await expectPanelInsets(panel, title, 16);
    expect(await panel.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  };

  for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await page.goto("/profile?section=education");
    await expect(page.getByRole("heading", { name: "Education", level: 1, exact: true })).toBeVisible();
    const transferDisclosure = page.locator(".profile-transfer-tools");
    await transferDisclosure.locator("summary").click();
    const transfer = page.getByRole("region", { name: "Transfer browser-held Profile sources", exact: true });
    const transferTitle = transfer.getByRole("heading", { name: "Transfer browser-held Profile sources", exact: true });
    await expect(transferTitle).toBeVisible();
    await expectInsets(transfer, transferTitle);
    const actions = transfer.locator(".profile-transfer-panel__actions");
    expect(await actions.evaluate((element) => {
      const style = getComputedStyle(element);
      return Number.parseFloat(style.borderTopWidth) + Number.parseFloat(style.borderBottomWidth);
    })).toBe(0);
    const beforeInspection = await browserStorage(page);
    await transfer.getByRole("button", { name: "Inspect browser sources", exact: true }).click();
    await expect(transfer.getByRole("status")).toContainText("0 attachment(s) found");
    await expect(transfer.getByRole("button", { name: "Export browser source bundle", exact: true })).toBeEnabled();
    expect(await browserStorage(page)).toBe(beforeInspection);
    await expectInsets(transfer, transferTitle);
    const actionBounds = (await actions.boundingBox())!;
    const titleBounds = (await transferTitle.boundingBox())!;
    expect(Math.abs(actionBounds.x - titleBounds.x)).toBeLessThan(1);
    await testInfo.attach(`profile-transfer-expanded-${viewport.width}`, { contentType: "image/png", body: await transferDisclosure.screenshot() });

    await page.getByRole("navigation", { name: "My profile sections", exact: true }).getByRole("link", { name: "Experience", exact: true }).click();
    const secondary = page.locator(".profile-secondary-tools");
    await secondary.locator("summary").click();
    const coaching = secondary.locator(".profile-coaching-panel");
    await expect(coaching.getByText("Required bullet coaching", { exact: true })).toBeVisible();
    await expect(secondary.getByRole("link", { name: "Import resume", exact: true })).toBeVisible();
    await expectInsets(coaching, coaching.locator("[data-slot='card-title']"));
    const coachingHeader = coaching.locator("[data-slot='card-header']");
    const descriptionBounds = (await coachingHeader.locator("[data-slot='card-description']").boundingBox())!;
    const inspectBounds = (await coachingHeader.getByRole("button", { name: "Inspect Required bullets", exact: true }).boundingBox())!;
    expect(inspectBounds.x >= descriptionBounds.x + descriptionBounds.width
      || inspectBounds.y >= descriptionBounds.y + descriptionBounds.height).toBe(true);
    await testInfo.attach(`profile-coaching-expanded-${viewport.width}`, { contentType: "image/png", body: await secondary.screenshot() });
    await secondary.getByRole("link", { name: "Import resume", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Choose your source resume", exact: true })).toBeVisible();
    const upload = page.locator(".resume-import-step--upload");
    await expectInsets(upload, upload.getByRole("heading", { name: "Choose your source resume", exact: true }));

    await page.goto("/profile?section=resume");
    const templates = page.locator(".profile-resume-template-tools");
    await templates.locator("summary").click();
    await expect(templates.getByRole("group", { name: "Template settings", exact: true })).toBeVisible();
    const templateBounds = (await templates.boundingBox())!;
    const settingsBounds = (await templates.getByRole("group", { name: "Template settings", exact: true }).boundingBox())!;
    expect(settingsBounds.x - templateBounds.x).toBeGreaterThanOrEqual(16);
    expect(templateBounds.x + templateBounds.width - settingsBounds.x - settingsBounds.width).toBeGreaterThanOrEqual(16);

    await page.getByRole("button", { name: "Document and Profile data", exact: true }).click();
    const dataPane = page.locator(".profile-peer-data");
    const career = dataPane.getByRole("navigation", { name: "Career roles", exact: true });
    const selectedRole = dataPane.locator(".profile-selected-experience");
    await expect(career).toBeVisible();
    await expect(selectedRole).toBeVisible();
    const careerBounds = (await career.boundingBox())!;
    const selectedBounds = (await selectedRole.boundingBox())!;
    expect(selectedBounds.y).toBeGreaterThanOrEqual(careerBounds.y + careerBounds.height);
    // Other roles stay mounted with `hidden` to preserve their editor state.
    // Expand the selected role's histories without targeting retained editors.
    const activeRole = selectedRole.locator(".experience-repeat-section:not([hidden])");
    await expect(activeRole).toHaveCount(1);
    const currentWordings = activeRole.getByRole("article", { name: "Current wording", exact: true });
    await expect(currentWordings).toHaveCount(saved.profile.resume.experience_entries[0]!.bullets.length);
    for (const wording of await currentWordings.all()) {
      const history = wording.locator(".profile-wording-audit");
      await expect(history.locator("summary")).toBeVisible();
      await history.locator("summary").click();
      await expect(history).toHaveAttribute("open", "");
    }
    await expect(activeRole.getByText("Loading revisions…", { exact: true })).toHaveCount(0);
    const clipped = await dataPane.evaluate((pane) => {
      const outer = pane.getBoundingClientRect();
      return Array.from(pane.querySelectorAll<HTMLElement>(".profile-selected-experience .profile-achievement, .profile-selected-experience .profile-wording-card, .profile-selected-experience .profile-wording-text, .profile-selected-experience .profile-wording-audit"))
        .filter((element) => {
          const box = element.getBoundingClientRect();
          return box.width > 0 && (element.scrollWidth > element.clientWidth + 1 || box.left < outer.left - 1 || box.right > outer.right + 1);
        }).map((element) => ({ className: element.className, text: element.textContent?.trim().slice(0, 80) }));
    });
    expect(clipped, "Expanded wording and history fit the Profile data pane independently of the paper canvas").toEqual([]);
    await testInfo.attach(`profile-split-inner-pane-${viewport.width}`, { contentType: "image/png", body: await dataPane.screenshot() });

    await page.goto("/evidence-map");
    const sources = page.getByRole("region", { name: "Profile sources", exact: true });
    await expectInsets(sources, sources.getByRole("heading", { name: "Profile sources", exact: true }));
    await sources.locator("summary").filter({ hasText: /^Add supporting source$/ }).click();
    const sourceText = sources.getByRole("textbox", { name: "Source text", exact: true });
    await expect(sourceText).toBeVisible();
    await expect(sourceText).toHaveValue("");
    await expect(sources.getByRole("button", { name: "Add source", exact: true })).toBeVisible();
    await testInfo.attach(`profile-source-form-expanded-${viewport.width}`, { contentType: "image/png", body: await sources.screenshot() });
    for (const title of evidenceMapPanelTitles) {
      const panel = page.getByRole("region", { name: title, exact: true });
      await expectInsets(panel, panel.getByRole("heading", { name: title, exact: true }));
    }
  }
  // User-selected density must govern reused panels in each consuming route.
  // Exercise the public Appearance control rather than editing theme attributes.
  for (const [density, label, inset, gap] of [
    ["compact", "Compact", 16, 8], ["regular", "Regular", 20, 12], ["comfy", "Comfy", 24, 16],
  ] as const) {
    await page.goto("/settings/appearance");
    await page.getByRole("combobox", { name: "Density", exact: true }).click();
    await page.getByRole("option", { name: label, exact: true }).click();
    await expect(page.locator(".app-shell")).toHaveAttribute("data-density", density);
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 1000 });
      for (const route of ["/profile?section=education", "/evidence-map"]) {
        await page.goto(route);
        if (route.startsWith("/profile")) await page.locator(".profile-transfer-tools > summary").click();
        const panels = page.locator(".main .panel-inset");
        await expectPanelTitles(panels, route.startsWith("/profile")
          ? ["Transfer browser-held Profile sources"] : evidenceMapPanelTitles);
        for (const panel of await panels.all()) {
          await expect(panel.getByRole("heading").first()).toBeVisible();
          const geometry = await panel.evaluate((element) => {
            const style = getComputedStyle(element);
            const outer = element.getBoundingClientRect();
            const title = element.querySelector("h2")!.getBoundingClientRect();
            return {
              padding: [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft].map(Number.parseFloat),
              gap: Number.parseFloat(style.rowGap), headingInset: title.left - outer.left,
              contained: element.scrollWidth <= element.clientWidth + 1,
            };
          });
          expect(geometry.padding).toEqual([inset, inset, inset, inset]);
          expect(geometry.gap).toBe(gap);
          expect(geometry.headingInset).toBeGreaterThanOrEqual(inset);
          expect(geometry.contained).toBe(true);
        }
        await testInfo.attach(`panel-density-${density}-${width}-${route.startsWith("/profile") ? "transfer" : "evidence"}`, {
          contentType: "image/png", body: await page.screenshot({ fullPage: true, animations: "disabled" }),
        });
      }
    }
  }
  expect(await json<Profile>(api, "get", "/v1/profile")).toEqual(saved);
  expect(writes).toEqual([]);
  expect(app.external.calls.length).toBe(callsBefore);
});
