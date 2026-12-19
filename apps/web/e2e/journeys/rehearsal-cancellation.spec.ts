import { execFileSync } from "node:child_process";
import { test, expect, action, json, terminal } from "../harness/fixtures.js";
import { createBaseline, createPosting, acceptBaseline } from "./core-data.js";

test.use({ atsRehearsalFixture: true });

// Observe only process IDs. Check the original IDs after Stop as a browser
// reparented to the system would disappear from the worker subtree.
function processes() {
  const rows = execFileSync("ps", ["-A", "-o", "pid=,ppid=,stat="], {
    encoding: "utf8",
  });
  const result = new Map<number, number>();
  for (const row of rows.trim().split("\n")) {
    const [pid, parent, state] = row.trim().split(/\s+/);
    if (!state?.startsWith("Z")) result.set(Number(pid), Number(parent));
  }
  return result;
}

function descendants(root: number) {
  const tree = processes();
  const owned = new Set([root]);
  for (const parent of owned) {
    for (const [pid, ppid] of tree) if (parent === ppid) owned.add(pid);
  }
  owned.delete(root);
  return owned;
}

for (const timing of ["reply after Stop", "no reply"] as const) {
  test(`stopping an application rehearsal closes its browser and refuses late page data (${timing})`, async ({
    api,
    app,
    page,
  }) => {
    const { profile } = await createBaseline(api);
    const job = await createPosting(api, "rehearsal-stop");
    await acceptBaseline(api, job.job_id, profile.profileVersion);
    const path = `/v1/jobs/${job.job_id}`;
    const { application } = await json<{
      application: {
        payload: { payloadId: string; payloadSha256: string };
        version: number;
      };
    }>(api, "post", path + "/application/preparation", {
      expectedVersion: 0,
      idempotencyKey: "prepare-browser-rehearsal",
      mode: "browser",
    });
    const before = await json<{ revision: number; description: string }>(
      api,
      "get",
      path,
    );
    expect(before.description).toBeTruthy();
    await page.goto(`/jobs/${job.job_id}`);
    const peer = await page.context().newPage();
    await peer.setContent("<title>Independent synthetic tab</title>");
    const initial = descendants(app.workerPid);
    const offset = app.external.calls.length;
    const run = await action(api, "applications.rehearse", {
      jobId: job.job_id,
      payloadId: application.payload.payloadId,
    });
    const document = await app.external.next({
      match: (call) => call.path === "/ats-document",
    });
    try {
      expect(document.method).toBe("GET");
      const launched = [...descendants(app.workerPid)].filter(
        (pid) => !initial.has(pid),
      );
      expect(launched.length).toBeGreaterThan(1);
      const survivors = () => {
        const current = processes();
        return launched.filter((pid) => current.has(pid));
      };
      await json(api, "post", `/v1/action-runs/${run.runId}/cancel`, {});
      if (timing === "no reply") {
        // The product's document deadline is 20 seconds. Stop must release
        // the renderer even if the destination has sent no headers.
        await expect.poll(survivors, { timeout: 8_000 }).toEqual([]);
      }
      document.raw(
        "<!doctype html><title>Arrived after Stop</title><body>Late synthetic page.</body>",
      );
      expect((await terminal(api, run.runId)).status).toBe("cancelled");
      await expect.poll(survivors).toEqual([]);
      expect(
        app.external.calls
          .slice(offset)
          .filter((call) => call.path === "/model")
          .map((call) => call.body["operation"]),
      ).toEqual([]);
      expect(app.external.sends).toHaveLength(0);
      expect(await json(api, "get", path + "/application")).toMatchObject({
        application: {
          payload: application.payload,
          version: application.version,
          rehearsals: [],
          intent: null,
          receipt: null,
        },
      });
      expect(await json(api, "get", path)).toMatchObject({
        description: before.description,
        revision: before.revision,
      });
      expect(await peer.title()).toBe("Independent synthetic tab");
      await expect(
        page
          .getByText("Synthetic Reliability Engineer", { exact: true })
          .first(),
      ).toBeVisible();
    } finally {
      if (!document.closed) document.disconnect();
      await peer.close();
    }
  });
}
