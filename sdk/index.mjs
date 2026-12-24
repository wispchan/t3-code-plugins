/**
 * Zero-dependency helper utilities for T3 Code plugins.
 * Compatible with official @t3tools/plugin-sdk plugin.json apiVersion: 1 contract.
 */

export function definePlugin(activateOrDef) {
  if (typeof activateOrDef === "function") {
    return { activate: activateOrDef };
  }
  return activateOrDef;
}

export const ACTIVE_RUNTIME_STATUSES = new Set([
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
]);

export function isRuntimeActive(shell) {
  if (!shell || typeof shell !== "object") return false;
  if (shell.remoteWorking === true) return true;
  const status = shell.runtime?.status;
  return typeof status === "string" && ACTIVE_RUNTIME_STATUSES.has(status);
}
