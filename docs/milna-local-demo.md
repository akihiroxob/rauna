# Mac でミルナの朝食を試す

ローカルのミルナ Worker は、朝7時から始まる検証用の世界を SQLite に保存する。ミルナは台所に移動し、リンゴを見つけて手に取り、7時8分に食べる。テキストでは「朝なに食べた？」や「今日は何してた？」と聞ける。

## 起動する

リポジトリのルートから実行する。起動用のターミナルとは別に、操作用のターミナルを開く。

```sh
npm --prefix workers/milna ci
npm --prefix workers/milna run dev -- --port 8796
```

## 朝食の前後で質問する

初回起動時に質問すると「今朝はまだ朝ごはんを食べていないよ。」が返る。世界の時刻を7時8分まで進め、もう一度質問すると「朝はリンゴを食べたよ。」が返る。応答の `usedFactIds` は、会話の根拠になった行動記録のID。

```sh
curl --json '{"text":"朝なに食べた？"}' http://localhost:8796/demo/ask
curl --json '{"targetSeconds":25680}' http://localhost:8796/demo/advance
curl --json '{"text":"朝なに食べた？"}' http://localhost:8796/demo/ask
```

サーバーを停止して同じコマンドで起動し直すと、朝食後の状態から続けられる。朝食前からもう一度試す場合は、起動コマンドの末尾に `--persist-to /tmp/rauna-milna-second-demo` を追加し、未使用の保存先を指定する。

## 世界の変化を見る

世界のプレビューは朝7時の seed から指定時刻まで天候・地面・身体の変化を計算する。次のコマンドは朝7時の状態と、7時2分に雨が降り始めたあとの7時30分の状態を表示する。

```sh
curl 'http://localhost:8796/demo/world/physics?at=25200'
curl 'http://localhost:8796/demo/world/physics?at=27000'
```

`regionHistory` は地域の天候履歴、`local.environments.garden.wetness` は庭の湿り気、`local.components.body.milna` はミルナの身体の値。プレビューの計算はその場で終わる。保存済みのデモを進める操作は、上の `/demo/advance` を使う。

### 操作の完了前後を見る

朝食の試験は台所への移動、リンゴの把持、摂取を順に実行する。7時3分10秒では食べている途中で、7時3分11秒には食べ終わる。水の試験ではリンゴを食べる代わりに水を1単位飲む。

```sh
curl 'http://localhost:8796/demo/world/physics?scenario=breakfast&at=25390'
curl 'http://localhost:8796/demo/world/physics?scenario=breakfast&at=25391'
curl 'http://localhost:8796/demo/world/physics?scenario=water&at=25391'
```

`running` に実行中の操作、`operationHistory` に開始・完了・失敗の記録が入る。食べ終えたリンゴは `local.entities.apple_001.exists` が false になる。水を飲み終えると `local.components.nutrition.water_001.servings` は3から2に減る。

### ミルナの認識を見る

`view=subjective` を指定すると、同じ朝食の試験からミルナが観測した事実、覚えていた情報、身体感覚、知覚の履歴を取得できる。

```sh
curl 'http://localhost:8796/demo/world/physics?view=subjective&at=25200'
curl 'http://localhost:8796/demo/world/physics?view=subjective&at=25390'
curl 'http://localhost:8796/demo/world/physics?view=subjective&at=25391'
```

`subjective.facts` にある `nutrition.taste` は食べ終えると現れる。それまでは `subjective.knownKinds` にある種別ごとの味の期待を参照できる。`freshness` が `last_known` の事実は最後に知っていた内容で、`activities` には知覚したときの値と情報源を残す。

### ミルナが選んだ行動を見る

`/demo/world/decision` では4種類の初期条件で行動計画を比較できる。指定時刻まで、選んだ1つの Intention の実行を進める。計画の操作を終えるとそこで止まる。

```sh
curl 'http://localhost:8796/demo/world/decision?scenario=breakfast&at=30000'
curl 'http://localhost:8796/demo/world/decision?scenario=water&at=30000'
curl 'http://localhost:8796/demo/world/decision?scenario=rest&at=30000'
curl 'http://localhost:8796/demo/world/decision?scenario=school&at=30000'
```

