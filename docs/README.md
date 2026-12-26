# Canvas Studio

HTML・CSS・ESM JavaScriptだけで動くブラウザお絵描きツールです。ビルドや外部ライブラリは不要です。

## 起動方法

アプリ本体は `src/`、紹介ページとマニュアルは `landing-pages/` にあります。ESM（`<script type="module">`）を使っているため、`src/index.html` を `file://` で直接開くと Chromium 系ブラウザの CORS 制限で読み込めません。リポジトリのルートでローカル HTTP サーバーを起動してください。

```bash
python3 -m http.server 8000
```

その後、以下のURLをブラウザで開きます。

- アプリ本体: `http://localhost:8000/src/`
- ランディングページ: `http://localhost:8000/landing-pages/`
- HTMLマニュアル: `http://localhost:8000/landing-pages/manual.html`

紹介ページとマニュアルはスクリーンショットを使ったHTMLで、ブラウザでそのまま閲覧できます。

## 機能

- **キャンバスサイズ**: デフォルトは 1024 × 1024 px。ヘッダーで幅・高さを指定して任意サイズ（1〜4096 px）の新しいキャンバスを作成できます。
- **描画**: キャンバスをマウス（またはペン・タッチ）でドラッグするとストロークが描かれます。線は丸いキャップで滑らかに補間されます。
- **ブラシ / 消しゴム**: 描画ツールを切り替えられます。消しゴムは透明化（`destination-out`）で、下のレイヤーやチェッカーボードが見えるようになります。
- **線の太さ**: 1〜128 px。スライダー、数値表示、プリセット（2 / 4 / 8 / 16 / 32 / 64 px）から選択できます。
- **カラーパレット**: 12色のプリセット、自由なカラーピッカー、カスタム色の追加・削除。色はパレットに追加しなくてもピッカーから直接使えます。
- **レイヤー**: 追加、選択、名前変更、表示/非表示、不透明度（0〜100%）、削除、選択レイヤーの消去。レイヤーは選択中のレイヤーの上に追加されます。
- **UNDO / REDO**: ストローク、消しゴム、レイヤー追加・削除・表示切替・不透明度・名前変更・消去を最大60操作まで戻す/やり直せます。
- **PNG保存**: 表示中のレイヤーを合成し、実際のキャンバスサイズの PNG としてダウンロードします。背景レイヤーを隠したり消したりした部分は透明として保存されます。
- **レスポンシブ**: デスクトップではキャンバスとサイドバーの2カラム、狭い画面では縦積みになります。

## ショートカット

| 操作 | キー |
| --- | --- |
| 元に戻す | `Ctrl/⌘ + Z` |
| やり直す | `Ctrl/⌘ + Shift + Z` または `Ctrl + Y` |

レイヤー名などのテキスト入力中は、ブラウザ標準のテキスト編集 UNDO/REDO が優先されます。描画中（ドラッグ中）は履歴操作を実行できません。

## ESM モジュール構成

`src/js/` 以下は DOM やアプリ固有の UI から可能な限り分離し、再利用できる単位に分けています。

| ファイル | 役割 |
| --- | --- |
| `src/js/config.js` | 既定値、色の正規化、キャンバスサイズ検証 |
| `src/js/palette.js` | カラーパレットの選択・追加・削除モデル（DOM非依存） |
| `src/js/stroke.js` | `Stroke` データ、滑らかな描画、UNDO用パッチ領域の計算 |
| `src/js/layers.js` | `Layer` と `LayerManager`（レイヤー canvas、追加・削除・不透明度など） |
| `src/js/history.js` | 汎用 UNDO/REDO スタック（キャンバスや UI に依存しない） |
| `src/js/renderer.js` | レイヤー合成、プレビュー合成、表示 canvas の更新 |
| `src/js/stroke-engine.js` | ポインター入力、ドラッグ中のプレビュー、ストローク確定 |
| `src/js/exporter.js` | 表示レイヤーの合成と PNG ダウンロード |
| `src/js/ui.js` | パレット・ツール・レイヤー一覧・履歴ボタン・ダイアログ・トースト |
| `src/js/app.js` | モジュールの組み立て、新規キャンバス作成、キーボードショートカット |

