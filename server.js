import { createApp } from './src/app.js';

const MIN_PASSWORD_LENGTH = 8;
const { ADMIN_PASSWORD = '', HOST = '127.0.0.1', DATA_DIR = './data' } = process.env;
const port = Number(process.env.PORT || 3000);
const maxUploadMb = Number(process.env.MAX_UPLOAD_MB || 500);

if (ADMIN_PASSWORD.length < MIN_PASSWORD_LENGTH) {
  console.error(`ADMIN_PASSWORD を${MIN_PASSWORD_LENGTH}文字以上で設定してください(.env.example を .env にコピーして編集)。`);
  process.exit(1);
}
if (!Number.isInteger(port) || port < 0 || port > 65535 || !(maxUploadMb > 0)) {
  console.error('PORT または MAX_UPLOAD_MB の値が正しくありません。');
  process.exit(1);
}

const { server } = createApp({
  password: ADMIN_PASSWORD,
  dataDir: DATA_DIR,
  maxUploadBytes: maxUploadMb * 1024 * 1024,
  trustProxy: process.env.TRUST_PROXY === '1',
});

server.on('error', (error) => {
  console.error(`起動できませんでした: ${error.message}`);
  process.exit(1);
});
server.listen(port, HOST, () => {
  console.log(`BlockedContents: http://${HOST}:${server.address().port}/admin`);
});
