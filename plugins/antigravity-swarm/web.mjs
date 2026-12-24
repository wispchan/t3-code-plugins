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
const PENDING_TAB_TTL_MS = 60_000;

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
  const pendingTabs = new Map(); // key -> { tab, requestId, expiresAt }
  const autoOpenedKeys = new Set();
  const listeners = new Set();
  let reqSeq = 0;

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

  const refreshInfo = async (ref, signal) => {
    try {
      const res = await host.http.fetch(
        ref.environmentId,
        `/threads/${encodeURIComponent(ref.threadId)}/info`,
        signal ? { signal } : undefined,
      );
      if (!res.ok) return null;
      const data = await res.json();
      infoCache.set(threadKey(ref), { value: data, expiresAt: Date.now() + INFO_TTL_MS });
      emit();
      if (host.config?.autoOpen === true && data?.available && data.swarmId) {
        const autoKey = `${threadKey(ref)}:${data.swarmId}`;
        if (!autoOpenedKeys.has(autoKey)) {
          autoOpenedKeys.add(autoKey);
          host.panels.open(ref, "swarm", { proactiveKey: data.swarmId });
        }
      }
      return data;
    } catch {
      return null;
    }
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
          refreshInfo(threadRef, controller.signal),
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
          const latest = getCachedInfo(threadRef);
          const targetThreadId = latest?.memberThreads?.[convId];
          if (convId === latest?.swarmId || targetThreadId === threadRef.threadId) {
            host.rightPanel.focusMainComposer();
          } else if (targetThreadId) {
            host.rightPanel.openThread(threadRef, targetThreadId);
          } else {
            host.toast?.info?.("未找到对应的子代理会话");
          }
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
      return h(
        "div",
        { className: "flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-xs text-muted-foreground" },
        h("p", { className: "font-medium text-foreground text-sm" }, "当前会话没有 Swarm 数据"),
        h("p", null, "在 Antigravity 会话中运行 /swarm 后，此处会展示实时看板。"),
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

  return () => {
    unregLink?.();
    listeners.clear();
    infoCache.clear();
    pendingTabs.clear();
  };
}
