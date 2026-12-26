import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CommanderBridgeServer } from '../dsh-plugin/lib/bridge-server.js';
import { DshAdapter } from '../dsh-plugin/lib/dsh-adapter.js';
import { CommanderStore } from '../dsh-plugin/lib/store.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

test('v12 Antigravity sidecar manifest and synced dashboard.html are valid', () => {
  const sidecarPath = path.join(repoRoot, 'antigravity-plugin', 'sidecars', 'panel', 'sidecar.json');
  const sidecar = JSON.parse(fs.readFileSync(sidecarPath, 'utf8'));
  assert.equal(sidecar.has_web_ui, true);
  assert.equal(sidecar.ui_config?.views?.[0]?.entrypoint, 'SIDECAR_UI_ENTRYPOINT_AUX_PANE');
  assert.equal(sidecar.display_name, 'DSH 指挥中心');

  const uiA = path.join(repoRoot, 'antigravity-plugin', 'ui', 'dashboard.html');
  const uiB = path.join(repoRoot, 'dsh-plugin', 'runtime', 'dashboard.html');
  assert.equal(fs.readFileSync(uiA).equals(fs.readFileSync(uiB)), true);
});

test('v12 universal /ui serves token-free HTML, guards Host/Origin, protects /v1/clients/install, and open-ui works', async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-v12-ui-'));
  const store = new CommanderStore(stateDir);
  store.saveConfig({ port: 0, readonlyEnabled: true, readonlyAllowedProjects: ['demo'] });
  store.stageRuntimeFiles(path.join(repoRoot, 'dsh-plugin', 'runtime'));

  const ctx = {
    get() { return null; },
    logger: { info() {}, warn() {}, error() {}, debug() {} },
  };
  const adapter = new DshAdapter(ctx, store, ctx.logger);
  const bridge = new CommanderBridgeServer(adapter, store, ctx.logger);
  const port = await bridge.start();
  const baseUrl = `http://127.0.0.1:${port}`;
  store.writeBridgeInfo(port);

  try {
    // 1. /ui serves HTML with zero secret leakage
    const uiRes = await fetch(`${baseUrl}/ui`);
    assert.equal(uiRes.status, 200);
    assert.match(uiRes.headers.get('content-type') || '', /text\/html/i);
    const html = await uiRes.text();
    assert.match(html, /DSH 指挥中心/);
    assert.ok(!html.includes(store.token));
    assert.ok(!html.includes(store.readonlyToken));

    // 2. Foreign Origin rejected on /ui too
    const badOrigin = await fetch(`${baseUrl}/ui`, { headers: { Origin: 'https://evil.example.com' } });
    assert.equal(badOrigin.status, 403);

    // 3. Readonly token CANNOT call /v1/clients/install
    const roInstall = await fetch(`${baseUrl}/v1/clients/install`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${store.readonlyToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: 'codex' }),
    });
    assert.equal(roInstall.status, 403);

    // 4. open-ui.mjs --print-only outputs correct URL
    const out = spawnSync(process.execPath, [path.join(repoRoot, 'scripts', 'open-ui.mjs'), '--print-only'], {
      env: { ...process.env, DSH_COMMANDER_BRIDGE_FILE: store.bridgePath },
      encoding: 'utf8',
    });
    assert.equal(out.status, 0);
    assert.equal(out.stdout.trim(), `${baseUrl}/ui#token=${store.token}`);
  } finally {
    await bridge.stop();
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});
