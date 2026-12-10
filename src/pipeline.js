import path from 'node:path';
import fs from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { Outcome, Status, Checked } from './models.js';
import { loadSources, fetchTelegramChannel, loadTelegramChannels } from './sources.js';
import { fetchSubscription, FetchOptions } from './subscription.js';
import { parseBody, parseLink, Protocol } from './v2keylib.js';
import { dedup, dedupByEndpoint, cleanStubs, dropIps, keepPorts, keepProtocols } from './filter.js';
import { Blacklist, entryHit, exitHit, resolveAll } from './blacklist.js';
import { Xray, Tunnel, baselineSpeed, exitIpViaSocks } from './tunnel.js';
import { renderAll } from './v2keylib.js';
import { renderXrayConfig } from './xray.js';
import { writeText, readText, fileExists } from './util.js';
import { cleanLabel } from './naming.js';

const MAX_SOURCE_ATTEMPTS = 3;
const RETRY_DELAY_MS = 40_000;

export async function run(settings) {
  const outcome = new Outcome();
  outcome.startedAt = Date.now();
  const started = Date.now();

  if (settings.dryRun && settings.quiet === false) console.error('dry-run: no network calls will be made');

  // 1. source list
  let sources = [];
  try { sources = loadSources(settings.sources); }
  catch (e) { if (!settings.quiet) console.error(`sources: ${e.message}`); }
  if (settings.maxSources > 0) sources = sources.slice(0, settings.maxSources);
  if (sources.length === 0 && !settings.dryRun) {
    if (!settings.quiet) console.error('no sources configured — keeping previous sub/default untouched');
    return { outcome, stats: [], files: collectFiles(settings), sourcesTotal: 0, sourcesUsed: 0, duplicates: 0, truncated: 0 };
  }

  // 2. fetch
  const fetchOpts = new FetchOptions();
  const fetchConcurrency = settings.fetchConcurrency || 8;
  const stats = [];
  const groups = [];

  const fetchOne = async (src) => fetchSourceWithRetry(src, fetchOpts, settings);

  // telegram
  const channels = loadTelegramChannels(settings.tg);
  const tgResults = [];
  for (const ch of channels) {
    const r = await fetchTelegramChannel(ch, fetchOpts);
    if (r.error) continue;
    const nodes = [];
    for (const link of r.links) { try { nodes.push(parseLink(link)); } catch {} }
    if (nodes.length) tgResults.push({ entry: { name: `tg:${ch}`, url: `t.me/${ch}` }, nodes, rawLinks: r.links.length, error: null, tookMs: 0 });
  }

  const allSources = [...sources, ...tgResults.map(r => r.entry)];
  const sourceResults = [];
  let idx = 0;
  await Promise.all(Array.from({ length: fetchConcurrency }).map(async () => {
    while (true) {
      const i = idx++;
      if (i >= sources.length) return;
      sourceResults[i] = await fetchOne(sources[i]);
    }
  }));

  // дозаписываем telegram
  for (const r of tgResults) sourceResults.push(r);

  // 3. merge + dedup + limit
  let totalCfg = 0, totalParsedCfg = 0;
  for (const r of sourceResults) {
    totalCfg += r.rawLinks;
    totalParsedCfg += r.nodes.length;
    const stat = { name: r.entry.name, url: r.entry.url, rawLinks: r.rawLinks, parsed: r.nodes.length, unique: 0, alive: 0, passed: 0, error: r.error, fetchMs: r.tookMs };
    stats.push(stat);
    const perSource = settings.perSource > 0 ? Math.min(r.nodes.length, settings.perSource) : r.nodes.length;
    groups.push(r.nodes.slice(0, perSource).map(n => ({ node: n, source: r.entry.name })));
  }
  outcome.totalCfg = totalCfg;
  outcome.totalParsedCfg = totalParsedCfg;

  // interleave
  const interleaved = [];
  const maxLen = groups.reduce((m, g) => Math.max(m, g.length), 0);
  for (let i = 0; i < maxLen; i++) for (const g of groups) if (i < g.length) interleaved.push(g[i]);

  const seen = new Set();
  let candidates = [];
  let duplicates = 0;
  for (const c of interleaved) {
    const k = c.node.strictKey();
    if (seen.has(k)) duplicates++;
    else { seen.add(k); candidates.push(c); }
  }
  let truncated = 0;
  outcome.totalMergedCfg = candidates.length;

  let chunks = [];
  if (settings.maxNodes != null && settings.maxNodes > 0) {
    for (let i = 0; i < candidates.length; i += settings.maxNodes) {
      chunks.push(candidates.slice(i, i + settings.maxNodes));
    }
  } else {
    chunks = [candidates];
  }

  if (settings.dryRun) {
    if (!settings.quiet) console.error(`dry-run: ${candidates.length} candidates after dedup (${duplicates} dropped, in ${chunks.length} chunks)`);
    return { outcome, stats, files: collectFiles(settings), sourcesTotal: allSources.length, sourcesUsed: stats.filter(s => s.parsed > 0).length, duplicates, truncated };
  }

  // 4. resolve DNS + blacklist
  const blacklist = Blacklist.load(settings.blacklist);
  let resolved = new Map();
  if (!blacklist.isEmpty()) {
    resolved = await resolveAll(candidates.map(c => c.node.address), 32);
  }

  // 5. проверка через туннель
  let xray = Xray.system();
  if (!xray) {
    try { xray = await Xray.fetch(); }
    catch (e) {
      if (!settings.quiet) console.error(`cannot get Xray: ${e.message} — keeping previous sub/default untouched`);
      return { outcome, stats, files: collectFiles(settings), sourcesTotal: allSources.length, sourcesUsed: stats.filter(s => s.parsed > 0).length, duplicates, truncated };
    }
  }
  try {
    outcome.xrayVersion = await xray.check();
    if (!settings.quiet) console.error(`xray: ${outcome.xrayVersion}`);
  } catch (e) {
    if (!settings.quiet) console.error(`xray check failed: ${e.message}`);
  }

  // baseline
  if (settings.speedEnabled) {
    const b = await baselineSpeed(settings.speedUrls, settings.speedBytes, settings.speedTimeout);
    outcome.baselineMbps = b;
    outcome.thresholdMbps = settings.effectiveThreshold(b);
    if (!settings.quiet && b != null) console.error(`baseline: ${b.toFixed(1)} Mbit/s, threshold ${outcome.thresholdMbps.toFixed(1)}`);
  }

  const publish = [];
  const dead = [];
  const blacklisted = [];
  const tooSlow = [];
  const alive = [];
  const taken = new Set();
  const renamed = new Set();

  const concurrency = Math.max(1, settings.concurrency);

  for (let chunkIndex = 0; chunkIndex < chunks.length; chunkIndex++) {
    const chunk = chunks[chunkIndex];
    if (!settings.quiet && chunks.length > 1) {
      console.error(`\n--- chunk ${chunkIndex + 1}/${chunks.length} (${chunk.length} nodes) ---`);
    }

    let ci = 0;
    async function worker() {
      while (true) {
        const i = ci++;
        if (i >= chunk.length) return;
        const cand = chunk[i];
        const bl = entryHit(cand, blacklist, resolved);
        if (bl) {
          blacklisted.push({ cand, hit: bl });
          continue;
        }
        let tunnel = null;
        let exit = null;
        let latency = null;
        let mbps = null;
        try {
          tunnel = await withTimeout(Tunnel.open(cand.node, xray), settings.nodeTimeout, () => new Error(`open timeout`));
          exit = await withTimeout(tunnel.exitIp(), settings.exitTimeout, () => new Error('exit timeout'));
          if (!exit) { dead.push({ cand, reason: 'no exit ip' }); tunnel.close(); continue; }
          alive.push(cand);
          const exitBl = exitHit(exit.ip, blacklist);
          if (exitBl) { blacklisted.push({ cand, hit: exitBl }); tunnel.close(); continue; }
          if (settings.speedEnabled) {
            latency = await tunnel.latency(settings.latencyUrl, 1_000_000, settings.latencyTimeout);
            mbps = await tunnel.speed(settings.speedUrls, settings.speedBytes, settings.speedTimeout);
            if (mbps == null) { dead.push({ cand, reason: 'no speed' }); tunnel.close(); continue; }
            if (mbps < outcome.thresholdMbps) { tooSlow.push({ cand, mbps, floor: outcome.thresholdMbps }); tunnel.close(); continue; }
          } else {
            latency = await tunnel.latency(settings.latencyUrl, 1_000_000, settings.latencyTimeout);
          }
          const c = new Checked({
            node: cand.node, source: cand.source, exitIp: exit.ip, country: exit.country,
            latency, mbps, status: Status.published(),
          });
          publish.push(c);
        } catch (e) {
          dead.push({ cand, reason: e.message || String(e) });
        } finally {
          if (tunnel) tunnel.close();
        }
      }
    }

    await Promise.all(Array.from({ length: concurrency }).map(() => worker()));

    // Обновляем имена для новых нод
    for (const p of publish) {
      if (renamed.has(p.node)) continue;
      renamed.add(p.node);
      const code = p.country || 'UNKNOWN';
      const n = uniqueDigits(taken);
      const base = p.node.label || p.node.socketAddr();
      p.node.label = cleanLabel(base, p.country, String(n));
      p.node.extra.country = code;
      p.node.extra.exit = p.exitIp;
      if (p.latency != null) p.node.extra.ping = String(Math.round(p.latency));
      if (p.mbps != null) p.node.extra.mbps = p.mbps.toFixed(1);
    }

    outcome.publishedTotal = publish.length;
    outcome.totalDeadCfg = dead.length;
    outcome.totalBlacklistedCfg = blacklisted.length;
    outcome.totalTooSlowCfg = tooSlow.length;

    writeOutputs(settings, outcome, publish.map(p => p.node), stats, { dead, blacklisted, tooSlow });
    if (!settings.quiet) console.error(`  saved ${publish.length} published nodes to sub/default`);
  }

  outcome.xrayNodes = publish.map(p => p.node);

  const creditedAlive = new Map();
  for (const c of alive) creditedAlive.set(c.source, (creditedAlive.get(c.source) || 0) + 1);
  const creditedPassed = new Map();
  for (const c of publish) creditedPassed.set(c.source, (creditedPassed.get(c.source) || 0) + 1);
  for (const st of stats) {
    st.alive = creditedAlive.get(st.name) || 0;
    st.passed = creditedPassed.get(st.name) || 0;
  }

  outcome.elapsedMs = Date.now() - started;
  return {
    outcome, stats, files: collectFiles(settings),
    sourcesTotal: allSources.length,
    sourcesUsed: stats.filter(s => s.parsed > 0).length,
    duplicates, truncated,
  };
}

