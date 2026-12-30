# Canvas Studio 埋め込みAPI

Canvas Studio は、別プロダクトのページにディレクトリごと追加し、ESM モジュールを呼び出すだけで指定した `div` の中に描画 UI を構築できます。ホスト側はキャンバス画像のサイズ、表示領域のサイズ、初期レイヤー構成などのプロファイルを渡し、PNG／PSDバイトまたは RGBA 画素を `Uint8Array`（TypedArray）として受け取れます。

埋め込みウィジェットはホストごとに独立した編集画面を提供し、standaloneページのOPFS保存（専用ディレクトリ `canvas-studio`）およびJSONバックアップのDL／ULを既定で無効化しています。OPFSはstandaloneページの再読み込み時復元用であり、設定・プリセットの自動保存やバックアップボタンも埋め込みウィジェットでは表示されません。埋め込みウィジェットの書き出し・`getProfile()`・`destroy()` の契約には保存ファイルを含みません。

standaloneページのオフライン動作はService Worker `src/sw.js`（スコープ `/src/`）が担当しますが、埋め込みウィジェット自身はService Workerを登録しません。ホストページをオフラインで提供する場合は、ホスト側のキャッシュ／Service Worker方針で `src/` 一式を扱う必要があります。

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
| `profile` | 任意 | 初期レイヤー（描画／テキスト種別、合成モード、固定色、編集ロック、表示非表示、位置オフセット、不透明度、テキストのSVG相当モデル）、パレット、色、スクリーントーン（16種のプリセット／自作ドット定義・密度・2色・初期選択・自作トーン一覧）、ブラシ／消しゴムの各5個プリセット、表示倍率、線幅、色範囲の境界線、ツールを定義するオブジェクト。省略時は通常の初期状態です。 |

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
| `visible` | `true` | 初期表示状態。UIの表示切替は目のアイコンのスイッチで、`role="switch"` と `aria-checked` により表示／非表示の状態を読み上げ機器にも伝えます。切り替えはUIのUNDO／REDO履歴に記録されます。 |
| `editLocked` | `false` | boolean。`true` の場合、この描画レイヤーはブラシ／消しゴム描画、選択レイヤーの消去、投げ縄／色範囲選択、選択画像の回転、テキスト内容・スタイル編集・ドラッグ移動、レイヤー移動モードでのドラッグ／矢印移動を拒否します。ロックの切り替え自体はUIのUNDO／REDO履歴に記録されます。 |
| `offsetX` / `offsetY` | `0` / `0` | レイヤー全体の位置オフセット。整数で、`offsetX` は `−width+1〜width−1`、`offsetY` は `−height+1〜height−1`。描画レイヤーはローカル画素を書き換えず、合成・書き出し・サムネイル時にこのオフセットへ配置します。テキストレイヤーでは描画ラスタの位置として使います。 |
| `fill` | 最下層は `#ffffff`、それ以外は透明 | 初期塗り色。明示的に `fill: null` を渡すと透明な最下層を作れます。 |
| `kind` | `paint` | `paint`（描画レイヤー）または `text`（SVG相当のテキストレイヤー）。テキストレイヤーはブラシ／消しゴム描画と範囲選択の対象にならず、キャンバスドラッグで文字を移動できます。 |
| `text` | 省略時は空の中央配置テキスト | `kind: 'text'` のときのSVG相当モデル。`content`、`x`、`y`、`style` を持ちます。描画レイヤーに `text` を渡すとエラーになります。 |

### `brushPresets` / `eraserPresets`（ブラシ／消しゴムの5個プリセット）

ブラシと消しゴムはそれぞれ5個のサイズプリセットを持ち、UIでは描画ツールウィンドウのプリセット見本をクリックして切り替え、「プリセット設定」から名前・サイズ・色を編集できます。ブラシのプリセットは線幅と単色描画色を切り替え、消しゴムのプリセットは線幅を切り替え、色は保存・表示されますが透明化自体には使われません。プリセット変更はUIのUNDO／REDO履歴には含まれず、`getProfile().brushPresets` / `eraserPresets` に現在の内容が反映されます。

