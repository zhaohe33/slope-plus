import { createReadStream } from 'node:fs';
import { readdir, realpath, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { supports } from './dist/import.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const siteRoot = join(here, 'dist');
const dataRoot = resolve(here, '..', 'Data');
const open = process.argv.includes('--open');
const portInput = process.argv.find((arg) => arg.startsWith('--port='));
const port = portInput ? Number(portInput.split('=')[1]) : 8765;
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid server port');
const url = `http://127.0.0.1:${port}`;
const files = new Map();
const contentTypes = {
  '.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.webp': 'image/webp',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.txt': 'text/plain; charset=utf-8',
};

function inside(root, path) {
  const difference = relative(root, path);
  return difference !== '..' && !difference.startsWith(`..${sep}`) && !isAbsolute(difference);
}

async function folderFiles(folder, discovered) {
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      await folderFiles(path, discovered);
    } else if (entry.isFile() && supports(entry.name)) {
      const name = relative(dataRoot, path).split(sep).join('/');
      const id = createHash('sha256').update(name).digest('hex').slice(0, 32);
      discovered.set(id, { path, name });
    }
  }
}

function send(res, status, body, type = 'text/plain; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(body);
}

async function sendFile(req, res, path, type, privateFile = false) {
  const info = await stat(path);
  if (!info.isFile()) return send(res, 404, 'Not found');
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': info.size, 'Cache-Control': privateFile ? 'no-store' : 'no-cache', 'X-Content-Type-Options': 'nosniff' });
  if (req.method === 'HEAD') return res.end();
  const stream = createReadStream(path);
  stream.on('error', () => res.destroy());
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}

const server = createServer(async (req, res) => {
  if (![new URL(url).host, `localhost:${port}`].includes(req.headers.host)) return send(res, 403, 'Local requests only');
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');
  try {
    const request = new URL(req.url, url);
    if (request.pathname.startsWith('/local/')) {
      if (req.headers['x-slope-atlas'] !== 'read-data' || req.headers['sec-fetch-site'] === 'cross-site') return send(res, 403, 'Import requests only');
      if (request.pathname === '/local/files') {
        const discovered = new Map();
        try {
          if (await realpath(dataRoot) === dataRoot) await folderFiles(dataRoot, discovered);
        } catch (error) { if (error.code !== 'ENOENT') throw error; }
        files.clear();
        for (const [id, find] of discovered) files.set(id, find);
        const list = [...files].map(([id, { name }]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
        return send(res, 200, JSON.stringify(list), 'application/json; charset=utf-8');
      }
      if (request.pathname === '/local/file') {
        const file = files.get(request.searchParams.get('id'));
        if (!file) return send(res, 404, 'Not found');
        const path = await realpath(file.path);
        if (!inside(dataRoot, path)) return send(res, 404, 'Not found');
        return await sendFile(req, res, path, 'application/octet-stream', true);
      }
      return send(res, 404, 'Not found');
    }
    const path = resolve(siteRoot, `.${decodeURIComponent(request.pathname === '/' ? '/index.html' : request.pathname)}`);
    if (!inside(siteRoot, path) || !contentTypes[extname(path)] || /(?:^|[\\/])(?:raw-|dem-)/.test(path)) return send(res, 404, 'Not found');
    return await sendFile(req, res, path, contentTypes[extname(path)]);
  } catch (error) {
    if (res.headersSent) return res.destroy();
    return send(res, ['ENOENT', 'ENOTDIR'].includes(error.code) ? 404 : 500, 'Unable to read requested resource');
  }
});

function openBrowser() {
  if (process.platform === 'win32') spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], { windowsHide: true, detached: true, stdio: 'ignore' }).unref();
  else spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
}

server.on('error', async (error) => {
  if (open && error.code === 'EADDRINUSE') {
    try {
      const response = await fetch(`${url}/local/files`, { headers: { 'X-Slope-Atlas': 'read-data' }, signal: AbortSignal.timeout(1500) });
      if (response.ok && response.headers.get('content-type')?.includes('application/json')) return openBrowser();
    } catch { /* Report the port collision if the existing service is unrelated. */ }
  }
  console.error(error.message);
  process.exitCode = 1;
});
server.listen(port, '127.0.0.1', () => {
  console.log(`Slope Plus: ${url}`);
  if (open) openBrowser();
});
