// Tiny static file server for the map demo (no dependencies).
// Usage: node tools/serve.mjs [port] [--open]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { exec } from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const port = +(args.find((a) => /^[0-9]+$/.test(a)) || process.env.PORT || 5173);
const url = `http://localhost:${port}/`;
function openBrowser() {
  if (!args.includes('--open')) return;
  const cmd = process.platform === 'win32' ? `start "" "${url}"` : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`;
  exec(cmd, () => {});
}
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.md': 'text/plain; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
};

const server = http
  .createServer((req, res) => {
    let p;
    try {
      p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    } catch {
      res.writeHead(400).end();
      return;
    }
    if (p.endsWith('/')) p += 'index.html';
    const file = path.normalize(path.join(root, p));
    if (!file.startsWith(root) || p.startsWith('/data/raw')) {
      res.writeHead(403).end('Forbidden');
      return;
    }
    fs.stat(file, (serr, st) => {
      if (serr || !st.isFile()) {
        res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
        return;
      }
      const ext = path.extname(file).toLowerCase();
      const mtime = new Date(Math.floor(st.mtimeMs / 1000) * 1000);
      // always revalidate, but answer 304 when the file has not changed (fast reloads, fresh rebuilds)
      const headers = { 'content-type': MIME[ext] || 'application/octet-stream', 'cache-control': 'no-cache', 'last-modified': mtime.toUTCString() };
      const since = req.headers['if-modified-since'];
      if (since && new Date(since) >= mtime) {
        res.writeHead(304, headers).end();
        return;
      }
      fs.readFile(file, (err, data) => {
        if (err) {
          res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
          return;
        }
        if (ext === '.json' && data.length > 2048 && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
          zlib.gzip(data, { level: 1 }, (e, gz) => {
            if (e) return res.writeHead(200, headers).end(data);
            headers['content-encoding'] = 'gzip';
            res.writeHead(200, headers).end(gz);
          });
        } else res.writeHead(200, headers).end(data);
      });
    });
  })
  .on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.log(`Port ${port} is already in use - the map server is probably running already.`);
      openBrowser();
    } else throw err;
  });
server.listen(port, '127.0.0.1', () => {
  console.log(`Tampere 2D map running at ${url}  (Ctrl+C to stop)`);
  openBrowser();
});
