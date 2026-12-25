/**
 * local.antigravity-swarm — Web plugin for T3 Code (apiVersion: 1).
 *
 * Adapted from w568w/t3code's swarmPanel.ts + ThreadSwarmPanel.tsx.
 * Uses `host.React` (no bare imports, no JSX build step required).
 */

const VALID_SWARM_SUBTABS = {
  overview: "overview",
  feed: "feed",
  board: "feed",
  members: "members",
  graph: "graph",
  raw: "raw",
};

const HOST_THEME_TOKEN_MAP = [
  ["--background", "--background"],
  ["--foreground", "--foreground"],
  ["--card", "--card"],
  ["--secondary", "--secondary"],
  ["--secondary-foreground", "--secondary-foreground"],
  ["--muted", "--muted"],
  ["--muted-foreground", "--muted-foreground"],
  ["--border", "--border"],
  ["--border", "--card-border"],
  ["--primary", "--primary"],
  ["--primary-foreground", "--primary-foreground"],
  ["--destructive", "--error"],
  ["--muted-foreground", "--placeholder"],
  ["--font-sans", "--font-family"],
  ["--font-mono", "--editor-font-family"],
];

const INFO_TTL_MS = 5 * 60_000;
const NEGATIVE_INFO_TTL_MS = 3_000;
const PENDING_TAB_TTL_MS = 60_000;

const RESERVED_ROUTE_SEGMENTS = new Set([
  "settings",
  "draft",
  "projects",
  "connect",
  "pair",
  "guest",
  "welcome",
  "approve-agent",
  "connect-agent",
  "issues",
  "pull-requests",
  "usage",
  "workflows",
  "new",
]);

/** Parses the active `(environmentId, threadId)` from Electron hash or web browser location. */
export function parseThreadRefFromLocation(
  loc = typeof window !== "undefined" ? window.location : null,
) {
  if (!loc) return null;
  let rawPath = "";
  if (typeof loc.hash === "string" && loc.hash.startsWith("#/")) {
    rawPath = loc.hash.slice(1);
  } else if (typeof loc.pathname === "string") {
    rawPath = loc.pathname;
  }
  const cleanPath = rawPath.split("?")[0].split("#")[0];
  const segments = cleanPath.split("/").filter(Boolean);
  const decode = (segment) => {
    try {
      return decodeURIComponent(segment);
    } catch {
      return segment;
    }
  };
  if (segments.length === 3 && segments[0] === "threads") {
    return { environmentId: decode(segments[1]), threadId: decode(segments[2]) };
  }
  if (segments.length === 4 && segments[0] === "linked") {
    return { environmentId: decode(segments[2]), threadId: decode(segments[3]) };
  }
  if (segments.length === 2 && !RESERVED_ROUTE_SEGMENTS.has(segments[0])) {
    return { environmentId: decode(segments[0]), threadId: decode(segments[1]) };
  }
  return null;
}

const SWARM_PROMPT_RE = /(?:^|\s)\/[\u200b\u2060\ufeff]*swarm(?:\s|$|[.,!?:;，。！？：；])/i;
const SWARM_TOOL_NAME_RE = /(?:^|[_:.\/-])swarm(?:_board)?$/i;

/** Returns true if a user message text invokes `/swarm`. */
export function isSwarmPromptText(text) {
  return typeof text === "string" && SWARM_PROMPT_RE.test(text);
}

/** Returns true if a tool call name belongs to Antigravity's swarm tool. */
export function isSwarmToolName(toolName) {
  return typeof toolName === "string" && SWARM_TOOL_NAME_RE.test(toolName.trim());
}

/**
 * Given a thread's `visibleTurnItems`, returns the set of `messageId`s for the final
 * non-async assistant reply of every turn that invoked `/swarm` (via prompt or `swarm` tool).
 */
