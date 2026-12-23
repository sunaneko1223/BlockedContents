import { api, el, load, save } from './common.js';
import { conditionRow, readCondition } from './conditions.js';

const HISTORY_KEY = 'created-links';
const HISTORY_MAX = 50;
const $ = (id) => document.getElementById(id);
const form = $('form');
const fields = form.elements;

const manageId = /^\/manage\/([\w-]+)$/.exec(location.pathname)?.[1];
const manageKey = location.hash.slice(1);
const manage = (method, body) => api(method, `/api/manage/${manageId}`, body, { Authorization: `Bearer ${manageKey}` });

const notify = (message) => { $('notice').textContent = message; };
const showConditions = (conditions) => $('conditions').replaceChildren(...conditions.map(conditionRow));

function renderHistory() {
  const items = load(HISTORY_KEY, []);
  $('history').hidden = items.length === 0;
  $('history-list').replaceChildren(...items.map(({ title, path, managePath }) => {
    const remove = el('button', { type: 'button', className: 'button', textContent: '一覧から外す', ariaLabel: `${title}を一覧から外す` });
    remove.addEventListener('click', () => {
      save(HISTORY_KEY, load(HISTORY_KEY, []).filter((item) => item.path !== path));
      renderHistory();
      notify('一覧から外しました。配布リンクは引き続き使えます。');
    });
    return el('li', { className: 'link-card' },
      el('h3', { textContent: title }),
      el('div', { className: 'link-actions' },
        el('a', { className: 'button', href: path, target: '_blank', rel: 'noopener', textContent: '開く' }),
        // 管理リンクはここにしか残っていないことがあるため、一覧から外せるのは管理リンクがないものだけ
        managePath ? el('a', { className: 'button', href: managePath, textContent: '編集・停止' }) : remove));
  }));
}

function showCreated(title, { path, managePath }) {
  $('share-url').value = location.origin + path;
  $('share-open').href = path;
  $('manage-url').value = managePath ? location.origin + managePath : '';
  $('manage-result').hidden = !managePath;
  $('permanent-note').hidden = Boolean(managePath);
  $('created').hidden = false;
  $('created').scrollIntoView({ block: 'center' });
  $('created').focus({ preventScroll: true });
  save(HISTORY_KEY, [{ title, path, managePath }, ...load(HISTORY_KEY, [])].slice(0, HISTORY_MAX));
  renderHistory();
}

async function showManaged() {
  const link = await manage('GET');
  fields.title.value = link.title;
  fields.description.value = link.description;
  fields.url.value = link.url;
  showConditions(link.conditions);
  showStatus(link);
  $('managed-url').value = `${location.origin}/l/${manageId}`;
  $('manage-tools').hidden = form.hidden = false;
}

function showStatus({ active, views, unlocks }) {
  $('stats').textContent = `${active ? '配布中' : '停止中'} / 表示 ${views}回 / 解除 ${unlocks}回`;
  $('toggle').textContent = active ? '停止' : '再開';
  $('toggle').dataset.active = active;
}

async function submit() {
  const body = {
    title: fields.title.value,
    description: fields.description.value,
    url: fields.url.value,
    conditions: [...$('conditions').children].map(readCondition),
  };
  if (manageId) {
    await manage('PUT', body);
    notify('保存しました。');
    $('notice').scrollIntoView({ block: 'center' });
    return;
  }
  showCreated(body.title, await api('POST', '/api/links', body));
  form.reset();
  showConditions([{ type: 'link' }]);
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  $('error').textContent = '';
  $('submit').disabled = true;
  try {
    await submit();
  } catch (error) {
    $('error').textContent = error.message;
  }
  $('submit').disabled = false;
});

form.querySelectorAll('[data-add]').forEach((button) => button.addEventListener('click', () => {
  const row = conditionRow({ type: button.dataset.add });
  $('conditions').append(row);
  row.querySelector('input').focus();
}));

document.querySelectorAll('[data-copy]').forEach((button) => button.addEventListener('click', async () => {
  const input = $(button.dataset.copy);
  input.select();
  try {
    await navigator.clipboard.writeText(input.value);
    notify('コピーしました。');
    const text = button.textContent;
    if (text !== 'コピーしました') {
      button.textContent = 'コピーしました';
      setTimeout(() => { button.textContent = text; }, 1500);
    }
  } catch {
    notify('コピーできませんでした。選択されたURLを手動でコピーしてください。');
  }
}));

$('toggle').addEventListener('click', async () => {
  try {
    await manage('PATCH', { active: $('toggle').dataset.active !== 'true' });
    const link = await manage('GET');
    showStatus(link);
    notify(link.active ? '配布を再開しました。' : '配布を停止しました。');
  } catch (error) {
    notify(error.message);
  }
});

$('delete').addEventListener('click', () => $('confirm').showModal());
$('confirm-cancel').addEventListener('click', () => $('confirm').close());
$('confirm-delete').addEventListener('click', async () => {
  $('confirm').close();
  try {
    await manage('DELETE');
    save(HISTORY_KEY, load(HISTORY_KEY, []).filter((item) => item.path !== `/l/${manageId}`));
    $('manage-tools').hidden = form.hidden = true;
    notify('削除しました。');
  } catch (error) {
    notify(error.message);
  }
});

window.addEventListener('hashchange', () => location.reload());

if (manageId) {
  $('heading').textContent = 'リンクを管理する';
  $('lead').textContent = 'このページのURLを知っている人は、誰でも編集できます。他の人には教えないでください。';
  $('submit').textContent = '保存';
  $('reset-note').hidden = false;
  form.hidden = true;
  showManaged().catch((error) => notify(error.message));
} else {
  showConditions([{ type: 'link' }]);
  renderHistory();
}

try {
  const config = await api('GET', '/api/config');
  $('site-name').textContent = config.siteName;
  document.title = manageId ? `リンクの管理 - ${config.siteName}` : config.siteName;
  $('contact').hidden = !config.contactUrl;
  if (config.contactUrl) $('contact').href = config.contactUrl;
} catch (error) {
  notify(error.message);
}
