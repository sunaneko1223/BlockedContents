import pg from 'pg';

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS links (
    id TEXT PRIMARY KEY,
    manage_hash TEXT NOT NULL,
    data JSON NOT NULL,
    active BOOLEAN NOT NULL DEFAULT TRUE,
    views INTEGER NOT NULL DEFAULT 0,
    unlocks INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )
`;

const toLink = (row) => row && {
  id: row.id, manageHash: row.manage_hash, data: row.data, active: row.active, views: row.views, unlocks: row.unlocks,
};

export async function openDatabase(connectionString) {
  if (/^postgres(ql)?:/.test(connectionString)) return openPostgres(connectionString);
  if (/^mongodb(\+srv)?:/.test(connectionString)) {
    // 使わない環境でメモリを消費しないよう、必要なときだけ読み込む
    const { openMongo } = await import('./mongo.js');
    return openMongo(connectionString);
  }
  throw new Error('DATABASE_URL は postgresql:// または mongodb:// 、mongodb+srv:// で始めてください。');
}

async function openPostgres(connectionString) {
  const pool = new pg.Pool({ connectionString, max: 5, connectionTimeoutMillis: 10_000, query_timeout: 10_000 });
  // 待機中の接続が切れたときのエラーを受けないと、プロセスごと落ちる
  pool.on('error', (error) => console.error('DBとの接続が切れました:', error.message));
  await pool.query(SCHEMA);

  return {
    close: () => pool.end(),
    get: async (id) => toLink((await pool.query('SELECT * FROM links WHERE id = $1', [id])).rows[0]) ?? null,
    create: (id, manageHash, data) =>
      pool.query('INSERT INTO links (id, manage_hash, data) VALUES ($1, $2, $3)', [id, manageHash, JSON.stringify(data)]),
    update: (id, data) => pool.query('UPDATE links SET data = $2 WHERE id = $1', [id, JSON.stringify(data)]),
    setActive: (id, active) => pool.query('UPDATE links SET active = $2 WHERE id = $1', [id, active]),
    remove: (id) => pool.query('DELETE FROM links WHERE id = $1', [id]),
    countView: (id) => pool.query('UPDATE links SET views = views + 1 WHERE id = $1', [id]),
    countUnlock: (id) => pool.query('UPDATE links SET unlocks = unlocks + 1 WHERE id = $1', [id]),
  };
}
