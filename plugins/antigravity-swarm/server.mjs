/**
 * local.antigravity-swarm — Server plugin for T3 Code (apiVersion: 1).
 *
 * Adapted from w568w/t3code's AntigravitySwarmPanel.ts:
 * - Spawns Antigravity's built-in swarm_board/main.mjs per profile on 127.0.0.1
 *   using a virtual `sidecar_sdk` shim via Node's `module.registerHooks`.
 * - Proxies `/threads/:threadId/*` under `/api/plugins/local.antigravity-swarm`,
 *   binding every API request to the authenticated thread's swarm conversation.
 * - Injects `/preload.js` bridge for live theme sync, 401 ticket refresh, member
 *   thread navigation, and workspace file preview.
 */

import * as childProcess from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import * as sea from "node:sea";

const NATIVE_ID_RE = /^[A-Za-z0-9-]{1,64}$/;
const START_TIMEOUT_MS = 10_000;
const MAX_MEMBERS_BYTES = 8 * 1024 * 1024;
const NODE_SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)/;

/** Returns true if a Node version string supports `module.registerHooks` (>= 22.15.0). */
export function supportsRegisterHooksVersion(versionText) {
  const m = NODE_SEMVER_RE.exec(String(versionText ?? "").trim());
  if (!m) return false;
  const major = Number(m[1]);
  const minor = Number(m[2]);
  return major > 22 || (major === 22 && minor >= 15);
}

let cachedSeaNodeBinary = null;

function listNewestNodeUnder(dir, subdirPattern) {
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    const hits = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (subdirPattern && !subdirPattern.test(entry.name)) continue;
      const bin = path.join(dir, entry.name, "bin", "node");
      if (fs.existsSync(bin)) hits.push({ name: entry.name, bin });
    }
    hits.sort((a, b) => b.name.localeCompare(a.name, undefined, { numeric: true }));
    return hits.map((h) => h.bin);
  } catch {
    return [];
  }
}

export function resolveSidecarNodeBinary() {
  if (process.versions.electron || typeof sea.isSea !== "function" || !sea.isSea()) {
    return process.execPath;
  }
  if (cachedSeaNodeBinary) return cachedSeaNodeBinary;

  const home = os.homedir();
  const candidates = [
    process.env.T3_SWARM_NODE_BIN,
    "node",
    ...listNewestNodeUnder(path.join(home, ".nvm", "versions", "node")),
    ...listNewestNodeUnder(path.join(home, ".cache", "t3-code-plugin", "build-cache", "toolchains"), /^node-/),
    ...listNewestNodeUnder(path.join(home, ".cache", "t3-code-no-telemetry", "build-cache", "toolchains"), /^node-/),
    path.join(home, ".volta", "bin", "node"),
    path.join(home, ".fnm", "current", "bin", "node"),
    "/usr/local/bin/node",
  ].filter((c) => typeof c === "string" && c.trim().length > 0);

  for (const cand of candidates) {
    try {
      const out = childProcess.execFileSync(cand, ["-v"], {
        encoding: "utf8",
        timeout: 3000,
        stdio: ["ignore", "pipe", "ignore"],
      });
      if (supportsRegisterHooksVersion(out)) {
        cachedSeaNodeBinary = cand;
        return cand;
      }
    } catch {
      // try next candidate
    }
  }
  return "node";
}

