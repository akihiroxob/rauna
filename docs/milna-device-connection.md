# ミルナ Worker と端末の接続契約

2026年12月19日、P0-6a・P0-6b

## 接続先と認証

既存の LINE Worker を端末の接続先として使う。

```text
https://rauna-line.house-of-okayama.workers.dev
```

従来の端末トークンを `Authorization: Bearer <token>` で送る。LINE Worker が D1 の有効な端末と照合し、認証済みの端末 ID を Cloudflare の名前付き Service Binding で非公開のミルナ Worker に渡す。端末トークンと LINE の連絡先はミルナに渡さない。端末ごとに独立した SQLite-backed Durable Object を用意する。ミルナのモデルは Workers AI の Gemma 4。 [Service Binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/)

新規の端末用世界は初回接続時に日本の現在日付に対応する共暦の0時から始める。共有の予定表と世界設定の経路を使い、日本時間に対応する世界時刻まで生活を進める。既存の世界は保存済みの初期設定を使う。端末を閉じている間も DO の Alarm で30分ごとに生活を進める。

## 利用できる API

| メソッド | パス | 用途 |
| --- | --- | --- |
| GET | `/v1/rauna/session` | 現在の生活状況 |
| POST | `/v1/rauna/chat` | テキスト会話 |
| GET | `/v1/rauna/chat/{requestId}` | 保存済みの返答の照会 |

セッションの応答には `worldNow`、`cursor`（処理済み時刻）、`caughtUp`、`location`、`activity`、`emotions`、`phase`、`pendingVoiceRequestIds` が入る。時刻は世界時刻の秒数。`activity` は実行中の操作名または `sleep`、`idle`。新規の端末用世界では `location` に予定表の場所 ID（例 `home-2f/milna`）を返す。移動中は実際にいる経路上の場所を返す。`scheduleId` は現在の予定 ID、`wear` は現在の服装の種類、`activityLabel` は実行中の行動の説明。これらの追加項目は共有予定表を使う世界で返す。`caughtUp=false` のときは処理済み時刻の状態を返す。

`pendingVoiceRequestIds` は処理中または再送可能な音声の送信 ID の配列。端末は送信を確定した ID を保持し、復帰時に個別の結果を照会する。完了した ID の返答も個別の照会先から取得できる。

テキスト送信の本文は JSON とする。

```json
{
  "conversationId": "UUIDv4",
  "requestId": "UUIDv7",
  "text": "こんにちは！"
}
```

会話 ID はコンパクトを開いた会話ごとに作る。送信 ID の時刻部には実際の UTC 時刻を使い、再送時は同じ ID と本文を使う。応答は `requestId`、`status`、`occurredAt`、完了時の `reply.text` と根拠 ID。状態は `pending`、`processing`、`completed`、`failed`。処理中は HTTP 202、完了済みの応答は200。無効な認証は401、異なる本文での同一 ID 再送は409、他端末の送信 ID の照会は404。

## 音声 API

- POST `/v1/rauna/voice`。Content-Type は `audio/wav`、`X-Request-Id` は UUIDv7、`X-Conversation-Id` は UUIDv4。初めて会ったときに呼び名を聞いた直後の録音には `X-Milna-Asked: nickname` を付ける。Worker は質問の文を、答えの前のミルナの発言として記録する。
- WAV は16kHz、モノラル、PCM16、最大15秒。標準44バイトヘッダーを含む最大480044バイト。
- GET `/v1/rauna/voice/{requestId}` で処理状況・文字起こし・返答を取得する。再送は同じ送信 ID、会話 ID、音声を使う。

POST では WAV ヘッダーと PCM の整合を検証し、Workers AI の Whisper Large V3 Turbo で日本語を文字起こしする。音声は処理中だけメモリに保持し、SQLite には SHA-256 ハッシュ、文字起こし、会話の結果を保存する。文字起こし中も生活を進められる。文字起こしを会話イベントに登録すると HTTP 202 を返す。返答は Alarm で処理し、GET で照会できる。

応答には `requestId`、`status`、`retryable` が入る。文字起こしを確定したあとは `transcript` と `occurredAt`、返答が完成すると `reply.text` が入る。状態は `transcribing`、`pending`、`processing`、`completed`、`failed`。失敗時は `errorCode` を参照する。

| HTTP | エラーコード | 意味 |
| --- | --- | --- |
| 400 | `INVALID_AUDIO` / `INVALID_VOICE_REQUEST` | WAV または送信情報が不正 |
| 400 | `NO_SPEECH` | 無音または文字起こしが空 |
| 409 | `REQUEST_CONFLICT` / `REQUEST_EXPIRED` | 同じ ID で内容が異なる、または新規要求の期限切れ |
| 413 | `AUDIO_TOO_LARGE` | サイズ超過 |
| 503 | `REUPLOAD_REQUIRED` | 同じ音声で再送可能 |
| 200（照会） | `TEMPORARY_FAILURE` | 文字起こしの試行回数を使い切った |

文字起こしの待機時間は最大20秒、処理権の期限は60秒、試行回数は最大2回とする。期限切れや一時障害では `REUPLOAD_REQUIRED` と `retryable=true` を返す。端末が音声を失った場合は新しい ID で録り直す。認証エラーは401、他端末の送信 ID は404。 [Whisper モデル仕様](https://developers.cloudflare.com/workers-ai/models/whisper-large-v3-turbo/)

Mac の合成音声「こんにちは、朝は何を食べたの？」（約2.7秒）で、本番と同じモデルを一時的なローカル Worker から呼び出した。文字起こしと会話イベントの登録まで1.84秒、返答の保存まで5.97秒。同じ ID と音声の再送では同一の保存結果を取得した。Gemma 4 の生成自体は成功したが、根拠が不足していたため定型の返答を保存した。実機からの録音・通信・表示は最後に確認する。

## 配備と確認

共有予定表との接続は2026年12月19日に本番へ配備した。実機からの認証済み接続は確認待ち。 [共有予定表](milna-plan.md#worker-の生活世界)

ミルナを先に非公開で配備し、既存の LINE Worker にサービスバインディングを追加した。D1 のテーブルと端末トークンはそのまま使う。

```sh
cd workers/milna
npx wrangler deploy --config wrangler.workers-ai.jsonc
cd ../line
npx wrangler deploy --env line
```

Mac の統合試験で有効な端末の会話・状態取得、別端末からの返答照会の拒否、無効化した端末の拒否、既存 LINE の連絡先取得・同期を確認した。本番では会話セッション、連絡先、同期の各ルートがトークンなしで401を返した。実機トークンによる本番接続は、端末の API クライアントをつないだ段階で確認する。
