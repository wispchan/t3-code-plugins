import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  createSidecarPool,
  parseSwarmRouteSubpath,
  readDiskSwarmMembersByConversationId,
  rewriteSwarmBoardHiveJs,
  rewriteSwarmBoardIndexHtml,
  supportsRegisterHooksVersion,
} from "../plugins/antigravity-swarm/server.mjs";
import {
  describeUnavailableSwarm,
  findSwarmAssistantMessageIds,
  isSwarmPromptText,
  isSwarmToolName,
  parseFileUriToWorkspaceRelativePath,
  parseSwarmSidecarHref,
  parseThreadRefFromLocation,
} from "../plugins/antigravity-swarm/web.mjs";

test("parseSwarmSidecarHref handles swarm_board links and sub-tabs", () => {
  assert.deepEqual(parseSwarmSidecarHref("sidecar://swarm_board/"), { tab: null });
  assert.deepEqual(parseSwarmSidecarHref("sidecar://swarm_board/?tab=board"), { tab: "feed" });
  assert.deepEqual(parseSwarmSidecarHref("sidecar://swarm/swarm_board?tab=graph"), { tab: "graph" });
  assert.equal(parseSwarmSidecarHref("https://example.com/?tab=feed"), null);
  assert.equal(parseSwarmSidecarHref("sidecar://other_plugin/"), null);
});

test("parseFileUriToWorkspaceRelativePath handles POSIX and Windows paths", () => {
  assert.equal(
    parseFileUriToWorkspaceRelativePath("file:///home/ke/proj/src/index.ts", "/home/ke/proj"),
    "src/index.ts",
  );
  assert.equal(
    parseFileUriToWorkspaceRelativePath("file:///C:/repo/app/main.ts", "C:\\repo"),
    "app/main.ts",
  );
  assert.equal(
    parseFileUriToWorkspaceRelativePath("file:///etc/passwd", "/home/ke/proj"),
    null,
  );
});

test("parseSwarmRouteSubpath blocks path traversal", () => {
  assert.deepEqual(parseSwarmRouteSubpath("/threads/thread-1/info"), {
    threadId: "thread-1",
    subpath: "info",
  });
  assert.deepEqual(parseSwarmRouteSubpath("/threads/thread-1/"), {
    threadId: "thread-1",
    subpath: "",
  });
  assert.equal(parseSwarmRouteSubpath("/threads/../secret/info"), null);
  assert.equal(parseSwarmRouteSubpath("/other/path"), null);
});

test("rewriteSwarmBoardIndexHtml and rewriteSwarmBoardHiveJs inject preload and ticket", () => {
  const html = '<html><head><script src="/preload.js"></script><link href="/styles.css"></head></html>';
  const rewritten = rewriteSwarmBoardIndexHtml(html, "conv-123", "ticket-abc");
  assert.ok(rewritten.includes('conversationId: "conv-123"'));
  assert.ok(rewritten.includes('href="./styles.css?wsTicket=ticket-abc"'));
  assert.ok(!rewritten.includes('<script src="/preload.js"></script>'));

  const hiveInput =
    "const tok=new URLSearchParams(location.search).get('token')||''; const el={src:`/api/frame?f=1&token=${encodeURIComponent(tok)}`};";
  const hiveOut = rewriteSwarmBoardHiveJs(hiveInput);
  assert.equal(hiveOut.matched, true);
  assert.ok(hiveOut.js.includes("window.__T3_SWARM_AUTH_TICKET__"));
  assert.ok(hiveOut.js.includes("./api/frame?"));
  assert.ok(hiveOut.js.includes("&wsTicket=${encodeURIComponent(tok)}"));
});

test("createSidecarPool runs virtual sidecar_sdk shim and cleans up", async () => {
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "t3-swarm-pool-test-"));
  const entryPath = path.join(tmpDir, "main.mjs");
  await fsp.writeFile(
    entryPath,
    `
import { SidecarApp, Response } from "sidecar_sdk";
const app = new SidecarApp();
app.page("/", async () => "<html><body>ok</body></html>");
app.api("/api/ping", async (q) => ({ ok: true, q }));
app.api("/api/raw", async () => new Response("pong", { contentType: "text/plain" }));
app.run();
`,
    "utf8",
  );
  const pool = createSidecarPool({ idleTtlMs: 30_000 });
  try {
    const sidecar = await pool.acquire(tmpDir, entryPath);
    const unauth = await fetch(`http://127.0.0.1:${sidecar.port}/api/ping`);
    assert.equal(unauth.status, 401);

    const ok = await fetch(`http://127.0.0.1:${sidecar.port}/api/ping?conversationId=c1`, {
      headers: { "x-t3-swarm-token": sidecar.token },
    });
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { ok: true, q: { conversationId: "c1" } });

    const raw = await fetch(`http://127.0.0.1:${sidecar.port}/api/raw`, {
      headers: { "x-t3-swarm-token": sidecar.token },
    });
    assert.equal(await raw.text(), "pong");
  } finally {
    pool.dispose();
    await fsp.rm(tmpDir, { recursive: true, force: true });
  }
});

