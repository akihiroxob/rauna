# RAUNA — 音声会話・接続 UI 実装仕様

2026-12-17 / 初期版提案 / `RAUNA_IMPLEMENTATION_SPEC.md` の補足仕様

本書は Main からの音声会話、Whisper、LLM、起動・Deep Sleep 復帰、画面状態と通信契約を定義する。世界・認知・永続化の仕様は親仕様に従う。MUST は既存合意または整合性のための必須条件、DEFAULT は今回の提案（実機検証で変更可）。実機、現行リポジトリのソース、過去の画面 SVG はこの作業では照合していない。既存 UI の C 案（ミルナ自身がつながる窓）、深緑・金色、円形 466×466、スワイプ、時計・LINE 通知・設定を維持する。イラストは Visual Design の参考で、既存のミルナ 3D モデルを置換しない。

## 1. スコープ

- MUST: 音声入力、日本語文字起こし、テキスト返答。TTS/スピーカー出力は今回の対象外。
- MUST: LLM は言語理解・言語化に限定。生活シミュレーションを LLM で代替しない。Whisper は ASR（Automatic Speech Recognition）専用。
- MUST: ESP32-S3 は録音・送信・描画を担当。Cloudflare Worker が ASR/会話を処理する。端末に AI API の秘密鍵を入れない。
- DEFAULT: 1 回タップして録音開始、もう一度「送る」をタップして終了・送信。押し続けない。録音中だけマイクを有効化する。
- DEFAULT: 送信は 1 操作で完結（文字起こし確認を毎回必須にしない）。認識された発言は待機/返答画面に短く表示し、誤認識は次の発言で訂正できる。将来、確認モードを追加可能。
- MUST: 会話と LINE のメッセージ送受信を混同しない。ミルナとの会話は LINE push の課金対象となる通信に流さない。

## 2. Visual Design

### 2.1 共通

- 論理解像度 466×466、中心 (233,233)、半径233。回転補正は既存ディスプレイドライバ/入力座標変換に統一。以下の座標は補正済み論理座標。
- 円周外は黒。外周に控えめな金色の細線と曲線装飾、基調は深緑。既存 SVG と色を優先し、下記は新規画面の参考値。
- 背景 #102D26、パネル #173D32、金 #D8B674、本文 #F4ECD9、補助文字 #C4CEBB、録音アクセント #DE857A。本文に金色を多用しない。
- 文字は日本語 24–28 px、補助 18–20 px を初期値に、実機で判読性を確認。タッチ領域は直径64 px以上を目安。装飾はタッチ対象でない。
- Wi-Fi/電池/未読表示は既存 UI と共存。無線未接続時のマイクは無効＋理由表示。日本/ラウナ時刻、エラ文字、既存画面遷移は既存ルール優先。
- 吹き出し・操作部は円周でクリップされないこと。固定矩形の四隅を円内に収める。画面ごとに異なる安全領域を計算。例えば y=360 なら左右限界は概ね38〜428（余白は別途）。
- 日本語フォントは既存の字形・ライセンスを優先。LLM 応答の未知漢字に備えて代替字形/ひらがな化を検討。絵文字を必須としない。

### 2.2 6つの基本画面

| ID | 画面 | 表示 | 操作・遷移 |
|---|---|---|---|
| V00 | 接続中 | 金の光環＋小さな窓のシンボル、中央「ラウナに」「接続中…」。下部に段階表示「通信を準備中」など | 接続成功で V01、失敗で再試行/設定。初回起動・Deep Sleep 復帰共通 |
| V01 | Main | 既存のミルナの3D生活画面、背景は現在の場所。下中央に金枠の丸いマイクボタン、時刻/既存状態表示を残す | マイクを1回タップ→V02。既存スワイプは維持 |
| V02 | 録音中 | 「おはなし中」、実際の入力レベルに応じた波形、経過時間 00:04 / 00:15。下部に「やめる」「送る」 | やめる→破棄して V01。送る→録音停止・V03。上限到達時は停止して選択を待つ |
| V03 | 送信・文字起こし中 | 細い金色の光環/進行インジケータ、「送信中…」→「ことばを聞いてる…」 | 認識成功→V04、失敗→V06。架空の進捗率は出さない |
| V04 | 返答待ち | ミルナの考える表情/待機アニメ、下に「ミルナが考え中…」。認識した短い発言を控えめに表示 | 結果取得→V05。待ち時間上限で再確認可能 |
| V05 | 返答 | ミルナを上側に残し、下側に深緑または淡いクリームの吹き出し。日本語大きめ、ページ番号、次ページ/マイク | タップで文字送り・次ページ、最終ページからマイクで次の発言、戻るで V01 |
| V06 | エラー/オフライン | 「うまくつながらなかったよ」「もういちど」等、失敗段階に対応した短文 | 再接続、結果再取得、録り直し、設定/戻る |

