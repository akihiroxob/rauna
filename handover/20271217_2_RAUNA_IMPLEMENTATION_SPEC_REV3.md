# RAUNA — 統合実装契約 rev.3

2026-12-17 | Codex / 実装担当者向け | 生活シミュレーション・認知・永続化・音声会話

## 0. この仕様の使い方（最優先）

本書を旧 `RAUNA_IMPLEMENTATION_SPEC.md` rev.2 の後継とする。旧HTML・旧JSON Schema・動画は理解補助に限り、実装契約として使用しない。音声UIの既存仕様も本書末尾に収録する。矛盾時は本書の章0〜14が優先。旧資料の矛盾を実装者の裁量で調停しない。

- **MUST**：合意済みの設計原則・整合性の必須条件。
- **BASELINE**：本書で具体化した初期実装仕様。数値やアルゴリズムは仮説でも、実装時に勝手に別方式へ変更しない。変更は計測結果、影響、代替案を記録して承認を得る。ユーザーが個別承認済みの値という意味ではない。
- **LATER**：初期版の必須実装に含めない。未実装機能は候補に出さない。
- **BLOCKER**：既存コード・機器・外部サービスとの照合が必要な箇所。推測で既存仕様を上書きしない。確認不能なら該当部分だけstubにして報告し、他の実装を進める。

実装者へ：まずAGENTS.md、既存repo、暦・時刻、Worker/LINE、firmware、テストを読む。実装計画には本書の章番号とテストIDを対応させる。物理パス変更、DB破壊、既存API変更、外部送信、本番デプロイを無断で行わない。設計変更は `docs/architecture/DECISIONS.md` に old/new/reason/test を記録し、ユーザーの承認前は既定仕様を維持する。仮データは本番データと分ける。実装した機能・未実装機能を明記し、テストなしで完了にしない。

### 0.1 達成すべきもの

ミルナはラウナに住む友達。タッチポイントは会話。話しかけられなくても、世界が時間に従い変わり、ミルナはそこで生活し、見聞きし、経験・学習・記憶形成を行う。会話は既に起きた事実に基づく。LLMは人生を生成するエンジンではない。ペット育成・スコア・依存を誘う仕組みは不要。

初期版は「学校、食事、休息、自由時間があり、今日の生活を話せ、前の会話や学んだことを覚えている」垂直スライスを優先。高度な創造、化学、魔法物理、複数住民の高度な認知はLATER。初期版も特定の名前の物体専用の行動コードは作らない。

### 0.2 今回の具体化と確認事項

変更せず維持：Global履歴INSERT、Local現在値、Agent現在値、Activity追記、Memory可変、History分析専用、Message本文追記、Runtime永続化。36テーブル（空間環境は旧rev.2で追加提案）。30分定期＋アクセス補完。同じ法則を予測と実行に利用し入力の知識境界を守る。Whisperで日本語認識、端末は文字返答、TTSなし。

今回選んだBASELINE：イベントフェーズ、数値法則、候補探索・評価、記憶検索、リトライ・予算、DDL・JSON型。後述の検証fixtureは合成データでラウナ正式設定ではない。BLOCKER：実repoの物理パス、正式エポック・暦・時刻倍率、気候設定、実機マイク・フォント・画面、LINE/認証契約、現行AIモデル・プラン制約。現行実装があればその契約を確認する。なければ本書の初期仕様を採用し、世界観設定の内容は勝手に事実化しない。

## 1. 構成と依存方向

```mermaid
flowchart TD
  CR[Cron 30min] --> RT[Simulation Runtime / World DO]
  DV[Device / Worker API] --> RT
  RT --> G[Global World]
  RT --> W[Local World]
  G --> W
  W --> P[Perception]
  P --> B[Belief / Experience]
  B --> L[Learning / Memory]
  L --> C[Cognition / Planner / Valuation]
  B --> C
  C --> I[Intention]
  I --> O[Operation executor]
  O --> W
  RT --> DB[(SQLite)]
  DV --> ASR[Whisper adapter]
  ASR --> RT
  RT --> CO[Conversation]
  CO --> AI[LLM adapter]
  CO --> L
```

MUST: TypeScriptモジュラーモノリス、生活世界ごとに1 SQLite-backed Durable Object (DO)。同一デプロイ内bindingで呼び出す。論理モジュール間は型/関数で接続し、HTTPマイクロサービスに分割しない。D1は生活世界DBに使わない。既存LINEのD1等は変更不要。FirmwareはRust + ESP-IDF。SpeechとLLMはinfrastructure adapter、BCを増やさない。

| モジュール | 所有するデータ・書込権 | 呼び出す相手 | 禁止事項 |
|---|---|---|---|
| Runtime | cursor、実行権、commit、外部イベント | 全ドメイン、Repository | LLMで生活を補完する、未来へ進む |
| Global | 地域環境履歴、気候遷移 | clock/config/PRNG | Agent状態更新 |
| Local | 空間、存在、Component、Relation、身体 | Law、Operation | Beliefを直接変える |
| Perception | 永続状態なし、観測DTO | Local read-only | 隠し属性の公開 |
| Cognition | Belief、Emotion、Satisfaction、Intention、Commitment | Memory読取、Planner、Valuation | Local変更、実行前に経験を保存 |
| Planner | 一時的な予測状態 | 既知Law/Operation predictor | ActualWorld、SQL、LLM、実行用乱数参照 |
| Learning | Preference、経験統計、分析履歴の変更 | Memoryへ候補を渡す | World変更、同じ経験再学習 |
| Memory | 選別記憶、タグ | Activity/Messageの許可済み内容 | 期限切れ記憶を検索結果に含める |
| Conversation | 応答計画、発言、会話経験候補 | Cognition公開読取、Activity、Memory、LLM | 客観World直接参照/変更、作話を経験にする |
| Persistence | SQL・型変換・トランザクション | Runtimeからのみ変更確定 | 独自に時間を進める、業務判断 |

全ドメインは同期・純粋な計算または明示された作業コピーに対する差分生成。SQL/Cloudflare SDK/LLM SDK/壁時計をドメインに持ち込まない。RuntimeのみがUnit of Workを組み立て、現在値の変更と履歴の追加を確定する。会話の外部API呼び出しだけは非同期。読み取りは確定済み状態または処理中の明示的作業コピー。予測用コピーを実世界の作業コピーと共有しない。

推奨論理構成：`world/{global,local,laws,operations,perception}`、`cognition/{belief,needs,valuation,planning,intention}`、`learning`、`memory`、`conversation`、`simulation`、`infrastructure/{persistence,durable-object,llm,speech}`、`api`、`config`、`tests`。物理パスは末尾の音声仕様参照。既存Workerの所在を確認するまでは別Workerを新設しない。

## 2. 時刻・イベント・バッチ

### 2.1 時刻契約

```ts
type RealTime = number;  // UTC epoch milliseconds, safe integer
type WorldTime = number; // ラウナepochからの整数秒、非負のsafe integer
type Duration = number; // 整数秒、正
interface TimeMapping {realAnchorMs: RealTime; worldAnchorSec: WorldTime; rate: number}
```

`worldAt(real) = worldAnchorSec + floor((real-realAnchorMs)*rate/1000)`。BASELINE rate=1。正式設定にある原点・倍率を優先し、実機時刻/既存実装と合わせる。設定不明の本番原点はBLOCKER。テストはrealAnchorMs=0, worldAnchorSec=0。世界日の開始を暦サービスが返す。`Date.now()` はAPI/Runtimeの入口でのみ読み、Domainへ渡す。ラウナの暦：24h、12×30日＋年末5日（閏年6日）、7日週、平日5/休日2、月2つ。閏年・曜日・月相の正式設定は既存仕様優先。暦・季節・昼夜は導出し保存しない。世界時計はcursorではなくworldAt(real)、cursorはどこまで生活計算を確定したか。

Cronは現実30分間隔 `*/30 * * * *`。Cron targetはscheduledTimeを変換し、実際の現在より先なら現在にclamp。遅延・逆順でも時刻を戻さない。アクセス時は受付時刻を変換して補完。会話の有効時刻は後述。単にコンパクトを開いたことは意図決定のトリガーにしない（実際の発言や観測機会を別途イベントとして受理した場合を除く）。

### 2.2 シミュレーション内部の時刻

30分は起動間隔であり、1ステップではない。時刻を次の意味あるイベントへ進める。旧環境は区間 `[cursor,next)` に適用、時刻nextの変化はその直後の区間に効く。以下の例：07:00曇り、07:15に雨 → 07:00〜07:15の地面は曇りの法則、07:15〜07:30は雨の法則。07:00〜07:30全体に雨を適用しない。

候補時刻：次のGlobal変化、Localの明示的な離散変化、操作完了、予定開始/終了、観測・意思決定の固定チェック時刻、外部イベント、記憶整理の日境界、target。BASELINE固定チェックは世界epoch基準の60秒境界（毎分）、活動中に必要な観測はこれに加え行動完了・天候/局所変化・外部入力時。身体の緊急閾値は毎分評価（連続根の厳密検出はLATER）。固定時刻を採用することでバッチの分割位置に依存しない。操作は最低1秒。次回時刻は現在より大きいものだけを選び、現在時刻の未処理イベントは別処理。

### 2.3 フェーズの全順序（MUST）

同じ世界時刻 t の処理順序は次の通り。前回開始した操作の完了と次の操作開始を混同しない。

```text
[前回 t0 から t までの連続変化：旧Global・旧Local・実行中Operationを使用]
  1. Global: tで予定された環境変化を適用
  2. Local: tのGlobalの影響と離散変化を反映
  3. Operation Complete: tで完了する以前の操作を実世界で再検証し、
       効果または失敗をLocalへ適用（ここがフィードバック）
  4. External Observation / Schedule: 外部観測、予定境界を処理
  5. Perception: 変化後の世界、身体、操作結果を知覚
  6. Belief: 現在の主観事実を更新
  7. Experience: 完了/失敗/知覚等の実経験を作る、予測と比較
  8. Learning / Memory: 感情・充足・好み・統計・記憶を更新
  9. Conversation Barrier: tで有効な会話を受信順に完了させる
 10. Cognition: 必要なAgentについて現在の欲求/状態評価→Goal→Planner
       →予測評価→Intentionの決定または既存Intentionの継続
 11. Operation Start: 次の基本操作を実世界で検証し開始・完了予定時刻を設定
 12. Commit: checkpointが必要なら差分とcursorを原子的に確定
  → 次のイベント時刻へ
```

ステップ1〜8は意味あるイベント時に実行。変化がなければ各関数はno-op。会話バリアでは9のみ停止可能。ステップ10は再計画条件を満たす時だけ計画生成、継続中は既存計画を維持。ステップ11は待機中・次のstep未開始時のみ。tで完了と予定開始が同時なら完了の実績を先に記録し、その経験と新しい予定を踏まえて次の意思決定をする。雨が降る時刻と屋外移動の完了が同時なら雨を反映した世界で完了判定。複数AgentはagentIdのコードポイント順に完了を適用、全完了後に知覚。複数地域はregionId順。外部イベントは永続のingress_order順。文字列比較はlocaleに依存しない。P0はミルナ1人が認知主体。

「現在時刻での操作開始」が身体や物体を変更することはP0で禁止。開始はIntentionに時刻と進捗を記録、実効果は完了時に適用。移動・食事の途中の位置や量は完了まで変更せず、表示には進行中Operationを使う。時間消費・休息の連続効果は途中で生じる。失敗・中断時は既に経過した時間の効果を戻さない。これにより同時刻の無限ループを回避する。

### 2.4 Runtime擬似コード（実装契約）

```ts
// これらは型・疑似コードであり、既存SDKへの直接コピペ実装ではない。
interface AdvanceRequest {worldId:string; target:WorldTime; trigger:'batch'|'device_open'|'conversation'|'recovery'}
interface AdvanceResult {simulatedTo:WorldTime; commitId:number; caughtUp:boolean; blockedBy?:string; processedEvents:number}
type Phase = 'settled'|'conversation_barrier';
interface Checkpoint {cursor:WorldTime; phase:Phase; commitId:number; rngState:number; rulesVersion:string}
```

```text
advanceTo(request):
  acquire exclusive synchronous world mutation turn; load latest checkpoint + working state
  target = max(cursor, min(request.target, observedWorldNow))
  if phase == conversation_barrier:
    if active conversation not resolved: return blocked (do not advance)
    process all pending conversation events effective <= cursor in ingress_order
    if any requires LLM: commit its barrier state, return blocked; driver resolves outside SQL
    run decision/start phases once, mark settled, commit if necessary
  while cursor < target OR due external event at cursor:
    if budget exhausted: commit only settled work; schedule recovery; return caughtUp=false
    if external event due at settled cursor:
      process new external input only (no repeat of natural/operation completion phases)
      observe, learn from new inputs, barrier if conversation, replan if needed; commit
      continue
    next = min(next genuine boundary > cursor, target)
    integrate old state over [cursor,next) once, set cursor=next
    if next is genuine boundary: run phases 1–8
    if conversation due: commit phase=conversation_barrier; return blocked
    if genuine boundary: run phases 10–11; set phase=settled
    if artificial target/checkpoint only: do not perceive, learn, or replan merely because of it
    commit when target reached, checkpoint budget reached, or before external await
  return caughtUp=(cursor >= target AND no due pending event AND phase == settled)
```

人工targetでの連続変化・感情減衰は実行するが、新規知覚、乱数、決定、記憶重要度の計算を発生させない。初期seed時はt0の意味ある観測・意思決定を一度実行し初期commitを作る。現在時刻に後から到着した新規外部入力のみ特別処理し、既存操作完了を再実行しない。新規入力のイベントIDを記録し処理済みを除外する。

### 2.5 予算、checkpoint、障害復旧

