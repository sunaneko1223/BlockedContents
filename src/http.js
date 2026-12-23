const MAX_JSON_BYTES = 100 * 1024;
const JSON_TIMEOUT_MS = 30 * 1000;

export class HttpError extends Error {
  constructor(status, message, details = {}) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

export function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

export async function readJson(req) {
  if (!req.headers['content-type']?.startsWith('application/json')) {
    throw new HttpError(415, 'JSON形式で送信してください。');
  }
  const chunks = [];
  let size = 0;
  const timer = setTimeout(() => req.destroy(), JSON_TIMEOUT_MS);
  try {
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_JSON_BYTES) throw new HttpError(413, '送信内容が大きすぎます。');
      chunks.push(chunk);
    }
  } finally {
    clearTimeout(timer);
  }
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, '送信内容を読み取れませんでした。');
  }
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, '送信内容の形式が正しくありません。');
  }
  return body;
}

export function getCookie(req, name) {
  const prefix = `${name}=`;
  const pair = (req.headers.cookie ?? '').split(';').map((part) => part.trim()).find((part) => part.startsWith(prefix));
  return pair?.slice(prefix.length);
}

export function setCookie(res, name, value, { path, maxAge, sameSite, secure }) {
  res.setHeader('Set-Cookie',
    `${name}=${value}; Path=${path}; Max-Age=${maxAge}; HttpOnly; SameSite=${sameSite}${secure ? '; Secure' : ''}`);
}

export function attachmentHeader(name) {
  const encoded = encodeURIComponent(name.toWellFormed()).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename*=UTF-8''${encoded}`;
}