export const SIDECAR_SDK_LAUNCHER = `
import * as module from "node:module";
import { pathToFileURL } from "node:url";

const SHIM_URL = "t3-sidecar-sdk:///index.mjs";
const SHIM_SOURCE = \`
import http from "node:http";

export class Response {
  constructor(body, init = {}) {
    this.body = body;
    this.status = init.status ?? 200;
    this.contentType = init.contentType;
    this.headers = init.headers ?? {};
  }
}

export class SidecarApp {
  constructor() {
    this.config = { conversationId: process.env.ANTIGRAVITY_CONVERSATION_ID || "" };
    this._pages = new Map();
    this._apis = new Map();
  }
  page(route, handler) { this._pages.set(route, handler); }
  api(route, handler, method = "GET") { this._apis.set(method.toUpperCase() + " " + route, handler); }
  run() {
    const token = process.env.T3_SWARM_INTERNAL_TOKEN;
    const server = http.createServer(async (req, res) => {
      if (req.headers["x-t3-swarm-token"] !== token) {
        res.writeHead(401, { "content-type": "text/plain" });
        res.end("unauthorized");
        return;
      }
      const u = new URL(req.url || "/", "http://127.0.0.1");
      const method = (req.method || "GET").toUpperCase();
      try {
        const apiHandler = this._apis.get(method + " " + u.pathname);
        if (apiHandler) {
          const out = await apiHandler(Object.fromEntries(u.searchParams.entries()));
          if (out instanceof Response) {
            const headers = { ...out.headers };
            if (out.contentType) headers["content-type"] = out.contentType;
            res.writeHead(out.status, headers);
            res.end(out.body);
            return;
          }
          res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
          res.end(JSON.stringify(out));
          return;
        }
        const pageHandler = method === "GET" ? this._pages.get(u.pathname) : undefined;
        if (pageHandler) {
          const html = await pageHandler(Object.fromEntries(u.searchParams.entries()));
          res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
          res.end(html);
          return;
        }
        res.writeHead(404, { "content-type": "text/plain" });
        res.end("not found");
      } catch (err) {
        res.writeHead(500, { "content-type": "text/plain" });
        res.end(String(err));
      }
    });
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      process.stdout.write("T3_SWARM_READY " + JSON.stringify({ port: addr.port }) + "\\\\n");
    });
  }
}
\`;

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "sidecar_sdk") return { url: SHIM_URL, shortCircuit: true };
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === SHIM_URL) return { format: "module", source: SHIM_SOURCE, shortCircuit: true };
    return nextLoad(url, context);
  },
});

await import(pathToFileURL(process.env.T3_SWARM_ENTRY).href);
`;

function extractMemberNamesFromSubagentTitle(title) {
  if (!title) return [];
  const names = [];
  for (const part of String(title).split(",")) {
    const trimmed = part.trim().replace(/\s*\([^)]*\)\s*$/, "").trim();
    if (!trimmed) continue;
    const normalized = trimmed.startsWith("@")
      ? trimmed.slice(1).trim().toLowerCase()
      : trimmed.toLowerCase();
    if (normalized.length > 0) names.push(normalized);
  }
  return names;
}

