# Rauna V1 — LINEメッセージ連携 実装引き継ぎ仕様書

作成：2026-12-10 / Codex向け / 対象：`akihiroxob/rauna`

## 0. この資料の扱い

`Rauna_UI_handover.md` の第4章・第6章を補足する独立資料。LINE連携だけを実装対象に切り出す。既存リポジトリの AGENTS.md、README、実装、ディレクトリ構成を先に確認し、既存の設計と未コミット変更を尊重する。

- **合意済みの方向**：家族LINEとコンパクトとの双方向テキスト通信、LINE公式アカウント / Messaging API、Cloudflare Workers（TypeScript）/ D1、端末（Rust + ESP-IDF）、Wi-Fiのみ、許可済み家族への限定、未読通知とオフライン閲覧。
- **実装提案**：以下のAPIパス、DB構造、認証方法、同期周期、失敗時の状態管理、登録手順は実装に着手するための具体案であり、会話で個別に確定した仕様ではない。既存実装があれば適合させる。
- **未確定**：家族グループをV1に含めるか、かな漢字変換エンジン、保存期間、運用時の通知・監視方法。
- 今回は前回のUI引き継ぎ資料と会話を参照し、LINEおよびD1の公式仕様を確認した。Gitの最新状態、契約アカウント、既存クラウド資源、実機動作は確認していない。サービスの作成・課金・デプロイも行っていない。
- V1は2026-12-25までに動作することを優先。初回起動演出・ミルナとの会話AI・写真・思い出等はこの仕様の対象外。

## 1. 目的と利用者体験（合意済み）

凜はコンパクトの独自メッセージ画面を使い、家族は普段のスマートフォンのLINEから連絡する。凜本人のLINEアカウント、LINEアプリの端末移植、SIM、専用スマホアプリは不要。

- 家族はRauna用LINE公式アカウントを友だち追加する。
- 許可された家族のメッセージだけがコンパクトに届く。
- コンパクトから家族へ、日本語フリック入力・かな漢字変換を用いて自由文を送れる。定型文だけに制限しない。
- 公式アカウントとのトークが家族側の窓口になる。家族自身の個人アカウントをコンパクトが操作する仕組みではない。
- Wi-Fi設定は本体だけで完結する。家族のスマートフォンを本体の初期設定に必須としない。LINE公式アカウントの運用・家族登録は別の管理作業として扱い、本体の子ども向け画面へ露出させない。
- 通信がなくてもミルナの生活、時計、設定、取得済みメッセージの閲覧を継続する。家族との通信とミルナの生活シミュレーションは分離する。

## 2. 全体構成

```mermaid
flowchart LR
    F[家族のLINE] <-->|個別トーク| L[LINE公式アカウント / Messaging API]
    L -->|HTTPS Webhook| W[Cloudflare Workers / TypeScript]
    W -->|Push API| L
    W <-->|D1 Binding| D[(D1)]
    W <-->|認証付きHTTPS / 同期・送信・既読| E[ESP32-S3 / Rust + ESP-IDF]
    E <-->|ローカル保存| C[(端末キャッシュ)]
```

WorkersはLINE固有のプロトコルと端末向けAPIの境界。LINE userId、チャネルシークレット、チャネルアクセストークンを端末に渡さない。端末は内部連絡先IDを使う。D1はクラウド側のメッセージ履歴・配送状態・認可の正本。端末は取得済み履歴と未読状態のキャッシュを持つ。

V1では常時WebSocket、MQTT、家庭内サーバーを必須としない。開蓋時・再接続時・開蓋中の短い定期ポーリングで開始する案。蓋を閉じていてもLINE側の受信はクラウドに保存される。

## 3. V1の範囲

| 機能 | 状態 |
|---|---|
| 家族からコンパクトへのテキスト受信 | 対象 |
| コンパクトから家族へのテキスト送信 | 対象 |
| 連絡先ごとのトーク・履歴・既読管理 | 対象 |
| 開蓋・再接続時同期、未読封筒 | 対象 |
| オフラインで取得済み履歴閲覧 | 対象 |
| 自由文入力、かな漢字変換 | 対象、変換エンジン未定 |
| 家族グループ | 未決。まず個別トークで実装することを提案 |
| 画像・動画・音声・スタンプ・ファイル | V1では原則対象外とする提案 |
| LINE音声/ビデオ通話、個人アカウント自動操作 | 対象外 |
| ミルナのAI会話、外出先映像 | 別機能 |

