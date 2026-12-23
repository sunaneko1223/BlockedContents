import { randomBytes, timingSafeEqual } from 'node:crypto';
import { sha256 } from './codec.js';
import { HttpError } from './http.js';

const MAX_TOKEN_LENGTH = 4000;

export function createLinks({ codec, db, config }) {
  const isBlockedHost = (url) => {
    // 末尾の . は付いていても同じサイトに移動する
    const hostname = new URL(url).hostname.replace(/\.+$/, '');
    return config.blockedHosts.some((host) => hostname === host || hostname.endsWith(`.${host}`));
  };
  const hasBlockedHost = (data) =>
    [data.url, ...data.conditions.filter((item) => item.type === 'link').map((item) => item.url)].some(isBlockedHost);

  function rejectBlockedHost(data) {
    if (hasBlockedHost(data)) throw new HttpError(400, 'このサイトでは使えないURLが含まれています。');
  }

  async function find(ref) {
    const sealed = codec.open(ref);
    if (sealed) return { ...sealed, id: null };
    const row = await db?.get(ref);
    return row?.active ? { code: row.id, data: row.data, id: row.id } : null;
  }

  async function requireManaged(id, key) {
    const row = await db?.get(id);
    if (!row || !key || !timingSafeEqual(Buffer.from(sha256(key)), Buffer.from(row.manageHash))) {
      throw new HttpError(404, '管理リンクが正しくないか、すでに削除されています。');
    }
    return row;
  }

  return {
    async create(data) {
      rejectBlockedHost(data);
      if (!db) {
        const token = codec.seal(data);
        if (token.length > MAX_TOKEN_LENGTH) throw new HttpError(400, '内容が長すぎてリンクにできません。説明やURL、条件を減らしてください。');
        return { path: `/l/${token}` };
      }
      const id = randomBytes(9).toString('base64url');
      const key = randomBytes(24).toString('base64url');
      await db.create(id, sha256(key), data);
      return { path: `/l/${id}`, managePath: `/manage/${id}#${key}` };
    },

    async resolve(ref) {
      const link = await find(ref);
      if (!link || config.blockedLinks.includes(link.code.toLowerCase()) || hasBlockedHost(link.data)) {
        throw new HttpError(404, 'このリンクは存在しないか、配布が終了しています。');
      }
      // 条件が編集されたら、それまでの達成の証明を無効にするための印
      return { ...link, version: codec.fingerprint(link.code + JSON.stringify(link.data.conditions)) };
    },

    requireManaged,

    async update(id, key, data) {
      await requireManaged(id, key);
      rejectBlockedHost(data);
      await db.update(id, data);
    },

    async setActive(id, key, active) {
      await requireManaged(id, key);
      await db.setActive(id, active);
    },

    async remove(id, key) {
      await requireManaged(id, key);
      await db.remove(id);
    },

    countView: async (link) => { if (link.id) await db.countView(link.id); },
    countUnlock: async (link) => { if (link.id) await db.countUnlock(link.id); },
  };
}