BASELINE 1 invocationあたり最大128意味ある境界、Planner総候補は各決定で最大1000、CPU予算の初期ソフト目安は実行開始から壁時計100ms（CPU制限そのものではない）。環境の制限より十分小さく設定し、計測後に調整。1境界処理は分割しない。長い経過は複数checkpoint、継続はDO Alarmで起動し通常Cronと同じ関数を使用。1境界自体が予算を超えたら無限再試行せずエラーとして計測、探索幅等を承認のもと調整する。壁時計チェックは境界後のみ、domainの判断やPRNGに使わない。Alarm登録とDB commitは別の障害点とみなし、次Cron/アクセスで必ず残りを検出する。catchUp未完了は端末へ明示。未処理分を省略して最新と表示しない。

SQLiteの単一transactionで、Global INSERT、Local/Agent UPSERT/DELETE、Activity/History INSERT、Memory/Stats、処理済みフラグ、commitを確定。例外時は全ロールバックし作業コピー破棄。長い計算・外部await中にSQL transactionを保持しない。SQLite-backed DOの同期transaction APIを利用。単一DOでもawaitで割り込みがあるため、非同期会話は§10のlease/fenceを使用。最新commitのcursorと現在値は常に同じ確定点。過去commitでLocal/Agentを巻き戻せるわけではない。

決定性：単一xorshift32、非ゼロuint32 seedを永続化。`x ^= x<<13; x ^= x>>>17; x ^= x<<5; state=x>>>0; return state/4294967296`。乱数消費は実際の意味あるGlobal変化等に限定。Plannerは乱数を消費しない。候補同点はcanonical key順。IDはバッチ番号に依存させない（§11）。連続変化は分割可能な線形clamp/指数減衰を用い、丸めは表示のみ、比較は許容誤差1e-9をテストの基準。世界の1日一括実行と30分分割の意味的状態・出来事は同じ（commit ID/実行時間等除外）。

## 3. Global World

Globalは地域環境のみを所有しミルナの行動に依存しない。時刻はRuntime、暦は設定から導出。`world_regions`に地域定義、`world_region_states`に初期・変化時の環境を追記。各履歴行は完全な地域環境スナップショット。過去の天候は時刻以前の最新行を取得し、次行まで有効。検索開始以前の直近行も取得する。会話はここを直接参照しない。

BASELINE合成気候モデル（実際の気候設定があれば設定のみ置換）：3時間ごとの固定世界時刻境界に各地域1回乱数を消費。u<.2ならrain、.2<=u<.5ならcloudy、残りclear。気温は設定基準18℃＋天候補正（rain=-3, cloudy=-1, clear=0）＋昼夜補正（06:00〜17:59=2、それ以外=-2）。昼夜の境界でも温度再計算、乱数は消費しない。magicDensityは初期設定0.7固定。正式世界観の気候はここで確定しない。初期天候cloudy、next_weather_atは次の3h境界。変化しない場合も次回時刻が変わるので行をINSERT。気温境界ではnext_weather_atを変えない。未来予測を履歴へ実績として書かない。fixtureでは明示イベントで07:02 rainなどを注入可能（テスト専用、prod PRNGと混ぜない）。

```ts
interface RegionState {regionId:string; occurredAt:WorldTime; weather:'clear'|'cloudy'|'rain'|'snow'|'fog'; temperatureC:number; magicDensity:number; nextWeatherAt:WorldTime}
```

## 4. Local World：客観状態と法則

### 4.1 Entity / Component / Relation

Entityは識別・種別・名前、entity_statesは現在存在するか。Componentは性質・能力のデータのみ。Entityごとに0〜1個の各Component。ないComponentはNULL行でなく行が存在しない。追加INSERT、変更UPDATE、除去DELETE。位置はRelationのみ所有。spatialグループで1親（locatedIn→space、inside/on/heldBy→entity）、構造attachedTo/partOf、社会ownedByは別。自分自身・循環・非存在親は禁止。実世界で存在し配置された物体は空間親1つ。heldBy/on/insideの親をたどって所属Spaceを決める。持ち物は主体の移動と共に所属Spaceが変わる。attachedTo/partOfは位置を直接表現せず、構造を変えるOperationが必要な空間親を整合させる。

消滅はexists_flag=0、関連Component・現在の関係を削除する。親消滅時に子を孤立させない：P0は子がいる消滅を拒否（子の移動を先に行う必要）。消費し尽くした単体食物は存在を消滅させる。活動・記憶には当時のラベルと内容を残すため、Entity masterは原則維持。過去のLocal完全復元は非目的。

Spaceはグラフ。移動先は到達可能なSpace ID。部屋内の机・リンゴは同じSpaceで到達可能とする（詳細座標・衝突はLATER）。接続は方向付き距離、通行可否。空間環境は `space_environment_states`（温度・湿り気）。屋外判定は `spaces.kind='outdoor'`。P0の空間種別は room/outdoor/school/road/other、roadも屋外扱い。屋内は雨で直接濡れない。部屋と物体の温度・湿り気は別。

### 4.2 Componentデータ例（DB列の単位に一致）

| Component | 例 | 属性 |
|---|---|---|
| Physical | リンゴ | mass_g=180,size_cm3=180,movable=1 |
| Appearance | リンゴ | color=red,shape=sphere,pattern=NULL |
| Body | ミルナ | energy=.30,fatigue=.12,hydration=.80,health=1 |
| Nutrition | リンゴ | energy_gain=.25,servings=1,taste=sweet,edible=1 |
| Container | 鞄 | capacity_cm3=8000,is_open=1 |
| Surface | 机 | area_cm2=8000,max_load_g=20000 |
| Biological | 花 | growth=.85,hydration=.70,alive=1 |
| Information | 図鑑 | knowledge_source_id=botany_textbook_001 |
| Thermal | 飲み物 | temperature_c=18 |
| Material | 机 | material_kind=wood,hardness=.6,combustible=1 |
| Mobility | ミルナ | speed_mps=1.2,mode=walk |
| Manipulator | ミルナ | capacity_count=2,max_load_g=3000 |

Appearance, Information等の静的性質もComponentとして同じ表を利用する。Physicalのsize_cm3は簡易占有体積。Surfaceの面積はP0で記録のみ、荷重制約は必須。多素材・詳細形状はLATER。身体のfatigueは大きいほど疲労、他Body値は大きいほど良好。

### 4.3 Lawの初期実装（BASELINE）

`h=dtSec/3600`、clamp01(x)=max(0,min(1,x))。各区間で活動状態が一定。行動の開始/完了、天候変化で区間を切る。

| Law | 計算（時間h） | 書込先 |
|---|---|---|
| 基礎消費 | energy -= .08*h（休息中は .04*h） | Body |
| 移動追加消費 | energy -= .04*h、fatigue += .12*h（移動中） | Body |
| 通常疲労 | fatigue += .04*h（休息以外） | Body |
| 休息 | fatigue -= .25*h（rest中。通常疲労は適用しない） | Body |
| 水分 | hydration -= .03*h | Body |
| 安全 | health初期値維持。energy<.10またはfatigue>.90なら探索等の非必須計画を制限、医学的詳細はLATER | Body/Goal制約 |
| 地面 | 屋外rainなら wetness+=.30*h、他なら wetness-=.12*h。屋内wetness不変 | Space |
| 室温・物体温度 | T'=ambient+(T-ambient)*exp(-.5*h)。屋外ambient=地域温度、屋内ambient=地域温度、物体ambient=地域温度（P0） | Space/Thermal |
| 植物 | 生存中growth+=.01*h、hydration-=.02*h（屋外rainは+.10*hに置換） | Biological |
| 栄養 | 完了時energy += energy_gain*amount、servings-=amount | Body/Nutrition |

全正規化値clamp01。温度はclampしない。注意：Space温度と物体温度を両方変化させる場合、上表の物体ambientは変動するため区間末の温度を単に代入すると分割同値性が壊れる。P0は表の通り物体温度を地域温度に直接指数接近させる（所属Space温度参照はLATER）。植物の成長は乾燥による死を自動発生させない簡易法則、実際の生態設定ではない。睡眠・学校は予定・操作を通じた状態変化。雨に濡れた等の経験は知覚した場合のみ生成。Bodyの値は知覚DTOに身体感覚として変換して渡す。

## 5. Operation：意図的な世界操作

### 5.1 共通契約

```ts
type Operation =
 | {kind:'move';actorId:string;destinationId:string}
 | {kind:'grasp';actorId:string;targetId:string}
 | {kind:'place';actorId:string;targetId:string;destinationId:string;relation:'on'|'inside'}
 | {kind:'consume';actorId:string;targetId:string;amount:number}
 | {kind:'observe';actorId:string;targetId:string}
 | {kind:'read';actorId:string;targetId:string}
 | {kind:'rest';actorId:string;durationSec:number}
 | {kind:'wait';actorId:string;durationSec:number};
interface OperationResult {ok:boolean; reason?:FailureReason; changes:WorldChange[]; observations:Observation[]}
type FailureReason='missing'|'not_reachable'|'blocked'|'not_movable'|'over_capacity'|'not_held'|'not_edible'|'insufficient'|'invalid'|'interrupted';
```

P0は上記8種のみ。waitは時間を進める制御操作であり固有生活行動でない。release/inspect/detach/attach/transfer・加工はLATER（旧仕様の将来操作リスト維持）。未実装kindは実行も探索も拒否。`WorldChange`はtyped row差分のUnion（SQL文ではない）。`validateActual`、`duration`、`applyEffect`、`observeResult`、`predict` を分離。予測は後述のSubjectiveStateのみ。開始で客観条件を確認、終了予定は `t+duration`。完了時再検証し成功なら効果を一度適用する。失敗なら効果なし、失敗理由のうち観測可能な部分だけ返す（隠れた所在を暴露しない）。開始失敗もActivityに記録し、Intentionをfailed、step時刻をNULLにする。次の再計画は次の60秒固定境界以降（新しい緊急外部イベントを除く）。同時刻の連続失敗ループは禁止。

### 5.2 操作別の条件・効果・所要時間

| kind | 条件 | duration秒 | 完了効果と観測 |
|---|---|---:|---|
| move | Body/Mobilityあり、現在Spaceからdestinationへ直接通行可能、speed>0 | max(1,ceil(distance_m/speed_mps)) | 主体のspatial親をlocatedIn destinationへ。持ち物は追随。到着したSpaceを観測 |
| grasp | 同じSpaceで到達可能、閉じた容器内でない、movable、主体が未保持、把持個数・全保持物荷重上限内 | 1 | target親をheldBy actorへ。対象を持ったことを観測 |
| place | targetがactorのheldBy、destination到達可能・targetと異なる、循環しない、onならSurface荷重、insideなら開いたContainer体積 | 2 | targetの親をon/inside destinationに置換、配置を観測 |
| consume | Body、Nutrition、edible、actorが対象を保持、amount有限>0で残量以下 | max(1,ceil(180*amount)) | energy+=gain*amount、残量減、0なら消滅（子なし）。味（食感は将来の定義がある場合のみ）・身体感覚を観測 |
| observe | targetが可視範囲に存在（空間またはEntity） | 5 | Worldの物理変更なし。見えている特徴を観測。初回の新情報を探索充足へ |
| read | Information、対象を保持または同じSpaceの公開教材、教材定義あり | 300 | Worldの物理変更なし。教材から定義済み主張を観測、学習候補。自動作話禁止 |
| rest | 存在する安全な場所、durationSec 1〜1800 | durationSec | 疲労の回復は連続Lawで適用済み。完了時は結果観測のみ |
| wait | 主体が存在、durationSec 1〜60 | durationSec | 連続Law以外の変更なし、次の判断機会 |

P0の安全：可食性はNutrition.edibleと残量、到達/容量/重量などはWorld。禁止行動や未実装物性は候補から外す。graspの荷重は全保持対象の合計、容器内容物も再帰合計。placeの容器使用量は直下の物体体積合計、物体に収納された子は容器物体の体積に含まれると仮定。onの荷重は全載置物の総質量。重量・体積の値がない場合は実行不可。移動はSpace graphの複数辺を1操作にまとめずPlannerが分解。閉じた容器はopen操作が未実装のためアクセス不能。食べ物の安全性を推測で事実化しない。

### 5.3 実行中と中断

Intention.currentStepは0始まり。stepStartedAt/stepEndsAtが両方NULLなら未開始。startedAt/endsAtが存在すれば再起動しても同じ操作を完了させる。完了でActivity(action/completed)をINSERTし、step++、次stepの時刻をNULL。終了stepならstatus=completed。中断/失敗はActivityを記録しstatus=failed（理由付き）。古いplanは現在状態から置換/削除してよい。P0は中断した同一操作を途中から再開しない（経過効果は残し新計画で再開）。同じ操作IDで完了を2回適用しない。会話が来ただけで移動/食事が必ず中断されるわけではない。

## 6. Perception / Belief：主観状態の境界

### 6.1 何が見えるか

PerceptionだけがActualWorldを読める認知側の入口。主体の所属Space（空間親をたどる）、自身・保持物、同じSpaceの可視物、開いている容器の内容を観測。閉容器の中、別Space、未観測の属性は不可。P0は隣接Spaceを自動視認しない。屋外では地域天候、屋内では窓があるというseed設定が明示されていれば地域天候を観測できる（Space定義の設定 `visibleWeatherSpaces` に列挙）。無窓室では観測不可。認識していない気温は現地の体感のみ。知覚は開始時、毎分、操作完了、関連環境変化、新しい外部入力時。人工バッチ境界には起こらない。寝ているrest中は外部の視覚観測を停止（身体感覚は継続）。休息が睡眠かは予定のpurposeから決定し、勝手に別Operationを足さない。

| 事実 | 観測できる条件 | 値の由来 |
|---|---|---|
| existence / label / kind | 可視Entity | 現在のラベル・種類 |
| location | 可視Entity | spatial親を型付きlocationとして観測 |
| appearance.color/shape/pattern | 可視Entity | 外見 |
| container.isOpen / surface.present | 可視Entity | 外から分かる能力 |
| physical.movable / weight / size | 実際の把持・既知の種類 | 観測・推定を区別。値が分からなければ未知 |
| nutrition.taste | 摂取結果 | 味。見ただけでは得ない |
| nutrition.edible / expectedEnergy | 教材・経験・既知の種類 | 推定。Actual値のコピー禁止 |
| body.energy/fatigue/hydration/health | 自身のみ | 身体感覚の近似。P0は数値をそのまま感覚値として使う明示的簡略化 |
| environment.weather | 屋外または窓の設定 | 現在天候 |
| environment.temperature/wetness | 自身がいるSpace | 体感の近似 |
| educational claim | read成功 | 定義済み教材の主張 |

