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

## 別プロダクトへの埋め込み

`src/` 一式をホストプロダクトの任意のディレクトリへ追加し、`src/js/widget-api.js` の `createCanvasStudio` を呼び出すと、指定した `div` の中だけで描画UIを動かせます。入力では画像サイズ・表示サイズ・初期レイヤーの名前／合成モード／固定色などのプロファイルを渡し、出力ではPNGバイトとRGBA画素を `Uint8Array`（TypedArray）として受け取れます。ウィジェットはコンテナの open shadow root 内に構築されるため、ホストページのCSSやIDと競合しません。

```js
import { createCanvasStudio } from './vendor/canvas-studio/src/js/widget-api.js';

const studio = createCanvasStudio({
  container: '#editor',
  imageSize: { width: 1024, height: 1024 },
  widgetSize: { width: 900, height: 720 },
  profile: {
    layers: [
      { name: '背景', blendMode: 'normal', fill: '#ffffff' },
      { name: '線', blendMode: 'multiply', strokeColorLocked: true, fixedColor: '#ef4444' },
    ],
    activeLayer: '線',
    brushSize: 16,
    colorBoundary: 24,
  },
});

const pngBytes = await studio.exportPNG(); // Promise<Uint8Array>
const rgbaBytes = studio.exportRGBA();    // Uint8Array（同期）
```

詳細な入力契約、プロファイル項目、返り値、TypedArrayの内容、エラー条件は [docs/embed-api.md](embed-api.md) を参照してください。最小デモは `src/embed-demo.html` です。

## 機能

- **キャンバスサイズ**: デフォルトは 1024 × 1024 px。ヘッダーで幅・高さを指定して任意サイズ（1〜4096 px）の新しいキャンバスを作成できます。
- **描画**: キャンバスをマウス（またはペン・タッチ）でドラッグするとストロークが描かれます。線は丸いキャップで滑らかに補間されます。
- **ブラシ / 消しゴム**: 描画ツールを切り替えられます。消しゴムは透明化（`destination-out`）で、下のレイヤーやチェッカーボードが見えるようになります。
- **線の太さ**: 1〜128 px。スライダー、数値表示、プリセット（2 / 4 / 8 / 16 / 32 / 64 px）から選択できます。
- **カラーパレット**: 12色のプリセット、自由なカラーピッカー、カスタム色の追加・削除。色はパレットに追加しなくてもピッカーから直接使えます。
- **レイヤー**: 追加、選択、名前変更、表示/非表示、不透明度（0〜100%）／透明度（100% − 不透明度）、削除、選択レイヤーの消去。レイヤーは選択中のレイヤーの上に追加されます。各行で合成モード（そのまま／乗算／減算）とストローク色の固定（固定色）を設定できます。サムネイルにはレイヤーの不透明度が反映され、透明な画素はチェッカーボードで表示されます。
- **レイヤー合成**: 「そのまま」は通常の重ね合わせ、「乗算」は色チャンネルの掛け合わせ、「減算」は下の色から上の色をチャンネルごとに引いて0未満を0にクリップします。各行の不透明度も合成に反映され、透明な上の画素は合成に影響しません。PNG保存にも反映されます。
- **範囲選択**: 投げ縄はドラッグで閉じた多角形を選択します。色範囲は「色範囲」ツールで起点をクリックし、境界線の段階（1〜255、初期値24）未満のRGBA差を持つ4隣接の連続画素を選択します。選択はレイヤーごとに保持され、ブラシ／消しゴムは選択範囲内だけに作用します。選択の設定・置換・解除はUNDO／REDOに対応します。
- **選択範囲の画像回転**: 選択中のレイヤーに設定された投げ縄または色範囲の画素だけを、角度（整数−180〜180°、初期値90°）で選択範囲の中心を軸に回転します。回転結果は元の選択範囲内へクリップされ、範囲外へはみ出した画素は破棄され、選択内で空いた場所は透明になります。選択範囲の境界は動かず、範囲外の画素も変更されません。回転は1操作としてUNDO／REDOに記録されます。
- **編集領域の一時回転**: 表示中のキャンバスとポインター入力座標系を角度（整数−180〜180°）で一時的に回転します。キャンバスの画素自体は回転しないため、ブラシ・消しゴム・投げ縄・色範囲は回転表示に合わせて操作できます。ステージに収まるよう表示サイズを自動調整し、「解除」または新規キャンバス作成で0°に戻ります。履歴・PNG／RGBA書き出しには含まれません。
- **UNDO / REDO**: ストローク、消しゴム、レイヤー追加・削除・表示切替・不透明度・名前変更・消去、合成モード、ストローク色の固定／固定色変更、範囲選択の設定・置換・解除を最大60操作まで戻す/やり直せます。
- **PNG保存**: 表示中のレイヤーを各行の合成モードで合成し、実際のキャンバスサイズの PNG としてダウンロードします。背景レイヤーを隠したり消したりした部分は透明として保存されます。選択範囲の着色や境界線は編集用オーバーレイなので PNG には含まれません。
- **フロート入力ウィンドウ**: カラーパレット・描画ツール・レイヤーをそれぞれ独立した小ウィンドウに格納します。タイトルバーをドラッグして移動でき、右下のハンドルでリサイズできます（最小 220 × 150 px。ステージがそれより小さい場合は収まる範囲まで）。外側がステージ外枠または隣接ウィンドウに 10px 以内（10px を含む）で接近すると自動で吸着します。横方向は左端を相手の右端に、右端を相手の左端に接続し、ステージ外枠へは左端／右端基準で接続します。縦方向も同様に上端／下端基準で吸着します。
- **レスポンシブ**: デスクトップではステージ幅いっぱいにキャンバスを表示し、入力ウィンドウをステージ上にフロートさせます。狭い画面ではステージ幅を基準に、パレットと描画ツールを上段の左右2列、レイヤーを下段に配置します。
- **埋め込みAPI**: `widget-api.js` の `createCanvasStudio` で、画像サイズ・表示サイズ・初期レイヤープロファイルを指定して任意の `div` にウィジェットを構築できます。PNGバイト（`Promise<Uint8Array>`）とRGBA画素（`Uint8Array`）をAPIとして取得できます。ウィジェットはコンテナ幅に基づいてレスポンシブ表示されます。

