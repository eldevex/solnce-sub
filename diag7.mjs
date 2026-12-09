import { parseBody } from './src/v2keylib.js';
import { Tunnel } from './src/tunnel.js';
import { fetchText } from './src/subscription.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
const execFileAsync = promisify(execFile);
const srcLine = fs.readFileSync('sources.txt', 'utf8').split('\n').find(l => l.trim() && !l.startsWith('#'));
const url = srcLine.split(/\s+/).pop();
const text = await fetchText(url);
const nodes = parseBody(text);
const node = nodes.find(n => n.address === '107.174.133.115' && n.port === 52080) || nodes[0];
console.log('node:', node.protocol, node.address + ':' + node.port);
const xray = { path: process.env.HOME + '/.cache/v2keylib/xray/v26.11.9/xray' };
const t = await Tunnel.open(node, xray);
console.log('socks:', t.socks);

// прямой curl через тот же socks
const t0 = Date.now();
try {
  const r = await execFileAsync('curl', ['-sS', '--max-time', '5', '--socks5', t.socks, 'http://ip-api.com/json/?fields=status,query,countryCode'], { timeout: 8000 });
  console.log('direct curl ok in', Date.now() - t0, 'ms');
  console.log('  stdout:', r.stdout.slice(0, 200));
  if (r.stderr) console.log('  stderr:', r.stderr.slice(0, 200));
} catch (e) {
  console.log('direct curl FAILED in', Date.now() - t0, 'ms');
  console.log('  code:', e.code, 'signal:', e.signal, 'killed:', e.killed);
  console.log('  message:', e.message);
  console.log('  stderr:', (e.stderr || '').slice(0, 300));
}

// через exitIp
const t1 = Date.now();
try {
  const exit = await t.exitIp();
  console.log('exitIp in', Date.now() - t1, 'ms:', JSON.stringify(exit));
} catch (e) {
  console.log('exitIp FAILED in', Date.now() - t1, 'ms:', e.message);
}
t.close();