個別トークは、家族ごとに別のLINE公式アカウントとの1対1トークを想定する。同一公式アカウントでも端末側では家族を内部連絡先IDで区別する。家族間のメッセージを自動転送しない。グループ対応はグループID・メンバー認可・料金等を別途設計し、無断で有効化しない。

## 4. LINE公式アカウント準備（運用手順案）

1. LINE Official Account ManagerでRauna専用の公式アカウントを作る。Messaging APIを有効にし、LINE Developersコンソールでプロバイダーとチャネルを確認する。
2. チャネルシークレットとチャネルアクセストークンを取得する。値はWorkersのsecretとして設定し、Git、端末、Markdown、ログに記載しない。
3. HTTPSのWebhook URL（例：`https://<worker-host>/webhooks/line`）を設定し、疎通検証、Webhook有効化、Webhook再送設定を確認する。
4. LINE側の自動応答・あいさつ等が意図しない返信を発生させないよう、運用時の設定を確認する。V1はグループ参加を不要とする提案。
5. 許可対象の家族に友だち追加してもらう。管理者だけが登録できる手順でLINE userIdと内部連絡先IDを紐付ける。
6. 管理者がテストメッセージを送信し、Webhook受信、D1保存、端末同期、端末からのPush送信を確認する。

### 家族登録の提案

未登録者のfollow/messageイベントで自動的に利用権を付与しない。家族本人の確認済みトークから得たuserIdを、管理者が非公開の管理手順でallowlistへ登録する（あるいは短時間・一回限りの登録コードと管理者承認を組み合わせる）。未登録者の本文は履歴に保存せず、端末にも通知しない。登録・無効化は初期段階では管理者のCLI等で十分で、一般公開の管理APIや画面は必須にしない。表示名は「パパ」「ママ」等の内部ラベルを管理者が設定する。

## 5. 受信フロー（家族 → 本体）

1. 家族がLINE公式アカウントにテキストを送信する。
2. LINEがWorkersにWebhook POSTを送信する。
3. Workersは生のリクエストボディと `x-line-signature` を使い、チャネルシークレットによるHMAC-SHA256署名を検証してからJSONを解釈する。Web Cryptoの検証機能を利用可能。署名不正・欠落は拒否。
4. 宛先チャネル、イベント種別、送信元（個別 `source.type=user`）、allowlistを確認する。未知のイベントは安全に無視する。
5. `webhookEventId` を一意キーに、テキストメッセージと対応する同期イベントをD1に永続化する。再送時にも一件だけ保存。複数イベントを含むWebhookや `events: []` の疎通検証を処理する。
6. 保存完了後に成功応答を返す。保存失敗なら適切なエラーを返して再送の余地を残す。Webhook再送は完全な配送保証ではない。
7. 本体は同期APIから新しいメッセージを取得し、ローカルに保存する。未読状態を再計算する。
8. 未読があればメイン画面の左端中央に小さな金色の封筒を出す。トークを開き閲覧した時点で既読とする。

順序：Webhookの到着順はLINEでの送信順と一致しないことがある。同期用の連番と、表示用の発生日時（LINEのtimestamp）を分ける。日時が同じ場合の並び順も固定する。

送信取消（unsend）を受信した場合は対象本文を削除または非表示にし、その変更を端末キャッシュへ同期する実装を推奨。元イベントと取消の順序が逆になる場合も考慮する。写真等の対象外メディアは勝手に保存・ダウンロードしない。

## 6. 送信フロー（本体 → 家族）

