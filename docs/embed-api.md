# Canvas Studio 埋め込みAPI

Canvas Studio は、別プロダクトのページにディレクトリごと追加し、ESM モジュールを呼び出すだけで指定した `div` の中に描画 UI を構築できます。ホスト側はキャンバス画像のサイズ、表示領域のサイズ、初期レイヤー構成などのプロファイルを渡し、PNG／PSDバイトまたは RGBA 画素を `Uint8Array`（TypedArray）として受け取れます。

## 追加と読み込み

`src/` 一式をホストプロダクト内の任意のディレクトリ（例: `vendor/canvas-studio/src/`）へ配置し、`widget-api.js` を import します。CSS はモジュールの `import.meta.url` を基準に読み込まれるため、ホストHTMLに `<link rel="stylesheet">` を追加する必要はありません。

```html
<div id="editor"></div>

<script type="module">
  import { createCanvasStudio } from './vendor/canvas-studio/src/js/widget-api.js';

  const studio = createCanvasStudio({
    container: '#editor',
    imageSize: { width: 1024, height: 1024 },
    widgetSize: { width: 900, height: 720 },
    profile: {
      layers: [
        { name: '背景', blendMode: 'normal', fill: '#ffffff' },
        {
          name: '線',
          blendMode: 'multiply',
          strokeColorLocked: true,
          fixedColor: '#ef4444',
        },
      ],
      activeLayer: '線',
      palette: ['#111827', '#ef4444', '#3b82f6'],
      color: '#3b82f6',
      brushSize: 16,
      colorBoundary: 24,
      tool: 'brush',
    },
  });

  // PNG バイト（Uint8Array）。canvas.toBlob() を使うため Promise を返す。
  const pngBytes = await studio.exportPNG();
  const blob = new Blob([pngBytes], { type: 'image/png' });
  // 例: await fetch('/api/uploads', { method: 'POST', body: blob });

  // Adobe Photoshop PSD（レイヤー保持、version 1・RGB 8-bit）。同期で取得できる。
  const psdBytes = studio.exportPSD();
  const psdBlob = new Blob([psdBytes], { type: 'image/vnd.adobe.photoshop' });

  // 生の RGBA 画素（Uint8Array）。同期で取得できる。
  const rgbaBytes = studio.exportRGBA();
  console.log(pngBytes.constructor.name, pngBytes.byteLength);
  console.log(psdBytes.constructor.name, psdBytes.byteLength);
  console.log(rgbaBytes.constructor.name, rgbaBytes.byteLength);

  // 各レイヤーをPNGバイナリ＋BASE64URLとして返すJSON文字列。
  const jsonText = await studio.exportJSON();
  const payload = JSON.parse(jsonText);
  console.log(payload.layers.map((layer) => layer.format));

  // studio.destroy();
</script>
```

ブラウザで確認できる最小デモは `src/embed-demo.html`（`http://localhost:8000/src/embed-demo.html`）です。

## `createCanvasStudio(options)` の入力契約

`createCanvasStudio` は指定コンテナへ同期的にウィジェットを構築し、コントローラーを返します。CSS の読み込み自体はブラウザの通常の非同期処理ですが、描画・書き出しAPIはスタイル読み込み完了前でも利用できます。

| 項目 | 必須 | 内容 |
| --- | --- | --- |
| `container` | 必須 | 対象の `HTMLElement` またはそれを解決するCSSセレクター。描画UIはこの要素の内部（open shadow root）に構築されます。 |
| `imageSize` | 任意 | キャンバス画像の解像度 `{ width, height }`。整数1〜4096 px。省略時は `1024 × 1024 px`。 |
| `widgetSize` | 任意 | 画面内の表示領域 `{ width, height }`。正の数値（px）。指定時はコンテナの inline `width` / `height` を設定します。省略時はコンテナの既存CSSサイズを使用します。 |
| `profile` | 任意 | 初期レイヤー（描画／テキスト種別、合成モード、固定色、不透明度、テキストのSVG相当モデル）、パレット、色、線幅、色範囲の境界線、ツールを定義するオブジェクト。省略時は通常の初期状態です。 |

`widgetSize` はUIの表示サイズ、`imageSize` はPNG／PSD／RGBAの実画素サイズです。コンテナには高さが必要です。`widgetSize` を渡さない場合は、ホストCSSで対象 `div` の幅・高さを設定してください。

