import { createHmac } from 'node:crypto';

export const WEBHOOK_TYPES = Object.freeze(['generic', 'feishu', 'dingtalk', 'wecom', 'telegram']);
export const DEFAULT_WEBHOOK_EVENTS = Object.freeze([
  'input-required',
  'verify-failed',
  'budget-tripped',
  'task-completed',
  'task-error',
  'batch-completed',
]);

const WEBHOOK_TIMEOUT_MS = 8000;

export function sanitizeWebhookUrl(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 1024) return '';
  if (/[\u0000-\u001f\u007f\s]/.test(trimmed)) return '';
  try {
    const parsed = new URL(trimmed);
    if (!['http:', 'https:'].includes(parsed.protocol)) return '';
    return trimmed;
  } catch {
    return '';
  }
}

function buildDingTalkSignedUrl(baseUrl, secret) {
  if (!secret) return baseUrl;
  const timestamp = String(Date.now());
  const signStr = `${timestamp}\n${secret}`;
  const sign = createHmac('sha256', secret).update(signStr, 'utf8').digest('base64');
  const u = new URL(baseUrl);
  u.searchParams.set('timestamp', timestamp);
  u.searchParams.set('sign', sign);
  return u.toString();
}

function buildFeishuSignature(secret) {
  if (!secret) return null;
  const timestamp = String(Math.floor(Date.now() / 1000));
  const stringToSign = `${timestamp}\n${secret}`;
  const sign = createHmac('sha256', stringToSign).update('').digest('base64');
  return { timestamp, sign };
}

/**
 * Build channel-specific JSON payload and target URL.
 */
export function buildWebhookRequest({
  type = 'generic',
  url,
  secret = '',
  telegramChatId = '',
  event = 'test',
  title = 'DSH 指挥中心',
  body = '',
  sessionId = '',
  status = '',
  project = '',
  meta = null,
}) {
  const safeType = WEBHOOK_TYPES.includes(type) ? type : 'generic';
  const safeUrl = sanitizeWebhookUrl(url);
  if (!safeUrl) {
    return { error: 'Invalid webhook URL (only http/https allowed)' };
  }
  const textHeader = `[DSH 指挥中心] ${String(title || '').trim()}`;
  const lines = [textHeader];
  if (project) lines.push(`项目：${project}`);
  if (status) lines.push(`状态：${status}`);
  if (body) lines.push(String(body).slice(0, 1200));
  if (sessionId) lines.push(`会话：${sessionId}`);
  const fullText = lines.join('\n');

  if (safeType === 'feishu') {
    const payload = {
      msg_type: 'text',
      content: { text: fullText },
    };
    const sig = buildFeishuSignature(secret);
    if (sig) {
      payload.timestamp = sig.timestamp;
      payload.sign = sig.sign;
    }
    return { url: safeUrl, body: payload, type: safeType };
  }

  if (safeType === 'dingtalk') {
    return {
      url: buildDingTalkSignedUrl(safeUrl, secret),
      body: {
        msgtype: 'text',
        text: { content: fullText },
      },
      type: safeType,
    };
  }

  if (safeType === 'wecom') {
    return {
      url: safeUrl,
      body: {
        msgtype: 'text',
        text: { content: fullText },
      },
      type: safeType,
    };
  }

  if (safeType === 'telegram') {
    const chatId = String(telegramChatId || '').trim();
    if (!chatId) {
      return { error: 'Telegram chat_id is required' };
    }
    return {
      url: safeUrl,
      body: {
        chat_id: chatId,
        text: fullText,
        disable_web_page_preview: true,
      },
      type: safeType,
    };
  }

  return {
    url: safeUrl,
    body: {
      source: 'dsh-commander',
      event,
      title: String(title || '').slice(0, 200),
      body: String(body || '').slice(0, 2000),
      sessionId: sessionId || '',
      status: status || '',
      project: project || '',
      timestamp: new Date().toISOString(),
      ...(meta && typeof meta === 'object' ? { meta } : {}),
    },
    type: safeType,
  };
}

/**
 * Send a remote webhook notification safely without throwing or blocking callers.
 */
export async function sendWebhookNotification({
  enabled = false,
  type = 'generic',
  url = '',
  secret = '',
  telegramChatId = '',
  events = DEFAULT_WEBHOOK_EVENTS,
  event = 'task-completed',
  title = 'DSH 指挥中心',
  body = '',
  sessionId = '',
  status = '',
  project = '',
  meta = null,
  force = false,
  timeoutMs = WEBHOOK_TIMEOUT_MS,
  fetchImpl = globalThis.fetch,
  logger = null,
} = {}) {
  if (!force && !enabled) {
    return { sent: false, reason: 'disabled' };
  }
  if (!force && Array.isArray(events) && events.length > 0 && !events.includes(event)) {
    return { sent: false, reason: 'event-filtered', event };
  }
  if (typeof fetchImpl !== 'function') {
    return { sent: false, reason: 'fetch-unavailable' };
  }

  const reqSpec = buildWebhookRequest({
    type,
    url,
    secret,
    telegramChatId,
    event,
    title,
    body,
    sessionId,
    status,
    project,
    meta,
  });
  if (reqSpec.error) {
    return { sent: false, reason: 'invalid-config', error: reqSpec.error };
  }

  const headers = { 'Content-Type': 'application/json; charset=utf-8' };
  if (reqSpec.type === 'generic' && secret) {
    const raw = JSON.stringify(reqSpec.body);
    const sig = createHmac('sha256', String(secret)).update(raw, 'utf8').digest('hex');
    headers['X-DSH-Signature'] = `sha256=${sig}`;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1000, Math.min(30000, Number(timeoutMs) || WEBHOOK_TIMEOUT_MS)));
  timer.unref?.();

  try {
    const bodyStr = JSON.stringify(reqSpec.body);
    const res = await fetchImpl(reqSpec.url, {
      method: 'POST',
      headers,
      body: bodyStr,
      signal: controller.signal,
    });
    const text = await res.text().catch(() => '');
    const ok = res.ok;
    if (!ok) {
      logger?.warn?.(`[dsh-commander] webhook (${reqSpec.type}) returned HTTP ${res.status}`);
    }
    return {
      sent: ok,
      channel: reqSpec.type,
      event,
      statusCode: res.status,
      responsePreview: text.slice(0, 300),
      ...(ok ? {} : { error: `HTTP ${res.status}${text ? `: ${text.slice(0, 120)}` : ''}` }),
    };
  } catch (err) {
    const msg = err?.name === 'AbortError' ? 'timeout' : (err instanceof Error ? err.message : String(err));
    logger?.warn?.(`[dsh-commander] webhook (${reqSpec.type}) failed: ${msg}`);
    return {
      sent: false,
      channel: reqSpec.type,
      event,
      error: msg,
    };
  } finally {
    clearTimeout(timer);
  }
}
