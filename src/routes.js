import { HttpError, readJson, sendJson } from './http.js';
import { createLimiter } from './limiter.js';
import { MAX_ANSWER_LENGTH, normalizeAnswer, parseLink } from './validate.js';

const MINUTE_MS = 60 * 1000;
const PROOF_TTL_MS = 30 * 24 * 60 * MINUTE_MS;
const LINK = '/api/links/([\\w.-]+)';
const MANAGE = /^\/api\/manage\/([\w-]+)$/;

const bearer = (req) => req.headers.authorization?.replace(/^Bearer /, '') ?? '';

export function apiRoutes({ links, codec, config, hasDatabase, now, clientIp }) {
  const creations = createLimiter({ max: 20, windowMs: 60 * MINUTE_MS, now });
  const guesses = createLimiter({ max: 10, windowMs: 10 * MINUTE_MS, now });

  // 証明は「どのリンクの何番目の条件か」に結び付け、他のリンクへの使い回しを防ぐ
  const issue = (link, index, extra) => codec.sign({ v: link.version, i: index, t: now(), ...extra });

  function readProof(link, index, token) {
    const proof = codec.verify(token);
    const isValid = proof && proof.v === link.version && proof.i === index && now() - proof.t < PROOF_TTL_MS;
    return isValid ? proof : null;
  }

  function requireCondition(link, index) {
    const condition = Number.isInteger(index) ? link.data.conditions[index] : undefined;
    if (!condition) throw new HttpError(409, '条件が更新されました。ページを再読み込みしてください。');
    return condition;
  }

  function checkAnswer(req, link, condition, answer) {
    const key = `${clientIp(req)} ${link.code}`;
    if (guesses.isBlocked(key)) throw new HttpError(429, '入力回数が多すぎます。10分ほど待ってからお試しください。');
    const isCorrect = typeof answer === 'string' && answer.length <= MAX_ANSWER_LENGTH
      && normalizeAnswer(answer) === normalizeAnswer(condition.answer);
    if (!isCorrect) {
      guesses.hit(key);
      throw new HttpError(400, '合言葉が違います。');
    }
  }

  function checkWait(link, index, condition, token) {
    const proof = readProof(link, index, token);
    if (!proof || proof.done) throw new HttpError(409, 'もう一度リンクを開いてください。');
    const remainingMs = proof.t + condition.waitSeconds * 1000 - now();
    if (remainingMs > 0) throw new HttpError(409, 'もう少しお待ちください。', { remainingMs });
  }

  return [
    ['GET', /^\/api\/config$/, (_req, res) => {
      sendJson(res, 200, { siteName: config.siteName, contactUrl: config.contactUrl, hasDatabase });
    }],

    ['POST', /^\/api\/links$/, async (req, res) => {
      const data = parseLink(await readJson(req));
      const ip = clientIp(req);
      if (creations.isBlocked(ip)) throw new HttpError(429, '短時間に作成しすぎです。1時間ほど待ってからお試しください。');
      creations.hit(ip);
      sendJson(res, 201, await links.create(data));
    }],

    ['GET', new RegExp(`^${LINK}$`), async (_req, res, ref) => {
      const link = await links.resolve(ref);
      await links.countView(link);
      sendJson(res, 200, {
        title: link.data.title,
        description: link.data.description,
        conditions: link.data.conditions.map(({ answer, ...visible }) => visible),
        version: link.version,
        code: link.code,
        siteName: config.siteName,
        contactUrl: config.contactUrl,
      });
    }],

    ['POST', new RegExp(`^${LINK}/start$`), async (req, res, ref) => {
      const { index } = await readJson(req);
      const link = await links.resolve(ref);
      const condition = requireCondition(link, index);
      if (condition.type !== 'link') throw new HttpError(400, 'この条件は開始操作が不要です。');
      sendJson(res, 200, { proof: issue(link, index), remainingMs: condition.waitSeconds * 1000 });
    }],

    ['POST', new RegExp(`^${LINK}/complete$`), async (req, res, ref) => {
      const { index, proof, answer, checked } = await readJson(req);
      const link = await links.resolve(ref);
      const condition = requireCondition(link, index);
      if (condition.type === 'link') checkWait(link, index, condition, proof);
      else if (condition.type === 'passphrase') checkAnswer(req, link, condition, answer);
      else if (checked !== true) throw new HttpError(400, 'チェックを入れてください。');
      sendJson(res, 200, { proof: issue(link, index, { done: true }) });
    }],

    ['POST', new RegExp(`^${LINK}/unlock$`), async (req, res, ref) => {
      const { proofs } = await readJson(req);
      const link = await links.resolve(ref);
      if (!Array.isArray(proofs) || !link.data.conditions.every((_, index) => readProof(link, index, proofs[index])?.done)) {
        throw new HttpError(403, '達成していない条件があるか、有効期限が切れています。ページを再読み込みしてください。');
      }
      await links.countUnlock(link);
      sendJson(res, 200, { url: link.data.url });
    }],

    ['GET', MANAGE, async (req, res, id) => {
      const { data, active, views, unlocks } = await links.requireManaged(id, bearer(req));
      sendJson(res, 200, { ...data, active, views, unlocks });
    }],

    ['PUT', MANAGE, async (req, res, id) => {
      await links.update(id, bearer(req), parseLink(await readJson(req)));
      sendJson(res, 200, {});
    }],

    ['PATCH', MANAGE, async (req, res, id) => {
      const { active } = await readJson(req);
      if (typeof active !== 'boolean') throw new HttpError(400, '公開状態の指定が正しくありません。');
      await links.setActive(id, bearer(req), active);
      sendJson(res, 200, {});
    }],

    ['DELETE', MANAGE, async (req, res, id) => {
      await links.remove(id, bearer(req));
      sendJson(res, 200, {});
    }],
  ];
}
