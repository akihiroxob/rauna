# ミルナ B18.4 — Codex引き継ぎ統合パッケージ

## この版の目的
承認されたB系統の最新B18.4を、旧版の差分適用なしで読み込み・修正・再生成できるように統合したもの。元のB18.4自己完結HTMLを一次資料として、その中の全データを損失なく分離した。C系統は使用していない。今回はデザインや動作の修正はせず、既存の品質を固定した。

## すぐに確認するもの
- `Milna_B18_4_viewer.html`: 元とSHA-256一致のオフラインビューア。口、表情、小物、衣装、生活/交流動作を含む基準。
- `glb/lod1/home.glb`: 標準版・部屋着。BlenderやGLB対応ツールへ読み込む。18ボーン、33骨格クリップを収録。
- `glb/lod2/home.glb`: 軽量版。PC確認用で、A3D変換後の実機データではない。
- `AGENTS.md`: Codexが最初に読む作業指示。`docs/FORMAT.md`: バイナリ形式・座標・口・表情・小物の仕様。

## ファイル構成
```
Milna_B18_4_Codex/
  README.md
  AGENTS.md
  requirements.txt
  Milna_B18_4_viewer.html
  source/
    manifest.json            # 衣装・LOD・アセット参照
    meshes/lod1/, lod2/      # MLN1 + ウェイト
    textures/lod1/, lod2/    # RGB565
    expressions/256/,512/   # 13表情の矩形パッチ
    rig.json                 # 18ボーン・33クリップ・持続状態
    props.json               # 6小物と変換トラック
    speed_profiles.json
    vertex.glsl, fragment.glsl
    viewer_template.html     # 行動/口/衣装/描画制御、データ埋込前
  glb/lod1/, lod2/           # 7衣装＋2比較状態、各9ファイル
  tools/                     # 抽出・再生成・GLB出力・検証・Blender補助
  docs/                      # 仕様・検証結果・元の変更履歴
  reference/                 # B18.4の比較画像
```

## 再生成（Macなど）
Python 3.10+、NumPy、SciPy、Pillow、Node.jsを使用。最初は変更せずに検証する。

```sh
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python tools/validate_assets.py
node tools/test_viewer.cjs
```

制作データの修正後は以下を実行する。`extract_source.py` は新しい自己完結ビューアからデータを分離するときだけ使う（既存sourceを上書きするので注意）。

```sh
python tools/build_viewer.py
python tools/export_glb.py
python tools/validate_assets.py
node tools/test_viewer.cjs
```

## Blenderで編集する場合
GLBを通常のglTFインポートで開くことができる。`.blend` を作る補助スクリプトもある。Blenderインストール済みMacの例：

```sh
/Applications/Blender.app/Contents/MacOS/Blender \
  -b --python tools/export_blend.py -- --lod 1 --outfit home
```

全衣装・両LODを生成する場合は `--all` に置き換える。出力は `blend/lod1/home.blend` 等。今回はBlender本体がないため、`.blend` の実生成およびBlenderでのインポート検証は未実施。GLB→Blender→MLN1への自動逆変換は未実装で、Codexでの次の制作工程。GLBを編集しただけでは専用ビューアのsourceは変わらない。

## 確定仕様
- 標準/軽量2LOD、7衣装、冬制服マフラー版、冬外出着のボアなし比較版（ボアあり正式採用）。
- 18ボーン、33骨格アニメーション（4,438元サンプル）、13表情、6小物。
- 現行の猫口（上ω、下U）、口の開きと形状の制御、自発交流、自発生活を元HTMLと同一に保持。
- GLBは18個、すべて33クリップと共通18ボーンを持つ。中立閉口、表情差分/小物/状態機械/口GLSLは別データ。座る/眠る保持ループはrig.jsonのdaily_statesを読む。

## 検証
- 元ビューアと再生成HTMLがバイト完全一致。
- 18個すべてのGLBについて、実ファイル再読込、メッシュ・インデックス・UV・ウェイト・中立PNG・骨名・全アニメーションキー・逆バインド/スキニング行列を照合。最大行列要素誤差は約1.71e-7。
- 既存模擬WebGLテストを再実行：10,874描画、5,437行列更新、84組の衣装/LOD/生活動作を通過。
- trimeshで代表2ファイル（標準home、軽量uniform_scarf）の静的メッシュ読み込み確認。
- 実ブラウザ・Blenderでの動作再生、公式glTF validator、厳密な干渉、A3D/ESP32-S3実機は未検証。GLBの見た目/補間は元の専用シェーダーと完全同一とは限らない。

## Codexへの依頼例
「このディレクトリのAGENTS.md・README.md・docs/FORMAT.mdを読み、元のB18.4を変更せずに検証してください。次に、ローカルのRauna/A3Dの実装と照合し、対応するアセットコンバーターと描画/スキニング/表情/小物の移植方針を設計してください。最初は標準/軽量の部屋着で実機に描画することを目標にし、未対応事項を明記してください。」

GitHubへの読み書きはしていない。本ZIPを展開してローカルの作業ディレクトリとしてCodexに渡せばよい。旧版ZIPは不要。
