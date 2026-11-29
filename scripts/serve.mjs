// A tiny static server for the site and the app: node scripts/serve.mjs [port]  ->  http://127.0.0.1:8080 (app at /app/)
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url'
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'site'), port = +(process.argv[2] || 8080)
const T = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.wasm': 'application/wasm', '.json': 'application/json', '.webmanifest': 'application/manifest+json' }
const UP = process.env.UPLOAD_URL   // optional: where POST /api/r (Launch's picture + metadata upload) is forwarded
http.createServer(async (q, r) => {
  if (q.url.startsWith('/api/r')) {
    if (!UP) { r.writeHead(503, { 'content-type': 'application/json' }); return r.end(JSON.stringify({ error: 'set UPLOAD_URL to launch coins locally' })) }
    const body = []; for await (const c of q) body.push(c)
    const x = await fetch(UP + q.url.slice(6), { method: q.method, headers: { 'content-type': 'application/json' }, body: q.method === 'POST' ? Buffer.concat(body) : undefined }).catch((e) => null)
    r.writeHead(x ? x.status : 502, { 'content-type': 'application/json' }); return r.end(x ? await x.text() : JSON.stringify({ error: 'uploader unreachable' }))
  }
  let p = decodeURIComponent(q.url.split('?')[0]); if (p.endsWith('/')) p += 'index.html'
  const f = path.join(root, path.normalize(p)); if (!f.startsWith(root)) { r.writeHead(403); return r.end() }
  fs.readFile(f, (e, b) => { if (e) { r.writeHead(404); return r.end('not found') } r.writeHead(200, { 'content-type': T[path.extname(f)] || 'application/octet-stream' }); r.end(b) })
}).listen(port, '127.0.0.1', () => console.log(`Vicetrench phone on http://127.0.0.1:${port}`))