export function buildSwarmPreloadScript(conversationId) {
  return `(function () {
  var params = new URLSearchParams(window.location.search);
  var authTicket = params.get("wsTicket") || "";
  window.__T3_SWARM_AUTH_TICKET__ = authTicket;
  var pathname = window.location.pathname;
  var basePath = pathname.endsWith("/") ? pathname : pathname.slice(0, pathname.lastIndexOf("/") + 1);
  var pendingRefresh = null;

  function applyTheme(tokens) {
    if (!tokens || typeof tokens !== "object") return;
    var root = document.documentElement;
    var keys = Object.keys(tokens);
    for (var i = 0; i < keys.length; i += 1) {
      var key = keys[i];
      var value = tokens[key];
      if (key.startsWith("--") && typeof value === "string" && value.length > 0) {
        root.style.setProperty(key, value);
      }
    }
  }

  function requestAuthRefresh() {
    if (pendingRefresh) return pendingRefresh;
    pendingRefresh = new Promise(function (resolve) {
      var done = false;
      var finish = function (ticket) {
        if (done) return;
        done = true;
        pendingRefresh = null;
        window.removeEventListener("message", onMessage);
        clearTimeout(timer);
        if (typeof ticket === "string") {
          authTicket = ticket;
          window.__T3_SWARM_AUTH_TICKET__ = authTicket;
        }
        resolve(authTicket);
      };
      var onMessage = function (event) {
        if (event.source !== window.parent || !event.data || event.data.type !== "t3:swarm:auth") return;
        finish(typeof event.data.wsTicket === "string" ? event.data.wsTicket : "");
      };
      var timer = setTimeout(function () { finish(null); }, 8000);
      window.addEventListener("message", onMessage);
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ type: "t3:swarm:refresh-auth" }, "*");
      } else {
        finish(null);
      }
    });
    return pendingRefresh;
  }

  function resolveUrl(input) {
    var raw = typeof input === "string" ? input : String(input);
    var rel = raw.startsWith("/") ? raw.slice(1) : raw;
    var url = new URL(rel, window.location.origin + basePath);
    if (authTicket) {
      url.searchParams.set("wsTicket", authTicket);
    }
    return url.toString();
  }

  async function sidecarFetch(input, init) {
    var opts = Object.assign({}, init || {}, {
      credentials: authTicket ? "omit" : "include",
    });
    var response = await window.fetch(resolveUrl(input), opts);
    if (response.status === 401 && window.parent && window.parent !== window) {
      var nextTicket = await requestAuthRefresh();
      if (nextTicket) {
        response = await window.fetch(resolveUrl(input), Object.assign({}, init || {}, { credentials: "omit" }));
      }
    }
    return response;
  }

  window.sidecar = {
    conversationId: ${JSON.stringify(conversationId)},
    fetch: sidecarFetch,
    ui: {
      toggleConversation: function (convId) {
        if (window.parent && window.parent !== window) {
          window.parent.postMessage({ type: "t3:swarm:open-conversation", conversationId: String(convId || "") }, "*");
        }
      },
      toggleAuxPane: function (payload) {
        if (window.parent && window.parent !== window) {
          window.parent.postMessage({ type: "t3:swarm:open-file", payload: payload || null }, "*");
        }
      },
    },
  };

  window.addEventListener("message", function (event) {
    if (event.source !== window.parent || !event.data || typeof event.data !== "object") return;
    if (event.data.type === "t3:swarm:theme") {
      applyTheme(event.data.tokens);
    } else if (event.data.type === "t3:swarm:auth" && typeof event.data.wsTicket === "string") {
      authTicket = event.data.wsTicket;
      window.__T3_SWARM_AUTH_TICKET__ = authTicket;
    } else if (event.data.type === "t3:swarm:select-tab" && typeof event.data.tab === "string") {
      var button = document.getElementById("tabbtn-" + event.data.tab);
      if (button && !button.classList.contains("hidden")) {
        button.click();
      }
    }
  });

  if (window.parent && window.parent !== window) {
    window.parent.postMessage({ type: "t3:swarm:ready" }, "*");
  }
})();`;
}

export function rewriteSwarmBoardIndexHtml(html, conversationId, wsTicket) {
  const suffix = wsTicket ? `?wsTicket=${encodeURIComponent(wsTicket)}` : "";
  const safeInlineScript = buildSwarmPreloadScript(conversationId).replaceAll("</", "<\\/");
  return html
    .replace('<script src="/preload.js"></script>', `<script>${safeInlineScript}</script>`)
    .replace(
      /(src|href)="\/(?!\/)([^"]+)"/g,
      (_match, attr, assetPath) => `${attr}="./${assetPath}${suffix}"`,
    );
}

export function rewriteSwarmBoardHiveJs(js) {
  let count = 0;
  const replaceCounted = (source, search, replacement) => {
    if (!source.includes(search)) return source;
    count += 1;
    return source.replaceAll(search, replacement);
  };
  let next = replaceCounted(
    js,
    "const tok=new URLSearchParams(location.search).get('token')||'';",
    "const tok=window.__T3_SWARM_AUTH_TICKET__||new URLSearchParams(location.search).get('wsTicket')||'';",
  );
  next = replaceCounted(next, "src:`/api/frame?", "src:`./api/frame?");
  next = replaceCounted(
    next,
    "&token=${encodeURIComponent(tok)}",
    "&wsTicket=${encodeURIComponent(tok)}",
  );
  return { js: next, matched: count === 3 };
}

export function parseSwarmRouteSubpath(subPath) {
  const prefix = "/threads/";
  if (!subPath.startsWith(prefix)) return null;
  const rest = subPath.slice(prefix.length);
  const slashIndex = rest.indexOf("/");
  if (slashIndex <= 0) return null;
  let threadId;
  try {
    threadId = decodeURIComponent(rest.slice(0, slashIndex));
  } catch {
    return null;
  }
  if (!threadId || threadId.includes("/") || threadId.includes("..")) return null;
  return {
    threadId,
    subpath: rest.slice(slashIndex + 1),
  };
}