## ショートカット

| 操作 | キー |
| --- | --- |
| 元に戻す | `Ctrl/⌘ + Z` |
| やり直す | `Ctrl/⌘ + Shift + Z` または `Ctrl + Y` |

レイヤー名などのテキスト入力中は、ブラウザ標準のテキスト編集 UNDO/REDO が優先されます。描画中（ドラッグ中）や投げ縄の範囲選択中は履歴操作を実行できません。

## ESM モジュール構成

`src/js/` 以下は DOM やアプリ固有の UI から可能な限り分離し、再利用できる単位に分けています。

| ファイル | 役割 |
| --- | --- |
| `src/js/config.js` | 既定値、色の正規化、キャンバスサイズ検証、合成モード・色範囲の境界線定数 |
| `src/js/profile.js` | 埋め込みプロファイル（画像サイズ、初期レイヤー、合成モード、固定色、パレット、ツール設定）の検証・正規化（DOM非依存） |
| `src/js/palette.js` | カラーパレットの選択・追加・削除モデル（DOM非依存） |
| `src/js/stroke.js` | `Stroke` データ、滑らかな描画、描画モードの上書き、UNDO用パッチ領域の計算 |
| `src/js/layers.js` | `Layer` と `LayerManager`（レイヤー canvas、追加・削除・不透明度／透明度、サムネイルへの不透明度反映、合成モード、色固定、選択範囲の保持） |
| `src/js/history.js` | 汎用 UNDO/REDO スタック（キャンバスや UI に依存しない） |
| `src/js/selection.js` | 投げ縄多角形と色範囲（4隣接フラッドフィル）の選択モデル、範囲の行列圧縮表現と選択境界の矩形・中心計算（DOM非依存） |
| `src/js/selection-rotate.js` | 選択範囲（投げ縄／色範囲）の画素を選択中心で回転し、元の選択形状へクリップ。UNDO用パッチ取得と回転適用（DOM） |
| `src/js/view-rotation.js` | 編集領域の一時回転。表示キャンバスのCSS回転・ステージ内フィット・ポインター座標の逆変換。画素は変更しない（DOM） |
| `src/js/renderer.js` | レイヤー合成（そのまま／乗算／減算）、プレビュー合成、表示 canvas の更新、選択オーバーレイ、合成画像の取得 |
| `src/js/stroke-engine.js` | ポインター入力（一時回転時の座標逆変換を含む）、ドラッグ中のプレビュー、選択範囲でのクリップ、ストローク確定 |
| `src/js/selection-engine.js` | 投げ縄のドラッグと色範囲のクリック入力（一時回転時の座標逆変換を含む）、選択範囲の確定・解除の履歴コマンド |
| `src/js/exporter.js` | 表示レイヤーの合成、PNGダウンロード、PNGバイト（`Promise<Uint8Array>`）とRGBA画素（`Uint8Array`）の返却（選択オーバーレイを含まない） |
| `src/js/ui.js` | パレット・ツール・選択範囲操作・選択画像の回転・編集領域の一時回転・レイヤー一覧（合成モード／色固定）・履歴ボタン・ダイアログ・トースト。ID解決は渡された `Document` / `ShadowRoot` に限定される |
| `src/js/floating-windows.js` | フロート入力ウィンドウのタイトルバードラッグ、右下ハンドルリサイズ、10px以内の外枠・隣接ウィンドウ吸着、ステージ内への拘束、リサイズ追従（DOM） |
| `src/js/app.js` | `mountStudio` による1インスタンスの組み立て、プロファイル適用、フロートウィンドウ管理、一時編集回転とポインター座標変換の接続、新規キャンバス作成、選択エンジン接続、キーボードショートカット。import時の自動実行はなく、埋め込みAPIから再利用できる |
| `src/js/bootstrap.js` | standaloneページの起動エントリ（`mountStudio` を呼び出す） |
| `src/js/widget-api.js` | 埋め込みAPI `createCanvasStudio`。コンテナのshadow root構築、モジュール読み込み、TypedArray出力、複数インスタンス／再利用管理 |
| `src/js/widget-template.js` | standaloneページと埋め込みウィジェットが共有するUIマークアップ |

