import { Xray } from './src/tunnel.js';
console.log('Скачиваем Xray...');
const xray = await Xray.fetch();
const version = await xray.check();
console.log('Успешно установлен:', version);
console.log('Путь к бинарнику:', xray.path);
