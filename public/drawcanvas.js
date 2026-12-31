/* 左西视频工作台 · 图片画板（裁剪 / 框选标注 / 涂抹遮盖 + 调色）
   交互参照「左西视觉工作台」的 DrawingCanvas：顶部切模式、中间画布（滚轮缩放 / 空格平移）、右侧参数面板、底部取消 / 确认。
   纯原生 JS，确认后回调 onConfirm(File)，由调用方上传并替换素材。 */
(function () {
  'use strict';

  const MIN_ZOOM = 0.05;
  const MAX_ZOOM = 6;
  const GOLD = '#C0A16B';

  const BRUSH_MAX = 300;
  const BRUSH_MIN_AUTO = 48;
  const BRUSH_RATIO = 0.045;
  const BRUSH_STORE_KEY = 'drawing-brush-size';

  const CROSSHAIR_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 28 28"><g fill="none" stroke-linecap="round"><path d="M14 1v8M14 19v8M1 14h8M19 14h8" stroke="rgba(0,0,0,.6)" stroke-width="3"/><path d="M14 1v8M14 19v8M1 14h8M19 14h8" stroke="#fff" stroke-width="1.3"/><circle cx="14" cy="14" r="2.4" stroke="rgba(0,0,0,.6)" stroke-width="2"/><circle cx="14" cy="14" r="2.4" stroke="#fff" stroke-width="1"/></g></svg>';
  const CROSSHAIR_CURSOR = 'url("data:image/svg+xml;utf8,' + encodeURIComponent(CROSSHAIR_SVG) + '") 14 14, crosshair';

  const CROP_RATIOS = [
    { label: '自由', w: 0, h: 0 },
    { label: '原始', w: -1, h: -1 },
    { label: '1:1', w: 1, h: 1 },
    { label: '3:4', w: 3, h: 4 },
    { label: '4:3', w: 4, h: 3 },
    { label: '9:16', w: 9, h: 16 },
    { label: '16:9', w: 16, h: 9 },
    { label: '2:3', w: 2, h: 3 },
    { label: '3:2', w: 3, h: 2 }
  ];

  const PAINT_COLORS = [
    { label: '白色', value: '#ffffff' },
    { label: '黑色', value: '#000000' }
  ];

  const SELECT_SHAPES = [
    { label: '矩形', value: 'rect' },
    { label: '圆角矩形', value: 'round' },
    { label: '椭圆', value: 'ellipse' }
  ];
  const SELECT_COLORS = [
    { label: '红', value: '#FF453A' },
    { label: '橙', value: '#FF9F0A' },
    { label: '黄', value: '#FFD60A' },
    { label: '绿', value: '#30D158' },
    { label: '蓝', value: '#0A84FF' },
    { label: '白', value: '#FFFFFF' },
    { label: '黑', value: '#111318' }
  ];
  const SELECT_WIDTH_MIN = 1;
  const SELECT_WIDTH_MAX = 30;

  const DEFAULT_ADJUST = { brightness: 0, contrast: 0, exposure: 0, vibrance: 0, hue: 0, saturation: 0 };
  const ADJUST_ROWS = [
    { key: 'brightness', label: '亮度', min: -100, max: 100 },
    { key: 'contrast', label: '对比度', min: -100, max: 100 },
    { key: 'exposure', label: '曝光度', min: -100, max: 100 },
    { key: 'vibrance', label: '自然饱和度', min: -100, max: 100 },
    { key: 'hue', label: '色相', min: -180, max: 180 },
    { key: 'saturation', label: '饱和度', min: -100, max: 100 }
  ];

  const ICONS = {
    crop: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 2v14a2 2 0 0 0 2 2h14"/><path d="M18 22V8a2 2 0 0 0-2-2H2"/></svg>',
    scan: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7V5a2 2 0 0 1 2-2h2"/><path d="M17 3h2a2 2 0 0 1 2 2v2"/><path d="M21 17v2a2 2 0 0 1-2 2h-2"/><path d="M7 21H5a2 2 0 0 1-2-2v-2"/></svg>',
    brush: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9.06 11.9 8.07-8.06a2.85 2.85 0 1 1 4.03 4.03l-8.06 8.08"/><path d="M7.07 14.94c-1.66 0-3 1.35-3 3.02 0 1.33-2.5 1.52-2 2.02 1.08 1.1 2.49 2.02 4 2.02 2.2 0 4-1.8 4-4.04a3.01 3.01 0 0 0-3-3.02z"/></svg>',
    eraser: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21"/><path d="M22 21H7"/><path d="m5 11 9 9"/></svg>',
    plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><path d="M12 5v14"/></svg>',
    trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>',
    undo: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7v6h6"/><path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13"/></svg>',
    redo: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 7v6h-6"/><path d="M3 17a9 9 0 0 1 9-9 9 9 0 0 1 6 2.3l3 2.7"/></svg>',
    chevron: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>',
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>',
    zoomIn: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/><path d="M11 8v6"/><path d="M8 11h6"/></svg>',
    zoomOut: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/><path d="M8 11h6"/></svg>',
    maximize: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/></svg>'
  };

  function readStoredBrush() {
    try {
      const v = Number(window.localStorage.getItem(BRUSH_STORE_KEY));
      if (Number.isFinite(v) && v >= 4) return Math.min(BRUSH_MAX, Math.max(4, Math.round(v)));
    } catch (e) { /* 忽略隐私模式 */ }
    return null;
  }

  function filterCss(a) {
    const parts = [];
    const bright = 1 + a.brightness / 100 + a.exposure / 220;
    if (Math.abs(bright - 1) > 0.001) parts.push('brightness(' + Math.max(0.05, bright).toFixed(3) + ')');
    if (a.contrast) parts.push('contrast(' + Math.max(0, 1 + a.contrast / 100).toFixed(3) + ')');
    const sat = 1 + a.saturation / 100 + a.vibrance / 220;
    if (Math.abs(sat - 1) > 0.001) parts.push('saturate(' + Math.max(0, sat).toFixed(3) + ')');
    if (a.hue) parts.push('hue-rotate(' + a.hue + 'deg)');
    return parts.length ? parts.join(' ') : 'none';
  }

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function openDrawingCanvas(opts) {
    opts = opts || {};
    const imageUrl = opts.imageUrl || '';
    const title = opts.title || '编辑图片';
    const onConfirm = typeof opts.onConfirm === 'function' ? opts.onConfirm : null;
    const onCancel = typeof opts.onCancel === 'function' ? opts.onCancel : null;

    const S = {
      mode: 'crop',
      brushKind: 'paint',
      paintColor: '#ffffff',
      brushSize: readStoredBrush() != null ? readStoredBrush() : 72,
      brushTouched: false,
      cropBox: null,
      ratioIdx: 0,
      showFull: true,
      selectShape: 'rect',
      selectColor: '#FF453A',
      selectWidth: 3,
      selectDashed: true,
      boxes: [],
      boxSeq: 1,
      selectedBoxId: null,
      hoverBoxId: null,
      draftBox: null,
      newBoxArmed: false,
      boxDragging: false,
      adjust: Object.assign({}, DEFAULT_ADJUST),
      cropOpen: true,
      adjustOpen: true,
      zoom: 1,
      size: { w: 0, h: 0 },
      ready: false,
      exporting: false,
      spaceDown: false,
      drawing: false
    };

    /* ---------------- DOM ---------------- */
    const root = document.createElement('div');
    root.className = 'dw-mask';
    root.innerHTML = [
      '<div class="dw-dialog" role="dialog" aria-modal="true" aria-label="编辑图片">',
      '  <div class="dw-head">',
      '    <span class="dw-title"></span>',
      '    <div class="dw-tabs">',
      '      <button type="button" class="dw-tab" data-dw-tab="crop">' + ICONS.crop + '裁剪</button>',
      '      <button type="button" class="dw-tab" data-dw-tab="select">' + ICONS.scan + '框选</button>',
      '      <button type="button" class="dw-tab" data-dw-tab="paint">' + ICONS.brush + '涂抹</button>',
      '    </div>',
      '    <button type="button" class="dw-close" id="dwClose" aria-label="关闭" title="关闭">×</button>',
      '  </div>',
      '  <div class="dw-body">',
      '    <div class="dw-stage" id="dwStage">',
      '      <div class="dw-loading" id="dwLoading">图片加载中…</div>',
      '      <div class="dw-wrap" id="dwWrap">',
      '        <canvas id="dwCanvas" class="dw-canvas"></canvas>',
      '        <canvas id="dwOverlay" class="dw-overlay"></canvas>',
      '        <canvas id="dwBoxLayer" class="dw-overlay"></canvas>',
      '        <div id="dwCursor" class="dw-cursor" aria-hidden="true"></div>',
      '      </div>',
      '    </div>',
      '    <aside class="dw-side">',
      /* 裁剪 + 调色 */
      '      <div data-dw-panel="crop">',
      '        <section class="dw-sec">',
      '          <button type="button" class="dw-sec-head" data-dw-fold="cropOpen"><span>裁剪</span><i class="dw-chev">' + ICONS.chevron + '</i></button>',
      '          <div class="dw-sec-body" data-dw-fold-body="cropOpen">',
      '            <div class="dw-ratios">',
      CROP_RATIOS.map((r, i) => '<button type="button" class="dw-chip" data-dw-ratio="' + i + '">' + r.label + '</button>').join(''),
      '            </div>',
      '            <div class="dw-row">',
      '              <label class="dw-check"><input type="checkbox" id="dwShowFull" checked /> 展示完整图片</label>',
      '              <button type="button" class="dw-link" id="dwClearCrop">取消裁剪</button>',
      '            </div>',
      '            <button type="button" class="dw-wide-btn" id="dwApplyCrop" disabled>应用裁剪</button>',
      '          </div>',
      '        </section>',
      '        <section class="dw-sec">',
      '          <div class="dw-sec-head-row">',
      '            <button type="button" class="dw-sec-head" data-dw-fold="adjustOpen"><span>调色</span><i class="dw-chev">' + ICONS.chevron + '</i></button>',
      '            <button type="button" class="dw-link" id="dwResetAdj">重置</button>',
      '          </div>',
      '          <div class="dw-sec-body" data-dw-fold-body="adjustOpen" id="dwAdjustRows"></div>',
      '        </section>',
      '      </div>',
      /* 框选 */
      '      <div data-dw-panel="select" class="hidden">',
      '        <section class="dw-sec">',
      '          <div class="dw-sec-title">框选形状</div>',
      '          <div class="dw-grid3">',
      SELECT_SHAPES.map((sh) => '<button type="button" class="dw-chip" data-dw-shape="' + sh.value + '">' + sh.label + '</button>').join(''),
      '          </div>',
      '          <p class="dw-tip">新画的框用此形状；已画好的框各自保留原形状。</p>',
      '        </section>',
      '        <section class="dw-sec">',
      '          <div class="dw-sec-title">框线颜色</div>',
      '          <div class="dw-swatches">',
      SELECT_COLORS.map((c) => '<button type="button" class="dw-swatch" data-dw-color="' + c.value + '" title="' + c.label + '"><span style="background:' + c.value + '"></span></button>').join(''),
      '          </div>',
      '        </section>',
      '        <section class="dw-sec">',
      '          <div class="dw-sec-title-row"><span class="dw-sec-title">框线粗细</span><span class="dw-val" id="dwSelWidthVal">3px</span></div>',
      '          <input type="range" class="dw-range" id="dwSelWidth" min="' + SELECT_WIDTH_MIN + '" max="' + SELECT_WIDTH_MAX + '" value="3" />',
      '          <label class="dw-check dw-mt"><input type="checkbox" id="dwSelDashed" checked /> 虚线描边</label>',
      '        </section>',
      '        <section class="dw-sec">',
      '          <div class="dw-sec-title-row">',
      '            <span class="dw-sec-title">选区（<b id="dwBoxCount">0</b>）</span>',
      '            <button type="button" class="dw-link" id="dwClearBoxes" disabled>清空全部</button>',
      '          </div>',
      '          <button type="button" class="dw-wide-btn dw-wide-outline" id="dwNewBox">' + ICONS.plus + '<span>新增框</span></button>',
      '          <div class="dw-box-list" id="dwBoxList"></div>',
      '          <p class="dw-tip">在左侧图片上按住拖拽即可画框，数量不限。画框时鼠标是十字光标；移到框边线/角上会出现手把，按住即可拖动。框内或空白处拖拽 = 画新框；Ctrl+Z 撤销，Delete 删除选中框。框会画进导出的图片里。</p>',
      '        </section>',
      '        <section class="dw-sec">',
      '          <div class="dw-sec-title">历史</div>',
      '          <div class="dw-btn-row">',
      '            <button type="button" class="dw-btn-sm" id="dwSelUndo">' + ICONS.undo + '撤销 Ctrl+Z</button>',
      '            <button type="button" class="dw-btn-sm" id="dwSelRedo">' + ICONS.redo + '重做 Ctrl+Shift+Z</button>',
      '          </div>',
      '          <p class="dw-tip">新增框、移动、删除、裁剪和涂抹都可以逐步回退。</p>',
      '        </section>',
      '      </div>',
      /* 涂抹 */
      '      <div data-dw-panel="paint" class="hidden">',
      '        <section class="dw-sec">',
      '          <div class="dw-sec-title">编辑工具</div>',
      '          <div class="dw-seg">',
      '            <button type="button" class="dw-seg-btn" data-dw-brush="paint">' + ICONS.brush + '画笔</button>',
      '            <button type="button" class="dw-seg-btn" data-dw-brush="erase">' + ICONS.eraser + '橡皮擦</button>',
      '          </div>',
      '        </section>',
      '        <section class="dw-sec">',
      '          <div class="dw-sec-title">涂抹颜色</div>',
      '          <div class="dw-btn-row">',
      PAINT_COLORS.map((c) => '<button type="button" class="dw-chip dw-chip-flex" data-dw-paint="' + c.value + '"><i class="dw-dot" style="background:' + c.value + '"></i>' + c.label + '</button>').join(''),
      '          </div>',
      '        </section>',
      '        <section class="dw-sec">',
      '          <div class="dw-sec-title-row"><span class="dw-sec-title">笔刷大小</span><span class="dw-val" id="dwBrushVal">72px</span></div>',
      '          <input type="range" class="dw-range" id="dwBrushSize" min="4" max="' + BRUSH_MAX + '" value="72" />',
      '        </section>',
      '        <section class="dw-sec">',
      '          <div class="dw-sec-title">视图与历史</div>',
      '          <div class="dw-btn-row dw-btn-row-tight">',
      '            <button type="button" class="dw-icon-btn" id="dwZoomOut" title="缩小" aria-label="缩小">' + ICONS.zoomOut + '</button>',
      '            <button type="button" class="dw-fit-btn" id="dwFit" title="适应窗口">' + ICONS.maximize + '<span id="dwZoomLabel">100%</span></button>',
      '            <button type="button" class="dw-icon-btn" id="dwZoomIn" title="放大" aria-label="放大">' + ICONS.zoomIn + '</button>',
      '            <button type="button" class="dw-icon-btn" id="dwUndoBtn" title="撤销" aria-label="撤销">' + ICONS.undo + '</button>',
      '            <button type="button" class="dw-icon-btn" id="dwRedoBtn" title="重做" aria-label="重做">' + ICONS.redo + '</button>',
      '          </div>',
      '          <p class="dw-tip">白色画笔可遮盖画面元素，橡皮擦可擦掉涂抹并恢复原图。滚轮缩放以鼠标位置为中心，指哪放大哪；按住空格或鼠标中键拖动可平移。切换回「裁剪」可继续裁切，最后统一确认。</p>',
      '        </section>',
      '      </div>',
      '    </aside>',
      '  </div>',
      '  <div class="dw-foot">',
      '    <button type="button" class="dw-btn" id="dwCancel">取消</button>',
      '    <button type="button" class="dw-btn dw-btn-primary" id="dwConfirm">' + ICONS.check + '<span id="dwConfirmText">确认</span></button>',
      '  </div>',
      '</div>'
    ].join('\n');

    const $ = (sel) => root.querySelector(sel);
    $('.dw-title').textContent = title;

    const stage = $('#dwStage');
    const wrap = $('#dwWrap');
    const canvas = $('#dwCanvas');
    const overlay = $('#dwOverlay');
    const boxLayer = $('#dwBoxLayer');
    const cursorEl = $('#dwCursor');
    const ctx = canvas.getContext('2d');
    const octx2 = overlay.getContext('2d');
    const bctx2 = boxLayer.getContext('2d');
    const confirmBtn = $('#dwConfirm');
    const confirmText = $('#dwConfirmText');

    /* ---------------- 状态引用 ---------------- */
    let baseCanvas = null;
    const undoStack = [];
    const redoStack = [];
    let cropStart = null;
    let boxStart = null;
    let boxDrag = null;
    let boxDragMoved = false;
    let lastPoint = null;
    let panState = null;

    /* ---------------- 调色行 ---------------- */
    $('#dwAdjustRows').innerHTML = ADJUST_ROWS.map((r) => (
      '<div class="dw-adj-row">' +
        '<div class="dw-adj-head"><span>' + r.label + '</span>' +
        '<input type="number" class="dw-num" data-dw-adj-num="' + r.key + '" min="' + r.min + '" max="' + r.max + '" value="0" /></div>' +
        '<input type="range" class="dw-range" data-dw-adj="' + r.key + '" min="' + r.min + '" max="' + r.max + '" value="0" />' +
      '</div>'
    )).join('');

    /* ---------------- 画布尺寸 / 缩放 ---------------- */
    function applyCanvasCss() {
      const w = Math.max(1, S.size.w * S.zoom);
      const h = Math.max(1, S.size.h * S.zoom);
      wrap.style.width = w + 'px';
      wrap.style.height = h + 'px';
      [canvas, overlay, boxLayer].forEach((c) => { c.style.width = w + 'px'; c.style.height = h + 'px'; });
      const cs = Math.max(6, S.brushSize * S.zoom);
      cursorEl.style.width = cs + 'px';
      cursorEl.style.height = cs + 'px';
      cursorEl.style.display = S.mode === 'paint' ? 'block' : 'none';
    }

    function applyZoom(next, anchor) {
      next = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, +Number(next).toFixed(3)));
      S.zoom = next;
      applyCanvasCss();
      if (anchor) {
        const rect = wrap.getBoundingClientRect();
        stage.scrollLeft += rect.left + anchor.rx * rect.width - anchor.cx;
        stage.scrollTop += rect.top + anchor.ry * rect.height - anchor.cy;
      }
      renderOverlay();
      renderBoxLayer();
      hideCursor();
      updatePaintUI();
    }

    function fitToView() {
      const w = S.size.w;
      const h = S.size.h;
      if (!w || !h) return;
      let cw = stage.clientWidth;
      let ch = stage.clientHeight;
      if (cw < 80 || ch < 80) {
        cw = Math.max(cw, Math.round(window.innerWidth * 0.62));
        ch = Math.max(ch, Math.round(window.innerHeight * 0.6));
      }
      const availW = Math.max(160, cw - 48);
      const availH = Math.max(160, ch - 48);
      const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.min(availW / w, availH / h)));
      applyZoom(next);
    }

    function updateZoomLabel() {
      const el = $('#dwZoomLabel');
      if (el) el.textContent = Math.round(S.zoom * 100) + '%';
    }

    /* ---------------- 撤销 / 重做 ---------------- */
    function snapshot() {
      if (!baseCanvas) return null;
      const bctx = baseCanvas.getContext('2d');
      return {
        w: canvas.width,
        h: canvas.height,
        data: ctx.getImageData(0, 0, canvas.width, canvas.height),
        base: bctx.getImageData(0, 0, baseCanvas.width, baseCanvas.height),
        boxes: S.boxes.map((b) => Object.assign({}, b))
      };
    }

    function pushUndo() {
      const snap = snapshot();
      if (!snap) return;
      undoStack.push(snap);
      const area = snap.w * snap.h;
      const limit = area > 8000000 ? 2 : area > 4000000 ? 5 : 14;
      while (undoStack.length > limit) undoStack.shift();
      redoStack.length = 0;
      updateHistoryButtons();
    }

    function restore(snap) {
      const sizeChanged = canvas.width !== snap.w || canvas.height !== snap.h;
      canvas.width = snap.w;
      canvas.height = snap.h;
      overlay.width = snap.w;
      overlay.height = snap.h;
      boxLayer.width = snap.w;
      boxLayer.height = snap.h;
      ctx.putImageData(snap.data, 0, 0);
      const base = document.createElement('canvas');
      base.width = snap.w;
      base.height = snap.h;
      base.getContext('2d').putImageData(snap.base, 0, 0);
      baseCanvas = base;
      S.size = { w: snap.w, h: snap.h };
      S.cropBox = null;
      S.boxes = (snap.boxes || []).map((b) => Object.assign({}, b));
      S.draftBox = null;
      S.selectedBoxId = null;
      S.hoverBoxId = null;
      boxDrag = null;
      boxDragMoved = false;
      S.boxDragging = false;
      if (sizeChanged) fitToView();
      else applyCanvasCss();
      renderOverlay();
      renderBoxLayer();
      syncCursorStyle();
      updateCropUI();
      updateSelectUI();
    }

    function undo() {
      const snap = undoStack.pop();
      if (!snap) return;
      const cur = snapshot();
      if (cur) redoStack.push(cur);
      restore(snap);
      updateHistoryButtons();
    }

    function redo() {
      const snap = redoStack.pop();
      if (!snap) return;
      const cur = snapshot();
      if (cur) undoStack.push(cur);
      restore(snap);
      updateHistoryButtons();
    }

    function updateHistoryButtons() {
      const hasUndo = undoStack.length > 0;
      const hasRedo = redoStack.length > 0;
      ['#dwUndoBtn', '#dwSelUndo'].forEach((sel) => { const b = $(sel); if (b) b.disabled = !hasUndo; });
      ['#dwRedoBtn', '#dwSelRedo'].forEach((sel) => { const b = $(sel); if (b) b.disabled = !hasRedo; });
    }

    /* ---------------- 裁剪遮罩层 ---------------- */
    function renderOverlay() {
      if (!octx2) return;
      octx2.clearRect(0, 0, overlay.width, overlay.height);
      if (S.mode !== 'crop' || !S.cropBox || S.cropBox.w < 2 || S.cropBox.h < 2) return;
      const box = S.cropBox;
      const x = box.x;
      const y = box.y;
      const w = box.w;
      const h = box.h;
      octx2.fillStyle = S.showFull ? 'rgba(17,20,26,0.45)' : '#EFF0F2';
      octx2.fillRect(0, 0, overlay.width, overlay.height);
      octx2.clearRect(x, y, w, h);
      const lw = Math.max(1, 1.6 / S.zoom);
      octx2.strokeStyle = GOLD;
      octx2.lineWidth = lw;
      octx2.strokeRect(x, y, w, h);
      octx2.strokeStyle = 'rgba(192,161,107,0.55)';
      octx2.lineWidth = Math.max(0.5, 1 / S.zoom);
      octx2.beginPath();
      for (let i = 1; i <= 2; i++) {
        octx2.moveTo(x + (w * i) / 3, y);
        octx2.lineTo(x + (w * i) / 3, y + h);
        octx2.moveTo(x, y + (h * i) / 3);
        octx2.lineTo(x + w, y + (h * i) / 3);
      }
      octx2.stroke();
      const arm = Math.min(w, h) * 0.12;
      octx2.strokeStyle = GOLD;
      octx2.lineWidth = lw * 2.6;
      octx2.beginPath();
      octx2.moveTo(x, y + arm); octx2.lineTo(x, y); octx2.lineTo(x + arm, y);
      octx2.moveTo(x + w - arm, y); octx2.lineTo(x + w, y); octx2.lineTo(x + w, y + arm);
      octx2.moveTo(x + w, y + h - arm); octx2.lineTo(x + w, y + h); octx2.lineTo(x + w - arm, y + h);
      octx2.moveTo(x + arm, y + h); octx2.lineTo(x, y + h); octx2.lineTo(x, y + h - arm);
      octx2.stroke();
    }

    /* ---------------- 框选图层 ---------------- */
    function strokeBox(c, b, lineScale, active) {
      const x = b.x;
      const y = b.y;
      const w = b.w;
      const h = b.h;
      const lw = Math.max(1, b.width * lineScale);
      c.save();
      c.strokeStyle = b.color;
      c.lineWidth = lw;
      c.setLineDash(b.dashed ? [6 * lineScale, 4 * lineScale] : []);
      c.beginPath();
      if (b.shape === 'ellipse') {
        c.ellipse(x + w / 2, y + h / 2, Math.max(0.5, w / 2), Math.max(0.5, h / 2), 0, 0, Math.PI * 2);
      } else if (b.shape === 'round') {
        const r = Math.min(w, h) * 0.16;
        c.moveTo(x + r, y);
        c.lineTo(x + w - r, y); c.quadraticCurveTo(x + w, y, x + w, y + r);
        c.lineTo(x + w, y + h - r); c.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
        c.lineTo(x + r, y + h); c.quadraticCurveTo(x, y + h, x, y + h - r);
        c.lineTo(x, y + r); c.quadraticCurveTo(x, y, x + r, y);
        c.closePath();
      } else {
        c.rect(x, y, w, h);
      }
      c.stroke();
      if (active) {
        c.setLineDash([]);
        const s = Math.max(4, 5 * lineScale);
        const pad = Math.max(1, 1.2 * lineScale);
        const pts = [
          [x, y], [x + w / 2, y], [x + w, y],
          [x + w, y + h / 2], [x + w, y + h],
          [x + w / 2, y + h], [x, y + h], [x, y + h / 2]
        ];
        c.fillStyle = '#fff';
        for (const pt of pts) c.fillRect(pt[0] - s / 2 - pad, pt[1] - s / 2 - pad, s + pad * 2, s + pad * 2);
        c.fillStyle = b.color;
        for (const pt of pts) c.fillRect(pt[0] - s / 2, pt[1] - s / 2, s, s);
      }
      c.restore();
    }

    function renderBoxLayer() {
      if (!bctx2) return;
      bctx2.clearRect(0, 0, boxLayer.width, boxLayer.height);
      const lineScale = 1 / S.zoom;
      for (const b of S.boxes) {
        strokeBox(bctx2, b, lineScale, b.id === S.selectedBoxId || b.id === S.hoverBoxId);
      }
      if (S.draftBox) strokeBox(bctx2, S.draftBox, lineScale, false);
      syncCursorStyle();
    }

    /* ---------------- 画笔光标 ---------------- */
    function placeCursor(clientX, clientY) {
      if (!cursorEl) return;
      const rect = canvas.getBoundingClientRect();
      const half = cursorEl.offsetWidth / 2;
      cursorEl.style.transform = 'translate3d(' + (clientX - rect.left - half) + 'px,' + (clientY - rect.top - half) + 'px,0)';
      cursorEl.style.opacity = '1';
    }

    function hideCursor() {
      if (cursorEl) cursorEl.style.opacity = '0';
    }

    function syncCursorStyle() {
      if (!canvas) return;
      let cur;
      if (S.mode === 'paint') cur = 'none';
      else if (S.mode === 'select' && (S.boxDragging || S.hoverBoxId != null)) cur = S.boxDragging ? 'grabbing' : 'move';
      else cur = CROSSHAIR_CURSOR;
      canvas.style.cursor = cur;
    }

    /* ---------------- 坐标 / 工具 ---------------- */
    function getPos(e) {
      const rect = canvas.getBoundingClientRect();
      return {
        x: (e.clientX - rect.left) / S.zoom,
        y: (e.clientY - rect.top) / S.zoom
      };
    }

    function clampBox(box, w, h) {
      const x1 = Math.max(0, Math.min(box.x, w));
      const y1 = Math.max(0, Math.min(box.y, h));
      const x2 = Math.max(0, Math.min(box.x + box.w, w));
      const y2 = Math.max(0, Math.min(box.y + box.h, h));
      return { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
    }

    function hitBox(p) {
      const tol = 9 / S.zoom;
      for (let i = S.boxes.length - 1; i >= 0; i--) {
        const b = S.boxes[i];
        const x = b.x;
        const y = b.y;
        const w = b.w;
        const h = b.h;
        if (b.shape !== 'ellipse') {
          const corners = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
          if (corners.some((c) => Math.abs(p.x - c[0]) <= tol * 1.6 && Math.abs(p.y - c[1]) <= tol * 1.6)) return b;
          const inX = p.x >= x - tol && p.x <= x + w + tol;
          const inY = p.y >= y - tol && p.y <= y + h + tol;
          const nearV = Math.abs(p.x - x) <= tol || Math.abs(p.x - (x + w)) <= tol;
          const nearH = Math.abs(p.y - y) <= tol || Math.abs(p.y - (y + h)) <= tol;
          if (inX && inY && (nearV || nearH)) return b;
        } else {
          const rx = w / 2;
          const ry = h / 2;
          if (rx > 0 && ry > 0) {
            const nx = (p.x - (x + rx)) / rx;
            const ny = (p.y - (y + ry)) / ry;
            if (Math.abs(Math.hypot(nx, ny) - 1) * Math.min(rx, ry) <= tol) return b;
          }
        }
      }
      return null;
    }

    function setHover(id) {
      if (S.hoverBoxId === id) return;
      S.hoverBoxId = id;
      renderBoxLayer();
    }

    /* ---------------- 涂抹 ---------------- */
    function restoreDot(p) {
      if (!baseCanvas) return;
      const r = S.brushSize / 2;
      const x = Math.max(0, Math.floor(p.x - r));
      const y = Math.max(0, Math.floor(p.y - r));
      const x2 = Math.min(canvas.width, Math.ceil(p.x + r));
      const y2 = Math.min(canvas.height, Math.ceil(p.y + r));
      const w = x2 - x;
      const h = y2 - y;
      if (w <= 0 || h <= 0) return;
      ctx.save();
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.clip();
      ctx.globalCompositeOperation = 'destination-out';
      ctx.fillStyle = '#000';
      ctx.fillRect(x, y, w, h);
      ctx.globalCompositeOperation = 'source-over';
      ctx.drawImage(baseCanvas, x, y, w, h, x, y, w, h);
      ctx.restore();
    }

    function paintDot(p) {
      if (S.brushKind === 'erase') { restoreDot(p); return; }
      ctx.save();
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = S.paintColor;
      ctx.beginPath();
      ctx.arc(p.x, p.y, S.brushSize / 2, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    function paintLine(from, to) {
      if (S.brushKind === 'erase') {
        const dist = Math.hypot(to.x - from.x, to.y - from.y);
        const steps = Math.max(1, Math.ceil(dist / Math.max(1, S.brushSize / 4)));
        for (let i = 1; i <= steps; i++) {
          const t = i / steps;
          restoreDot({ x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t });
        }
        return;
      }
      ctx.save();
      ctx.globalCompositeOperation = 'source-over';
      ctx.strokeStyle = S.paintColor;
      ctx.lineWidth = S.brushSize;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(from.x, from.y);
      ctx.lineTo(to.x, to.y);
      ctx.stroke();
      ctx.restore();
    }

    /* ---------------- 指针事件 ---------------- */
    function onPointerDown(e) {
      if (!S.ready) return;
      if (S.drawing || cropStart || boxStart || boxDrag || panState) return;
      e.preventDefault();
      try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      if (S.mode === 'paint') placeCursor(e.clientX, e.clientY);
      if (e.button === 1 || (e.button === 0 && S.spaceDown)) {
        panState = { x: e.clientX, y: e.clientY, left: stage.scrollLeft, top: stage.scrollTop };
        return;
      }
      if (S.mode === 'crop') {
        const p = getPos(e);
        cropStart = p;
        S.cropBox = { x: p.x, y: p.y, w: 0, h: 0 };
        renderOverlay();
        updateCropUI();
        return;
      }
      if (S.mode === 'select') {
        const p = getPos(e);
        const armed = S.newBoxArmed;
        if (armed) { S.newBoxArmed = false; updateSelectUI(); }
        const hit = armed ? null : hitBox(p);
        if (hit) {
          S.selectedBoxId = hit.id;
          S.boxDragging = true;
          boxDragMoved = false;
          boxDrag = { id: hit.id, dx: p.x - hit.x, dy: p.y - hit.y };
          renderBoxLayer();
          updateSelectUI();
          syncCursorStyle();
        } else {
          S.selectedBoxId = null;
          S.boxDragging = false;
          boxDragMoved = false;
          boxStart = p;
          S.draftBox = {
            x: p.x, y: p.y, w: 0, h: 0, id: -1,
            shape: S.selectShape, color: S.selectColor, width: S.selectWidth, dashed: S.selectDashed
          };
          renderBoxLayer();
          updateSelectUI();
          syncCursorStyle();
        }
        return;
      }
      // 涂抹
      pushUndo();
      S.drawing = true;
      const p = getPos(e);
      lastPoint = p;
      paintDot(p);
    }

    function onPointerMove(e) {
      if (S.mode === 'paint') placeCursor(e.clientX, e.clientY);
      if (panState) {
        stage.scrollLeft = panState.left - (e.clientX - panState.x);
        stage.scrollTop = panState.top - (e.clientY - panState.y);
        return;
      }
      if (S.mode === 'crop' && cropStart) {
        const start = cropStart;
        const cur = getPos(e);
        const ratio = CROP_RATIOS[S.ratioIdx];
        let w = Math.abs(cur.x - start.x);
        let h = Math.abs(cur.y - start.y);
        if (ratio.w > 0 && ratio.h > 0) {
          const rr = ratio.w / ratio.h;
          if (w / Math.max(1, h) > rr) h = w / rr;
          else w = h * rr;
        }
        const x = cur.x < start.x ? start.x - w : start.x;
        const y = cur.y < start.y ? start.y - h : start.y;
        S.cropBox = clampBox({ x: x, y: y, w: w, h: h }, S.size.w, S.size.h);
        renderOverlay();
        updateCropUI();
        return;
      }
      if (S.mode === 'select') {
        const cur = getPos(e);
        if (boxDrag) {
          if (!boxDragMoved) { boxDragMoved = true; pushUndo(); }
          const d = boxDrag;
          S.boxes = S.boxes.map((b) => {
            if (b.id !== d.id) return b;
            const x = Math.max(0, Math.min(cur.x - d.dx, S.size.w - b.w));
            const y = Math.max(0, Math.min(cur.y - d.dy, S.size.h - b.h));
            return Object.assign({}, b, { x: x, y: y });
          });
          renderBoxLayer();
          return;
        }
        if (boxStart) {
          setHover(null);
          const start = boxStart;
          const box = clampBox(
            { x: Math.min(start.x, cur.x), y: Math.min(start.y, cur.y), w: Math.abs(cur.x - start.x), h: Math.abs(cur.y - start.y) },
            S.size.w, S.size.h
          );
          S.draftBox = Object.assign({}, box, {
            id: -1, shape: S.selectShape, color: S.selectColor, width: S.selectWidth, dashed: S.selectDashed
          });
          renderBoxLayer();
        } else {
          setHover(S.newBoxArmed ? null : (hitBox(cur) ? hitBox(cur).id : null));
        }
        return;
      }
      if (!S.drawing) return;
      const p = getPos(e);
      if (lastPoint) paintLine(lastPoint, p);
      lastPoint = p;
    }

    function endStroke(e) {
      if (panState) { panState = null; return; }
      if (S.drawing) { S.drawing = false; lastPoint = null; }
      if (S.mode === 'crop') cropStart = null;
      if (S.mode === 'select') {
        boxStart = null;
        boxDrag = null;
        S.boxDragging = false;
        const d = S.draftBox;
        if (d && d.w >= 4 && d.h >= 4) {
          pushUndo();
          const next = Object.assign({}, d, { id: S.boxSeq++ });
          S.boxes.push(next);
          S.selectedBoxId = next.id;
        }
        S.draftBox = null;
        if (e && e.type !== 'pointercancel' && e.clientX != null) {
          const pos = getPos(e);
          const hit = S.newBoxArmed ? null : hitBox(pos);
          S.hoverBoxId = hit ? hit.id : null;
        } else {
          S.hoverBoxId = null;
        }
        renderBoxLayer();
        updateSelectUI();
        syncCursorStyle();
      }
      try { canvas.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    }

    function onPointerLeave() {
      hideCursor();
      if (!boxDrag && !boxStart && !S.drawing) setHover(null);
    }

    /* ---------------- 裁剪操作 ---------------- */
    function pickRatio(idx) {
      S.ratioIdx = idx;
      const r = CROP_RATIOS[idx];
      if (r.w === -1) {
        S.cropBox = { x: 0, y: 0, w: S.size.w, h: S.size.h };
      } else if (!r.w) {
        S.cropBox = null;
      } else {
        const rr = r.w / r.h;
        let w = S.size.w;
        let h = w / rr;
        if (h > S.size.h) { h = S.size.h; w = h * rr; }
        S.cropBox = { x: (S.size.w - w) / 2, y: (S.size.h - h) / 2, w: w, h: h };
      }
      renderOverlay();
      updateCropUI();
    }

    function applyCrop() {
      const target = S.cropBox;
      if (!target || target.w < 4 || target.h < 4) return;
      pushUndo();
      const x = Math.round(target.x);
      const y = Math.round(target.y);
      const w = Math.max(1, Math.round(target.w));
      const h = Math.max(1, Math.round(target.h));
      const tmp = document.createElement('canvas');
      tmp.width = w;
      tmp.height = h;
      tmp.getContext('2d').drawImage(canvas, x, y, w, h, 0, 0, w, h);
      let tmpBase = null;
      if (baseCanvas) {
        tmpBase = document.createElement('canvas');
        tmpBase.width = w;
        tmpBase.height = h;
        tmpBase.getContext('2d').drawImage(baseCanvas, x, y, w, h, 0, 0, w, h);
      }
      canvas.width = w;
      canvas.height = h;
      overlay.width = w;
      overlay.height = h;
      boxLayer.width = w;
      boxLayer.height = h;
      ctx.drawImage(tmp, 0, 0);
      if (tmpBase) baseCanvas = tmpBase;
      S.boxes = S.boxes
        .map((b) => Object.assign({}, b, { x: b.x - x, y: b.y - y }))
        .filter((b) => b.x + b.w > 0 && b.y + b.h > 0 && b.x < w && b.y < h);
      S.selectedBoxId = null;
      S.hoverBoxId = null;
      S.draftBox = null;
      S.size = { w: w, h: h };
      S.cropBox = null;
      fitToView();
      updateCropUI();
      updateSelectUI();
    }

    function switchMode(next) {
      if (next === S.mode) return;
      if (S.mode === 'crop' && S.cropBox && S.cropBox.w > 4 && S.cropBox.h > 4) applyCrop();
      S.mode = next;
      hideCursor();
      root.querySelectorAll('[data-dw-tab]').forEach((b) => b.classList.toggle('active', b.dataset.dwTab === next));
      root.querySelectorAll('[data-dw-panel]').forEach((p) => p.classList.toggle('hidden', p.dataset.dwPanel !== next));
      applyCanvasCss();
      renderOverlay();
      renderBoxLayer();
      syncCursorStyle();
      updatePaintUI();
      updateCropUI();
      updateSelectUI();
    }

    /* ---------------- 面板同步 ---------------- */
    function updateCropUI() {
      root.querySelectorAll('[data-dw-ratio]').forEach((b) => {
        b.classList.toggle('active', Number(b.dataset.dwRatio) === S.ratioIdx);
      });
      const ok = !!(S.cropBox && S.cropBox.w >= 5 && S.cropBox.h >= 5);
      $('#dwApplyCrop').disabled = !ok;
      $('#dwClearCrop').disabled = !S.cropBox;
    }

    function renderBoxList() {
      const list = $('#dwBoxList');
      if (!list) return;
      if (!S.boxes.length) {
        list.innerHTML = '<p class="dw-tip dw-tip-plain">在左侧图片上按住拖拽即可画框，数量不限。</p>';
        return;
      }
      list.innerHTML = S.boxes.map((b, i) => {
        const shapeLabel = (SELECT_SHAPES.find((sh) => sh.value === b.shape) || {}).label || b.shape;
        return '<div class="dw-box-item' + (S.selectedBoxId === b.id ? ' selected' : '') + '" data-dw-box="' + b.id + '">' +
          '<span class="dw-box-color" style="background:' + esc(b.color) + '"></span>' +
          '<span class="dw-box-name">选区 ' + (i + 1) + ' · ' + shapeLabel + '</span>' +
          '<button type="button" class="dw-box-del" data-dw-box-del="' + b.id + '" title="删除此框">' + ICONS.trash + '</button>' +
        '</div>';
      }).join('');
    }

    function updateSelectUI() {
      root.querySelectorAll('[data-dw-shape]').forEach((b) => b.classList.toggle('active', b.dataset.dwShape === S.selectShape));
      root.querySelectorAll('[data-dw-color]').forEach((b) => b.classList.toggle('active', b.dataset.dwColor === S.selectColor));
      const wv = $('#dwSelWidthVal');
      if (wv) wv.textContent = S.selectWidth + 'px';
      const sw = $('#dwSelWidth');
      if (sw) sw.value = String(S.selectWidth);
      const dsh = $('#dwSelDashed');
      if (dsh) dsh.checked = S.selectDashed;
      const cnt = $('#dwBoxCount');
      if (cnt) cnt.textContent = String(S.boxes.length);
      const cb = $('#dwClearBoxes');
      if (cb) cb.disabled = !S.boxes.length;
      const nb = $('#dwNewBox');
      if (nb) {
        nb.classList.toggle('armed', S.newBoxArmed);
        const label = nb.querySelector('span');
        if (label) label.textContent = S.newBoxArmed ? '在图片上拖拽画新框…' : '新增框';
      }
      renderBoxList();
      updateHistoryButtons();
    }

    function updatePaintUI() {
      root.querySelectorAll('[data-dw-brush]').forEach((b) => b.classList.toggle('active', b.dataset.dwBrush === S.brushKind));
      root.querySelectorAll('[data-dw-paint]').forEach((b) => {
        b.classList.toggle('active', S.brushKind === 'paint' && b.dataset.dwPaint === S.paintColor);
      });
      const bv = $('#dwBrushVal');
      if (bv) bv.textContent = S.brushSize + 'px';
      const bs = $('#dwBrushSize');
      if (bs) bs.value = String(S.brushSize);
      updateZoomLabel();
      updateHistoryButtons();
      const cs = Math.max(6, S.brushSize * S.zoom);
      cursorEl.style.width = cs + 'px';
      cursorEl.style.height = cs + 'px';
    }

    function applyFilter() {
      canvas.style.filter = filterCss(S.adjust);
    }

    function syncAdjustInputs() {
      ADJUST_ROWS.forEach((r) => {
        const num = root.querySelector('[data-dw-adj-num="' + r.key + '"]');
        const range = root.querySelector('[data-dw-adj="' + r.key + '"]');
        if (num) num.value = S.adjust[r.key];
        if (range) range.value = S.adjust[r.key];
      });
    }

    function updateConfirmBtn() {
      confirmBtn.disabled = !S.ready || S.exporting;
      confirmText.textContent = S.exporting ? '处理中…' : '确认';
    }

    /* ---------------- 确认导出 ---------------- */
    function jpegBlob(srcCanvas, quality) {
      return new Promise((resolve) => {
        const c = document.createElement('canvas');
        c.width = srcCanvas.width;
        c.height = srcCanvas.height;
        const g = c.getContext('2d');
        g.fillStyle = '#ffffff';
        g.fillRect(0, 0, c.width, c.height);
        g.drawImage(srcCanvas, 0, 0);
        c.toBlob((b) => resolve(b), 'image/jpeg', quality);
      });
    }

    function handleConfirm() {
      if (S.exporting || !S.ready) return;
      const pending = S.mode === 'crop' && S.cropBox && S.cropBox.w > 4 && S.cropBox.h > 4 ? S.cropBox : null;
      let src = canvas;
      if (pending) {
        const tmp = document.createElement('canvas');
        tmp.width = Math.round(pending.w);
        tmp.height = Math.round(pending.h);
        tmp.getContext('2d').drawImage(
          canvas,
          Math.round(pending.x), Math.round(pending.y), tmp.width, tmp.height,
          0, 0, tmp.width, tmp.height
        );
        src = tmp;
      }
      const out = document.createElement('canvas');
      out.width = src.width;
      out.height = src.height;
      const outCtx = out.getContext('2d');
      const f = filterCss(S.adjust);
      if (f !== 'none') outCtx.filter = f;
      outCtx.drawImage(src, 0, 0);
      if (S.boxes.length) {
        outCtx.filter = 'none';
        if (boxLayer.width === src.width && boxLayer.height === src.height) {
          outCtx.drawImage(boxLayer, 0, 0);
        } else {
          const px = Math.round((pending && pending.x) || 0);
          const py = Math.round((pending && pending.y) || 0);
          const tmpBox = document.createElement('canvas');
          tmpBox.width = src.width;
          tmpBox.height = src.height;
          const tctx = tmpBox.getContext('2d');
          if (tctx) {
            for (const b of S.boxes) {
              const shifted = Object.assign({}, b, { x: b.x - px, y: b.y - py });
              strokeBox(tctx, shifted, 1, false);
            }
            outCtx.drawImage(tmpBox, 0, 0);
          }
        }
      }
      S.exporting = true;
      updateConfirmBtn();
      out.toBlob(async (blob) => {
        if (!blob) {
          S.exporting = false;
          updateConfirmBtn();
          return;
        }
        let file = new File([blob], 'edited.png', { type: 'image/png' });
        if (blob.size > 8 * 1024 * 1024) {
          try {
            const jb = await jpegBlob(out, 0.92);
            if (jb && jb.size < blob.size) file = new File([jb], 'edited.jpg', { type: 'image/jpeg' });
          } catch (err) { /* 保持 PNG */ }
        }
        S.exporting = false;
        close(file);
      }, 'image/png');
    }

    /* ---------------- 关闭 ---------------- */
    let closed = false;
    function close(result) {
      if (closed) return;
      closed = true;
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
      document.body.style.overflow = prevOverflow;
      if (root.parentNode) root.parentNode.removeChild(root);
      if (result && onConfirm) onConfirm(result);
      else if (!result && onCancel) onCancel();
    }

    /* ---------------- 快捷键 ---------------- */
    function onKeyDown(e) {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (S.draftBox || S.selectedBoxId != null) {
          S.draftBox = null;
          S.selectedBoxId = null;
          S.hoverBoxId = null;
          boxDrag = null;
          S.boxDragging = false;
          boxDragMoved = false;
          renderBoxLayer();
          updateSelectUI();
        } else if (S.cropBox) {
          S.cropBox = null;
          renderOverlay();
          updateCropUI();
        } else {
          close(null);
        }
        return;
      }
      const t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
        return;
      }
      if (e.code === 'Space') { S.spaceDown = true; e.preventDefault(); }
      if ((e.key === 'Delete' || e.key === 'Backspace') && S.mode === 'select' && S.selectedBoxId != null) {
        e.preventDefault();
        pushUndo();
        S.boxes = S.boxes.filter((b) => b.id !== S.selectedBoxId);
        S.selectedBoxId = null;
        S.hoverBoxId = null;
        renderBoxLayer();
        updateSelectUI();
      }
    }

    function onKeyUp(e) {
      if (e.code === 'Space') S.spaceDown = false;
    }

    /* ---------------- 事件绑定 ---------------- */
    root.querySelectorAll('[data-dw-tab]').forEach((b) => {
      b.addEventListener('click', () => switchMode(b.dataset.dwTab));
    });
    $('#dwClose').addEventListener('click', () => close(null));
    $('#dwCancel').addEventListener('click', () => close(null));
    confirmBtn.addEventListener('click', handleConfirm);

    // 折叠区块
    root.querySelectorAll('[data-dw-fold]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.dwFold;
        S[key] = !S[key];
        const body = root.querySelector('[data-dw-fold-body="' + key + '"]');
        if (body) body.classList.toggle('hidden', !S[key]);
        const chev = btn.querySelector('.dw-chev');
        if (chev) chev.classList.toggle('rot', !S[key]);
      });
    });

    // 裁剪
    root.querySelectorAll('[data-dw-ratio]').forEach((b) => {
      b.addEventListener('click', () => pickRatio(Number(b.dataset.dwRatio)));
    });
    $('#dwShowFull').addEventListener('change', (e) => { S.showFull = !!e.target.checked; renderOverlay(); });
    $('#dwClearCrop').addEventListener('click', () => { S.cropBox = null; S.ratioIdx = 0; renderOverlay(); updateCropUI(); });
    $('#dwApplyCrop').addEventListener('click', applyCrop);

    // 调色
    root.querySelectorAll('[data-dw-adj]').forEach((r) => {
      r.addEventListener('input', () => {
        const key = r.dataset.dwAdj;
        const row = ADJUST_ROWS.find((x) => x.key === key);
        const v = Math.max(row.min, Math.min(row.max, Number(r.value) || 0));
        S.adjust[key] = v;
        const num = root.querySelector('[data-dw-adj-num="' + key + '"]');
        if (num) num.value = v;
        applyFilter();
      });
    });
    root.querySelectorAll('[data-dw-adj-num]').forEach((n) => {
      const applyNum = (normalize) => {
        const key = n.dataset.dwAdjNum;
        const row = ADJUST_ROWS.find((x) => x.key === key);
        const raw = n.value.trim();
        if (raw === '') {
          if (normalize) { S.adjust[key] = 0; n.value = 0; }
          else return;
        } else {
          let v = Number(raw);
          if (!Number.isFinite(v)) v = 0;
          v = Math.max(row.min, Math.min(row.max, Math.round(v)));
          S.adjust[key] = v;
          if (normalize) n.value = v;
        }
        const range = root.querySelector('[data-dw-adj="' + key + '"]');
        if (range) range.value = S.adjust[key];
        applyFilter();
      };
      n.addEventListener('input', () => applyNum(false));
      n.addEventListener('change', () => applyNum(true));
    });
    $('#dwResetAdj').addEventListener('click', () => {
      S.adjust = Object.assign({}, DEFAULT_ADJUST);
      syncAdjustInputs();
      applyFilter();
    });

    // 框选
    root.querySelectorAll('[data-dw-shape]').forEach((b) => {
      b.addEventListener('click', () => { S.selectShape = b.dataset.dwShape; updateSelectUI(); });
    });
    root.querySelectorAll('[data-dw-color]').forEach((b) => {
      b.addEventListener('click', () => { S.selectColor = b.dataset.dwColor; updateSelectUI(); });
    });
    $('#dwSelWidth').addEventListener('input', (e) => {
      S.selectWidth = Math.max(SELECT_WIDTH_MIN, Math.min(SELECT_WIDTH_MAX, Number(e.target.value) || 1));
      updateSelectUI();
    });
    $('#dwSelDashed').addEventListener('change', (e) => { S.selectDashed = !!e.target.checked; });
    $('#dwClearBoxes').addEventListener('click', () => {
      if (!S.boxes.length) return;
      pushUndo();
      S.boxes = [];
      S.selectedBoxId = null;
      S.hoverBoxId = null;
      renderBoxLayer();
      updateSelectUI();
    });
    $('#dwNewBox').addEventListener('click', () => {
      S.newBoxArmed = true;
      S.selectedBoxId = null;
      S.hoverBoxId = null;
      boxDrag = null;
      renderBoxLayer();
      updateSelectUI();
    });
    $('#dwBoxList').addEventListener('click', (e) => {
      const del = e.target.closest('[data-dw-box-del]');
      if (del) {
        e.stopPropagation();
        const id = Number(del.dataset.dwBoxDel);
        pushUndo();
        S.boxes = S.boxes.filter((b) => b.id !== id);
        if (S.selectedBoxId === id) S.selectedBoxId = null;
        if (S.hoverBoxId === id) S.hoverBoxId = null;
        renderBoxLayer();
        updateSelectUI();
        return;
      }
      const item = e.target.closest('[data-dw-box]');
      if (item) {
        S.selectedBoxId = Number(item.dataset.dwBox);
        renderBoxLayer();
        updateSelectUI();
      }
    });
    $('#dwSelUndo').addEventListener('click', undo);
    $('#dwSelRedo').addEventListener('click', redo);

    // 涂抹
    root.querySelectorAll('[data-dw-brush]').forEach((b) => {
      b.addEventListener('click', () => { S.brushKind = b.dataset.dwBrush; updatePaintUI(); });
    });
    root.querySelectorAll('[data-dw-paint]').forEach((b) => {
      b.addEventListener('click', () => {
        S.paintColor = b.dataset.dwPaint;
        S.brushKind = 'paint';
        updatePaintUI();
      });
    });
    $('#dwBrushSize').addEventListener('input', (e) => {
      const v = Math.max(4, Math.min(BRUSH_MAX, Number(e.target.value) || 4));
      S.brushSize = v;
      S.brushTouched = true;
      try { window.localStorage.setItem(BRUSH_STORE_KEY, String(v)); } catch (err) { /* ignore */ }
      applyCanvasCss();
      updatePaintUI();
      hideCursor();
    });
    $('#dwZoomOut').addEventListener('click', () => applyZoom(S.zoom - 0.1));
    $('#dwZoomIn').addEventListener('click', () => applyZoom(S.zoom + 0.1));
    $('#dwFit').addEventListener('click', () => fitToView());
    $('#dwUndoBtn').addEventListener('click', undo);
    $('#dwRedoBtn').addEventListener('click', redo);

    // 画布指针
    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', endStroke);
    canvas.addEventListener('pointercancel', endStroke);
    canvas.addEventListener('pointerleave', onPointerLeave);

    // 滚轮缩放（以鼠标位置为中心）
    stage.addEventListener('wheel', (e) => {
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? stage.clientHeight : 1;
      const delta = e.deltaY * unit;
      if (!delta) return;
      const next = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, +(S.zoom * Math.exp(-delta * 0.0015)).toFixed(3)));
      if (next === S.zoom) return;
      const rect = wrap.getBoundingClientRect();
      let anchor = null;
      if (rect.width > 0 && rect.height > 0) {
        anchor = {
          rx: (e.clientX - rect.left) / rect.width,
          ry: (e.clientY - rect.top) / rect.height,
          cx: e.clientX,
          cy: e.clientY
        };
      }
      applyZoom(next, anchor);
    }, { passive: false });

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);

    /* ---------------- 打开 ---------------- */
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    document.body.appendChild(root);

    confirmBtn.disabled = true;
    updateCropUI();
    updateSelectUI();
    updatePaintUI();
    syncAdjustInputs();

    function applyImage(img) {
      const w = img.naturalWidth;
      const h = img.naturalHeight;
      if (!w || !h) return;
      canvas.width = w;
      canvas.height = h;
      overlay.width = w;
      overlay.height = h;
      boxLayer.width = w;
      boxLayer.height = h;
      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      const base = document.createElement('canvas');
      base.width = w;
      base.height = h;
      base.getContext('2d').drawImage(img, 0, 0, w, h);
      baseCanvas = base;
      undoStack.length = 0;
      redoStack.length = 0;
      if (!S.brushTouched && readStoredBrush() == null) {
        const short = Math.min(w, h);
        S.brushSize = Math.min(BRUSH_MAX, Math.max(BRUSH_MIN_AUTO, Math.round(short * BRUSH_RATIO)));
      }
      S.size = { w: w, h: h };
      S.cropBox = null;
      S.ratioIdx = 0;
      S.adjust = Object.assign({}, DEFAULT_ADJUST);
      S.ready = true;
      const loadEl = $('#dwLoading');
      if (loadEl) loadEl.classList.add('hidden');
      fitToView();
      updateCropUI();
      updateSelectUI();
      updatePaintUI();
      updateConfirmBtn();
      applyFilter();
      syncAdjustInputs();
    }

    const img = new Image();
    img.onload = () => applyImage(img);
    img.onerror = () => {
      const fallback = new Image();
      fallback.onload = () => applyImage(fallback);
      fallback.onerror = () => {
        const loadEl = $('#dwLoading');
        if (loadEl) { loadEl.textContent = '图片加载失败，请关闭后重试'; loadEl.classList.remove('hidden'); }
      };
      fallback.src = imageUrl;
    };
    img.src = imageUrl;
  }

  window.openDrawingCanvas = openDrawingCanvas;
})();