## `profile` の契約

### `layers`

`layers` は**下から上**の順で並べます。画面のレイヤー一覧には上から表示されます。省略時は白背景1枚です。空配列はエラーになります。

| 項目 | 既定値 | 内容 |
| --- | --- | --- |
| `name` | 先頭は `背景`、以降は `レイヤー n` | 1〜40文字の文字列。 |
| `blendMode` | `normal` | `normal`（そのまま）、`multiply`（乗算）、`subtract`（減算）。日本語表示名 `そのまま` / `乗算` / `減算` も受け付けます。 |
| `strokeColorLocked` | `false` | `true` の場合、このレイヤーへのストロークはパレット選択色ではなく固定色を使います。 |
| `fixedColor` | `#111827` | CSS hex color（`#rgb` も正規化）。固定色の設定値。 |
| `opacity` | `1` | 0〜1。UIでは不透明度（0〜100%）と、その補数である透明度（100% − 不透明度）を表示し、サムネイルにも不透明度を反映。 |
| `visible` | `true` | 初期表示状態。 |
| `fill` | 最下層は `#ffffff`、それ以外は透明 | 初期塗り色。明示的に `fill: null` を渡すと透明な最下層を作れます。 |
| `kind` | `paint` | `paint`（描画レイヤー）または `text`（SVG相当のテキストレイヤー）。テキストレイヤーはブラシ／消しゴム描画と範囲選択の対象にならず、キャンバスドラッグで文字を移動できます。 |
| `text` | 省略時は空の中央配置テキスト | `kind: 'text'` のときのSVG相当モデル。`content`、`x`、`y`、`style` を持ちます。描画レイヤーに `text` を渡すとエラーになります。 |

### テキストレイヤーの `text` とCSS/SVGスタイル

`text` は `kind: 'text'` のレイヤーで使います。文字モデルはSVGマークアップ（`<svg>` / `<text>` / 複数行の `<tspan>`）として保持され、表示・PNG／RGBA書き出し時にCanvasへラスタライズされて他のレイヤーへ統合されます。SVGモデル自体は画素に置き換えられません。

| 項目 | 既定値 | 内容 |
| --- | --- | --- |
| `content` | `''` | 最大2000文字の文字列。改行は複数行の `<tspan>` に変換されます。 |
| `x` | 画像幅の中央（整数） | 0〜画像幅。SVGのテキスト基準X。 |
| `y` | 画像高の中央（整数） | 0〜画像高。SVGのテキスト基準Y。 |
| `style.fontFamily` | `'sans-serif'` | CSS font-family文字列（最大120文字、`;`・`{}`・`<`・`>`は拒否）。 |
| `style.fontSize` | `48` | 8〜1024 px。 |
| `style.fontWeight` | `600` | 100〜900の数値、または `normal` / `bold`（`normal`→400、`bold`→700）。 |
| `style.fontStyle` | `'normal'` | `normal` または `italic`。 |
| `style.fill` | `'#111827'` | CSS hex color。文字の塗り色。 |
| `style.stroke` | `null` | CSS hex color、`'none'`、`null`。縁取り色。 |
| `style.strokeWidth` | `2` | 0〜64 px。縁取り幅。`stroke` がnull／noneまたは幅0では縁取りなし。 |
| `style.strokeLineJoin` | `'miter'` | `miter` / `round` / `bevel`。 |
| `style.strokeLineCap` | `'butt'` | `butt` / `round` / `square`。 |
| `style.letterSpacing` | `0` | −50〜100 px。 |
| `style.lineHeight` | `1.3` | 0.5〜3倍。SVGの複数行では `<tspan>` の `dy`（fontSize × lineHeight）として表現します。 |
| `style.opacity` | `1` | 0〜1。文字自体の不透明度（レイヤーの不透明度とは独立）。 |
| `style.textDecoration` | `'none'` | `none` / `underline` / `line-through` / `underline line-through`。 |
| `style.textAnchor` | `'middle'` | `start` / `middle` / `end`。UIでは左揃え／中央揃え／右揃えとして表示します。 |
| `style.dominantBaseline` | `'alphabetic'` | `alphabetic` / `middle` / `top` / `bottom` / `hanging`。 |

