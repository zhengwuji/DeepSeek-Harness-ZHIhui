import { spawn } from 'node:child_process';

const THROTTLE_WINDOW_MS = 2500;
const recentNotifications = new Map();

export function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Validate optional click URL for Toast launch attribute.
 * Only permits http://, https://, or dsh-commander:// with no whitespace or control characters.
 */
export function sanitizeClickUrl(url) {
  if (typeof url !== 'string') return '';
  const trimmed = url.trim();
  if (!trimmed || trimmed.length > 512) return '';
  if (/[\u0000-\u001f\u007f\s<>"'`]/.test(trimmed)) return '';
  try {
    const parsed = new URL(trimmed);
    if (!['http:', 'https:', 'dsh-commander:'].includes(parsed.protocol)) return '';
    return trimmed;
  } catch {
    return '';
  }
}

/**
 * Build safe Toast XML and PowerShell script using Base64-encoded UTF-8 XML payload.
 * Because the embedded literal is pure Base64 ([A-Za-z0-9+/=]), PowerShell variable expansion
 * (`$var`, `$(...)`, backticks) and quote/XML injection are completely impossible.
 */
export function buildToastPayload({ title, body, silent = true, clickUrl = '', sessionId = '' }) {
  const safeTitle = escapeXml(String(title || 'DSH 指挥中心').slice(0, 100));
  const safeBody = escapeXml(String(body || '').slice(0, 240));
  const candidateUrl = clickUrl || (sessionId ? `dsh-commander://session/${encodeURIComponent(String(sessionId).slice(0, 128))}` : '');
  const safeUrl = sanitizeClickUrl(candidateUrl);
  const toastOpenTag = safeUrl
    ? `<toast launch="${escapeXml(safeUrl)}" activationType="protocol">`
    : '<toast>';
  const audioTag = silent ? '<audio silent="true"/>' : '';
  const xml = [
    toastOpenTag,
    '  <visual>',
    '    <binding template="ToastGeneric">',
    `      <text>${safeTitle}</text>`,
    `      <text>${safeBody}</text>`,
    '    </binding>',
    '  </visual>',
    `  ${audioTag}`,
    '</toast>',
  ].join('\n');

  const xmlBase64 = Buffer.from(xml, 'utf8').toString('base64');
  const psScript = [
    "$ErrorActionPreference = 'Stop'",
    '[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null',
    '[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null',
    `$xmlBytes = [Convert]::FromBase64String('${xmlBase64}')`,
    '$xml = [System.Text.Encoding]::UTF8.GetString($xmlBytes)',
    '$doc = New-Object Windows.Data.Xml.Dom.XmlDocument',
    '$doc.LoadXml($xml)',
    '$toast = [Windows.UI.Notifications.ToastNotification]::new($doc)',
    "$appId = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe'",
    '[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($appId).Show($toast)',
  ].join('\n');

  return { xml, xmlBase64, psScript };
}

function pruneThrottleMap(now) {
  if (recentNotifications.size <= 32) return;
  for (const [k, ts] of recentNotifications.entries()) {
    if (now - ts > THROTTLE_WINDOW_MS * 4) {
      recentNotifications.delete(k);
    }
  }
}

/**
 * Send a non-intrusive cross-platform desktop notification (Windows Toast / macOS osascript / Linux notify-send).
 * Never interpolates user strings into a shell command, and never throws or blocks the caller.
 */
export function sendDesktopNotification({
  title,
  body,
  silent = true,
  enabled = true,
  dedupeKey = '',
  force = false,
  clickUrl = '',
  sessionId = '',
  logger = null,
}) {
  if (!enabled) return Promise.resolve({ sent: false, reason: 'disabled' });
  const platform = process.platform;
  if (!['win32', 'darwin', 'linux'].includes(platform)) {
    return Promise.resolve({ sent: false, reason: 'unsupported-platform' });
  }

  const now = Date.now();
  const key = dedupeKey || `${String(title || '').slice(0, 60)}|${String(body || '').slice(0, 120)}`;
  if (!force) {
    const prevTs = recentNotifications.get(key) || 0;
    if (now - prevTs < THROTTLE_WINDOW_MS) {
      return Promise.resolve({ sent: false, reason: 'throttled' });
    }
    recentNotifications.set(key, now);
    pruneThrottleMap(now);
  }

  const plainTitle = String(title || 'DSH 指挥中心').slice(0, 100);
  const plainBody = String(body || '').slice(0, 240);

  let cmd = '';
  let args = [];
  let spawnOpts = { stdio: ['ignore', 'ignore', 'pipe'] };

  if (platform === 'win32') {
    const { psScript } = buildToastPayload({ title: plainTitle, body: plainBody, silent, clickUrl, sessionId });
    const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
    cmd = 'powershell.exe';
    args = [
      '-NoProfile',
      '-NonInteractive',
      '-WindowStyle',
      'Hidden',
      '-EncodedCommand',
      encoded,
    ];
    spawnOpts.windowsHide = true;
  } else if (platform === 'darwin') {
    const soundClause = silent ? '' : ' sound name "default"';
    cmd = 'osascript';
    args = [
      '-e', 'on run argv',
      '-e', `display notification (item 2 of argv) with title (item 1 of argv)${soundClause}`,
      '-e', 'end run',
      plainTitle,
      plainBody,
    ];
  } else {
    cmd = 'notify-send';
    args = ['--', plainTitle, plainBody];
  }

  return new Promise((resolve) => {
    try {
      const child = spawn(cmd, args, spawnOpts);
      let errText = '';
      child.stderr?.on('data', (d) => { errText += d.toString('utf8'); });
      const timer = setTimeout(() => {
        try { child.kill(); } catch { /* ignore */ }
        resolve({ sent: false, reason: 'timeout' });
      }, 6000);
      child.on('error', (err) => {
        clearTimeout(timer);
        if (platform === 'linux' && err?.code === 'ENOENT') {
          resolve({ sent: false, reason: 'notify-send-missing' });
          return;
        }
        logger?.warn?.(`[dsh-commander] toast notify error: ${String(err)}`);
        resolve({ sent: false, reason: String(err) });
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (code === 0) {
          resolve({ sent: true });
        } else {
          logger?.warn?.(`[dsh-commander] toast notify exit ${code}: ${errText.slice(0, 200)}`);
          resolve({ sent: false, reason: errText.trim().slice(0, 200) || `exit ${code}` });
        }
      });
    } catch (err) {
      resolve({ sent: false, reason: String(err) });
    }
  });
}
