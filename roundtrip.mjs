import fs from 'node:fs';
import { b64Decode, parseLink, renderLink } from './src/v2keylib.js';

const body = fs.readFileSync('sub/default', 'utf8').trim();
const links = b64Decode(body).trim().split('\n').filter(l => l.trim());
console.log('links in sub/default:', links.length);
let ok = 0;
for (const link of links) {
  try {
    const n = parseLink(link);
    renderLink(n);
    ok++;
  } catch (e) {
    console.log('FAIL:', link.slice(0, 60), '->', e.message);
  }
}
console.log(`roundtrip: ${ok}/${links.length} OK`);