async function managedFilePath(profileRoot, segments) {
  let current = profileRoot;
  let info = null;
  for (let i = 0; i < segments.length; i += 1) {
    current = path.join(current, segments[i]);
    info = await fsp.lstat(current).catch(() => null);
    const expectFile = i === segments.length - 1;
    if (!info || info.isSymbolicLink() || (expectFile ? !info.isFile() : !info.isDirectory())) {
      return null;
    }
  }
  if (!info) return null;
  const real = await fsp.realpath(current).catch(() => null);
  return real === current ? { path: current, info } : null;
}

export async function readDiskSwarmMembersByConversationId(profileRoot, rootSessionId) {
  const byConv = new Map();
  if (!NATIVE_ID_RE.test(rootSessionId)) return byConv;
  const file = await managedFilePath(profileRoot, [
    "antigravity-acp",
    "brain",
    rootSessionId,
    ".system_generated",
    "swarm",
    "members.json",
  ]);
  if (!file || file.info.size > MAX_MEMBERS_BYTES) return byConv;
  const raw = await fsp.readFile(file.path, "utf8").catch(() => null);
  if (!raw) return byConv;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return byConv;
  }
  const members = parsed?.members;
  if (!members) return byConv;
  const entries = Array.isArray(members)
    ? members.map((member) => [null, member])
    : typeof members === "object"
      ? Object.entries(members)
      : [];
  for (const [keyName, member] of entries) {
    if (!member || typeof member !== "object") continue;
    const convId = typeof member.conversationId === "string"
      ? member.conversationId
      : typeof member.conversation_id === "string"
        ? member.conversation_id
        : null;
    const name =
      typeof member.name === "string" && member.name.trim()
        ? member.name.trim()
        : typeof keyName === "string" && keyName.trim()
          ? keyName.trim()
          : null;
    if (convId && name) {
      byConv.set(convId, { name, conversationId: convId });
    }
  }
  return byConv;
}

function buildSidecarEnv({ appDataDir, sidecarEntryPath, token }) {
  const env = {
    ELECTRON_RUN_AS_NODE: "1",
    ANTIGRAVITY_SIDECAR_APP_DATA_DIR: appDataDir,
    ANTIGRAVITY_AGENTAPI_EXE: path.join(
      appDataDir,
      "bin",
      path.sep === "\\" ? "agentapi.exe" : "agentapi",
    ),
    SWARM_OVERVIEW: "true",
    SWARM_GRAPH_TAB: "true",
    SWARM_RAW_TAB: "true",
    T3_SWARM_ENTRY: sidecarEntryPath,
    T3_SWARM_INTERNAL_TOKEN: token,
  };
  for (const key of ["PATH", "HOME", "USERPROFILE", "TMPDIR", "TEMP", "TMP", "SystemRoot"]) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  return env;
}

function killChild(child) {
  if (!child || child.killed || child.exitCode !== null) return;
  try {
    child.kill("SIGTERM");
  } catch {
    // ignore
  }
  const timer = setTimeout(() => {
    if (child.exitCode === null) {
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
    }
  }, 1500);
  timer.unref?.();
}

