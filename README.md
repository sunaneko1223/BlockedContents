# BlockedContents

条件をクリアした人だけにURLを配布できるリンクを、誰でも登録なしで作れるWebアプリです。MITライセンスなので、誰でも自分のサイトとして公開できます。

- 条件は「SNS登録・リンクを開く」「合言葉」「確認チェック」を自由に組み合わせ
- 条件はサーバー側で判定し、クリアするまで配布先のURLを送らない
- データベースなしでも動き、再起動してもリンクが消えない
- 必要なのは、Nodeが動くサーバーとGoogleアカウント(自動停止を防ぐため)だけ

## 2つのモード

`DATABASE_URL` を設定すると、DBありのモードになります。手順は[DBを追加する](#dbを追加する任意)を参照してください。

| | DBなし(標準) | DBあり(MongoDB / PostgreSQL) |
|---|---|---|
| 配布リンク | 長い(設定を暗号化してURLに入れる) | 短い |
| 編集・停止・削除 | できない | 管理リンクからできる |
| 表示回数・解除回数 | なし | あり |

DBなしで作ったリンクは、あとからDBありに切り替えても使えます。DBありで作ったリンクは、DBを外すと使えなくなります。

## Renderで公開する

1. このリポジトリをForkする
2. [Render](https://render.com/) にログインし、「New」から「Blueprint」を選んで、Forkしたリポジトリを指定する
3. `render.yaml` の内容で作成する。`SECRET_KEY` は自動で作られる
4. 表示されたURL(`https://○○.onrender.com`)を開く
5. `SECRET_KEY` の値を、Renderの環境変数の画面から控えておく

**`SECRET_KEY` をなくすか変えると、DBなしで作られたリンクはすべて使えなくなります。** 別のサービスに引っ越すときも同じ値を使ってください。

### 自動停止を防ぐ(GAS)

Renderの無料枠は、15分アクセスがないと停止し、次のアクセスで復帰するまで1分ほどかかります。Google Apps Scriptから10分ごとにアクセスして防ぎます。

1. [Google Apps Script](https://script.google.com/) で新しいプロジェクトを作る
2. [`gas/ping.gs`](gas/ping.gs) の中身を貼り付け、`APP_URL` を自分のサイトのURLに変える
3. 関数 `setup` を選んで実行し、権限を許可する

注意点:

- 無料枠は1か月750時間までです。1つのサービスを動かし続けると最大744時間なので、同じワークスペースで2つ以上は常時起動できません。
- 無料枠のサービスはRender側の都合で再起動されることがあり、完全な24時間稼働は保証されません。確実に動かすなら有料プランを使ってください。
- 制限は変わることがあります。最新の内容は[Renderのドキュメント](https://render.com/docs/free)で確認してください。

## DBを追加する(任意)

MongoDBかPostgreSQLの接続URLを、環境変数 `DATABASE_URL` に入れるだけです。どちらを使うかはURLの先頭で自動的に判断し、保存に必要なものも自動で作られます。

### 1. 接続URLを用意する

#### MongoDB(Atlas)の場合

1. [MongoDB Atlas](https://www.mongodb.com/atlas)でクラスタを作る
2. 「Database & Network Access」の「Database Users」で、このサイト専用のユーザーを作る。パスワードは長いランダムな英数字にし、権限は使うDB(例: `blockedcontents`)の読み書き(`readWrite`)だけにする
3. 同じ画面の「IP Access List」で、サーバーからの接続を許可する。Renderの無料枠のように送信元IPを固定できない場合は `0.0.0.0/0` を追加する
4. クラスタの「Connect」から「Drivers」を選び、接続URLをコピーする
5. `<password>` を手順2のパスワードに置き換え、`?` の前にDB名(例: `blockedcontents`)を入れる

   ```text
   mongodb+srv://ユーザー名:パスワード@クラスタ名.xxxxx.mongodb.net/blockedcontents?appName=...
   ```

**`0.0.0.0/0` は、どこからでも接続を試せる設定です。** 守りはユーザー名とパスワードだけになるので、ほかの大事なデータがあるクラスタとは分け、パスワードを使い回さないでください。

#### PostgreSQL(Neon)の場合

1. [Neon](https://neon.com/)に登録し、プロジェクトを作る
2. 「Connect」を押し、表示された接続URLをコピーする

   ```text
   postgresql://ユーザー名:パスワード@ホスト名/DB名?sslmode=require
   ```

3. URLの `sslmode=require` を `sslmode=verify-full` に書き換える(接続先の証明書を確認する設定。`require` のままでも動くが、起動時に警告が出る)

### 2. サーバーに設定する

1. Renderでサービスを開き、「Environment」で環境変数 `DATABASE_URL` を追加して、接続URLを貼る
2. 「Save and deploy」で保存する
3. Renderのログに `DBあり` と出たら完了。サイトでリンクを作ると、管理リンクも表示される

Render以外でも、同じ環境変数を設定して再起動すれば使えます。自分のPCでは `.env` に書きます。

注意点:

- **接続URLにはパスワードが含まれます。** 公開したり、GitHubに上げたりしないでください。
- `SECRET_KEY` は変えないでください。DBなしで作ったリンクは、追加後もそのまま使えます(編集はできないままです)。
- DBを外したり消したりすると、DBありで作ったリンクは開けなくなります。
- `DBなし` と出るときは、環境変数の名前を確認してください。`起動できませんでした` と出るときは、接続URLが正しいか、DBが動いているか、MongoDB Atlasなら「IP Access List」で許可しているかを確認してください。
- PostgreSQLの接続URLに `sslmode` がないと、通信が暗号化されません。必ず付けてください。
- パスワードに `@` や `/` などの記号があるときは、`@` を `%40` にするなどの変換が必要です。
- MongoDBとPostgreSQLを途中で切り替えても、作成済みのリンクは移りません。

### 無料のDBを選ぶとき

| サービス | 注意点 |
|---|---|
| [MongoDB Atlas](https://www.mongodb.com/docs/atlas/reference/free-shared-limitations/) | 容量は0.5GBまで。30日間まったく接続がないと停止される |
| [Neon](https://neon.com/docs/introduction/plans) | 使用時間と通信量に月の上限があり、超えると翌月まで止まる。使わない間は自動で休止し、次のアクセスで復帰する |
| [Supabase](https://supabase.com/docs/guides/database/connecting-to-postgres) | 利用が少ない状態が7日ほど続くと停止されることがある。Renderからは「Session pooler」の接続URLを使う。通信の暗号化には、管理画面で入手できるCA証明書をサーバーに置き、URLに `?sslmode=verify-full&sslrootcert=証明書のパス` を付ける |
| [Render](https://render.com/docs/free) | 作成から30日で期限が切れるため、長期の利用には向かない |

GASの定期アクセスはDBに接続しないので、DBの使用時間は増えません。条件は変わることがあるため、最新の内容は各サービスのページで確認してください。

## ほかのサービスや自分のサーバーで公開する

Node.js 24 が動けば使えます。

- ビルド: `npm ci`
- 起動: `npm start`
- 死活確認: `/healthz`
- 環境変数: `SECRET_KEY` は必須。ほかは下の表を参照

必ずHTTPSで公開してください。中継サーバーを通す場合は `CLIENT_IP_HEADER` も設定します。

## 自分のPCで試す

1. `npm ci` を実行する
2. `.env.example` をコピーして `.env` を作り、`SECRET_KEY` を書く
   `SECRET_KEY` は `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"` で作れます
3. `npm start` を実行し、`http://127.0.0.1:3000/` を開く

## 設定

| 環境変数 | 初期値 | 内容 |
|---|---|---|
| `SECRET_KEY` | なし(必須) | 32文字以上のランダムな文字列 |
| `DATABASE_URL` | なし | MongoDBかPostgreSQLの接続URL([追加方法](#dbを追加する任意)) |
| `SITE_NAME` | `BlockedContents` | 画面に出るサイト名 |
| `CONTACT_URL` | なし | 「問題を報告」で開く連絡先(`https://` または `mailto:`) |
| `BLOCKED_LINKS` | なし | 停止するリンク番号(カンマ区切り) |
| `BLOCKED_HOSTS` | なし | 使用を禁止するドメイン(カンマ区切り、サブドメインも対象) |
| `CLIENT_IP_HEADER` | なし | 訪問者のIPが入るヘッダー名 |
| `PORT` | `3000` | 待ち受けるポート |
| `HOST` | `0.0.0.0` | 待ち受けるアドレス |

`CLIENT_IP_HEADER` は回数制限に使います。中継サーバーの後ろで設定しないと、全員が同じ接続元とみなされ、まとめて制限されます。逆に、中継サーバーが上書きしないヘッダーを指定すると、偽装して制限を回避されます。Renderでは `cf-connecting-ip` を設定済みですが、これは利用者の報告に基づくもので、公式ドキュメントには記載が見つかっていません。

## 運営する人へ

誰でもリンクを作れるため、詐欺サイトなどへの誘導に使われる可能性があります。

- `CONTACT_URL` を設定し、報告を受け取れるようにしてください。
- 問題のあるリンクは、ページ下部の「リンク番号」を `BLOCKED_LINKS` に、配布先のドメインを `BLOCKED_HOSTS` に追加し、再起動すると停止できます。
- 作成は接続元ごとに1時間20件まで、合言葉は10分に10回まで間違えられます。回数の記録は再起動で消えます。
- 鍵やDBを持つ運営者は、配布先のURLと合言葉を見られます。この点は作成画面にも表示されます。

## できないこと

- SNSに本当に登録したかの確認
- 解除した人が、配布先のURLを他人に教えることの防止

## 開発

```sh
npm test
```

DBありのテストは、空のMongoDBかPostgreSQLの接続URLを `TEST_DATABASE_URL` に設定したときだけ実行されます。設計は [docs/design.md](docs/design.md) にあります。

## ライセンス

[MIT](LICENSE)
