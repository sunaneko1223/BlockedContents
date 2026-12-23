import { createApp } from './src/app.js';
import { loadConfig } from './src/config.js';
import { openDatabase } from './src/db.js';

try {
  const config = loadConfig(process.env);
  const db = config.databaseUrl ? await openDatabase(config.databaseUrl) : null;
  const server = createApp({ config, db });
  server.on('error', (error) => {
    console.error(`起動できませんでした: ${error.message}`);
    process.exit(1);
  });
  server.listen(config.port, config.host, () => {
    console.log(`${config.siteName}: ポート ${server.address().port} / ${db ? 'DBあり' : 'DBなし'}`);
  });
} catch (error) {
  console.error(`起動できませんでした: ${error.message || error.code}`);
  process.exit(1);
}
