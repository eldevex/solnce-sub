import fs from 'node:fs';
import { execSync } from 'node:child_process';
import { b64Decode, b64Encode, parseLink, renderLink } from './src/v2keylib.js';
import { cleanLabel } from './src/naming.js';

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
let renamed = 0;
const newLinks = [];

for (const link of links) {
  try {
    const n = parseLink(link);
    
    // Если имя уже нормальное, оставляем как есть
    if (!n.label || !n.label.includes('Unknown')) {
      newLinks.push(link);
      continue;
    }

    // Берем адрес самой ноды для проверки страны
    let queryIp = n.address;
    // Пропускаем локальные адреса
    if (queryIp === 'localhost' || queryIp.startsWith('127.') || queryIp.startsWith('192.168.') || queryIp.startsWith('10.')) {
       newLinks.push(link);
       continue;
    }

    let countryCode = null;
    try {
      const out = execSync(`curl -sS -m 3 "http://ip-api.com/json/${queryIp}?fields=status,countryCode"`).toString();
      const j = JSON.parse(out);
      if (j.status === 'success') countryCode = j.countryCode;
    } catch (e) {
      // Если ip-api не ответил, пропускаем
    }

    const newLabel = cleanLabel(n.label, countryCode);
    if (newLabel !== n.label && !newLabel.includes('Unknown')) {
      n.label = newLabel;
      renamed++;
      console.log(`  ${queryIp} -> ${newLabel}`);
      newLinks.push(renderLink(n));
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
console.log(`\nГотово! Переименовано ${renamed} нод. Файл sub/default обновлен.`);
