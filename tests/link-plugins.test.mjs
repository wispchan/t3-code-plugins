import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const LINK_SCRIPT = path.resolve("scripts/link-plugins.mjs");

test("link-plugins.mjs links, reports status, and unlinks cleanly in isolated home", async () => {
  const tmpHome = await fsp.mkdtemp(path.join(os.tmpdir(), "t3-link-plugins-test-"));
  try {
    await execFileAsync(process.execPath, [LINK_SCRIPT, "link", "--t3-home", tmpHome]);
    const pluginsDir = path.join(tmpHome, "userdata", "plugins");
    const sidechatLink = path.join(pluginsDir, "local.sidechat-status");
    const swarmLink = path.join(pluginsDir, "local.antigravity-swarm");
    assert.equal((await fsp.lstat(sidechatLink)).isSymbolicLink(), true);
    assert.equal((await fsp.lstat(swarmLink)).isSymbolicLink(), true);

    const statusOut = (
      await execFileAsync(process.execPath, [LINK_SCRIPT, "status", "--t3-home", tmpHome])
    ).stdout;
    assert.match(statusOut, /\[linked\]\s+local\.sidechat-status/);
    assert.match(statusOut, /\[linked\]\s+local\.antigravity-swarm/);

    await execFileAsync(process.execPath, [LINK_SCRIPT, "unlink", "--t3-home", tmpHome]);
    assert.equal(await fsp.lstat(sidechatLink).catch(() => null), null);
    assert.equal(await fsp.lstat(swarmLink).catch(() => null), null);
  } finally {
    await fsp.rm(tmpHome, { recursive: true, force: true });
  }
});
