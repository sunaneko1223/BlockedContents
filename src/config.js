const MIN_SECRET_LENGTH = 32;

const list = (value = '') => value.split(',').map((item) => item.trim().toLowerCase()).filter(Boolean);

// 日本語ドメインなども、URLと同じ表記にそろえて比較する
function parseHost(value) {
  // サブドメインは常に対象なので、*.example.com や .example.com は example.com と同じ意味になる
  const host = value.replace(/^(\*?\.)/, '');
  const url = URL.parse(`http://${host}`);
  if (!url || /[/:@?#*]/.test(host)) throw new Error(`BLOCKED_HOSTS の「${value}」はドメイン名だけにしてください。`);
  return url.hostname.replace(/\.+$/, '');
}

export function loadConfig(env) {
  const secretKey = env.SECRET_KEY ?? '';
  if (secretKey.length < MIN_SECRET_LENGTH) {
    throw new Error(`SECRET_KEY を${MIN_SECRET_LENGTH}文字以上のランダムな文字列で設定してください。作り方は README.md にあります。`);
  }
  const port = Number(env.PORT || 3000);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('PORT の値が正しくありません。');

  const contactUrl = env.CONTACT_URL || null;
  if (contactUrl && !['http:', 'https:', 'mailto:'].includes(URL.parse(contactUrl)?.protocol)) {
    throw new Error('CONTACT_URL は https:// または mailto: で始めてください。');
  }
  return {
    secretKey,
    port,
    host: env.HOST || '0.0.0.0',
    databaseUrl: env.DATABASE_URL || null,
    siteName: env.SITE_NAME || 'BlockedContents',
    contactUrl,
    clientIpHeader: env.CLIENT_IP_HEADER?.toLowerCase() || null,
    blockedLinks: list(env.BLOCKED_LINKS),
    blockedHosts: list(env.BLOCKED_HOSTS).map(parseHost),
  };
}
