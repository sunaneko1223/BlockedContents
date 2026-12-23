// 無料サーバーの自動停止を防ぐため、10分ごとにアクセスする。
// 1. APP_URL を自分のサイトのURLに書き換える
// 2. setup を1回だけ実行する(権限の確認が出たら許可する)
// 止めるときは stop を実行する。

const APP_URL = 'https://YOUR-APP.onrender.com';

function setup() {
  if (APP_URL.includes('YOUR-APP')) throw new Error('APP_URL を自分のサイトのURLに書き換えてください。');
  stop();
  ScriptApp.newTrigger('ping').timeBased().everyMinutes(10).create();
  ping();
}

function ping() {
  const status = UrlFetchApp.fetch(APP_URL.replace(/\/+$/, '') + '/healthz', { muteHttpExceptions: true }).getResponseCode();
  console.log('応答: ' + status);
}

function stop() {
  ScriptApp.getProjectTriggers()
    .filter((trigger) => trigger.getHandlerFunction() === 'ping')
    .forEach((trigger) => ScriptApp.deleteTrigger(trigger));
}
