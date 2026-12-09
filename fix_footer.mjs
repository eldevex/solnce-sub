import fs from 'node:fs';
const p = 'server.mjs';
let s = fs.readFileSync(p, 'utf8');

// Ищем ссылку на meta.json в подвале и удаляем её вместе с разделителем
const target = ' · <a href="/meta.json">meta.json</a>';

if (s.includes(target)) {
  s = s.replace(target, '');
  fs.writeFileSync(p, s);
  console.log('Ссылка на meta.json успешно удалена из подвала');
} else {
  console.log('Ссылка не найдена. Возможно, она уже удалена или формат отличается.');
}
