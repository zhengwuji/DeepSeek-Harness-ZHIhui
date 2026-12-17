import { spawn } from 'node:child_process';

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Send a non-intrusive Windows Toast notification (never steals window focus or pops a dialog).
 * Runs in a hidden background PowerShell process and never throws or blocks the caller.
 */
export function sendDesktopNotification({ title, body, silent = true, enabled = true, logger = null }) {
  if (!enabled) return Promise.resolve({ sent: false, reason: 'disabled' });
  if (process.platform !== 'win32') {
    return Promise.resolve({ sent: false, reason: 'non-windows' });
  }

  const safeTitle = escapeXml(String(title || 'DSH 指挥中心').slice(0, 100));
  const safeBody = escapeXml(String(body || '').slice(0, 240));
  const audioTag = silent ? '<audio silent="true"/>' : '';

  const psScript = `
$ErrorActionPreference = 'Stop'
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null
$xml = @"
<toast>
  <visual>
    <binding template="ToastGeneric">
      <text>${safeTitle}</text>
      <text>${safeBody}</text>
    </binding>
  </visual>
  ${audioTag}
</toast>
"@
$doc = New-Object Windows.Data.Xml.Dom.XmlDocument
$doc.LoadXml($xml)
$toast = [Windows.UI.Notifications.ToastNotification]::new($doc)
$appId = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe'
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($appId).Show($toast)
`;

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