背景色、枠線、余白、影などSVGテキストで表現できないCSSは保持しません。SVGマークアップには対応するCSSプロパティが `style` 属性として、`text-anchor` / `dominant-baseline` はSVG属性として出力されます。

### その他のプロファイル項目

| 項目 | 既定値 | 内容 |
| --- | --- | --- |
| `activeLayer` | 最上層 | 0始まりのレイヤー番号（下→上）またはレイヤー名（同名がある場合は最初に一致したレイヤー）。省略時は最上層を選択します。 |
| `palette` | 12色の既定パレット | 1色以上の配列。`'#rrggbb'` 文字列または `{ value, name? }`。プロファイル由来の色は組み込み色として扱い、UIから削除できるのは後から追加したカスタム色のみです。 |
| `color` | パレット先頭色 | 初期選択色。パレットにない色も指定できます。 |
| `brushSize` | `8` | 整数1〜128 px。 |
| `colorBoundary` | `24` | 色範囲選択の境界線段階。整数1〜255。RGBA差がこの値**以上**の画素を境界として選択から除外します。 |
| `tool` | `brush` | `brush` / `eraser` / `lasso` / `color-select`。 |

## 返り値（コントローラー）と TypedArray API

`createCanvasStudio` は次のコントローラーを返します。

| プロパティ / メソッド | 返り値 | 内容 |
| --- | --- | --- |
| `container` | `HTMLElement` | ウィジェットを構築したコンテナ。 |
| `shadowRoot` | `ShadowRoot` | ウィジェットの open shadow root。 |
| `exportPNG()` | `Promise<Uint8Array>` | 表示中のレイヤーを合成モード込みで合成した PNG バイト。PNG署名・幅・高さを含む実際のPNGデータ。`canvas.toBlob()` が非同期のため Promise。 |
| `exportPSD()` | `Uint8Array` | Adobe Photoshop PSD（version 1・RGB 8-bit）バイトを同期返却。キャンバスの全レイヤーを上から下の順で保持し（非表示レイヤーは非表示フラグ付き）、Unicode名、表示／非表示、不透明度、合成モード、レイヤー境界、RLEチャンネル、表示中レイヤーの合成画像を書き出す。 |
| `exportRGBA()` | `Uint8Array` | 生のRGBA画素を同期返却。左上画素から行優先、1画素4バイト（R, G, B, A）、全長は `width × height × 4`。 |
| `exportJSON()` | `Promise<string>` | 各レイヤーの形式とBASE64URLバイナリをJSON文字列で返す。`layers` は下から上の順で、各項目に `format`（`png`）と `binaryBase64Url` を含む。`canvas.toBlob()` が非同期のため Promise。 |
| `getProfile()` | object | 現在の状態のスナップショット。画像サイズ、各レイヤーの名前・`kind`・合成モード・固定色設定・不透明度・表示状態、テキストレイヤーの `text` モデルとシリアライズ済みSVG `svg` マークアップ、選択レイヤー番号、パレット、選択色、線幅、境界線、ツールを含む。 |
| `destroy()` | `void` | 入力リスナー・タイマーを除去し、shadow root の内容を消去し、`widgetSize` で変更したコンテナ inline サイズを復元します。 |

`exportPNG()`、`exportPSD()`、`exportRGBA()` は `Uint8Array`（TypedArray）を返し、`exportJSON()` はJSON文字列を返します。内容は異なります。

- `exportPNG()` は**エンコード済みPNGバイト**です。PNGとして保存・アップロードする場合はそのまま `Blob` やHTTP body に渡せます。
- `exportPSD()` は**エンコード済みAdobe Photoshop PSDバイト**です。`8BPS` 署名から始まり、PNGと同じ表示レイヤー合成結果を合成画像として含みます。保存・アップロードには `image/vnd.adobe.photoshop` または `.psd` としてそのまま渡せます。
- `exportRGBA()` は**圧縮されていない画素配列**です。PNG／PSD署名ではないため、画像ファイルとして保存するにはPNG／PSDエンコードが必要です。
- `exportJSON()` は**JSON文字列**です。`Content-Type: application/json` のHTTP応答やファイルにそのまま渡せます。`layers` の各要素をPNGとしてデコードし、`binaryBase64Url` から復元できます。
- PNG／PSD／RGBAの3つとも表示用キャンバス上のプレビューや選択範囲の着色・境界線オーバーレイを含みません。非表示レイヤーは合成画像に含まれず、各レイヤーの合成モード（そのまま／乗算／減算）、不透明度・透明度、固定色設定は反映されます。テキストレイヤーのSVGモデルは書き出し時にラスタライズされ、レイヤーの上下関係と合成モードに従って統合されます。
- 選択画像の回転はレイヤーの画素を変更するため、確定済みの内容としてPNG／PSD／RGBA／JSON各レイヤーに反映されます。編集領域の一時回転は表示とポインター入力座標だけの一時的な変更であり、書き出し画像には含まれません。

