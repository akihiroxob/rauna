# ミルナ Worker と端末の接続契約

2026年12月19日、P0-6a

## 接続先と認証

既存の LINE Worker を端末の接続先として使う。

```text
https://rauna-line.house-of-okayama.workers.dev
```

従来の端末トークンを `Authorization: Bearer <token>` で送る。LINE Worker が D1 の有効な端末と照合し、認証済みの端末 ID を Cloudflare の名前付き Service Binding で非公開のミルナ Worker に渡す。端末トークンと LINE の連絡先はミルナに渡さない。端末ごとに独立した SQLite-backed Durable Object を用意する。ミルナのモデルは Workers AI の Gemma 4。 [Service Binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/)

初回接続時は日本の現在日付に対応する共暦の朝7時（7時より前は前日の朝7時）から検証用の初期世界を作る。その後は日本時間の暦と同じ基準から計算した世界時刻へ追いつく。初期世界は朝食の検証用設定を使う。端末を閉じている間も DO の Alarm で30分ごとに生活を進める。

## 利用できる API

| メソッド | パス | 用途 |
| --- | --- | --- |
| GET | `/v1/rauna/session` | 現在の生活状況 |
| POST | `/v1/rauna/chat` | テキスト会話 |
| GET | `/v1/rauna/chat/{requestId}` | 保存済みの返答の照会 |

セッションの応答には `worldNow`、`cursor`（処理済み時刻）、`caughtUp`、`location`、`activity`、`emotions`、`phase` が入る。時刻は世界時刻の秒数。`activity` は実行中の操作名または `sleep`、`idle`。学校にいる場合は `location` が `school` になる。`caughtUp=false` のときは処理済み時刻の状態を返す。

テキスト送信の本文は JSON とする。

```json
{
  "conversationId": "UUIDv4",
  "requestId": "UUIDv7",
  "text": "こんにちは！"
}
```

会話 ID はコンパクトを開いた会話ごとに作る。送信 ID の時刻部には実際の UTC 時刻を使い、再送時は同じ ID と本文を使う。応答は `requestId`、`status`、`occurredAt`、完了時の `reply.text` と根拠 ID。状態は `pending`、`processing`、`completed`、`failed`。処理中は HTTP 202、完了済みの応答は200。無効な認証は401、異なる本文での同一 ID 再送は409、他端末の送信 ID の照会は404。

## P0-6b で接続する音声 API

端末側の録音・表示の実装に合わせて以下の契約を使う。ゲートウェイの認証と転送は用意済み。ミルナ側の Whisper 実行と音声 API の実装が残っており、現時点の音声ルートは HTTP 503 `VOICE_UNAVAILABLE` を返す。

- POST `/v1/rauna/voice`。Content-Type は `audio/wav`、`X-Request-Id` は UUIDv7、`X-Conversation-Id` は UUIDv4。
- WAV は16kHz、モノラル、PCM16、最大15秒。標準44バイトヘッダーを含む最大480044バイト。
- GET `/v1/rauna/voice/{requestId}` で処理状況・文字起こし・返答を取得する。再送は同じ送信 ID と音声を使う。

Worker 内には音声ハッシュを記録する `beginTranscription` と、文字起こしを会話に登録する `acceptTranscript` がある。実際の音声の検証、Whisper への接続、状態照会の応答形式の確定は P0-6b で行う。

## 配備と確認

ミルナを先に非公開で配備し、既存の LINE Worker にサービスバインディングを追加した。D1 のテーブルと端末トークンはそのまま使う。

```sh
cd workers/milna
npx wrangler deploy --config wrangler.workers-ai.jsonc
cd ../line
npx wrangler deploy --env line
```

Mac の統合試験で有効な端末の会話・状態取得、別端末からの返答照会の拒否、無効化した端末の拒否、既存 LINE の連絡先取得・同期を確認した。本番では会話セッション、連絡先、同期の各ルートがトークンなしで401を返した。実機トークンによる本番接続は、端末の API クライアントをつないだ段階で確認する。
