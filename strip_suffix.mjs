import fs from 'node:fs';
import { b64Decode, b64Encode, parseLink, renderLink } from './src/v2keylib.js';

const file = 'sub/default';
const raw = fs.readFileSync(file, 'utf8');
const lines = raw.split('\n');
const header = [];
let i = 0;
while (i < lines.length && lines[i].startsWith('#')) { header.push(lines[i]); i++; }

const b64part = lines.slice(i).join('').trim();
const linksText = b64Decode(b64part);
const links = linksText.split('\n').filter(Boolean);

console.log('Найдено ссылок:', links.length);
let changed = 0;
const newLinks = [];

for (const link of links) {
  try {
    const n = parseLink(link);
    if (n.label && n.label.includes('@bober41')) {
      // Убираем суффикс и лишние пробелы на конце
      n.label = n.label.replace(/\s*@bober41/g, '').trim();
      newLinks.push(renderLink(n));
      changed++;
    } else {
      newLinks.push(link);
    }
  } catch (e) {
    newLinks.push(link);
  }
}

const newB64 = b64Encode(newLinks.join('\n'));
const newContent = header.join('\n') + '\n' + newB64;
fs.writeFileSync(file, newContent);
console.log(`\nГотово! Очищено ${changed} нод от суффикса. Файл sub/default обновлен.`);