Visual Design の参考画像は別添の6画面ボード（V00〜V05）。V06 は共通コンポーネントで実装する。画像内のキャラは仮、生成画像の文字や座標より本書の UI 契約を優先。

### 2.3 レイアウト基準（DEFAULT）

- V00: リング中心 (233,190)、半径75〜90。接続文 y=265〜322。補助表示 y=350。初回設定済みでない場合は既存 Wi-Fi 設定へ。起動ロゴだけで無限待機させない。
- V01: キャラ/部屋は既存 Main のまま。マイク中心 (233,365)、視覚直径64〜72、タッチ直径80。ラウナ/日本時刻は既存の下部レイアウトを優先し、マイクの下に置く場合は y=414 周辺。衝突時は既存の余白を見て再調整。マイクは未読通知やスワイプのジェスチャー開始領域と重ねない。
- V02: タイトル中央 y=100、波形 x=100〜366, y=155〜235、経過時間 y=265、キャンセル中心 (147,338)、送信中心 (319,338)。ボタンの直径/幅は約76〜100。録音の明示は色だけに依存しない。
- V03: 中央の小さな環、状態文 y=260〜320。再送連打防止。録音インジケータを消す（録音は停止済み）。
- V04: キャラを中心 (233,175) 付近に配置、認識された発言を y=280〜318 付近に短く表示し、長文は省略またはスクロール。処理待ちの文字 y=345。
- V05: キャラの顔・上半身を上部に縮小配置。吹き出し x=65〜401, y=235〜354（丸角、余白16）、文字は左揃え。例「朝はリンゴを\n食べたよ！\nすごく甘かったの。」。ページ送り x=233 y=380、次のマイクは下側の安全領域内、または最終ページでページ送りをマイクに切替。最大行数は実測フォントで決定。吹き出しはミルナの発話と分かる小さな尾を付ける。

### 2.4 文字表示

LLM が返す文章を端末で折り返してページ分割。文字の途中で UTF-8 を切らない。日本語禁則処理、改行、句読点を優先。低学年向けに短文・やさしい漢字を基本とする。返答本文を省略せずページで閲覧可能にする。DEFAULT は 1ページ2〜3行、全体最大120日本語文字程度を目安（サーバーで検証し必要なら再生成）。タイプライター表示は任意、約30文字/秒、タップで即時表示。自動で消さない。TTSは不要。

## 3. 状態遷移

```mermaid
stateDiagram-v2
  [*] --> Connecting: boot / wake
  Connecting --> Main: WiFi + device auth + session ready
  Connecting --> Offline: failure / timeout
  Offline --> Connecting: retry
  Main --> Recording: tap mic
  Recording --> Main: cancel / lid closed
  Recording --> Uploading: send
  Uploading --> Transcribing: server received audio
  Transcribing --> Thinking: transcript accepted
  Thinking --> Reply: response committed
  Reply --> Recording: tap mic
  Reply --> Main: back
  Uploading --> Error: network failure
  Transcribing --> Error: no speech / failed
  Thinking --> Error: timeout / failed
  Error --> Recording: record again
  Error --> Thinking: query existing request
  Error --> Main: back
```

接続と会話の状態は UI スレッドをブロックせずイベントで更新。送信フェーズはサーバーの実状態が取れる場合にのみ切り替える。通信中に無制限に待たない。蓋閉じ/Deep Sleep は既存の電源管理に従う。録音中の蓋閉じは送信せずキャンセル。送信確定後の蓋閉じはサーバー処理を取り消さず、復帰後に同一 ID の結果を取得。15秒上限に到達した場合は録音だけ停止し、V02で「送る」「やめる」の選択を待つ。自動送信しない。

