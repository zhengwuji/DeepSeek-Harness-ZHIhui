#!/usr/bin/env node
/**
 * 4-stage diagnostic CLI for DSH Commander (v11).
 * Checks:
 *  1) Authoritative runtime MCP files & hashes
 *  2) Bridge reachability, protocol version & stale running MCP callers
 *  3) Every external AI client (configured, script exists, hash matches, stdio probe)
 *  4) Read-only tunnel isolation status (default OFF; never prints tokens)
 *
 * Usage:
 *   node scripts/doctor.mjs
 *   node scripts/doctor.mjs --probe
 *   node scripts/doctor.mjs --json
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { detectExternalClients, verifyMcpStdio } from '../dsh-plugin/lib/client-installer.js';
import { resolveMcpServerPath, resolveReadonlyBridgeFile, resolveReadonlyMcpServerPath, resolveStateDir } from '../dsh-plugin/lib/store.js';

function sha16(filePath) {
  try {
    if (!fs.existsSync(filePath)) return '';
    return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex').slice(0, 16);
  } catch {
    return '';
  }
}

async function probeBridge(stateDir) {
  const bridgeFile = path.join(stateDir, 'bridge.json');
  if (!fs.existsSync(bridgeFile)) {
    return { reachable: false, reason: 'bridge.json missing (DSH Desktop may not be running)' };
  }
  try {
    const info = JSON.parse(fs.readFileSync(bridgeFile, 'utf8'));
    if (!info?.url || !info?.token) return { reachable: false, reason: 'bridge.json incomplete' };
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 3000);
    try {
      const resp = await fetch(`${info.url}/v1/health`, {
        headers: { Authorization: `Bearer ${info.token}`, 'x-dsh-caller': 'doctor' },
        signal: ac.signal,
      });
      if (!resp.ok) return { reachable: false, reason: `HTTP ${resp.status}` };
      const data = await resp.json();
      return {
        reachable: true,
        url: info.url,
        version: data.version || '',
        bridgeProtocolVersion: data.bridgeProtocolVersion || 1,
        expectedMcpHash: data.expectedMcpHash || '',
        staleCallers: Array.isArray(data.staleCallers) ? data.staleCallers : [],
        readonly: data.readonly || { enabled: false, tokenActive: false, allowedProjectsCount: 0 },
      };
    } finally {
      clearTimeout(t);
    }
  } catch (err) {
    return { reachable: false, reason: err?.message || String(err) };
  }
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const asJson = args.has('--json');
  const doProbe = args.has('--probe') || !asJson;
  const stateDir = resolveStateDir();
  const mcpPath = resolveMcpServerPath(stateDir);
  const roMcpPath = resolveReadonlyMcpServerPath(stateDir);
  const roBridgePath = resolveReadonlyBridgeFile(stateDir);
  const bridge = await probeBridge(stateDir);
  const clients = detectExternalClients(os.homedir(), mcpPath);
  const stdioProbe = doProbe && fs.existsSync(mcpPath) ? await verifyMcpStdio(mcpPath) : null;
  const readonlyProbe = doProbe && fs.existsSync(roMcpPath) ? await verifyMcpStdio(roMcpPath) : null;

  const report = {
    stateDir,
    runtime: {
      mcpServerPath: mcpPath,
      mcpServerExists: fs.existsSync(mcpPath),
      mcpHash: sha16(mcpPath),
      readonlyMcpPath: roMcpPath,
      readonlyMcpExists: fs.existsSync(roMcpPath),
      readonlyMcpHash: sha16(roMcpPath),
      readonlyBridgeExists: fs.existsSync(roBridgePath),
    },
    bridge,
    stdioProbe,
    readonlyProbe,
    clients: clients.map((c) => ({
      id: c.id,
      name: c.name,
      detected: c.detected,
      configured: c.configured,
      configuredScriptExists: c.configuredScriptExists,
      hashMatches: c.hashMatches,
      statusWarning: c.statusWarning,
      configPath: c.configPath,
    })),
  };

  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  console.log('=== DSH Commander Doctor ===');
  console.log(`状态目录: ${stateDir}`);
  console.log(`权威 MCP: ${mcpPath} (${report.runtime.mcpServerExists ? `存在, hash=${report.runtime.mcpHash}` : '缺失'})`);
  console.log(`只读 MCP: ${roMcpPath} (${report.runtime.readonlyMcpExists ? `存在, hash=${report.runtime.readonlyMcpHash}` : '缺失'})`);
  if (stdioProbe) {
    console.log(`MCP stdio 自检: ${stdioProbe.ok ? `通过 (v${stdioProbe.serverVersion}, ${stdioProbe.toolCount} 工具)` : `失败 (${stdioProbe.error})`}`);
  }
  if (readonlyProbe) {
    console.log(`只读 MCP 自检: ${readonlyProbe.ok ? `通过 (v${readonlyProbe.serverVersion}, ${readonlyProbe.toolCount} 工具)` : `失败 (${readonlyProbe.error})`}`);
  }
  console.log(`DSH 桥接: ${bridge.reachable ? `在线 v${bridge.version} (proto=${bridge.bridgeProtocolVersion})` : `离线 (${bridge.reason})`}`);
  if (bridge.reachable && bridge.staleCallers?.length) {
    console.log(`旧进程告警: ${bridge.staleCallers.map((s) => `${s.caller}(v${s.mcpVersion || '?'})`).join(', ')}`);
  }
  console.log(`只读隧道桥接: ${report.runtime.readonlyBridgeExists ? '已生成 readonly-bridge.json' : '未启用（默认关闭）'}`);
  console.log('\n--- 客户端接入状态 ---');
  for (const c of report.clients) {
    const tag = c.configured
      ? (c.configuredScriptExists ? (c.hashMatches ? '[已对齐]' : '[哈希不一致]') : '[脚本缺失]')
      : (c.detected ? '[已检测未配置]' : '[未检测到]');
    console.log(`  ${c.name.padEnd(16)} ${tag}${c.statusWarning ? ` — ${c.statusWarning}` : ''}`);
  }
}

main();