// ---------- fetch с ретраями ----------

async function fetchSourceWithRetry(src, fetchOpts, settings) {
  let lastError = null;
  let lastNodes = [];
  let lastRawLinks = 0;
  let tookMs = 0;

  for (let attempt = 1; attempt <= MAX_SOURCE_ATTEMPTS; attempt++) {
    const t0 = Date.now();
    try {
      const sub = await fetchSubscription(src.url, fetchOpts);
      tookMs = Date.now() - t0;
      lastNodes = sub.nodes;
      lastRawLinks = sub.rawLinks;
      lastError = null;

      if (sub.nodes.length > 0) {
        return { entry: src, nodes: sub.nodes, rawLinks: sub.rawLinks, error: null, tookMs };
      }
      lastError = 'empty (0 nodes)';
    } catch (e) {
      tookMs = Date.now() - t0;
      lastError = e.message || String(e);
      lastNodes = [];
      lastRawLinks = 0;
    }

    if (attempt < MAX_SOURCE_ATTEMPTS) {
      if (!settings.quiet) {
        console.error(`  source ${src.name}: attempt ${attempt} failed (${lastError}), retry in ${RETRY_DELAY_MS / 1000}s...`);
      }
      await sleep(RETRY_DELAY_MS);
    }
  }

  return { entry: src, nodes: lastNodes, rawLinks: lastRawLinks, error: lastError, tookMs };
}

