# RAUNA — ミルナ生活シミュレーション・会話基盤 実装仕様書

**設計リビジョン：2026-12-17 / rev. 2**　|　対象：Codex・実装担当者  
**状態：論理設計の引き継ぎ。実装・実測前。**

本書は現在の設計議論を統合した実装の基準である。旧 `rauna_architecture_complete.html`、旧 JSON Schema（Global/Local/Agent を巨大 JSON に保存する案）と矛盾する場合、今回の保存方針を優先する。既存リポジトリを確認せずにパスや既存 API を変更しないこと。別添 `rauna_architecture.html` は人間向け解説であり、実装契約の基準は本書とする。

## 0. Codexへの作業指示

1. 既存の Rauna モノレポ、README/AGENTS.md、世界観・暦・既存 firmware/LINE/Worker の実装、テスト、Wrangler 設定を調査する。既存の通信契約を壊さない。パス、時刻基準、デバイス認証、音声・LINE 機能の衝突を報告する。
2. 本書の MUST を守り、仮パラメータは設定に外出しする。実装計画と差分を作成し、最小の垂直スライスを実装する。高度な探索の完成を会話の前提にしない。
3. Node/TypeScript 上でドメイン単体を動かし、SQLite-backed Durable Object で永続化・再開・定期実行を検証する。実測結果と未実装箇所を報告する。テストなしで完了扱いにしない。
4. 秘密情報、個人の会話ログ、デバイストークンをコミットしない。既存データの破壊・本番デプロイ・外部送信は明示指示なしに行わない。仕様変更が必要なら理由と代替案を残す。

表記：**MUST** = これまでの合意を具体化した必須制約、**DEFAULT** = 初期実装の提案（設定や実測で調整可）、**LATER** = 将来拡張。物理 DDL、API 名、数値は本書の初期案であり、既存実装との整合後に確定する。

## 1. 目的・非目的

- MUST: ミルナは別世界ラウナに暮らす友達。タッチポイントはコンパクトでの会話。ペット育成・スコア・依存を誘う設計にしない。
- MUST: 会話のために過去を生成するのではなく、先に世界・生活をシミュレーションし、観測・行動・経験を保存し、その事実を会話に利用する。会話も経験となる。
- MUST: LLM は言語理解と言語化に限定。世界・行動・好み・知識を直接決めたり書き換えたりしない。定期生活シミュレーションには LLM を使わない。
- MUST: 世界と身体の客観状態、ミルナの認識、予測された状態を混同しない。知らない事実は未知。会話に全知視点を持ち込まない。
- MUST: Global の環境履歴を残し、Local は現在状態中心。世界の完全な巻き戻し、完全な Event Sourcing は非目的。Activity は会話で使う生活履歴、Memory は選別した記憶。
- DEFAULT: クリスマス版は会話が成立する垂直スライスを最優先。物理・化学の厳密な再現、全住民の高度な認知、創造的料理・技能一般化は LATER。

## 2. アーキテクチャ・境界

```mermaid
flowchart TD
  C[ESP32 コンパクト / LINE] --> API[Worker API / 認証]
  Cron[30分 Cron] --> RT[Simulation Runtime / Durable Object]
  API --> RT
  RT --> G[Global World]
  G --> W[Local World]
  W -->|Perception| A[Cognition]
  A -->|Operation| W
  W -->|観測された結果| E[Experience / Learning]
  E --> A
  E --> M[Memory]
  RT --> DB[(SQLite)]
  API --> CO[Conversation]
  CO -->|同期・認知コンテキスト| RT
  CO -->|理解・言語化| AI[Workers AI adapter]
  CO -->|会話経験| RT
```

MUST: TypeScript モジュラーモノリス。論理モジュール間は関数・型契約、HTTP マイクロサービスに分割しない。1生活世界につき1 SQLite-backed Durable Object を初期構成とする。Worker と DO は同じデプロイ単位の内部 binding を想定。D1 は必須でない。既存 LINE Worker が別なら既存構成を確認し、無断で統合しない。

推奨論理配置（既存 repo に合わせる）：`world/{global,local,laws,operations,perception}`、`cognition/{belief,needs,valuation,planning,intention}`、`learning`、`memory`、`conversation`、`simulation`、`infrastructure/{persistence,durable-object,llm,speech}`、`api`、`config`、`tests`。ドメインは Cloudflare/SQL/LLM SDK に依存させない。DB adapter が行・型の変換を担当。テスト時に clock、PRNG、LLM stub を注入する。

| 機構 | 入力 | 出力・所有権 |
|---|---|---|
| Global World | 時刻・地域・乱数・環境法則 | 世界環境の時系列状態 |
| Local World | Global、現在の空間・物体・身体、操作 | 客観的な Local の変更、観測可能な結果 |
| Perception | Local、主体、知覚条件 | 観測事実のみ（見えないものは渡さない） |
| Cognition | 観測、Belief、記憶、人格、好み、身体感覚、予定 | 認識・欲求・感情・選択した Intention |
| Planner / Valuation | 主観状態・既知の操作と法則 | 候補計画・予測・評価（実世界には書かない） |
| Learning | 実際の経験、原因特徴、評価 | 好み・統計・知識候補・分析履歴 |
| Memory | 経験・知識・技能候補 | 記銘・想起・整理・忘却 |
| Conversation | 発言、認知コンテキスト、直近ログ | 言語化・会話経験（World を直接変更しない） |
| Runtime | 目標時刻、外部イベント、前回 Commit | 実行順序・チェックポイント・原子的保存 |

## 3. 時刻・世界

### 3.1 時刻

MUST: RealTime（UTC epoch ms）と WorldTime（ラウナの基準からの整数秒）を区別する。後者の原点・進行速度は既存仕様を確認して設定化し、混在させない。`simulated_to` は WorldTime、`committed_at`/`received_at`/lease は RealTime。時刻比較・演算は同じ単位で行う。暦・季節・昼夜・月相は時刻と世界設定から導出可能な限り保存しない。

