import { test, expect, json, action, modelCall, terminal } from "../harness/fixtures.js";
import { createBaseline, createPosting, type Posting } from "./core-data.js";

test("preparation history stays readable in the Jobs split pane and mobile Application Resume", async ({
  page,
  api,
  app,
}, testInfo) => {
  await createBaseline(api);
  const posting = await createPosting(api, "preparation-history-layout");
  const run = await action(api, "preparation.run", {
    recipe: "assess", job_ids: [posting.job_id], scope: "selected",
  });
  const held = await modelCall(app, "jobs.role_analysis");
  await json(api, "post", `/v1/action-runs/${run.runId}/cancel`, {});
  expect(await terminal(api, run.runId)).toMatchObject({ status: "cancelled" });
  await expect.poll(() => held.closed).toBe(true);

  for (const [route, width] of [
    [`/jobs/${posting.job_id}`, 1479],
    [`/apply-review?jobKey=${posting.job_id}`, 390],
  ] as const) {
    await page.setViewportSize({ width, height: 1108 });
    await page.goto(route);
    const inspection = page.locator(".job-preparation-inspection:visible");
    await inspection.getByText("Preparation options and history", { exact: true }).click();
    const history = inspection.getByRole("region", { name: "Preparation runs", exact: true });
    const toggle = history.getByRole("button", { name: /^Assess selected jobs/ });
    await expect(history.getByText("Cancelled", { exact: true })).toBeVisible();
    await expect(history.getByRole("button", { name: "Retry unfinished", exact: true })).toBeVisible();
    await toggle.click();
    await expect(history.getByRole("link", { name: "View run details" })).toBeVisible();

    const geometry = await inspection.evaluate((element) => {
      const bounds = (selector: string) => {
        const { left, top, right, bottom } = element.querySelector(selector)!.getBoundingClientRect();
        return { left, top, right, bottom };
      };
      return {
        history: bounds(".preparation-run-list"),
        heading: bounds(".preparation-run-list > h3"),
        row: bounds(".preparation-run-row"),
        toggle: bounds(".preparation-run-row__toggle"),
        name: bounds(".preparation-run-row__name"),
        retry: bounds(".preparation-run-row__summary > button:last-child"),
        tools: bounds(":scope > details > summary"),
      };
    });
    expect(geometry.heading.bottom).toBeLessThan(geometry.row.top);
    expect(geometry.name.top).toBeGreaterThan(geometry.toggle.top);
    expect(geometry.name.bottom).toBeLessThan(geometry.toggle.bottom);
    if (width === 390) {
      expect(geometry.toggle.bottom).toBeLessThan(geometry.retry.top);
    } else {
      expect(geometry.toggle.right <= geometry.retry.left || geometry.toggle.bottom <= geometry.retry.top).toBe(true);
    }
    expect(geometry.retry.right).toBeLessThanOrEqual(geometry.history.right + 1);
    expect(geometry.row.bottom).toBeLessThan(geometry.tools.top);
    await testInfo.attach(`preparation-history-${width}`, {
      contentType: "image/png",
      body: await inspection.screenshot(),
    });
  }
});