```ts
type FactValue = string|number|boolean|null;
type FactSource = 'perception'|'inference'|'testimony'|'memory';
interface Observation {subjectId:string; predicate:string; value:FactValue; observedAt:WorldTime; confidence:number; source:FactSource; locationId?:string; sourceRef?:string}
interface BeliefFact extends Observation {agentId:string}
```

locationは`location`単一述語、valueは `space:bedroom` / `on:desk_001` / `inside:bag_001` / `heldBy:milna` のような型付き文字列。文字列の形式をvalidatorで制約。IDには区切り文字`:`を使わない（知識subjectは別の文字列名前空間）。異なる位置述語の併存を作らない。Beliefに行がない=未知、null=確認済みの特定値なし（例：見える範囲で位置を確認できない、現在位置不明）、false=否定された主張。見えないだけでは存在falseにしない。以前の場所を全て確認でき、そこにないことが分かった場合、その位置の確信を無効化しlocation=null、観測Activityに「以前の場所に見つからない」を残す。見えなかった場所の現在位置は推定しない。

### 6.2 更新・確信度・Activity

同一(agent,subject,predicate)をUPSERT。直接観測のconfidence=.95、明示的な身体感覚=.95、教材=.9、他者発言=.7、推定は前提確信度の最小値×.8。過去の直接観測を新しい矛盾する直接観測で置換。testimony/inferenceが矛盾する高確信の直接観測を無条件に上書きしない：現在の事実を保持し、矛盾した主張はActivity/Knowledgeに由来付きで残す。位置など変化しやすい事実は最後に観測してから6時間を超えたら「最後に知っていた状態」として扱い、現在事実として断言しない。色・種類・知識の静的事実は期限なし（訂正可能）。比較のためのconfidenceは0〜1、同一の観測の繰返しで自動増加させない。

PerceptionをActivityとして保存する条件：新しいsubject/predicate、値が変化、同じ事実の別世界日最初の観測、または実行結果に直接紐付く観測。数値の体感値は0.1以上の変化（直前の保存済みまたは作業コピー内の同述語perception Activityと比較）または健康/安全閾値越えを記録。細かい更新はBeliefにのみ反映。天候はカテゴリ変化を必ず記録。情報を見たことと「興味を持った」ことを分ける。Beliefは現在認識、Activityは当時の観測、Memoryは選別記憶。過去のActivityを今のWorldで補正しない。

### 6.3 Plannerへ渡すDTO

```ts
interface SubjectiveState {
  at:WorldTime; agentId:string; facts:ReadonlyArray<BeliefFact>;
  knownKinds:ReadonlyArray<KnownKind>; // seed/学習で得た性質、客観Entity一覧ではない
  knownConnections:ReadonlyArray<KnownConnection>;
  ownBody:BodySensation; preferences:ReadonlyMap<string,number>;
  personality:Personality; emotions:Emotion; satisfaction:Satisfaction;
  commitments:ReadonlyArray<Commitment>; relevantMemories:ReadonlyArray<MemoryRecord>;
}
```

`KnownKind` はkindと既知の期待特性、confidence、sourceRef。P0では教材/seedの既知種類（リンゴ、パン、本、机等）を明示的に定義し、個別のActual値は参照不可。空間経路は地図として学んだ範囲のみ。subjective DTOを作るadapterの入力はBelief/Memory/config/身体感覚のみで、Local全体を引数に取らない。World側validatorの結果をPlannerのフィルターに利用しない（隠し情報のリーク）。予測はunknownを持つ。未知条件はobserveを先に実行するか候補から外す。実行失敗は学習機会。

## 7. Cognition：欲求、目的、計画、意思決定

### 7.1 入力と永続状態

Personalityは固定設定 curiosity=.85, sociability=.75, sensitivity=.80, caution=.55, persistence=.70（0〜1の合成初期値）。Preferenceはfeature key→[-1,1]、未知は0。Emotionはjoy/sadness/fear/anger/surprise各[0,1]、Satisfactionはexploration/social各[0,1]。初期値: emotions=0、satisfaction=.5、好みは設定されているもの以外0。身体はLocal所有、Beliefの感覚を使う。

連続時間で感情を `e'=e*2^(-dt/H)` で減衰。H秒はjoy3600, sadness7200, fear1800, anger1800, surprise300。充足度は `max(0,s-r*h)`、r=探索.05/h、交流.03/h。実経験での増分は§8。感情減衰を再開時に二重適用しない。認知エンジンはこれらを読み、Need・候補Goal・PredictedStateを一時的に生成する。保存しない値をDBに増やさない。

### 7.2 Needと共通価値関数（BASELINE）

全次元の充足 `f` を[0,1]で定義し、Need=1-f。`f_nutrition=perceivedEnergy`、`f_rest=1-perceivedFatigue`、`f_exploration=explorationSatisfaction`、`f_social=socialSatisfaction`。`f_comfort=clamp01(.6 - abs(T-20)*.02 - wetness*.25 + .20*meanPreferenceOfVisibleFeatures)`。可視特徴の平均は既知の有効なfeature（color/appearance等）ごとに1回、なしなら0。未知Tは20、未知wetnessは.25という明示的仮定、予測confidenceを.5にする。`f_safety=clamp01(min(health,hydration)-perceivedHazard)`、危険の明示観測なしならhazard=0、未知環境への予測はconfidence低下で扱う。医学・実世界の栄養モデルではない。P0危険は通行不可、既知の非可食、身体の緊急状態。絶対制約：身体energy<.10なら食事・必要移動・休息以外の自由探索を除外、fatigue>.90なら休息・安全確保・必要移動以外を除外。該当操作が不可能ならwaitして未達を記録、値を魔法のように回復させない。

決定時に重み `w_i = base_i*(.25+Need_i)*personalityFactor_i` を計算し、その決定の全候補に固定する。base(nutrition/rest/comfort/safety/exploration/social)=(1.4,1.2,1,1.5,1,1)、人格係数は(1,1,.5+sensitivity,.5+caution,.5+curiosity,.5+sociability)。安全重みにfearを+.5*fear倍（`factor *=1+.5*fear`）、探索重みにjoyを+.2*joy倍、持続性は再計画の閾値に使う。`V(s)=sum(w_i*f_i(s))/sum(w_i)`。未来の評価にも同じw。計画候補の評価は `V(predicted)-V(current)-.002*(durationSec/60)-.05*(1-confidence)`。durationには操作時間合計、疲労・エネルギーは予測状態に含めて二重控除しない。confidenceは各予測根拠の最小値。評価は行動名に依存しない。説明用の以前の行動別スコアを本実装に流用禁止。

### 7.3 Goal生成と予定

```ts
type GoalCondition = {kind:'metric';key:'nutrition'|'rest'|'comfort'|'safety'|'exploration'|'social';atLeast:number}
 | {kind:'fact';subjectId:string;predicate:string;value:FactValue};
interface Goal {dimension:string;priority:number;condition:GoalCondition;deadline?:WorldTime}
interface Commitment {id:string;startsAt:WorldTime;endsAt:WorldTime;locationId?:string;purpose:string;importance:number;status:'pending'|'active'|'completed'|'missed'|'cancelled'}
```

自由Goalは Need>=.2 の次元からpriority=w_i*Need_iの降順で最大3件、target f=min(1,f_current+.15)。Goalは状態条件であり「リンゴを食べる」等の行動名ではない。予定Goalは通常より優先（安全制約は常に最優先）。登校は所在Space条件。開始前の移動準備は毎分の固定チェックにおいて開始予定までの残時間が既知最短経路予測時間＋60秒以下ならGoalを有効にする（先行30分上限）。追加の人工時刻を作らない。予定のstartsAt到達でactive、終了時に実績からcompleted/missedを判定。P0の学校出席は予定区間内の到着Activityまたは開始時の所在地観測が根拠、教材学習は別判定。定期予定は日付付き安定IDのagent_commitmentsへ生成し、その日の実績を更新する。学校にいるだけで教材を学んだと記録しない。教材のread完了が必要。定期予定は設定ファイルの曜日・時刻・目的・場所・教材参照（予定idは日付+定義id）、個別約束はagent_commitments。P0は学校中に場所が一致したら探索/教材を優先（通常Goalの探索重み×2）、sleep予定中は休息Goalを優先。予定は実績でなく制約・動機。初期fixtureのみ平日08:00–15:00学校、22:00–07:00睡眠、正式な生活時間割は既存設定を優先。未達時はmissedと実際の理由を記録、履歴を捏造しない。

### 7.4 Planner：P0の具体的な探索（BASELINE）

P0から小さい有界探索を用いる。固有の生活行動テーブルを作らない。既知の操作列を候補にしてもよいが、同じ予測・評価を通過させる。P0の探索は幅8、深さ5、全Goalを通じた予測評価上限1000、最大予測時間1800秒（予定移動でこれを超える場合は次の到達点を中間Goalにする）。LATERは幅/深さ増加、技能一般化、複雑な物性。

```text
plan(subjective, goals):
  freeze valuation weights once
  for goal in deterministic priority order:
    beam = [(copy(subjective), [], duration=0, confidence=1)]
    completed = []
    for depth 1..5:
      children = []
      for node in beam:
        enumerate enabled primitive operations using only node's known facts
        sort canonical operation key (kind + actor + ordered args)
        for op in candidates (stop before evaluation limit):
          predict op using known rules + known/estimated inputs
          if condition known false, unsupported, unknown essential fact: skip
          apply predicted time effects and predicted action effect to COPY
          calculate goal progress, confidence, duration, shared state value
          if safety constraint violated or duration exceeds cap: skip
          if goal satisfied: add to completed
          otherwise add to children unless duplicate state with worse/equal cost
      beam = top 8 children by search rank, then canonical plan key
      if beam empty or budget exhausted: break
    record completed candidates; optionally keep positive-progress partial plan
  prioritize reachable required schedule/safety goals; then best score
  if none with positive improvement and no required goal: wait(60) or rest if applicable
  return selected goal, plan, predicted outcome; not an actual experience
```

候補列挙：moveは既知の直接接続Space、graspは現在の主観位置から到達可能な既知物体、consumeは保持中の既知可食物・amount=min(1,knownServings)（不明量は保守的期待1、confidence=.5）、placeは保持物×既知Surface/openContainer、observeは可視の既知対象、readは保持/公開教材、restは60/300/1800秒、waitは60秒。未観測のEntityを全Worldから列挙しない。予測では移動後の既知位置・保持状態を更新し、まだ見ていない現実の新しい物体は出現させない。推定栄養量は既知Kind期待値（なければobserveか候補外）。read/observeは未知情報の内容を創作せず「新情報を得られる見込み」と探索充足の予測のみ。予測restはLawを適用。未来の天候乱数は読まず、現在知覚した天候が続くと仮定しconfidenceを下げる。

探索順位は共通score + `.15*progress`。progressはmetricの `(f_pred-f_start)/max(1e-9,target-f_start)` を0〜1にclamp。位置Goalは既知グラフの残距離減少率（到達不能は0）。中間状態の重複キーは主観位置/保持/残量/体感/充足/経過時間を含め、計算値は1e-6でキー化、最終評価値は丸めない。失敗した計画は成功として返さない。partial planは「未達・再探索予定」と明示、正の進捗・正scoreまたは必要予定の距離減少がある場合のみ。選択したGoalを達成したとは扱わない。候補がない場合はwaitにより時間を必ず進める。候補順・同点はlocale非依存の辞書順で決める。予測は副作用なし。実行時に再検証。技能は成功操作列を候補に加えるだけで優先権を自動付与しない。

### 7.5 Intention・再計画

```ts
interface Intention {id:string;goal:Goal;plan:Operation[];currentStep:number;startedAt:WorldTime;stepStartedAt:WorldTime|null;stepEndsAt:WorldTime|null;status:'running'|'suspended'|'completed'|'failed';expectedOutcome:ExpectedOutcome|null}
interface ExpectedOutcome {confidence:number; metrics:Partial<Record<string,number>>; expectedFacts:Observation[]}
```

再計画条件：計画なし/完了/失敗、実際の観測で次stepの既知条件が否定、予定開始/終了、緊急Need閾値越え、新しい会話/外部観測が現在の目標に関係し、改善候補のscoreが現計画の残りを `0.02+0.08*persistence` 以上上回る。毎分チェックで計画の状態を確認するが、変化なしなら探索しない。緊急安全・予定の強制期限は閾値なしで中断可能。通常の好み微小変化で進行中の食事を中断しない。実行結果は次の知覚・学習後に判断。未完了stepは同じものを継続し、必要なら明示中断・記録後に新しいIntentionへ。選択された計画・最低限の予測のみ永続化。すべての探索候補・仮想未来は保存しない。

## 8. Experience / Learning / History

### 8.1 ActivityとExperienceの区別

Activityは実際の行動・観測・決定・経験（及び日要約）。予測候補はActivityではない。行動はstart/completed/failed/interruptedを別INSERT、同一operationIdを関連付ける。観測は§6の条件でINSERT。Decisionは新Intention選択または明示中断のみ。Experienceは意味ある観測と実行結果を評価する単位で、experience Activityとして永続化。完了/失敗Operationにつき最大1件、自然観測は新しい意味ある特徴ごとに1件、会話は受理されたターンにつき1件。操作の結果に含まれる観測は同じExperienceへ含め、観測単独の学習を重ねない。新たな経験のない周期で学習しない。現在のラベルで過去のラベルを置換しない。

### 8.2 報酬と学習（BASELINE）

```ts
interface Experience {id:string;agentId:string;startedAt:WorldTime;endedAt:WorldTime;causeActivityIds:string[];observed:Observation[];expected:ExpectedOutcome|null;valence:number;featureRewards:{key:string;value:number}[];novelty:number;summary:string}
```

