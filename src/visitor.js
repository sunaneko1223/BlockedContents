import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { HttpError, attachmentHeader, getCookie, readJson, sendJson, setCookie } from './http.js';
import { createLimiter } from './limiter.js';
import { VISIT_TTL_MS } from './store.js';
import { normalizeAnswer } from './validate.js';

const MINUTE_MS = 60 * 1000;
const DOWNLOAD_TTL_MS = 60 * MINUTE_MS;
const COOKIE = 'visit';

export function visitorRoutes({ store, now, clientIp, isSecure }) {
  const guesses = createLimiter({ max: 10, windowMs: 10 * MINUTE_MS, now });
  const newVisits = createLimiter({ max: 120, windowMs: MINUTE_MS, now });

  function requireLink(id) {
    const link = store.getLink(id);
    if (!link?.active) throw new HttpError(404, 'このリンクは存在しないか、配布が終了しています。');
    return link;
  }

  function requireVisit(req, id) {
    const link = requireLink(id);
    const visit = store.getVisit(getCookie(req, COOKIE), id);
    if (!visit) throw new HttpError(401, 'ページを再読み込みしてください。Cookieが無効だと利用できません。');
    return { link, visit };
  }

  function requireCondition(req, id, conditionId) {
    const { link, visit } = requireVisit(req, id);
    const condition = link.conditions.find((item) => item.id === conditionId);
    if (!condition) throw new HttpError(409, '条件が更新されました。ページを再読み込みしてください。');
    return { condition, visit };
  }

  const remainingMs = (condition, state) => Math.max(0, state.startedAt + condition.waitSeconds * 1000 - now());

  function publicCondition(condition, state) {
    const { answer, ...visible } = condition;
    const isWaiting = state?.startedAt !== undefined && !state.done;
    return { ...visible, done: state?.done === true, remainingMs: isWaiting ? remainingMs(condition, state) : null };
  }

  function verify(req, linkId, condition, state, body) {
    if (condition.type === 'link') {
      if (!state) throw new HttpError(409, '先にリンクを開いてください。');
      const remaining = remainingMs(condition, state);
      if (remaining > 0) throw new HttpError(409, 'もう少しお待ちください。', { remainingMs: remaining });
    } else if (condition.type === 'check') {
      if (body.checked !== true) throw new HttpError(400, 'チェックを入れてください。');
    } else {
      const key = `${clientIp(req)} ${linkId}`;
      if (guesses.isBlocked(key)) throw new HttpError(429, '入力回数が多すぎます。10分ほど待ってからお試しください。');
      if (typeof body.answer !== 'string' || normalizeAnswer(body.answer) !== normalizeAnswer(condition.answer)) {
        guesses.hit(key);
        throw new HttpError(400, '合言葉が違います。');
      }
    }
  }

  return [
    ['GET', /^\/api\/l\/([\w-]+)$/, (req, res, id) => {
      const link = requireLink(id);
      let visit = store.getVisit(getCookie(req, COOKIE), id);
      if (!visit) {
        const ip = clientIp(req);
        if (newVisits.isBlocked(ip)) throw new HttpError(429, 'アクセスが集中しています。少し待ってからお試しください。');
        newVisits.hit(ip);
        visit = store.createVisit(id);
        setCookie(res, COOKIE, visit.token,
          { path: `/api/l/${id}`, maxAge: VISIT_TTL_MS / 1000, sameSite: 'Lax', secure: isSecure(req) });
      }
      sendJson(res, 200, {
        title: link.title,
        description: link.description,
        conditions: link.conditions.map((item) => publicCondition(item, visit.progress[item.id])),
      });
    }],

    ['POST', /^\/api\/l\/([\w-]+)\/conditions\/([\w-]+)\/start$/, (req, res, id, conditionId) => {
      const { condition, visit } = requireCondition(req, id, conditionId);
      if (condition.type !== 'link') throw new HttpError(400, 'この条件は開始操作が不要です。');
      const state = visit.progress[conditionId] ?? { startedAt: now() };
      store.saveProgress(visit.token, { ...visit.progress, [conditionId]: state });
      sendJson(res, 200, { remainingMs: remainingMs(condition, state) });
    }],

    ['POST', /^\/api\/l\/([\w-]+)\/conditions\/([\w-]+)\/complete$/, async (req, res, id, conditionId) => {
      const body = await readJson(req);
      const { condition, visit } = requireCondition(req, id, conditionId);
      const state = visit.progress[conditionId];
      if (!state?.done) {
        verify(req, id, condition, state, body);
        store.saveProgress(visit.token, { ...visit.progress, [conditionId]: { ...state, done: true } });
      }
      sendJson(res, 200, { done: true });
    }],

    ['POST', /^\/api\/l\/([\w-]+)\/unlock$/, (req, res, id) => {
      const { link, visit } = requireVisit(req, id);
      if (!link.conditions.every((item) => visit.progress[item.id]?.done)) {
        throw new HttpError(403, 'まだ達成していない条件があります。');
      }
      store.markUnlocked(visit, id);
      sendJson(res, 200, link.contentType === 'url'
        ? { type: 'url', url: link.url }
        : { type: 'file', url: `/api/l/${id}/download`, name: link.fileName, size: link.fileSize });
    }],

    ['GET', /^\/api\/l\/([\w-]+)\/download$/, async (req, res, id) => {
      const { link, visit } = requireVisit(req, id);
      if (link.contentType !== 'file') throw new HttpError(404, 'ファイルがありません。');
      if (visit.unlockedAt === null || now() - visit.unlockedAt > DOWNLOAD_TTL_MS) {
        throw new HttpError(403, 'ダウンロードの期限が切れました。配布ページでもう一度解除してください。');
      }
      const path = store.filePath(link.fileKey);
      const { size } = await stat(path);
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': size,
        'Content-Disposition': attachmentHeader(link.fileName),
        'Cache-Control': 'no-store',
      });
      await pipeline(createReadStream(path), res);
    }],
  ];
}