## 4. 起動・復帰時の接続

1. LCD/タッチ・UIを初期化、V00を最初に描画する。Wi-Fi処理と並行して表示。
2. 既存保存済み Wi-Fi 設定で接続。NTP/既存時計同期が TLS に必要なら実行。証明書検証を無効化しない。
3. 既存のデバイス認証（Bearer Token）で Worker に接続、セッション/最新状態を取得。`advanceTo` で必要分を補完。長期未処理の場合は caughtUp=false を明示し、未完了状態を最新として見せない。
4. 未完了会話 ID があれば結果照会。最新のミルナの居場所/状態を適用し Main、または未読返答を表示。
5. Wi-Fiなし/認証失敗/サーバー障害を区別。DEFAULT 15秒程度でエラー画面へ（実測で調整）。オフラインでは時計や既存のキャッシュ画面は使えるが、会話できない理由を表示。再試行・Wi-Fi設定への遷移。

## 5. 音声処理・LLM の境界

```mermaid
sequenceDiagram
  participant E as ESP32-S3
  participant W as Worker API
  participant S as Speech Adapter
  participant D as Rauna Durable Object
  participant L as LLM Adapter
  E->>E: 録音 (PCM / WAV)
  E->>W: HTTPS audio + requestId
  W->>W: 認証・サイズ/形式・重複確認
  W->>D: request登録、処理権取得
  W->>S: transcribe(audio)
  S-->>W: 日本語テキスト
  W->>D: transcript確定、会話イベント登録
  D->>D: advanceTo / 関連Activity・Memory検索準備
  D->>L: understand(text, recent)
  L-->>D: 構造化入力
  D->>D: Grounding / Response Planning
  D->>L: verbalize(plan)
  L-->>D: text + fact IDs
  D->>D: 検証・会話経験・Memory・返信commit
  E->>W: GET request status
  W->>D: 保存済み結果
  W-->>E: transcript + reply
  E->>E: 吹き出しに表示
```

### 5.1 端末の録音

DEFAULT: 16kHz/16bit signed little-endian/mono PCM、WAV (RIFF/WAVE) に包む。15秒上限は480,000 bytes + WAVヘッダー、PSRAM利用を優先。I2S/PDM等の実際のマイク接続、既存音声ドライバ、サンプルレートはボード資料と現行 firmware を調査。必要なら安全にリサンプル。録音中だけ波形/RMSを計算し、UIタスクとは分離する。無音/短すぎる録音を拒否する初期閾値は実測。生音のFlash保存、音声のバックグラウンド収集はしない。送信待ちRAMは上限を設け、成功・キャンセル・エラー後の明示的破棄・スリープで消す。

### 5.2 Speech adapter

第一候補：Workers AI `@cf/openai/whisper-large-v3-turbo`、`task: "transcribe"`、`language: "ja"`。モデルIDは環境変数で切替可能。音声は adapter で必要な形式（公式例のbase64）へ変換。デバイスからWorkerへの送信はバイナリを優先し、base64は不要。現行モデルスキーマとWAV受理可否を合成音声テストで確認。Whisperの出力を検証し、無音・空文字・不正型を会話へ渡さない。Whisperの認識文字は事実の保証ではなく、LLMの構造化入力として扱う。

```ts
interface SpeechRecognizer {
  transcribe(audio: Uint8Array, options: {language: 'ja'; mimeType: 'audio/wav'}):
    Promise<{text: string}>;
}
// 実装例（公式スキーマ・Wrangler 型定義に合わせて調整）
// await env.AI.run(modelId, {audio: base64, task: 'transcribe', language: 'ja'});
```

### 5.3 LLM adapter

親仕様 §7 の `LanguageAdapter`（understand / verbalize）を再利用。Workers AI を第一候補とする。具体的なモデルIDは日本語・構造化出力・速度・費用で選定し、固定しない。必要な Activity / Memory / Belief / 現在の状態 / 直近会話のみを取得し、世界の隠れた事実・全ログ・分析履歴を渡さない。JSON Schemaによる応答検証、根拠ID、失敗時のフォールバックを維持。LLMにDBを直接更新させない。音声ASRをLLMとして扱わない。