| 項目 | 既定値 | 内容 |
| --- | --- | --- |
| `brushPresets` | 5個の既定ブラシ（`細`2px `#111827`、`標準`8px `#111827`、`中`16px `#ef4444`、`太`32px `#3b82f6`、`特大`64px `#111827`） | 指定時は配列で、要素数は厳密に5。各要素は `name`（前後空白除去後1〜24文字）、`size`（整数1〜128 px）、`color`（CSS hex color `#rgb` / `#rrggbb`、正規化済み）。省略時は既定値。 |
| `eraserPresets` | 5個の既定消しゴム（`細`2px `#94a3b8`、`標準`8px `#94a3b8`、`中`16px `#facc15`、`太`32px `#f97316`、`特大`64px `#ef4444`） | 指定時は配列で、要素数は厳密に5。項目・範囲・正規化は `brushPresets` と同じ。省略時は既定値。 |
| `zoom` | `100` | 表示倍率の整数パーセント。50〜400。UIのスライダーは10%刻み、−／＋ボタンとショートカットも10%刻み、100%ボタンで初期倍率へ戻ります。画像の実解像度は変えず、キャンバスのCSS表示だけを拡縮します。 |

`brushPresets` / `eraserPresets` はUIのプリセット設定と同じ検証規則で、不正な要素数・名前・サイズ・色はエラーになります。プロファイル由来のプリセットはUIで編集でき、編集後の内容は `getProfile()` に反映されます。表示倍率は全体表示ミニウィンドウの表示領域矩形にも反映されます。

### `tone` / `toneSelected` / `customTones`（2色刷りのスクリーントーン）

パレットの色選択肢として、16種のプリセットと自作ドットのスクリーントーンを追加できます。`tone` は現在のトーン設定、`toneSelected` は初期状態でトーンを描画色として選択するかどうかを指定します。`customTones` は自作ドット定義の一覧で、パレットに追加のトーン見本として表示されます。

| 項目 | 既定値 | 内容 |
| --- | --- | --- |
| `tone.pattern` | `dots` | `dots`（網点）、`dots-fine`（細網点）、`dots-large`（粗網点）、`diagonal`（斜線）、`diagonal-reverse`（逆斜線）、`crosshatch`（クロス）、`crosshatch-fine`（細クロス）、`checker`（市松）、`checker-fine`（細市松）、`horizontal`（横線）、`vertical`（縦線）、`grid`（格子）、`diamond`（菱形）、`triangle`（三角）、`waves`（波線）、`zigzag`（ジグザグ）、`custom`（自作ドット）。日本語表示名は受け付けません。 |
| `tone.density` | `50` | 整数1〜100。プリセットパターンの被覆密度（%）。自作ドットの選択時はUIで密度スライダーが無効になり、トーン画素には `tone.custom` の被覆が使われます。 |
| `tone.foreground` | `#111827` | インク色のCSS hex color。 |
| `tone.background` | `#ffffff` | ベース色（2色目）のCSS hex color。 |
| `tone.custom` | 省略時は既定の自作ドット | `tone.pattern` が `custom` のときに使う自作ドット定義。省略時は既定値で補完されます。プリセット選択時は `null` に正規化されます。 |
| `toneSelected` | `false` | boolean。`true` の場合、初期状態でパレットの選択色ではなくトーンを描画色として使います。ただし固定色付きレイヤーとテキストレイヤーでは固定色／テキストのルールが優先されます。 |
| `customTones` | `[]` | 自作ドット定義の配列。各要素は下の自作ドット定義として同じ範囲で検証・正規化されます。パレットの追加トーン見本として表示され、選択中の `tone.custom` が一覧にない場合は自動で加えられます。 |

自作ドット定義（`tone.custom` と `customTones` の各要素）の項目:

