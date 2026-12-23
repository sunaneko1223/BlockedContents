import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { HttpError, getCookie, readJson, sendJson, setCookie } from './http.js';
import { createLimiter } from './limiter.js';
import { parseLink, parseSlug } from './validate.js';

const SESSION_MS = 7 * 24 * 60 * 60 * 1000;
const COOKIE = 'admin';
const LINK_PATH = /^\/api\/admin\/links\/([\w-]+)$/;

const digest = (value) => createHash('sha256').update(value).digest();

function cleanFileName(value) {
  const name = (value ?? '').replace(/[\u0000-\u001f\u007f]/g, '').split(/[\\/]/).pop().trim();
  if (!name || name.length > 200) throw new HttpError(400, 'ファイル名は1〜200文字にしてください。');
  return name;
}

export function adminRoutes({ store, now, password, maxUploadBytes, clientIp, isSecure }) {
  // shortcut: セッションはメモリ保持なので再起動でログアウトする。複数プロセスで動かすならDBへ移す
  const sessions = new Map();
  const failures = createLimiter({ max: 5, windowMs: 15 * 60 * 1000, now });
  const passwordDigest = digest(password);

  const cookieOptions = (req, maxAge) => ({ path: '/api/admin', maxAge, sameSite: 'Strict', secure: isSecure(req) });

  const authed = (handler) => (req, res, ...args) => {
    const expiresAt = sessions.get(getCookie(req, COOKIE));
    if (!expiresAt || expiresAt <= now()) throw new HttpError(401, 'ログインしてください。');
    return handler(req, res, ...args);
  };

  function requireLink(id) {
    const link = store.getLink(id);
    if (!link) throw new HttpError(404, 'リンクが見つかりません。');
    return link;
  }

  return [
    ['POST', /^\/api\/admin\/login$/, async (req, res) => {
      const body = await readJson(req);
      const ip = clientIp(req);
      if (failures.isBlocked(ip)) throw new HttpError(429, '失敗が続いたため、15分ほどログインできません。');
      if (typeof body.password !== 'string' || !timingSafeEqual(digest(body.password), passwordDigest)) {
        failures.hit(ip);
        throw new HttpError(401, 'パスワードが違います。');
      }
      failures.clear(ip);
      for (const [token, expiresAt] of sessions) if (expiresAt <= now()) sessions.delete(token);
      const token = randomBytes(32).toString('base64url');
      sessions.set(token, now() + SESSION_MS);
      setCookie(res, COOKIE, token, cookieOptions(req, SESSION_MS / 1000));
      sendJson(res, 200, {});
    }],

    ['POST', /^\/api\/admin\/logout$/, (req, res) => {
      sessions.delete(getCookie(req, COOKIE));
      setCookie(res, COOKIE, '', cookieOptions(req, 0));
      sendJson(res, 200, {});
    }],

    ['GET', /^\/api\/admin\/links$/, authed((_req, res) => {
      sendJson(res, 200, { links: store.listLinks(), maxUploadBytes });
    })],

    ['POST', /^\/api\/admin\/links$/, authed(async (req, res) => {
      const body = await readJson(req);
      sendJson(res, 201, store.createLink(parseSlug(body.slug), parseLink(body)));
    })],

    ['PUT', LINK_PATH, authed(async (req, res, id) => {
      const input = parseLink(await readJson(req));
      sendJson(res, 200, store.updateLink(requireLink(id), input));
    })],

    ['PATCH', LINK_PATH, authed(async (req, res, id) => {
      const { active } = await readJson(req);
      if (typeof active !== 'boolean') throw new HttpError(400, '公開状態の指定が正しくありません。');
      requireLink(id);
      store.setActive(id, active);
      sendJson(res, 200, store.getLink(id));
    })],

    ['DELETE', LINK_PATH, authed((_req, res, id) => {
      store.deleteLink(requireLink(id));
      sendJson(res, 200, {});
    })],

    ['POST', /^\/api\/admin\/files$/, authed(async (req, res) => {
      const name = cleanFileName(new URL(req.url, 'http://localhost').searchParams.get('name'));
      if (Number(req.headers['content-length']) > maxUploadBytes) {
        throw new HttpError(413, 'ファイルサイズが上限を超えています。');
      }
      sendJson(res, 201, await store.saveFile(req, name, maxUploadBytes));
    })],
  ];
}