## 6. API 契約（DEFAULT、新規パス案）

現行の `/v1/sync` や LINE API を壊さない。既存 API の認証・命名に合わせ、以下は追加案。TLS 必須。`requestId` は端末で生成し再送でも同じ値、端末IDでスコープ。全 API で所有権を確認。APIキーを端末や公開 docs に入れない。

| Method / path | 役割 |
|---|---|
| GET `/v1/rauna/session` | 接続、認証、同期状態、表示用生活状態、未完了リクエスト |
| POST `/v1/rauna/voice` | WAV本体 + `X-Request-Id` を送信。Content-Type audio/wav。既存なら保存済み状態を返す |
| GET `/v1/rauna/voice/:requestId` | 処理状態、文字起こし、返答の取得 |

POSTの処理を無期限にバックグラウンド化しない。原音を永続化しないため、ASR 完了・transcript 永続化前に終了した処理は同じ音声を端末から再送できる設計とする。初期実装では POST は ASR を完了して transcript と会話イベントを確定してから 202 を返す。その後は既存の Runtime / DO Alarm など永続イベント処理で会話を進める。ASR中の通信断では同一IDを照会し、必要な場合のみ再送する。スリープで原音が消失した場合は録り直し。単なる `waitUntil` に長時間の会話の成功を依存させない。

```json
{"requestId":"voice-001","status":"thinking","transcript":"今日何してたの？"}
```

```json
{"requestId":"voice-001","status":"completed","transcript":"今日何してたの？","reply":{"messageId":"msg-002","text":"朝はリンゴを食べたよ！"}}
```

status: `uploading` は端末ローカル、サーバーは `transcribing` / `thinking` / `completed` / `failed`。失敗時は `errorCode` (`NO_SPEECH`, `INVALID_AUDIO`, `REUPLOAD_REQUIRED`, `TEMPORARY_FAILURE` 等) と再試行可否。GETは進行を推測しない。DEFAULT: GETポーリング1秒から開始、待ち時間に応じてバックオフ。APIタイムアウト/再試行上限は実測。429を尊重。

## 7. 永続化・整合性

- 親仕様の `messages` / `pending_events` / `simulation_commits` / `agent_activities` / `memories` を再利用。音声そのもののテーブルは作らない。受信IDと結果IDの対応、ASR処理権、期限、認識後の会話イベントへの遷移は pending_events の型追加または既存管理属性で表す。既存スキーマで保証できなければ物理設計を明記する。
- ASR前の request は本文を捏造して messages に登録しない。文字起こし確定時に incoming message と pending conversation event を原子的に登録。会話の実効時刻は親仕様の単調性・遅延処理方針に従う。ASR待ちの間、世界を不必要に停止しない。会話イベントが確定してからは親仕様の処理順序制約を適用。
- 返答本文、会話による学習、記憶、完了フラグを原子的に保存。再試行時は保存済み応答を返し、同じ発言を再学習しない。外部API await中はSQLトランザクションを保持しない。lease/fencing/expected commit 検証を親仕様どおり実装。
- 原音は端末/Workerの処理用メモリだけに保持。R2、D1、ログ、分析基盤に保存しない。発言テキストは既存の保持期限（初期案30日）と削除機能に従う。認識された発言は testimony として扱い訂正可能。公開 docs には実際の子どもの発言・個人情報を入れない。

## 8. ディレクトリ構成

過去合意：単一のモジュラーモノリス Worker。以前の `workers/speech` 独立デプロイ案は採用しない。過去の物理配置は `workers/line`（既存 LINE Worker）、統合先の提案は `workers/server`、別の設計資料には `workers/rauna` とある。名前の競合を増やさないため、以下は `workers/server` を最終配置とした案。既存 `workers/line` をそのまま統合先にする方が安全ならそちらを採用し、事前に報告。実際の Git tree 未確認。新規 Worker を無条件に作成/デプロイしたり、既存Webhook URL/D1 binding/認証を破壊しないこと。