1. 凜がトークから入力画面へ進み、フリック入力・変換を行う。
2. 明示的に送信を確定する。入力変更だけでは送信しない。
3. 端末は一意の `client_message_id`（UUID等）を生成し、認証付きHTTPS POSTで内部連絡先IDと本文を送る。
4. Workersは認証・宛先認可・本文・サイズを検証し、D1に送信要求を永続化する。IDの再利用時には宛先・本文の一致も検証する。
5. Workersは `POST https://api.line.me/v2/bot/message/push` にチャネルアクセストークンをBearerで付け、許可済みuserIdを `to` として送信する。
6. LINEが受理したか、失敗したか、不明かを記録する。端末は応答または同期結果で状態を更新する。

```json
{
  "to": "<server-side-authorized-line-user-id>",
  "messages": [{ "type": "text", "text": "いま帰ったよ！" }]
}
```

家族からの受信とは時間が離れて返信するため、通常の送信はPush APIを使う。短時間で期限切れになるreplyTokenを保存して後日の返信に使わない。不要な自動受領返信は送らない。

### 送信状態・再試行（提案）

| 状態 | 意味 |
|---|---|
| pending | 送信確定済み・クラウド処理中 |
| accepted | LINE APIが要求を受理した（相手への到達・既読は保証しない） |
| failed | 送信できなかったことが確定 |
| unknown | タイムアウト等で受理されたか判定できない |

最初のPush要求から `X-Line-Retry-Key` にUUIDを設定し、D1へ保存する。同じ送信の再試行には同じキー・本文・宛先を使用。LINE側で同じキーの要求が既に受理済みと確認できた場合はacceptedへ。キーの有効期間を超えて結果不明のまま自動的に新しいキーで送らない。

通信切断後に端末から新規メッセージを勝手に再送しない（合意済み）。既にユーザーが送信確定した要求の結果確認や同一IDでの重複防止は、未確定の下書きの自動送信とは分ける。V1ではバックグラウンドでの配送再試行を必須にせず、結果不明は同期で照会し、明示的な再試行に限定する案。429は原因がレート制限か月間枠か確認し、短時間の再試行で枠超過を回避しようとしない。

## 7. 端末向けAPI（実装提案、パスは仮）

共通：`Authorization: Bearer <device-token>`、JSON UTF-8、API version `/v1`、レスポンス `Cache-Control: no-store`。認証されたdeviceに属する会話だけを扱う。端末の申告IDだけで認可しない。

| Method | Path | 用途 |
|---|---|---|
| POST | `/webhooks/line` | LINE受信、LINE署名で認証 |
| GET | `/v1/contacts` | 許可済み連絡先（内部ID、表示名） |
| GET | `/v1/sync?after=123&limit=50` | メッセージ・既読・削除などの変更 |
| POST | `/v1/messages` | 明示的なテキスト送信 |
| GET | `/v1/messages/by-client-id/{id}` | 送信結果照会 |
| POST | `/v1/conversations/{id}/read` | 閲覧済み受信位置の更新 |
| POST | `/v1/ime/convert` | かな漢字変換（別機能、エンジン未選定） |

送信要求例：

```json
{
  "client_message_id": "<uuid>",
  "contact_id": "<internal-contact-id>",
  "text": "ただいま！"
}
```

同期レスポンス例：

```json
{
  "next_cursor": 124,
  "has_more": false,
  "events": [
    {
      "seq": 124,
      "type": "message.created",
      "message": {
        "id": "<internal-message-id>",
        "conversation_id": "<conversation-id>",
        "direction": "incoming",
        "text": "おかえり！",
        "occurred_at_ms": 1796868000000,
        "status": "received"
      }
    }
  ]
}
```

`after` は変更連番（時刻ではない）。端末が取得内容を永続化してからカーソルを更新する。ページ途中で落ちても同じ変更の再適用で重複しない。`has_more` の間は続けて同期する。同期履歴を削除する場合には古いカーソルからのフル再同期経路を用意する。端末の送信結果照会と同期イベントは同一メッセージIDに集約する。

既読要求例：`{"through_seq":124}`。認証済み端末の該当会話に属する有効な位置のみ許可し、既読位置は後退させない。遅れて到着した古い時刻の受信も新規同期連番で未読にできる。LINE側の「既読」を表すものではなく、Rauna内部の閲覧記録である。

