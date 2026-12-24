import assert from "node:assert/strict";
import test from "node:test";
import { activate, computeSideChatMetrics, isShellActive } from "../plugins/sidechat-status/web.mjs";

test("isShellActive recognizes running states and remoteWorking", () => {
  assert.equal(isShellActive({ runtime: { status: "running" } }), true);
  assert.equal(isShellActive({ runtime: { status: "preparing" } }), true);
  assert.equal(isShellActive({ runtime: { status: "waiting" } }), true);
  assert.equal(isShellActive({ runtime: { status: "idle" } }), false);
  assert.equal(isShellActive({ runtime: { status: "completed" } }), false);
  assert.equal(isShellActive({ remoteWorking: true, runtime: { status: "idle" } }), true);
});

test("computeSideChatMetrics aggregates running and unseen side chats per parent", () => {
  const shells = [
    {
      environmentId: "env1",
      id: "parent-1",
      lineage: { parentThreadId: null, sideChat: false },
      runtime: { status: "idle" },
    },
    {
      environmentId: "env1",
      id: "side-running-1",
      lineage: { parentThreadId: "parent-1", sideChat: true },
      runtime: { status: "running", updatedAt: "2026-12-24T10:02:00Z" },
      latestRun: { runId: "r1", startedAt: "2026-12-24T10:01:00Z" },
    },
    {
      environmentId: "env1",
      id: "side-running-2",
      lineage: { parentThreadId: "parent-1", sideChat: true },
      runtime: { status: "preparing", updatedAt: "2026-12-24T10:00:30Z" },
      latestRun: { runId: "r2", startedAt: "2026-12-24T10:00:00Z" },
    },
    {
      environmentId: "env1",
      id: "side-done-unseen",
      lineage: { parentThreadId: "parent-1", sideChat: true },
      runtime: { status: "idle" },
      latestRun: { status: "completed", completedAt: "2026-12-24T10:05:00Z" },
      lastVisitedAt: "2026-12-24T10:00:00Z",
    },
    {
      environmentId: "env1",
      id: "side-archived",
      archivedAt: "2026-12-24T09:00:00Z",
      lineage: { parentThreadId: "parent-1", sideChat: true },
      runtime: { status: "running" },
    },
  ];

  const metrics = computeSideChatMetrics(shells);
  const entry = metrics.get("env1:parent-1");
  assert.ok(entry);
  assert.equal(entry.running, 2);
  assert.equal(entry.unseen, 1);
  assert.equal(entry.startedAt, "2026-12-24T10:00:00Z");
});

test("activate promotes settled parent thread and unsettles it once", async () => {
  let resolver = null;
  let shellListener = null;
  let notifyCount = 0;
  const unsettled = [];

  const host = {
    config: { autoUnsettle: true, label: "侧聊中" },
    threads: {
      registerActivityResolver(fn) {
        resolver = fn;
        return () => { resolver = null; };
      },
      notifyActivityChanged() {
        notifyCount += 1;
      },
      subscribeShells(fn) {
        shellListener = fn;
        return () => { shellListener = null; };
      },
      getLastVisitedAt() {
        return null;
      },
      async unsettle(ref) {
        unsettled.push(ref);
        return true;
      },
    },
  };

  const dispose = activate(host);
  const parent = {
    environmentId: "env-a",
    id: "p1",
    settledOverride: "settled",
    runtime: { status: "idle" },
    lineage: { parentThreadId: null, sideChat: false },
  };
  const side = {
    environmentId: "env-a",
    id: "s1",
    runtime: { status: "running" },
    latestRun: { runId: "run-99", startedAt: "2026-12-24T10:00:00Z" },
    lineage: { parentThreadId: "p1", sideChat: true },
  };

  shellListener([parent, side]);
  shellListener([parent, side]); // duplicate tick should not re-unsettle or re-notify

  const res = resolver(parent);
  assert.equal(res.working, true);
  assert.equal(res.onlyWorking, true);
  assert.equal(res.label, "侧聊中");
  assert.equal(res.runningCount, 1);
  assert.equal(unsettled.length, 1);
  assert.deepEqual(unsettled[0], { environmentId: "env-a", threadId: "p1" });
  assert.equal(notifyCount, 1);

  dispose();
  assert.equal(resolver, null);
});