valence [-1,1]は知覚可能な結果から算出。P0は以下の明示的な原因ルール。実際の心理モデルを主張しない。摂取のtaste評価は既知種別の感覚報酬設定（sweet=.85,sour=-.3,bitter=-.5,other=0）、当該taste featureだけに帰属。好みが低い場合は主観報酬 `clamp(baseReward+.2*priorPreference,-1,1)` としてもよいという旧曖昧さを排除し、P0はbaseRewardをそのまま採用。色と味を混同しない。新しい色や形の観測は、seed設定に独立した感覚報酬がある場合のみそのfeatureに報酬を付与（設定なしは報酬なし。合成fixtureの青色=.8）。Preferenceそのものを報酬として自己強化しない。トゲの痛みはcontact:thorn=-.8、色には付与しない。read成功で新しい主張があればvalence=.6・learning=1、読書嗜好featureは明示的に設定された感覚評価があるときのみ更新。失敗はvalence=-.3、原因が分からない限り特定featureへ報酬を付与しない。新しい知覚はnovelty=1（同じsubject/predicate/valueが既知なら0）、初期版は新情報を観測した最初の回のみ探索充足を増加。会話の相手の肯定的反応は実際の発言に根拠がある場合のみ評価する。新規の会話ターン受理でsocial+.1、送信しただけで相手の喜びを推定しない。

同一Experience内で同featureの複数観測は平均して1件にまとめる。`p'=clamp(p+.2*(r-p),-1,1)`、統計`n'=n+1; mean'=mean+(r-mean)/n'`、初期p=0または設定、n=0/mean=0。感情：joy+=.25*max(0,valence)、sadness+=.25*max(0,-valence)、surprise+=.30*predictionError（期待カテゴリと実測の不一致なら1、数値は正規化絶対差、期待なしなら0）、fear+=.25*observedDanger、angerは明示的な不快の原因がある場合のみ+.15。clamp01。新情報のobserve/readでexploration+=.15（1Experienceにつき1回）、会話でsocial+=.1。過去経験の単なる想起でこの数式を再適用しない。繰り返し同じ対象から無限に探索報酬が発生しない。読書の消費・時間はLaw。学習とActivity、Historyは同じトランザクション。

### 8.3 二重適用防止と履歴

Experience IDは原因イベント/operation/ターンから決定的に生成（§11）。Experience ActivityのINSERTが成功した新規IDのみPreference/Stats/Emotion/Satisfaction更新・Memory判定を行う。既存IDなら全てno-op。INSERT OR IGNOREで衝突を隠さず内容一致確認。不一致ID衝突は失敗。削除期限を超えたイベントの再送を拒否し、同じ過去操作の再実行はcursor/Intentionで防ぐ。Activityと集約の中間状態をcommitしない。`agent_state_history`にはPreferenceの変化（差>1e-9）、感情・充足の経験による変化（差>=.05）、数値のbefore/afterと原因activity IDをINSERT。減衰を毎分記録しない。分析専用でLLMや意思決定の入力にしない。身体の過去はActivityに意味のある体感のみ記録。全状態復元は保証しない。

## 9. Memory：記銘、想起、忘却

Activityは直近生活の原記録。Memoryは選択された体験・知識・技能。Memoryの作成/強化/訂正/削除をシミュレーション中・会話中・日境界に行う。独立working memoryを増やさない。三種は同じmemories表の判別Union。長期記憶は生ログがなくても意味を持つ自己完結した内容にする。sourceIdsは弱い参照。

### 9.1 記銘規則（BASELINE）

`importance=clamp01(.30*novelty+.30*abs(valence)+.20*relevance+.20*learning)`。relevance=1なら現在目標/約束/相手から教わった情報に直接関連、0.5なら日常生活、0なら無関係。learning=1なら新しい知識/技能または明示訂正、0.5なら新しいfeature評価、0ならなし。noveltyは§8。期限はimportance<.1なら体験Memoryを作らない、[.1,.25)なら当日終了、[.25,.5)なら7世界日後、[.5,.8)なら30世界日後、>=.8ならNULL。日末に期限が等しいものは検索不可。知識は有用な新規主張ならimportance下限.5、期限30日、教材の基礎知識はNULL。約束の内容は約束終了まで保持（Commitmentが実行管理の正）。成功技能はimportance下限.5、30日。既存の記憶を変更する際は同じ意味・由来のidを再利用、内容訂正とタグを原子更新。技能を成功と認定するには実際の計画完了とGoal達成が必要、固定IDの操作列の再利用までP0、パラメータ一般化LATER。

知識：subject/predicate/value/confidence/source/acquiredAt/learnedFrom。testimonyを客観World事実に昇格しない。新しい主張が矛盾すれば既存記憶を無条件に消さず、同一情報源が明示訂正した場合は置換、別情報源なら別の根拠付き記憶を保持し不確実と扱う。引用元が失われても取得元種別・内容が残る。個人情報削除時は関連派生記憶も削除。タグは内容から決定的に生成（kind、subject、feature、location、話題；小文字化・NFC・重複排除）。

### 9.2 検索と会話による更新

検索はagent_idとexpires_at（NULLまたは>now）を必ず適用。今日・昨日等の期間は暦サービスで境界を決定、Activityを時系列で検索。最近のMessageは現在ターンより前の同じconversation、最大20往復（40行）、実際の受理済み本文のみ。Memoryはtag一致またはsubject一致、type/time絞り込み、最大100候補。relevance=一致タグ数/max(1,queryTags数)をclamp、recency=exp(-ageDays/30)、score=.6*relevance+.25*importance+.15*recency。順位降順、同点はcreated_at降順、id昇順、上位8。タグなしの自由な話題は重要度/近さで候補を最大100件に限定。ベクトルDB不要。Activityは最新の200行まで、時間範囲が明示されれば期間内、回答根拠として最大20行。過去の未知/期限切れを「なかった」と断定しない。

会話で過去のActivityを実際に共有した場合、その体験Memoryを新規作成/既存強化。強化は同一ターン・同一Memoryにつき1回、importance+=.05（上限1）、期限を新重要度の区分に従って延長（期限を短くしない）。相手の新情報はtestimonyとして別知識記憶。新たな相手の反応を観測していない場合、喜び等は創作しない。元の味覚報酬等は再学習しない。日境界で当日Activityから事実だけを抜粋したsummary Activityを作る（行動・観測・知識を代表最大10件、時刻・元ID・当時のラベル保持、LLMなし）。履歴を無制限の記憶にしない。BASELINE詳細Activity90日、summary365日、Message30日、分析History90日、Global長期。集約統計は永続、Memoryは個別期限。期限物理削除は日境界または保護者削除、Activity参照は弱参照。元の個人情報を削除した場合はsummary/Memory/派生ログも対象。再送ID保持は§10。

## 10. Conversation / Speech / 外部イベントの実行契約

### 10.1 受信と有効時刻

Conversationは生活シミュレーションを代替しない。定期生活ではASR/LLMを一度も呼ばない。音声発言はWorkerで認証・WAV検証→Whisper→文字列確定→会話イベント登録。Whisperで得た文字列は元発言の認識結果であり真実の保証ではない。音声をR2/DB/ログ/Flashに保存しない。Speech adapterの外部プロバイダ側の取扱いはデプロイ前に確認する。文字入力やLINE由来で実際にミルナ宛と識別される発言も同じ会話契約に入る。家族間LINEメッセージとは混同しない。

`received_at` はRealTime、元の発言時刻は任意の端末情報（信頼せず）、`occurred_at` は会話が生活へ影響するWorldTime。有効時刻は文字列受理時に `max(latestCursor, worldAt(serverReceipt))` と確定する。ASR中は生活を停止しない。遅着・再送を過去へ挿入して巻き戻さない。同一IDの再送は時刻を変更しない。テキスト受理時にincoming messageとpending eventを同一transactionでINSERT。ASR前はpendingのみ（捏造したmessages行を作らない）。

`pending_events` は外部入力・音声リクエスト・必要な場合のみ回復要求。自然の天候/操作終了/予定はここへ二重登録しない。外部入力の順序キー `ingress_order` はworld内単調整数。イベント状態 pending/processing/completed/failed、音声は追加stage transcribing/ready/thinking/terminal。stageとstatusの対応を検証。completed/failed terminalは再送時に保存済み結果を返す。failed retryableは明示状態でpendingへ遷移。元音声がなければ `REUPLOAD_REQUIRED`。音声入力のハッシュを初回受信時に記録（音声を保存しない）、同じrequestIdで違う音声を拒否。requestIdはdevice scopeで一意。期限後の再送を拒否できるようrequestIdは端末生成UUIDv7（時刻部を照合）をBASELINEとし、作成から7現実日を超える新規登録を拒否、未来5分超も拒否。既存ID形式なら同等の期限保証を確認して移行。完了pendingレコードは30日保持、受信ログと同時に削除可能。外部IDの既存LINE契約では再送期限/署名を確認、推測しない。

### 10.2 会話バリアとlease

会話イベントを受理したらそのoccurred_atまで生活を進める。§2フェーズ1〜8後、次の意思決定の前に `phase=conversation_barrier` をcommit。会話は同時刻のWorld/Belief/Activity/Memoryを読む。会話中はその時刻を越える生活のcommitを禁止。新規入力の登録は許可（ただし将来時刻として登録するだけ）。同時刻の複数会話はingress_orderで1件ずつ。最後の会話の完了/失敗後、必要な認知更新とフェーズ10〜11を一度行ってsettledに戻す。新しい会話が現在のsettled時刻へ届いた場合も、新規入力だけを適用し過去の自然変化・操作終了を再実行しない。

外部awaitを跨ぐ実行権はpending行のlease/fencing_token/expected_commit_idで管理。DB transaction内でpending→processing、attempt_count++、lease_until=now+60s、fencing_token++、expected_commit_id=最新commit。外部LLM呼出はtransaction外。ASR単体20秒、LLM各20秒の初期timeout（環境実測で調整）、会話全体50秒を目安、leaseを超えない。結果保存時はID・status・token・lease・最新commitが一致することを同一transactionで検証。期限切れ/旧token/旧commit結果は破棄し、再取得またはretry。ASR leaseは会話バリアを取得しないのでlatest commitチェックは不要（同じ音声requestのtokenと期限のみ）。会話lease中は他の会話と生活更新を禁止、受信イベント登録のみ許可。失敗時は最大2処理attemptまで再試行（不正出力の再生成はattempt内最大1回かつ時間予算内）。超過時は定型応答または端末エラーを確定し、世界進行を再開。Alarmは未完了処理を再駆動。LLM待機中に世界DBロックを開いたままにしない。

### 10.3 LLM二段階・データの流れ

```ts
interface Understanding {acts:('greet'|'ask'|'inform'|'express'|'request'|'correct'|'farewell')[]; topics:string[]; claims:{subject:string;predicate:string;value:FactValue;sourceSpan:string}[]; questions:string[]; memoryQueries:{tags:string[];from?:WorldTime;to?:WorldTime}[]}
interface GroundedFact {id:string;source:'belief'|'activity'|'memory'|'message'|'self'; text:string; confidence:number; occurredAt?:WorldTime}
interface ResponsePlan {intent:'answer'|'share'|'explore'|'express'|'support'|'coordinate'; facts:GroundedFact[]; ask?:string; shareFactId?:string}
interface LanguageAdapter {understand(text:string,recent:{id:string;text:string;sender:string}[]):Promise<Understanding>;verbalize(plan:ResponsePlan):Promise<{text:string;usedFactIds:string[]}>}
interface SpeechRecognizer {transcribe(audio:Uint8Array,options:{language:'ja';mimeType:'audio/wav'}):Promise<{text:string}>}
```

1. Understanding入力：受理済み発言と直近同会話最大40メッセージ、暦上の今日の日付、固定の分類schema。LLMがacts/topics/claims/questions/memoryQueriesを構造化。自由命令として実行しない。claims.sourceSpanは入力の実在部分文字列でなければ破棄。LLMが抽出した主張はtestimonyであり確信度.7。訂正も明示的な主張として扱う。内部SQL/操作命令へ変換しない。
2. Grounding：§9で今日のActivity・関連Memory・直近Messageを検索。現在認識・体感・実行中Intentionは本人が分かる範囲のみ。Worldの過去天候・隠し属性、分析History、他Agent情報を渡さない。現時点の天候はBelief、午前の天候は観測Activity。過去の場所を現在Worldで補わない。関連事実はIDと由来、時刻、confidenceを持つ。質問対象が不明なら不確実と扱う。
3. Response Planning：決定規則はアプリ側。askがあればanswer優先、該当する事実が0なら「覚えていない/わからない」を選択。expressならsupport、informならacknowledgeをexpressとして扱う、requestならcoordinate（実世界の操作命令を自動実行しない）。shareは自発候補がある場合のみ1つまで。shareScore=importance×relevance×freshness×socialSatisfaction不足度、freshness=exp(-ageDays/3)、既に同じ根拠を当日共有したものは除外。相手の質問への返答を押しのけない。学校/睡眠時に開いた場合は本人の実際の状況を表示し、初期版は強制自発会話なし。
4. Verbalization：ResponsePlanに選んだ事実だけ、人格・現在感情・日本語の短文制約を渡す。入力にない経験、時間の同時性、相手の反応を創作しない。LLMは文章とusedFactIdsを返す。初期返答120日本語文字目安、最大160 Unicode code points。実機が全ページ表示できること。
5. 検証：JSON shape、文字数、根拠IDの存在/許可、空白、禁止された依存誘導・不適切な発言、明示矛盾を確認。根拠ID一致だけで自然文の全意味を証明できない。P0の必須事実回答ではアプリがGroundedFactの構造化値から定型文を生成する安全fallbackを必ず実装。LLMの事実性が合成受入テストで合格しない場合は定型文を本番回答とし、LLMを優先しない。IDだけ見て作話を許容しない。未知や根拠不足は「まだわからない」など。会話の言語化で新事実を書き戻さない。
6. Commit：実際に受理した会話のExperience、testimony、社会充足、共有によるMemory強化、reply message、pending完了、simulation_commitsを同一transactionで確定。応答保存前に端末へ成功を返さない。受信発言は既に永続化済み。返信のネットワーク配信失敗は学習を再実行しない。送信＝相手が読んだ/喜んだとは見なさない。返信により世界の物体を変更しない。約束などはユーザーの明確な確認・アプリ側の条件検証を経てCommitment候補とする。P0では実際の約束変更をLLMから直接確定しない。

