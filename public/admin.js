import { api, el, formatSize } from './common.js';

const $ = (id) => document.getElementById(id);
const form = $('editor-form');
const fields = form.elements;
const DEFAULT_CONDITIONS = {
  link: { type: 'link', label: '', url: '', waitSeconds: 10 },
  passphrase: { type: 'passphrase', label: '合言葉を入力する', answer: '' },
  check: { type: 'check', label: '利用規約に同意する' },
};
const TYPE_NAMES = { link: 'SNS登録・リンク', passphrase: '合言葉', check: '確認チェック' };

let maxUploadBytes = 0;
let editing = null;
let deleting = null;
let uploaded = null;
let isSaving = false;

const publicUrl = (link) => `${location.origin}/l/${link.id}`;
const notify = (message) => { $('notice').textContent = message; };

function showLogin() {
  $('editor').close();
  $('confirm').close();
  $('topbar').hidden = $('dashboard').hidden = true;
  $('login').hidden = false;
  $('login-form').elements.password.focus();
}

async function refresh() {
  try {
    const data = await api('GET', '/api/admin/links');
    maxUploadBytes = data.maxUploadBytes;
    $('links').replaceChildren(...data.links.map(linkItem));
    $('empty').hidden = data.links.length > 0;
    $('login').hidden = true;
    $('topbar').hidden = $('dashboard').hidden = false;
  } catch (error) {
    if (error.status === 401) showLogin();
    else {
      $('dashboard').hidden = false;
      notify(error.message);
    }
  }
}

async function run(action, message) {
  try {
    await action();
    await refresh();
    notify(message);
  } catch (error) {
    if (error.status === 401) showLogin();
    else notify(error.message);
  }
}

async function copy(link) {
  try {
    await navigator.clipboard.writeText(publicUrl(link));
    notify(`「${link.title}」のリンクをコピーしました。`);
  } catch {
    notify('コピーできませんでした。表示中のURLを選択してコピーしてください。');
  }
}

function linkItem(link) {
  const button = (text, onClick, className = 'button') => {
    const node = el('button', { type: 'button', className, textContent: text, ariaLabel: `${link.title}を${text}` });
    node.addEventListener('click', onClick);
    return node;
  };
  const content = link.contentType === 'file' ? `${link.fileName}(${formatSize(link.fileSize)})` : link.url;
  return el('li', { className: link.active ? 'link-card' : 'link-card stopped' },
    el('div', { className: 'link-main' },
      el('h2', { textContent: link.title }),
      el('a', { href: publicUrl(link), target: '_blank', rel: 'noopener', textContent: publicUrl(link) }),
      el('p', { className: 'hint', textContent: `中身: ${content}` })),
    el('p', { className: 'stats', textContent: `${link.active ? '配布中' : '停止中'} / 条件 ${link.conditions.length} / 表示 ${link.views} / 解除 ${link.unlocks}` }),
    el('div', { className: 'link-actions' },
      button('コピー', () => copy(link), 'button primary'),
      button('編集', () => openEditor(link)),
      button(link.active ? '停止' : '再開', () => run(
        () => api('PATCH', `/api/admin/links/${link.id}`, { active: !link.active }),
        `「${link.title}」を${link.active ? '停止' : '再開'}しました。`)),
      button('削除', () => {
        deleting = link;
        $('confirm-text').textContent = `「${link.title}」を削除しますか?配布リンクは使えなくなり、元に戻せません。`;
        $('confirm').showModal();
      }, 'button danger')));
}

function conditionRow(condition) {
  // nameを付けると form.elements で「配布するURL」欄などと衝突する
  const input = (key, text, props) => {
    const node = el('input', { required: true, ...props });
    node.dataset.key = key;
    return el('label', {}, text, node);
  };
  const label = input('label', '表示名', { maxLength: 100, value: condition.label });
  const row = el('li', {});
  row.dataset.type = condition.type;

  const move = (text, name, action) => {
    const node = el('button', { type: 'button', className: 'button quiet', textContent: text, ariaLabel: name, title: name });
    node.addEventListener('click', () => { action(); node.focus(); });
    return node;
  };
  row.append(
    el('div', { className: 'row-head' }, el('strong', { textContent: TYPE_NAMES[condition.type] }),
      move('↑', '上へ', () => row.previousElementSibling?.before(row)),
      move('↓', '下へ', () => row.nextElementSibling?.after(row)),
      move('×', 'この条件を外す', () => row.remove())),
    label);
  if (condition.type === 'link') {
    label.querySelector('input').placeholder = '例: YouTubeでチャンネル登録する';
    label.querySelector('input').setAttribute('list', 'label-suggestions');
    row.append(
      input('url', '開くURL', { type: 'url', maxLength: 2000, placeholder: 'https://', value: condition.url }),
      input('waitSeconds', '待ち秒数', { type: 'number', min: 0, max: 300, value: condition.waitSeconds }));
  }
  if (condition.type === 'passphrase') {
    row.append(input('answer', '正解の合言葉', { maxLength: 200, autocomplete: 'off', value: condition.answer }));
  }
  return row;
}

