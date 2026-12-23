import { HttpError } from './http.js';

const SLUG = /^[A-Za-z0-9_-]{3,64}$/;
const MAX_CONDITIONS = 20;
const MAX_WAIT_SECONDS = 300;

function text(value, name, max, { required = true } = {}) {
  const result = typeof value === 'string' ? value.trim() : '';
  if (required && !result) throw new HttpError(400, `${name}を入力してください。`);
  if (result.length > max) throw new HttpError(400, `${name}は${max}文字以内にしてください。`);
  return result;
}

function httpUrl(value, name) {
  const url = URL.parse(text(value, name, 2000));
  if (!url || !['http:', 'https:'].includes(url.protocol)) {
    throw new HttpError(400, `${name}は http:// または https:// で始まるURLにしてください。`);
  }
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
      return { type: 'passphrase', label, answer: text(input.answer, `${at}合言葉`, 200) };
    case 'check':
      return { type: 'check', label };
    default:
      throw new HttpError(400, `${at}種類が正しくありません。`);
  }
}

export function parseSlug(value) {
  if (value === undefined || value === '') return null;
  if (typeof value !== 'string' || !SLUG.test(value)) {
    throw new HttpError(400, 'リンクの文字列は半角英数字と - _ で3〜64文字にしてください。');
  }
  return value;
}

export function parseLink(body) {
  const { conditions } = body;
  if (!Array.isArray(conditions) || conditions.length < 1 || conditions.length > MAX_CONDITIONS) {
    throw new HttpError(400, `条件は1〜${MAX_CONDITIONS}個にしてください。`);
  }
  if (!['file', 'url'].includes(body.contentType)) throw new HttpError(400, '配布する中身を選んでください。');
  const isFile = body.contentType === 'file';
  return {
    title: text(body.title, 'タイトル', 100),
    description: text(body.description, '説明', 1000, { required: false }),
    url: isFile ? null : httpUrl(body.url, '配布するURL'),
    fileKey: isFile ? text(body.fileKey, '配布するファイル', 100) : null,
    conditions: conditions.map(condition),
  };
}

export const normalizeAnswer = (value) => value.normalize('NFKC').trim();