`decision` に判断時の欲求と重み、候補、選択した計画と理由が入る。`intention` で計画のどこまで実行したかを確認でき、`operations` に実際の操作結果が入る。登校予定の達成は到着や所在の記録で判定する。学習結果の更新は P0-4a で実装する。

## 生活 Runtime を進める

新しい生活世界では判断と操作を繰り返し、SQLite に途中の状態を保存する。新しい保存先を指定して Worker を起動し、次のコマンドで朝7時から7時8分まで進められる。`caughtUp` が false の間は Alarm が処理を続ける。状態の取得を繰り返すと処理済み時刻 `simulatedTo` を確認できる。

```sh
curl 'http://localhost:8796/demo/runtime'
curl --json '{"targetSeconds":25680}' http://localhost:8796/demo/runtime/advance
curl 'http://localhost:8796/demo/runtime'
curl 'http://localhost:8796/demo/runtime/activities?limit=100&offset=0'
```

状態の `subjective.preferences` で好み、`cognition.emotions` で感情、`cognition.satisfaction` で充足度を確認できる。
`cognition.statistics` には特徴ごとの経験回数、平均報酬、最後の経験時刻が入る。Activity 一覧で `type` が `experience` の行を探すと、原因の Activity ID、知覚、予測、特徴ごとの報酬を確認できる。

時刻を進めたあと Worker を停止して再起動すると、最後のコミットから続けられる。生活世界と既存の会話デモは同じ Worker 内の別の Durable Object に保存する。

定期処理を試すときは、次のコマンドで Worker を起動する。`RUNTIME_REAL_START_MS` は朝7時に対応する現実の UTC ミリ秒。この値から経過秒数を計算し、アクセス時と Cron の両方で世界の時刻を補完する。下の例ではコマンド実行時の1分前を朝7時とする。

```sh
npm --prefix workers/milna run dev -- --port 8796 --test-scheduled --var RUNTIME_REAL_START_MS:$(node -p 'Date.now()-60000')
```

操作用のターミナルでローカルの Cron を呼び出す。

```sh
curl 'http://localhost:8796/__scheduled?cron=*/30%20*%20*%20*%20*'
```

## ミルナの記憶を見る

生活 Runtime の世界時刻を進めたあと、Memory を検索できる。最初のコマンドは体験・知識・技能から重要度と経過時間に応じた最大8件を取得する。続くコマンドでは甘味の経験と知識をそれぞれ検索する。

```sh
curl 'http://localhost:8796/demo/runtime/memories'
curl 'http://localhost:8796/demo/runtime/memories?type=experience&tag=taste%3Asweet'
curl 'http://localhost:8796/demo/runtime/memories?type=knowledge&tag=sweet'
curl 'http://localhost:8796/demo/runtime/memories?type=skill'
```

`tag` を複数指定できる。`subject` には対象の ID、`from` と `to` には世界時刻の秒数を指定できる。期間は開始時刻を含み、終了時刻を含まない。各記憶の `importance` は重要度、`expiresAt` は保持期限の世界時刻で、`null` は期限なしを表す。検索は処理済み時刻 `simulatedTo` を基準にするため、時刻を進めて期限を迎えた記憶は結果から外れる。

## 生活世界のミルナと話す

