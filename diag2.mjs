import fs from 'node:fs';
import { parseBody } from './src/v2keylib.js';
import { Tunnel } from './src/tunnel.js';
import { fetchText } from './src/subscription.js';

const srcLine = fs.readFileSync('sources.txt', 'utf8').split('\n').find(l => l.trim() && !l.startsWith('#'));
const url = srcLine.split(/\s+/).pop();
const text = await fetchText(url);
const nodes = parseBody(text);
const node = nodes[0];
console.log('trying node:', node.protocol, node.address + ':' + node.port);

const xray = { path: process.env.HOME + '/.cache/v2keylib/xray/v25.9.11/xray', version: 'manual' };

const t0 = Date.now();
let tunnel;
try {
  tunnel = await Tunnel.open(node, xray);
  console.log('tunnel open in', Date.now() - t0, 'ms, socks:', tunnel.socks);
} catch (e) {
  console.error('Tunnel.open FAILED:', e.message);
  process.exit(1);
}

const t1 = Date.now();
try {
  const exit = await tunnel.exitIp();
  console.log('exitIp in', Date.now() - t1, 'ms:', JSON.stringify(exit));
} catch (e) {
  console.error('exitIp FAILED:', e.message);
}
tunnel.close();
