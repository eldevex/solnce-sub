import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import dns from 'node:dns/promises';
import { parseLink, renderLink } from './src/v2keylib.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SUB_DIR = path.join(__dirname, 'sub');
const DEFAULT_FILE = path.join(SUB_DIR, 'default');
const STATUS_FILE = path.join(SUB_DIR, 'status.json');
const META_FILE = path.join(SUB_DIR, 'meta.json');

const HOST = process.env.HOST || process.env.IP || '0.0.0.0';
const PORT = Number(process.env.PORT) || 8300;
const PREFIX = process.env.SUB_PREFIX || '';
const STALE_SECONDS = Number(process.env.SUB_STALE_SECONDS) || 1800;
const LOCK_FILE = path.join(__dirname, 'sub', '.parser.lock');
const PROJECT_DIR = __dirname;

function readIfExists(p) {
  try { return fs.readFileSync(p); }
  catch { return null; }
}

function send(res, code, body, headers = {}) {
  res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8', ...headers });
  res.end(body);
}

function maybeTriggerParser() {
  if (process.env.SUB_AUTOTRIGGER === 'off') return;
  try {
    if (fs.statSync(LOCK_FILE).mtimeMs > 0) {
      const age = (Date.now() - fs.statSync(LOCK_FILE).mtimeMs) / 1000;
      if (age < 900) return;
    }
  } catch {}
  let needsUpdate = true;
  try {
    const mtime = fs.statSync(DEFAULT_FILE).mtimeMs;
    const ageSec = (Date.now() - mtime) / 1000;
    if (ageSec < STALE_SECONDS) needsUpdate = false;
  } catch {}
  if (!needsUpdate) return;
  try { fs.writeFileSync(LOCK_FILE, String(Date.now())); } catch {}
  console.log('[autotrigger] starting parser in background');
  const child = spawn(process.execPath, ['src/main.js', '--max-nodes', '100', '--concurrency', '4', '--no-speed'], {
    cwd: PROJECT_DIR,
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
  setTimeout(() => { try { fs.unlinkSync(LOCK_FILE); } catch {} }, 15 * 60 * 1000).unref();
}

// Универсальный парсер: понимает и plaintext (новый формат), и base64 (старый).
function parseDefault(body) {
  const raw = body.toString('utf8');
  const lines = raw.split('\n');
  const header = [];
  let i = 0;
  while (i < lines.length && lines[i].startsWith('#')) { header.push(lines[i]); i++; }
  const tail = lines.slice(i).join('\n').trim();
  if (!tail) return { header, linksText: '' };
  // новый формат: plaintext
  if (tail.includes('://')) return { header, linksText: tail };
  // старый формат: base64 (на случай уже лежащих файлов)
  const b64part = tail.replace(/\s+/g, '');
  try {
    const decoded = Buffer.from(b64part, 'base64').toString('utf8');
    if (decoded.includes('://')) return { header, linksText: decoded };
  } catch {}
  return { header, linksText: '' };
}

function filterLinks(linksText, filterStr) {
  if (!filterStr) return linksText;
  const parts = filterStr.toLowerCase().split(/[-_,]+/).filter(Boolean).map(p => p === 'hy2' ? 'hysteria2' : p);
  if (parts.length === 0 || parts.includes('all')) return linksText;
  const isSave = parts.includes('save');
  const protocols = parts.filter(p => p !== 'save');
  if (protocols.length === 0) return linksText;
  const lines = linksText.split('\n').map(l => l.trim()).filter(Boolean);
  const getProto = (line) => {
    const scheme = line.split('://')[0].toLowerCase();
    return scheme === 'hy2' ? 'hysteria2' : scheme;
  };
  if (!isSave) {
    const set = new Set(protocols);
    return lines.filter(line => set.has(getProto(line))).join('\n');
  }
  const groups = new Map();
  for (const p of protocols) groups.set(p, []);
  const rest = [];
  for (const line of lines) {
    const proto = getProto(line);
    if (groups.has(proto)) groups.get(proto).push(line);
    else rest.push(line);
  }
  const out = [];
  for (const p of protocols) out.push(...groups.get(p));
  out.push(...rest);
  return out.join('\n');
}

async function resolveDomainsToIps(linksText) {
  const lines = linksText.split('\n').filter(Boolean);
  const resolved = await Promise.all(lines.map(async (line) => {
    try {
      const n = parseLink(line);
      const isIp = /^\d+\.\d+\.\d+\.\d+$/.test(n.address) || n.address.includes(':');
      if (!isIp) {
        try {
          const ips = await dns.resolve4(n.address);
          if (ips.length > 0) { n.address = ips[0]; return renderLink(n); }
        } catch {}
      }
      return line;
    } catch { return line; }
  }));
  return resolved.join('\n');
}

function applyOverrides(linksText, overrideSni, forceInsecure) {
  if (!overrideSni && !forceInsecure) return linksText;
  const lines = linksText.split('\n').filter(Boolean);
  return lines.map(line => {
    try {
      const n = parseLink(line);
      if (overrideSni) {
        n.sni = overrideSni;
        if (n.extra && n.extra.peer) delete n.extra.peer;
      }
      if (forceInsecure) n.allowInsecure = true;
      return renderLink(n);
    } catch { return line; }
  }).join('\n');
}

const HTML_PAGE = `<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Solnce Sub — Конструктор подписки</title>
<style>
  :root {
    --bg: #0d0d12; --card: #16161f; --border: #23232f; --text: #e8e8f0;
    --muted: #8a8a9a; --accent: #7c5cff; --accent-hover: #9b7cff;
    --success: #3ddc84; --radius: 12px;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    background: radial-gradient(ellipse at top, #1a1a2e 0%, var(--bg) 60%);
    color: var(--text); line-height: 1.5; padding: 24px 16px; min-height: 100vh;
  }
  .container { max-width: 720px; margin: 0 auto; }
  header { text-align: center; margin-bottom: 28px; }
  h1 {
    font-size: 28px; font-weight: 700;
    background: linear-gradient(135deg, #fff 0%, var(--accent) 100%);
    -webkit-background-clip: text; -webkit-text-fill-color: transparent; margin-bottom: 6px;
  }
  .subtitle { color: var(--muted); font-size: 14px; }
  .subtitle a { color: var(--accent); text-decoration: none; }
  .badge { display: inline-block; padding: 3px 8px; background: rgba(61,220,132,0.12); color: var(--success); border-radius: 999px; font-size: 11px; font-weight: 600; margin-top: 8px; }
  .card { background: var(--card); border: 1px solid var(--border); border-radius: var(--radius); padding: 20px; margin-bottom: 16px; }
  .card h2 { font-size: 14px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.06em; color: var(--muted); margin-bottom: 14px; }
  
  /* Прогресс-бар */
  .progress-wrap { margin-bottom: 12px; }
  .progress-info { display: flex; justify-content: space-between; font-size: 13px; margin-bottom: 8px; }
  .progress-percent { color: var(--accent); font-weight: 700; }
  .progress-bg { width: 100%; height: 8px; background: #1e1e2a; border-radius: 4px; overflow: hidden; }
  .progress-bar { height: 100%; background: var(--accent); width: 0%; transition: width 0.3s ease, background 0.3s; border-radius: 4px; }
  .progress-bar.running { background: linear-gradient(90deg, var(--accent) 0%, #a68cff 50%, var(--accent) 100%); background-size: 200% 100%; animation: pulse 1.5s infinite; }
  @keyframes pulse { 0% { background-position: 100% 0; } 100% { background-position: -100% 0; } }
  .status-details { font-size: 12px; color: var(--muted); margin-top: 8px; display: flex; justify-content: space-between; }

  .protocols { display: flex; flex-wrap: wrap; gap: 8px; }
  .pill { display: inline-flex; align-items: center; gap: 6px; padding: 8px 14px; background: #1e1e2a; border: 1px solid var(--border); border-radius: 999px; font-size: 13px; cursor: pointer; transition: all 0.15s; user-select: none; }
  .pill:hover { border-color: #3a3a4a; }
  .pill input { display: none; }
  .pill.checked { background: var(--accent); border-color: var(--accent); color: #fff; }
  .row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 0; }
  .row + .row { border-top: 1px solid var(--border); }
  .row label { font-size: 14px; cursor: pointer; display: flex; align-items: center; gap: 10px; }
  .hint { color: var(--muted); font-size: 12px; }
  .switch { position: relative; width: 44px; height: 24px; flex-shrink: 0; }
  .switch input { display: none; }
  .slider { position: absolute; inset: 0; background: #2a2a3a; border-radius: 999px; cursor: pointer; transition: 0.2s; }
  .slider::before { content: ""; position: absolute; height: 18px; width: 18px; left: 3px; top: 3px; background: #fff; border-radius: 50%; transition: 0.2s; }
  .switch input:checked + .slider { background: var(--accent); }
  .switch input:checked + .slider::before { transform: translateX(20px); }
  .modes { display: flex; gap: 8px; }
  .mode { flex: 1; padding: 12px; background: #1e1e2a; border: 1px solid var(--border); border-radius: 10px; text-align: center; cursor: pointer; font-size: 13px; transition: all 0.15s; }
  .mode.active { background: var(--accent); border-color: var(--accent); color: #fff; }
  input[type="text"] { width: 100%; padding: 11px 14px; background: #1e1e2a; border: 1px solid var(--border); border-radius: 10px; color: var(--text); font-size: 14px; outline: none; transition: border-color 0.15s; }
  input[type="text"]:focus { border-color: var(--accent); }
  .result { background: #0a0a10; border: 1px solid var(--border); border-radius: 10px; padding: 14px; word-break: break-all; font-family: ui-monospace, "SF Mono", Menlo, monospace; font-size: 12.5px; color: var(--success); margin-bottom: 12px; min-height: 52px; }
  .buttons { display: flex; gap: 8px; flex-wrap: wrap; }
  button { flex: 1; min-width: 130px; padding: 12px 16px; background: var(--accent); border: none; border-radius: 10px; color: #fff; font-size: 14px; font-weight: 600; cursor: pointer; transition: background 0.15s; }
  button:hover { background: var(--accent-hover); }
  button.secondary { background: #1e1e2a; border: 1px solid var(--border); }
  button.secondary:hover { background: #2a2a3a; }
  footer { text-align: center; color: var(--muted); font-size: 12px; margin-top: 32px; padding-top: 20px; border-top: 1px solid var(--border); }
  footer a { color: var(--accent); text-decoration: none; }
</style>
</head>
<body>
<div class="container">
  <header>
    <h1>Solnce Sub</h1>
    <div class="subtitle">Бесплатная подписка от <a href="https://t.me/bober41" target="_blank">@bober41</a></div>
    <div class="badge">100% free · auto-updated hourly</div>
  </header>

  <div class="card" id="status-card">
    <h2>Статус обновления</h2>
    <div class="progress-wrap">
      <div class="progress-info">
        <span id="status-text">Проверка...</span>
        <span class="progress-percent" id="status-percent">0%</span>
      </div>
      <div class="progress-bg">
        <div class="progress-bar" id="progress-bar"></div>
      </div>
      <div class="status-details">
        <span id="status-added">Добавлено: 0</span>
        <span id="status-time">—</span>
      </div>
    </div>
  </div>

  <div class="card">
    <h2>Протоколы</h2>
    <div class="protocols" id="protocols"></div>
  </div>

  <div class="card">
    <h2>Режим обработки</h2>
    <div class="modes">
      <div class="mode active" data-mode="filter">Фильтрация</div>
      <div class="mode" data-mode="save">Сортировка</div>
    </div>
    <p class="hint" style="margin-top:10px;">
      <b>Фильтрация</b> — оставит в подписке лишь отмеченные протоколы.<br>
      <b>Сортировка</b> — оставит все ноды, но поднимет отмеченные наверх.
    </p>
  </div>

  <div class="card">
    <h2>Дополнительно</h2>
    <div class="row">
      <label><span>🌐 Резолвить домены в IP</span></label>
      <label class="switch"><input type="checkbox" id="opt-ip"><span class="slider"></span></label>
    </div>
    <div class="row">
      <label><span>🔐 Подменить SNI</span></label>
      <label class="switch"><input type="checkbox" id="opt-sni"><span class="slider"></span></label>
    </div>
    <div class="row" id="sni-row" style="display:none; padding-top:4px;">
      <input type="text" id="sni-value" placeholder="например, cloudflare.com">
    </div>
    <div class="row" id="insecure-row" style="display:none;">
      <label><span>Игнорировать сертификат (insecure=1)</span></label>
      <label class="switch"><input type="checkbox" id="opt-insecure" checked><span class="slider"></span></label>
    </div>
    <p class="hint" style="margin-top:8px;">⚠️ SNI + Reality = несовместимо. Reality-ноды перестанут работать.</p>
  </div>

  <div class="card">
    <h2>Готовая ссылка</h2>
    <div class="result" id="result">—</div>
    <div class="buttons">
      <button id="btn-copy">📋 Копировать</button>
      <button id="btn-open" class="secondary">🌐 Открыть</button>
    </div>
  </div>

  <footer>
    Автор: <a href="https://t.me/bober41">@bober41</a> · 
    Трепалка: <a href="https://t.me/c/2068969949/5">перейти</a> · 
    <a href="/sub/plain">plain</a>
  </footer>
</div>

<script>
  // --- Статус обновления ---
  async function fetchStatus() {
    try {
      const res = await fetch('/status');
      const data = await res.json();
      
      const text = document.getElementById('status-text');
      const pct = document.getElementById('status-percent');
      const bar = document.getElementById('progress-bar');
      const added = document.getElementById('status-added');
      const time = document.getElementById('status-time');
      
      const dateObj = new Date(data.updatedAt || Date.now());
      const timeStr = dateObj.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });

      if (data.status === 'running') {
        const percent = Math.round((data.chunksDone / data.chunksTotal) * 100) || 0;
        text.textContent = \`Проверка нод: этап \${data.chunksDone} из \${data.chunksTotal}\`;
        pct.textContent = percent + '%';
        bar.style.width = percent + '%';
        bar.classList.add('running');
        added.textContent = \`Добавлено: \${data.added} нод\`;
        time.textContent = \`Начато: \${timeStr}\`;
      } else {
        // Если статус idle — возможно, парсер еще не запускался, или уже закончил
        const baseBody = await fetch('/sub/plain').then(r => r.text());
        const count = (baseBody.match(/:\\/\\//g) || []).length - 2; // минус 2 ссылки из заголовков
        text.textContent = 'Подписка актуальна';
        pct.textContent = '100%';
        bar.style.width = '100%';
        bar.classList.remove('running');
        added.textContent = \`Всего нод: \${count > 0 ? count : 0}\`;
        time.textContent = \`Обновлено: \${timeStr}\`;
      }
    } catch (e) {
      // Игнорируем ошибки сети при опросе
    }
  }
  
  setInterval(fetchStatus, 2000);
  fetchStatus();

  // --- Конструктор ---
  const PROTOCOLS = ['vless', 'vmess', 'trojan', 'ss', 'tuic', 'hy2'];
  const selected = new Set();
  let mode = 'filter';

  const protocolsEl = document.getElementById('protocols');
  for (const p of PROTOCOLS) {
    const el = document.createElement('label');
    el.className = 'pill';
    el.innerHTML = '<input type="checkbox" value="' + p + '"> ' + p;
    const cb = el.querySelector('input');
    cb.addEventListener('change', () => {
      if (cb.checked) { selected.add(p); el.classList.add('checked'); }
      else { selected.delete(p); el.classList.remove('checked'); }
      update();
    });
    protocolsEl.appendChild(el);
  }

  document.querySelectorAll('.mode').forEach(m => {
    m.addEventListener('click', () => {
      document.querySelectorAll('.mode').forEach(x => x.classList.remove('active'));
      m.classList.add('active');
      mode = m.dataset.mode;
      update();
    });
  });

  const optIp = document.getElementById('opt-ip');
  const optSni = document.getElementById('opt-sni');
  const optInsecure = document.getElementById('opt-insecure');
  const sniRow = document.getElementById('sni-row');
  const sniValue = document.getElementById('sni-value');
  const insecureRow = document.getElementById('insecure-row');
  const resultEl = document.getElementById('result');

  optIp.addEventListener('change', update);
  optSni.addEventListener('change', () => {
    sniRow.style.display = optSni.checked ? 'flex' : 'none';
    insecureRow.style.display = optSni.checked ? 'flex' : 'none';
    update();
  });
  optInsecure.addEventListener('change', update);
  sniValue.addEventListener('input', update);

  function update() {
    const parts = [];
    if (selected.size > 0 && selected.size < PROTOCOLS.length) {
      parts.push([...selected].join('-'));
    }
    if (mode === 'save' && parts.length > 0) parts.push('save');
    if (optIp.checked) parts.push('ip');

    const qs = new URLSearchParams();
    if (parts.length > 0) qs.set('p', parts.join('-'));
    if (optSni.checked && sniValue.value.trim()) {
      qs.set('sni', sniValue.value.trim());
      if (!optInsecure.checked) qs.set('insecure', '0');
    }

    const q = qs.toString();
    const url = location.origin + '/sub/plain' + (q ? '?' + q : '');
    resultEl.textContent = url;
  }

  document.getElementById('btn-copy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(resultEl.textContent); 
      const btn = document.getElementById('btn-copy');
      btn.textContent = '✅ Скопировано';
      setTimeout(() => btn.textContent = '📋 Копировать', 1500);
    } catch {}
  });

  document.getElementById('btn-open').addEventListener('click', () => {
    window.open(resultEl.textContent, '_blank');
  });

  update();
</script>
</body>
</html>`;

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url || '/', 'http://x');
  let p = u.pathname;
  if (PREFIX && p.startsWith(PREFIX)) p = p.slice(PREFIX.length) || '/';

  if (p === '/' || p === '/index.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(HTML_PAGE);
  }

  // --- НОВЫЙ ЭНДПОИНТ СТАТУСА ---
  if (p === '/status') {
    let body = readIfExists(STATUS_FILE);
    if (!body) {
      // Если файла нет (парсер ни разу не запускался), берем время файла default
      let mtime = Date.now();
      try { mtime = fs.statSync(DEFAULT_FILE).mtimeMs; } catch {}
      body = Buffer.from(JSON.stringify({ status: 'idle', updatedAt: mtime }));
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(body);
  }

  const getFilterAndResolve = () => {
    let filter = u.searchParams.get('p');
    let doResolve = false;
    if (filter) {
      const parts = filter.toLowerCase().split(/[-_,]+/).filter(Boolean);
      if (parts.includes('ip')) {
        doResolve = true;
        filter = parts.filter(x => x !== 'ip').join('-');
      }
    }
    return { filter, doResolve };
  };

  const getOverrides = () => {
    const sni = u.searchParams.get('sni');
    const insecureParam = u.searchParams.get('insecure');
    let insecure = false;
    if (insecureParam === '1' || insecureParam === 'true') insecure = true;
    else if (sni && insecureParam !== '0' && insecureParam !== 'false') insecure = true;
    return { sni, insecure };
  };

  if (p === '/sub' || p === '/sub/') {
    maybeTriggerParser();
    const body = readIfExists(DEFAULT_FILE);
    if (!body) return send(res, 503, 'not ready: run the parser first');
    const { header, linksText } = parseDefault(body);
    const { filter, doResolve } = getFilterAndResolve();
    const { sni, insecure } = getOverrides();
    let finalLinks = linksText;
    if (filter) finalLinks = filterLinks(linksText, filter);
    if (doResolve) finalLinks = await resolveDomainsToIps(finalLinks);
    finalLinks = applyOverrides(finalLinks, sni, insecure);
    return send(res, 200, header.join('\n') + (header.length ? '\n' : '') + finalLinks, {
      'Profile-Update-Interval': '1',
      'Subscription-Userinfo': 'expire=0; total=0; used=0',
    });
  }

  if (p === '/sub/plain' || p === '/plain') {
    const body = readIfExists(DEFAULT_FILE);
    if (!body) return send(res, 503, 'not ready');
    const { header, linksText } = parseDefault(body);
    const { filter, doResolve } = getFilterAndResolve();
    const { sni, insecure } = getOverrides();
    let finalLinks = linksText;
    if (filter) finalLinks = filterLinks(linksText, filter);
    if (doResolve) finalLinks = await resolveDomainsToIps(finalLinks);
    finalLinks = applyOverrides(finalLinks, sni, insecure);
    return send(res, 200, header.join('\n') + (header.length ? '\n' : '') + finalLinks);
  }

  if (p === '/meta.json') {
    const body = readIfExists(META_FILE);
    if (!body) return send(res, 503, 'not ready');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(body);
  }

  if (p === '/health') return send(res, 200, 'ok');
  send(res, 404, 'not found');
});

server.listen(PORT, HOST, () => {
  console.log("Solnce server on http://" + HOST + ":" + PORT);
});