| 項目 | 既定値 | 内容 |
| --- | --- | --- |
| `name` | `自作` | 1〜24文字の名前（前後の空白は除去）。UIでは同名の自作トーン追加を拒否します。 |
| `dotSize` | `4` | 整数1〜32 px。ドットの最大直径。被覆率100%のときに直径 `dotSize` px の円になります。 |
| `spacing` | `8` | 整数2〜64 px。ドット中心を置く正方形グリッドの間隔。 |
| `gradientStart` | `100` | 整数0〜100%。文書の投影方向で最小側のドット被覆率（円の直径に対する割合）。 |
| `gradientEnd` | `20` | 整数0〜100%。文書の投影方向で最大側のドット被覆率。 |
| `gradientAngle` | `0` | 整数0〜360度。投影方向の角度。0°は左から右、90°は上から下へ `gradientStart` から `gradientEnd` へ変化します。360°は0°と同じです。 |

自作ドットは、間隔 `spacing` のグリッド上の各中心を基準に半径 `(dotSize / 2) × (被覆率 / 100)` の円を前景インクにし、残りをベース色にします。被覆率は文書幅・高さの投影範囲に対して線形に補間されます。`gradientStart` と `gradientEnd` が同じなら均一なドットグリッドになります。プレビューと実際の描画では円の半径が被覆率に比例するため、被覆率0%では前景ドットが消えます。プリセットパターンは文書座標基準の固定タイル（網点は4px、細網点は3px、粗網点は8px、斜線／クロス／市松／横線／縦線／格子／菱形／三角／波線／ジグザグは8px、細クロス／細市松は4px）で判定されます。

`tone` を省略しても既定の網点スタイルがUIに搭載されます。`profile.color` は通常の単色選択色として別に保持されます。色スウォッチやカラーピッカーを選ぶとトーン選択は解除され、トーンストロークのUNDO／REDO履歴には描いた画素とトーン設定が保持されます。UIの「＋ 自作トーンを追加」設定画面では、名前・ドットサイズ・間隔・グラデーション開始／終了／角度を入力し、プレビューを確認して追加・選択できます。追加した自作トーンはパレットの設定として保持され、`getProfile().customTones` に含まれます。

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
| `tool` | `brush` | `brush` / `eraser` / `lasso` / `color-select` / `layer-move`。`layer-move` は選択レイヤー全体をドラッグ／矢印キーで移動するモードです。 |

## 返り値（コントローラー）と TypedArray API

`createCanvasStudio` は次のコントローラーを返します。

| プロパティ / メソッド | 返り値 | 内容 |
| --- | --- | --- |
| `container` | `HTMLElement` | ウィジェットを構築したコンテナ。 |
| `shadowRoot` | `ShadowRoot` | ウィジェットの open shadow root。 |
| `exportPNG()` | `Promise<Uint8Array>` | 表示中のレイヤーを位置オフセットと合成モード込みで合成した PNG バイト。PNG署名・幅・高さを含む実際のPNGデータ。`canvas.toBlob()` が非同期のため Promise。 |
| `exportPSD()` | `Uint8Array` | Adobe Photoshop PSD（version 1・RGB 8-bit）バイトを同期返却。キャンバスの全レイヤーを上から下の順で保持し、各レイヤーラスタと合成画像は位置オフセットを反映したドキュメント座標で保存し（非表示レイヤーは非表示フラグ付き）、Unicode名、表示／非表示、不透明度、合成モード、レイヤー境界、RLEチャンネル、表示中レイヤーの合成画像を書き出す。 |
| `exportRGBA()` | `Uint8Array` | 生のRGBA画素を同期返却。左上画素から行優先、1画素4バイト（R, G, B, A）、全長は `width × height × 4`。 |
| `exportJSON()` | `Promise<string>` | 各レイヤーの形式とBASE64URLバイナリ、位置オフセットをJSON文字列で返す。`layers` は下から上の順で、各項目に `format`（`png`）、`offsetX` / `offsetY` と `binaryBase64Url` を含む。`canvas.toBlob()` が非同期のため Promise。 |
| `getProfile()` | object | 現在の状態のスナップショット。画像サイズ、各レイヤーの名前・`kind`・合成モード・固定色設定・編集ロック・不透明度・表示状態・位置オフセット（`offsetX` / `offsetY`）、テキストレイヤーの `text` モデルとシリアライズ済みSVG `svg` マークアップ、選択レイヤー番号、パレット、選択色、`tone` 設定（`custom` を含む）と `toneSelected`、`customTones` 一覧、線幅、`brushPresets` / `eraserPresets`、表示倍率 `zoom`、境界線、ツールを含む。 |
| `destroy()` | `void` | 入力リスナー・タイマーを除去し、shadow root の内容を消去し、`widgetSize` で変更したコンテナ inline サイズを復元します。 |

