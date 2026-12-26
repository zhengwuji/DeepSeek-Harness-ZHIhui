#!/usr/bin/env node
/**
 * Sync or bump the sequential repository version (`vN` <-> `N.0.0`) across all files listed in AGENTS.md.
 * Usage:
 *   node scripts/bump-version.mjs            # increment vN -> v(N+1)
 *   node scripts/bump-version.mjs --set v2   # set explicit version v2
 *   node scripts/bump-version.mjs --check    # verify consistency without modifying files
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

function readText(rel) {
  return fs.readFileSync(path.join(repoRoot, rel), 'utf8');
}

function writeText(rel, content) {
  fs.writeFileSync(path.join(repoRoot, rel), content, 'utf8');
}

function parseArgs(argv) {
  const opts = { check: false, set: '' };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--check') opts.check = true;
    else if (a === '--set' && argv[i + 1]) {
      opts.set = argv[i + 1].trim();
      i += 1;
    }
  }
  return opts;
}

function countMcpTools() {
  const src = readText('antigravity-plugin/server/mcp-server.mjs');
  const startIdx = src.indexOf('const TOOLS = [');
  const endIdx = src.indexOf('const PROMPTS = [');
  const slice = startIdx >= 0 && endIdx > startIdx ? src.slice(startIdx, endIdx) : src;
  const matches = slice.match(/^\s*name:\s*'dsh_[^']+'/gm);
  return matches ? matches.length : 0;
}

function applyReplacements(rel, rules, { check = false, errors = [] } = {}) {
  const before = readText(rel);
  let after = before;
  for (const rule of rules) {
    if (!rule.match.test(after)) {
      errors.push(`[${rel}] missing pattern for ${rule.label}`);
      continue;
    }
    after = after.replace(rule.match, rule.replace);
  }
  if (check) {
    if (after !== before) {
      errors.push(`[${rel}] version string out of sync`);
    }
    return false;
  }
  if (after !== before) {
    writeText(rel, after);
    return true;
  }
  return false;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const rawCurrent = readText('VERSION').trim();
  const curMatch = rawCurrent.match(/^v([1-9]\d*)$/);
  if (!curMatch) {
    console.error(`[ERROR] VERSION must match vN (got ${JSON.stringify(rawCurrent)})`);
    process.exit(1);
  }
  const curNum = Number(curMatch[1]);
  let targetNum = curNum;
  if (opts.check) {
    targetNum = curNum;
  } else if (opts.set) {
    const m = opts.set.match(/^v([1-9]\d*)$/);
    if (!m) {
      console.error(`[ERROR] --set must match vN (got ${JSON.stringify(opts.set)})`);
      process.exit(1);
    }
    targetNum = Number(m[1]);
  } else {
    targetNum = curNum + 1;
  }

  const vStr = `v${targetNum}`;
  const semver = `${targetNum}.0.0`;
  const toolCount = countMcpTools();
  const errors = [];
  const changed = [];

  const fileRules = [
    ['dsh-plugin/package.json', [
      { label: 'version', match: /"version":\s*"[^"]+"/, replace: `"version": "${semver}"` },
      { label: 'description', match: /("description":\s*"DSH 远程指挥中心 )v\d+(：)/, replace: `$1${vStr}$2` },
    ]],
    ['antigravity-plugin/plugin.json', [
      { label: 'version', match: /"version":\s*"[^"]+"/, replace: `"version": "${semver}"` },
    ]],
    ['dsh-plugin/lib/store.js', [
      { label: 'PLUGIN_VERSION', match: /export const PLUGIN_VERSION = '[^']+';/, replace: `export const PLUGIN_VERSION = '${semver}';` },
    ]],
    ['antigravity-plugin/server/mcp-server.mjs', [
      { label: 'header comment', match: /(DSH Commander \()v\d+(\)\.)/, replace: `$1${vStr}$2` },
      { label: 'SERVER_VERSION', match: /const SERVER_VERSION = '[^']+';/, replace: `const SERVER_VERSION = '${semver}';` },
    ]],
    ['antigravity-plugin/server/mcp-readonly.mjs', [
      { label: 'header comment', match: /(DSH Commander \()v\d+(\)\.)/, replace: `$1${vStr}$2` },
      { label: 'SERVER_VERSION', match: /const SERVER_VERSION = '[^']+';/, replace: `const SERVER_VERSION = '${semver}';` },
    ]],
    ['dsh-plugin/runtime/mcp-server.mjs', [
      { label: 'header comment', match: /(DSH Commander \()v\d+(\)\.)/, replace: `$1${vStr}$2` },
      { label: 'SERVER_VERSION', match: /const SERVER_VERSION = '[^']+';/, replace: `const SERVER_VERSION = '${semver}';` },
    ]],
    ['dsh-plugin/runtime/mcp-readonly.mjs', [
      { label: 'header comment', match: /(DSH Commander \()v\d+(\)\.)/, replace: `$1${vStr}$2` },
      { label: 'SERVER_VERSION', match: /const SERVER_VERSION = '[^']+';/, replace: `const SERVER_VERSION = '${semver}';` },
    ]],
    ['antigravity-plugin/ui/dashboard.html', [
      { label: 'title', match: /(<title>DSH 指挥中心 \()v\d+(\)<\/title>)/, replace: `$1${vStr}$2` },
      { label: 'verBadge', match: /(<span id="verBadge" class="badge">)v\d+(<\/span>)/, replace: `$1${vStr}$2` },
    ]],
    ['dsh-plugin/runtime/dashboard.html', [
      { label: 'title', match: /(<title>DSH 指挥中心 \()v\d+(\)<\/title>)/, replace: `$1${vStr}$2` },
      { label: 'verBadge', match: /(<span id="verBadge" class="badge">)v\d+(<\/span>)/, replace: `$1${vStr}$2` },
    ]],
    ['dsh-plugin/lib/client.js', [
      { label: 'header comment', match: /(^\s*\*\s*DSH Commander )v\d+( 浏览器端 UI)/m, replace: `$1${vStr}$2` },
      { label: 'loading text', match: /('正在加载 DSH 指挥中心 )v\d+(\.\.\.')/, replace: `$1${vStr}$2` },
    ]],
    ['README.md', [
      { label: 'title', match: /(`dsh-commander` )v\d+(\))/, replace: `$1${vStr}$2` },
      { label: 'feature heading', match: /(## 核心功能清单（)v\d+(）)/, replace: `$1${vStr}$2` },
    ]],
    ['AI使用教程.md', [
      { label: 'title', match: /(`dsh-commander` )v\d+(\))/, replace: `$1${vStr}$2` },
    ]],
    ['dsh-plugin/README.md', [
      { label: 'title', match: /(# dsh-commander \()v\d+(\))/, replace: `$1${vStr}$2` },
    ]],
    ['antigravity-plugin/rules/AGENTS.md', [
      { label: 'title', match: /(# DSH Commander 协同开发规范 \()v\d+(\))/, replace: `$1${vStr}$2` },
    ]],
    ['antigravity-plugin/skills/dsh-commander/SKILL.md', [
      { label: 'title', match: /(# DSH Commander 协同指挥技能 \()v\d+(\))/, replace: `$1${vStr}$2` },
    ]],
  ];

  if (opts.check) {
    for (const [rel, rules] of fileRules) {
      applyReplacements(rel, rules, { check: true, errors });
    }
    // Verify canonical runtime MCP copies are byte-identical (zero drift guarantee)
    for (const f of ['mcp-server.mjs', 'mcp-readonly.mjs']) {
      const a = path.join(repoRoot, 'antigravity-plugin', 'server', f);
      const b = path.join(repoRoot, 'dsh-plugin', 'runtime', f);
      if (!fs.existsSync(a) || !fs.existsSync(b) || !fs.readFileSync(a).equals(fs.readFileSync(b))) {
        errors.push(`[runtime drift] antigravity-plugin/server/${f} and dsh-plugin/runtime/${f} are not identical`);
      }
    }
    const uiA = path.join(repoRoot, 'antigravity-plugin', 'ui', 'dashboard.html');
    const uiB = path.join(repoRoot, 'dsh-plugin', 'runtime', 'dashboard.html');
    if (!fs.existsSync(uiA) || !fs.existsSync(uiB) || !fs.readFileSync(uiA).equals(fs.readFileSync(uiB))) {
      errors.push('[runtime drift] antigravity-plugin/ui/dashboard.html and dsh-plugin/runtime/dashboard.html are not identical');
    }
    if (toolCount > 0) {
      const tutorial = readText('AI使用教程.md');
      const skill = readText('antigravity-plugin/skills/dsh-commander/SKILL.md');
      if (!tutorial.includes(`**${toolCount} 个 MCP 工具**`) || !tutorial.includes(`## 五、${toolCount} 个 MCP 工具速查表`)) {
        errors.push(`[AI使用教程.md] MCP tool count does not match ${toolCount}`);
      }
      if (!skill.includes(`核心 MCP 工具清单（${toolCount} 个）`)) {
        errors.push(`[antigravity-plugin/skills/dsh-commander/SKILL.md] MCP tool count does not match ${toolCount}`);
      }
    }
    if (errors.length > 0) {
      console.error(`[FAIL] Version check failed for ${vStr} (${semver}):`);
      for (const e of errors) console.error('  -', e);
      process.exit(1);
    }
    console.log(`[OK] All files match ${vStr} (${semver}); MCP tool count = ${toolCount}`);
    return;
  }

  writeText('VERSION', `${vStr}\n`);
  if (rawCurrent !== vStr) changed.push('VERSION');
  for (const [rel, rules] of fileRules) {
    if (applyReplacements(rel, rules, { check: false, errors })) {
      changed.push(rel);
    }
  }
  if (errors.length > 0) {
    console.error('[WARN] Some patterns did not match:');
    for (const e of errors) console.error('  -', e);
    process.exit(1);
  }
  console.log(`[OK] Version updated: ${rawCurrent} -> ${vStr} (${semver}); changed ${changed.length} file(s): ${changed.join(', ')}`);
}

main();