### JSON出力（レイヤーごとの形式とBASE64URLバイナリ）

`exportJSON()` は次の形のJSON文字列を返します。`layers` はプロファイル／`getProfile().layers` と同じ**下から上**の順です。

```json
{
  "width": 480,
  "height": 360,
  "layerCount": 3,
  "layerOrder": "bottom-to-top",
  "binaryEncoding": "base64url",
  "layers": [
    {
      "index": 0,
      "name": "黄の背景",
      "kind": "paint",
      "blendMode": "normal",
      "opacity": 1,
      "visible": true,
      "format": "png",
      "binaryBase64Url": "iVBORw0KGgo..."
    }
  ]
}
```

- 各レイヤーの `binaryBase64Url` は、そのレイヤーの描画用キャンバスをPNGへエンコードしたバイト列を**パディングなしのBASE64URL**（RFC 4648 §5、`+`→`-`、`/`→`_`、末尾の`=`なし）にした文字列です。`format` は `png` です。
- バイナリはレイヤー自身の実画素で、透明度・テキストラスタライズ結果を含みます。レイヤーの不透明度・表示／非表示・合成モードはバイナリに焼き込まず、各項目の `opacity` / `visible` / `blendMode` メタデータとして別に保持します。非表示レイヤーも自身のバイナリを返します。
- テキストレイヤーはSVGモデルをラスタライズした描画用キャンバスをPNGバイナリとして返します。編集可能なSVGモデルは `getProfile()` の `text` / `svg` に保持されます。
- `exportJSON()` はPNGエンコード（`canvas.toBlob()`）を含むため `Promise<string>` を返します。埋め込みAPIではタブ機能を無視するため、ウィジェットの単一キャンバスのレイヤーを返します。

### PSD出力のレイヤー保持

- `exportPSD()` のレイヤーレコードは**上から下**の順です。`layers` プロファイルは下から上ですが、出力時に反転して保持します。
- 各レイヤーには境界（ドキュメント全体）、Unicode名（`luni` ブロック）と4バイト境界のASCII代替名、表示／非表示フラグ（非表示時はbit `0x02`）、不透明度（`0〜1` を `Math.round(opacity * 255)` の1バイトへ変換）、合成モードキー（`normal`→`norm`、`multiply`→`mul `、`subtract`→`fsub`）を書き込みます。
- 各レイヤーのチャンネルは透明度（`-1`）、R（`0`）、G（`1`）、B（`2`）の順で、PackBits RLE（compression `1`）として保存します。合成画像にも同じRLEを使い、透明な合成結果では4チャンネルと負のレイヤー数符号規約、不透明な合成結果では3チャンネルを使います。
- テキストレイヤーは書き出し時にSVGモデルをラスタライズし、通常のレイヤー画素として保持します。編集可能なPSDタイプレイヤーメタデータ（文字内容・SVGスタイル）はPSDに埋め込まず、アプリ側の `getProfile()` / SVGモデルが保持します。
- 埋め込みAPIでは画像タブ機能を無視するため、`exportPSD()` はウィジェットの単一キャンバスの表示レイヤーを返します。

## 埋め込み時の挙動

