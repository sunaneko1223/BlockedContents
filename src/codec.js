import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { deflateRawSync, inflateRawSync } from 'node:zlib';

const VERSION = '1.';
const IV_BYTES = 12;
const TAG_BYTES = 16;

export const sha256 = (value) => createHash('sha256').update(value).digest('hex');

export function createCodec(secretKey) {
  const derive = (purpose) => Buffer.from(hkdfSync('sha256', secretKey, 'blocked-contents', purpose, 32));
  const encryptionKey = derive('link');
  const signingKey = derive('proof');
  const mac = (text) => createHmac('sha256', signingKey).update(text).digest();

  return {
    // リンクの設定を暗号化し、URLに入れられる文字列にする
    seal(value) {
      const iv = randomBytes(IV_BYTES);
      const cipher = createCipheriv('aes-256-gcm', encryptionKey, iv);
      const body = Buffer.concat([cipher.update(deflateRawSync(JSON.stringify(value))), cipher.final()]);
      return VERSION + Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
    },

    open(token) {
      if (!token.startsWith(VERSION)) return null;
      const bytes = Buffer.from(token.slice(VERSION.length), 'base64url');
      if (bytes.length <= IV_BYTES + TAG_BYTES) return null;
      try {
        const decipher = createDecipheriv('aes-256-gcm', encryptionKey, bytes.subarray(0, IV_BYTES), { authTagLength: TAG_BYTES });
        decipher.setAuthTag(bytes.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
        const body = Buffer.concat([decipher.update(bytes.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]);
        // 同じ中身を指す別表記のURLでも同じ番号になるよう、復元後のバイト列から作る
        return { code: sha256(bytes).slice(0, 16), data: JSON.parse(inflateRawSync(body).toString('utf8')) };
      } catch {
        return null;
      }
    },

    // 合言葉を含む内容から作るので、鍵なしのハッシュだと手元で総当たりされる
    fingerprint: (text) => mac(`version:${text}`).toString('base64url').slice(0, 32),

    sign(payload) {
      const text = Buffer.from(JSON.stringify(payload)).toString('base64url');
      return `${text}.${mac(text).toString('base64url')}`;
    },

    verify(token) {
      if (typeof token !== 'string') return null;
      const [text, signature = ''] = token.split('.');
      const actual = Buffer.from(signature, 'base64url');
      const expected = mac(text);
      if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
      return JSON.parse(Buffer.from(text, 'base64url').toString('utf8'));
    },
  };
}