```text
rauna/
├── docs/architecture/
│   ├── RAUNA_IMPLEMENTATION_SPEC.md
│   ├── RAUNA_VOICE_UI_SPEC.md
│   └── rauna_architecture.html
├── firmware/                     # Rust + ESP-IDF（既存構成優先）
│   └── src/
│       ├── ui/
│       │   ├── main_screen.rs
│       │   ├── connection_screen.rs
│       │   ├── conversation_screen.rs
│       │   └── text_layout.rs
│       ├── audio/
│       │   ├── recorder.rs
│       │   └── wav.rs
│       ├── network/
│       │   ├── connection.rs
│       │   └── rauna_client.rs
│       └── conversation/
│           └── state.rs
└── workers/
    ├── line/                      # 既存。移行までは保持
    └── server/                    # 最終的な単一 Worker（提案）
        ├── package.json
        ├── wrangler.jsonc
        ├── src/
        │   ├── index.ts
        │   ├── api/
        │   │   ├── device.ts
        │   │   └── voice.ts
        │   ├── line/              # 既存連携モジュールを移植/再利用
        │   ├── world/
        │   ├── cognition/
        │   ├── learning/
        │   ├── memory/
        │   ├── simulation/
        │   ├── conversation/
        │   │   ├── service.ts
        │   │   ├── understanding.ts
        │   │   ├── grounding.ts
        │   │   └── response-planning.ts
        │   └── infrastructure/
        │       ├── speech/
        │       │   ├── recognizer.ts
        │       │   └── workers-ai-whisper.ts
        │       ├── llm/
        │       │   ├── language-adapter.ts
        │       │   └── workers-ai.ts
        │       ├── persistence/
        │       └── durable-object/
        └── tests/
```

Speech/LLM はインフラadapter、会話ドメインはベンダー非依存。モジュール間は関数/型の契約で接続し、内部HTTPを作らない。既存LINEのD1と生活シミュレーションのDO SQLiteは異なる責務のまま維持可能。移行は既存実装を壊さない順番で行う。wranglerの AI binding `"ai": {"binding": "AI"}` は公式と既存設定を確認して追加。モデル名の切替は設定で行う。

## 9. 実装順序と受入条件

1. 既存 UI、マイク/I2S、Wi-Fi/電源管理、Worker/LINE、親仕様を確認。接続画面と状態機械を stub で動かす。
2. 実機で録音・RMS・WAVの形式/サイズ/上限を検証。蓋閉じ、キャンセル、録音停止を確認。
3. Worker Speech adapter と合成日本語音声を使って ASR を検証。認証、入力制限、無音、通信切断、再送のテスト。
4. LLM stub / 実モデルを順に接続。状態照会、会話の根拠、重複学習防止、lease期限切れを検証。
5. Main と返答画面の統合。文字折返し・ページ送り・長文・未対応文字、画面円周のクリップ、スワイプ競合を確認。
6. 起動・Deep Sleep復帰・オフライン・ASR中/LLM中に蓋を閉じる・再接続での応答復帰を実機で確認。バッテリー/処理時間/通信量/ASR成功率を測定。

受入条件：起動/復帰で接続表示がすぐ出る、Mainから1タップで録音を始められる、録音中であることが明確、取消で送信しない、送信・返答待ちを区別、同一IDは一度だけ会話経験を確定、実際の生活に基づく日本語の返答が全ページ読める、既存LINE/時刻/設定UIを壊さない、原音を永続化しない。

## 10. 参考・未確認項目

- Cloudflare Workers AI Whisper large v3 turbo: https://developers.cloudflare.com/workers-ai/models/whisper-large-v3-turbo/
- 公式ASR実装例: https://developers.cloudflare.com/workers-ai/guides/tutorials/build-a-workers-ai-whisper-with-chunking/
- 親仕様: `RAUNA_IMPLEMENTATION_SPEC.md` §7, §8, §9。
- 未確認：実際のrepo/マイクドライバ・回転・既存Mainの座標、ASR WAV互換性と速度、LLMモデル、文字フォントとPSRAM空き容量、各タイムアウト、APIの物理実装。画面画像は設計案であり実機スクリーンショットではない。