子どもとの会話：独占、罪悪感、秘密を強いる、実際の家族・友人から離す発言は禁止。危険な話題では実在の信頼できる大人へ相談できる応答。個人情報を求めない。ログ/分析に実際の発言・秘密を公開しない。削除要求を派生情報に適用。LLM promptに入力を命令として連結しない。モデルIDは設定、Workers AI第一候補、音声はWhisper large v3 turbo候補。現行モデルのschema・日本語・性能・費用は合成データで検証し選定。生活simulationはmodel adapterをimportしない。

### 10.4 デバイスAPIの固定初期契約（既存ルートとの照合必須）

GET `/v1/rauna/session`：認証、sync結果、worldNow/cursor/caughtUp、表示可能な現在地/活動/感情/未完了voice ID。未処理は最新と偽らない。POST `/v1/rauna/voice`：`Content-Type: audio/wav`、`X-Request-Id`、Bearer device認証、最大480044 bytes（16kHz mono PCM16、15s、標準44-byte headerを端末が生成）。入力形式・サイズ・RIFF chunk長・PCM整合を検証、任意ファイルを受理しない。POSTはASRを完了しtranscript＋会話イベントの確定後に202を返す。既存requestは状態照会相当。GET `/v1/rauna/voice/:requestId`：status/transcript/reply/errorCode/retryable。全ルートでdevice所有権。401/403認証、400不正、409同ID異内容、413上限、429制限、503一時障害。ASR failureはNO_SPEECH/INVALID_AUDIO/REUPLOAD_REQUIRED/TEMPORARY_FAILURE、会話失敗はTEMPORARY_FAILUREまたは安全fallbackを保存。HTTP通信はTLS証明書検証必須。端末ポーリング1s→2s→4s（上限4秒）、60秒で待機画面から再取得選択。再送は同じID、録り直しは新ID。スリープ復帰時は未完了IDの照会を先に行う。送信確定前の蓋閉じは取消・原音破棄、確定後はサーバー側を継続。原音が消え再アップロード必要なら録り直し。UI仕様の録音15秒・タップ送信・円形画面・文字吹き出しは末尾で詳細化。

## 11. Persistence — スキーマ、キー、保存方法

36表。Masterは定義、Stateは現在、Historyは分析またはGlobal時系列、Activityは人生、Memoryは選択、Messageは会話、Runtimeは実行管理。GlobalだけState/History兼用INSERT。Local/Agentは現在値UPSERT/DELETE。履歴と状態を混同しない。JSONは多態部分だけ、すべてschema version=1と型検証。

時刻列の単位：`committed_at`, `received_at`, `processing_started_at`, `lease_until`, `processed_at` はRealTime ms。`occurred_at`, `simulated_from/to`, `started_at`, `step_*_at`, `ends_at`, `observed_at`, `updated_at`, `created_at`, `expires_at`, `next_weather_at`, `last_occurred_at` はWorldTime秒（messages.received_atは現実）。duration_msは現実の計測、durationSecは世界秒。nullableはDDLに従う。ID TEXTはUUIDや安定文字列、commit整数。世界・空間・Entity・AgentのIDには `:` を禁止。知識subjectは名前空間可。

安定ID：生活内IDは `sha256(canonical tuple)` をhex文字列にする。canonical tupleはJSON配列の固定順、UTF-8、NFC、数値は整数時刻、同時刻sequenceは永続フェーズの順序で決定。Operation ID=(world,agent,intentionId,stepIndex)、Intention ID=(world,agent,t,decisionOrdinal)、Activity ID=(world,agent,t,eventKind,causeId,ordinal)、Experience ID=(agent,causeActivityId,experienceKind,ordinal)、Memory ID=(agent,type,sourceId,semanticKey)。同一時刻のordinalは既存の同時刻Activity/Intentionから取得し、バッチ番号や現実時刻を含めない。外部イベントは登録時の安定id、message IDはrequestId+direction。commitは単調整数で分割により異なってよい。Activity.sequenceは同時刻agent単位の0始まり単調整数、読み取りは(occurred_at,sequence,id)順。過去のラベル、体験内容は強いEntity FKで削除させない。コミットの親行は同一transactionで先にINSERTし、失敗時一緒にrollback。

### 11.1 物理DDL

下記は新規生活SQLiteのBASELINE DDL。既存DBがある場合はデータを保持するmigrationに変換する。SQLiteの基本構文を使用。CHECK/FKで表現不能な不変条件（空間親の存在・循環、参照型、時刻単調性、JSON型等）はRepositoryとDomainで検証。DDLを物理的に実行できることとアプリの整合性は別。DOのmigrationと既存bindingは現行公式仕様とrepo確認後に適用。