export function findSwarmAssistantMessageIds(visibleTurnItems) {
  const result = new Set();
  if (!Array.isArray(visibleTurnItems) || visibleTurnItems.length === 0) {
    return result;
  }

  /** @type {Array<{ hasSwarm: boolean, lastAssistantMessageId: string | null }>} */
  const turns = [];
  let currentTurn = null;

  for (const projected of visibleTurnItems) {
    const item = projected?.item ?? projected;
    if (!item || typeof item !== "object") continue;

    if (item.type === "user_message") {
      currentTurn = {
        hasSwarm: isSwarmPromptText(item.text),
        lastAssistantMessageId: null,
      };
      turns.push(currentTurn);
      continue;
    }

    if (!currentTurn) {
      currentTurn = { hasSwarm: false, lastAssistantMessageId: null };
      turns.push(currentTurn);
    }

    if (item.type === "dynamic_tool" && isSwarmToolName(item.toolName)) {
      currentTurn.hasSwarm = true;
    } else if (
      item.type === "assistant_message" &&
      item.delivery !== "async" &&
      typeof item.messageId === "string" &&
      item.messageId.length > 0
    ) {
      currentTurn.lastAssistantMessageId = item.messageId;
    }
  }

  for (const turn of turns) {
    if (turn.hasSwarm && turn.lastAssistantMessageId) {
      result.add(turn.lastAssistantMessageId);
    }
  }
  return result;
}

const SWARM_LAUNCHER_CSS = `
.t3-swarm-inline-row {
  display: flex;
  align-items: center;
  margin-top: 0.6rem;
  margin-bottom: 0.15rem;
}
.t3-swarm-inline-btn {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  padding: 0.18rem 0.4rem;
  margin-left: -0.4rem;
  border: 0;
  border-radius: 0.4rem;
  background: transparent;
  color: var(--primary, #60a5fa);
  font-size: 0.875rem;
  font-weight: 500;
  line-height: 1.4;
  cursor: pointer;
  user-select: none;
  transition: background-color 120ms ease, opacity 120ms ease;
}
.t3-swarm-inline-btn:hover {
  background: color-mix(in srgb, var(--primary, #60a5fa) 10%, transparent);
  text-decoration: underline;
  text-underline-offset: 3px;
}
.t3-swarm-inline-btn:focus-visible {
  outline: 2px solid var(--ring, var(--primary, #60a5fa));
  outline-offset: 2px;
}
.t3-swarm-launcher-icon {
  width: 1rem;
  height: 1rem;
  flex-shrink: 0;
  color: #f59e0b;
}
`;

const SWARM_LAUNCHER_SVG =
  '<svg class="t3-swarm-launcher-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<polygon points="12 2 19 6 19 14 12 18 5 14 5 6 12 2"></polygon>' +
  '<circle cx="12" cy="10" r="2.2" fill="currentColor" stroke="none"></circle>' +
  '<path d="M5 14l-2 4m16-4l2 4m-9 0v4"></path>' +
  "</svg>";