function readCondition(row) {
  const inputs = [...row.querySelectorAll('input')]
    .map(({ dataset, value }) => [dataset.key, dataset.key === 'waitSeconds' ? Number(value) : value]);
  return { type: row.dataset.type, ...Object.fromEntries(inputs) };
}

function syncContentType() {
  const isFile = fields.contentType.value === 'file';
  $('file-field').hidden = !isFile;
  $('url-field').hidden = isFile;
  fields.file.disabled = !isFile;
  fields.url.disabled = isFile;
  fields.file.required = isFile && !editing?.fileKey;
  $('file-label').textContent = editing?.fileKey
    ? `差し替えるファイル(現在: ${editing.fileName})`
    : `配布するファイル(最大 ${formatSize(maxUploadBytes)})`;
}

function openEditor(link = null) {
  editing = link;
  uploaded = null;
  form.reset();
  fields.title.value = link?.title ?? '';
  fields.description.value = link?.description ?? '';
  fields.contentType.value = link?.contentType ?? 'file';
  fields.url.value = link?.url ?? '';
  $('editor-title').textContent = link ? 'リンクを編集' : '新しいリンク';
  $('slug-field').hidden = Boolean(link);
  $('reset-note').hidden = !link;
  $('editor-conditions').replaceChildren(...(link?.conditions ?? [DEFAULT_CONDITIONS.link]).map(conditionRow));
  $('editor-error').textContent = '';
  syncContentType();
  $('editor').showModal();
}

function upload(file) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/admin/files?name=${encodeURIComponent(file.name)}`);
    xhr.responseType = 'json';
    xhr.upload.onprogress = (event) => { $('upload-progress').value = event.loaded / event.total; };
    xhr.onload = () => (xhr.status === 201
      ? resolve(xhr.response)
      : reject(Object.assign(new Error(xhr.response?.error ?? 'アップロードできませんでした。'), { status: xhr.status })));
    xhr.onerror = () => reject(new Error('アップロード中に通信が切れました。もう一度お試しください。'));
    xhr.send(file);
  });
}

async function resolveFileKey() {
  const [file] = fields.file.files;
  if (!file) return editing?.fileKey;
  if (file.size > maxUploadBytes) throw new Error(`ファイルは${formatSize(maxUploadBytes)}以内にしてください。`);
  // 保存だけ失敗したときに、同じファイルを送り直さない
  if (uploaded?.file !== file) {
    $('upload-progress').value = 0;
    $('upload-progress').hidden = false;
    uploaded = { file, key: (await upload(file)).fileKey };
  }
  return uploaded.key;
}

function setSaving(value) {
  isSaving = value;
  $('editor-save').disabled = $('editor-cancel').disabled = value;
  $('editor-save').textContent = value ? '保存しています…' : '保存';
  if (!value) $('upload-progress').hidden = true;
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (isSaving) return;
  $('editor-error').textContent = '';
  setSaving(true);
  try {
    const contentType = fields.contentType.value;
    const body = {
      title: fields.title.value,
      description: fields.description.value,
      contentType,
      ...(contentType === 'file' ? { fileKey: await resolveFileKey() } : { url: fields.url.value }),
      conditions: [...$('editor-conditions').children].map(readCondition),
    };
    if (editing) await api('PUT', `/api/admin/links/${editing.id}`, body);
    else await api('POST', '/api/admin/links', { ...body, slug: fields.slug.value });
    $('editor').close();
    await refresh();
    notify(`「${body.title}」を保存しました。`);
  } catch (error) {
    if (error.status === 401) $('editor-error').textContent = 'ログインの期限が切れました。別のタブでログインしてから、もう一度保存してください。';
    else $('editor-error').textContent = error.message;
  } finally {
    setSaving(false);
  }
});

form.addEventListener('change', (event) => { if (event.target.name === 'contentType') syncContentType(); });
form.querySelectorAll('[data-add]').forEach((button) => button.addEventListener('click', () => {
  const row = conditionRow(DEFAULT_CONDITIONS[button.dataset.add]);
  $('editor-conditions').append(row);
  row.querySelector('input').focus();
}));
$('editor').addEventListener('cancel', (event) => { if (isSaving) event.preventDefault(); });
$('editor-cancel').addEventListener('click', () => $('editor').close());
$('create').addEventListener('click', () => openEditor());

$('confirm-cancel').addEventListener('click', () => $('confirm').close());
$('confirm-delete').addEventListener('click', () => {
  $('confirm').close();
  run(() => api('DELETE', `/api/admin/links/${deleting.id}`), `「${deleting.title}」を削除しました。`);
});

$('login-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('login-error').textContent = '';
  try {
    await api('POST', '/api/admin/login', { password: event.target.elements.password.value });
    event.target.reset();
    await refresh();
  } catch (error) {
    $('login-error').textContent = error.message;
  }
});
$('logout').addEventListener('click', () => run(() => api('POST', '/api/admin/logout'), ''));

refresh();