### UNDO の仕組み

ストロークはベクター情報（点列・色・幅・消しゴム種別）として保持し、確定時に描画範囲のピクセルを `ImageData` としてスナップショットします。UNDO はその範囲を復元し、REDO は同じストロークを描き直します。レイヤー構造の変更やレイヤー消去は、それぞれの状態をコマンドの `undo()` / `redo()` で復元します。

## 制限事項

- キャンバスサイズは 1〜4096 px（メモリとブラウザの canvas 上限を考慮した実用的な上限です）。
- UNDO 履歴は最大60操作。履歴を超えた古い操作は破棄されます。
- レイヤーの並び替え（ドラッグによる順序変更）は未実装です。新規レイヤーは選択中のレイヤーの直上に追加されます。
- PNG の書き出しにはブラウザの `canvas.toBlob()` と `URL.createObjectURL()` を使用します。

## ランディングページとマニュアル

`landing-pages/` に、スクリーンショットを使った紹介ページと操作マニュアルを配置しています。

| ファイル | 役割 |
| --- | --- |
| `landing-pages/index.html` | Canvas Studioの紹介ページ（LP）。ヒーロー、機能紹介、4ステップ、FAQ |
| `landing-pages/manual.html` | ブラウザで閲覧するHTMLマニュアル。画面構成、描画、パレット、レイヤー、UNDO／REDO、PNG保存、ショートカット、FAQ、仕様 |
| `landing-pages/assets/base.css` | LPとマニュアル共通のデザイントークン、ヘッダー、ボタン、フッター |
| `landing-pages/assets/landing.css` | LP用のレイアウトとスタイル |
| `landing-pages/assets/manual.css` | マニュアル用のレイアウト、図、表、FAQのスタイル |
| `landing-pages/assets/screenshots/` | 実際のアプリ画面から撮影したスクリーンショット |

LPからアプリ本体へは `../src/`、マニュアルへは `manual.html` でリンクしています。マニュアルからLPへは `index.html` で戻れます。すべてのリンクは前述のルートHTTPサーバーで動作します。

スクリーンショットは実際のUI操作で撮影しています。

- `hero.png`: 4レイヤーで描いた作品とパレット・レイヤーを表示した完成画面
- `drawing.png`, `eraser.png`: ブラシ描画と消しゴムの透明化
- `layers.png`, `palette.png`, `history.png`: レイヤー、パレット、履歴バーの実画面
- `new-canvas.png`: 任意サイズの新規作成確認ダイアログ
- `export.png`: PNG保存と保存完了トースト
- `mobile.png`: 狭い画面でのレスポンシブ表示
- `initial.png`: マニュアル用の初期画面

## テスト

`test/` に Playwright を使ったブラウザE2Eテストがあります。テスト内で `src/` の静的HTTPサーバーを起動するため、事前に別サーバーを立てる必要はありません。

```bash
cd test
npm install
npx playwright install chromium
npm test
```

テストは、ドラッグ描画、カラーパレット、ブラシ／消しゴム、レイヤー操作、UNDO／REDO、PNGサイズ、任意サイズの新規キャンバス、レスポンシブ表示を確認します。詳細は [test/README.md](../test/README.md) を参照してください。

## ファイル構成

```text
src/
  index.html
  css/style.css
  js/
    config.js
    palette.js
    stroke.js
    layers.js
    history.js
    renderer.js
    stroke-engine.js
    exporter.js
    ui.js
    app.js
test/
  .gitignore
  e2e.mjs
  package.json
  package-lock.json
  README.md
landing-pages/
  index.html
  manual.html
  assets/
    base.css
    landing.css
    manual.css
    screenshots/
      hero.png
      initial.png
      drawing.png
      eraser.png
      layers.png
      palette.png
      history.png
      mobile.png
      new-canvas.png
      export.png
docs/
  README.md
LICENSE
```
