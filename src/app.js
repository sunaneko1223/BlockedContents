import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { adminRoutes } from './admin.js';
import { HttpError, sendJson } from './http.js';
import { limitKey } from './limiter.js';
import { createStore } from './store.js';
import { visitorRoutes } from './visitor.js';

const CLEANUP_INTERVAL_MS = 24 * 60 * 60 * 1000;
const UPLOAD_TIMEOUT_MS = 60 * 60 * 1000;
const PUBLIC_DIR = new URL('../public/', import.meta.url);

const SECURITY_HEADERS = {
  'Content-Security-Policy': "default-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

const page = (path, file, type) => ['GET', path, async (_req, res) => {
  const body = await readFile(new URL(file, PUBLIC_DIR));
  res.writeHead(200, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-cache' });
  res.end(body);
}];

const PAGES = [
  ['GET', /^\/$/, (_req, res) => res.writeHead(302, { Location: '/admin' }).end()],
  page(/^\/admin$/, 'admin.html', 'text/html'),
  page(/^\/l\/[\w-]+$/, 'link.html', 'text/html'),
  page(/^\/favicon\.svg$/, 'favicon.svg', 'image/svg+xml'),
  page(/^\/style\.css$/, 'style.css', 'text/css'),
  page(/^\/common\.js$/, 'common.js', 'text/javascript'),
  page(/^\/admin\.js$/, 'admin.js', 'text/javascript'),
  page(/^\/link\.js$/, 'link.js', 'text/javascript'),
];

function rejectCrossSite(req) {
  const site = req.headers['sec-fetch-site'];
  if (req.method !== 'GET' && site && site !== 'same-origin') {
    throw new HttpError(403, '別のサイトからの操作は受け付けていません。');
  }
}

function sendError(req, res, error) {
  // 通信途中の切断(ダウンロードの中止など)は異常ではない
  const isAborted = ['ERR_STREAM_PREMATURE_CLOSE', 'ECONNRESET'].includes(error.code);
  if (res.headersSent || isAborted) {
    if (!isAborted) console.error(error);
    res.destroy();
    return;
  }
  const isExpected = error instanceof HttpError;
  if (!isExpected) console.error(`${req.method} ${req.url}:`, error);
  if (!req.complete) res.setHeader('Connection', 'close');
  sendJson(res, isExpected ? error.status : 500, {
    error: isExpected ? error.message : 'サーバーでエラーが発生しました。',
    ...(isExpected ? error.details : {}),
  });
}

export function createApp({ password, dataDir, maxUploadBytes, trustProxy = false, now = Date.now }) {
  const store = createStore({ dataDir, now });
  store.cleanup();
  const cleanupTimer = setInterval(() => {
    try {
      store.cleanup();
    } catch (error) {
      console.error('定期削除に失敗しました:', error);
    }
  }, CLEANUP_INTERVAL_MS).unref();

  const clientIp = (req) => limitKey(
    (trustProxy && req.headers['x-forwarded-for']?.split(',').pop().trim()) || req.socket.remoteAddress || '');
  const isSecure = (req) => trustProxy && req.headers['x-forwarded-proto'] === 'https';

  const context = { store, now, password, maxUploadBytes, clientIp, isSecure };
  const routes = [...PAGES, ...visitorRoutes(context), ...adminRoutes(context)];

  async function handle(req, res) {
    rejectCrossSite(req);
    const path = req.url.split('?')[0];
    for (const [method, pattern, handler] of routes) {
      const match = method === req.method && pattern.exec(path);
      if (match) return handler(req, res, ...match.slice(1));
    }
    throw new HttpError(404, 'ページが見つかりません。');
  }

  const server = createServer(async (req, res) => {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);
    try {
      await handle(req, res);
    } catch (error) {
      sendError(req, res, error);
    }
  });
  server.requestTimeout = UPLOAD_TIMEOUT_MS;
  server.on('close', () => {
    clearInterval(cleanupTimer);
    store.close();
  });
  return { server };
}