エラーはHTTP状態コードと安定した内部コード（例：`UNAUTHORIZED`, `CONTACT_NOT_ALLOWED`, `INVALID_MESSAGE`, `RATE_LIMITED`, `LINE_QUOTA_EXCEEDED`, `DELIVERY_UNKNOWN`）を返す。LINEのトークンやレスポンス本文の機密情報をそのまま端末へ返さない。本文長はLINE上限以下に制限し、UTF-8のバイト数と文字数を混同しない。V1の入力上限は実機メモリ・表示に合わせて決める。

## 8. D1のデータ設計（実装提案）

以下は論理モデル。既存スキーマを確認してからmigrationに落とす。すべての会話・メッセージを端末または家庭の所有範囲で認可する。

| テーブル | 主な項目・制約 |
|---|---|
| devices | id PK, token_hash, enabled, created_at, revoked_at |
| contacts | id PK, device_id FK, line_user_id, display_name, enabled, UNIQUE(device_id,line_user_id) |
| conversations | id PK, device_id FK, contact_id FK, last_read_seq, UNIQUE(device_id,contact_id) |
| webhook_events | webhook_event_id PK, processed_at。本文の重複保存は不要 |
| messages | id PK, conversation_id FK, direction, body, occurred_at_ms, received_at_ms, line_message_id, client_message_id, line_retry_key, status, deleted_at |
| sync_events | seq INTEGER PRIMARY KEY AUTOINCREMENT, device_id FK, event_type, entity_id, created_at |

必要な一意制約：受信LINE message ID（存在する場合、適切なチャネル範囲）、送信client ID（端末範囲）、retry key（チャネル範囲）。複数端末へ拡張する場合はwebhook_eventsの処理単位と配送先のモデルを再検討する。V1は1台を前提とした最小構成を提案。

索引：`sync_events(device_id,seq)`、`messages(conversation_id,occurred_at_ms,id)`、`contacts(line_user_id)` 等。メッセージ保存と同期イベント生成、Webhook処理済み記録はD1のprepared statementsと `batch()` 等で原子的に行い、途中成功による消失を防止する。単純な先行SELECTだけで重複防止せず、DBの制約と条件付き書き込みを使う。D1 Worker Bindingでは手動の `BEGIN` / `COMMIT` に依存しない。

同期イベントには本文を重複保持せず、削除通知はID等の最小情報だけで表現する設計を推奨。本文削除時にはキャッシュも整合させる。保存期間・履歴件数の上限・バックアップと削除の運用は未確定。期限を勝手に決めて履歴を消さない。個人の会話が無期限に蓄積することも避けるため、運用開始時に決定する。

## 9. 端末側の設計

- Rust + ESP-IDF。既存ネットワーク・renderer・UIイベントループを尊重する。HTTPS、JSON処理、ストレージはUI描画やミルナのアニメーションをブロックしないタスクで行う。
- 開蓋直後・Wi-Fi再接続直後・メッセージ画面を開いた時に同期。開蓋中は例としてトーク表示中5〜10秒、メイン画面15〜30秒の間隔から計測して調整。閉蓋中は頻繁な同期を止める方向。これらの周期は仮値で、電池寿命・レスポンス・Workers/D1利用量を実機確認する。
- ネットワークエラー時は指数バックオフ＋ジッター。Wi-Fi OFFでは通信を開始しない。Wi-Fi AP接続とインターネット到達、Workers到達、LINE配送可否を分ける。
- TLS証明書検証を有効にする。証明書検証を成立させる時刻同期・ルートCAを既存ESP-IDF設定に合わせる。時刻未確立でもTLS検証を無効化しない。
- 端末キャッシュは既存のローカル永続化方式を優先。フラッシュ書き込み回数を抑える。再起動後も履歴・同期カーソル・未読状態を復元する。実際の保存容量・方式は未決。
- オフラインで閲覧した既読位置は端末に保存し、再接続後に同期する。既読の再送はメッセージ本文の自動送信ではない。
- オフライン時は既存のトークUIどおり斜線Wi-Fi＋「通信できません」。送信・新規入力を開始しない。入力途中で切断した場合の下書き保持は未決（保持するなら本体内限定、勝手に送信しない）。
- 未読封筒は未読がある場合だけ左端中央。件数表示、ポップアップ、音・蓋閉時発光は不要。オンライン状態とミルナの空室状態を混同しない。