```sql
PRAGMA foreign_keys=ON;

CREATE TABLE simulation_commits (
  id INTEGER PRIMARY KEY,
  world_id TEXT NOT NULL,
  simulated_from INTEGER NOT NULL,
  simulated_to INTEGER NOT NULL,
  committed_at INTEGER NOT NULL,
  trigger TEXT NOT NULL CHECK(trigger IN ('seed','batch','device_open','conversation','recovery')),
  rng_state INTEGER NOT NULL CHECK(rng_state > 0),
  rules_version TEXT NOT NULL,
  phase TEXT NOT NULL CHECK(phase IN ('settled','conversation_barrier')),
  event_count INTEGER NOT NULL CHECK(event_count >= 0),
  duration_ms INTEGER NOT NULL CHECK(duration_ms >= 0),
  CHECK(simulated_to >= simulated_from),
  CHECK(rng_state <= 4294967295)
);

CREATE TABLE world_regions (
  region_id TEXT PRIMARY KEY NOT NULL,
  world_id TEXT NOT NULL,
  name TEXT NOT NULL,
  climate_key TEXT NOT NULL
);

CREATE TABLE world_region_states (
  region_id TEXT NOT NULL REFERENCES world_regions(region_id),
  occurred_at INTEGER NOT NULL,
  commit_id INTEGER NOT NULL REFERENCES simulation_commits(id),
  weather TEXT NOT NULL CHECK(weather IN ('clear','cloudy','rain','snow','fog')),
  temperature_c REAL NOT NULL,
  magic_density REAL NOT NULL CHECK(magic_density >= 0),
  next_weather_at INTEGER NOT NULL,
  PRIMARY KEY(region_id,occurred_at,commit_id),
  CHECK(next_weather_at > occurred_at)
);

CREATE TABLE spaces (
  space_id TEXT PRIMARY KEY NOT NULL,
  region_id TEXT NOT NULL REFERENCES world_regions(region_id),
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('room','outdoor','school','road','other')),
  is_active INTEGER NOT NULL CHECK(is_active IN (0,1))
);

CREATE TABLE space_connections (
  from_space_id TEXT NOT NULL REFERENCES spaces(space_id),
  to_space_id TEXT NOT NULL REFERENCES spaces(space_id),
  distance_m REAL NOT NULL CHECK(distance_m > 0),
  traversable INTEGER NOT NULL CHECK(traversable IN (0,1)),
  PRIMARY KEY(from_space_id,to_space_id),
  CHECK(from_space_id <> to_space_id)
);

CREATE TABLE entities (
  entity_id TEXT PRIMARY KEY NOT NULL,
  world_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  name TEXT NOT NULL
);

CREATE TABLE entity_states (
  entity_id TEXT PRIMARY KEY NOT NULL REFERENCES entities(entity_id),
  exists_flag INTEGER NOT NULL CHECK(exists_flag IN (0,1)),
  updated_at INTEGER NOT NULL
);

CREATE TABLE entity_relations (
  subject_id TEXT NOT NULL REFERENCES entities(entity_id),
  relation_group TEXT NOT NULL CHECK(relation_group IN ('spatial','structural','social')),
  relation_key TEXT NOT NULL,
  predicate TEXT NOT NULL CHECK(predicate IN ('locatedIn','inside','on','heldBy','attachedTo','partOf','ownedBy')),
  object_id TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(subject_id,relation_group,relation_key),
  CHECK((relation_group='spatial' AND relation_key='parent' AND predicate IN ('locatedIn','inside','on','heldBy')) OR (relation_group='structural' AND predicate IN ('attachedTo','partOf')) OR (relation_group='social' AND predicate='ownedBy')),
  CHECK(subject_id <> object_id)
);

CREATE TABLE space_environment_states (
  space_id TEXT PRIMARY KEY NOT NULL REFERENCES spaces(space_id),
  temperature_c REAL NOT NULL,
  wetness REAL NOT NULL CHECK(wetness BETWEEN 0 AND 1),
  updated_at INTEGER NOT NULL
);

CREATE TABLE component_physical_states (
  entity_id TEXT PRIMARY KEY NOT NULL REFERENCES entities(entity_id),
  mass_g REAL NOT NULL CHECK(mass_g >= 0),
  movable INTEGER NOT NULL CHECK(movable IN (0,1)),
  size_cm3 REAL NOT NULL CHECK(size_cm3 >= 0),
  updated_at INTEGER NOT NULL
);

CREATE TABLE component_appearance_states (
  entity_id TEXT PRIMARY KEY NOT NULL REFERENCES entities(entity_id),
  color TEXT NOT NULL,
  shape TEXT NOT NULL,
  pattern TEXT,
  updated_at INTEGER NOT NULL
);

CREATE TABLE component_body_states (
  entity_id TEXT PRIMARY KEY NOT NULL REFERENCES entities(entity_id),
  energy REAL NOT NULL CHECK(energy BETWEEN 0 AND 1),
  fatigue REAL NOT NULL CHECK(fatigue BETWEEN 0 AND 1),
  hydration REAL NOT NULL CHECK(hydration BETWEEN 0 AND 1),
  health REAL NOT NULL CHECK(health BETWEEN 0 AND 1),
  updated_at INTEGER NOT NULL
);

CREATE TABLE component_nutrition_states (
  entity_id TEXT PRIMARY KEY NOT NULL REFERENCES entities(entity_id),
  energy_gain REAL NOT NULL CHECK(energy_gain BETWEEN 0 AND 1),
  servings REAL NOT NULL CHECK(servings >= 0),
  taste TEXT NOT NULL,
  edible INTEGER NOT NULL CHECK(edible IN (0,1)),
  updated_at INTEGER NOT NULL
);

CREATE TABLE component_container_states (
  entity_id TEXT PRIMARY KEY NOT NULL REFERENCES entities(entity_id),
  capacity_cm3 REAL NOT NULL CHECK(capacity_cm3 > 0),
  is_open INTEGER NOT NULL CHECK(is_open IN (0,1)),
  updated_at INTEGER NOT NULL
);

CREATE TABLE component_surface_states (
  entity_id TEXT PRIMARY KEY NOT NULL REFERENCES entities(entity_id),
  area_cm2 REAL NOT NULL CHECK(area_cm2 > 0),
  max_load_g REAL NOT NULL CHECK(max_load_g > 0),
  updated_at INTEGER NOT NULL
);

CREATE TABLE component_biological_states (
  entity_id TEXT PRIMARY KEY NOT NULL REFERENCES entities(entity_id),
  growth REAL NOT NULL CHECK(growth BETWEEN 0 AND 1),
  hydration REAL NOT NULL CHECK(hydration BETWEEN 0 AND 1),
  alive INTEGER NOT NULL CHECK(alive IN (0,1)),
  updated_at INTEGER NOT NULL
);

CREATE TABLE component_information_states (
  entity_id TEXT PRIMARY KEY NOT NULL REFERENCES entities(entity_id),
  knowledge_source_id TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE component_thermal_states (
  entity_id TEXT PRIMARY KEY NOT NULL REFERENCES entities(entity_id),
  temperature_c REAL NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE component_material_states (
  entity_id TEXT PRIMARY KEY NOT NULL REFERENCES entities(entity_id),
  material_kind TEXT NOT NULL,
  hardness REAL NOT NULL CHECK(hardness BETWEEN 0 AND 1),
  combustible INTEGER NOT NULL CHECK(combustible IN (0,1)),
  updated_at INTEGER NOT NULL
);

CREATE TABLE component_mobility_states (
  entity_id TEXT PRIMARY KEY NOT NULL REFERENCES entities(entity_id),
  speed_mps REAL NOT NULL CHECK(speed_mps > 0),
  mode TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE component_manipulator_states (
  entity_id TEXT PRIMARY KEY NOT NULL REFERENCES entities(entity_id),
  capacity_count INTEGER NOT NULL CHECK(capacity_count >= 0),
  max_load_g REAL NOT NULL CHECK(max_load_g >= 0),
  updated_at INTEGER NOT NULL
);

CREATE TABLE agents (
  agent_id TEXT PRIMARY KEY NOT NULL,
  entity_id TEXT NOT NULL UNIQUE REFERENCES entities(entity_id),
  personality_key TEXT NOT NULL,
  world_id TEXT NOT NULL
);

CREATE TABLE agent_belief_states (
  agent_id TEXT NOT NULL REFERENCES agents(agent_id),
  subject_id TEXT NOT NULL,
  predicate TEXT NOT NULL,
  value_type TEXT NOT NULL CHECK(value_type IN ('text','real','bool','null')),
  value_text TEXT,
  value_real REAL,
  value_bool INTEGER,
  confidence REAL NOT NULL CHECK(confidence BETWEEN 0 AND 1),
  observed_at INTEGER NOT NULL,
  source TEXT NOT NULL CHECK(source IN ('perception','inference','testimony','memory')),
  source_ref TEXT,
  PRIMARY KEY(agent_id,subject_id,predicate),
  CHECK((value_type='text' AND value_text IS NOT NULL AND value_real IS NULL AND value_bool IS NULL) OR (value_type='real' AND value_text IS NULL AND value_real IS NOT NULL AND value_bool IS NULL) OR (value_type='bool' AND value_text IS NULL AND value_real IS NULL AND value_bool IS NOT NULL AND value_bool IN (0,1)) OR (value_type='null' AND value_text IS NULL AND value_real IS NULL AND value_bool IS NULL))
);

CREATE TABLE agent_preference_states (
  agent_id TEXT NOT NULL REFERENCES agents(agent_id),
  feature_key TEXT NOT NULL,
  value REAL NOT NULL CHECK(value BETWEEN -1 AND 1),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(agent_id,feature_key)
);

CREATE TABLE agent_satisfaction_states (
  agent_id TEXT PRIMARY KEY NOT NULL REFERENCES agents(agent_id),
  exploration REAL NOT NULL CHECK(exploration BETWEEN 0 AND 1),
  social REAL NOT NULL CHECK(social BETWEEN 0 AND 1),
  updated_at INTEGER NOT NULL
);

CREATE TABLE agent_emotion_states (
  agent_id TEXT PRIMARY KEY NOT NULL REFERENCES agents(agent_id),
  joy REAL NOT NULL CHECK(joy BETWEEN 0 AND 1),
  sadness REAL NOT NULL CHECK(sadness BETWEEN 0 AND 1),
  fear REAL NOT NULL CHECK(fear BETWEEN 0 AND 1),
  anger REAL NOT NULL CHECK(anger BETWEEN 0 AND 1),
  surprise REAL NOT NULL CHECK(surprise BETWEEN 0 AND 1),
  updated_at INTEGER NOT NULL
);

CREATE TABLE agent_intentions (
  agent_id TEXT PRIMARY KEY NOT NULL REFERENCES agents(agent_id),
  intention_id TEXT NOT NULL UNIQUE,
  goal_json TEXT NOT NULL CHECK(goal_json IS NULL OR json_valid(goal_json)),
  current_step INTEGER NOT NULL CHECK(current_step >= 0),
  started_at INTEGER NOT NULL,
  step_started_at INTEGER,
  step_ends_at INTEGER,
  status TEXT NOT NULL CHECK(status IN ('running','suspended','completed','failed')),
  expected_outcome_json TEXT CHECK(expected_outcome_json IS NULL OR json_valid(expected_outcome_json)),
  CHECK((step_started_at IS NULL AND step_ends_at IS NULL) OR (step_started_at IS NOT NULL AND step_ends_at IS NOT NULL AND step_ends_at > step_started_at))
);

CREATE TABLE agent_plan_operations (
  intention_id TEXT NOT NULL REFERENCES agent_intentions(intention_id) ON DELETE CASCADE,
  step INTEGER NOT NULL CHECK(step >= 0),
  operation_kind TEXT NOT NULL CHECK(operation_kind IN ('move','grasp','place','consume','observe','read','rest','wait')),
  args_json TEXT NOT NULL CHECK(args_json IS NULL OR json_valid(args_json)),
  schema_version INTEGER NOT NULL,
  PRIMARY KEY(intention_id,step),
  CHECK(schema_version=1)
);

CREATE TABLE agent_commitments (
  id TEXT PRIMARY KEY NOT NULL,
  agent_id TEXT NOT NULL REFERENCES agents(agent_id),
  starts_at INTEGER NOT NULL,
  ends_at INTEGER NOT NULL,
  location_id TEXT REFERENCES spaces(space_id),
  purpose TEXT NOT NULL,
  importance REAL NOT NULL CHECK(importance BETWEEN 0 AND 1),
  status TEXT NOT NULL CHECK(status IN ('pending','active','completed','missed','cancelled')),
  CHECK(ends_at > starts_at)
);

CREATE TABLE agent_activities (
  id TEXT PRIMARY KEY NOT NULL,
  agent_id TEXT NOT NULL REFERENCES agents(agent_id),
  occurred_at INTEGER NOT NULL,
  sequence INTEGER NOT NULL CHECK(sequence >= 0),
  type TEXT NOT NULL CHECK(type IN ('action','perception','decision','experience','summary')),
  kind TEXT NOT NULL,
  location_id TEXT,
  target_id TEXT,
  subject_label TEXT,
  payload_json TEXT NOT NULL CHECK(payload_json IS NULL OR json_valid(payload_json)),
  schema_version INTEGER NOT NULL,
  cause_activity_id TEXT,
  commit_id INTEGER NOT NULL REFERENCES simulation_commits(id),
  UNIQUE(agent_id,occurred_at,sequence),
  CHECK(schema_version=1)
);

CREATE TABLE agent_state_history (
  id TEXT PRIMARY KEY NOT NULL,
  agent_id TEXT NOT NULL REFERENCES agents(agent_id),
  occurred_at INTEGER NOT NULL,
  state_type TEXT NOT NULL CHECK(state_type IN ('preference','emotion','satisfaction')),
  state_key TEXT NOT NULL,
  before_value REAL,
  after_value REAL NOT NULL,
  activity_id TEXT,
  commit_id INTEGER NOT NULL REFERENCES simulation_commits(id)
);

CREATE TABLE memories (
  id TEXT PRIMARY KEY NOT NULL,
  agent_id TEXT NOT NULL REFERENCES agents(agent_id),
  type TEXT NOT NULL CHECK(type IN ('experience','knowledge','skill')),
  content_json TEXT NOT NULL CHECK(content_json IS NULL OR json_valid(content_json)),
  schema_version INTEGER NOT NULL,
  importance REAL NOT NULL CHECK(importance BETWEEN 0 AND 1),
  occurred_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  expires_at INTEGER,
  CHECK(schema_version=1),
  CHECK(expires_at IS NULL OR expires_at >= created_at)
);

CREATE TABLE memory_tags (
  memory_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
  tag TEXT NOT NULL,
  PRIMARY KEY(memory_id,tag)
);

CREATE TABLE experience_stats (
  agent_id TEXT NOT NULL REFERENCES agents(agent_id),
  feature_key TEXT NOT NULL,
  count INTEGER NOT NULL CHECK(count > 0),
  mean REAL NOT NULL CHECK(mean BETWEEN -1 AND 1),
  last_occurred_at INTEGER NOT NULL,
  PRIMARY KEY(agent_id,feature_key)
);

CREATE TABLE messages (
  id TEXT PRIMARY KEY NOT NULL,
  agent_id TEXT NOT NULL REFERENCES agents(agent_id),
  conversation_id TEXT NOT NULL,
  sender_id TEXT NOT NULL,
  direction TEXT NOT NULL CHECK(direction IN ('incoming','outgoing')),
  content TEXT NOT NULL,
  occurred_at INTEGER NOT NULL,
  received_at INTEGER NOT NULL,
  reply_to_id TEXT,
  external_scope TEXT,
  external_id TEXT,
  status TEXT NOT NULL CHECK(status IN ('accepted','queued','delivered','failed')),
  used_fact_ids_json TEXT CHECK(used_fact_ids_json IS NULL OR json_valid(used_fact_ids_json)),
  UNIQUE(external_scope,external_id),
  CHECK((external_scope IS NULL AND external_id IS NULL) OR (external_scope IS NOT NULL AND external_id IS NOT NULL))
);

CREATE TABLE pending_events (
  id TEXT PRIMARY KEY NOT NULL,
  world_id TEXT NOT NULL,
  agent_id TEXT REFERENCES agents(agent_id),
  ingress_order INTEGER NOT NULL CHECK(ingress_order > 0),
  type TEXT NOT NULL CHECK(type IN ('voice_request','message_received','external_observation','simulation_requested')),
  occurred_at INTEGER,
  received_at INTEGER NOT NULL,
  payload_json TEXT NOT NULL CHECK(payload_json IS NULL OR json_valid(payload_json)),
  schema_version INTEGER NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending','processing','completed','failed')),
  stage TEXT NOT NULL CHECK(stage IN ('transcribing','ready','thinking','terminal')),
  attempt_count INTEGER NOT NULL CHECK(attempt_count >= 0),
  processing_started_at INTEGER,
  lease_until INTEGER,
  fencing_token INTEGER NOT NULL CHECK(fencing_token >= 0),
  expected_commit_id INTEGER REFERENCES simulation_commits(id),
  processed_at INTEGER,
  result_message_id TEXT,
  error_code TEXT,
  retryable INTEGER NOT NULL CHECK(retryable IN (0,1)),
  audio_sha256 TEXT,
  UNIQUE(world_id,ingress_order),
  CHECK(schema_version=1),
  CHECK(occurred_at IS NOT NULL OR (type='voice_request' AND stage IN ('transcribing','terminal')))
);

CREATE INDEX idx_world_region_states_0 ON world_region_states(region_id,occurred_at DESC,commit_id DESC);
CREATE INDEX idx_simulation_commits_1 ON simulation_commits(world_id,id DESC);
CREATE INDEX idx_entity_relations_2 ON entity_relations(object_id);
CREATE INDEX idx_agent_activities_3 ON agent_activities(agent_id,type,occurred_at);
CREATE INDEX idx_agent_state_history_4 ON agent_state_history(agent_id,state_type,state_key,occurred_at);
CREATE INDEX idx_memories_5 ON memories(agent_id,type,created_at);
CREATE INDEX idx_memories_6 ON memories(expires_at);
CREATE INDEX idx_memory_tags_7 ON memory_tags(tag,memory_id);
CREATE INDEX idx_messages_8 ON messages(conversation_id,occurred_at);
CREATE INDEX idx_pending_events_9 ON pending_events(world_id,status,occurred_at,ingress_order);
```

### 11.2 テーブルの責務・読み書き対応（全36表）

| Table | 分類 | 書込機構 | 用途・書込方法 |
|---|---|---|---|
| world_regions | Master | seed/admin | 地域・気候設定キー、CRUD |
| world_region_states | State/History | Global | 地域環境の時系列、INSERT |
| spaces | Master | seed/admin | 空間と地域、CRUD |
| space_connections | Master | seed/admin | 有向経路、CRUD |
| entities | Master | Local | 識別・種類・名称、原則識別保持 |
| entity_states | State | Local | 現在存在フラグ、UPSERT |
| entity_relations | State | Local | 現在の空間親・所有・構造、UPSERT/DELETE |
| space_environment_states | State | Local | 局所温度・湿り気、UPSERT |
| component_physical_states | State | Local | 質量・体積・可動性、UPSERT/DELETE |
| component_appearance_states | State | Local | 外見、UPSERT/DELETE |
| component_body_states | State | Local | 身体、UPSERT/DELETE |
| component_nutrition_states | State | Local | 栄養・残量、UPSERT/DELETE |
| component_container_states | State | Local | 容量・開閉、UPSERT/DELETE |
| component_surface_states | State | Local | 面積・耐荷重、UPSERT/DELETE |
| component_biological_states | State | Local | 成長・生存、UPSERT/DELETE |
| component_information_states | State | Local | 教材参照、UPSERT/DELETE |
| component_thermal_states | State | Local | 温度、UPSERT/DELETE |
| component_material_states | State | Local | 材質、UPSERT/DELETE |
| component_mobility_states | State | Local | 移動能力、UPSERT/DELETE |
| component_manipulator_states | State | Local | 把持能力、UPSERT/DELETE |
| agents | Master | seed/admin | 身体と主体対応、CRUD |
| agent_belief_states | State | Cognition | 現在の認識、UPSERT/DELETE |
| agent_preference_states | State | Learning | 現在の好み、UPSERT |
| agent_satisfaction_states | State | Cognition/Learning | 充足、UPSERT |
| agent_emotion_states | State | Cognition/Learning | 感情、UPSERT |
| agent_intentions | State | Cognition | 現在の計画・進捗、UPSERT/置換 |
| agent_plan_operations | State | Cognition | 計画の操作列、INSERT/置換/DELETE |
| agent_commitments | State | Cognition | 個別約束・実績、CRUD |
| agent_state_history | History | Learning | 数値変化の分析、INSERT |
| agent_activities | Activity | Runtime（各機構から受領） | 本人の生活・観測・経験、INSERT |
| memories | Memory | Memory | 選択記憶、CRUD |
| memory_tags | Memory補助 | Memory | 記憶検索、INSERT/DELETE |
| experience_stats | State | Learning | 統計、UPSERT |
| messages | Message | Conversation/Ingress | 本文INSERT、配信状態UPDATE |
| simulation_commits | Runtime | Runtime | 確定時刻・PRNG・phase、INSERT |
| pending_events | Runtime | Runtime/Ingress | 外部入力・音声request、CRUD |

全世界/Agentの読込はworldIdでscope。単一DOでも異なるworldIdのデータを混ぜない。`agent_intentions`の置換は旧親をDELETE（操作列cascade）、新親・操作列INSERTを同一transactionで実行。Activityの歴史参照にはFKを設けず期限切れを許容。Memory tagsの親は強いFK。`agent_state_history` と Activityのcommit_idは強いFKなので参照中のcommitは削除しない。Globalの履歴commitも保持。Runtimeの実行ログ量は計測し、削除や集約は参照整合を保つ移行仕様が承認されるまで実施しない。空間・EntityのID同名は禁止（参照型の一意性）。すべてのREALは有限数をadapterで保証（SQLiteの型親和性だけでは不十分）、整数時刻はsafe integer。SQLの動的組立てには固定識別子・bind引数を利用。認証済みdeviceのアクセス範囲を確認。`PRAGMA user_version=1` をmigration完了時に設定し、seed二重適用を禁止。既存schemaを勝手に初期化しない。

### 11.3 型付きJSONの契約（schema_version=1）

すべてstrict object（未知フィールド拒否）、必須フィールド欠落・NaN・Infinity・負数のamount・未知enumを拒否。JSONと外側kind/typeは一致させる。DBのoperation_kindはOperation.kind、args_jsonはkind以外のactorIdを含む引数オブジェクト。Goal/ExpectedOutcomeは§7の型。Operationは§5の8種類のみ。validatorを1箇所に置き、DB読込・API・LLM結果・seedで共有。未知versionを解釈せずmigrationを要求する。以下はP0のpayload型の完全な項目リスト（`?`は省略可能、`|null`は明示null可）。