function flagOf(code) {
  if (!code || code.length !== 2) return '🌐';
  const up = code.toUpperCase();
  const regional = c => String.fromCodePoint(0x1F1E6 + (c.charCodeAt(0) - 65));
  return regional(up[0]) + regional(up[1]);
}

function countryName(code) {
  return { RU:'Russia', US:'United States', DE:'Germany', NL:'Netherlands', FR:'France', GB:'United Kingdom', FI:'Finland', SE:'Sweden', PL:'Poland', UA:'Ukraine', TR:'Turkey', KZ:'Kazakhstan', BY:'Belarus' }[String(code || '').toUpperCase()] || (code || 'Unknown');
}

function uniqueDigits(taken) {
  while (true) {
    const n = 1000 + Math.floor(Math.random() * 9000);
    if (!taken.has(n)) { taken.add(n); return n; }
  }
}

// ---------- запись результатов с защитой от пустого файла ----------

const DEFAULT_HEADERS = [
  "#profile-title: Подписка-парсер от @bober41🖤",
  "#profile-update-interval: 1",
  "#profile-web-page-url: https://t.me/bober41",
  "#support-url: https://t.me/c/2068969949/5",
  "#announce: base64: 0J/QviDRgNCw0LHQvtGC0LUg0L/QvtC00L/QuNGB0LrQuCDQvtCx0YDQsNGJ0LDRgtGM0YHRjyDQsiDRgtGA0LXQv9Cw0LvQutGDINGBINGC0LXQs9C+0LwgQGJvYmVyNDE=",
].join('\n') + '\n';