## 10. 認証・プライバシー・セキュリティ

- LINE側：Webhook署名検証を必須化。allowlist外・無効化済みの連絡先を拒否。署名が正しいだけで利用者を許可しない。
- 端末側：十分なランダム性のある端末固有token（例：32バイト乱数）をプロビジョニングし、サーバーにはハッシュを保管する案。失効・再発行可能にする。端末の認証情報とWi-Fiパスワードは別物。管理者・端末の権限は分離する。
- LINEの秘密情報はWorkers Secretsへ。端末バイナリ・D1平文設定・Git・チャット・CIログに埋め込まない。端末tokenの保護には利用可能なNVS暗号化等を検討し、未設定なのに暗号化済みと扱わない。
- メッセージはLINE、Workers、D1、端末を通る。全経路のエンドツーエンド暗号化を実現したとは扱わない。クラウド上に子どもと家族の会話が保存されるため、最小限のデータ収集、アクセス権の限定、削除方針が必要。
- ログに本文、LINE userId、Authorization、パスワード、チャネルシークレット、アクセストークンを出さない。ログは内部ID、処理結果、時間、エラー種別を中心にする。
- 入力検証、SQLパラメータバインド、リクエストサイズ・頻度制限、秘密情報のローテーション、認証失敗時の適切なHTTP応答を実装する。任意のLINE userIdを端末から指定できるAPIにしない。
- 開発環境と本番環境のD1・token・LINEチャネルを分離する。本番家族にテスト送信しない。音声・写真・位置情報等はこの機能で収集しない。

## 11. 料金と運用

2026-12-10に確認した日本のLINE公式アカウントのコミュニケーションプランは月額0円、月200通まで。Push APIで送る通数は原則送信先人数に応じて計算する。Reply APIによる返信はこの課金対象外だが、返信トークンを任意のタイミングで使えるわけではない。家族からの受信は送信通数ではない。[LINE料金仕様・公式プラン参照]

- 例：本体から1人宛に1日3回送ると30日で90通。1日6回で180通。1日3回ずつ2人へ送る場合も180通。
- 200通は200往復の上限ではなく、対象となる公式アカウント発信の月間通数。月の長さや他の配信にも注意。
- `GET /v2/bot/message/quota` と `GET /v2/bot/message/quota/consumption` を管理者側の確認に利用する案。使用量を端末の子ども向け設定に表示する必要はない。管理画面の送信分等も含む実際の使用量はLINE側で確認する。
- 枠不足時に勝手にプランを変更しない。未送信を送信済みに見せず、家族側の管理手順を決める。
- Workers/D1はLINEと別サービス。無料枠内を目標にするが、無料運用を保証しない。リクエスト、D1行読み書き、ストレージ、ポーリング頻度をデプロイ時に確認する。かな漢字変換で外部サービスを用いる場合は別費用の可能性がある。

## 12. 開発・デプロイの進め方（提案）

既存構成がない場合の例：

```text
server/                    # 実際のディレクトリ名は既存Gitに合わせる
  src/
    webhook/
    line/
    device-api/
    auth/
    repositories/
  migrations/
  test/
  wrangler.toml            # または既存のwrangler.jsonc
firmware/                  # 既存Rustプロジェクトを利用
```

環境設定候補：D1 binding `DB`、Workers Secrets `LINE_CHANNEL_SECRET`, `LINE_CHANNEL_ACCESS_TOKEN`。端末URLは環境ごとに分け、端末tokenはソース管理外で設定する。既存構成がなければWranglerでD1作成・migration適用・secret設定・Workerデプロイを行う。実際のリソース名、アカウント、契約、URLは利用者の管理下で決定し、既存本番環境を無断で置換しない。

優先実装順：

1. 既存コード・契約・D1/Workers環境の確認。Webhook署名検証とallowlist、テスト用D1 migration。
2. Webhook受信・重複排除・DB保存をローカル試験。家族LINEからテスト環境へ受信。
3. 認証付き端末API（連絡先・同期・既読）、Rust側HTTPクライアントとキャッシュ。
4. 端末からPush送信、送信IDとretry key、エラー状態の照会。実LINEで双方向試験。
5. 確定UI（トーク・封筒・オフライン）に接続。フリック・かな漢字変換の統合は別モジュール。
6. 切断、蓋閉、再起動、権限外アクセス、料金枠、実機消費電力の確認。本番移行前にテスト用tokenを入れ替える。

