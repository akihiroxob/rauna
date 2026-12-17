# Mac でミルナの朝食を試す

ローカルのミルナ Worker は、朝7時から始まる検証用の世界を SQLite に保存する。ミルナは台所に移動し、リンゴを見つけて手に取り、7時8分に食べる。テキスト会話は「朝なに食べた？」を扱う。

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

## テストする

```sh
npm --prefix workers/milna test
```

テストでは年末年始と余白の日の換算、初期化の繰り返し、SQLite の再起動、朝食前後の回答、時刻を分けて進めたときの結果を確認する。一日の生活、長期記憶、Workers AI、コンパクトの会話画面は後続の作業とする。[開発計画](development-plan.md)
