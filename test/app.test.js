import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { createApp } from '../src/app.js';
import { limitKey } from '../src/limiter.js';

const PASSWORD = 'test-password';
const MAX_UPLOAD_BYTES = 1000;
const LINK = { type: 'link', label: 'チャンネル登録', url: 'https://example.com/channel', waitSeconds: 10 };
const PASSPHRASE = { type: 'passphrase', label: '合言葉', answer: 'ひらけゴマ１' };
const CHECK = { type: 'check', label: '規約に同意' };
const SECRET_URL = 'https://example.com/secret';

let time;
let dataDir;
let server;
let base;

function client() {
  const cookies = new Map();
  return async (method, path, body, headers = {}) => {
    const isRaw = body instanceof Uint8Array;
    const res = await fetch(base + path, {
      method,
      headers: {
        ...(body && !isRaw ? { 'Content-Type': 'application/json' } : {}),
        Cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join('; '),
        ...headers,
      },
      body: body && !isRaw ? JSON.stringify(body) : body,
    });
    for (const cookie of res.headers.getSetCookie()) {
      const [name, value] = cookie.split(';')[0].split('=');
      cookies.set(name, value);
    }
    const bytes = Buffer.from(await res.arrayBuffer());
    const isJson = res.headers.get('content-type')?.startsWith('application/json');
    return { status: res.status, headers: res.headers, bytes, body: isJson ? JSON.parse(bytes) : null };
  };
}

async function login() {
  const admin = client();
  assert.equal((await admin('POST', '/api/admin/login', { password: PASSWORD })).status, 200);
  return admin;
}

const linkInput = (extra = {}) =>
  ({ title: '素材', description: '', contentType: 'url', url: SECRET_URL, conditions: [LINK, PASSPHRASE, CHECK], ...extra });

async function createLink(admin, extra) {
  const res = await admin('POST', '/api/admin/links', linkInput(extra));
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body;
}

before(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'blocked-contents-'));
  ({ server } = createApp({ password: PASSWORD, dataDir, maxUploadBytes: MAX_UPLOAD_BYTES, now: () => time }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
beforeEach(() => { time = (time ?? Date.now()) + 60 * 60 * 1000; });
after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  rmSync(dataDir, { recursive: true, force: true });
});

test('全条件を達成した人だけが中身を受け取れる', async () => {
  const admin = await login();
  const { id } = await createLink(admin);
  const visitor = client();

  const first = await visitor('GET', `/api/l/${id}`);
  const text = first.bytes.toString();
  assert.ok(!text.includes(SECRET_URL) && !text.includes(PASSPHRASE.answer), '中身と合言葉は送らない');
  const [link, passphrase, check] = first.body.conditions.map((item) => `/api/l/${id}/conditions/${item.id}`);

  assert.equal((await visitor('POST', `${link}/complete`, {})).status, 409, '開く前は達成できない');
  assert.equal((await visitor('POST', `${link}/start`)).body.remainingMs, 10_000);
  time += 9_000;
  assert.equal((await visitor('POST', `${link}/complete`, {})).body.remainingMs, 1_000);
  time += 1_000;
  assert.equal((await visitor('POST', `${link}/complete`, {})).status, 200);

  assert.equal((await visitor('POST', `${passphrase}/complete`, { answer: 'ちがう' })).status, 400);
  assert.equal((await visitor('POST', `${passphrase}/complete`, { answer: ' ひらけゴマ1 ' })).status, 200, '全角半角と前後空白は許容');
  assert.equal((await visitor('POST', `/api/l/${id}/unlock`)).status, 403, '残り1条件では解除できない');
  assert.equal((await visitor('POST', `${check}/complete`, {})).status, 400);
  assert.equal((await visitor('POST', `${check}/complete`, { checked: true })).status, 200);

  assert.equal((await visitor('POST', `/api/l/${id}/unlock`)).body.url, SECRET_URL);
  await visitor('POST', `/api/l/${id}/unlock`);
  await visitor('GET', `/api/l/${id}`);
  const saved = (await admin('GET', '/api/admin/links')).body.links.find((item) => item.id === id);
  assert.deepEqual([saved.views, saved.unlocks], [1, 1], '同じ人は1回だけ数える');
});

test('ファイルは解除した人だけが期限内に受け取れ、リンク削除で消える', async () => {
  const admin = await login();
  const data = Buffer.from('file-body');
  const upload = await admin('POST', `/api/admin/files?name=${encodeURIComponent("素材 (1)'.zip")}`, data);
  assert.equal(upload.status, 201);
  const { id } = await createLink(admin, { contentType: 'file', fileKey: upload.body.fileKey, conditions: [CHECK] });
  const visitor = client();
  const [check] = (await visitor('GET', `/api/l/${id}`)).body.conditions;

  assert.equal((await visitor('GET', `/api/l/${id}/download`)).status, 403);
  await visitor('POST', `/api/l/${id}/conditions/${check.id}/complete`, { checked: true });
  await visitor('POST', `/api/l/${id}/unlock`);
  const file = await visitor('GET', `/api/l/${id}/download`);
  assert.deepEqual(file.bytes, data);
  assert.equal(file.headers.get('content-disposition'), "attachment; filename*=UTF-8''%E7%B4%A0%E6%9D%90%20%281%29%27.zip");
  assert.equal((await client()('GET', `/api/l/${id}/download`)).status, 401, 'URLを渡された他人は取得できない');
  time += 61 * 60 * 1000;
  assert.equal((await visitor('GET', `/api/l/${id}/download`)).status, 403, '期限切れ');

  assert.equal((await admin('DELETE', `/api/admin/links/${id}`)).status, 200);
  assert.deepEqual(readdirSync(join(dataDir, 'uploads')), []);
});