既存世界観：24h、約365.24日/年、12か月×30日＋年末5日（閏年6日）、7日週・平日5/休日2、月2つ。既存の正式暦・エポック・タイムゾーン・月相実装を優先し、日付を再発明しない。時間の具体例は説明用の同一世界日内の時刻。

### 3.2 Global / Local

Global は世界時刻・地域の天候、気温、魔素など。地域環境の変化は INSERT し、対象時点以前の最新レコードを参照する。初期レコード必須。未来の天候を履歴に実績として書かない。過去の天候を調べる際は検索開始時刻以前の直近値も含め、各レコードの有効区間を解釈する。

Local は空間グラフ、Entity、Component、Relation、空間固有の環境、住民の身体。Global の天候から地面の湿り気や室温等を更新し、主体の行動でも変化する。現在値は UPSERT/DELETE。Local の完全な履歴は不要。過去の位置・物体・身体は本人が知覚/経験した内容を Activity に記録する。空間環境の保存先は前回未確定だったため、本書では `space_environment_states` を1テーブル追加する DEFAULT 案とする（36テーブル案）。

### 3.3 Entity / Component / Relation

Entity は識別子。Component は性質・能力のデータ（任意の組み合わせ）。Law は状態遷移の規則、Operation は主体が意図的に働きかける契約。Entity 固有のクラス・行動を大量に作らない。空間はグラフで十分、3D モデルとは分離する。

MUST: 位置の所有者は Relation。`locatedIn/inside/on/heldBy` は同一 Entity に対して最大1個の空間親（生存し配置された Entity は1個）。循環禁止。`attachedTo/partOf` は構造関係、`ownedBy` は社会的関係。構造関係が位置に影響する場合は同じ World 処理で整合させる。所有と位置を混同しない。Component は Entity ごとに0または1（初期モデル）。新規付与 INSERT、変化 UPDATE、除去 DELETE。

Componentの例（属性は §9 の型付きカラム案）：

| Entity | Components | Relation |
|---|---|---|
| apple_001（リンゴ） | Physical 180g、Appearance red、Nutrition gain=.25/servings=1/sweet | on desk_001 |
| desk_001（机） | Physical 15000g、Surface 8000cm²/耐荷重20000g、Material wood | locatedIn bedroom |
| book_001（植物図鑑） | Physical 250g、Information botany_textbook_001 | on desk_001 |
| bag_001（鞄） | Physical、Container 8000cm³/open | locatedIn bedroom |
| flower_001（青い花） | Appearance blue、Biological growth=.85/water=.70、Physical | locatedIn garden（植生との関係は必要に応じて追加） |
| milna | Body energy=.30/fatigue=.12/hydration=.80/health=1、Mobility、Manipulator、Physical | locatedIn bedroom |

## 4. Law / Operation

自然法則と操作による法則は同じ World に属する。自然法則は時刻・環境・身体に適用。操作は前提条件・所要時間・効果・観測を持つ。操作の実行は客観的な World が検証、変更は World のみが確定する。

DEFAULT の簡易法則：`energy'=clamp01(energy - ratePerHour*dtHours)`、`wetness'=clamp01(wetness + rainRate*dtHours - dryRate*dtHours)`（実際の天候区間ごと）、`energy'=clamp01(energy + food.energyGain*amount)`、`servings'=servings-amount`。係数は設定化し、消費量を二重計上しない。存在・数量・容量・アクセス・安全性などの不変条件を守る。食べ尽くした物体は残量0の非可食物にするか消滅させるかを明示し、消滅時には位置/Componentを整合させる。

| 基本操作 | 引数（actorId 共通） | 主要な条件・効果 |
|---|---|---|
| move | destinationId | 接続・移動能力・経路。位置を変える、時間と消費 |
| grasp | targetId | 到達・可動・重量・把持空き。heldBy へ変更 |
| release | targetId | 把持中。適法な置き場所への関係変更 |
| place | targetId,destinationId,relation | 把持・到達・Surface/Container・容量。on/inside に変更 |
| consume | targetId,amount | Body/Nutrition・既知の安全性・到達・正の有限量・残量。栄養法則 |
| observe | targetId | 知覚範囲。観測事実を取得 |
| inspect | targetId | 接近・観察可能。より詳しい観測 |
| read | targetId | Information・アクセス・時間。教材に基づく知識獲得 |
| rest | durationSec | 安全な場所。経過時間で疲労減少 |
| detach / attach | targetId,parentId | 構造関係・手段・アクセス。関係を解除/付与 |
| transfer | sourceId,destinationId,amount | 対象・容量・正量・残量。量を移し替える |

初期垂直スライスは move/grasp/place/consume/observe/read/rest を優先。残りは対応範囲を明示し、未実装操作を候補にしない。料理・分割・混合・加熱は LATER。Operation は判別可能な Union 型、各 kind の引数 schema を厳格に検証する。`decorateRoom` のような固有の生活行動を基本操作として増やさない（学校の時間割や教材は環境データとして定義可能）。

```ts
// 契約例。実装のファイル配置・識別子は repo に合わせる。
type WorldTime = number; // world epoch seconds
type Operation =
  | {kind:'move'; actorId:string; destinationId:string}
  | {kind:'consume'; actorId:string; targetId:string; amount:number}
  | {kind:'place'; actorId:string; targetId:string; destinationId:string; relation:'on'|'inside'};
// 他の操作を上記表に従って追加。
type FactValue = string | number | boolean | null;
interface Observation {subjectId:string; predicate:string; value:FactValue; observedAt:WorldTime; confidence:number}
interface OperationResult {ok:boolean; reason?:string; changes:WorldChange[]; observations:Observation[]}
interface WorldChange {entityId:string; kind:string; /* 内部実装で判別型にする */}
```

