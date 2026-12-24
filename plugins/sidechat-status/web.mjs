/**
 * local.sidechat-status — Web plugin for T3 Code (apiVersion: 1).
 *
 * Elevates parent threads into the Sidebar "Working" section whenever one or
 * more child side chats (lineage.sideChat === true) are actively running, adds
 * a running/unseen badge count, and optionally unsettles settled parent threads.
 */

const ACTIVE_RUNTIME_STATUSES = new Set([
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
]);

export function isShellActive(shell) {
  if (!shell || typeof shell !== "object") return false;
  if (shell.remoteWorking === true) return true;
  const status = shell.runtime?.status;
  return typeof status === "string" && ACTIVE_RUNTIME_STATUSES.has(status);
}

function getShellLineage(shell) {
  return shell?.lineage ?? shell?.source?.lineage ?? null;
}

function getSideChatStartedAt(shell) {
  return (
    shell?.latestRun?.startedAt ??
    shell?.latestRun?.requestedAt ??
    shell?.runtime?.updatedAt ??
    shell?.createdAt ??
    null
  );
}

function isSideChatUnseen(shell, getLastVisitedAt) {
  const completedAt = shell?.latestRun?.completedAt;
  const status = shell?.latestRun?.status;
  if (!completedAt || status === "interrupted" || status === "cancelled") {
    return false;
  }
  const completedMs = Date.parse(completedAt);
  if (Number.isNaN(completedMs)) return false;

  const sideVisited =
    (typeof getLastVisitedAt === "function"
      ? getLastVisitedAt({ environmentId: shell.environmentId, threadId: shell.id })
      : null) ?? shell?.lastVisitedAt ?? null;
  if (!sideVisited) return false;
  const visitedMs = Date.parse(sideVisited);
  if (Number.isNaN(visitedMs)) return true;
  return completedMs > visitedMs;
}

/**
 * Pure aggregation helper: maps `${environmentId}:${parentThreadId}` to
 * `{ running, unseen, startedAt, latestActiveRunKey }`.
 */
export function computeSideChatMetrics(shells, getLastVisitedAt) {
  const metrics = new Map();
  if (!Array.isArray(shells)) return metrics;

  for (const shell of shells) {
    if (!shell || shell.archivedAt != null) continue;
    const lineage = getShellLineage(shell);
    if (!lineage || lineage.sideChat !== true || !lineage.parentThreadId) continue;

    const envId = String(shell.environmentId ?? "");
    const parentId = String(lineage.parentThreadId);
    if (!envId || !parentId) continue;

    const running = isShellActive(shell);
    const unseen = !running && isSideChatUnseen(shell, getLastVisitedAt);
    if (!running && !unseen) continue;

    const key = `${envId}:${parentId}`;
    const existing = metrics.get(key) ?? {
      environmentId: envId,
      parentThreadId: parentId,
      running: 0,
      unseen: 0,
      startedAt: null,
      latestActiveRunKey: null,
    };

    if (running) {
      existing.running += 1;
      const candidateStart = getSideChatStartedAt(shell);
      if (candidateStart) {
        if (!existing.startedAt || Date.parse(candidateStart) < Date.parse(existing.startedAt)) {
          existing.startedAt = candidateStart;
        }
      }
      const runMarker = `${shell.id}:${shell.latestRun?.runId ?? shell.runtime?.updatedAt ?? "active"}`;
      existing.latestActiveRunKey = existing.latestActiveRunKey
        ? `${existing.latestActiveRunKey}|${runMarker}`
        : runMarker;
    } else if (unseen) {
      existing.unseen += 1;
    }

    metrics.set(key, existing);
  }

  return metrics;
}

function metricsSignature(map) {
  if (map.size === 0) return "";
  const parts = [];
  for (const [key, val] of map.entries()) {
    parts.push(`${key}=${val.running}:${val.unseen}:${val.startedAt ?? ""}`);
  }
  parts.sort();
  return parts.join(";");
}

function resolveDefaultLabel(configured) {
  if (typeof configured === "string" && configured.trim().length > 0) {
    return configured.trim();
  }
  const lang = (typeof navigator !== "undefined" ? navigator.language : "") || "";
  return lang.toLowerCase().startsWith("zh") ? "侧聊中" : "Side chat";
}

function formatBadgeLabel(running, unseen) {
  const lang = (typeof navigator !== "undefined" ? navigator.language : "") || "";
  const isZh = lang.toLowerCase().startsWith("zh");
  const parts = [];
  if (running > 0) {
    parts.push(isZh ? `侧聊 · ${running} 运行中` : `Side chats · ${running} running`);
  }
  if (unseen > 0) {
    parts.push(isZh ? `侧聊已完成 (${unseen})` : `Side chats · Done (${unseen})`);
  }
  return parts.join(" · ");
}

export function activate(host) {
  const autoUnsettle = host.config?.autoUnsettle !== false;
  const workingLabel = resolveDefaultLabel(host.config?.label);
  let latestMetrics = new Map();
  let lastSig = "";
  const unsettledRunKeys = new Set();

  const updateFromShells = (shells) => {
    const nextMetrics = computeSideChatMetrics(shells, (ref) =>
      host.threads.getLastVisitedAt ? host.threads.getLastVisitedAt(ref) : null,
    );
    const nextSig = metricsSignature(nextMetrics);
    latestMetrics = nextMetrics;

    if (autoUnsettle && Array.isArray(shells)) {
      const shellsByKey = new Map();
      for (const s of shells) {
        if (s?.environmentId && s?.id) {
          shellsByKey.set(`${s.environmentId}:${s.id}`, s);
        }
      }
      for (const [parentKey, m] of nextMetrics.entries()) {
        if (m.running <= 0 || !m.latestActiveRunKey) continue;
        const parentShell = shellsByKey.get(parentKey);
        if (!parentShell || parentShell.settledOverride !== "settled") continue;
        const attemptKey = `${parentKey}:${m.latestActiveRunKey}`;
        if (unsettledRunKeys.has(attemptKey)) continue;
        unsettledRunKeys.add(attemptKey);
        void host.threads
          .unsettle?.({ environmentId: m.environmentId, threadId: m.parentThreadId })
          ?.catch?.(() => undefined);
      }
    }

    if (nextSig !== lastSig) {
      lastSig = nextSig;
      host.threads.notifyActivityChanged();
    }
  };

  const unregResolver = host.threads.registerActivityResolver((thread) => {
    if (!thread || !thread.environmentId || !thread.id) return null;
    const m = latestMetrics.get(`${thread.environmentId}:${thread.id}`);
    if (!m) return null;
    const parentActive = isShellActive(thread);
    return {
      working: m.running > 0,
      onlyWorking: m.running > 0 && !parentActive,
      label: workingLabel,
      startedAt: m.startedAt,
      runningCount: m.running,
      unseenCount: m.unseen,
      badgeLabel: formatBadgeLabel(m.running, m.unseen),
    };
  });

  const unsubShells = host.threads.subscribeShells(updateFromShells);

  return () => {
    unsubShells?.();
    unregResolver?.();
    latestMetrics = new Map();
    host.threads.notifyActivityChanged();
  };
}