test('アップロードの上限超過と空ファイルを拒否し、残骸を残さない', async () => {
  const admin = await login();
  assert.equal((await admin('POST', '/api/admin/files?name=a', Buffer.alloc(MAX_UPLOAD_BYTES + 1))).status, 413);
  assert.equal((await admin('POST', '/api/admin/files?name=a', new Uint8Array(0))).status, 400);
  assert.deepEqual(readdirSync(join(dataDir, 'uploads')), []);
});

test('条件を変更すると達成状況が無効になり、タイトルだけの変更では残る', async () => {
  const admin = await login();
  const { id } = await createLink(admin, { conditions: [CHECK] });
  const visitor = client();
  const [check] = (await visitor('GET', `/api/l/${id}`)).body.conditions;
  await visitor('POST', `/api/l/${id}/conditions/${check.id}/complete`, { checked: true });

  await admin('PUT', `/api/admin/links/${id}`, linkInput({ title: '改題', conditions: [CHECK] }));
  assert.equal((await visitor('POST', `/api/l/${id}/unlock`)).status, 200);
  await admin('PUT', `/api/admin/links/${id}`, linkInput({ conditions: [CHECK, PASSPHRASE] }));
  assert.equal((await visitor('POST', `/api/l/${id}/unlock`)).status, 403);
});

test('停止したリンクは開けず、再開すると開ける', async () => {
  const admin = await login();
  const { id } = await createLink(admin);
  await admin('PATCH', `/api/admin/links/${id}`, { active: false });
  assert.equal((await client()('GET', `/api/l/${id}`)).status, 404);
  await admin('PATCH', `/api/admin/links/${id}`, { active: true });
  assert.equal((await client()('GET', `/api/l/${id}`)).status, 200);
});

test('合言葉とログインの連続失敗を制限し、時間が経てば戻る', async () => {
  const admin = await login();
  const { id } = await createLink(admin, { conditions: [PASSPHRASE] });
  const visitor = client();
  const [item] = (await visitor('GET', `/api/l/${id}`)).body.conditions;
  const path = `/api/l/${id}/conditions/${item.id}/complete`;
  for (let i = 0; i < 10; i += 1) assert.equal((await visitor('POST', path, { answer: 'x' })).status, 400);
  assert.equal((await visitor('POST', path, { answer: PASSPHRASE.answer })).status, 429);

  for (let i = 0; i < 5; i += 1) assert.equal((await client()('POST', '/api/admin/login', { password: 'x' })).status, 401);
  assert.equal((await client()('POST', '/api/admin/login', { password: PASSWORD })).status, 429);
  time += 16 * 60 * 1000;
  assert.equal((await visitor('POST', path, { answer: PASSPHRASE.answer })).status, 200);
  await login();
});

test('未ログインと別サイトからの管理操作を拒否する', async () => {
  const guest = client();
  for (const [method, path] of [['GET', 'links'], ['POST', 'links'], ['PUT', 'links/abc'], ['PATCH', 'links/abc'], ['DELETE', 'links/abc'], ['POST', 'files?name=a']]) {
    assert.equal((await guest(method, `/api/admin/${path}`)).status, 401, `${method} ${path}`);
  }
  const admin = await login();
  assert.equal((await admin('POST', '/api/admin/links', linkInput(), { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  await admin('POST', '/api/admin/logout');
  assert.equal((await admin('GET', '/api/admin/links')).status, 401);
});

test('不正な入力を拒否する', async () => {
  const admin = await login();
  const invalid = [
    { title: ' ' }, { conditions: [] }, { conditions: [null] }, { url: 'javascript:alert(1)' }, { contentType: 'x' },
    { conditions: [{ ...LINK, url: 'javascript:alert(1)' }] }, { conditions: [{ ...LINK, waitSeconds: 1.5 }] },
    { conditions: [{ ...PASSPHRASE, answer: '' }] }, { conditions: [{ type: 'x', label: 'x' }] },
    { contentType: 'file', fileKey: '../app.db' }, { slug: 'a/b' },
  ];
  for (const extra of invalid) {
    assert.equal((await admin('POST', '/api/admin/links', linkInput(extra))).status, 400, JSON.stringify(extra));
  }
  await createLink(admin, { slug: 'my-link' });
  assert.equal((await admin('POST', '/api/admin/links', linkInput({ slug: 'my-link' }))).status, 409);
  assert.equal((await admin('GET', '/..%2fpackage.json')).status, 404);
});

test('IPv6は/64単位、IPv4はアドレス単位で制限する', () => {
  assert.equal(limitKey('2001:db8::1'), limitKey('2001:db8:0:0:ffff:1:2:3'));
  assert.notEqual(limitKey('2001:db8:0:1::1'), limitKey('2001:db8:0:2::1'));
  assert.equal(limitKey('::1'), '0:0:0:0');
  assert.equal(limitKey('::ffff:192.0.2.1'), '::ffff:192.0.2.1');
  assert.equal(limitKey('192.0.2.1'), '192.0.2.1');
});