test("parseThreadRefFromLocation supports Electron hash, web path, popout, and linked routes", () => {
  assert.deepEqual(
    parseThreadRefFromLocation({ hash: "#/env-1/thread-abc?foo=1", pathname: "/index.html" }),
    { environmentId: "env-1", threadId: "thread-abc" },
  );
  assert.deepEqual(
    parseThreadRefFromLocation({ hash: "", pathname: "/env-1/thread-abc" }),
    { environmentId: "env-1", threadId: "thread-abc" },
  );
  assert.deepEqual(
    parseThreadRefFromLocation({ hash: "#/threads/env-2/thread-pop", pathname: "/" }),
    { environmentId: "env-2", threadId: "thread-pop" },
  );
  assert.deepEqual(
    parseThreadRefFromLocation({ hash: "#/linked/env-local/env-remote/thread-9", pathname: "/" }),
    { environmentId: "env-remote", threadId: "thread-9" },
  );
  assert.equal(
    parseThreadRefFromLocation({ hash: "#/settings/plugins", pathname: "/" }),
    null,
  );
  assert.equal(
    parseThreadRefFromLocation({ hash: "#/draft/draft-1", pathname: "/" }),
    null,
  );
  assert.equal(parseThreadRefFromLocation({ hash: "", pathname: "/" }), null);
});

test("findSwarmAssistantMessageIds targets only final assistant replies of /swarm turns", () => {
  assert.equal(isSwarmPromptText("/swarm 帮我调研"), true);
  assert.equal(isSwarmPromptText("请用 /\u2060swarm 跑一下"), true);
  assert.equal(isSwarmPromptText("普通追问，不带命令"), false);
  assert.equal(isSwarmToolName("swarm"), true);
  assert.equal(isSwarmToolName("read_file"), false);

  const items = [
    // Turn 1: /swarm prompt interrupted on r1, resumed on r1-resume without new user_message
    { item: { type: "user_message", runId: "r1", messageId: "u1", text: "/swarm 帮我起三个子代理" } },
    { item: { type: "assistant_message", runId: "r1-resume", messageId: "a1-progress", text: "已启动..." } },
    { item: { type: "assistant_message", runId: "r1-resume", messageId: "a1-final", text: "全部完成。" } },
    { item: { type: "assistant_message", runId: "r1-resume", messageId: "a1-async", delivery: "async", text: "note" } },
    // Turn 2: normal follow-up (should NOT get button)
    { item: { type: "user_message", runId: "r2", messageId: "u2", text: "用中文讲一下 Tier-1" } },
    { item: { type: "assistant_message", runId: "r2", messageId: "a2-final", text: "好的..." } },
    // Turn 3: tool-invoked swarm without /swarm in prompt
    { item: { type: "user_message", runId: "r3", messageId: "u3", text: "继续让刚才的团队补充检查" } },
    { item: { type: "dynamic_tool", runId: "r3", toolName: "swarm" } },
    { item: { type: "assistant_message", runId: "r3", messageId: "a3-final", text: "补充检查完成" } },
  ];

  const ids = findSwarmAssistantMessageIds(items);
  assert.deepEqual([...ids].sort(), ["a1-final", "a3-final"]);
});

test("describeUnavailableSwarm distinguishes 404/auth/http/network from empty swarm", () => {
  const notInstalled = describeUnavailableSwarm({
    available: false,
    errorCode: "not-installed",
    status: 404,
  });
  assert.match(notInstalled.detail, /插件补丁/);
  assert.match(notInstalled.detail, /local\.antigravity-swarm/);
  assert.match(notInstalled.detail, /404/);

  const unauth = describeUnavailableSwarm({ available: false, errorCode: "unauthorized", status: 401 });
  assert.match(unauth.detail, /401/);

  const empty = describeUnavailableSwarm({ available: false });
  assert.equal(empty.title, "当前会话没有 Swarm 数据");
});

test("supportsRegisterHooksVersion enforces Node >= 22.15.0", () => {
  assert.equal(supportsRegisterHooksVersion("v18.19.1"), false);
  assert.equal(supportsRegisterHooksVersion("v20.19.0"), false);
  assert.equal(supportsRegisterHooksVersion("v22.14.9"), false);
  assert.equal(supportsRegisterHooksVersion("v22.15.0"), true);
  assert.equal(supportsRegisterHooksVersion("v22.22.2"), true);
  assert.equal(supportsRegisterHooksVersion("v26.14.0"), true);
});

test("readDiskSwarmMembersByConversationId parses both array and object-keyed members.json", async () => {
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "t3-swarm-members-test-"));
  const realRoot = fs.realpathSync(tmpDir);
  const swarmDir = path.join(realRoot, "antigravity-acp", "brain", "conv-root-1", ".system_generated", "swarm");
  await fsp.mkdir(swarmDir, { recursive: true });
  await fsp.writeFile(
    path.join(swarmDir, "members.json"),
    JSON.stringify({ members: [{ name: "worker-1", conversationId: "conv-child-1" }] }),
    "utf8",
  );
  const swarmDirObj = path.join(realRoot, "antigravity-acp", "brain", "conv-root-2", ".system_generated", "swarm");
  await fsp.mkdir(swarmDirObj, { recursive: true });
  await fsp.writeFile(
    path.join(swarmDirObj, "members.json"),
    JSON.stringify({
      title: "Live Swarm",
      members: {
        coordinator: { conversation_id: "conv-root-2", role: "coordinator" },
        "product-api-auditor": { conversation_id: "conv-child-2", role: "worker" },
      },
    }),
    "utf8",
  );
  try {
    const map1 = await readDiskSwarmMembersByConversationId(realRoot, "conv-root-1");
    assert.deepEqual(map1.get("conv-child-1"), { name: "worker-1", conversationId: "conv-child-1" });
    const map2 = await readDiskSwarmMembersByConversationId(realRoot, "conv-root-2");
    assert.deepEqual(map2.get("conv-child-2"), { name: "product-api-auditor", conversationId: "conv-child-2" });
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true });
  }
});