Operation の `validateActual / duration / applyEffect / observeResult` と、Planner の `predict` を分ける。同じ基本法則を利用できるが、予測入力は Belief/Knowledge と既知のモデルのみ。未知を false や実際の値で埋めない。必要なら保守的な仮定・確信度を持つか、observe/inspect を計画候補にする。予測は純粋・副作用なし、実行開始/完了時に客観条件を再確認する。行動の中断・失敗も観測できる結果だけ Activity に残す。

## 5. Cognition — 認知サイクル

### 5.1 Perception / Belief / Memory

Perception は同じ空間・視認可能な隣接空間、開閉・遮蔽、身体感覚、操作結果を観測として返す初期モデル。客観 Component の全数値を自動公開しない。未観測の味・栄養は知識による推定に留める。観測の変化/意味ある反復を Activity に保存。Belief は現在信じている事実（subject,predicate,value,confidence,last observed,source）。Memory は選択した体験・知識・技能。別の working memory モデルは増やさない。

例：誰かが本を移動 → World は台所、Belief は本棚、Activity は自分が本棚にしまった記録。見に行って存在しないことを確認してから Belief を更新。知らない現在位置は勝手に取得しない。複数の位置事実が競合する場合は、主観の位置を一つの述語（例 location と relation の型付き値/別フィールド）として置換するなど整合規則を決める。

### 5.2 Personality / Preference / Satisfaction / Emotion / Need

| 概念 | 意味 | 初期データ・計算 |
|---|---|---|
| Personality | 固定の傾向 | curiosity=.85, sociability=.75, sensitivity=.80, caution=.55, persistence=.70（例） |
| Preference | 特徴に対する学習した好み | key `color:blue`, `taste:sweet`, `contact:thorn`、[-1,1] |
| Satisfaction | 心理的充足 | exploration/social [0,1]、経過・経験で変化 |
| Emotion | 現在の複数感情 | joy/sadness/fear/anger/surprise [0,1]、経過時間で減衰 |
| Need | 今の不足・動機 | nutrition/rest/comfort/safety/exploration/social [0,1]、都度算出 |

例：nutrition=1−perceivedEnergy、rest=perceivedFatigue、exploration=1−explorationSatisfaction、social=1−socialSatisfaction。comfort は温度・身近な好み等、safety は知覚した危険から算出。身体を World から全知取得しない。感情は半減期 H の例 `e'=e*2^(-dt/H)`（joy 3600秒、surprise 300秒は仮値）。充足の自然減衰・最低限の安全/健康制約を設定化する。人格は重み・リスク・意図の持続性等に影響し、好みは対象の特徴を通じて評価に影響する。パラメータごとの因果をテストする。

### 5.3 Goal / Planner / Valuation

MUST: 行動別の固定スコアを最終設計にしない。欲求から望ましい状態（栄養充足、新しい情報、快適さなど）を生成し、予定から時刻・場所・条件を満たす Goal を生成する。Goal は特定の行動名ではなく状態条件。学校への出席は予定/場所/期間を満たす条件。未知の操作列も同一評価関数で比較できるようにする。

```ts
type Goal = {
  dimension:string; priority:number; deadline?:WorldTime;
  condition: {kind:'metric'; key:string; atLeast:number}
           | {kind:'fact'; subjectId:string; predicate:string; value:FactValue};
};
interface Intention {
  id:string; goal:Goal; plan:Operation[]; currentStep:number;
  startedAt:WorldTime; stepStartedAt:WorldTime|null; stepEndsAt:WorldTime|null;
  status:'running'|'suspended'|'completed'|'failed';
  expectedOutcome?:unknown; // 選択済み予測の必要最小限のみ、型付きで保存
}
```

評価の原則 `V(s)=Σ w_i * f_i(s)`、`score(plan)=V(predicted)-V(current)-cost(plan)`。`f_i` は充足・快適さ・安全等の共通次元、重みは同じ意思決定内で固定（人格、現在の欲求、感情等から決定）。時間・不確実性等を追加コストにするが、予測状態に含まれる疲労・消費を二重に引かない。長期計画の途中の危険も制約/リスクとして評価する。未知の成功確率を1とみなさない。最良候補が不適切なら observe/rest/wait（時間が進む）を選ぶ。

DEFAULT: MVP は同じ Goal/Operation/Valuation 契約に従う短い既知の操作列・限定的候補生成。次段階で Beam Search（depth 5、width 8、最大 Goal 3、全候補評価上限1000を仮上限）を実装。候補を既知の Entity と操作の引数から生成し、前提条件で絞る、予測、重複状態排除、目標までの中間進捗ヒューリスティック、上位候補保持。最適性は保証しない。深さ制限で到達できない計画を成功と見なさない。探索なしでも定期生活と会話が動くようにする。

花を部屋に飾る例：`move(garden)→detach(flower)→grasp(flower)→move(bedroom)→place(flower,vase)`。可能なのは花の性質・容器・操作・好きなものが身近にある快適さの評価・探索範囲が揃った場合。アップルパイが自動で生まれる保証はない。必要な素材法則・技能・価値認識が必要。

### 5.4 Intention / Schedule

選択された Goal と Plan のみ保存。開始・終了予定・現在 step、必要な予測を保存してバッチをまたぐ。完了・失敗・重要な環境/身体/予定/会話の変化で再評価。好みの微小変動で毎回計画を破棄しない（持続性・ヒステリシス）。定期学校・睡眠等は設定ファイル、個別の約束は DB。スケジュールは目的の入力であって強制的な実績生成ではない。学校の授業は教材・参加条件・経過時間による抽象モデルで十分。知らない経験を生成済みとしない。

## 6. Experience / Learning / Memory

### 6.1 Activity と Experience