export function createSidecarPool({ idleTtlMs = 10 * 60_000 } = {}) {
  const entries = new Map(); // appDataDir -> { promise, child, timer }
  let disposed = false;

  const evict = (appDataDir) => {
    const record = entries.get(appDataDir);
    if (!record) return;
    entries.delete(appDataDir);
    if (record.timer) clearTimeout(record.timer);
    killChild(record.child);
  };

  const touch = (appDataDir, record) => {
    if (record.timer) clearTimeout(record.timer);
    record.timer = setTimeout(() => evict(appDataDir), idleTtlMs);
    record.timer.unref?.();
  };

  const spawnOne = (appDataDir, sidecarEntryPath) =>
    new Promise((resolve, reject) => {
      const token = crypto.randomBytes(24).toString("hex");
      const nodeBinary = resolveSidecarNodeBinary();
      const child = childProcess.spawn(
        nodeBinary,
        ["--input-type=module", "-e", SIDECAR_SDK_LAUNCHER],
        {
          stdio: ["ignore", "pipe", "pipe"],
          env: buildSidecarEnv({ appDataDir, sidecarEntryPath, token }),
        },
      );
      let settled = false;
      let stdoutBuf = "";
      let stderrBuf = "";
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        killChild(child);
        reject(new Error(`swarm_board cold start timed out after ${START_TIMEOUT_MS}ms. stderr=${stderrBuf}`));
      }, START_TIMEOUT_MS);
      timer.unref?.();

      const record = { child, promise: null, timer: null };

      child.stdout?.on("data", (chunk) => {
        stdoutBuf += chunk.toString("utf8");
        const idx = stdoutBuf.indexOf("T3_SWARM_READY ");
        if (idx === -1 || settled) return;
        const newline = stdoutBuf.indexOf("\n", idx);
        if (newline === -1) return;
        const line = stdoutBuf.slice(idx + "T3_SWARM_READY ".length, newline).trim();
        try {
          const payload = JSON.parse(line);
          if (typeof payload.port !== "number") throw new Error("missing port");
          settled = true;
          clearTimeout(timer);
          touch(appDataDir, record);
          resolve({ port: payload.port, token, child });
        } catch (err) {
          settled = true;
          clearTimeout(timer);
          killChild(child);
          reject(err);
        }
      });

      child.stderr?.on("data", (chunk) => {
        stderrBuf = (stderrBuf + chunk.toString("utf8")).slice(-2000);
      });

      child.once("error", (err) => {
        evict(appDataDir);
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(err);
        }
      });

      child.once("exit", (code, signal) => {
        evict(appDataDir);
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(`swarm_board exited early (code=${code}, signal=${signal}): ${stderrBuf}`));
        }
      });

      record.promise = Promise.resolve();
      entries.set(appDataDir, record);
    });

  return {
    async acquire(appDataDir, sidecarEntryPath) {
      if (disposed) throw new Error("Swarm sidecar pool is disposed.");
      const existing = entries.get(appDataDir);
      if (existing && existing.child && existing.child.exitCode === null) {
        touch(appDataDir, existing);
        return existing.sidecarPromise;
      }
      const sidecarPromise = spawnOne(appDataDir, sidecarEntryPath).catch((err) => {
        entries.delete(appDataDir);
        throw err;
      });
      const rec = entries.get(appDataDir);
      if (rec) rec.sidecarPromise = sidecarPromise;
      return sidecarPromise;
    },
    dispose() {
      disposed = true;
      for (const appDataDir of [...entries.keys()]) {
        evict(appDataDir);
      }
    },
  };
}

async function resolveThreadSwarm(host, threadId, { includeMemberThreads }) {
  const ctx = await host.services.resolveThreadContext(threadId);
  if (!ctx?.antigravity?.sidecarEntryPath) return null;
  const { rootSessionId, profileRoot, appDataDir, sidecarEntryPath } = ctx.antigravity;
  if (!NATIVE_ID_RE.test(rootSessionId)) return null;

  const [membersFile, anchorFile] = await Promise.all([
    managedFilePath(profileRoot, [
      "antigravity-acp",
      "brain",
      rootSessionId,
      ".system_generated",
      "swarm",
      "members.json",
    ]),
    managedFilePath(profileRoot, [
      "antigravity-acp",
      "brain",
      rootSessionId,
      ".system_generated",
      "swarm",
      "swarm.json",
    ]),
  ]);
  if (!membersFile && !anchorFile) return null;

  const memberThreads = {
    [rootSessionId]: ctx.coordinatorThreadId,
  };
  let conversationId = rootSessionId;

  if (includeMemberThreads || ctx.isSubagent) {
    const membersByConv = await readDiskSwarmMembersByConversationId(profileRoot, rootSessionId);
    const convByName = new Map();
    for (const [convId, member] of membersByConv.entries()) {
      convByName.set(member.name.trim().toLowerCase(), convId);
    }
    for (const sub of ctx.subagents ?? []) {
      if (sub.driver !== "antigravity" || sub.origin !== "provider_native" || !sub.childThreadId) {
        continue;
      }
      for (const name of extractMemberNamesFromSubagentTitle(sub.title)) {
        const convId = convByName.get(name);
        if (convId) {
          memberThreads[convId] = sub.childThreadId;
          if (ctx.isSubagent && sub.childThreadId === threadId) {
            conversationId = convId;
          }
        }
      }
    }
  }

  return {
    rootSessionId,
    conversationId,
    appDataDir,
    sidecarEntryPath,
    memberThreads,
  };
}

