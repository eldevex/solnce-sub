import { parseLink } from './src/v2keylib.js';
import { probeConfig } from './src/xray.js';
import fs from 'node:fs';
const n = parseLink('vless://bb91dcce-035d-4759-b2d5-bd5bd63a283c@al.cloudload.org:443?security=reality&encryption=none&flow=xtls-rprx-vision&sni=al.cloudload.org&fp=safari&pbk=eGTUZ3Yldc4A80oyCXEM0V5kULFUwM2NNF9QhDP4DSw&sid=a1ab5a56bcca12&headerType=none');
fs.writeFileSync('/tmp/probe.json', JSON.stringify(probeConfig(n, 55556), null, 2));
console.log('config written');