function writeOutputs(settings, outcome, nodes, stats, extra) {
  const outDir = settings.outDir;
  fs.mkdirSync(outDir, { recursive: true });

  writeDeadAndReport(outDir, stats, extra);

  const sourcesOk = stats ? stats.filter(st => st.parsed > 0).length : 0;
  const sourcesTotal = stats ? stats.length : 0;
  if (sourcesOk === 0) {
    console.error(`CRITICAL: all ${sourcesTotal} source(s) failed. Not touching sub/default.`);
    return;
  }

  if (!nodes || nodes.length === 0) {
    console.error(`WARNING: sources OK (${sourcesOk}/${sourcesTotal}) but 0 live nodes. Keeping previous sub/default.`);
    return;
  }

  let links = '';
  try { links = renderAll(nodes); }
  catch (e) { console.error(`ERROR: renderAll failed: ${e.message}. Keeping previous sub/default.`); return; }

  const linkLines = links.split('\n').map(l => l.trim()).filter(l => l.includes('://'));
  if (linkLines.length === 0) {
    console.error(`ERROR: renderAll returned no valid links. Keeping previous sub/default.`);
    return;
  }
  links = linkLines.join('\n');

  if (!settings.quiet) console.error(`  guard passed: ${sourcesOk}/${sourcesTotal} sources OK, ${linkLines.length} links written`);

  writeText(path.join(outDir, 'default'), DEFAULT_HEADERS + links);

  try {
    const meta = renderXrayConfig(nodes);
    if (!meta || meta.length < 10) throw new Error('empty meta');
    writeText(path.join(outDir, 'meta.json'), meta);
  } catch (e) {
    console.error(`WARNING: renderXrayConfig failed (${e.message}), meta.json not updated.`);
  }
}

function writeDeadAndReport(outDir, stats, extra) {
  const deadLines = [];
  for (const d of extra.dead || []) deadLines.push(`# ${d.reason}\n${safeLink(d.cand.node)}`);
  for (const d of extra.blacklisted || []) deadLines.push(`# blacklisted ${d.hit.address} (${d.hit.entry})\n${safeLink(d.cand.node)}`);
  for (const d of extra.tooSlow || []) deadLines.push(`# too slow ${d.mbps.toFixed(1)} < ${d.floor.toFixed(1)}\n${safeLink(d.cand.node)}`);
  writeText(path.join(outDir, 'dead.txt'), deadLines.join('\n'));

  const reportLines = [`# sources: ${stats.length}`];
  for (const s of stats) {
    reportLines.push(`${s.name}\t${s.url}\traw=${s.rawLinks}\tparsed=${s.parsed}\tunique=${s.unique}\tpassed=${s.passed}\terror=${s.error || ''}`);
  }
  writeText(path.join(outDir, 'source_report.txt'), reportLines.join('\n'));
}

function safeLink(node) {
  try { return renderAll([node]); } catch { return ''; }
}

function collectFiles(settings) {
  return {
    default: path.join(settings.outDir, 'default'),
    meta: path.join(settings.outDir, 'meta.json'),
    dead: path.join(settings.outDir, 'dead.txt'),
    report: path.join(settings.outDir, 'source_report.txt'),
  };
}

function withTimeout(promise, ms, onTimeout) {
  let timer;
  const t = new Promise((_, rej) => { timer = setTimeout(() => rej(onTimeout()), ms); });
  return Promise.race([promise, t]).finally(() => clearTimeout(timer));
}
