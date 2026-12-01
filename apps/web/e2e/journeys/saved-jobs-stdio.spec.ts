import { test, expect, json } from "../harness/fixtures.js";

test.use({ features: "jobs" });

type Job = { job_id: string; source_revision: number };
type Reply = {
  error?: unknown;
  result: {
    protocolVersion?: string;
    tools?: { name: string; annotations: { readOnlyHint: boolean } }[];
    isError?: boolean;
    content?: { text: string }[];
    structuredContent?: { jobs?: { job_id: string }[]; total?: number; [field: string]: unknown };
  };
};

test("opt-in stdio shares only bounded visible saved-job metadata from the pinned workspace", async ({ api, app }) => {
  const { databaseInstanceId } = await json<{ databaseInstanceId: string }>(api, "get", "/v1/health");
  const args = ["jobs-mcp", "--database-instance-id", databaseInstanceId];
  const started = await app.cli(args);
  if (process.env["JOBCTRL_E2E_INSTALLED"] === "1" && started.exitCode === 1) {
    // The distributed core deliberately excludes optional Python bridges.
    expect(JSON.parse(started.stderr).error.code).toBe("jobs_mcp_dependency_required");
    expect(started.stdout).toBe("");
    return;
  }
  expect(started.exitCode, started.stderr).toBe(0);
  expect(started.stdout).toBe("");

  const wrongWorkspace = await app.cli(["jobs-mcp", "--database-instance-id", "0".repeat(64)]);
  expect(wrongWorkspace.exitCode).toBe(1);
  expect(JSON.parse(wrongWorkspace.stderr).error.code).toBe("workspace_changed");
  expect(wrongWorkspace.stdout).toBe("");
  const malformedIdentity = await app.cli(["jobs-mcp", "--database-instance-id", "stale"]);
  expect(malformedIdentity.exitCode).toBe(2);

  const first = await json<Job>(api, "post", "/v1/jobs", {
    url: "https://example.com/bridge/test?key=synthetic-secret-url",
    title: "Synthetic Engineer", company: "Example Corp", location: "Example City",
    source_id: "manual", salary: "€70,000", description: "synthetic-private-description",
  });
  const second = await json<Job>(api, "post", "/v1/jobs", {
    url: "https://example.com/bridge/next", title: "Synthetic Engineer (Remote)", company: "Example Other",
  });
  const hidden = await json<Job>(api, "post", "/v1/jobs", {
    url: "https://example.com/bridge/hidden", title: "Synthetic Engineer (Hidden)",
  });
  await json(api, "post", `/v1/jobs/${hidden.job_id}/hide`, {});
  const deleted = await json<Job>(api, "post", "/v1/jobs", {
    url: "https://example.com/bridge/deleted", title: "Synthetic Engineer (Deleted)",
  });
  await json(api, "delete", `/v1/jobs/${deleted.job_id}`);
  const long = await json<Job>(api, "post", "/v1/jobs", {
    url: "https://example.com/bridge/long", title: `${"X".repeat(256)}synthetic-field-tail`,
  });
  const before = await json(api, "get", "/v1/action-runs");
  const result = await app.cli(args, { exchange: async (send) => {
    let count = 0;
    const rpc = async (method: string, params = {}) =>
      await send({ jsonrpc: "2.0", id: ++count, method, params }) as Reply;
    const tool = async (name: string, arguments_: object) =>
      (await rpc("tools/call", { name, arguments: arguments_ })).result;

    const handshake = await rpc("initialize", {
      protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "Synthetic client", version: "1.0" },
    });
    expect(handshake.result.protocolVersion).toBeTruthy();
    await send({ jsonrpc: "2.0", method: "notifications/initialized" }, false);
    const tools = (await rpc("tools/list")).result.tools!;
    expect(tools.map((item) => item.name)).toEqual(["search_jobs", "get_job_detail"]);
    expect(tools.every((item) => item.annotations.readOnlyHint)).toBe(true);

    const list = (await tool("search_jobs", { q: "engineer", limit: 1 })).structuredContent!;
    const next = (await tool("search_jobs", { q: "engineer", limit: 1, offset: 1 })).structuredContent!;
    expect(list.total).toBe(2);
    expect(next.total).toBe(2);
    expect(list.jobs).toHaveLength(1);
    expect(next.jobs).toHaveLength(1);
    const firstItem = list.jobs?.[0];
    const nextItem = next.jobs?.[0];
    if (!firstItem || !nextItem) throw new Error("Each saved-job page must contain one posting.");
    expect([firstItem.job_id, nextItem.job_id].sort()).toEqual([first.job_id, second.job_id].sort());
    expect(Object.keys(firstItem).sort()).toEqual(["company", "job_id", "location", "source_id", "title"]);
    for (const q of ["synthetic-secret-url", "synthetic-private-description", "synthetic-field-tail"]) {
      expect((await tool("search_jobs", { q })).structuredContent?.total).toBe(0);
    }
    const detail = await tool("get_job_detail", { job_id: first.job_id });
    expect(detail.structuredContent).toEqual({
      job_id: first.job_id, source_revision: first.source_revision,
      title: "Synthetic Engineer", company: "Example Corp", location: "Example City",
      source_id: "manual", salary: "€70,000", active_state: "unknown", observed_at: expect.any(String),
    });
    expect(JSON.stringify(detail)).not.toContain("synthetic-secret");
    expect(JSON.stringify(detail)).not.toContain("synthetic-private");
    expect((await tool("get_job_detail", { job_id: long.job_id })).structuredContent?.title).toHaveLength(256);
    for (const id of [hidden.job_id, deleted.job_id, "missing"]) {
      expect((await tool("get_job_detail", { job_id: id })).content?.[0]?.text).toBe("The saved job does not exist.");
    }
    for (const args of [{ limit: 26 }, { limit: "1" }, { offset: -1 }, { job_state: "all" }, { q: "q".repeat(121) }]) {
      expect((await tool("search_jobs", args)).isError).toBe(true);
    }
    expect((await tool("delete_job", { job_id: first.job_id })).isError).toBe(true);
  } });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.stringify(await json(api, "get", "/v1/action-runs"))).toBe(JSON.stringify(before));
  const saved = await json<Job>(api, "get", `/v1/jobs/${first.job_id}`);
  expect(saved.source_revision).toBe(first.source_revision);
  expect(app.external.calls).toHaveLength(0);
});