export function activate(host) {
  const idleMinutes = Number(host.config?.idleTtlMinutes);
  const idleTtlMs = Number.isFinite(idleMinutes) && idleMinutes > 0 ? idleMinutes * 60_000 : 10 * 60_000;
  const pool = createSidecarPool({ idleTtlMs });

  host.commands.register("info", {
    run: async (input) => {
      const threadId = typeof input?.threadId === "string" ? input.threadId.trim() : "";
      if (!threadId) return { available: false, swarmId: null, conversationId: null, memberThreads: {} };
      const swarm = await resolveThreadSwarm(host, threadId, { includeMemberThreads: true });
      if (!swarm) return { available: false, swarmId: null, conversationId: null, memberThreads: {} };
      return {
        available: true,
        swarmId: swarm.rootSessionId,
        conversationId: swarm.conversationId,
        memberThreads: swarm.memberThreads,
      };
    },
  });

  host.http.register("GET", "/threads/*", async (ctx) => {
    const parsed = parseSwarmRouteSubpath(ctx.subPath);
    if (!parsed) {
      return { status: 404, contentType: "text/plain; charset=utf-8", body: "Not Found" };
    }

    const isInfo = parsed.subpath === "info";
    const swarm = await resolveThreadSwarm(host, parsed.threadId, { includeMemberThreads: isInfo });
    if (isInfo) {
      return {
        status: 200,
        headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" },
        body: swarm
          ? {
              available: true,
              swarmId: swarm.rootSessionId,
              conversationId: swarm.conversationId,
              memberThreads: swarm.memberThreads,
            }
          : { available: false, swarmId: null, conversationId: null, memberThreads: {} },
      };
    }

    if (!swarm) {
      return { status: 404, contentType: "text/plain; charset=utf-8", body: "Swarm not found for thread" };
    }

    const isIndex = parsed.subpath === "" || parsed.subpath === "index.html";
    const upstreamPath = isIndex ? "/" : `/${parsed.subpath}`;
    const upstreamSearch = new URLSearchParams(ctx.url.search);
    upstreamSearch.delete("wsTicket");
    if (!isIndex) {
      upstreamSearch.set("conversationId", swarm.conversationId);
    }
    const query = upstreamSearch.size > 0 ? `?${upstreamSearch.toString()}` : "";

    let sidecar;
    try {
      sidecar = await pool.acquire(swarm.appDataDir, swarm.sidecarEntryPath);
    } catch (err) {
      return {
        status: 503,
        contentType: "text/plain; charset=utf-8",
        headers: { "cache-control": "no-store" },
        body: err instanceof Error ? err.message : String(err),
      };
    }

    const upstreamRes = await fetch(`http://127.0.0.1:${sidecar.port}${upstreamPath}${query}`, {
      headers: { "x-t3-swarm-token": sidecar.token },
    });
    const contentType = upstreamRes.headers.get("content-type") || "application/octet-stream";

    if (isIndex && upstreamRes.status === 200) {
      const html = await upstreamRes.text();
      return {
        status: 200,
        contentType: "text/html; charset=utf-8",
        headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" },
        body: rewriteSwarmBoardIndexHtml(html, swarm.conversationId, ctx.wsTicket),
      };
    }

    if (parsed.subpath === "hive.js" && upstreamRes.status === 200) {
      const rewritten = rewriteSwarmBoardHiveJs(await upstreamRes.text());
      return {
        status: 200,
        contentType: "application/javascript; charset=utf-8",
        headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" },
        body: rewritten.js,
      };
    }

    const bytes = new Uint8Array(await upstreamRes.arrayBuffer());
    return {
      status: upstreamRes.status,
      contentType,
      headers: {
        "cache-control": parsed.subpath.startsWith("api/") ? "no-store" : "private, max-age=300",
        "x-content-type-options": "nosniff",
      },
      body: bytes,
    };
  });

  host.onDispose(() => {
    pool.dispose();
  });
}