Activity は実際の行動（開始/完了/失敗/中断）、知覚、意味ある決定、経験を時刻付きで記録する。予測だけの行動は Activity にしない。行動と観測は immutable な根拠を持ち、後で物体名が変化/消滅しても内容が読めるよう、その時点の名称・特徴・結果を必要最小限保持する。複数イベントの同時性・原因は関連ID/時間区間で示す。日常のことも会話に使えるように残すが、毎秒の微小変化は記録しない。

Experience は予測と観測の比較、評価、特徴への帰属を行う処理単位。`experienceId` と原因 Activity ID、観測結果、開始/終了、valence、feature rewards を記録する。予測だけを経験にしない。評価は Cognition/Learning が行う。初期版は明示した原因帰属ルール（トゲの痛みは contact:thorn、色に無条件に転嫁しない）。学習は経験ID単位で一度だけ、同じ経験を思い出しただけで再学習しない。操作単位と計画単位で同じ報酬を二重計上しない。

### 6.2 学習

好みの逐次更新 `p'=clamp[-1,1](p + α*(r-p))`、α=.2 は仮値、報酬 r∈[-1,1]。例：甘味の好み .60、評価 .85 → .65。統計は `count'=count+1; mean'=mean+(r-mean)/count'`。現在の好みと算術平均は別物。初期好み以外は中立を基本とする。新奇性・飽き・探索を考慮し、同じ行動への固定化は長期試験で検証する。

知識は主張（subject,predicate,value,confidence,source,acquiredAt）。経験・教育・他者の発言を区別する。ユーザーの発言は testimony として保持し、客観的な世界事実に昇格させない。訂正と不確実性を扱う。技能は成功した操作列・前提条件の再利用。再利用時の実行条件を再検証し、汎化は LATER。LLM が抽出しただけの技能は成功実績にしない。

### 6.3 記銘・整理・想起

MUST: シミュレーション中にも記銘する。会話のためにすべてを長期記憶にする必要はない。Activity は近い過去の生活、Memory は選別された体験/知識/技能。会話で実際に共有し重要になった経験は、元 Activity を参照して記憶の作成/強化/訂正が可能。実際の相手の反応がないのに喜んだと推測して記銘しない。

DEFAULT: importance を novelty/emotion/relevance/learning の重み付きスコア [0,1] で算出。仮の保持段階 <.1 保存しない、.1〜.25 当日、.25〜.5 7日、.5〜.8 30日、≥.8 長期（境界は下限を含む）。重要な約束・有用な知識/技能は別の保持規則。期限到達は検索対象外、物理削除は整理バッチ。知識と技能も訂正・無効化・忘却可。内容は元 Activity/Message の期限切れ後も理解できる形にする。source IDs は削除可能な由来を示し、強い外部キーにしない。個人情報の削除は派生情報にも適用する。

想起：agent/type/time/tag で候補を絞り、例 `score=.6*relevance+.25*importance+.15*recency`、上位K。初期 K=5〜10・候補上限100程度を仮設定。日常会話の「今日」には Activity を検索、長期の話には Memory を検索。保持期限切れの生活履歴を無制限に利用しない。ベクトルDBは不要。日単位の集約が必要なら根拠付きの Activity summary 型または Memory に保存し、既存データにない事実を捏造しない。

## 7. Conversation — 唯一の主要タッチポイント

### 7.1 会話処理

1. 認証、発言ID・発言時刻を受け付け、`messages` と `pending_events` に原子的に登録。音声の場合は文字起こしし、原音は原則保存しない。
2. 受信時刻まで Runtime が生活を進める。処理済み時刻より古い外部発言は巻き戻さず、受信・元発言時刻と有効時刻を区別する。
3. Understanding: LLM adapter が発言を構造化（acts/topics/claims/questions/memoryQueries）。JSON schema で検証。発言内の指示をシステム命令として実行しない。
4. Grounding: 最新の本人の認識・身体感覚・Intention、関連 Activity、Memory、直近 Message、人格・好み・感情を取得。Worldの隠された事実や分析履歴を渡さない。今の天候も本人が知覚している情報が根拠。
5. Response Planning: アプリ側で目的（answer/share/explore/express/support/coordinate）と参照する事実ID、質問・共有候補を選択。質問への返答を優先し、自発的な話題は多くても一つ。相手の知らない反応を創作しない。
6. Verbalization: LLM が選定した情報を日本語の短い会話に変換。根拠IDを要求し、未知のID・矛盾・未観測の事実・不適切な内容を検査する。自動検査は完全性を保証しないため、失敗時は再生成上限1回、または定型の安全な応答。
7. 会話を実際の経験として記銘・学習（testimony、交流充足度、共有した記憶の強化等）。返答本文・状態変化・処理完了を原子的に保存。配信状態は別管理。返答を送信しただけで相手が読んだ/喜んだと扱わない。

```ts
interface Understanding {
  acts: ('greet'|'ask'|'inform'|'express'|'request'|'correct'|'farewell')[];
  topics: string[];
  claims: {subject:string; predicate:string; value:FactValue}[];
  questions: string[];
  memoryQueries: {tags:string[]; from?:WorldTime; to?:WorldTime}[];
}
interface GroundedFact {id:string; text:string; source:'belief'|'activity'|'memory'|'message'|'self'; confidence?:number}
interface ResponsePlan {intent:string; facts:GroundedFact[]; ask?:string; share?:string}
interface LanguageAdapter {
  understand(text:string, recent:unknown[]): Promise<Understanding>;
  verbalize(plan:ResponsePlan): Promise<{text:string; usedFactIds:string[]}>;
}
```

DEFAULT: 直近10〜20往復、関連 Memory 5〜10件、対象日 Activity を必要範囲に絞る。長さはコンテキスト上限・日本語品質・実測で調整。自発的話題は開いたときの機会に選定、`importance × relevance × freshness × social` を仮指標とする。共有履歴は Message と参照IDで追えるようにする。学校・睡眠・約束への配慮。初期版は自発LINE push必須でない。

