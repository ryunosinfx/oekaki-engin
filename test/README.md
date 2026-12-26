# テスト

Canvas Studio のブラウザE2Eテストです。`test/e2e.mjs` は `src/` をルートとする静的HTTPサーバーを内部で起動し、Playwright の Chromium で実際の描画・操作・PNGダウンロードを確認します。

## 実行方法

```bash
cd test
npm install
npx playwright install chromium
npm test
```

- `npm install` で Playwright を取得します。
- `npx playwright install chromium` でテスト用ブラウザを取得します（初回のみ）。
- `npm test` でテストを実行します。テストサーバーは空きポートを使用するため、事前にサーバーを立てる必要はありません。

## 確認内容

- 初期キャンバスが 1024 × 1024 px であること
- カラーパレットの選択、カスタム色の追加・削除
- ブラシの線幅変更とドラッグ描画
- ストロークの UNDO / REDO
- レイヤー追加、表示切替、不透明度、名前変更、消去、削除の UNDO / REDO
- 消しゴム描画と UNDO / REDO
- キーボードショートカット（`Ctrl+Z`、`Ctrl+Shift+Z`）
- 任意サイズの新規キャンバス作成、入力検証、ダイアログのキャンセル
- PNGダウンロードのファイル名・PNG署名・画像サイズ（1024 × 1024、1200 × 800）
- 狭い画面での横スクロールなし・キャンバス表示
- ブラウザのコンソールエラーなし

## 注意

テストは Chromium のヘッドレス実行を前提としています。デスクトップ環境によっては Chromium のシステム依存ライブラリが必要です。CI などで実行する場合は Playwright 公式の Docker イメージや依存パッケージを利用してください。
