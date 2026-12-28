/**
 * Markup shared by the standalone page and embedded widgets.
 * Generated from src/index.html so the UI stays identical in both modes.
 */

export const STUDIO_WIDGET_MARKUP = `
  <header class="topbar">
    <div class="brand" aria-label="Canvas Studio">
      <span class="brand-mark" aria-hidden="true">
        <svg viewBox="0 0 32 32" fill="none">
          <rect x="3" y="3" width="26" height="26" rx="8" fill="url(#brand-gradient)"/>
          <path d="M9 22c2.2-.6 4.5-2.2 6.2-4.5 1.8-2.5 2.5-5.2 1.6-6.1-1-1-2.6-.3-3.9 1.2C10.6 15 9.8 18.5 9 22Z" fill="#fff"/>
          <path d="m19.5 8.5 4.5 4.5-3.2 3.7-4.6-4.6 3.3-3.6Z" fill="#fff" opacity=".86"/>
          <defs>
            <linearGradient id="brand-gradient" x1="5" y1="4" x2="27" y2="29" gradientUnits="userSpaceOnUse">
              <stop stop-color="#ff9b73"/>
              <stop offset="1" stop-color="#ff5e7e"/>
            </linearGradient>
          </defs>
        </svg>
      </span>
      <span class="brand-copy">
        <span class="brand-title">Canvas Studio</span>
        <span class="brand-sub">ブラウザで描く、軽いお絵描きツール</span>
      </span>
    </div>

    <div class="header-controls">
      <div class="size-control" aria-label="キャンバスサイズ">
        <label for="canvas-width">幅</label>
        <input id="canvas-width" type="number" min="1" max="4096" step="1" value="1024" inputmode="numeric" autocomplete="off">
        <span class="times" aria-hidden="true">×</span>
        <label for="canvas-height">高さ</label>
        <input id="canvas-height" type="number" min="1" max="4096" step="1" value="1024" inputmode="numeric" autocomplete="off">
        <button class="btn btn-secondary" id="new-canvas-btn" type="button">新規作成</button>
      </div>

      <button class="btn btn-primary" id="export-btn" type="button">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M12 4v11"/>
          <path d="m7.5 10.5 4.5 4.5 4.5-4.5"/>
          <path d="M5 20h14"/>
        </svg>
        <span>PNGで保存</span>
      </button>
      <button class="btn btn-secondary" id="export-psd-btn" type="button" title="レイヤーを保持したPSDとして保存">
        <span>PSDで保存</span>
      </button>
    </div>
  </header>

  <main class="studio">
    <section class="workspace" aria-label="描画キャンバス">
      <div class="tab-bar" id="tab-bar" aria-label="画像タブ" hidden>
        <div class="tab-list" id="tab-list" role="tablist"></div>
        <button class="btn btn-secondary tab-add-btn" id="tab-add-btn" type="button" title="現在の幅・高さで新しい画像タブを作成" aria-label="新しい画像タブを追加">
          <span aria-hidden="true">＋</span>
          <span>新しいタブ</span>
        </button>
        <span class="tab-memory" id="tab-memory"></span>
      </div>

      <div class="workspace-bar">
        <div class="doc-meta">
          <span class="pill" id="doc-size-pill">1024 × 1024 px</span>
          <span class="pill pill-muted" id="active-layer-pill">背景</span>
        </div>

        <div class="history-bar" aria-label="履歴">
          <button class="btn btn-secondary btn-history" id="undo-btn" type="button" title="元に戻す (Ctrl/⌘ + Z)">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M9 14 4 9l5-5"/>
              <path d="M4 9h10a6 6 0 0 1 6 6v5"/>
            </svg>
            <span>元に戻す</span>
          </button>
          <button class="btn btn-secondary btn-history" id="redo-btn" type="button" title="やり直す (Ctrl/⌘ + Shift + Z)">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="m15 14 5-5-5-5"/>
              <path d="M20 9H10a6 6 0 0 0-6 6v5"/>
            </svg>
            <span>やり直す</span>
          </button>
          <span class="history-label" id="history-label">履歴なし</span>
        </div>
      </div>

      <div class="stage-wrap">
        <div class="stage">
          <canvas id="canvas" width="1024" height="1024" aria-label="描画キャンバス。ドラッグして線を描けます。"></canvas>
        </div>
        <aside class="floating-layer" id="floating-layer" aria-label="フロート入力ウィンドウ">
          <section class="panel floating-window palette-panel" id="window-palette" data-window-title="カラーパレット" data-default-width="360" data-default-height="334" aria-labelledby="palette-title">
            <div class="panel-head window-titlebar">
              <span class="window-grip" aria-hidden="true" title="ドラッグして移動">
                <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                  <circle cx="4" cy="4" r="1.3"/>
                  <circle cx="8" cy="4" r="1.3"/>
                  <circle cx="12" cy="4" r="1.3"/>
                  <circle cx="4" cy="8" r="1.3"/>
                  <circle cx="8" cy="8" r="1.3"/>
                  <circle cx="12" cy="8" r="1.3"/>
                </svg>
              </span>
              <div class="window-title-copy">
                <h2 id="palette-title" class="panel-title">カラーパレット</h2>
                <p class="panel-sub">クリックで色を選択。自由な色も追加できます。</p>
              </div>
              <div class="current-color" title="現在の描画色">
                <span class="current-color-chip" id="current-color-chip" aria-hidden="true"></span>
                <span class="current-color-label" id="current-color-label">#111827</span>
              </div>
            </div>

            <div class="window-body">
              <div class="palette-grid" id="palette-grid" role="group" aria-label="パレットの色"></div>

              <div class="picker-row">
                <label class="picker-label" for="color-picker">
                  <input id="color-picker" type="color" value="#ff7a59" aria-label="自由な色を選ぶ">
                  <span>自由な色を選ぶ</span>
                </label>
                <button class="btn btn-secondary btn-small" id="add-color-btn" type="button">パレットへ追加</button>
              </div>
              <p class="stroke-rule" id="stroke-rule">描画色: パレットの選択色</p>
            </div>
            <span class="window-resize-handle" role="img" aria-label="右下をドラッグしてサイズを変更" title="ドラッグしてサイズを変更">
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true">
                <path d="M11 5l2 2"/>
                <path d="M12 3h2v2"/>
                <path d="M5 11l3 3"/>
                <path d="M4 14v-3h3"/>
              </svg>
            </span>
          </section>

          <section class="panel floating-window tools-panel" id="window-tools" data-window-title="描画ツール" data-default-width="380" data-default-height="370" aria-labelledby="tools-title">
            <div class="panel-head window-titlebar">
              <span class="window-grip" aria-hidden="true" title="ドラッグして移動">
                <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                  <circle cx="4" cy="4" r="1.3"/>
                  <circle cx="8" cy="4" r="1.3"/>
                  <circle cx="12" cy="4" r="1.3"/>
                  <circle cx="4" cy="8" r="1.3"/>
                  <circle cx="8" cy="8" r="1.3"/>
                  <circle cx="12" cy="8" r="1.3"/>
                </svg>
              </span>
              <div class="window-title-copy">
                <h2 id="tools-title" class="panel-title">描画ツール</h2>
                <p class="panel-sub">ブラシ、消しゴム、投げ縄、色範囲を切り替えられます。</p>
              </div>
            </div>

            <div class="window-body">
              <div class="tool-switch" role="group" aria-label="描画ツール">
                <button class="tool-btn" id="tool-brush" type="button" aria-pressed="true">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M12 20h9"/>
                    <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>
                  </svg>
                  <span>ブラシ</span>
                </button>
                <button class="tool-btn" id="tool-eraser" type="button" aria-pressed="false">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l8-8c1-1 2.5-1 3.4 0l7 7c1 1 1 2.5 0 3.4L12 21z"/>
                    <path d="M22 21H7"/>
                    <path d="m5 12 9 9"/>
                  </svg>
                  <span>消しゴム</span>
                </button>
                <button class="tool-btn" id="tool-lasso" type="button" aria-pressed="false">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M5 12c0-4 3-7 7-7s7 3 7 7-3 7-7 7-7-3-7-7Z"/>
                    <circle cx="17" cy="17" r="2.2"/>
                    <path d="m17 19 3 2"/>
                  </svg>
                  <span>投げ縄</span>
                </button>
                <button class="tool-btn" id="tool-color-select" type="button" aria-pressed="false">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M12 3l3 5 5 3-5 3-3 5-3-5-5-3 5-3z"/>
                    <circle cx="19" cy="5" r="1.4"/>
                    <circle cx="5" cy="19" r="1.4"/>
                  </svg>
                  <span>色範囲</span>
                </button>
              </div>

              <div class="size-head">
                <span class="size-label">線の太さ</span>
                <output class="size-output" id="brush-size-output" for="brush-size">8 px</output>
              </div>
              <input id="brush-size" class="range" type="range" min="1" max="128" step="1" value="8" aria-label="線の太さ（1〜128 px）">
              <div class="size-presets" id="size-presets" role="group" aria-label="線の太さのプリセット">
                <button class="chip-btn" type="button" data-size="2">2</button>
                <button class="chip-btn" type="button" data-size="4">4</button>
                <button class="chip-btn" type="button" data-size="8">8</button>
                <button class="chip-btn" type="button" data-size="16">16</button>
                <button class="chip-btn" type="button" data-size="32">32</button>
                <button class="chip-btn" type="button" data-size="64">64</button>
              </div>

              <div class="selection-controls">
                <div class="color-boundary-row" id="color-boundary-row" hidden>
                  <div class="size-head">
                    <label class="size-label" for="color-boundary">色変化の境界線</label>
                    <output class="size-output" id="color-boundary-output" for="color-boundary">24段階</output>
                  </div>
                  <input id="color-boundary" class="range" type="range" min="1" max="255" step="1" value="24" aria-label="色変化の境界線（1〜255段階）">
                  <p class="selection-help">クリックした色から n 段階以上変化した画素を境界として扱います。</p>
                </div>
                <div class="selection-status-row">
                  <span class="selection-status" id="selection-status">選択範囲なし</span>
                  <button class="btn btn-secondary btn-small" id="clear-selection-btn" type="button" disabled>選択を解除</button>
                </div>
                <div class="rotation-controls" aria-label="回転">
                  <div class="rotation-row">
                    <label class="rotation-label" for="selection-rotation">選択画像の回転</label>
                    <input class="rotation-angle" id="selection-rotation" type="number" min="-180" max="180" step="1" value="90" inputmode="numeric" aria-label="選択画像の回転角度（-180〜180度）">
                    <output class="rotation-output" id="selection-rotation-output" for="selection-rotation">90°</output>
                    <button class="btn btn-secondary btn-small" id="rotate-selection-btn" type="button" disabled>回転</button>
                  </div>
                  <div class="rotation-row">
                    <label class="rotation-label" for="editing-rotation">編集領域の一時回転</label>
                    <input class="rotation-angle" id="editing-rotation" type="number" min="-180" max="180" step="1" value="0" inputmode="numeric" aria-label="編集領域の一時回転角度（-180〜180度）">
                    <output class="rotation-output" id="editing-rotation-output" for="editing-rotation">0°</output>
                    <button class="btn btn-secondary btn-small" id="reset-editing-rotation-btn" type="button" disabled>解除</button>
                  </div>
                  <p class="selection-help">選択画像の回転は選択範囲内の画素だけを回転します。編集領域の一時回転は表示と入力座標だけを回転し、PNGには影響しません。</p>
                </div>
              </div>
            </div>
            <span class="window-resize-handle" role="img" aria-label="右下をドラッグしてサイズを変更" title="ドラッグしてサイズを変更">
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true">
                <path d="M11 5l2 2"/>
                <path d="M12 3h2v2"/>
                <path d="M5 11l3 3"/>
                <path d="M4 14v-3h3"/>
              </svg>
            </span>
          </section>

          <section class="panel floating-window layers-panel" id="window-layers" data-window-title="レイヤー" data-default-width="380" data-default-height="474" aria-labelledby="layers-title">
            <div class="panel-head window-titlebar">
              <span class="window-grip" aria-hidden="true" title="ドラッグして移動">
                <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                  <circle cx="4" cy="4" r="1.3"/>
                  <circle cx="8" cy="4" r="1.3"/>
                  <circle cx="12" cy="4" r="1.3"/>
                  <circle cx="4" cy="8" r="1.3"/>
                  <circle cx="8" cy="8" r="1.3"/>
                  <circle cx="12" cy="8" r="1.3"/>
                </svg>
              </span>
              <div class="window-title-copy">
                <h2 id="layers-title" class="panel-title">レイヤー</h2>
                <p class="panel-sub">上のレイヤーほど前面に表示されます。</p>
              </div>
              <div class="layer-head-actions">
                <span class="layer-count" id="layer-count">1</span>
                <button class="icon-btn icon-btn-add" id="add-layer-btn" type="button" title="レイヤーを追加" aria-label="レイヤーを追加">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
                    <path d="M12 5v14"/>
                    <path d="M5 12h14"/>
                  </svg>
                </button>
                <button class="icon-btn icon-btn-add icon-btn-text" id="add-text-layer-btn" type="button" title="テキストレイヤーを追加" aria-label="テキストレイヤーを追加">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
                    <path d="M6 5h12"/>
                    <path d="M12 5v14"/>
                  </svg>
                </button>
              </div>
            </div>

            <div class="window-body">
              <div class="layer-list" id="layer-list" aria-label="レイヤー一覧"></div>

              <div class="text-controls" id="text-controls" hidden aria-label="テキストレイヤー設定">
                <div class="text-controls-head">
                  <span class="text-controls-title">テキスト設定</span>
                  <span class="text-controls-layer" id="text-active-name"></span>
                </div>
                <label class="text-field text-field-wide">
                  <span class="text-field-label">文字内容（複数行）</span>
                  <textarea id="text-content" rows="2" maxlength="2000" placeholder="文字を入力..." spellcheck="false"></textarea>
                </label>
                <div class="text-position-row">
                  <label class="text-field">
                    <span class="text-field-label">X (px)</span>
                    <input id="text-x" type="number" min="0" step="1">
                  </label>
                  <label class="text-field">
                    <span class="text-field-label">Y (px)</span>
                    <input id="text-y" type="number" min="0" step="1">
                  </label>
                </div>
                <div class="text-style-grid">
                  <label class="text-field text-field-wide">
                    <span class="text-field-label">フォントファミリー</span>
                    <input id="text-font-family" type="text" maxlength="120" value="sans-serif">
                  </label>
                  <label class="text-field">
                    <span class="text-field-label">フォントサイズ (px)</span>
                    <input id="text-font-size" type="number" min="8" max="1024" step="1" value="48">
                  </label>
                  <label class="text-field">
                    <span class="text-field-label">太さ (100〜900)</span>
                    <input id="text-font-weight" type="number" min="100" max="900" step="1" value="600">
                  </label>
                  <label class="text-field">
                    <span class="text-field-label">字形</span>
                    <select id="text-font-style">
                      <option value="normal">標準</option>
                      <option value="italic">斜体</option>
                    </select>
                  </label>
                  <label class="text-field">
                    <span class="text-field-label">文字色</span>
                    <input id="text-fill" type="color" value="#111827">
                  </label>
                  <label class="text-field">
                    <span class="text-field-label">縁取り</span>
                    <input id="text-stroke-enabled" type="checkbox">
                  </label>
                  <label class="text-field">
                    <span class="text-field-label">縁取り色</span>
                    <input id="text-stroke" type="color" value="#111827">
                  </label>
                  <label class="text-field">
                    <span class="text-field-label">縁取り幅 (px)</span>
                    <input id="text-stroke-width" type="number" min="0" max="64" step="1" value="2">
                  </label>
                  <label class="text-field">
                    <span class="text-field-label">縁取りの角</span>
                    <select id="text-stroke-linejoin">
                      <option value="miter">尖り (miter)</option>
                      <option value="round">丸 (round)</option>
                      <option value="bevel">斜め (bevel)</option>
                    </select>
                  </label>
                  <label class="text-field">
                    <span class="text-field-label">縁取りの端</span>
                    <select id="text-stroke-linecap">
                      <option value="butt">平 (butt)</option>
                      <option value="round">丸 (round)</option>
                      <option value="square">角 (square)</option>
                    </select>
                  </label>
                  <label class="text-field">
                    <span class="text-field-label">字間 (px)</span>
                    <input id="text-letter-spacing" type="number" min="-50" max="100" step="1" value="0">
                  </label>
                  <label class="text-field">
                    <span class="text-field-label">行間（倍数）</span>
                    <input id="text-line-height" type="number" min="0.5" max="3" step="0.1" value="1.3">
                  </label>
                  <label class="text-field">
                    <span class="text-field-label">装飾</span>
                    <select id="text-decoration">
                      <option value="none">なし</option>
                      <option value="underline">下線</option>
                      <option value="line-through">取り消し線</option>
                      <option value="underline line-through">下線＋取り消し線</option>
                    </select>
                  </label>
                  <label class="text-field">
                    <span class="text-field-label">横方向の基準</span>
                    <select id="text-anchor">
                      <option value="left">左揃え</option>
                      <option value="center">中央揃え</option>
                      <option value="right">右揃え</option>
                    </select>
                  </label>
                  <label class="text-field">
                    <span class="text-field-label">縦方向の基準</span>
                    <select id="text-baseline">
                      <option value="alphabetic">アルファベット基準</option>
                      <option value="middle">中央</option>
                      <option value="top">上</option>
                      <option value="bottom">下</option>
                      <option value="hanging">ぶら下げ</option>
                    </select>
                  </label>
                  <label class="text-field text-field-wide">
                    <span class="text-field-label">文字の不透明度 <output id="text-opacity-output">100%</output></span>
                    <input id="text-opacity" type="range" min="0" max="100" step="1" value="100">
                  </label>
                </div>
                <p class="text-help">SVG互換のCSS系スタイルをSVGモデルとして保持し、表示とPNG書き出し時にラスタライズします。キャンバスをドラッグすると文字を移動できます。テキストレイヤーではブラシ / 消しゴム描画と範囲選択は行えません。</p>
              </div>

              <div class="layer-foot">
                <button class="btn btn-secondary btn-small btn-danger-ghost" id="clear-layer-btn" type="button">選択レイヤーを消去</button>
                <span class="layer-foot-note">消去もUNDOできます</span>
              </div>
            </div>
            <span class="window-resize-handle" role="img" aria-label="右下をドラッグしてサイズを変更" title="ドラッグしてサイズを変更">
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true">
                <path d="M11 5l2 2"/>
                <path d="M12 3h2v2"/>
                <path d="M5 11l3 3"/>
                <path d="M4 14v-3h3"/>
              </svg>
            </span>
          </section>
        </aside>
      </div>

      <p class="hint">
        <span class="hint-dot" aria-hidden="true"></span>
        キャンバスをドラッグして描画。<span>Ctrl/⌘ + Z</span> で元に戻す、<span>Ctrl/⌘ + Shift + Z</span> でやり直す。
      </p>
    </section>

  </main>

  <div class="toast" id="toast" role="status" aria-live="polite"></div>

  <dialog class="dialog" id="new-canvas-dialog" aria-labelledby="dialog-title">
    <div class="dialog-card">
      <div class="dialog-icon" aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <rect x="4" y="4" width="16" height="16" rx="3"/>
          <path d="M9 15l3-3 2 2 2-4"/>
        </svg>
      </div>
      <h2 id="dialog-title">新しいキャンバスを作成</h2>
      <p id="dialog-description">新しいキャンバスを作成します。現在の絵と履歴はリセットされます。</p>
      <div class="dialog-actions">
        <button class="btn btn-secondary" id="dialog-cancel" type="button">キャンセル</button>
        <button class="btn btn-primary" id="dialog-confirm" type="button">作成する</button>
      </div>
    </div>
  </dialog>

`;