- **DOM/CSSの隔離**: UIはコンテナの open shadow root 内に構築され、既存の `style.css` と専用の `embed.css` を読み込みます。ホストページの `body` レイアウトやCSS変数をウィジェット側へ持ち込まず、ウィジェットのスタイルをホストページ全体へ漏らしません。
- **コンテナ幅に基づくレスポンシブ**: ウィジェットはホストのビューポートではなく、コンテナ自身の幅で配置を切り替えます。狭い `div` でもキャンバスはステージ幅に合わせて縮小され、入力ウィンドウはフロート配置になります。
- **独立した複数インスタンス**: 別々のコンテナに複数ウィジェットを構築できます。各インスタンスは独自のキャンバス、レイヤー、履歴、ID解決、キーボードショートカットを持ちます。1つのコンテナで同時に複数のウィジェットは構築できません。
- **キーボード**: `Ctrl/⌘ + Z`、`Ctrl/⌘ + Shift + Z`、`Ctrl + Y` はウィジェット内部の入力にだけ作用します。テキスト入力中はブラウザ標準の編集UNDO/REDOが優先されます。
- **再利用**: `destroy()` 後、同じコンテナを再び渡せます（このAPIが作成したshadow rootを再利用します）。ホスト側が独自にshadow rootを付けているコンテナは使用できません。
- **画像タブは無効**: `createCanvasStudio` は `mountStudio` に `tabs: false` を渡すため、ライブラリとしての呼び出しでは画像タブ機能を無視します。共有UIマークアップにはタブバー要素が含まれますが hidden のままで、タブ項目・追加操作は表示されません。埋め込みコントローラーは従来どおり1つのキャンバス／レイヤー／履歴だけを扱います。
- **新規キャンバス**: ウィジェット内の「新しいキャンバスを作成」は既存アプリと同じく履歴を消去し、白背景1枚の通常状態へ戻します。`profile` は構築時の初期構成であり、新規作成時に再適用されません。

## 入力エラー

不正な入力は `TypeError` または `RangeError` で拒否され、コンテナのDOMは変更されません。

- `container` が `HTMLElement` にならない
- `imageSize` が1〜4096の整数でない
- `widgetSize` が正の数値でない
- `profile.layers` が空・項目がオブジェクトでない・名前が1〜40文字でない
- `blendMode` が許可された3種（または日本語表示名）でない
- `strokeColorLocked` / `visible` がbooleanでない
- `fixedColor` / `fill` / palette / color がhex colorにならない
- `opacity` が0〜1でない
- `kind` が `paint` / `text` でない、または描画レイヤーに `text` が渡されている
- テキストの `content` が文字列でない／2000文字超、`x` / `y` が画像範囲外、`fontSize` / `fontWeight` / `strokeWidth` / `letterSpacing` / `lineHeight` / `opacity` などのCSS/SVGスタイル値が範囲外
- `activeLayer` の番号・名前が存在しない
- `brushSize` / `colorBoundary` が範囲外
- `tool` が許可された4種でない
- 同一コンテナに稼働中のウィジェットがある

## モジュール構成との関係

`widget-api.js` は既存の `app.js`、`profile.js`、`ui.js`、`exporter.js`、`psd.js` などの再利用可能なESMモジュールをそのまま呼び出します。standaloneページは `bootstrap.js` から `mountStudio({ tabs: true })` を呼び、埋め込みは `widget-api.js` が shadow root を用意して同じ `mountStudio` を `tabs: false` で呼びます。描画・レイヤー・合成・選択・履歴のロジックを埋め込み用に複製していません。タブごとのレイヤー・履歴管理と非表示タブのPNG圧縮／復元は standalone の `app.js` 側だけにあり、埋め込みでは実行されません。

関連ファイル:

- `src/js/widget-api.js`: 公開ファクトリ `createCanvasStudio`
- `src/js/psd.js`: Adobe Photoshop PSD（version 1・RGB 8-bit）エンコーダ
- `src/js/profile.js`: プロファイル検証・正規化
- `src/js/selection-rotate.js`: 選択範囲内の画像回転
- `src/js/svg-text.js`: SVG相当のテキストモデル、CSS/SVGスタイル、SVGマークアップ、Canvasラスタライズ
- `src/js/text-engine.js`: テキストレイヤーのドラッグ移動とUNDO/REDO
- `src/js/view-rotation.js`: 編集領域の一時回転とポインター座標変換
- `src/js/widget-template.js`: standaloneページと共有するUIマークアップ（埋め込みではタブバーを hidden にする）
- `src/css/embed.css`: shadow root用のシェルとコンテナ幅レスポンシブ
- `src/embed-demo.html`: ホスト側からの呼び出しデモ
