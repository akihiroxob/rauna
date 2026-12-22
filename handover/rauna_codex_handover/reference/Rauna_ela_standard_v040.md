# エラ文字 標準書体 v0.4.0 — 半角寄りの70%幅

## 採用方針

- 現代標準書体の全29字（音素19字、数字10字）を対象とする。
- 中心線のX方向を70%に縮め、Y方向と線幅2.7（48単位の設計グリッド）を維持する。輪郭を縮めるのではなく、中心線を変換してから輪郭化する。
- 数字の送り幅を960から672 font units（1000 UPM）へ変更する。数字は等幅のままとする。
- 音素文字はプロポーショナル。左右の基本ベアリングは72から50、空白は330から231とする。
- PUA U+E000〜E01C、ラテン転写・ASCII数字の別名を維持。古代書体は変更しない。
- 既存の字形原本を維持し、standardスタイルの `horizontal_scale: 0.7` を生成時に適用する。version 0.4.0。OS/2 width class 3。
- 時計のコロンや日付区切りは既存の記号仕様が未決のため、UI側の通常フォント／描画で補う。

## Codexへの作業指示

リポジトリの `worldbuilding/language/script/` に対して、同梱の `Rauna_ela_standard_v040_update.py` をレビューした上で一度だけ実行する。対象は標準書体 v0.3.0。既に変更がある場合はスクリプトを強制適用せず、差分を統合する。

```bash
python3 /path/to/Rauna_ela_standard_v040_update.py worldbuilding/language/script
python3 worldbuilding/language/script/build_font.py --style standard
python3 worldbuilding/language/script/build_font.py --check
python3 worldbuilding/language/script/test_render.py
python3 worldbuilding/language/script/build_preview.py
python3 worldbuilding/language/build_dictionary.py
```

README、標準書体の見本PNG・Web表示、検証コードの固定幅前提、必要なチェックサムも確認して更新する。古代書体の生成物が変わらないことを確認する。実機の時計（466×466）で、特に日付や曜日の小さな文字が読みやすいか評価する。正式な字形の再設計が必要な場合は、横幅調整と別の変更にする。

## 試作検証

Git上の標準字形定義と生成処理を再現したローカル環境で、100%版と70%版を生成。70%版のTTF/WOFF2生成、29字のコード対応、数字10字の等幅672 unitsを検証。Pillowで12/16/24/48pxの各サイズで29字のラスターマスクが完全一致しないことを確認した。これは人間の識別性やESP32実機の描画の保証ではない。Git全体のビルド、古代書体の再生成検証、既存HTMLへの反映はCodex側で行う。Gitには未書き込み。
