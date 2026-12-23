import { el } from './common.js';

const DEFAULTS = {
  link: { label: '', url: '', waitSeconds: 10 },
  passphrase: { label: '合言葉を入力する', answer: '' },
  check: { label: '利用規約に同意する' },
};
const TYPE_NAMES = { link: 'SNS登録・リンク', passphrase: '合言葉', check: '確認チェック' };

export function conditionRow(condition) {
  const { type } = condition;
  const values = { ...DEFAULTS[type], ...condition };
  // nameを付けると form.elements で「配布するURL」欄などと衝突する
  const input = (key, text, props) => {
    const node = el('input', { required: true, value: values[key], ...props });
    node.dataset.key = key;
    return el('label', {}, text, node);
  };
  const row = el('li', {});
  row.dataset.type = type;

  const tool = (text, name, action) => {
    const node = el('button', { type: 'button', className: 'button quiet', textContent: text, ariaLabel: name, title: name });
    node.addEventListener('click', () => { action(); node.focus(); });
    return node;
  };
  const label = input('label', '表示名', { maxLength: 100 });
  row.append(
    el('div', { className: 'row-head' }, el('strong', { textContent: TYPE_NAMES[type] }),
      tool('↑', '上へ', () => row.previousElementSibling?.before(row)),
      tool('↓', '下へ', () => row.nextElementSibling?.after(row)),
      tool('×', 'この条件を外す', () => row.remove())),
    label);
  if (type === 'link') {
    label.querySelector('input').placeholder = '例: YouTubeでチャンネル登録する';
    label.querySelector('input').setAttribute('list', 'label-suggestions');
    row.append(
      input('url', '開くURL', { type: 'url', maxLength: 2000, placeholder: 'https://' }),
      input('waitSeconds', '待ち秒数', { type: 'number', min: 0, max: 300 }));
  }
  if (type === 'passphrase') row.append(input('answer', '正解の合言葉', { maxLength: 200, autocomplete: 'off' }));
  return row;
}

export function readCondition(row) {
  const inputs = [...row.querySelectorAll('input')]
    .map(({ dataset, value }) => [dataset.key, dataset.key === 'waitSeconds' ? Number(value) : value]);
  return { type: row.dataset.type, ...Object.fromEntries(inputs) };
}