test("application tasks retain edits and selection across desktop and mobile navigation", async ({
  page,
  api,
  app,
}, testInfo) => {
  await createBaseline(api);
  const first = await createPosting(api, "workspace-first");
  const second = await json<Posting>(api, "post", "/v1/jobs/capture", {
    url: "https://example.com/jobs/workspace-second",
    title: "Synthetic Product Engineer",
    company: "Synthetic Product Company",
    description: "Develop and maintain product workflows.",
    location: "Remote",
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/jobs?grid=v1&q=synthetic&direction=asc");
  await expect(page.getByRole("row", { name: /Synthetic Reliability Engineer/ })).toBeVisible();
  await page.getByRole("link", { name: "Applications", exact: true }).click();
  const queue = page.getByRole("complementary", {
    name: "Application review queue",
  });
  await expect(queue.getByText("2 applications")).toBeVisible();
  await queue.getByRole("button", { name: /Synthetic Reliability Engineer/ }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get("jobKey")).toBe(first.job_id);

  const preparation = page.getByRole("region", {
    name: "Prepare resume",
    exact: true,
  });
  const options = preparation.getByText("Preparation options and history", {
    exact: true,
  });
  for (const [width, inset] of [
    [1193, 24],
    [390, 16],
  ] as const) {
    await page.setViewportSize({ width, height: 1226 });
    await expect(
      preparation.getByRole("combobox", {
        name: "Resume to prepare",
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      preparation.getByRole("button", { name: "Prepare resume", exact: true }),
    ).toBeVisible();
    const help = preparation.getByRole("button", { name: "Help for Prepare resume", exact: true });
    await expect(help).toBeVisible();
    const geometry = await preparation.evaluate((task) => {
      const card = task.closest(".application-review-workspace")!;
      const tabs = card.querySelector(
        '[aria-label="Application review tasks"]',
      )!;
      const rect = (element: Element) => {
        const bounds = element.getBoundingClientRect();
        return {
          left: bounds.left,
          right: bounds.right,
          top: bounds.top,
          bottom: bounds.bottom,
        };
      };
      const controls = task.querySelector(".job-preparation-task__controls")!;
      return {
        card: rect(card),
        tabs: rect(tabs),
        controls: rect(controls),
        select: rect(controls.querySelector("select")!),
        button: rect(controls.querySelector("button")!),
        help: rect(controls.querySelector('[aria-label="Help for Prepare resume"]')!),
        summary: rect(
          task.querySelector(".job-preparation-inspection > summary")!,
        ),
        notices: Array.from(
          task.querySelectorAll(
            ":scope > [role=status], :scope > [role=alert]",
          ),
        )
          .filter((element) => element.getClientRects().length > 0)
          .map(rect),
      };
    });
    expect(geometry.controls.top - geometry.tabs.bottom).toBeGreaterThanOrEqual(
      15,
    );
    expect(geometry.help.left).toBeGreaterThanOrEqual(geometry.button.right);
    expect(geometry.summary.top - geometry.controls.bottom).toBeGreaterThanOrEqual(
      10,
    );
    for (const bounds of [
      geometry.select,
      geometry.button,
      geometry.help,
      geometry.summary,
      ...geometry.notices,
    ]) {
      expect(bounds.left).toBeGreaterThanOrEqual(
        geometry.card.left + inset - 1,
      );
      expect(bounds.right).toBeLessThanOrEqual(geometry.card.right - inset + 1);
    }

    const explanation = page.getByRole("dialog", { name: "Prepare resume explanation" });
    await expect(explanation).toBeHidden();
    if (width === 390) await help.click();
    else await help.hover();
    await expect(explanation.getByText(/Composes a resume from approved wording/)).toBeVisible();
    if (width === 390) await page.keyboard.press("Escape");
    else await page.mouse.move(0, 0);
    await expect(explanation).toBeHidden();

    await options.click();
    await expect(
      preparation.getByText("No preparation runs recorded.", { exact: true }),
    ).toBeVisible();
    const tools = preparation.getByText("Individual preparation tools", {
      exact: true,
    });
    await tools.click();
    await expect(
      preparation.getByRole("group", {
        name: "Preparation actions",
        exact: true,
      }),
    ).toBeVisible();
    const expanded = await preparation.evaluate((task) => {
      const inspection = task.querySelector(".job-preparation-inspection")!;
      const card = task
        .closest(".application-review-workspace")!
        .getBoundingClientRect();
      const rect = (element: Element) => {
        const bounds = element.getBoundingClientRect();
        return {
          left: bounds.left,
          right: bounds.right,
          top: bounds.top,
          bottom: bounds.bottom,
        };
      };
      return {
        card: { left: card.left, right: card.right },
        option: rect(inspection.querySelector(":scope > label")!),
        history: rect(
          inspection.querySelector('[aria-label="Preparation runs"]')!,
        ),
        toolsSummary: rect(
          inspection.querySelector(":scope > details > summary")!,
        ),
        actions: rect(inspection.querySelector(".preparation-actions")!),
      };
    });
    for (const bounds of [
      expanded.option,
      expanded.history,
      expanded.toolsSummary,
      expanded.actions,
    ]) {
      expect(bounds.left).toBeGreaterThanOrEqual(
        expanded.card.left + inset - 1,
      );
      expect(bounds.right).toBeLessThanOrEqual(expanded.card.right - inset + 1);
    }
    expect(
      expanded.history.top - expanded.option.bottom,
    ).toBeGreaterThanOrEqual(10);
    expect(
      expanded.toolsSummary.top - expanded.history.bottom,
    ).toBeGreaterThanOrEqual(10);
    expect(
      expanded.actions.top - expanded.toolsSummary.bottom,
    ).toBeGreaterThanOrEqual(10);
    await testInfo.attach(`applications-preparation-expanded-${width}`, {
      contentType: "image/png",
      body: await page.screenshot({ animations: "disabled" }),
    });
    await tools.click();
    await options.click();
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await queue
    .getByRole("searchbox", { name: "Filter applications" })
    .fill("product");
  await expect(
    queue.getByRole("button", { name: /Synthetic Product Engineer/ }),
  ).toBeVisible();
  await expect(
    queue.getByRole("button", { name: /Synthetic Reliability Engineer/ }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("heading", {
      name: "Synthetic Reliability Engineer",
      exact: true,
    }),
  ).toBeVisible();
  await queue.getByRole("searchbox", { name: "Filter applications" }).clear();

  await page
    .getByRole("tab", { name: "Screening answers", exact: true })
    .click();
  const attempt = page.getByRole("textbox", {
    name: "Application attempt identifier",
    exact: true,
  });
  const question = page.getByRole("textbox", {
    name: "Exact screening question",
    exact: true,
  });
  const context = page.getByRole("textbox", {
    name: "Question context and constraints",
    exact: true,
  });
  await expect(attempt).toHaveJSProperty("tagName", "INPUT");
  await attempt.fill("synthetic-attempt");
  await question.fill("What would you improve?");
  await context.fill("Keep the response concise.");
  await page
    .getByRole("tab", { name: "Application review", exact: true })
    .click();
  const applicationMode = page.getByRole("combobox", { name: "Application mode", exact: true });
  await expect(applicationMode).toHaveCount(1);
  await applicationMode.selectOption("email");
  await page
    .getByRole("textbox", { name: "Email subject", exact: true })
    .fill("Synthetic review subject");
  await page
    .getByRole("tab", { name: "Screening answers", exact: true })
    .click();
  await expect(attempt).toHaveValue("synthetic-attempt");
  await expect(question).toHaveValue("What would you improve?");
  await expect(context).toHaveValue("Keep the response concise.");
  await page
    .getByRole("tab", { name: "Application review", exact: true })
    .click();
  await expect(applicationMode).toHaveCount(1);
  await expect(applicationMode).toHaveValue("email");
  await expect(
    page.getByRole("textbox", { name: "Email subject", exact: true }),
  ).toHaveValue("Synthetic review subject");
  await expect
    .poll(() => new URL(page.url()).searchParams.get("tab"))
    .toBe("application");
  await testInfo.attach("applications-desktop", {
    contentType: "image/png",
    body: await page.screenshot({ animations: "disabled" }),
  });

  await page.setViewportSize({ width: 390, height: 844 });
  await page
    .getByRole("button", { name: "Choose an application", exact: true })
    .click();
  await queue
    .getByRole("button", { name: /Synthetic Product Engineer/ })
    .click();
  await expect(
    page.getByRole("button", { name: "Choose an application", exact: true }),
  ).toBeFocused();
  await expect
    .poll(() => new URL(page.url()).searchParams.get("jobKey"))
    .toBe(second.job_id);
  await expect(
    page.getByRole("heading", {
      name: "Synthetic Product Engineer",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("tab", { name: "Application review", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  const rememberedHref = await page.getByRole("link", { name: "Open this job in Jobs", exact: true }).getAttribute("href");
  const rememberedJob = new URL(rememberedHref!, page.url());
  expect(rememberedJob.searchParams.get("q")).toBe("synthetic");
  expect(rememberedJob.searchParams.get("direction")).toBe("asc");
  await page.reload();
  await expect(
    page.getByRole("heading", {
      name: "Synthetic Product Engineer",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("tab", { name: "Application review", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("main")).toHaveCount(1);
  const review = page.getByRole("region", { name: "Application status and next action" });
  await expect(review).toContainText("No résumé bound to an application yet");
  await expect(review).toContainText("No current approval");
  await expect(review).toContainText("https://example.com/jobs/workspace-second");

  const openJob = page.getByRole("link", { name: "Open this job in Jobs", exact: true });
  await expect(openJob).toBeVisible();
  await openJob.click();
  await expect.poll(() => new URL(page.url()).pathname).toBe(`/jobs/${second.job_id}`);
  const opened = new URL(page.url());
  expect(opened.searchParams.get("jobTab")).toBe("application");
  await expect(page.getByRole("tab", { name: "Application", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(review).toContainText("https://example.com/jobs/workspace-second");
  await page.goBack();
  await expect.poll(() => new URL(page.url()).searchParams.get("jobKey")).toBe(second.job_id);

  // Each task remains fully visible, readable and tappable without horizontal
  // scrolling, including at the narrowest supported viewport.
  const taskTabs = page.getByRole("tablist", {
    name: "Application review tasks",
  });
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    const geometry = await taskTabs.evaluate((list) => {
      const workspace = list
        .closest(".application-review-workspace")!
        .getBoundingClientRect();
      return Array.from(list.querySelectorAll<HTMLElement>('[role="tab"]')).map(
        (tab) => {
          const bounds = tab.getBoundingClientRect();
          const text = document.createRange();
          text.selectNodeContents(tab);
          return {
            left: bounds.left,
            right: bounds.right,
            top: bounds.top,
            bottom: bounds.bottom,
            width: bounds.width,
            height: bounds.height,
            fontSize: parseFloat(getComputedStyle(tab).fontSize),
            clientWidth: tab.clientWidth,
            scrollWidth: tab.scrollWidth,
            workspaceLeft: workspace.left,
            workspaceRight: workspace.right,
            textRects: Array.from(text.getClientRects(), (rect) => ({
              left: rect.left,
              right: rect.right,
              top: rect.top,
              bottom: rect.bottom,
            })),
          };
        },
      );
    });
    expect(geometry, `three task tabs at ${width}px`).toHaveLength(3);
    for (const tab of geometry) {
      expect(tab.width).toBeGreaterThanOrEqual(72);
      expect(tab.height).toBeGreaterThanOrEqual(44);
      expect(tab.fontSize).toBeGreaterThanOrEqual(14);
      expect(tab.left).toBeGreaterThanOrEqual(tab.workspaceLeft);
      expect(tab.right).toBeLessThanOrEqual(tab.workspaceRight);
      expect(tab.scrollWidth).toBeLessThanOrEqual(tab.clientWidth);
      expect(tab.textRects.length).toBeGreaterThan(0);
      for (const rect of tab.textRects) {
        expect(rect.left).toBeGreaterThanOrEqual(tab.left - 1);
        expect(rect.right).toBeLessThanOrEqual(tab.right + 1);
        expect(rect.top).toBeGreaterThanOrEqual(tab.top - 1);
        expect(rect.bottom).toBeLessThanOrEqual(tab.bottom + 1);
      }
    }
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page
    .getByRole("tab", { name: "Screening answers", exact: true })
    .click();
  await testInfo.attach("applications-screening-mobile", {
    contentType: "image/png",
    body: await page.screenshot({ animations: "disabled" }),
  });
  expect(
    app.external.calls.filter((call) => call.path === "/model"),
  ).toHaveLength(0);
  expect(app.external.sends).toHaveLength(0);
});