## 13. 受け入れ試験

- [ ] 許可済み家族AのLINEテキストが正しいトークへ一度だけ届く。家族Bと混ざらない。
- [ ] 未許可userId、group/roomイベント、失効済み連絡先からの本文が端末に届かない。
- [ ] 正常署名、欠落署名、改変ボディ、空イベント、複数イベント、同一webhookEventId再送を試す。
- [ ] D1保存失敗時にイベントが処理済みだけにならない。再送後に正しく保存される。
- [ ] 蓋閉中のLINE受信を開蓋直後に取得。封筒が出て、読んだ後に消える。受信しただけでは既読にならない。
- [ ] オフライン時はキャッシュ閲覧可、送信不可。再接続時の同期で重複なし。オフライン既読が復元される。
- [ ] ページ途中の再起動、遅延・順序逆転、削除イベント、古いカーソルへの対応を確認。
- [ ] 送信確定後だけLINE Pushが実行される。正しい家族へのみ届く。連打・タイムアウトでも重複送信しない。
- [ ] 同一client_message_idで内容変更を拒否。未知の結果を送信成功扱いしない。LINEの受理と相手の既読を区別。
- [ ] 401/403、LINE APIの429/5xx、月間枠不足、Wi-Fi切断、証明書エラーでUIが停止しない。
- [ ] 端末token不正・他端末の会話ID・任意LINE宛先指定・過大本文を拒否する。
- [ ] 日本語、改行、絵文字、長文のUTF-8表示とサイズ制限を確認する。
- [ ] 本文・秘密情報がGitやログに残らない。本番家族へ開発中の通知を送らない。
- [ ] 通信処理がミルナの動きやタッチ応答を止めない。開蓋/閉蓋時の電力を計測する。

## 14. 未確定事項（Codexへの注意）

家族グループのV1採否、家族登録・管理者操作の具体的手順、履歴保存期間、かな漢字変換エンジン、入力途中の下書き保持、送信失敗時の具体的な画面表現、同期周期・キャッシュ上限、端末認証情報の投入方式、開発/本番の実リソースは未確定。既存のコードや設定を確認し、必要なものは決定事項と提案を分けて記録する。未決事項で全体の実装を止めず、V1の個別テキスト送受信を優先する。

## 15. 公式リファレンス

以下は2026-12-10の仕様確認に用いた公式資料。導入時にも再確認する。

- LINE Messaging API概要：https://developers.line.biz/ja/docs/messaging-api/
- Webhook受信・再送：https://developers.line.biz/ja/docs/messaging-api/receiving-messages/
- Webhook署名検証：https://developers.line.biz/ja/docs/messaging-api/verify-webhook-signature/
- Webhook URL検証：https://developers.line.biz/ja/docs/messaging-api/verify-webhook-url/
- メッセージ送信：https://developers.line.biz/ja/docs/messaging-api/sending-messages/
- APIリファレンス：https://developers.line.biz/ja/reference/messaging-api/
- 再試行・retry key：https://developers.line.biz/ja/docs/messaging-api/retrying-api-request/
- 429対策：https://developers.line.biz/ja/docs/messaging-api/preventing-http-429-errors/
- Messaging API料金：https://developers.line.biz/ja/docs/messaging-api/pricing/
- LINE公式アカウント料金プラン：https://www.lycbiz.com/jp/service/line-official-account/plan/
- Cloudflare D1 Database API：https://developers.cloudflare.com/d1/worker-api/d1-database/
- D1 SQL仕様：https://developers.cloudflare.com/d1/sql-api/sql-statements/

関連する既存資料：`Rauna_UI_handover.md` 第4・6・7章。画面の座標・配色・SVGはそちらを正とする。今回の資料はLINE通信・サーバー・端末同期の詳細を補足するもので、画面デザインを変更しない。
