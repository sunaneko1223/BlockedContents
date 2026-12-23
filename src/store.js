import { randomBytes } from 'node:crypto';
import { createWriteStream, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { HttpError } from './http.js';

const DAY_MS = 24 * 60 * 60 * 1000;
export const VISIT_TTL_MS = 30 * DAY_MS;

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS files (
    key TEXT PRIMARY KEY, name TEXT NOT NULL, size INTEGER NOT NULL, created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS links (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL,
    url TEXT, file_key TEXT REFERENCES files(key), conditions TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1, views INTEGER NOT NULL DEFAULT 0,
    unlocks INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS visits (
    token TEXT PRIMARY KEY, link_id TEXT NOT NULL REFERENCES links(id) ON DELETE CASCADE,
    progress TEXT NOT NULL DEFAULT '{}', unlocked_at INTEGER, created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS visits_link ON visits(link_id);
  CREATE INDEX IF NOT EXISTS visits_created ON visits(created_at);
`;

const SELECT_LINK = `SELECT links.*, files.name AS file_name, files.size AS file_size
  FROM links LEFT JOIN files ON files.key = links.file_key`;

const randomId = (bytes) => randomBytes(bytes).toString('base64url');
const withIds = (conditions) => conditions.map((item) => ({ id: randomId(6), ...item }));
const withoutIds = (conditions) => conditions.map(({ id, ...item }) => item);

function toLink(row) {
  if (!row) return null;
  return {
    id: row.id, title: row.title, description: row.description,
    contentType: row.file_key ? 'file' : 'url', url: row.url,
    fileKey: row.file_key, fileName: row.file_name, fileSize: row.file_size,
    conditions: JSON.parse(row.conditions), active: row.active === 1,
    views: row.views, unlocks: row.unlocks, createdAt: row.created_at,
  };
}

export function createStore({ dataDir, now }) {
  const uploads = resolve(dataDir, 'uploads');
  mkdirSync(uploads, { recursive: true });
  const db = new DatabaseSync(resolve(dataDir, 'app.db'));
  db.exec(SCHEMA);

  const filePath = (key) => join(uploads, key);
  const getLink = (id) => toLink(db.prepare(`${SELECT_LINK} WHERE links.id = ?`).get(id));

  function removeFileIfUnused(key) {
    if (!key || db.prepare('SELECT 1 FROM links WHERE file_key = ?').get(key)) return;
    try {
      rmSync(filePath(key), { force: true });
      db.prepare('DELETE FROM files WHERE key = ?').run(key);
    } catch (error) {
      // 行を残しておけば次回の cleanup で再試行される
      console.error(`ファイルを削除できませんでした (${key}):`, error.message);
    }
  }

  function requireFile(key) {
    if (key && !db.prepare('SELECT 1 FROM files WHERE key = ?').get(key)) {
      throw new HttpError(400, 'ファイルが見つかりません。もう一度アップロードしてください。');
    }
  }

  return {
    filePath,
    getLink,
    close: () => db.close(),

    cleanup() {
      db.prepare('DELETE FROM visits WHERE created_at < ?').run(now() - VISIT_TTL_MS);
      db.prepare('SELECT key FROM files WHERE created_at < ? AND key NOT IN (SELECT file_key FROM links WHERE file_key IS NOT NULL)')
        .all(now() - DAY_MS).forEach(({ key }) => removeFileIfUnused(key));
    },

    async saveFile(stream, name, maxBytes) {
      const key = randomId(16);
      let size = 0;
      const counter = new Transform({
        transform(chunk, _encoding, done) {
          size += chunk.length;
          done(size > maxBytes ? new HttpError(413, 'ファイルサイズが上限を超えています。') : null, chunk);
        },
      });
      try {
        await pipeline(stream, counter, createWriteStream(filePath(key), { flags: 'wx' }));
        if (size === 0) throw new HttpError(400, '空のファイルはアップロードできません。');
        db.prepare('INSERT INTO files (key, name, size, created_at) VALUES (?, ?, ?, ?)').run(key, name, size, now());
      } catch (error) {
        rmSync(filePath(key), { force: true });
        throw error;
      }
      return { fileKey: key, fileName: name, fileSize: size };
    },

    listLinks: () => db.prepare(`${SELECT_LINK} ORDER BY links.created_at DESC, links.rowid DESC`).all().map(toLink),

    createLink(slug, input) {
      requireFile(input.fileKey);
      const id = slug ?? randomId(9);
      if (getLink(id)) throw new HttpError(409, 'このリンクの文字列はすでに使われています。');
      db.prepare('INSERT INTO links (id, title, description, url, file_key, conditions, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(id, input.title, input.description, input.url, input.fileKey, JSON.stringify(withIds(input.conditions)), now());
      return getLink(id);
    },

    updateLink(link, input) {
      requireFile(input.fileKey);
      const changed = JSON.stringify(withoutIds(link.conditions)) !== JSON.stringify(input.conditions);
      const conditions = changed ? withIds(input.conditions) : link.conditions;
      db.prepare('UPDATE links SET title = ?, description = ?, url = ?, file_key = ?, conditions = ? WHERE id = ?')
        .run(input.title, input.description, input.url, input.fileKey, JSON.stringify(conditions), link.id);
      // 条件が変わったら、古い条件で得た達成状況は無効にする
      if (changed) db.prepare("UPDATE visits SET progress = '{}', unlocked_at = NULL WHERE link_id = ?").run(link.id);
      if (link.fileKey !== input.fileKey) removeFileIfUnused(link.fileKey);
      return getLink(link.id);
    },

    setActive: (id, active) => db.prepare('UPDATE links SET active = ? WHERE id = ?').run(active ? 1 : 0, id),

    deleteLink(link) {
      db.prepare('DELETE FROM links WHERE id = ?').run(link.id);
      removeFileIfUnused(link.fileKey);
    },

    getVisit(token, linkId) {
      const row = token && db.prepare('SELECT * FROM visits WHERE token = ? AND link_id = ? AND created_at >= ?')
        .get(token, linkId, now() - VISIT_TTL_MS);
      return row ? { token: row.token, progress: JSON.parse(row.progress), unlockedAt: row.unlocked_at } : null;
    },

    createVisit(linkId) {
      const token = randomId(24);
      db.prepare('INSERT INTO visits (token, link_id, created_at) VALUES (?, ?, ?)').run(token, linkId, now());
      db.prepare('UPDATE links SET views = views + 1 WHERE id = ?').run(linkId);
      return { token, progress: {}, unlockedAt: null };
    },

    saveProgress: (token, progress) =>
      db.prepare('UPDATE visits SET progress = ? WHERE token = ?').run(JSON.stringify(progress), token),

    markUnlocked(visit, linkId) {
      db.prepare('UPDATE visits SET unlocked_at = ? WHERE token = ?').run(now(), visit.token);
      if (visit.unlockedAt === null) db.prepare('UPDATE links SET unlocks = unlocks + 1 WHERE id = ?').run(linkId);
    },
  };
}
