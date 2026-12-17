import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const dshPluginDir = path.join(repoRoot, 'dsh-plugin');
const agyPluginSrc = path.join(repoRoot, 'antigravity-plugin');
const agyPluginDst = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'dsh-commander');

const args = new Set(process.argv.slice(2));
const onlyAgy = args.has('--antigravity-only');
const onlyDsh = args.has('--dsh-only');

if (!onlyDsh) {
  fs.mkdirSync(agyPluginDst, { recursive: true });
  fs.cpSync(agyPluginSrc, agyPluginDst, { recursive: true, force: true });
  console.log('[OK] Synced Antigravity plugin ->', agyPluginDst);
}

if (!onlyAgy) {
  console.log('[INFO] Installing DSH Desktop plugin (make sure DSH Desktop is closed first)...');
  execFileSync(process.execPath, [path.join(dshPluginDir, 'scripts', 'install-to-dsh.mjs')], {
    stdio: 'inherit',
  });
}
