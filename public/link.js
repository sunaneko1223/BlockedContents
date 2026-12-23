import { api, el, load, save } from './common.js';

const base = `/api/links/${location.pathname.split('/')[2]}`;
const $ = (id) => document.getElementById(id);
const doneIndexes = new Set();
let total = 0;
let storageKey = '';
// 条件の番号ごとに { proof, done, readyAt } を持つ。証明の中身はサーバーの署名で守られている
let progress = {};

const showError = (message = '') => { $('error').textContent = message; };

function remember(index, state) {
  progress = { ...progress, [index]: state };
  save(storageKey, progress);
}

function updateProgress() {
  const left = total - doneIndexes.size;
  $('progress-text').textContent = left ? `${total}個中${doneIndexes.size}個クリア` : 'すべてクリアしました';
  $('progress-bar').replaceChildren(...Array.from({ length: total }, (_, i) => el('span', { className: i < doneIndexes.size ? 'on' : '' })));
  $('unlock').disabled = left > 0;
}

function markDone(index, item, moveFocus) {
  doneIndexes.add(index);
  const status = el('span', { className: 'done-label', tabIndex: -1, textContent: 'クリア' });
  item.classList.add('done');
  item.querySelector('.action').replaceChildren(status);
  if (moveFocus) status.focus();
  updateProgress();
}

async function complete(index, item, body, moveFocus) {
  const { proof } = await api('POST', `${base}/complete`, { index, ...body });
  remember(index, { proof, done: true });
  showError();
  markDone(index, item, moveFocus);
}

function linkAction(condition, index, item) {
  const button = el('a', { className: 'button', href: condition.url, target: '_blank', rel: 'noopener noreferrer', textContent: '開く' });
  const note = el('span', { className: 'wait' });
  let timer;

  function countDown(readyAt) {
    clearInterval(timer);
    const tick = async () => {
      const left = Math.ceil((readyAt - Date.now()) / 1000);
      note.textContent = left > 0 ? `確認中 あと${left}秒` : '確認中';
      if (left > 0) return;
      clearInterval(timer);
      try {
        await complete(index, item, { proof: progress[index].proof });
      } catch (error) {
        if (error.data?.remainingMs) countDown(Date.now() + error.data.remainingMs);
        else {
          note.textContent = 'もう一度開いてください';
          showError(error.message);
        }
      }
    };
    timer = setInterval(tick, 250);
    tick();
  }

  button.addEventListener('click', async () => {
    try {
      const { proof, remainingMs } = await api('POST', `${base}/start`, { index });
      if (doneIndexes.has(index)) return;
      const readyAt = Date.now() + remainingMs;
      remember(index, { proof, readyAt });
      countDown(readyAt);
    } catch (error) {
      showError(error.message);
    }
  });
  if (progress[index]?.readyAt) queueMicrotask(() => countDown(progress[index].readyAt));
  return [note, button];
}

function passphraseAction(condition, index, item) {
  const input = el('input', { type: 'text', required: true, maxLength: 200, autocomplete: 'off', ariaLabel: condition.label });
  const form = el('form', { className: 'answer' }, input, el('button', { className: 'button', textContent: '確認' }));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
      await complete(index, item, { answer: input.value }, true);
    } catch (error) {
      showError(error.message);
      input.select();
    }
  });
  return [form];
}

function checkAction(condition, index, item) {
  const input = el('input', { type: 'checkbox', id: `check-${index}` });
  input.addEventListener('change', async () => {
    if (!input.checked) return;
    try {
      await complete(index, item, { checked: true }, true);
    } catch (error) {
      input.checked = false;
      showError(error.message);
    }
  });
  return [input];
}

const ACTIONS = { link: linkAction, passphrase: passphraseAction, check: checkAction };

function conditionItem(condition, index) {
  const action = el('div', { className: 'action' });
  const label = condition.type === 'check'
    ? el('label', { className: 'label', htmlFor: `check-${index}`, textContent: condition.label })
    : el('span', { className: 'label', textContent: condition.label });
  if (condition.type === 'link') label.append(el('small', { textContent: new URL(condition.url).host }));
  const item = el('li', { className: condition.type }, label, action);
  if (progress[index]?.done) markDone(index, item);
  else action.append(...ACTIONS[condition.type](condition, index, item));
  return item;
}

$('unlock').addEventListener('click', async () => {
  $('unlock').disabled = true;
  try {
    const { url } = await api('POST', `${base}/unlock`, { proofs: Array.from({ length: total }, (_, i) => progress[i]?.proof) });
    $('result-link').href = url;
    $('result-host').textContent = new URL(url).host;
    showError();
    $('unlock').hidden = true;
    $('result').hidden = false;
    $('result').focus();
  } catch (error) {
    if (error.status === 403) save(storageKey, {});
    else $('unlock').disabled = false;
    showError(error.message);
  }
});

try {
  const data = await api('GET', base);
  storageKey = `progress-${data.version}`;
  progress = load(storageKey, {});
  total = data.conditions.length;
  document.title = data.title;
  $('title').textContent = data.title;
  $('description').textContent = data.description;
  $('site-name').textContent = data.siteName;
  $('code').textContent = data.code;
  if (data.contactUrl) Object.assign($('contact'), { href: data.contactUrl, hidden: false });
  $('conditions').append(...data.conditions.map(conditionItem));
  updateProgress();
  $('content').hidden = $('footer').hidden = false;
} catch (error) {
  showError(error.message);
}
$('loading').hidden = true;