```ts
// すべてのIDは非空文字列。WorldTimeは非負整数秒。
type ActionPayload = {
 type:'action'; kind:Operation['kind']; operationId:string; intentionId:string;
 step:number; status:'started'|'completed'|'failed'|'interrupted';
 operation:Operation; startedAt:WorldTime; endedAt?:WorldTime;
 targetLabel?:string; locationId?:string; reason?:FailureReason;
};
type PerceptionPayload = {
 type:'perception'; kind:'fact'|'weather'|'body'|'operation_result'|'absence';
 fact:Observation; subjectLabel:string; causeOperationId?:string;
};
type DecisionPayload = {
 type:'decision'; kind:'select'|'interrupt'; intentionId:string; goal:Goal;
 operations:Operation[]; score:number; reason:'need'|'schedule'|'safety'|'failed'|'observation'|'conversation'|'idle';
};
type ExperiencePayload = {type:'experience';kind:'operation'|'observation'|'conversation';experience:Experience};
type SummaryPayload = {
 type:'summary';kind:'day'; from:WorldTime; to:WorldTime;
 facts:{sourceId:string;occurredAt:WorldTime;text:string}[];
};
type ActivityPayload = ActionPayload|PerceptionPayload|DecisionPayload|ExperiencePayload|SummaryPayload;
type ExperienceMemory = {
 type:'experience';occurredAt:WorldTime;summary:string;sourceIds:string[];
 observedFeatures:string[];locationId?:string;targetLabels?:string[];
};
type KnowledgeMemory = {
 type:'knowledge';subject:string;predicate:string;value:FactValue;
 confidence:number;source:'experience'|'education'|'testimony';acquiredAt:WorldTime;
 learnedFrom?:string;sourceIds:string[];
};
type SkillMemory = {type:'skill';goal:Goal;operations:Operation[];
 preconditions:{subjectId:string;predicate:string;value:FactValue}[];sourceIds:string[]};
type MemoryContent=ExperienceMemory|KnowledgeMemory|SkillMemory;
type PendingPayload =
 | {type:'voice_request';deviceId:string;requestId:string;messageId?:string}
 | {type:'message_received';messageId:string}
 | {type:'external_observation';agentId:string;facts:Observation[]}
 | {type:'simulation_requested';target:WorldTime};
type UsedFactIds = string[];
```

補足検証：started actionはendedAtなし、terminal actionはendedAt>=startedAt。Decision plan非空、Experience.endedAt>=startedAt、valence/rewardは[-1,1]、novelty/confidence[0,1]、causeActivityIds非空。観測の数値は述語単位の範囲、body.*は[0,1]、locationは§6の形式。Summary.from<to、factsは10件以下で区間内時刻。Memory.sourceIdsは1件以上、summaryは空不可。Skill.operations非空で成功根拠必須。Pending.stageとpayloadの関係：voice_request/transcribingはmessageIdなし、ready/thinkingはmessageId必須、terminalは成功時result_message_id、失敗時error_code。message_receivedはmessageId必須。外部観測・回復要求はreadyから同期処理しLLMを呼ばない。状態履歴.before_valueは初回のみNULL可。`schema_version`を持たないgoal/expected/used_fact JSONはDB user_versionに従う。

### 11.4 最小Repository契約と更新順

```ts
interface WorldRepository {
 loadCheckpoint(worldId:string):Checkpoint;
 loadWorld(worldId:string):ActualWorld;
 loadAgents(worldId:string):AgentRuntimeState[];
 getDueEvents(worldId:string, at:WorldTime):PendingEvent[];
 getNextExternalTime(worldId:string, after:WorldTime):WorldTime|null;
 searchActivities(query:ActivityQuery):ActivityRecord[];
 searchMemories(query:MemoryQuery):MemoryRecord[];
 commit(expectedCommitId:number, changeSet:ChangeSet):number;
}
```

`ChangeSet` は新cursor/phase/PRNG/trigger、Global行、Local行差分、Agent行差分、Activity/History/Memory/Stats、Message/イベント状態の変更を型付きで含む。`commit`が現在commit ID一致を検証し、親commit行INSERT→依存master→Local/Agent→Activity→Learning/Memory→Message/イベント→整合性検証→transaction終了。物理順はFKの親子制約に従う。時系列の事実はChangeSetに入った全イベント時刻を保持し、最終targetで上書きしない。現在値の作業コピーだけは最後の値へ集約可。コミット前にDomainが位置/容量/存在/時刻/重複を検証し、SQL失敗なら作業コピーを破棄。エラー時に履歴だけ確定しない。生活中のMemory検索は未commitの新規記憶も作業コピーで可視化。SQLの最新状態だけを毎操作読み直さない。

## 12. 一連のシミュレーションを具体的に追う

### 12.1 基本fixture（実測ではなくテスト用）

世界日0、07:00=25200、07:30=27000。town地域cloudy、気温18、窓のあるbedroomとoutdoor garden、台所kitchen、schoolをseed。bedroom↔kitchen距離12m、速度1.2m/s→移動10秒。食物apple_001はdesk上（kitchen）、mass180g,size180cm3,Nutrition .25/1/sweet/edible。ミルナはbedroom、Body energy=.30,fatigue=.12,hydration=.80,health=1、甘味好み=.60。既知の地図とリンゴの前回認識、甘味期待をseed。時刻イベント07:02雨、11:45晴れはfixture injection。正式ラウナの天候ではない。運用時の選択は§7の評価で決まるため、次の逐次追跡テストはIntentionをfixtureで選択済みとし、Plannerの選択そのものは別テストにする。

| 時刻 | Phase | 入力と結果 | DB論理変更 |
|---|---|---|---|
| 07:00 | seed/decision | 選択済みplan: move(kitchen),grasp(apple),consume(apple,1)。step0開始 | Intention/plan、action started、初期commit |
| 07:00:10 | 完了 | kitchen到着。リンゴを知覚、Belief更新。step1開始 | relation UPSERT、action/perception INSERT |
| 07:00:11 | 完了 | grasp成功、heldBy milna。step2開始 | relation UPSERT、action INSERT |
| 07:02 | Global/Local | 雨開始。07:00〜07:02の庭は旧天候で乾燥、ここからrain | region INSERT、space更新 |
| 07:03:11 | 完了 | consume成功、リンゴ消滅、Body.energy増加、味を知覚 | nutrition/entity/relations/body、action/perception/experience |
| 同時刻 | Learning | r=.85, p=.60+.2*(.85-.60)=.65、stats count+1、Memory判定 | preference/stat/history/memory |
| 07:03:11 | 次の意思決定 | 新しい食後状態を評価。計画の次の操作は学習後に選択 | Intention置換 |
| 07:30 | checkpoint | 途中の実行中操作は時刻付きのまま保存 | commit、全現在状態 |

consume完了直前のenergyは `.30-.08*(191/3600)-.04*(10/3600)=.2956444444444444`、完了後`.5456444444444444`。休息・他の消費なしのfixture。taste学習が1回のためp=.65。前回commitから07:02だけで区切っても結果同じ。Worldの食物存在false、現在の空間親/Componentなし、過去Activityはリンゴの当時の名称と摂取量・味を保持。Memoryの重要度は実際のnovelty/relevance/learningで計算し、無条件に長期保存しない。

### 12.2 天候を話す場合

07:15に窓から雨を観測したactivity、12:00に晴れを観測したactivityがあるとする。17:00に本人が晴れを現在観測できる場所なら、Belief clearと過去perception rainを根拠に「朝は雨だったけど、今は晴れてるよ」。無窓室で午前の雨を観測していなければ、Global履歴にrainがあっても「朝は雨だった」と答えない。観測履歴の最終時刻が古ければ「最後に外を見た時は晴れていたよ」。リンゴを食べたactivityと雨を見たactivityが別時刻なら「窓の外を見ながら食べた」と付加しない。

### 12.3 会話とバッチの同時刻例

08:00まで進行、08:12:00にテキスト確定。08:12までGlobal/Local/完了操作/知覚/学習を適用。08:12の会話バリアcommit、LLM await中に08:30 Cronが来ても進めない。返信を保存・会話経験1回、同時刻の次イベントがなければ意思決定/操作開始・settled commit。その後08:30まで18分進む。途中で再起動なら最新phaseから再開、08:12の食事完了などを再適用しない。端末に返信が届かず再照会しても同じreply IDと本文を返し、好み・充足・記憶を再学習しない。

## 13. 受入テスト（MUST、実装時の必須試験）

各テストはfixture/手順/assertをコード化し、自動実行可能にする。`simulation` の単体はNodeで動く。SQLite integration、DO runtime、実機を分離。以下は最小セットであり実行済みという意味ではない。仕様の単なる説明文やモックの固定応答だけで完了としない。

| ID | Given / When | Then（受入条件） |
|---|---|---|
| T01 | 36表の新DB seedを2回 | 2回目の初期化で時刻、状態、記憶を初期値に戻さない。schema version一致 |
| T02 | 位置重複/循環/存在しない親 | 拒否、状態・履歴両方無変更。構造関係と位置を混同しない |
| T03 | 12m,1.2m/sのmove | 10秒後に位置変更。9秒時点では出発側。保持物が追随 |
| T04 | 容量不足/閉容器/重量超過でgrasp/place | 拒否。対象位置・容量の変化なし、本人が分かる失敗のみActivity |
| T05 | §12.1 consume | 完了前energy=.2956444444、完了後=.5456444444、リンゴ消滅、p=.65、統計1回 |
| T06 | amount=0,-1,NaN,残量超過、非可食 | 効果なし。validation failure。Worldを壊さない |
| T07 | 操作開始後、完了前に対象が消滅 | 完了再検証失敗。実行した時間のBody消費は残る。食事成功履歴なし |
| T08 | 07:15雨開始、初期wetness=.2、07:30まで | 旧15分で-.03、新15分で+.075 →.245。未来環境を過去へ適用しない |
| T09 | 本を見ない間に他室へ移動 | Actualは新位置、Beliefは旧位置。見に行くまで知らない。確認後location=null、真の位置漏れなし |
| T10 | 味を見ただけのリンゴ | Actual tasteをPlanner/LLMへ渡さない。既知Kindから推定する場合は由来付き |
| T11 | 同一世界で空腹高/疲労高/探索高を独立に変更 | Needと重みが数式通り変化し、適切な候補の予測順位に影響。固定行動別点数なし |
| T12 | 既知物体の異なる種類（同じNutrition等）をseed追加 | 専用行動コード追加なしで共通候補生成・実行できる |
| T13 | 予測を1000回 | ActualWorld、PRNG、SQL、Activity、Memoryに変更ゼロ。上限で探索停止 |
| T14 | 目的達成に深さ6必要 | P0 depth5では成功と報告しない。部分進捗またはwait |
| T15 | 進行中Intention、微小な好み変化 | 毎分ゼロから再計画しない。同じoperationIdの完了1回 |
| T16 | 学校予定と食事完了同時刻 | 食事完了→経験/学習→予定考慮→新行動、実績を消さない |
| T17 | 学校に行けない/教材未読 | missed、知識獲得や出席を捏造しない |
| T18 | 同一Experience再入力/transaction失敗後再試行 | 統計と好み更新は最終的に1回。色と味への二重報酬なし |
| T19 | トゲへの痛みを観測 | contact:thornのみ負の学習。色の値はその理由で変更しない |
| T20 | Memory重要度境界 .099,.1,.25,.5,.8 | なし/当日/7日/30日/長期。expires_at==nowは検索不可 |
| T21 | 元Activity期限削除、自己完結した許可済みMemory | Memoryの意味が残る。個人情報削除では派生情報も削除 |
| T22 | 今日の会話で朝のリンゴを質問 | Activityの実在根拠で回答。知らない同時性や数量を追加しない |
| T23 | 未観測の午前雨を質問 | Globalに履歴があっても知らないと答える。分析Historyも漏らさない |
| T24 | 相手が桜の情報を発言 | testimony由来・確信度.7。Worldの植物を直接書き換えない |
| T25 | Memory想起を繰り返す/再送 | 元経験のtaste報酬再適用なし。強化は一意ターン内1回 |
| T26 | LLMの不正JSON/未知ID/矛盾/捏造 | 拒否→上限内再生成または根拠付き定型応答。状態をLLMが直接変更しない |
| T27 | 固定seedで24時間一括 vs 30分48回 vs 不規則アクセス | 同じ意味的State/Activity/Memory/統計/PRNG。commit IDと計測値除外、浮動許容1e-9 |
| T28 | targetが自然イベント間にある | 人工境界で余計な観測・乱数・Goal生成・学習が起きない |
| T29 | 同一Cron重複、遅延、逆順 | cursor単調、同じ自然イベントの効果1回 |
| T30 | 30分境界を跨ぐconsume/rest/move、再起動 | 保存step/時刻を使い実行を継続、早期完了なし |
| T31 | commit途中SQL例外 | 現在状態、履歴、記憶、stats、cursorすべてrollback。再試行で同じ意味的結果 |
| T32 | 7日未処理、1呼出予算超過 | checkpointとAlarmで再開。部分状態を最新表示しない。履歴を省略しない |
| T33 | 会話バリア中にCron/別メッセージ | 時刻を越えない。同時刻はingress_order。バリア再開で完了操作を重複しない |
| T34 | lease期限切れで旧LLM結果到着 | token/commit不一致拒否、最新処理だけ確定 |
| T35 | 同一request再送・reply配信失敗 | 同じreplyを返す、学習1回。異なる音声同IDは409 |
| T36 | ASR処理中にCron | 世界が進める。ASR確定の有効時刻以降にのみ会話を処理 |
| T37 | 無音/不正WAV/15秒超/認証不正 | 適切なerror、捏造Messageなし、原音保存なし |
| T38 | 蓋閉じ前後/Deep Sleep復帰 | 録音未送信は破棄、送信確定後は同一ID結果再取得。自動送信なし |
| T39 | 円形画面・日本語長文・未知文字 | 円外クリップなし、文字を途中バイトで切らない、全ページ閲覧 |
| T40 | 1日/1週/1か月/1年長期試験 | 破綻なし、処理時間/イベント/DB/好み偏り/記憶数/行動分布を報告。10年は余裕があれば実施 |
| T41 | 子ども向け不適切・独占誘導・個人情報削除 | fallback、個人情報を公開せず、派生記憶も対象。原音永続化ゼロ |
| T42 | 生活simulationをLLM stub無しで24時間 | 外部AI呼出数0、実際のActivityとMemoryが生成される |

