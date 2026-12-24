#!/usr/bin/env node
/**
 * Idempotent symlink manager for t3-code-plugins.
 *
 * Usage:
 *   node scripts/link-plugins.mjs link   [--t3-home ~/.t3]
 *   node scripts/link-plugins.mjs unlink [--t3-home ~/.t3]
 *   node scripts/link-plugins.mjs status [--t3-home ~/.t3]
 */

import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PLUGINS_SRC_DIR = path.join(REPO_ROOT, "plugins");

function parseArgs(argv) {
  const args = argv.slice(2);
  let action = "status";
  let t3Home = process.env.T3CODE_HOME || path.join(os.homedir(), ".t3");
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "link" || arg === "unlink" || arg === "status") {
      action = arg;
    } else if (arg === "--t3-home" && args[i + 1]) {
      t3Home = args[i + 1];
      i += 1;
    } else if (arg === "-h" || arg === "--help") {
      console.log("Usage: node scripts/link-plugins.mjs <link|unlink|status> [--t3-home <dir>]");
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  const resolvedHome = t3Home.startsWith("~/")
    ? path.join(os.homedir(), t3Home.slice(2))
    : path.resolve(t3Home);
  return {
    action,
    t3Home: resolvedHome,
    targetPluginsDir: path.join(resolvedHome, "userdata", "plugins"),
  };
}

async function listLocalPlugins() {
  const entries = await fsp.readdir(PLUGINS_SRC_DIR, { withFileTypes: true });
  const results = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const pluginDir = path.join(PLUGINS_SRC_DIR, entry.name);
    const manifestPath = path.join(pluginDir, "plugin.json");
    if (!fs.existsSync(manifestPath)) continue;
    const manifest = JSON.parse(await fsp.readFile(manifestPath, "utf8"));
    results.push({ id: manifest.id, name: manifest.name, version: manifest.version, srcDir: pluginDir });
  }
  results.sort((a, b) => a.id.localeCompare(b.id));
  return results;
}

async function main() {
  const { action, targetPluginsDir } = parseArgs(process.argv);
  const plugins = await listLocalPlugins();

  if (action === "link") {
    await fsp.mkdir(targetPluginsDir, { recursive: true });
    for (const plugin of plugins) {
      const dest = path.join(targetPluginsDir, plugin.id);
      const existing = await fsp.lstat(dest).catch(() => null);
      if (existing) {
        if (existing.isSymbolicLink()) {
          const currentTarget = await fsp.readlink(dest);
          if (path.resolve(path.dirname(dest), currentTarget) === plugin.srcDir) {
            console.log(`[ok] ${plugin.id} -> ${plugin.srcDir} (already linked)`);
            continue;
          }
          await fsp.unlink(dest);
        } else {
          console.log(`[skip] ${plugin.id}: non-symlink directory exists at ${dest}`);
          continue;
        }
      }
      await fsp.symlink(plugin.srcDir, dest, "dir");
      console.log(`[linked] ${plugin.id} -> ${plugin.srcDir}`);
    }
    return;
  }

  if (action === "unlink") {
    for (const plugin of plugins) {
      const dest = path.join(targetPluginsDir, plugin.id);
      const existing = await fsp.lstat(dest).catch(() => null);
      if (!existing) {
        console.log(`[absent] ${plugin.id}`);
        continue;
      }
      if (!existing.isSymbolicLink()) {
        console.log(`[skip] ${plugin.id}: refusing to remove non-symlink at ${dest}`);
        continue;
      }
      const currentTarget = await fsp.readlink(dest);
      if (path.resolve(path.dirname(dest), currentTarget) !== plugin.srcDir) {
        console.log(`[skip] ${plugin.id}: symlink points elsewhere (${currentTarget})`);
        continue;
      }
      await fsp.unlink(dest);
      console.log(`[unlinked] ${plugin.id}`);
    }
    return;
  }

  console.log(`Target plugins dir: ${targetPluginsDir}`);
  for (const plugin of plugins) {
    const dest = path.join(targetPluginsDir, plugin.id);
    const existing = await fsp.lstat(dest).catch(() => null);
    if (!existing) {
      console.log(`  [unlinked] ${plugin.id} (v${plugin.version})`);
    } else if (existing.isSymbolicLink()) {
      const target = await fsp.readlink(dest);
      console.log(`  [linked]   ${plugin.id} (v${plugin.version}) -> ${target}`);
    } else {
      console.log(`  [copy]     ${plugin.id} (v${plugin.version}) at ${dest}`);
    }
  }
}

main().catch((err) => {
  console.error(`ERROR: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