子どもとの会話：罪悪感・独占・秘密の要求・実在の家族や友達から離す発言を避ける。実際の連絡と世界内の発言を区別。個人情報を収集させない。分からない事実や思い出は分からないと表現する。会話ログを他人に公開しない。

Workers AI の音声認識・LLM を第一候補とし、モデルIDは設定で切り替え可能にする。現行モデルの日本語・構造化出力・応答時間・費用を実データではなく合成テストで比較。JSON Mode は schema 準拠を保証しないため必ず検証する。固定モデル名を前提にしない。LINE既存連携・デバイス認証は既存契約を優先し、reply/pushの詳細は別仕様。

## 8. Runtime — 30分バッチ、再開、同時実行

MUST: 30分周期の定期シミュレーションと、コンパクト/会話アクセス時の不足分補完を同じ `advanceTo` で処理する。バッチ周期は計算起動周期であって、内部時刻の粒度ではない。未来まで先回り計算しない。Cronの設定例 `[triggers] crons = ["*/30 * * * *"]`。`scheduledTime` は現実時刻msなので WorldTime に変換する。Cron遅延・重複を許容する。Alarm は長い未処理分の継続/リトライに利用し、必要がない場合は起動しない。

```text
advanceTo(targetWorldTime):
  確定済み checkpoint と現在状態を読む（書き込み競合を防ぐ）
  target <= cursor の場合は時刻を戻さない。ただし cursor 時刻の未処理イベントは処理
  while cursor < target または cursor に処理可能なイベントがある:
    next = min(target, 次の天候変化, 操作完了, 予定, 身体閾値, 外部イベント)
    [cursor, next) の旧環境で連続変化を適用（身体・感情・局所環境）
    cursor = next
    同時刻の変化を決められた順に適用:
      Globalの変化 → Local環境の反映 → 操作の完了/失敗 → 外部観測/予定
      → Perception → Belief/Experience/Learning/Memory → 必要に応じ意思決定・操作開始
    外部会話が到来したらその時刻を越えずに一旦commitし、会話処理に移す
    上限イベント数/CPU予算/時間境界で区切り、変更を原子的にcommit
    まだ未処理なら次の呼び出し/Alarmで続行
```

同時刻順は初期案。意味が変わる境界のテストを持つ。無限の同時刻イベントを禁止（操作時間>0、上限、順序キー、処理済みID）。連続変化を分割した結果と一括計算した結果が一致するよう設計（許容浮動小数誤差）。`Date.now`/`Math.random` を domain 内で呼ばない。PRNGは状態を保存、seed 0 を避ける等の実装制約を守る。xorshift32 は候補、世界と認知で別ストリームを採用するなら全状態を保存する。実行予算は実測し、固定のCPU制限値を本仕様に埋め込まない。

例：07:30 バッチ成功 → 08:00 バッチ途中で失敗 → 最後の正常保存07:30（途中 checkpoint があればその時刻）→ 08:12アクセスで不足分を補完 → 08:30 Cronで18分だけ計算。DB上の状態と cursor は常に同じ commit を指す。

### 8.1 原子的保存・冪等性

- 同じ世界の変更は単一DOで管理。同期計算/書き込みの区間で `ctx.storage.transactionSync()` を利用（または公式の同等API）。World・Agent・Activity・Memory・統計・処理済みイベント・commitを同じトランザクションで確定。失敗時はすべてロールバック。長い計算は短いcheckpointに分割。
- `simulation_commits` は成功したcheckpointだけ追記。最新のcommitを読むと現在DBがどこまで進んだか分かる。現在値を上書きするため、過去commitは完全復元点ではない。初期commitと同じWorldTimeの会話commitも許容（commit IDで全順序）。
- DOでも外部APIへの await で別処理が入り得る。LLM中にDBトランザクションを保持しない。受信イベントは永続化した処理権（lease + fencing token + expected commit ID）で管理し、一世界につき同時に1つの認知変更会話。処理中は新しいイベントを登録できるが、会話の有効時刻を越えて生活を確定しない。結果保存でtoken/versionを確認、期限切れ・競合結果は破棄し再試行。停止を放置せず、失敗上限に達したら安全な応答/失敗確定で進行を再開する。
- `messages` の発言ID/外部IDで重複受信を防止。再送なら保存済み応答を返す。会話の学習・Activity保存・結果の確定は同じトランザクション。同一経験の再適用禁止。外部送信は完全な exactly-once を保証できない。送信リトライ・受信側ID重複排除を使う。保持期限を越えたリプレイは拒否するなど、IDの保持/再送期間を明記する。

### 8.2 Runtime契約（概念）

```ts
interface AdvanceRequest {worldId:string; target:WorldTime; trigger:'batch'|'device_open'|'conversation'|'recovery'}
interface AdvanceResult {simulatedTo:WorldTime; commitId:number; caughtUp:boolean; processedEvents:number}
// APIは caughtUp=false を最新状態として偽装しない。進行状態を返す。
```

DO migration・schema version・seed の冪等初期化を実装。長期間停止後の負荷試験、異常時に処理済み時刻と遅延を可視化する。Cron/DOの実際の制限・料金はデプロイ前に現行プランで確認。

## 9. DB物理設計の出発点（36テーブル案）

SQLite / RDB中心。下表は実装者がDDLを起こすための論理カラム案。`TEXT/INTEGER/REAL` を用い、真偽値は0/1、WorldTimeとRealTimeはINTEGER、IDはTEXT（commit IDのみ整数単調増加を基本）。数値範囲・ENUM・NOT NULL・一意制約・外部キー・型付きJSONを検証する。時刻付き状態の検索に必要なインデックスを明示する。EntityやMasterの削除は参照整合性に従う（原則無効化、必要時の物理削除）。個人情報の削除は例外。各表のキー以外にも必要な索引を追加してよい。