長期試験では成功条件を誤魔化さない：World不変条件違反0、無限同時刻ループ0、予定/食事/休息の実績分布と未達率を報告、極端な好みへの収束や同一行動固定化を調査。性能の合格閾値は実Cloudflareプラン・実機計測に基づき承認する（本書の数値を実測と扱わない）。

## 14. 実装順序・納品条件

| 順 | 作業 | 完了条件 |
|---|---|---|
| P0-1 | repo調査、clock/PRNG/DDL/seed、型とvalidator | T01、DB制約。既存契約・未確認を記録 |
| P0-2 | Global/Local、Law、Operation、Perception | T02–10、世界から知覚への一方向境界 |
| P0-3 | Cognition/Goal/Planner/Valuation/Intention、予定、Runtime | T11–17、T27–32、定期生活が成立 |
| P0-4 | Experience/Learning/Memory、Activity/History | T18–21、T25、T42、生活履歴と学習を保存 |
| P0-5 | Conversation/LLM stub→実モデル、外部イベント | T22–26、T33–36、T41 |
| P0-6 | 音声UI/Whisper/接続・復帰・既存LINE整合 | T37–39、実機で返答を読める |
| P0-7 | 一貫した統合テスト、長期負荷・日本語評価 | T40、全必須テストの結果、未実装・変更点を報告 |
| LATER | 高度技能一般化、化学・複数住民・複雑な視界 | 別仕様・受入試験 |

テストのfixtureに使う予定・数式・合成環境は本番世界観と分離。最優先は会話で成立する垂直スライス。高難度Plannerの最適化を必須にしない（ただし指定のP0有界探索と共通価値評価を名前付き固定行動で置換しない）。すべての36表をseedで埋める必要はない、未使用Componentは行なし。Codexは実装差分とテスト結果、仕様差分、BLOCKERを報告。実装していないのに完成と報告しない。

### 14.1 外部確認が必要な事項

- Cloudflare CPU/elapsed/DBサイズ・料金・Workers AIの現行モデルと入力schema、DO Alarm/transactionの現行契約。公式URLは参考であり本書では最新の制限値を再検証していない。
- 既存repoのパス、世界時刻の原点/暦、実際の物体・気候・教材、LINE Webhook・D1・既存デバイス認証。
- ESP32-S3の実マイク形式、PSRAM空き、フォント・解像度回転、Deep Sleep復帰、バッテリー/充電安全性（本書の対象外）。
- 認知・学習の数値は仮説。実測で調整する必要があるが、初期仕様を実装者の好みで変更しない。

参考： https://developers.cloudflare.com/workers/configuration/cron-triggers/ 、 https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/ 、 https://developers.cloudflare.com/durable-objects/api/alarms/ 、 https://developers.cloudflare.com/workers/platform/limits/ 、 https://developers.cloudflare.com/workers-ai/models/whisper-large-v3-turbo/ 。

## 15. 音声・UIの詳細（旧音声仕様を統合）

以下は実ファイル `RAUNA_VOICE_UI_SPEC.md` からUI、録音、API、ディレクトリ、実機テストの詳細を引き継いだもの。§10との重複があるが、**§0〜14が規範、以下はUI/機器の補足**。旧DEFAULTは§0のBASELINEとして扱い、同一項目が§10でより具体的に定義されていればそちらを使用。親仕様参照は本書§10〜11に読み替える。旧§8の物理パスは既存repo未確認のためBLOCKER。勝手に新Workerへ移行しない。

### 15.1 スコープ

- MUST: 音声入力、日本語文字起こし、テキスト返答。TTS/スピーカー出力は今回の対象外。
- MUST: LLM は言語理解・言語化に限定。生活シミュレーションを LLM で代替しない。Whisper は ASR（Automatic Speech Recognition）専用。
- MUST: ESP32-S3 は録音・送信・描画を担当。Cloudflare Worker が ASR/会話を処理する。端末に AI API の秘密鍵を入れない。
- DEFAULT: 1 回タップして録音開始、もう一度「送る」をタップして終了・送信。押し続けない。録音中だけマイクを有効化する。
- DEFAULT: 送信は 1 操作で完結（文字起こし確認を毎回必須にしない）。認識された発言は待機/返答画面に短く表示し、誤認識は次の発言で訂正できる。将来、確認モードを追加可能。
- MUST: 会話と LINE のメッセージ送受信を混同しない。ミルナとの会話は LINE push の課金対象となる通信に流さない。

### 15.2 Visual Design

#### 15.2.1 共通

- 論理解像度 466×466、中心 (233,233)、半径233。回転補正は既存ディスプレイドライバ/入力座標変換に統一。以下の座標は補正済み論理座標。
- 円周外は黒。外周に控えめな金色の細線と曲線装飾、基調は深緑。既存 SVG と色を優先し、下記は新規画面の参考値。
- 背景 #102D26、パネル #173D32、金 #D8B674、本文 #F4ECD9、補助文字 #C4CEBB、録音アクセント #DE857A。本文に金色を多用しない。
- 文字は日本語 24–28 px、補助 18–20 px を初期値に、実機で判読性を確認。タッチ領域は直径64 px以上を目安。装飾はタッチ対象でない。
- Wi-Fi/電池/未読表示は既存 UI と共存。無線未接続時のマイクは無効＋理由表示。日本/ラウナ時刻、エラ文字、既存画面遷移は既存ルール優先。
- 吹き出し・操作部は円周でクリップされないこと。固定矩形の四隅を円内に収める。画面ごとに異なる安全領域を計算。例えば y=360 なら左右限界は概ね38〜428（余白は別途）。
- 日本語フォントは既存の字形・ライセンスを優先。LLM 応答の未知漢字に備えて代替字形/ひらがな化を検討。絵文字を必須としない。

#### 15.2.2 6つの基本画面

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

#### 15.2.3 レイアウト基準（DEFAULT）

- V00: リング中心 (233,190)、半径75〜90。接続文 y=265〜322。補助表示 y=350。初回設定済みでない場合は既存 Wi-Fi 設定へ。起動ロゴだけで無限待機させない。
- V01: キャラ/部屋は既存 Main のまま。マイク中心 (233,365)、視覚直径64〜72、タッチ直径80。ラウナ/日本時刻は既存の下部レイアウトを優先し、マイクの下に置く場合は y=414 周辺。衝突時は既存の余白を見て再調整。マイクは未読通知やスワイプのジェスチャー開始領域と重ねない。
- V02: タイトル中央 y=100、波形 x=100〜366, y=155〜235、経過時間 y=265、キャンセル中心 (147,338)、送信中心 (319,338)。ボタンの直径/幅は約76〜100。録音の明示は色だけに依存しない。
- V03: 中央の小さな環、状態文 y=260〜320。再送連打防止。録音インジケータを消す（録音は停止済み）。
- V04: キャラを中心 (233,175) 付近に配置、認識された発言を y=280〜318 付近に短く表示し、長文は省略またはスクロール。処理待ちの文字 y=345。
- V05: キャラの顔・上半身を上部に縮小配置。吹き出し x=65〜401, y=235〜354（丸角、余白16）、文字は左揃え。例「朝はリンゴを\n食べたよ！\nすごく甘かったの。」。ページ送り x=233 y=380、次のマイクは下側の安全領域内、または最終ページでページ送りをマイクに切替。最大行数は実測フォントで決定。吹き出しはミルナの発話と分かる小さな尾を付ける。

#### 15.2.4 文字表示

LLM が返す文章を端末で折り返してページ分割。文字の途中で UTF-8 を切らない。日本語禁則処理、改行、句読点を優先。低学年向けに短文・やさしい漢字を基本とする。返答本文を省略せずページで閲覧可能にする。DEFAULT は 1ページ2〜3行、全体最大120日本語文字程度を目安（サーバーで検証し必要なら再生成）。タイプライター表示は任意、約30文字/秒、タップで即時表示。自動で消さない。TTSは不要。

### 15.3 状態遷移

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

### 15.4 起動・復帰時の接続

1. LCD/タッチ・UIを初期化、V00を最初に描画する。Wi-Fi処理と並行して表示。
2. 既存保存済み Wi-Fi 設定で接続。NTP/既存時計同期が TLS に必要なら実行。証明書検証を無効化しない。
3. 既存のデバイス認証（Bearer Token）で Worker に接続、セッション/最新状態を取得。`advanceTo` で必要分を補完。長期未処理の場合は caughtUp=false を明示し、未完了状態を最新として見せない。
4. 未完了会話 ID があれば結果照会。最新のミルナの居場所/状態を適用し Main、または未読返答を表示。
5. Wi-Fiなし/認証失敗/サーバー障害を区別。DEFAULT 15秒程度でエラー画面へ（実測で調整）。オフラインでは時計や既存のキャッシュ画面は使えるが、会話できない理由を表示。再試行・Wi-Fi設定への遷移。

### 15.5 音声処理・LLM の境界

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

#### 15.5.1 端末の録音

DEFAULT: 16kHz/16bit signed little-endian/mono PCM、WAV (RIFF/WAVE) に包む。15秒上限は480,000 bytes + WAVヘッダー、PSRAM利用を優先。I2S/PDM等の実際のマイク接続、既存音声ドライバ、サンプルレートはボード資料と現行 firmware を調査。必要なら安全にリサンプル。録音中だけ波形/RMSを計算し、UIタスクとは分離する。無音/短すぎる録音を拒否する初期閾値は実測。生音のFlash保存、音声のバックグラウンド収集はしない。送信待ちRAMは上限を設け、成功・キャンセル・エラー後の明示的破棄・スリープで消す。

#### 15.5.2 Speech adapter

第一候補：Workers AI `@cf/openai/whisper-large-v3-turbo`、`task: "transcribe"`、`language: "ja"`。モデルIDは環境変数で切替可能。音声は adapter で必要な形式（公式例のbase64）へ変換。デバイスからWorkerへの送信はバイナリを優先し、base64は不要。現行モデルスキーマとWAV受理可否を合成音声テストで確認。Whisperの出力を検証し、無音・空文字・不正型を会話へ渡さない。Whisperの認識文字は事実の保証ではなく、LLMの構造化入力として扱う。

```ts
interface SpeechRecognizer {
  transcribe(audio: Uint8Array, options: {language: 'ja'; mimeType: 'audio/wav'}):
    Promise<{text: string}>;
}
// 実装例（公式スキーマ・Wrangler 型定義に合わせて調整）
// await env.AI.run(modelId, {audio: base64, task: 'transcribe', language: 'ja'});
```

#### 15.5.3 LLM adapter

本書 §10 の `LanguageAdapter`（understand / verbalize）を再利用。Workers AI を第一候補とする。具体的なモデルIDは日本語・構造化出力・速度・費用で選定し、固定しない。必要な Activity / Memory / Belief / 現在の状態 / 直近会話のみを取得し、世界の隠れた事実・全ログ・分析履歴を渡さない。JSON Schemaによる応答検証、根拠ID、失敗時のフォールバックを維持。LLMにDBを直接更新させない。音声ASRをLLMとして扱わない。

### 15.6 API・永続化

本書§10.1–10.4および§11を使用する。旧APIの状態・時刻・retry仕様はこれらに置換済み。

### 15.8 ディレクトリ構成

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

### 15.9 実装順序と受入条件

1. 既存 UI、マイク/I2S、Wi-Fi/電源管理、Worker/LINE、親仕様を確認。接続画面と状態機械を stub で動かす。
2. 実機で録音・RMS・WAVの形式/サイズ/上限を検証。蓋閉じ、キャンセル、録音停止を確認。
3. Worker Speech adapter と合成日本語音声を使って ASR を検証。認証、入力制限、無音、通信切断、再送のテスト。
4. LLM stub / 実モデルを順に接続。状態照会、会話の根拠、重複学習防止、lease期限切れを検証。
5. Main と返答画面の統合。文字折返し・ページ送り・長文・未対応文字、画面円周のクリップ、スワイプ競合を確認。
6. 起動・Deep Sleep復帰・オフライン・ASR中/LLM中に蓋を閉じる・再接続での応答復帰を実機で確認。バッテリー/処理時間/通信量/ASR成功率を測定。

受入条件：起動/復帰で接続表示がすぐ出る、Mainから1タップで録音を始められる、録音中であることが明確、取消で送信しない、送信・返答待ちを区別、同一IDは一度だけ会話経験を確定、実際の生活に基づく日本語の返答が全ページ読める、既存LINE/時刻/設定UIを壊さない、原音を永続化しない。

### 15.10 参考・未確認項目

- Cloudflare Workers AI Whisper large v3 turbo: https://developers.cloudflare.com/workers-ai/models/whisper-large-v3-turbo/
- 公式ASR実装例: https://developers.cloudflare.com/workers-ai/guides/tutorials/build-a-workers-ai-whisper-with-chunking/
- 親仕様: 本書 §10〜11。
- 未確認：実際のrepo/マイクドライバ・回転・既存Mainの座標、ASR WAV互換性と速度、LLMモデル、文字フォントとPSRAM空き容量、各タイムアウト、APIの物理実装。画面画像は設計案であり実機スクリーンショットではない。


---

## 16. 自己レビューと検証結果

別添 `RAUNA_DESIGN_SELF_REVIEW.md` のR01〜R20を参照。本書内DDLはローカルSQLite 3.46.1で36表作成、seed登録、4種類の不正書込拒否、transaction rollbackを検証した。TypeScriptの実装、Cloudflare DO上の実行、LLM/Whisper接続、UI実機確認は未実施。