`exportPNG()`、`exportPSD()`、`exportRGBA()` は `Uint8Array`（TypedArray）を返し、`exportJSON()` はJSON文字列を返します。内容は異なります。

- `exportPNG()` は**エンコード済みPNGバイト**です。PNGとして保存・アップロードする場合はそのまま `Blob` やHTTP body に渡せます。
- `exportPSD()` は**エンコード済みAdobe Photoshop PSDバイト**です。`8BPS` 署名から始まり、PNGと同じ表示レイヤー合成結果を合成画像として含みます。保存・アップロードには `image/vnd.adobe.photoshop` または `.psd` としてそのまま渡せます。
- `exportRGBA()` は**圧縮されていない画素配列**です。PNG／PSD署名ではないため、画像ファイルとして保存するにはPNG／PSDエンコードが必要です。
- `exportJSON()` は**JSON文字列**です。`Content-Type: application/json` のHTTP応答やファイルにそのまま渡せます。`layers` の各要素をPNGとしてデコードし、`binaryBase64Url` から復元できます。
- PNG／PSD／RGBAの3つとも表示用キャンバス上のプレビューや選択範囲の着色・境界線オーバーレイを含みません。非表示レイヤーは合成画像に含まれず、各レイヤーの位置オフセット、合成モード（そのまま／乗算／減算）、不透明度・透明度、固定色設定は反映されます。テキストレイヤーのSVGモデルは書き出し時にラスタライズされ、レイヤーの上下関係と合成モードに従って統合されます。
- スクリーントーンで描いたストロークは、ストローク形状内に2色のパターン画素としてレイヤーへ書かれます。PNG／PSD／RGBAの合成結果とJSON各レイヤーPNGにはその画素がそのまま反映されます。自作ドットのグラデーションも描画時に文書座標と文書幅・高さから計算された確定画素として保存されます。固定色付きレイヤーでは単色固定色がトーンより優先され、消しゴムはトーン選択に関係なく透明化します。
- 選択画像の回転はレイヤーの画素を変更するため、確定済みの内容としてPNG／PSD／RGBA／JSON各レイヤーに反映されます。編集領域の一時回転は表示とポインター入力座標だけの一時的な変更であり、書き出し画像には含まれません。

### JSON出力（レイヤーごとの形式とBASE64URLバイナリ）