先に起動した Worker の [生活 Runtime の会話画面](http://localhost:8796/demo/runtime/chat) を開く。生活の実績から定型の返答を作るテスト画面で、朝食だけの従来デモとは別の保存先を使う。

1. 朝7時から始まる新しい生活世界で「朝なに食べた？」と質問する。
2. 「8分進める」を押し、処理が終わったら同じ質問をする。ミルナが実際に摂取したものが返答に入る。
3. 「今日は何してた？」と聞いて行動の実績を確認する。
4. 「桜は春に咲くよ」と伝え、「桜はいつ咲くの？」と聞く。伝えた知識を根拠に返答する。

ブラウザを開き直すと、同じ端末 ID と会話 ID に保存した発言と返答を表示する。送信中に画面を閉じた場合も同じリクエスト ID で結果を取得できる。

モデルを接続する場合は、起動コマンドを次のどちらかに変える。Ollama は Mac で起動済みのモデルを使う。Workers AI は Cloudflare のアカウントに接続して実際の推論を行う。検証には新しい保存先を指定する。

```sh
npm --prefix workers/milna run dev:ollama -- --port 8796 --persist-to /tmp/rauna-milna-ollama
npm --prefix workers/milna run dev:workers-ai -- --port 8796 --persist-to /tmp/rauna-milna-workers-ai
```

同じ [生活 Runtime の会話画面](http://localhost:8796/demo/runtime/chat) にモデル名と各返答に使った呼び出し回数・モデル処理時間が出る。モデルが事実を取り違えた場合は生活記録に基づく返答を表示する。実測では Workers AI の Gemma 4 が、Mac の qwen3:4b より速く、相手の好みの記銘と想起もできた。 [会話モデルの比較](milna-model-comparison.md)

状態取得時の `phase` が `conversation_barrier` の間は生活の次の行動を待たせている。`settled` に戻ると世界の進行を再開する。会話画面は処理済み時刻を表示する。音声認識や実機の認証は後続の作業で接続する。

## テストする

```sh
npm --prefix workers/milna test
```

テストでは年末年始と余白の日の換算、初期化の繰り返し、SQLite の再起動、朝食前後の回答、時刻を分けて進めたときの結果を確認する。長期記憶、Workers AI、コンパクトの会話画面は後続の作業とする。[開発計画](development-plan.md)

## 一日を進める

朝7時から夜までの、登校する日を試せる。朝には雨が地面をぬらし、昼に晴れると乾いていく。ミルナは学校に行き、帰宅後は疲れに応じて休む。夜まで進めて「今日は何してた？」と聞くと、朝食・学校・休息・就寝の記録を使って答える。

```sh
curl --json '{"targetSeconds":86399}' http://localhost:8796/demo/advance
curl --json '{"text":"今日は何してた？"}' http://localhost:8796/demo/ask
```

定期処理を試すときは、起動コマンドに `--var DEMO_REAL_START_MS:1` と未使用の `--persist-to` を指定する。この値は、現実時刻のどの UTC ミリ秒をデモの朝7時とするかを決める。検証では古い時刻を指定しているため、処理は2日目の23時59分59秒まで進む。ローカルでは次のコマンドで定期処理を呼び出せる。続けてアクセス時の追いつきを呼び出すと、同じ処理済み時刻が返る。

```sh
curl 'http://localhost:8796/cdn-cgi/local/scheduled?format=json'
curl --json '{}' http://localhost:8796/demo/catch-up
```

## 好みと記憶を見る

初回の朝食で甘いリンゴを食べると、`sweetPreference.score` が 0.60 から 0.65 になる。`count` は学習した回数、`mean` はその経験の評価の平均。同じ時刻まで何度進めても、朝食1回分だけが反映される。前回までのデモで食べ終えた保存には味の評価がないため、未使用の保存先で起動するとこの変化を試せる。

下の例は、翌朝にリンゴを思い出せるかを調べ、その記憶が期限を迎えた時刻でもう一度調べる。`atSeconds` は記憶を探す時刻で、世界の進み具合には影響しない。

```sh
curl --json '{"targetSeconds":25680}' http://localhost:8796/demo/advance
curl --json '{"atSeconds":112080}' http://localhost:8796/demo/recall
curl --json '{"atSeconds":630480}' http://localhost:8796/demo/recall
```

リンゴの記憶は食べてから7日で想起の対象から外れる。今日の食事を答える行動記録と、その経験で変わった好みは保持する。

## ブラウザで話しかける

開発サーバーを起動し、Mac のブラウザで `http://localhost:8796/demo/chat` を開く。「朝なに食べた？」と送ってから「一日の終わりまで進める」を押し、「今日は何してた？」と尋ねると、朝食、学校、休息、就寝の記録を使った返答が表示される。

通常の起動コマンドで定型文デモの画面を使える。ミルナが過ごした日の記録は SQLite に残る。会話を開き直したあとも続けるには、下の Ollama 版を起動する。

## Ollama でミルナの返答を作る

Mac の Ollama が起動している状態で、会話用のモデルを用意し、ローカルの会話サーバーを起動する。

```sh
ollama pull qwen3:4b
npm --prefix workers/milna run dev:ollama -- --port 8798
```

ブラウザで `http://127.0.0.1:8798/demo/chat` を開き、「一日の終わりまで進める」を押す。「今朝のメニューを教えて」と送ると、食事の記録をもとに Ollama が文章を作る。この起動方法では Mac の Ollama に接続する。[Ollama のチャット API](https://docs.ollama.com/api/chat)

画面上部に「Ollama で会話」と表示される。「定型文デモ」と表示された場合は、通常の開発サーバーの画面を開いている。`dev:ollama` の起動時に表示された URL を開く。

| 記憶を試す日 | 質問の例 | 確認すること |
| --- | --- | --- |
| 翌日 | 昨日何食べた？ | 前日の朝食の行動記録を使える。 |
| 2日後 | 一昨日何食べた？ | 日常の行動記録から探す期間を過ぎても、選んで残したリンゴの記憶を使える。 |
| 8日後 | 昔食べたリンゴ、覚えてる？ | 記憶の期限を過ぎていれば「え、忘れちゃった！」と返る。 |

「記憶を試す日」を切り替えると、記憶を探す時点だけが変わる。行動記録は当日と前日、リンゴの記憶は食べてから7日間を初期の検証に使う。

普段の会話では、ミルナの性格・好み・現在の Status、当日と前日の Activity、直近10往復までの会話をまとめて Ollama に渡す。質問に合う Activity を選び出すための呼び出しは行わない。Worker が行動記録に「今日」「昨日」の目印を付け、今朝の朝食の有無も添える。

「一昨日」や「昔」など、最近の行動記録より前のことを聞かれたときは、Ollama が Memory を探す条件を返す。Worker は期限内の記憶を最大5件取得し、返答用の Ollama に添える。該当する記憶がなければ、定型文で思い出せないと返す。これらの検索に進むかは、今回の発言と直前の話題にある日付や言い回しで判定する。

初期記憶を試すには「フィアとはどう知り合ったの？」と聞く。世界設定にある、街の図書館で初めて話した体験を使って答える。この記憶はデモの開始時からあり、日付と期限は未設定。リンゴを食べた記憶には7日間の期限がある。[ミルナとノラセラの暮らし](../worldbuilding/daily-life/README.md#22-友達)

Ollama 版では、送った発言と返答をローカルの SQLite に保存する。同じブラウザで同じ URL を開き直すと、直近10往復を表示し、次の返答にも使う。「記憶を試す日」を切り替えると、その日付の検証用の会話に切り替わる。

返答を受け取れなかった場合は、同じ文をもう一度送れる。すでに保存した返答があればそれを表示する。ブラウザには会話の識別子と送信中の文を保存する。別のブラウザやポートで開くと、その識別子を共有しない。実機の認証は後続とする。

### 会話で教えたことを覚えてもらう

「記憶を試す日」で「今日」を選ぶ。普段の好みや知識を話すと、言語モデルが記憶の候補を取り出す。「覚えてね」と頼む必要はない。Worker は元の発言で確認できた内容を、相手から聞いた知識として保存する。同じ会話に複数の知識を残せる。

| 操作 | 送る文 |
| --- | --- |
| 好みを伝える | わたしは焼き芋が大好き。 |
| 知識を伝える | 地球の桜は春に咲くんだよ。 |
| 好みを尋ねる | 私の好物って何だったっけ？ |
| 知識を尋ねる | 地球の桜はいつ咲くと教えた？ |

新しく保存した知識は、デモの世界時刻で7日経つと想起の対象から外れる。「8日後」に切り替えて同じことを聞くと、自然な忘却を試せる。「今日」に戻すと現在の時点で思い出せる。保持日数は `DEMO_TESTIMONY_RETENTION_DAYS` で調整できる。知識を保存したときや思い出したときの発言は画面に残る。普段の返答を作るとき、モデルに渡す履歴からはそのやり取りを外す。[設計](milna-conversation-memory.md)

### 翌朝まで生活を進める

1日目に「一日の終わりまで進める」を押す。ページを閉じて開き直すと、保存した1日目の23時59分から再開する。「翌朝まで進める」を押すと、2日目の朝7時になり、ミルナが起きる。

「記憶を試す日」を「今日」にして「今朝なに食べた？」と聞くと、まだ朝食前だと答える。「昨日なに食べた？」と聞くと、1日目のリンゴの話をする。画面から時刻を進めるボタンを押すと、記憶を試す日は「今日」に戻る。デモは同じ日課を繰り返す2日分で、各朝に新しいリンゴを1個用意する。
