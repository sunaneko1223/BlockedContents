import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createCodec } from './codec.js';
import { HttpError, sendJson } from './http.js';
import { createLimiter, limitKey } from './limiter.js';
import { createLinks } from './links.js';
import { apiRoutes } from './routes.js';

const PUBLIC_DIR = new URL('../public/', import.meta.url);
const API_LIMIT = { max: 300, windowMs: 60 * 1000 };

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
  ['GET', /^\/healthz$/, (_req, res) => res.writeHead(200, { 'Content-Type': 'text/plain' }).end('ok')],
  page(/^\/$/, 'index.html', 'text/html'),
  page(/^\/manage\/[\w-]+$/, 'index.html', 'text/html'),
  page(/^\/l\/[\w.-]+$/, 'link.html', 'text/html'),
  page(/^\/favicon\.svg$/, 'favicon.svg', 'image/svg+xml'),
  page(/^\/style\.css$/, 'style.css', 'text/css'),
  page(/^\/common\.js$/, 'common.js', 'text/javascript'),
  page(/^\/conditions\.js$/, 'conditions.js', 'text/javascript'),
  page(/^\/editor\.js$/, 'editor.js', 'text/javascript'),
  page(/^\/link\.js$/, 'link.js', 'text/javascript'),
];

function sendError(req, res, error) {
  // 通信途中の切断は異常ではない
  const isAborted = error.code === 'ECONNRESET' && req.destroyed;
  if (res.headersSent || isAborted) {
    if (!isAborted) console.error(error);
    res.destroy();
    return;
  }
  const isExpected = error instanceof HttpError;
  if (!isExpected) console.error(`${req.method} ${req.url.slice(0, 40)}:`, error);
  if (!req.complete) res.setHeader('Connection', 'close');
  sendJson(res, isExpected ? error.status : 500, {
    error: isExpected ? error.message : 'サーバーでエラーが発生しました。',
    ...(isExpected ? error.details : {}),
  });
}

export function createApp({ config, db = null, now = Date.now }) {
  const codec = createCodec(config.secretKey);
  const links = createLinks({ codec, db, config });
  const requests = createLimiter({ ...API_LIMIT, now });

  // 複数の値が並ぶヘッダーは、手前の値を訪問者が偽装できるので末尾を使う
  const clientIp = (req) => limitKey(
    (config.clientIpHeader && req.headers[config.clientIpHeader]?.split(',').pop().trim()) || req.socket.remoteAddress || '');

  const routes = [...PAGES, ...apiRoutes({ links, codec, config, hasDatabase: Boolean(db), now, clientIp })];

  async function handle(req, res) {
    const path = req.url.split('?')[0];
    if (path.startsWith('/api/')) {
      const ip = clientIp(req);
      if (requests.isBlocked(ip)) throw new HttpError(429, 'アクセスが集中しています。少し待ってからお試しください。');
      requests.hit(ip);
    }
    for (const [method, pattern, handler] of routes) {
      const match = method === req.method && pattern.exec(path);
      if (match) return handler(req, res, ...match.slice(1));
    }
    throw new HttpError(404, 'ページが見つかりません。');
  }

  return createServer(async (req, res) => {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);
    try {
      await handle(req, res);
    } catch (error) {
      sendError(req, res, error);
    }
  });
}
