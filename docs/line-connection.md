# LINE メッセージの送受信

Rauna の LINE Worker は、登録済みの連絡先とのテキストを D1 に保存する。ESP32-S3 は HTTPS で履歴を取得し、本文、未読状態、同期カーソルを NVS に保存する。ESP32-S3 と LINE の公式アカウントで、本文が双方向に届くことを確認した。端末から返信するには、Worker にチャネルアクセストークンを設定する。[実機での返信記録](development-log.md#esp32-s3-から-line-に返信する)

## ディレクトリ構成

```text
workers/line/
├── migrations/         D1 のテーブル定義と変更
├── src/
│   ├── index.ts        Worker の入口
│   ├── domain/         受信・取消・端末に渡す変更の型
│   ├── application/    端末認証、同期、返信の処理
│   ├── infrastructure/ D1 の読み書きと LINE Push API の呼び出し
│   └── http/           Hono のルートと LINE Webhook の署名検証
└── test/               Worker と D1 を一緒に動かすテスト
```

受信データを LINE の形式から変換する処理は HTTP 層に置く。アプリケーション層は Hono や D1 の型に依存せず、保存と検索は D1 の実装に任せる。送信取消の記録と元の本文の消去は同じ D1 バッチで行う。[Hono](https://hono.dev/)・[D1 のバッチ処理](https://developers.cloudflare.com/d1/worker-api/d1-database/#batch)

## Mac で確認する

Node.js 22.19 以上を使い、リポジトリのルートで実行する。テストは架空のチャネルと連絡先を使い、ローカルの D1 をテストごとに作る。LINE や Cloudflare のアカウントは不要。

```sh
npm --prefix workers/line ci
npm --prefix workers/line test
```

ローカルにデータを残して試す場合は、`workers/line/.dev.vars` に開発用の値を設定する。テストの実行だけなら、このファイルは不要。

```dotenv
LINE_CHANNEL_SECRET=local-channel-secret
LINE_DESTINATION=UlocalBot
```

```sh
npm --prefix workers/line run db:local
npm --prefix workers/line run dev
```

Webhook の空イベントはチャネルの疎通確認に使える。アプリを起動した状態で次のコマンドを実行すると、開発用のシークレットで署名した空イベントを送信し、HTTP 200 を返す。[LINE の署名検証](https://developers.line.biz/ja/docs/messaging-api/verify-webhook-signature/)

```sh
node --input-type=module <<'JS'
import { createHmac } from 'node:crypto';

const body = JSON.stringify({ destination: 'UlocalBot', events: [] });
const signature = createHmac('sha256', 'local-channel-secret').update(body).digest('base64');
const response = await fetch('http://127.0.0.1:8787/webhooks/line', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'x-line-signature': signature },
  body,
});
console.log(response.status);
if (response.status !== 200) process.exitCode = 1;
JS
```

## Mac のメッセージ画面で受信を確認する

リポジトリのルートから `npm --prefix workers/line run demo` を実行する。Mac の中だけで Worker と一時的な D1 が起動し、署名付きの架空の受信メッセージを1件入れる。表示された `cargo run` のコマンドを別のターミナルにコピーして実行すると、ミルナの在室中に起動し、受信後に画面の左端に封筒が出る。このコマンドは `RAUNA_DATA_DIR` でデモ専用の保存先を指定する。[画面の操作](macos-simulator.md#ミルナと受信メッセージを試す)

シミュレーターは描画と別のスレッドで取得する。Wi-Fi がオンで蓋が開いている間は、部屋では60秒、メッセージ画面では10秒を目安に同期する。蓋を開けたときやメッセージ画面を開いたときも同期する。取得済みの本文、既読状態、同期の続きに使うカーソルを同じファイルに保存する。

「ママ」のトークを開き、「メッセージを送る」から本文を確定して送ると、ローカルの Worker が LINE の受付を再現する。返信を同期すると、右側に金色の吹き出しが出る。このデモは Mac 上で完結する。

オフラインでの再起動を試すには、本文を開いてからシミュレーターと Worker を終了する。先にコピーしたコマンドをもう一度実行すると、Worker が止まったままでも既読状態と本文が戻る。Worker を起動し直すと、別のデモ用トークンと保存先が作られる。

別の Worker には `RAUNA_INBOX_URL` と `RAUNA_INBOX_TOKEN` で接続先と端末トークンを渡す。HTTP で接続できるのはループバックだけで、公開先では HTTPS を使う。

## グループを使う

グループも連絡先の1件として扱い、端末には「パパ」などと並べて表示する。届いた文の先頭には、送り主の表示名を「パパ：」のように付ける。表示するのは、同じ端末に連絡先として登録済みの人の文だけ。ほかの参加者の文は保存しない。端末から送ると、グループに届く。

1. LINE Developers の「Messaging API設定」で、グループトークへの参加を許可する。初期値は無効。1つのグループに入れる公式アカウントは1つだけ。 [グループトーク](https://developers.line.biz/ja/docs/messaging-api/group-chats/)
2. `workers/line` で `npx wrangler tail --env line` を開いたまま、公式アカウントをグループに招待し、参加者が1回ずつ発言する。未登録の人とグループの ID が `LINE unregistered source:` としてログに出る。本文は出ない。
3. 人とグループを D1 の `contacts` に登録する。グループの ID（`C` で始まる）も `line_user_id` に入れる。

端末から送る通数は「送信の回数×送る相手の人数」で数える。2人のグループに1回送ると2通になる。 [通数の数え方](https://developers.line.biz/ja/tips/2026/05/28/how-to-count-messages/)

## ESP32-S3 の接続設定

Worker の HTTPS URL と、D1 に登録した端末のトークンを用意する。USB から設定を受け付けるファームウェアを `--features inbox-provision` 付きで書き込み、シリアルモニターを閉じる。起動から120秒以内に、ルートディレクトリで次のコマンドを実行する。Python には `pyserial` が必要。ポートと URL は実際の値に置き換える。

```sh
python3 tools/provision_inbox.py /dev/cu.usbmodem101 https://worker.example
```

画面に表示されない入力欄で端末トークンを入力する。保存の応答が出たら本体を再起動する。URL とトークンは本体の NVS に保存する。現在の NVS は暗号化していない。設定後は通常版に書き戻すと、起動時の USB 設定受付がなくなる。実機では USB 経由の保存と再起動後の認証を確認した。タッチの I2C タイムアウト修正後は、実機で約9分間に14回同期し、再起動せずに動作した。[実機調査の記録](development-log.md#同期後の再起動をタッチの-i2c-タイムアウトで直す)

実機は Wi-Fi に接続し、SNTP で時刻を合わせてから取得を始める。部屋では60秒、メッセージ画面では10秒を目安に同期する。再接続時やメッセージ画面を開いたときはすぐ同期する。保存した履歴と未読状態は再起動後も通信なしで読める。[実機での操作](esp32s3-firmware.md#メッセージを読む)

## 端末向け API

| API | 内容 |
| --- | --- |
| `POST /webhooks/line` | 受け取った本文で署名を検証し、チャネルの宛先を照合する。登録した連絡先の個別テキストと送信取消を処理する。 |
| `GET /v1/contacts` | 端末に登録した有効な連絡先の内部 ID と表示名を返す。 |
| `GET /v1/sync?after=0&limit=50` | 受信と送信取消を連番順に返す。`include_sent=1` を付けると送信済みの本文も返す。 |
| `POST /v1/messages` | `conversation_id`、本文 `text`、再試行用の UUID `retry_key` を受け取る。本文は60文字まで。LINE が送信要求を受け付けて履歴を保存すると HTTP 204 を返す。 |

端末向け API には `Authorization: Bearer <token>` が必要。トークンはランダムな32バイトをパディングなしの Base64URL にした文字列を使う。D1 にはトークン文字列の SHA-256 を保存する。応答に LINE のユーザー ID は含めない。

Webhook 1回あたりの上限は128 KiB と50イベント。上限を超えるリクエストには HTTP 413 を返す。D1 に保存できなかったときは HTTP 503 を返す。

同期の `after` は最後に保存した変更の連番。初回は `0` を使う。`limit` は1〜50件で、既定値は50件。取得結果を端末に保存してから `next_cursor` を記録し、`has_more` が真の間は次のページを取りに行く。`message.deleted` を受け取ったら、同じ `message_id` の本文を端末の保存領域から消す。取消が先に届いたときは、後から届いた元の本文を保存しない。[LINE の Webhook イベント](https://developers.line.biz/ja/reference/messaging-api/#webhook-event-objects)

ESP32-S3 は本文とカーソルを1つのデータとして保存する。保存に失敗したページは、次の同期で同じカーソルから取り直す。接続先やトークンを変更すると以前の履歴を表示せず、最初から同期する。現在の NVS では本文の暗号化は行っていない。[ESP-IDF の NVS](https://docs.espressif.com/projects/esp-idf/en/release-v5.5/esp32s3/api-reference/storage/nvs_flash.html)

返信先は認証した端末に登録された有効な連絡先に限る。Worker はその連絡先を宛先にして LINE の Push API を呼ぶ。通信が途切れて同じ本文を再試行する場合は、同じ確認画面からもう一度「送信する」を押す。Worker は送信結果が未確定のとき、初回から23時間以内なら同じキーで再試行する。LINE が受け付けた本文を履歴に1件だけ保存する。金色の吹き出しは LINE が送信要求を受け付けたことを示す。確認中の本文は端末を再起動すると消える。[LINE のリトライ仕様](https://developers.line.biz/ja/docs/messaging-api/retrying-api-request/)

## 本番のミルナと文字で話す

Mac のブラウザから本番のミルナと文字で話して、返事を確かめる。ミルナの世界は端末ごとに分かれていて、起動時に渡したトークンの端末にいるミルナと話す。確認用には `mac-chat-check` という端末を D1 に登録してあり、そのトークンを使うと ESP32-S3 のミルナとは別のミルナになる。話した内容はそのミルナの記憶に残り、Workers AI の無料枠も使う。

`workers/line` で、Worker の HTTPS URL と、D1 に登録した端末のトークンを渡して起動する。

```sh
RAUNA_INBOX_URL=https://rauna-line.house-of-okayama.workers.dev RAUNA_INBOX_TOKEN=端末のトークン npm run chat-check
```

表示された `http://127.0.0.1:8790/` を開く。返事の下には、返答の作り方、モデルの呼び出し回数と処理時間、往復の時間、根拠にした事実の ID が出る。画面は `127.0.0.1` だけで開く。トークンは起動したプロセスが持ち、ブラウザには渡さない。ポートは `PORT` で変えられる。

## LINE 公式アカウントとの接続に必要な設定

Wrangler の `line` 環境には公開 Worker `rauna-line` とリモート D1 を設定している。以下は `workers/line` から実行する。[Cloudflare の D1 コマンド](https://developers.cloudflare.com/workers/wrangler/commands/d1/)

```sh
npx wrangler d1 migrations apply DB --remote --env line
npx wrangler deploy --env line
```

1. LINE Developers の「チャネル基本設定」でチャネルシークレットを確認し、Cloudflare に `LINE_CHANNEL_SECRET` として登録する。[LINE の署名検証](https://developers.line.biz/ja/docs/messaging-api/verify-webhook-signature/)
2. `npx wrangler tail --env line` で Worker のログを開く。LINE Developers の「Messaging API設定」で Webhook URL に `https://rauna-line.house-of-okayama.workers.dev/webhooks/line` を保存して「検証」を押す。署名が正しい空イベントの `destination` は `LINE webhook destination:` としてログに出る。この時点では Worker は HTTP 503 を返し、受信データは保存しない。[Webhook URL の検証](https://developers.line.biz/ja/docs/messaging-api/verify-webhook-url/)
3. ログで確認したボットのユーザー ID を `LINE_DESTINATION` に設定する。「検証」を再実行して成功したら「Webhookの利用」を有効にする。ここまでの受信設定にチャネルアクセストークンは不要。[LINE のボット ID](https://developers.line.biz/ja/docs/messaging-api/receiving-messages/)
4. 端末とテスト用の連絡先を D1 の `devices` と `contacts` に登録する。連絡先にはテスト送信者のユーザー ID を使う。[LINE ユーザー ID の確認](https://developers.line.biz/ja/docs/messaging-api/getting-user-ids/)
5. 返信を使う場合は、同じ Messaging API チャネルのアクセストークンを `LINE_CHANNEL_ACCESS_TOKEN` という名前の Secret として `rauna-line` に登録する。`npx wrangler secret put LINE_CHANNEL_ACCESS_TOKEN --env line` を実行すると値を入力できる。[LINE のアクセストークン](https://developers.line.biz/ja/docs/basics/channel-access-token/)・[Cloudflare の Secret](https://developers.cloudflare.com/workers/configuration/secrets/)
