import { api, el, formatSize } from './common.js';

const base = `/api/l/${location.pathname.split('/')[2]}`;
const $ = (id) => document.getElementById(id);
const doneIds = new Set();
let total = 0;

const showError = (message = '') => { $('error').textContent = message; };

function updateProgress() {
  const left = total - doneIds.size;
  $('progress-text').textContent = left ? `${total}個中${doneIds.size}個クリア` : 'すべてクリアしました';
  $('progress-bar').replaceChildren(...Array.from({ length: total }, (_, i) => el('span', { className: i < doneIds.size ? 'on' : '' })));
  $('unlock').disabled = left > 0;
}

function markDone(condition, item, moveFocus) {
  doneIds.add(condition.id);
  const status = el('span', { className: 'done-label', tabIndex: -1, textContent: 'クリア' });
  item.classList.add('done');
  item.querySelector('.action').replaceChildren(status);
  if (moveFocus) status.focus();
  updateProgress();
}

async function complete(condition, item, body, moveFocus) {
  await api('POST', `${base}/conditions/${condition.id}/complete`, body);
  showError();
  markDone(condition, item, moveFocus);
}

function linkAction(condition, item) {
  const button = el('a', { className: 'button', href: condition.url, target: '_blank', rel: 'noopener noreferrer', textContent: '開く' });
  const note = el('span', { className: 'wait' });
  let timer;

  function countDown(remainingMs) {
    clearInterval(timer);
    const deadline = Date.now() + remainingMs;
    const tick = async () => {
      const left = Math.ceil((deadline - Date.now()) / 1000);
      note.textContent = left > 0 ? `確認中 あと${left}秒` : '確認中';
      if (left > 0) return;
      clearInterval(timer);
      try {
        await complete(condition, item, {});
      } catch (error) {
        if (error.data?.remainingMs) countDown(error.data.remainingMs);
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
      const { remainingMs } = await api('POST', `${base}/conditions/${condition.id}/start`);
      if (!doneIds.has(condition.id)) countDown(remainingMs);
    } catch (error) {
      showError(error.message);
    }
  });
  if (condition.remainingMs !== null) queueMicrotask(() => countDown(condition.remainingMs));
  return [note, button];
}

function passphraseAction(condition, item) {
  const input = el('input', { type: 'text', required: true, maxLength: 200, autocomplete: 'off', ariaLabel: condition.label });
  const form = el('form', { className: 'answer' }, input, el('button', { className: 'button', textContent: '確認' }));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
      await complete(condition, item, { answer: input.value }, true);
    } catch (error) {
      showError(error.message);
      input.select();
    }
  });
  return [form];
}

function checkAction(condition, item) {
  const input = el('input', { type: 'checkbox', id: condition.id });
  input.addEventListener('change', async () => {
    if (!input.checked) return;
    try {
      await complete(condition, item, { checked: true }, true);
    } catch (error) {
      input.checked = false;
      showError(error.message);
    }
  });
  return [input];
}

const ACTIONS = { link: linkAction, passphrase: passphraseAction, check: checkAction };

function conditionItem(condition) {
  const action = el('div', { className: 'action' });
  const label = condition.type === 'check'
    ? el('label', { className: 'label', htmlFor: condition.id, textContent: condition.label })
    : el('span', { className: 'label', textContent: condition.label });
  const item = el('li', { className: condition.type }, label, action);
  if (condition.done) markDone(condition, item);
  else action.append(...ACTIONS[condition.type](condition, item));
  return item;
}

$('unlock').addEventListener('click', async () => {
  $('unlock').disabled = true;
  try {
    const content = await api('POST', `${base}/unlock`);
    const link = $('result-link');
    link.href = content.url;
    if (content.type === 'file') {
      link.textContent = 'ダウンロード';
      $('result-note').textContent = `${content.name}(${formatSize(content.size)})。1時間以内にダウンロードしてください。`;
    } else {
      Object.assign(link, { textContent: 'コンテンツを開く', target: '_blank', rel: 'noopener noreferrer' });
      $('result-note').textContent = content.url;
    }
    showError();
    $('unlock').hidden = true;
    $('result').hidden = false;
    $('result').focus();
  } catch (error) {
    $('unlock').disabled = false;
    showError(error.message);
  }
});

try {
  const data = await api('GET', base);
  document.title = data.title;
  $('title').textContent = data.title;
  $('description').textContent = data.description;
  total = data.conditions.length;
  $('conditions').append(...data.conditions.map(conditionItem));
  updateProgress();
  $('content').hidden = false;
} catch (error) {
  showError(error.message);
}
$('loading').hidden = true;
