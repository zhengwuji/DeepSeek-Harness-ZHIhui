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
 * Build safe Toast XML and PowerShell script using Base64-encoded UTF-8 XML payload.
 * Because the embedded literal is pure Base64 ([A-Za-z0-9+/=]), PowerShell variable expansion
 * (`$var`, `$(...)`, backticks) and quote/XML injection are completely impossible.
 */
export function buildToastPayload({ title, body, silent = true }) {
  const safeTitle = escapeXml(String(title || 'DSH 指挥中心').slice(0, 100));
  const safeBody = escapeXml(String(body || '').slice(0, 240));
  const audioTag = silent ? '<audio silent="true"/>' : '';
  const xml = [
    '<toast>',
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
 * Send a non-intrusive Windows Toast notification (never steals window focus or pops a dialog).
 * Runs in a hidden background PowerShell process and never throws or blocks the caller.
 */
export function sendDesktopNotification({
  title,
  body,
  silent = true,
  enabled = true,
  dedupeKey = '',
  force = false,
  logger = null,
}) {
  if (!enabled) return Promise.resolve({ sent: false, reason: 'disabled' });
  if (process.platform !== 'win32') {
    return Promise.resolve({ sent: false, reason: 'non-windows' });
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

  const { psScript } = buildToastPayload({ title, body, silent });

  return new Promise((resolve) => {
    try {
      const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
      const child = spawn('powershell.exe', [
        '-NoProfile',
        '-NonInteractive',
        '-WindowStyle',
        'Hidden',
        '-EncodedCommand',
        encoded,
      ], {
        windowsHide: true,
        stdio: ['ignore', 'ignore', 'pipe'],
      });
      let errText = '';
      child.stderr?.on('data', (d) => { errText += d.toString('utf8'); });
      const timer = setTimeout(() => {
        try { child.kill(); } catch { /* ignore */ }
        resolve({ sent: false, reason: 'timeout' });
      }, 6000);
      child.on('error', (err) => {
        clearTimeout(timer);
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
