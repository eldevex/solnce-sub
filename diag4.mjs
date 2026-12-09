import fs from 'node:fs';
import { parseBody } from './src/v2keylib.js';
import { probeConfig } from './src/xray.js';
import { fetchText } from './src/subscription.js';
import { spawn } from 'node:child_process';
import net from 'node:net';

const srcLine = fs.readFileSync('sources.txt', 'utf8').split('\n').find(l => l.trim() && !l.startsWith('#'));
const url = srcLine.split(/\s+/).pop();
const text = await fetchText(url);
const nodes = parseBody(text).slice(0, 3);
const xrayPath = process.env.HOME + '/.cache/v2keylib/xray/v26.11.9/xray';

for (let i = 0; i < nodes.length; i++) {
  const n = nodes[i];
  console.log(`\n=== node ${i}: ${n.protocol} ${n.address}:${n.port} transport=${n.transport.kind} sec=${n.security} ===`);
  const port = 60000 + i;
  const cfg = probeConfig(n, port);
  const cfgPath = `/tmp/probe4_${i}.json`;
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2));

  const child = spawn(xrayPath, ['run', '-c', cfgPath], { stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', d => log += d.toString());
  child.stderr.on('data', d => log += d.toString());

  // wait for listener
  const deadline = Date.now() + 8000;
  let listening = false;
  while (Date.now() < deadline) {
    const ok = await new Promise(r => {
      const s = net.createConnection({ host: '127.0.0.1', port });
      s.once('connect', () => { s.destroy(); r(true); });
      s.once('error', () => r(false));
      s.setTimeout(200, () => { s.destroy(); r(false); });
    });
    if (ok) { listening = true; break; }
    await new Promise(r => setTimeout(r, 100));
  }
  if (!listening) {
    console.log('LISTENER FAILED, log:');
    console.log(log.slice(-800));
    child.kill('SIGKILL');
    continue;
  }
  console.log('listener OK, curl test...');

  // curl via socks
  const { execSync } = await import('node:child_process');
  try {
    const out = execSync(`curl -sS -m 15 --socks5 127.0.0.1:${port} "http://ip-api.com/json/?fields=status,message,query,countryCode"`, { encoding: 'utf8', timeout: 20000 });
    console.log('curl result:', out.slice(0, 200));
  } catch (e) {
    console.log('curl FAILED:', e.message?.slice(0, 200));
  }
  await new Promise(r => setTimeout(r, 500));
  console.log('xray log tail:');
  console.log(log.split('\n').slice(-6).join('\n'));
  child.kill('SIGKILL');
  await new Promise(r => setTimeout(r, 200));
}