/** Parses Antigravity `sidecar://swarm_board/...` or `sidecar://swarm/swarm_board/...` links. */
export function parseSwarmSidecarHref(href) {
  if (typeof href !== "string") return null;
  const trimmed = href.trim();
  if (!/^sidecar:\/\//i.test(trimmed)) return null;
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  const segments = parsed.pathname
    .split("/")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const isSwarmBoard =
    host === "swarm_board" ||
    (host === "swarm" && (segments.length === 0 || segments[0] === "swarm_board"));
  if (!isSwarmBoard) return null;
  const rawTab = (parsed.searchParams.get("tab") ?? "").trim().toLowerCase();
  return { tab: VALID_SWARM_SUBTABS[rawTab] ?? null };
}

/** Converts a `file://` URI or absolute path (POSIX or Windows) into a workspace-relative path. */
export function parseFileUriToWorkspaceRelativePath(uri, workspaceRoot) {
  if (!workspaceRoot || typeof uri !== "string") return null;
  let filePath = uri.trim();
  if (filePath.startsWith("file://")) {
    try {
      filePath = decodeURIComponent(new URL(filePath).pathname);
    } catch {
      return null;
    }
    if (/^\/[A-Za-z]:\//.test(filePath)) {
      filePath = filePath.slice(1);
    }
  }
  const normalizedFile = filePath.replaceAll("\\", "/");
  const normalizedRoot = workspaceRoot.replaceAll("\\", "/").replace(/\/+$/, "");
  const isWin = /^[A-Za-z]:\//.test(normalizedRoot);
  const fileCmp = isWin ? normalizedFile.toLowerCase() : normalizedFile;
  const rootCmp = isWin ? normalizedRoot.toLowerCase() : normalizedRoot;
  if (fileCmp === rootCmp || !fileCmp.startsWith(`${rootCmp}/`)) {
    return null;
  }
  return normalizedFile.slice(rootCmp.length + 1);
}

/** Describes why Swarm UI is unavailable for a thread, distinguishing 404/auth/network from empty swarm. */
export function describeUnavailableSwarm(info) {
  if (info?.errorCode === "not-installed") {
    return {
      title: "当前环境未启用 Swarm 服务端插件",
      detail:
        "该环境未安装插件补丁（t3-code-plugin）或未启用 local.antigravity-swarm 服务端插件（HTTP 404）。请先在该环境更新服务端并安装此插件。",
    };
  }
  if (info?.errorCode === "unauthorized") {
    return {
      title: "无权访问当前环境的 Swarm 接口",
      detail: `当前会话鉴权失败（HTTP ${info.status ?? 401}），请刷新页面或重新连接该环境后重试。`,
    };
  }
  if (info?.errorCode === "http-error") {
    return {
      title: "Swarm 服务端接口返回错误",
      detail: `请求 Swarm 信息返回 HTTP ${info.status ?? "错误"}，请检查目标环境的 T3 Server 日志。`,
    };
  }
  if (info?.errorCode === "network-error") {
    return {
      title: "无法连接到目标环境的 Swarm 服务",
      detail: info.message || "网络请求失败，请确认目标环境在线。",
    };
  }
  return {
    title: "当前会话没有 Swarm 数据",
    detail: "在 Antigravity 会话中运行 /swarm 后，此处会展示实时看板。",
  };
}

function collectSwarmThemeTokens() {
  if (typeof window === "undefined" || !window.getComputedStyle) return {};
  const styles = window.getComputedStyle(document.documentElement);
  const tokens = {};
  for (const [sourceVar, targetVar] of HOST_THEME_TOKEN_MAP) {
    const value = styles.getPropertyValue(sourceVar).trim();
    if (value.length > 0) tokens[targetVar] = value;
  }
  return tokens;
}

function threadKey(threadRef) {
  return `${threadRef.environmentId}:${threadRef.threadId}`;
}

export function activate(host) {
  const React = host.React;
  const h = React.createElement;
  const { useEffect, useRef, useState } = React;

  const infoCache = new Map(); // key -> { value, expiresAt }
  const inFlightInfo = new Map(); // key -> Promise
  const pendingTabs = new Map(); // key -> { tab, requestId, expiresAt }
  const autoOpenedKeys = new Set();
  const listeners = new Set();
  let reqSeq = 0;
  let disposed = false;

  const emit = () => {
    for (const fn of [...listeners]) {
      try {
        fn();
      } catch {
        // ignore
      }
    }
  };

  const getCachedInfo = (ref) => {
    const entry = infoCache.get(threadKey(ref));
    if (!entry) return null;
    if (entry.expiresAt < Date.now()) {
      infoCache.delete(threadKey(ref));
      return null;
    }
    return entry.value;
  };

  const getPendingTab = (ref) => {
    const entry = pendingTabs.get(threadKey(ref));
    if (!entry) return null;
    if (entry.expiresAt < Date.now()) {
      pendingTabs.delete(threadKey(ref));
      return null;
    }
    return entry;
  };

  const setPendingTab = (ref, tab) => {
    if (!tab) return;
    reqSeq += 1;
    pendingTabs.set(threadKey(ref), { tab, requestId: reqSeq, expiresAt: Date.now() + PENDING_TAB_TTL_MS });
    emit();
  };

  const refreshInfo = async (ref, signal, { force = false } = {}) => {
    const key = threadKey(ref);
    if (!force) {
      const cached = getCachedInfo(ref);
      if (cached !== null) return cached;
      const pending = inFlightInfo.get(key);
      if (pending) return pending;
    }
    const task = (async () => {
      try {
        const res = await host.http.fetch(
          ref.environmentId,
          `/threads/${encodeURIComponent(ref.threadId)}/info`,
          signal ? { signal } : undefined,
        );
        if (!res.ok) {
          const errorCode =
            res.status === 404
              ? "not-installed"
              : res.status === 401 || res.status === 403
                ? "unauthorized"
                : "http-error";
          const failed = { available: false, errorCode, status: res.status };
          infoCache.set(key, { value: failed, expiresAt: Date.now() + NEGATIVE_INFO_TTL_MS });
          emit();
          return failed;
        }
        const data = await res.json();
        const ttl = data?.available ? INFO_TTL_MS : NEGATIVE_INFO_TTL_MS;
        infoCache.set(key, { value: data, expiresAt: Date.now() + ttl });
        emit();
        if (!disposed && host.config?.autoOpen === true && data?.available && data.swarmId) {
          const autoKey = `${key}:${data.swarmId}`;
          if (!autoOpenedKeys.has(autoKey)) {
            autoOpenedKeys.add(autoKey);
            host.panels.open(ref, "swarm", { proactiveKey: data.swarmId });
          }
        }
        return data;
      } catch (err) {
        if (err?.name === "AbortError") return null;
        const failed = {
          available: false,
          errorCode: "network-error",
          message: err instanceof Error ? err.message : String(err),
        };
        infoCache.set(key, { value: failed, expiresAt: Date.now() + NEGATIVE_INFO_TTL_MS });
        emit();
        return failed;
      } finally {
        if (inFlightInfo.get(key) === task) {
          inFlightInfo.delete(key);
        }
      }
    })();
    inFlightInfo.set(key, task);
    return task;
  };

  function ThreadSwarmPanel({ threadRef, workspaceRoot }) {
    const iframeRef = useRef(null);
    const [frozenSrc, setFrozenSrc] = useState(null);
    const [iframeReady, setIframeReady] = useState(false);
    const [initialReqId, setInitialReqId] = useState(0);
    const [info, setInfo] = useState(() => getCachedInfo(threadRef));
    const [loading, setLoading] = useState(true);
    const [pendingTab, setLocalPendingTab] = useState(() => getPendingTab(threadRef));

    useEffect(() => {
      const onChange = () => {
        setInfo(getCachedInfo(threadRef));
        setLocalPendingTab(getPendingTab(threadRef));
      };
      listeners.add(onChange);
      return () => {
        listeners.delete(onChange);
      };
    }, [threadRef.environmentId, threadRef.threadId]);

    useEffect(() => {
      let cancelled = false;
      const controller = new AbortController();
      setLoading(true);
      setFrozenSrc(null);
      setIframeReady(false);
      (async () => {
        const [freshInfo, access] = await Promise.all([
          refreshInfo(threadRef, controller.signal, { force: true }),
          host.http.resolveAccess(threadRef.environmentId, true),
        ]);
        if (cancelled) return;
        setInfo(freshInfo);
        if (freshInfo?.available && access) {
          const latestPending = getPendingTab(threadRef);
          const url = new URL(
            host.http.buildUrl(access, `/threads/${encodeURIComponent(threadRef.threadId)}/`),
          );
          if (latestPending?.tab) url.searchParams.set("tab", latestPending.tab);
          setInitialReqId(latestPending?.requestId ?? 0);
          setFrozenSrc(url.toString());
        }
        setLoading(false);
      })();
      return () => {
        cancelled = true;
        controller.abort();
      };
    }, [threadRef.environmentId, threadRef.threadId]);

    const iframeOrigin = frozenSrc ? new URL(frozenSrc).origin : null;

    useEffect(() => {
      if (!iframeReady || !iframeOrigin) return;
      const pushTheme = () => {
        iframeRef.current?.contentWindow?.postMessage(
          { type: "t3:swarm:theme", tokens: collectSwarmThemeTokens() },
          iframeOrigin,
        );
      };
      pushTheme();
      const observer = new MutationObserver(pushTheme);
      observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["class", "style", "data-theme"],
      });
      return () => observer.disconnect();
    }, [iframeReady, iframeOrigin]);

    useEffect(() => {
      if (!iframeReady || !iframeOrigin || !pendingTab || pendingTab.requestId <= initialReqId) {
        return;
      }
      iframeRef.current?.contentWindow?.postMessage(
        { type: "t3:swarm:select-tab", tab: pendingTab.tab },
        iframeOrigin,
      );
    }, [iframeReady, iframeOrigin, pendingTab, initialReqId]);

    useEffect(() => {
      const onMessage = (event) => {
        const frameWin = iframeRef.current?.contentWindow;
        if (!frameWin || event.source !== frameWin || !event.data || typeof event.data !== "object") {
          return;
        }
        const msg = event.data;
        if (msg.type === "t3:swarm:ready") {
          setIframeReady(true);
          return;
        }
        if (msg.type === "t3:swarm:refresh-auth" && iframeOrigin) {
          void host.http.resolveAccess(threadRef.environmentId, true).then((fresh) => {
            frameWin.postMessage(
              { type: "t3:swarm:auth", wsTicket: fresh?.query?.wsTicket ?? "" },
              iframeOrigin,
            );
          });
          return;
        }
        if (msg.type === "t3:swarm:open-conversation") {
          const convId = String(msg.conversationId ?? "");
          if (!convId) return;
          const tryOpen = (snapshot) => {
            const targetThreadId = snapshot?.memberThreads?.[convId];
            if (convId === snapshot?.swarmId || targetThreadId === threadRef.threadId) {
              host.rightPanel.focusMainComposer();
              return true;
            }
            if (targetThreadId) {
              host.rightPanel.openThread(threadRef, targetThreadId);
              return true;
            }
            return false;
          };
          if (tryOpen(getCachedInfo(threadRef))) return;
          void refreshInfo(threadRef, undefined, { force: true }).then((fresh) => {
            if (!tryOpen(fresh)) {
              host.toast?.info?.("未找到对应的子代理会话");
            }
          });
          return;
        }
        if (msg.type === "t3:swarm:open-file") {
          const rawPath = msg.payload?.filePath ?? msg.payload?.uri ?? msg.payload?.path ?? "";
          const rel = parseFileUriToWorkspaceRelativePath(String(rawPath), workspaceRoot);
          if (rel) {
            host.rightPanel.openFile(threadRef, rel);
          } else {
            host.toast?.info?.("无法打开工作区外的文件");
          }
        }
      };
      window.addEventListener("message", onMessage);
      return () => window.removeEventListener("message", onMessage);
    }, [threadRef.environmentId, threadRef.threadId, workspaceRoot, iframeOrigin]);

    if (loading) {
      return h(
        "div",
        { className: "flex h-full items-center justify-center p-6 text-xs text-muted-foreground" },
        "正在加载 Swarm 面板…",
      );
    }

    if (!info?.available || !frozenSrc) {
      const msg = describeUnavailableSwarm(info);
      return h(
        "div",
        { className: "flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-xs text-muted-foreground" },
        h("p", { className: "font-medium text-foreground text-sm" }, msg.title),
        h("p", { className: "max-w-xs" }, msg.detail),
      );
    }

    return h(
      "div",
      { "data-testid": "thread-swarm-panel", className: "flex h-full min-h-0 flex-1 flex-col" },
      h("iframe", {
        ref: iframeRef,
        title: "Swarm",
        src: frozenSrc,
        className: "h-full min-h-0 w-full flex-1 border-0 bg-background",
      }),
    );
  }

  host.panels.register([
    {
      id: "swarm",
      title: "Swarm",
      description: "实时查看 Antigravity swarm_board 概览、消息板、成员与依赖图。",
      shortcut: "W",
      quickActionInSubagents: true,
      component: ThreadSwarmPanel,
    },
  ]);

  host.markdown.allowProtocols(["sidecar:"]);
  const unregLink = host.markdown.registerLinkHandler(({ href, text, threadRef }) => {
    const parsed = parseSwarmSidecarHref(href);
    if (!parsed) return null;
    const label = text && !parseSwarmSidecarHref(text) ? text : "Open Swarm";
    return {
      label,
      icon: "network",
      onClick: () => {
        if (!threadRef) return;
        setPendingTab(threadRef, parsed.tab);
        host.panels.open(threadRef, "swarm");
      },
    };
  });

  const cleanupDom = [];
  if (typeof window !== "undefined" && typeof document !== "undefined") {
    host.style?.(SWARM_LAUNCHER_CSS);

    let entitiesMod = null;
    let entitiesLoadStarted = false;
    const ensureEntitiesModule = () => {
      if (entitiesMod || entitiesLoadStarted || !host.modules?.load) return;
      entitiesLoadStarted = true;
      void host.modules
        .load("state/entities")
        .then((mod) => {
          entitiesMod = mod;
          scheduleSync();
        })
        .catch(() => {
          entitiesMod = null;
        });
    };

    const showOpenButton = host.config?.showOpenButton !== false;
    let activeRef = null;

    const removeAllInlineButtons = () => {
      for (const node of document.querySelectorAll("[data-t3-swarm-inline-link]")) {
        node.remove();
      }
    };

    const createInlineRow = (messageId) => {
      const row = document.createElement("div");
      row.dataset.t3SwarmInlineLink = messageId;
      row.className = "t3-swarm-inline-row";

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "t3-swarm-inline-btn";
      btn.innerHTML = `${SWARM_LAUNCHER_SVG}<span>Open the Swarm UI</span>`;
      btn.addEventListener("click", () => {
        if (!activeRef) return;
        host.panels.open(activeRef, "swarm", { activateExisting: true });
      });
      row.appendChild(btn);
      return row;
    };

    const syncLauncher = () => {
      if (disposed) {
        removeAllInlineButtons();
        return;
      }
      const nextRef = parseThreadRefFromLocation(window.location);
      activeRef = nextRef;
      if (!nextRef) {
        removeAllInlineButtons();
        return;
      }
      const info = getCachedInfo(nextRef);
      if (info === null) {
        removeAllInlineButtons();
        void refreshInfo(nextRef);
        return;
      }
      if (!info.available || !showOpenButton) {
        removeAllInlineButtons();
        return;
      }

      ensureEntitiesModule();
      const readTurnItems = entitiesMod?.readThreadTurnItems;
      const turnItems = typeof readTurnItems === "function" ? readTurnItems(nextRef) : [];
      const targetMessageIds = findSwarmAssistantMessageIds(turnItems);

      if (targetMessageIds.size === 0) {
        removeAllInlineButtons();
        return;
      }

      // Remove inline buttons that do not belong to the active target message IDs.
      for (const existing of document.querySelectorAll("[data-t3-swarm-inline-link]")) {
        const msgId = existing.getAttribute("data-t3-swarm-inline-link");
        const hostRow = existing.closest(
          '[data-timeline-row-kind="message"][data-message-role="assistant"]',
        );
        if (!msgId || !targetMessageIds.has(msgId) || hostRow?.getAttribute("data-message-id") !== msgId) {
          existing.remove();
        }
      }

      // Mount an inline button right after the reply markdown block on each matching assistant row.
      const assistantRows = document.querySelectorAll(
        '[data-chat-column] [data-timeline-row-kind="message"][data-message-role="assistant"][data-message-id]',
      );
      for (const rowEl of assistantRows) {
        const msgId = rowEl.getAttribute("data-message-id");
        if (!msgId || !targetMessageIds.has(msgId)) continue;
        const textContainer = rowEl.querySelector('[data-thread-find-text="true"]');
        if (!textContainer || !textContainer.parentElement) continue;
        const existing = textContainer.parentElement.querySelector(
          `:scope > [data-t3-swarm-inline-link="${CSS.escape(msgId)}"]`,
        );
        if (existing) continue;
        textContainer.insertAdjacentElement("afterend", createInlineRow(msgId));
      }
    };

    let syncTimer = null;
    const scheduleSync = () => {
      if (disposed || syncTimer !== null) return;
      syncTimer = setTimeout(() => {
        syncTimer = null;
        syncLauncher();
      }, 60);
    };

    listeners.add(scheduleSync);
    window.addEventListener("hashchange", scheduleSync);
    window.addEventListener("popstate", scheduleSync);

    let observer = null;
    if (typeof MutationObserver !== "undefined" && document.body) {
      const isSwarmNode = (node) =>
        node instanceof Element &&
        (node.hasAttribute("data-t3-swarm-inline-link") ||
          node.closest?.("[data-t3-swarm-inline-link]") !== null);

      observer = new MutationObserver((records) => {
        for (const rec of records) {
          if (isSwarmNode(rec.target)) continue;
          let onlySelf = true;
          for (const node of [...rec.addedNodes, ...rec.removedNodes]) {
            if (!isSwarmNode(node)) {
              onlySelf = false;
              break;
            }
          }
          if (!onlySelf) {
            scheduleSync();
            return;
          }
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
    }

    const unsubShells = host.threads?.subscribeShells?.(() => {
      if (disposed) return;
      const currentRef = parseThreadRefFromLocation(window.location);
      if (!currentRef) return;
      const cached = getCachedInfo(currentRef);
      if (!cached || !cached.available) {
        void refreshInfo(currentRef);
      }
      scheduleSync();
    });

    ensureEntitiesModule();
    syncLauncher();

    cleanupDom.push(() => {
      if (syncTimer !== null) {
        clearTimeout(syncTimer);
        syncTimer = null;
      }
      listeners.delete(scheduleSync);
      window.removeEventListener("hashchange", scheduleSync);
      window.removeEventListener("popstate", scheduleSync);
      observer?.disconnect();
      unsubShells?.();
      removeAllInlineButtons();
    });
  }

  return () => {
    disposed = true;
    for (const fn of cleanupDom) fn();
    unregLink?.();
    listeners.clear();
    infoCache.clear();
    inFlightInfo.clear();
    pendingTabs.clear();
  };
}