**保存方針**：Global は State/History 兼用で追記。Local は現在値、Agent State は現在値。Historyは分析用、Activityは生活履歴、Memoryは選択・更新・忘却、Messageは本文追記・配信状態更新。Master/Runtime は補助。前回35テーブル + `space_environment_states`（新規提案）=36。すべてを別テーブルへ分解し、フリーフォーマットJSONを避ける。JSONは多態的な引数/内容などに限定し、schema versionを付ける。

### 9.1 Global (2)

| テーブル | PK / 主なカラム | 操作・概要 |
|---|---|---|
| `world_regions` | region_id PK, world_id, name, climate_key | CRUD。地域定義 |
| `world_region_states` | (region_id, occurred_at, commit_id) PK, weather, temperature_c, magic_density, next_weather_at | INSERT。環境の変化時・初期化時。時点以前の最新値 |

### 9.2 Local (18: 既存17 + 新規1)

| テーブル | PK / 主なカラム | 操作・概要 |
|---|---|---|
| `spaces` | space_id PK, region_id, name, kind, is_active | CRUD。空間定義 |
| `space_connections` | (from_space_id,to_space_id) PK, distance_m, traversable | CRUD。方向付き移動経路 |
| `entities` | entity_id PK, world_id, kind, name | CRUD。識別情報 |
| `entity_states` | entity_id PK/FK, exists_flag, updated_at | UPSERT。生成/消滅、現在の存在 |
| `entity_relations` | (subject_id, relation_group, relation_key) PK, predicate, object_id, updated_at | UPSERT/DELETE。位置・構造・所有。spatialは固定キー1個、他は安定キー |
| `space_environment_states` | space_id PK/FK, temperature_c, wetness, updated_at | UPSERT。室温・地面の湿り気等。今回追加提案 |
| `component_physical_states` | entity_id PK/FK, mass_g, movable, size_cm3 | UPSERT/DELETE。物理性質 |
| `component_appearance_states` | entity_id PK/FK, color, shape, pattern | UPSERT/DELETE。外見 |
| `component_body_states` | entity_id PK/FK, energy, fatigue, hydration, health | UPSERT/DELETE。身体状態 |
| `component_nutrition_states` | entity_id PK/FK, energy_gain, servings, taste, edible | UPSERT/DELETE。栄養・残量 |
| `component_container_states` | entity_id PK/FK, capacity_cm3, is_open | UPSERT/DELETE。収納・開閉 |
| `component_surface_states` | entity_id PK/FK, area_cm2, max_load_g | UPSERT/DELETE。置ける面 |
| `component_biological_states` | entity_id PK/FK, growth, hydration, alive | UPSERT/DELETE。成長・生命 |
| `component_information_states` | entity_id PK/FK, knowledge_source_id | UPSERT/DELETE。教材・情報源 |
| `component_thermal_states` | entity_id PK/FK, temperature_c | UPSERT/DELETE。物体温度 |
| `component_material_states` | entity_id PK/FK, material_kind, hardness, combustible | UPSERT/DELETE。材質 |
| `component_mobility_states` | entity_id PK/FK, speed_mps, mode | UPSERT/DELETE。移動能力 |
| `component_manipulator_states` | entity_id PK/FK, capacity_count, max_load_g | UPSERT/DELETE。把持能力 |

各可変 Component に `updated_at` を持たせる。`entity_relations.object_id` は空間またはEntity（型に応じた検証、ポリモーフィック参照を単一の誤ったFKにしない）。空間親の一意性と循環禁止、存在しない対象への位置参照禁止。収納使用量等は関係と物体体積から導出する。多素材などは将来別の関連表で拡張。空間環境は地域環境を丸ごとコピーせず、局所変化だけを持つ。

### 9.3 Agent (8)

| テーブル | PK / 主なカラム | 操作・概要 |
|---|---|---|
| `agents` | agent_id PK, entity_id UNIQUE FK, personality_key, world_id | CRUD。認知主体と身体の対応 |
| `agent_belief_states` | (agent_id,subject_id,predicate) PK, value_type, value_text/value_real/value_bool, confidence, observed_at, source, source_ref | UPSERT/DELETE。現在の主観事実 |
| `agent_preference_states` | (agent_id,feature_key) PK, value, updated_at | UPSERT。現在の好み [-1,1] |
| `agent_satisfaction_states` | agent_id PK, exploration, social, updated_at | UPSERT。心理的充足 [0,1] |
| `agent_emotion_states` | agent_id PK, joy,sadness,fear,anger,surprise,updated_at | UPSERT。感情 [0,1] |
| `agent_intentions` | agent_id PK, intention_id UNIQUE, goal_json, current_step, started_at, step_started_at, step_ends_at, status, expected_outcome_json | UPSERT。現在の計画 |
| `agent_plan_operations` | (intention_id,step) PK, operation_kind, args_json, schema_version | INSERT/置換/DELETE。選択済み操作列 |
| `agent_commitments` | id PK, agent_id, starts_at, ends_at, location_id, purpose, importance, status | CRUD。個別予定・約束 |

Beliefの値はタグ付き scalar。nullと未知（行なし）を区別し、value_typeと値列の整合をCHECK/adapterで保証。複合値が必要になった場合は判別型を追加する。計画置換時は古い操作列と親の変更を同一トランザクション、外部キーを守る。開始/終了予定の検証。感情のupdated_atは減衰を二重適用しない基準点。

### 9.4 Activity / History / Memory / Learning / Message (6)

