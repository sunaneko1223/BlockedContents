import { HttpError } from './http.js';

const MAX_CONDITIONS = 10;
const MAX_WAIT_SECONDS = 300;
const MAX_URL_LENGTH = 2000;
export const MAX_ANSWER_LENGTH = 200;

function text(value, name, max, { required = true } = {}) {
  const result = typeof value === 'string' ? value.trim() : '';
  if (required && !result) throw new HttpError(400, `${name}を入力してください。`);
  if (result.length > max) throw new HttpError(400, `${name}は${max}文字以内にしてください。`);
  return result;
}

function httpUrl(value, name) {
  const url = URL.parse(text(value, name, MAX_URL_LENGTH));
  if (!url || !['http:', 'https:'].includes(url.protocol)) {
    throw new HttpError(400, `${name}は http:// または https:// で始まるURLにしてください。`);
  }
  // https://有名サイト@偽サイト のような、移動先を誤認させるURLを防ぐ
  if (url.username || url.password) throw new HttpError(400, `${name}にユーザー名やパスワードを含めないでください。`);
  // 日本語などは変換後に長くなる
  if (url.href.length > MAX_URL_LENGTH) throw new HttpError(400, `${name}が長すぎます。短いURLにしてください。`);
  return url.href;
}

function condition(input, index) {
  const at = `条件${index + 1}の`;
  const label = text(input?.label, `${at}表示名`, 100);
  switch (input.type) {
    case 'link': {
      const { waitSeconds } = input;
      if (!Number.isInteger(waitSeconds) || waitSeconds < 0 || waitSeconds > MAX_WAIT_SECONDS) {
        throw new HttpError(400, `${at}待ち秒数は0〜${MAX_WAIT_SECONDS}の整数にしてください。`);
      }
      return { type: 'link', label, url: httpUrl(input.url, `${at}URL`), waitSeconds };
    }
    case 'passphrase':
      return { type: 'passphrase', label, answer: text(input.answer, `${at}合言葉`, MAX_ANSWER_LENGTH) };
    case 'check':
      return { type: 'check', label };
    default:
      throw new HttpError(400, `${at}種類が正しくありません。`);
  }
}

export function parseLink(body) {
  const { conditions } = body;
  if (!Array.isArray(conditions) || conditions.length < 1 || conditions.length > MAX_CONDITIONS) {
    throw new HttpError(400, `条件は1〜${MAX_CONDITIONS}個にしてください。`);
  }
  return {
    title: text(body.title, 'タイトル', 100),
    description: text(body.description, '説明', 500, { required: false }),
    url: httpUrl(body.url, '配布するURL'),
    conditions: conditions.map(condition),
  };
}

export const normalizeAnswer = (value) => value.normalize('NFKC').trim();
