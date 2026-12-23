import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { createApp } from '../src/app.js';
import { sha256 } from '../src/codec.js';
import { loadConfig } from '../src/config.js';
import { openDatabase } from '../src/db.js';
import { limitKey } from '../src/limiter.js';

const SECRET_KEY = 'test-secret-key-0123456789-abcdefgh';
const LINK = { type: 'link', label: 'チャンネル登録', url: 'https://example.com/channel', waitSeconds: 10 };
const PASSPHRASE = { type: 'passphrase', label: '合言葉', answer: 'ひらけゴマ１' };
const CHECK = { type: 'check', label: '規約に同意' };
const SECRET_URL = 'https://example.com/secret';
const input = (extra = {}) => ({ title: '素材', description: '', url: SECRET_URL, conditions: [LINK, PASSPHRASE, CHECK], ...extra });

let time = Date.now();
beforeEach(() => { time += 2 * 60 * 60 * 1000; });

async function start(env = {}, db = null) {
  const server = createApp({ config: loadConfig({ SECRET_KEY, CLIENT_IP_HEADER: 'x-test-ip', ...env }), db, now: () => time });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    async call(method, path, body, headers = {}) {
      const res = await fetch(base + path, {
        method,
        headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
        body: body && JSON.stringify(body),
      });
      const text = await res.text();
      return { status: res.status, text, body: res.headers.get('content-type')?.startsWith('application/json') ? JSON.parse(text) : null };
    },
    async stop() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

const apiPath = ({ path }) => path.replace('/l/', '/api/links/');

async function create(app, extra) {
  const res = await app.call('POST', '/api/links', input(extra));
  assert.equal(res.status, 201, res.text);
  return res.body;
}

async function completeAll(app, api) {
  const post = async (action, body) => (await app.call('POST', `${api}/${action}`, body)).body.proof;
  const started = await post('start', { index: 0 });
  time += 10_000;
  return [
    await post('complete', { index: 0, proof: started }),
    await post('complete', { index: 1, answer: 'ひらけゴマ1' }),
    await post('complete', { index: 2, checked: true }),
  ];
}

let app;
before(async () => { app = await start(); });
after(() => app.stop());

test('全条件を達成した人だけが中身を受け取れる', async () => {
  const link = await create(app);
  const api = apiPath(link);
  assert.equal(link.managePath, undefined, 'DBなしでは管理リンクを出さない');
  const view = await app.call('GET', api);
  assert.ok(!view.text.includes(SECRET_URL) && !view.text.includes(PASSPHRASE.answer), '中身と合言葉は送らない');

  assert.equal((await app.call('POST', `${api}/complete`, { index: 0 })).status, 409, '開く前は達成できない');
  const started = (await app.call('POST', `${api}/start`, { index: 0 })).body;
  assert.equal(started.remainingMs, 10_000);
  time += 9_000;
  assert.equal((await app.call('POST', `${api}/complete`, { index: 0, proof: started.proof })).body.remainingMs, 1_000);
  assert.equal((await app.call('POST', `${api}/complete`, { index: 1, answer: 'ちがう' })).status, 400);
  assert.equal((await app.call('POST', `${api}/complete`, { index: 2 })).status, 400);
  assert.equal((await app.call('POST', `${api}/complete`, { index: 9, checked: true })).status, 409);

  const { code, version } = view.body;
  assert.ok(!sha256(code + JSON.stringify(input().conditions)).startsWith(version), '公開する値から合言葉を総当たりできない');
  assert.equal((await app.call('POST', `${api}/complete`, { index: 1, answer: PASSPHRASE.answer + ' '.repeat(300) })).status, 400, '長すぎる入力は処理しない');

  const proofs = await completeAll(app, api);
  assert.equal((await app.call('POST', `${api}/complete`, { index: 0, proof: proofs[0] })).status, 409, '証明の期限は延長できない');
  for (const bad of [undefined, [], proofs.slice(0, 2), [proofs[2], proofs[2], proofs[2]], [started.proof, proofs[1], proofs[2]], ['x', 'a.b', null]]) {
    assert.equal((await app.call('POST', `${api}/unlock`, { proofs: bad })).status, 403, JSON.stringify(bad));
  }
  assert.equal((await app.call('POST', `${api}/unlock`, { proofs })).body.url, SECRET_URL);
  time += 31 * 24 * 60 * 60 * 1000;
  assert.equal((await app.call('POST', `${api}/unlock`, { proofs })).status, 403, '証明の期限切れ');
});

test('証明は別のリンクに使い回せない', async () => {
  const proofs = await completeAll(app, apiPath(await create(app)));
  assert.equal((await app.call('POST', `${apiPath(await create(app))}/unlock`, { proofs })).status, 403);
});

test('DBなしのリンクと達成状況は、再起動後も同じ鍵なら使え、違う鍵では使えない', async () => {
  const api = apiPath(await create(app));
  const proofs = await completeAll(app, api);
  const restarted = await start();
  assert.equal((await restarted.call('POST', `${api}/unlock`, { proofs })).body.url, SECRET_URL);
  await restarted.stop();
  const other = await start({ SECRET_KEY: SECRET_KEY.toUpperCase() });
  assert.equal((await other.call('GET', api)).status, 404);
  await other.stop();
});

test('改ざんしたリンクは開けない', async () => {
  const api = apiPath(await create(app));
  const at = api.length - 10;
  const tampered = api.slice(0, at) + (api[at] === 'A' ? 'B' : 'A') + api.slice(at + 1);
  assert.equal((await app.call('GET', tampered)).status, 404);
  for (const ref of ['1.', '1.AAAA', 'abc', '..']) assert.equal((await app.call('GET', `/api/links/${ref}`)).status, 404, ref);
});

test('運営者はリンク番号とドメインで停止でき、URLの表記を変えても回避できない', async () => {
  const link = await create(app);
  const { code } = (await app.call('GET', apiPath(link))).body;
  const token = link.path.slice('/l/'.length);
  const byLink = await start({ BLOCKED_LINKS: `x, ${code.toUpperCase()}` });
  assert.equal((await byLink.call('GET', `/api/links/${token}`)).status, 404);
  assert.equal((await app.call('GET', `/api/links/${token}.`)).status, 200, '末尾に . を足しても同じリンクとして開く');
  assert.equal((await byLink.call('GET', `/api/links/${token}.`)).status, 404);
  await byLink.stop();

  const byHost = await start({ BLOCKED_HOSTS: 'example.com' });
  assert.equal((await byHost.call('GET', `/api/links/${token}`)).status, 404);
  for (const url of ['https://sub.example.com/', 'https://example.com./', 'https://EXAMPLE.com:8443/', 'https://ex%61mple.com/']) {
    assert.equal((await byHost.call('POST', '/api/links', input({ url, conditions: [CHECK] }))).status, 400, url);
  }
  assert.equal((await byHost.call('POST', '/api/links', input({ url: 'https://notexample.com/', conditions: [CHECK] }))).status, 201);
  await byHost.stop();
  const byIdn = await start({ BLOCKED_HOSTS: '例え.jp' });
  assert.equal((await byIdn.call('POST', '/api/links', input({ url: 'https://例え.jp/' }))).status, 400);
  await byIdn.stop();
});

test('作成と合言葉の回数を接続元ごとに制限する', async () => {
  const api = apiPath(await create(app));
  const from = (ip) => ({ 'x-test-ip': ip });
  const guess = (answer, ip) => app.call('POST', `${api}/complete`, { index: 1, answer }, from(ip));
  for (let i = 0; i < 10; i += 1) assert.equal((await guess('x', '192.0.2.1')).status, 400);
  assert.equal((await guess(PASSPHRASE.answer, '192.0.2.1')).status, 429);
  assert.equal((await guess(PASSPHRASE.answer, '192.0.2.2')).status, 200);

  for (let i = 0; i < 20; i += 1) assert.equal((await app.call('POST', '/api/links', input(), from('192.0.2.3'))).status, 201);
  assert.equal((await app.call('POST', '/api/links', input(), from('spoofed, 192.0.2.3'))).status, 429);
});

test('不正な入力を拒否する', async () => {
  const invalid = [
    { title: ' ' }, { conditions: [] }, { conditions: [null] }, { conditions: Array(11).fill(CHECK) },
    { url: 'javascript:alert(1)' }, { url: 'https://google.com@evil.example/' }, { url: `https://example.com/${'あ'.repeat(1000)}` },
    { conditions: [{ ...LINK, url: 'javascript:alert(1)' }] }, { conditions: [{ ...LINK, waitSeconds: 1.5 }] },
    { conditions: [{ ...PASSPHRASE, answer: '' }] }, { conditions: [{ type: 'x', label: 'x' }] },
  ];
  for (const extra of invalid) assert.equal((await app.call('POST', '/api/links', input(extra))).status, 400, JSON.stringify(extra));
  assert.equal((await app.call('GET', '/..%2fpackage.json')).status, 404);
  assert.equal((await app.call('GET', '/api/manage/abc')).status, 404, 'DBなしの管理APIは404');
  assert.equal((await app.call('GET', '/healthz')).text, 'ok');
});

test('設定の間違いは起動時にわかる', () => {
  assert.throws(() => loadConfig({}), /SECRET_KEY/);
  assert.throws(() => loadConfig({ SECRET_KEY, PORT: 'x' }), /PORT/);
  assert.throws(() => loadConfig({ SECRET_KEY, CONTACT_URL: 'javascript:alert(1)' }), /CONTACT_URL/);
  for (const host of ['https://example.com', 'exa*mple.com', '*']) {
    assert.throws(() => loadConfig({ SECRET_KEY, BLOCKED_HOSTS: host }), /BLOCKED_HOSTS/, host);
  }
  assert.deepEqual(loadConfig({ SECRET_KEY, BLOCKED_HOSTS: '*.a.example, .b.example, c.example.' }).blockedHosts, ['a.example', 'b.example', 'c.example']);
});

test('対応していないDBのURLは起動時にわかる', async () => {
  await assert.rejects(openDatabase('mysql://localhost/db'), /DATABASE_URL/);
});

test('IPv6は/64単位、IPv4はアドレス単位で制限する', () => {
  assert.equal(limitKey('2001:db8::1'), limitKey('2001:db8:0:0:ffff:1:2:3'));
  assert.notEqual(limitKey('2001:db8:0:1::1'), limitKey('2001:db8:0:2::1'));
  assert.equal(limitKey('::ffff:192.0.2.1'), '::ffff:192.0.2.1');
});

test('DBありでは短いリンクになり、管理リンクから編集・停止・削除できる', { skip: !process.env.TEST_DATABASE_URL && 'TEST_DATABASE_URL が未設定' }, async () => {
  const db = await openDatabase(process.env.TEST_DATABASE_URL);
  const dbApp = await start({}, db);
  try {
    const link = await create(dbApp);
    const api = apiPath(link);
    const [, id, key] = /^\/manage\/([\w-]+)#(.+)$/.exec(link.managePath);
    const manage = (method, body, token = key) => dbApp.call(method, `/api/manage/${id}`, body, { Authorization: `Bearer ${token}` });

    for (const method of ['GET', 'DELETE']) assert.equal((await manage(method, undefined, 'wrong')).status, 404);
    assert.equal((await manage('PUT', input(), '')).status, 404);
    const proofs = await completeAll(dbApp, api);
    await dbApp.call('GET', api);
    assert.equal((await dbApp.call('POST', `${api}/unlock`, { proofs })).body.url, SECRET_URL);
    const saved = (await manage('GET')).body;
    assert.deepEqual([saved.views, saved.unlocks, saved.active, saved.url], [1, 1, true, SECRET_URL]);

    await manage('PUT', input({ title: '改題' }));
    assert.equal((await dbApp.call('POST', `${api}/unlock`, { proofs })).status, 200, '条件が同じなら達成は有効');
    await manage('PUT', input({ conditions: [CHECK, PASSPHRASE, CHECK] }));
    assert.equal((await dbApp.call('POST', `${api}/unlock`, { proofs })).status, 403, '条件が変われば無効');
    await manage('PATCH', { active: false });
    assert.equal((await dbApp.call('GET', api)).status, 404);
    await manage('PATCH', { active: true });
    assert.equal((await dbApp.call('GET', api)).status, 200);

    const sealed = apiPath(await create(app));
    assert.equal((await dbApp.call('GET', sealed)).status, 200, 'DBなしで作ったリンクも開ける');
    assert.equal((await manage('DELETE')).status, 200);
    assert.equal((await dbApp.call('GET', api)).status, 404);
  } finally {
    await dbApp.stop();
    await db.close();
  }
});