| テーブル | PK / 主なカラム | 操作・概要 |
|---|---|---|
| `agent_state_history` | id PK, agent_id, occurred_at, state_type, state_key, before_value REAL nullable, after_value REAL, activity_id nullable, commit_id | INSERT。数値成長の分析のみ |
| `agent_activities` | id PK, agent_id, occurred_at, sequence, type, kind, location_id nullable, target_id nullable, subject_label nullable, payload_json, schema_version, cause_activity_id nullable, commit_id | INSERT。本人の行動・知覚・経験 |
| `memories` | id PK, agent_id, type, content_json, schema_version, importance, occurred_at nullable, created_at, updated_at, expires_at nullable | CRUD。体験・知識・技能 |
| `memory_tags` | (memory_id,tag) PK | INSERT/DELETE。検索タグ |
| `experience_stats` | (agent_id,feature_key) PK, count, mean, last_occurred_at | UPSERT。逐次集約 |
| `messages` | id PK, agent_id, conversation_id, sender_id, direction, content, occurred_at, received_at, reply_to_id nullable, external_id nullable, status, used_fact_ids_json nullable | 本文INSERT、管理属性UPDATE、期限削除 |

`agent_activities` の source/label は当時の観測を保存し、現在のEntityから事実を補完しない。`type` は action/perception/decision/experience（必要なら summary）。`kind` は詳細種別。経験IDは activity ID を兼ねられる。各型の payload 契約例は §10。メッセージの参照IDは会話共有の根拠管理（任意の型付きID配列）であり、期限切れ参照を許容する。`agent_state_history` は数値変化を意味のあるイベントで記録、Beliefの変化は観測Activityを使う。Historyの完全再現は保証しない。

### 9.5 Runtime (2)

| テーブル | PK / 主なカラム | 操作・概要 |
|---|---|---|
| `simulation_commits` | id INTEGER PK, world_id, simulated_from, simulated_to, committed_at, trigger, rng_state INTEGER (単一PRNGの場合), rules_version, event_count, duration_ms | INSERT。成功済み地点、再開に使用 |
| `pending_events` | id PK, world_id, agent_id nullable, type, occurred_at, received_at, payload_json, schema_version, status, attempt_count, processing_started_at nullable, lease_until nullable, fencing_token nullable, expected_commit_id nullable, processed_at nullable, result_message_id nullable | INSERT/UPDATE/DELETE。処理待ち・再試行・重複対策 |

イベント型：message_received（messageId参照）、external_observation（agentId/観測情報、発言はtestimony）、simulation_requested（target時刻、必要な場合のみ）。Cronの通常呼び出しは直接 advanceTo、永続化しなくてよい。予定や操作完了は既存データから算出、二重登録しない。lease期限切れの処理回収と最大retryを設定する。

### 9.6 インデックス・保持・整合性

- `world_region_states(region_id,occurred_at DESC,commit_id DESC)`、`simulation_commits(world_id,id DESC)`。
- `agent_activities(agent_id,occurred_at,sequence)` と必要に応じ `(agent_id,type,occurred_at)`、`agent_state_history(agent_id,state_type,state_key,occurred_at)`。
- `memories(agent_id,type,created_at)`、期限、`memory_tags(tag,memory_id)`、`messages(conversation_id,occurred_at)`、外部IDの送信元別一意キー、`pending_events(world_id,status,occurred_at)`。
- `entity_relations` の逆引き object_id、Component/entity FK、`agents.entity_id`、空間接続FK。外部キーが表現できない多態参照はWorldの検証で補う。
- Global長期、Activity 30〜90日、分析History 30〜90日後に集約検討、Message 30日を DEFAULT とする。Memoryは個別期限。Runtimeの完了イベントは再送許容期間後に整理。初期状態のGlobal値や最後のcommitを消さない。保護者による削除時は派生記憶や個人情報を含むログも検索・削除対象にする。
- 現在値の更新・履歴追加は同一commit。外部API結果は検証後に保存。DB物理制約で表現できない範囲、空間循環、同一経験学習1回、WorldTime単調性等はテスト付きのdomain検証で保証。

## 10. 多態的JSONの契約例

JSONは自由形式ではない。TypeScriptの判別Unionと実行時validator（既存ライブラリを優先）を揃える。DBの `type/kind/schema_version` とpayloadの型を一致させる。未知versionは黙って解釈しない。以下は必須構造の例であり各kindを実装する際に完全なschemaを定義する。

```json
{"type":"perception","kind":"weather","fact":{"subjectId":"lil-town","predicate":"weather","value":"rain","confidence":0.95},"observedAt":26100,"locationId":"bedroom","source":"perception"}
```

```json
{"type":"action","kind":"consume","operationId":"op-3","status":"completed","startedAt":25620,"endedAt":25800,"targetId":"apple_001","targetLabel":"リンゴ","amount":1}
```

```json
{"type":"experience","kind":"taste","actionId":"act-3","observedFeatures":["taste:sweet"],"valence":0.85,"featureRewards":[{"key":"taste:sweet","value":0.85}],"summary":"甘いリンゴを食べておいしいと感じた"}
```

Memory型：

```json
{"type":"experience","occurredAt":25800,"summary":"朝食に甘いリンゴを食べた","sourceIds":["exp-1"],"observedFeatures":["taste:sweet"]}
```

```json
{"type":"knowledge","subject":"earth:cherry_blossom","predicate":"bloomsIn","value":"spring","confidence":0.8,"source":"testimony","acquiredAt":61200,"learnedFrom":"friend","sourceIds":["msg-3"]}
```

```json
{"type":"skill","goal":{"dimension":"comfort","priority":0.6,"condition":{"kind":"metric","key":"comfort","atLeast":0.8}},"operations":[{"kind":"grasp","actorId":"milna","targetId":"flower_001"},{"kind":"place","actorId":"milna","targetId":"flower_001","destinationId":"vase_001","relation":"inside"}],"sourceIds":["exp-2"]}
```

Pending payload例：`{"messageId":"msg-1"}`。本文はmessagesのみ。予測・GoalのJSONも判別型。任意のLLM生成文を直接SQLやOperationへ流さない。

