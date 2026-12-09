// Ported from v2keylib/src/subscription.rs

import { NError } from './error.js';
import { parseBody } from './v2keylib.js';

const DEFAULT_TIMEOUT = 20_000;
const DEFAULT_IDLE = 5_000;

export class FetchOptions {
  constructor() {
    this.timeout = DEFAULT_TIMEOUT;
    this.userAgent = 'v2rayNG/1.9.0';
    this.xhwid = '0000000000000000';
    this.acceptInvalidCerts = true;
  }
  decorate(headers = {}) {
    return {
      'User-Agent': this.userAgent,
      'X-Hwid': this.xhwid,
      ...headers,
    };
  }
}

export async function fetchText(url, opts = new FetchOptions()) {
  const controller = new AbortController();
  const hardTimer = setTimeout(() => controller.abort(), opts.timeout);
  try {
    const resp = await fetch(url, {
      headers: opts.decorate(),
      signal: controller.signal,
      redirect: 'follow',
    });
    if (!resp.ok) throw NError.fetch(`${url}: http ${resp.status}`);
    return await readIdle(resp, Math.min(Math.floor(opts.timeout / 4), DEFAULT_IDLE));
  } finally {
    clearTimeout(hardTimer);
  }
}

// Портировано из read_body: сервер может прислать 12 KB и держать соединение.
// Читаем чанками с idle-таймаутом, что пришло — то и есть тело.
async function readIdle(resp, idleMs) {
  const reader = resp.body?.getReader?.();
  if (!reader) return await resp.text();
  const chunks = [];
  let lastChunkAt = Date.now();
  while (true) {
    if (Date.now() - lastChunkAt > idleMs) break;
    const readPromise = reader.read();
    const idleTimer = new Promise(resolve => setTimeout(() => resolve({ timeout: true }), idleMs));
    const result = await Promise.race([readPromise, idleTimer]);
    if (result.timeout) break;
    if (result.done) break;
    if (result.value) { chunks.push(Buffer.from(result.value)); lastChunkAt = Date.now(); }
  }
  try { reader.cancel().catch(() => {}); } catch {}
  return Buffer.concat(chunks).toString('utf8');
}

export async function fetchSubscription(url, opts = new FetchOptions()) {
  const text = await fetchText(url, opts);
  const nodes = parseBody(text);
  return { rawLinks: countLinks(text), nodes };
}

function countLinks(text) {
  const m = String(text).match(/\b(vless|vmess|trojan|ss|tuic|hysteria2|hy2):\/\//g);
  if (m) return m.length;
  // base64 body — попробуем декодировать и посчитать
  const decoded = decodeMaybeBase64(text);
  if (decoded) {
    const m2 = decoded.match(/\b(vless|vmess|trojan|ss|tuic|hysteria2|hy2):\/\//g);
    return m2 ? m2.length : 0;
  }
  return 0;
}

function decodeMaybeBase64(text) {
  const cleaned = String(text).replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
  if (!/^[A-Za-z0-9+/=]+$/.test(cleaned)) return null;
  try { return Buffer.from(cleaned, 'base64').toString('utf8'); } catch { return null; }
}
