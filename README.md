# NetheriteParser — Node.js port (Xray-only)

## Запуск

    npm install
    node src/main.js --dry-run
    node src/main.js --max-nodes 5 --concurrency 2

## Что портировано из v2keylib

* `v2keylib.js` — `Node`, `RawLink`, разбор ссылок vless/vmess/trojan/ss/hy2/tuic,
  рендер ссылок, base64, percent-encoding, `parseBody` (JSON, base64, plain),
  `IpMatcher`, `Whitelist`.
* `xray.js` — генерация XRay JSON-конфига (`outbound_body`, `stream_settings`,
  `render`), сборка конфига для запуска одного узла (`probeConfig`).
* `tunnel.js` — загрузка Xray-бинарника с GitHub с проверкой SHA-256,
  распаковка zip, запуск процесса с локальным SOCKS, чтение exit-IP через
  прокси, замер latency и скорости потоком (аналог `Tunnel` из Rust).
* `subscription.js` — загрузка подписки с устойчивым чтением тела (idle-таймаут,
  как в `read_body`), `X-Hwid`, разбор JSON/base64/plain.
* `probe.js` — TCP/HTTP(HEAD,GET)/ICMP через системный `ping`.
* `filter.js` — dedup, drop_ips, keep_ports, keep_protocols, keep_by_name,
  stubs (заглушки 0.0.0.0/1.1.1.1/127.0.0.1).