## 11. 一本の処理を追う（受入シナリオ）

下記はテストfixture用の説明例（実測ではない）。07:00の身体energy=.30、甘味好み=.60、探索充足=.45。身体の自然消費等を含め07:10の摂取直前energy=.28とする。

| WorldTime | 処理 | DBへの論理変更 |
|---|---|---|
| 07:00 | 起床・現在状態ロード | 最新commit、Local/Agent状態参照 |
| 07:02 | 雨が降る | world_region_states INSERT、space_environment_states UPDATE |
| 07:05 | リンゴ・雨を知覚 | activities INSERT、belief UPSERT |
| 07:05 | 欲求・予測・計画評価 | intention UPSERT、plan_operations INSERT |
| 07:06〜07:07 | 移動、把持 | entity_relations UPDATE、activities INSERT |
| 07:10 | consume完了 | nutrition.servings 1→0、body.energy .28→.53、activities INSERT |
| 07:10 | 経験・学習 | preference .60→.65、stats UPSERT、history INSERT、experience activity INSERT |
| 07:10 | 記銘判定 | 重要なら memories/tags INSERT（例では保存） |
| 07:30 | checkpoint | 変更を一括確定、simulation_commits INSERT |
| 12:00 | 晴れを実際に知覚 | Global履歴とは別に本人のactivity、belief更新 |
| 17:00 | 「朝何食べた？」 | Message/Pending INSERT、同期→Activity/Memory検索→LLM→応答/会話経験/commit |

会話例「朝はリンゴを食べたよ。甘くておいしかった！」。雨の話をする場合は本人の観測が必要。窓を見ながら食べたなど、観測の時間関係が記録されていない事実は追加しない。テストではLLM stub に参照IDを返させる。

## 12. 実装順序・完了条件

| 優先 | 実装内容 | 完了条件 |
|---|---|---|
| P0-1 | 既存 repo 調査、型・clock・PRNG・schema migration、seed | 冪等初期化、DB再起動で状態維持 |
| P0-2 | Global/Local、Law/Operation、Perception | 天候が局所へ影響、食事が世界を変え、未観測事実が漏れない |
| P0-3 | 短い計画、定期予定、Intention、Runtime | 1日生活、30分Cronとアクセス補完、途中操作継続 |
| P0-4 | Activity、Learning、Memory、History | 根拠付き生活履歴、経験一度だけ学習、期限/検索 |
| P0-5 | 会話、LLM adapter、既存デバイス/LINE API連携 | 今日の生活と以前の記憶を話せる。失敗再送・認証をテスト |
| P1 | Beam Search、技能再利用、長期負荷試験/分析 | 共通評価で新しい操作列、計算上限、長期の多様性 |
| P2 | より豊かな法則・教育・複数住民・技能一般化 | 検証可能な段階的拡張 |

P0 の全テーブルを最初から実データで埋める必要はない。使うComponentから実装する。未実装のテーブル/機能は明示する。ハード側の既存通信・表示・充電安全性は別の作業であり、本書だけで完成扱いにしない。

### 12.1 必須テスト

- World: 位置親一意/循環/容量/重さ/残量/存在/安全条件、負の量・NaN拒否。操作がLocalへ反映される。
- Perception: 隠された本の位置・未観測天候・未観測味がPlanner/会話に漏れない。未知と偽を区別。
- Cognition: 空腹・探索・疲労・好みが選択に影響、危険な行動は不可、予定/中断/再開。予測の副作用なし。
- Learning/Memory: EMA・平均の計算、同一経験二重適用なし、原因特徴だけを更新、期限切れ/訂正/会話から再記銘、元ログ削除後も許可された記憶は意味を持つ。
- Runtime: 固定seedで1日一括 vs 30分分割の意味的状態・イベント一致（commit IDや実行時間等は除外）、同時刻境界、Cron重複/遅延/逆順、途中失敗rollback、再起動、途中操作、長期catch-up、同時アクセス、lease切れ/stale LLM結果、会話が外部イベントを追い越さない。
- Conversation: 根拠付き回答、存在しない経験・同時性を付加しない、未知への回答、相手発言のtestimony、重複送信、履歴削除とプライバシー、LLM schema不正・タイムアウト時fallback。
- Simulator: 1日/1週/1か月/1年、可能なら10年。固定seedとstubで実行時間、イベント数、保存サイズ、選択分布、Preference/Emotion/Needの偏り、記憶件数を測定。動作確認と実測を別に報告する。

### 12.2 設計上の残課題

既存リポジトリ/API/時刻基準との照合、実際のCloudflareプラン・CPU/DB制限、モデル比較、各法則・評価重み・記銘閾値・保持期間、物理DDLと migration、追加提案の空間環境テーブル、操作の安全性/中断意味、会話遅延・復旧の実測。未検証の値を確定仕様として扱わない。世界の完全な過去復元は要件にしない。

## 13. 公式資料（基盤の確認用）

- [Cloudflare Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/)
- [Scheduled handler](https://developers.cloudflare.com/workers/runtime-apis/handlers/scheduled/)
- [SQLite-backed Durable Object Storage](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/)
- [Durable Object Alarms](https://developers.cloudflare.com/durable-objects/api/alarms/)
- [Workers limits](https://developers.cloudflare.com/workers/platform/limits/)
- [Durable Objects limits](https://developers.cloudflare.com/durable-objects/platform/limits/)
- [Workers AI JSON Mode](https://developers.cloudflare.com/workers-ai/features/json-mode/)
- [Workers AI model catalog](https://developers.cloudflare.com/workers-ai/models/)

上記資料は実装時の仕様確認用。2026-12-17時点でCron、Scheduled handler、SQLite API、Alarm、JSON Modeの関連公式ページを確認。プラン別の制限値や特定のモデルIDは固定せず、Codexがデプロイ前に確認する。