`exportJSON()` の各レイヤーPNGには、テキストのラスタライズ結果と同じように、確定済みのスクリーントーン画素も含まれます。トーンの選択自体・色・密度・自作ドット定義はJSONのレイヤーメタデータには含まれず、レイヤー画素として保持されます。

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
      "offsetX": 0,
      "offsetY": 0,
      "format": "png",
      "binaryBase64Url": "iVBORw0KGgo..."
    }
  ]
}
```

- 各レイヤーの `binaryBase64Url` は、そのレイヤーの描画用キャンバスを位置オフセットへ整列したドキュメント座標の画素としてPNGへエンコードしたバイト列を**パディングなしのBASE64URL**（RFC 4648 §5、`+`→`-`、`/`→`_`、末尾の`=`なし）にした文字列です。`format` は `png` です。
- バイナリは位置オフセットを焼き込んだレイヤー自身のドキュメント座標画素で、透明度・テキストラスタライズ結果を含みます。レイヤーの不透明度・表示／非表示・合成モードはバイナリに焼き込まず、各項目の `opacity` / `visible` / `blendMode` メタデータとして別に保持します。位置オフセットは `offsetX` / `offsetY` メタデータにも保持します。非表示レイヤーも自身のバイナリを返します。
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
- **キーボード**: ウィジェット内部の入力にだけ作用します。`Ctrl/⌘ + Z`、`Ctrl/⌘ + Shift + Z`、`Ctrl + Y` は履歴操作、`Ctrl/⌘ + +` / `=`、`Ctrl/⌘ + -` / `_`、`Ctrl/⌘ + 0` は表示倍率の拡大／縮小／100%復帰です。`tool: 'layer-move'` のときは、入力欄・スライダー・編集可能領域・ミニウィンドウ矩形にフォーカスしていない場合に矢印キーが選択レイヤーを1px、`Shift` 併用で10px移動します。テキスト入力中はブラウザ標準の編集UNDO/REDOが優先されます。新規キャンバス確認ダイアログやレイヤー設定ダイアログが開いている間は履歴・拡大縮小ショートカットを実行しません。
- **再利用**: `destroy()` 後、同じコンテナを再び渡せます（このAPIが作成したshadow rootを再利用します）。ホスト側が独自にshadow rootを付けているコンテナは使用できません。
- **レイヤー設定ダイアログ**: 通常のレイヤー行は表示切替と ↑ / ↓ の順番変更だけを直接編集でき、名前・合成モード・不透明度／透明度・編集ロック・固定色・テキスト設定は読取専用の要約です。各行の設定ボタンから開くダイアログで変更し、「保存する」は1つのUNDO／REDOコマンドとして反映、「キャンセル」または背景クリックは未保存の変更を破棄します。埋め込みウィジェットのshadow root内でも同じダイアログと検証が動作します。
- **画像タブは無効**: `createCanvasStudio` は `mountStudio` に `tabs: false` を渡すため、ライブラリとしての呼び出しでは画像タブ機能を無視します。共有UIマークアップにはタブバー要素が含まれますが hidden のままで、タブ項目・追加操作は表示されません。埋め込みコントローラーは従来どおり1つのキャンバス／レイヤー／履歴だけを扱います。
- **新規キャンバス**: ウィジェット内の「新しいキャンバスを作成」は既存アプリと同じく履歴を消去し、ダイアログで指定した幅・高さと、上から下の順のレイヤー構成（名前・順番・合成モード・編集ロック・固定色・PNG初期読み込み画像）で新しいキャンバスを作成します。初期画像は縦横比を保って中央配置し、拡大はせず縮小のみです。デコード／構成の検証に失敗した場合は既存キャンバス・レイヤー・履歴を維持します。プロファイルの `layers` は構築時の初期構成であり、新規作成時に再適用されません。新規作成ダイアログのサイズ／レイヤー構成プリセットはUIインスタンス内に保持され、次回ダイアログへ引き継がれます。
- **現在のキャンバスへの画像読み込み**: ウィジェット内の「画像を読み込む」ボタンとダイアログは既存アプリと同じく動作します。PNG／JPEG／WebPなどを選び、「新しいレイヤー（選択中のレイヤーの直上）」「選択中のレイヤーへ重ねる」「選択中のレイヤーの内容を置き換える」から読み込み先を選べます。画像は縦横比を保って中央配置し、拡大はせず縮小のみです。読み込みは1つのUNDO／REDOコマンドとして記録され、編集ロック中の描画レイヤーへの重ねる／置き換える操作、テキストレイヤーへの読み込みは拒否されます。デコード失敗時は既存キャンバス・レイヤー・画素・履歴を維持し、ダイアログを開いたままトーストで通知します。`exportPNG()` / `exportPSD()` / `exportRGBA()` / `exportJSON()` にも読み込んだ画像の画素が反映されます。

## 入力エラー

不正な入力は `TypeError` または `RangeError` で拒否され、コンテナのDOMは変更されません。

- `container` が `HTMLElement` にならない
- `imageSize` が1〜4096の整数でない
- `widgetSize` が正の数値でない
- `profile.layers` が空・項目がオブジェクトでない・名前が1〜40文字でない
- `blendMode` が許可された3種（または日本語表示名）でない
- `strokeColorLocked` / `visible` / `editLocked` がbooleanでない
- `offsetX` / `offsetY` が整数でない、または `−width+1〜width−1` / `−height+1〜height−1` の範囲外
- `fixedColor` / `fill` / palette / color がhex colorにならない
- `opacity` が0〜1でない
- `kind` が `paint` / `text` でない、または描画レイヤーに `text` が渡されている
- テキストの `content` が文字列でない／2000文字超、`x` / `y` が画像範囲外、`fontSize` / `fontWeight` / `strokeWidth` / `letterSpacing` / `lineHeight` / `opacity` などのCSS/SVGスタイル値が範囲外
- `tone` がオブジェクトでない、`tone.pattern` が許可された16種または `custom` でない、`tone.density` が1〜100の整数でない、`tone.foreground` / `tone.background` がhex colorでない、`toneSelected` がbooleanでない、`tone.custom` の名前／ドットサイズ／間隔／グラデーション開始・終了／角度が範囲外または型不正、`customTones` が配列でない・その要素の同項目が範囲外または型不正
- `activeLayer` の番号・名前が存在しない
- `brushSize` / `colorBoundary` が範囲外
- `brushPresets` / `eraserPresets` が指定されているのに配列でない、要素数が5でない、要素がオブジェクトでない、名前が1〜24文字でない、サイズが1〜128の整数でない、色がhex colorでない
- `zoom` が50〜400の整数でない
- `tool` が許可された5種（`brush` / `eraser` / `lasso` / `color-select` / `layer-move`）でない
- 同一コンテナに稼働中のウィジェットがある

## モジュール構成との関係

`widget-api.js` は既存の `app.js`、`profile.js`、`ui.js`、`exporter.js`、`psd.js` などの再利用可能なESMモジュールをそのまま呼び出します。standaloneページは `bootstrap.js` から `mountStudio({ tabs: true })` を呼び、埋め込みは `widget-api.js` が shadow root を用意して同じ `mountStudio` を `tabs: false` で呼びます。描画・レイヤー・合成・選択・履歴のロジックを埋め込み用に複製していません。タブごとのレイヤー・履歴管理と非表示タブのPNG圧縮／復元は standalone の `app.js` 側だけにあり、埋め込みでは実行されません。

関連ファイル:

- `src/js/widget-api.js`: 公開ファクトリ `createCanvasStudio`
- `src/js/psd.js`: Adobe Photoshop PSD（version 1・RGB 8-bit）エンコーダ
- `src/js/tone.js`: 16種のプリセットパターン定義・自作ドット定義の正規化・文書寸法を使うグラデーション判定・色プレビュー
- `src/js/presets.js`: ブラシ／消しゴム各5個のプリセット定義・複製・検証・正規化・選択中プリセット判定
- `src/js/zoom.js`: 表示倍率範囲・`ZoomViewport`（CSS表示の拡縮、表示領域矩形、直接スクロール）
- `src/js/profile.js`: プロファイル検証・正規化（レイヤー位置オフセットと `layer-move` ツールを含む）
- `src/js/image.js`: 画像ファイルのデコード・文書中央配置（拡大なし）・描画レイヤーへの描画・ファイル名からのレイヤー名生成
- `src/js/layer-move-engine.js`: レイヤー移動モードのドラッグ・矢印キー入力とUNDO/REDO
- `src/js/selection-rotate.js`: 選択範囲内の画像回転
- `src/js/svg-text.js`: SVG相当のテキストモデル、CSS/SVGスタイル、SVGマークアップ、Canvasラスタライズ
- `src/js/text-engine.js`: テキストレイヤーのドラッグ移動とUNDO/REDO
- `src/js/view-rotation.js`: 編集領域の一時回転とポインター座標変換
- `src/js/widget-template.js`: standaloneページと共有するUIマークアップ（埋め込みではタブバーを hidden にする）
- `src/css/embed.css`: shadow root用のシェルとコンテナ幅レスポンシブ
- `src/embed-demo.html`: ホスト側からの呼び出しデモ
