# Rauna

magical pet for my daughter

## 開発資料

- [作業記録](docs/development-log.md)
- [ミルナの生活シミュレーションと会話の開発計画](docs/development-plan.md)
- [V1 基本設計](docs/architecture.md)
- [設計判断の記録](docs/architecture/DECISIONS.md)
- [引き継ぎ資料](handover/)

## 世界設定資料

- [設定資料の概要・管理方法](worldbuilding/README.md)
- [イラスト入り設定資料集（HTML）](worldbuilding/index.html)
- [世界設定の原本](worldbuilding/Rauna_世界設定_v0.1.md)
- [科学検証・シミュレーション記録](worldbuilding/Rauna_科学検証_v0.1.md)

編集原本、地図、計算結果、再現コードは `worldbuilding/` に集約しています。開発ドキュメントの `docs/` とは分離しています。

### HTML再生成

リポジトリルートから実行（Python 3.9+、Pandocが必要）：

```bash
python3 worldbuilding/scripts/build_atlas.py
```

GitHub Pagesで公開する場合は、リポジトリルートを公開元に設定し、`worldbuilding/` を閲覧入口にします。公開設定は別途行います。
