# 端末と Worker で共有するミルナの予定表

部屋の表示と会話で、ミルナの居場所・していること・服装を揃えるための予定表。世界設定の日課から作る。端末の部屋はこの予定表に沿って動く。Worker はまだ朝食の検証用設定で動いている。

| ファイル | 内容 |
| --- | --- |
| [`worldbuilding/daily-life/simulation.json`](../worldbuilding/daily-life/simulation.json) | 元になる世界設定の日課 |
| [`assets/schedule/milna-plan.json`](../assets/schedule/milna-plan.json) | 共有の予定表。生成物なので直接編集しない |
| [`assets/room/schedule.rs`](../assets/room/schedule.rs) | 予定表から作る、端末の部屋用の表 |
| [`tests/fixtures/milna-plan.json`](../tests/fixtures/milna-plan.json) | 日時ごとの正しい予定。Rust と TypeScript の試験で使う |

日課を変えたときは作り直し、試験データも見直す。Python の標準ライブラリだけで動く。

```sh
python3 tools/build_schedule.py
```

## 予定の引き方

1. 日本時間の日付をラウナの暦に直す。[暦と表示](architecture/DECISIONS.md#暦と表示)
2. 年渡り・余白の日と、`breaks` の期間は `schoolBreak` の予定を使う。期間は両端の日を含む。冬休みは年をまたぐ。
3. それ以外は `weekdays` を使う。月曜が先頭で、日曜が末尾。
4. `days` から選んだ1日のうち、`start` が現在の分以下で最も遅い予定が、いまの予定。

| 項目 | 意味 |
| --- | --- |
| `start` | 始まる時刻。日本時間の0時からの分。次の予定が始まるまで続く。先頭は必ず0時 |
| `id` | 予定の種類。就寝は `bedtime`、食事は `breakfast`・`lunch`・`snack`・`dinner`。下校の移動は `way-home`、寄り道は `stop-by` |
| `place` | 居場所。名前は `places` にある。ミルナの部屋は `home-2f/milna` |
| `to` | 下校で移動している間の行き先 |
| `wear` | `pajamas`・`home`・`uniform`・`casual`。端末が季節と日付から実際の服を選ぶ |
| `activity` | 世界設定にある説明文。下校中の文だけは生成時に作る |

天気は `dry`（雨なし）の予定だけを使う。雨の日の予定は、端末が天気を受け取れるようになってから扱う。

## 試験

端末は、試験データの日時で予定・場所・服装が合うことと、その日の0時から24時まで1分ごとに部屋の表示が予定表と揃うことを確かめる。

```sh
cargo test --locked -p rauna-app room::
```