### UNDO の仕組み

ストロークはベクター情報（点列・色・幅・消しゴム種別）として保持し、確定時に描画範囲のピクセルを `ImageData` としてスナップショットします。UNDO はその範囲を復元し、REDO は同じストロークを描き直します。ストロークのコマンドは確定時の選択範囲を保持するため、REDO でも同じ範囲でクリップされます。レイヤー構造の変更、合成モード、色固定、選択範囲の設定・解除は、それぞれの状態をコマンドの `undo()` / `redo()` で復元します。

## 制限事項

- キャンバスサイズは 1〜4096 px（メモリとブラウザの canvas 上限を考慮した実用的な上限です）。
- UNDO 履歴は最大60操作。履歴を超えた古い操作は破棄されます。
- レイヤーの並び替え（ドラッグによる順序変更）は未実装です。新規レイヤーは選択中のレイヤーの直上に追加されます。
- 減算合成は Canvas 2D にネイティブ機能がないため、レイヤー画像の `getImageData` / `putImageData` を使ってチャンネル減算を行います。
- 色範囲選択は合成画像の画素を4隣接で走査します。キャンバスが大きい場合、クリック後の処理時間が増えます。
- PNG の書き出しにはブラウザの `canvas.toBlob()` と `URL.createObjectURL()` を使用します。

## ランディングページとマニュアル

`landing-pages/` に、スクリーンショットを使った紹介ページと操作マニュアルを配置しています。

| ファイル | 役割 |
| --- | --- |
| `landing-pages/index.html` | Canvas Studioの紹介ページ（LP）。ヒーロー、合成／色固定／範囲選択／埋め込みAPIを含む機能紹介、4ステップ、FAQ |
| `landing-pages/manual.html` | ブラウザで閲覧するHTMLマニュアル。画面構成、描画、パレット、レイヤーの合成／色固定、範囲選択、UNDO／REDO、PNG保存と埋め込みバイナリAPI、ショートカット、FAQ、仕様（11セクション） |
| `landing-pages/assets/base.css` | LPとマニュアル共通のデザイントークン、ヘッダー、ボタン、フッター |
| `landing-pages/assets/landing.css` | LP用のレイアウトとスタイル |
| `landing-pages/assets/manual.css` | マニュアル用のレイアウト、図、表、FAQのスタイル |
| `landing-pages/assets/screenshots/` | 実際のアプリ画面から撮影したスクリーンショット |

LPからアプリ本体へは `../src/`、マニュアルへは `manual.html` でリンクしています。マニュアルからLPへは `index.html` で戻れます。すべてのリンクは前述のルートHTTPサーバーで動作します。

スクリーンショットは実際のUI操作で撮影しています。

- `hero.png`: 合成モードと色固定を設定した4レイヤーの作品と、ステージ上にフロートするパレット、ツール、レイヤーを表示した完成画面
- `drawing.png`, `eraser.png`: ブラシ描画と消しゴムの透明化
- `selection.png`: 投げ縄選択の着色・破線と、範囲内だけに描かれたストローク
- `color-select.png`: 色範囲選択の着色と、範囲内だけに描かれたストローク
- `layers.png`, `palette.png`, `history.png`: 合成モード／色固定付きレイヤーのフロートウィンドウ、ストローク色ルール付きパレットのフロートウィンドウ、履歴バーの実画面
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

テストは、ドラッグ描画、カラーパレット、ブラシ／消しゴム、レイヤー操作、不透明度による合成とサムネイルの透明化、透明度表示、合成モードの画素結果、色固定、投げ縄／色範囲のクリップとUNDO／REDO、PNGサイズ、任意サイズの新規キャンバス、レスポンシブ表示、フロート入力ウィンドウの移動・10px吸着・サイズ変更を確認します。埋め込みAPIについては、任意の `div` への構築、初期プロファイル（レイヤー名・合成モード・固定色・パレット・線幅・境界線・ツール）の適用、shadow rootによる隔離、コンテナ幅レスポンシブ、`exportPNG()` / `exportRGBA()` のTypedArray内容とPNGサイズ、複数インスタンス、入力検証、`destroy()` による復元を確認します。詳細は [test/README.md](../test/README.md) を参照してください。

## ファイル構成

```text
src/
  index.html
  embed-demo.html
  css/
    style.css
    embed.css
  js/
    config.js
    profile.js
    palette.js
    stroke.js
    layers.js
    history.js
    selection.js
    renderer.js
    stroke-engine.js
    selection-engine.js
    exporter.js
    selection-rotate.js
    view-rotation.js
    ui.js
    floating-windows.js
    app.js
    bootstrap.js
    widget-api.js
    widget-template.js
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
      selection.png
      color-select.png
      layers.png
      palette.png
      history.png
      mobile.png
      new-canvas.png
      export.png
docs/
  README.md
  embed-api.md
LICENSE
```
