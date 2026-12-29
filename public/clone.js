/* 爆款视频复刻：参考视频 → 提取深度/白膜视频 → 替换人物与穿搭图 → 豆包看图 + 要求概述写提示词 → 实时报价 → 生成 */
const clone = {
  video: null,
  videoDuration: null,
  images: [],
  analysis: null,
  visionInfo: null,
  visionError: null,
  duration: null,
  durationReason: '',
  imageLimit: 2,
  useDepth: true,
  depth: { status: 'idle', submitId: null, nodeId: null, outputFile: null, error: null, timer: null, resolution: null },
  busy: false,
  briefTimer: null
};

const $c = (id) => document.getElementById(id);

/* ---------- 模型与模式 ---------- */
function durationRangeOfJs(d) {
  if (!d) return { min: 5, max: 10, step: 1, values: null };
  if (Array.isArray(d.values) && d.values.length) {
    const vals = d.values.map(Number).filter(n => Number.isFinite(n)).sort((a, b) => a - b);
    if (vals.length) return { min: vals[0], max: vals[vals.length - 1], step: d.step || 1, values: vals };
  }
  return { min: d.min ?? 5, max: d.max ?? 10, step: d.step || 1, values: null };
}

function durTextOf(ms, withUnit = true) {
  const d = ms?.duration;
  if (!d) return '';
  const r = durationRangeOfJs(d);
  return r.min === r.max ? (r.min + (withUnit ? ' 秒' : '')) : (r.min + '–' + r.max + (withUnit ? ' 秒' : ''));
}

// 一个模型可能有多种可用方式：首帧图生视频 / 多模态(视频+图) / 多图参考(仅图片，如可灵4.5)
function cloneModesOf(m) {
  const out = [];
  if (m.flf && m.flf.imageRefMax > 0 && (m.flf.refsMin ?? 1) <= 1) {
    out.push({ uiMode: 'first_last_frame', cliMode: 'first_last_frame', group: 'flf' });
  }
  if (m.m2v && m.m2v.videoRefMax > 0 && m.m2v.imageRefMax > 0) {
    out.push({ uiMode: 'm2v', cliMode: 'm2v', group: 'm2v' });
  }
  if (m.m2v && !(m.m2v.videoRefMax > 0) && m.m2v.imageRefMax > 0) {
    out.push({ uiMode: 'm2v_image', cliMode: 'm2v', group: 'imgref' });
  }
  return out;
}

function cloneModeOf(m) {
  const modes = cloneModesOf(m);
  if (!modes.length) return null;
  return modes.find(x => x.uiMode === 'm2v')?.uiMode || modes[0].uiMode;
}

function cloneCompatibleModels() {
  return state.models.filter(m => cloneModesOf(m).length > 0);
}

function cloneSpecInfo() {
  const sel = $c('cloneSelModel');
  const model = sel.value;
  const opt = sel.selectedOptions && sel.selectedOptions[0];
  const uiMode = opt?.dataset?.mode || 'm2v';
  const mode = uiMode === 'first_last_frame' ? 'first_last_frame' : 'm2v';
  const m = state.models.find(x => x.model === model) || null;
  const ms = m ? (mode === 'first_last_frame' ? m.flf : m.m2v) : null;
  return { model, mode, uiMode, m, ms };
}

function cloneResolution() {
  const { ms } = cloneSpecInfo();
  const opts = (ms?.resolution || []).filter(Boolean);
  const want = state.config.featureClone?.defaultResolution || '720p';
  if (opts.includes(want)) return want;
  if (opts.includes('480p')) return '480p';
  return opts[0] || want;
}

function capForMode(ms, uiMode) {
  if (!ms) return 0;
  if (uiMode === 'm2v') {
    return Math.max(0, Math.min(ms.imageRefMax || 0, (ms.refsMax || 50) - 1));
  }
  return Math.max(0, Math.min(ms.imageRefMax || 0, ms.refsMax || ms.imageRefMax || 0));
}

function computeCloneImageLimit() {
  const { uiMode, ms } = cloneSpecInfo();
  if (!ms) return 0;
  return capForMode(ms, uiMode);
}

function computeCloneDuration() {
  const { ms } = cloneSpecInfo();
  const r = durationRangeOfJs(ms?.duration);
  const raw = clone.videoDuration || Number(state.config.defaults?.duration) || 8;
  const clamped = Math.min(r.max, Math.max(r.min, raw));
  let v = r.min + Math.round((clamped - r.min) / (r.step || 1)) * (r.step || 1);
  if (r.values && r.values.length) {
    v = r.values.reduce((best, cur) => Math.abs(cur - clamped) < Math.abs(best - clamped) ? cur : best, r.values[0]);
  }
  return Math.min(r.max, Math.max(r.min, v));
}

/* ---------- 模型选择器（模糊搜索 + 分组下拉） ---------- */
const MODEL_GROUPS = [
  { key: 'flf', label: '首帧图生视频（单张首帧图 · 非会员可用）', short: '首帧' },
  { key: 'imgref', label: '多图参考生视频（仅图片参考 · 动作按分镜还原）', short: '多图参考' },
  { key: 'm2v', label: '多模态参考（参考视频 + 多图 · 需 VIP 会员）', short: '多模态' }
];
let modelEntries = [];
const mselState = { open: false, query: '', visible: [], activePos: -1 };

function modelKeywords(m) {
  const s = (m.model + ' ' + (m.displayName || '')).toLowerCase();
  const tags = [];
  if (/kling|yl_video/.test(s)) tags.push('可灵', 'keling', 'kl');
  if (/seedance/.test(s)) tags.push('seedance', 'sd');
  if (/dreamina|即梦/.test(s)) tags.push('即梦', 'jimeng', 'jm');
  if (/happywan/.test(s)) tags.push('wan', 'wan2');
  if (/happyhorse/.test(s)) tags.push('马', 'happyhorse', 'horse');
  if (/vidu/.test(s)) tags.push('vidu', 'vd');
  if (/pixverse/.test(s)) tags.push('pixverse', 'px');
  if (/wan_/.test(s)) tags.push('万', 'wan');
  return tags.join(' ');
}

function buildModelEntries() {
  const out = [];
  for (const m of state.models) {
    const modes = cloneModesOf(m);
    for (const md of modes) {
      const ms = md.uiMode === 'first_last_frame' ? m.flf : m.m2v;
      const cap = capForMode(ms, md.uiMode);
      const dur = durTextOf(ms);
      const name = m.displayName || m.model;
      out.push({
        key: m.model + '|' + md.uiMode,
        model: m.model,
        uiMode: md.uiMode,
        group: md.group,
        name,
        modelId: m.model,
        cap,
        dur,
        isDraft: /draft|样片/i.test(name),
        keywords: modelKeywords(m)
      });
    }
  }
  return out;
}

function isSubsequence(needle, hay) {
  if (!needle) return true;
  let i = 0;
  for (let j = 0; j < hay.length && i < needle.length; j++) {
    if (hay[j] === needle[i]) i++;
  }
  return i === needle.length;
}

function scoreToken(tok, e) {
  const hay = (e.name + ' ' + e.modelId + ' ' + e.keywords).toLowerCase();
  const nameL = e.name.toLowerCase();
  const idL = e.modelId.toLowerCase();
  if (nameL.startsWith(tok)) return 120;
  if (idL.includes(tok)) return 105;
  if (nameL.includes(tok)) return 100;
  const pos = hay.indexOf(tok);
  if (pos >= 0) return 85;
  const compact = (e.name + ' ' + e.modelId).toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]/g, '');
  const tCompact = tok.replace(/[^a-z0-9\u4e00-\u9fa5]/g, '');
  if (tCompact.length >= 2 && isSubsequence(tCompact, compact)) return 40;
  return 0;
}

function filterModelEntries(query) {
  const tokens = String(query || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return modelEntries.slice();
  const scored = [];
  for (const e of modelEntries) {
    let total = 0;
    let ok = true;
    for (const t of tokens) {
      const sc = scoreToken(t, e);
      if (!sc) { ok = false; break; }
      total += sc;
    }
    if (ok) scored.push({ e, total });
  }
  scored.sort((a, b) => b.total - a.total);
  return scored.map(x => x.e);
}

function highlightText(text, query) {
  const tokens = String(query || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return esc(text);
  const lower = text.toLowerCase();
  for (const t of tokens) {
    const idx = lower.indexOf(t);
    if (idx >= 0) {
      return esc(text.slice(0, idx)) + '<mark>' + esc(text.slice(idx, idx + t.length)) + '</mark>' + esc(text.slice(idx + t.length));
    }
  }
  return esc(text);
}

function renderModelTrigger() {
  const cur = $c('cloneModelCurrent');
  if (!cur) return;
  const { model, uiMode, m, ms } = cloneSpecInfo();
  if (!model || !ms) {
    cur.innerHTML = state.modelError
      ? '<span class="msel-placeholder">模型加载失败 · 点击重试</span>'
      : '<span class="msel-placeholder">请选择模型</span>';
    return;
  }
  const cap = capForMode(ms, uiMode);
  const dur = durTextOf(ms);
  cur.innerHTML =
    '<span class="msel-name">' + esc(m.displayName || model) + '</span>' +
    '<span class="msel-tag">' + esc(MODEL_GROUPS.find(g => g.key === (uiMode === 'first_last_frame' ? 'flf' : uiMode === 'm2v_image' ? 'imgref' : 'm2v'))?.short || '') + '</span>' +
    (cap ? '<span class="msel-chip">' + cap + ' 图</span>' : '') +
    (dur ? '<span class="msel-chip">' + esc(dur) + '</span>' : '');
}

function renderModelDropdown() {
  const listEl = $c('cloneModelOptions');
  const footEl = $c('cloneModelFoot');
  const clearBtn = $c('cloneModelClear');
  if (!listEl) return;
  const q = mselState.query.trim();
  if (clearBtn) clearBtn.classList.toggle('hidden', !q);
  const matched = filterModelEntries(mselState.query);
  mselState.visible = [];
  const curKey = cloneSpecInfo().model + '|' + cloneSpecInfo().uiMode;

  let html = '';
  for (const g of MODEL_GROUPS) {
    const items = matched.filter(e => e.group === g.key);
    if (!items.length) continue;
    html += '<div class="msel-group-label">' + esc(g.label) + '</div>';
    for (const e of items) {
      const pos = mselState.visible.length;
      mselState.visible.push(e);
      const selected = e.key === curKey;
      html += '<button type="button" class="msel-item' + (selected ? ' selected' : '') + '" data-msel-pos="' + pos + '" role="option" aria-selected="' + selected + '">' +
        '<div class="msel-item-main">' +
          '<div class="msel-item-name">' + highlightText(e.name, q) + (e.isDraft ? '<span class="msel-mini-badge">样片</span>' : '') + '</div>' +
          '<div class="msel-item-id">' + esc(e.modelId) + '</div>' +
        '</div>' +
        '<div class="msel-item-meta">' +
          (e.cap ? '<span class="msel-meta-chip">参考 ' + e.cap + ' 图</span>' : '') +
          (e.dur ? '<span class="msel-meta-chip neutral">' + esc(e.dur) + '</span>' : '') +
        '</div>' +
      '</button>';
    }
  }
  if (!html) {
    html = state.modelError
      ? '<div class="msel-empty">模型列表加载失败<br><span>' + esc(state.modelError) + '</span><br><button type="button" class="btn btn-soft btn-sm" id="btnReloadModels">重新加载模型</button></div>'
      : '<div class="msel-empty">没有匹配「' + esc(q) + '」的模型<br><span>试试输入：可灵、kling、4.5、seedance、wan</span></div>';
  }
  listEl.innerHTML = html;
  mselState.activePos = mselState.visible.length ? 0 : -1;
  if (footEl) footEl.textContent = q
    ? ('匹配 ' + mselState.visible.length + ' / ' + modelEntries.length + ' 个模型选项')
    : (modelEntries.length ? ('共 ' + modelEntries.length + ' 个模型选项 · 输入关键词可快速过滤') : (state.modelError ? '模型列表不可用' : '暂无模型'));
}

function syncActiveItemUI() {
  const listEl = $c('cloneModelOptions');
  if (!listEl) return;
  listEl.querySelectorAll('.msel-item').forEach(btn => {
    const active = Number(btn.dataset.mselPos) === mselState.activePos;
    btn.classList.toggle('keyboard-active', active);
    if (active) btn.scrollIntoView({ block: 'nearest' });
  });
}

function setModelDropdownOpen(open) {
  const panel = $c('cloneModelPanel');
  const trigger = $c('cloneModelTrigger');
  const input = $c('cloneModelSearch');
  if (!panel || !trigger) return;
  mselState.open = open;
  panel.classList.toggle('hidden', !open);
  trigger.setAttribute('aria-expanded', open ? 'true' : 'false');
  trigger.classList.toggle('open', open);
  if (open) {
    mselState.query = '';
    if (input) { input.value = ''; setTimeout(() => input.focus(), 0); }
    renderModelDropdown();
    const selItem = $c('cloneModelOptions')?.querySelector('.msel-item.selected');
    if (selItem) { selItem.scrollIntoView({ block: 'nearest' }); mselState.activePos = Number(selItem.dataset.mselPos); syncActiveItemUI(); }
  }
}

function pickModelAt(pos) {
  const e = mselState.visible[pos];
  if (!e) return;
  const sel = $c('cloneSelModel');
  const opts = [...sel.options];
  const idx = opts.findIndex(o => o.dataset.key === e.key);
  if (idx >= 0) {
    sel.selectedIndex = idx;
    setModelDropdownOpen(false);
    renderModelTrigger();
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  }
}

function bindModelPickerEvents() {
  const trigger = $c('cloneModelTrigger');
  const input = $c('cloneModelSearch');
  const clearBtn = $c('cloneModelClear');
  const listEl = $c('cloneModelOptions');
  if (!trigger || !input || !listEl || trigger.dataset.bound) return;
  trigger.dataset.bound = '1';

  trigger.addEventListener('click', () => setModelDropdownOpen(!mselState.open));
  input.addEventListener('input', () => { mselState.query = input.value; renderModelDropdown(); syncActiveItemUI(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!mselState.visible.length) return;
      mselState.activePos = (mselState.activePos + 1) % mselState.visible.length;
      syncActiveItemUI();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!mselState.visible.length) return;
      mselState.activePos = (mselState.activePos - 1 + mselState.visible.length) % mselState.visible.length;
      syncActiveItemUI();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      pickModelAt(mselState.activePos >= 0 ? mselState.activePos : 0);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setModelDropdownOpen(false);
      trigger.focus();
    }
  });
  clearBtn?.addEventListener('click', () => {
    mselState.query = '';
    input.value = '';
    input.focus();
    renderModelDropdown();
    syncActiveItemUI();
  });
  listEl.addEventListener('click', async (e) => {
    if (e.target?.id === 'btnReloadModels') {
      e.stopPropagation();
      if (window.loadModels) await window.loadModels();
      renderModelDropdown();
      return;
    }
    const item = e.target.closest('[data-msel-pos]');
    if (item) pickModelAt(Number(item.dataset.mselPos));
  });
  document.addEventListener('click', (e) => {
    const root = $c('cloneModelMsel');
    if (mselState.open && root && !root.contains(e.target)) setModelDropdownOpen(false);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && mselState.open) setModelDropdownOpen(false);
  });
}

/* ---------- 渲染：模型 / 容量 / 时长 / 图片 ---------- */
function renderCloneModels() {
  modelEntries = buildModelEntries();
  const sel = $c('cloneSelModel');
  const fc = state.config.featureClone || {};
  const vip = !!state.account?.isVip;
  const prevKey = sel.value ? (sel.value + '|' + (sel.selectedOptions[0]?.dataset?.mode || '')) : '';

  let html = '';
  for (const g of MODEL_GROUPS) {
    const items = modelEntries.filter(e => e.group === g.key);
    if (!items.length) continue;
    html += '<optgroup label="' + esc(g.label) + '">' + items.map(e =>
      '<option value="' + esc(e.model) + '" data-mode="' + esc(e.uiMode) + '" data-key="' + esc(e.key) + '">' + esc(e.name) + '</option>'
    ).join('') + '</optgroup>';
  }
  sel.innerHTML = html || ('<option value="">' + (state.modelError ? '模型加载失败（点下拉重试）' : '无可用模型') + '</option>');

  // 选择优先级：保留原选择（含模式）；非会员优先 Seedance 1.0 Fast 首帧；会员优先配置的默认模型
  const opts = [...sel.options].filter(o => o.value);
  let target = prevKey ? opts.find(o => o.dataset.key === prevKey) || null : null;
  if (!target) {
    const def = fc.defaultModel || 'seedance_2.0_mini';
    target = opts.find(o => o.value === def && o.dataset.mode === 'm2v') || opts.find(o => o.value === def) || null;
    if (!target) {
      if (!vip) {
        target = opts.find(o => o.value === 'seedance_pro_fast' && o.dataset.mode === 'first_last_frame') || opts.find(o => o.dataset.mode === 'first_last_frame') || opts[0] || null;
      } else {
        target = opts.find(o => o.dataset.mode === 'm2v') || opts[0] || null;
      }
    }
  }
  if (target) sel.selectedIndex = Array.prototype.indexOf.call(sel.options, target);

  bindModelPickerEvents();
  renderModelTrigger();
  const hide = !!fc.hideModelSelect;
  $c('cloneModelField').classList.toggle('hidden', hide);
  updateCloneCapacity();
}

function updateCloneCapacity() {
  const { model, mode, uiMode, m, ms } = cloneSpecInfo();
  if (!ms) {
    $c('cloneCapacity').textContent = '暂无可用模型';
    return;
  }
  clone.imageLimit = computeCloneImageLimit();
  const used = clone.images.length;
  const overflow = Math.max(0, used - clone.imageLimit);
  const modeLabel = uiMode === 'first_last_frame' ? '首帧图生视频' : uiMode === 'm2v_image' ? '多图参考（仅图片）' : '多模态参考';
  $c('cloneCapacity').textContent = `图片 ${Math.min(used, clone.imageLimit)}/${clone.imageLimit}`;
  $c('cloneAssetHint').textContent = uiMode === 'm2v_image'
    ? `参考图片 ${used}/${clone.imageLimit}` + (overflow ? ' · 超出自动截断' : '')
    : `参考视频 ×1 + 图 ${used}/${clone.imageLimit}` + (overflow ? ' · 超出自动截断' : '');
  const depthLabel = $c('cloneDepthUseLabel');
  if (depthLabel) depthLabel.textContent = '用深度参考';
  const durText = durTextOf(ms) || '-';
  $c('cloneParamNote').innerHTML =
    '<div>' + esc(m?.displayName || model) + ' · ' + esc(modeLabel) + ' · 图上限 ' + clone.imageLimit + ' · 时长 ' + esc(durText) + '</div>' +
    (overflow ? '<div class="warn">超出 ' + overflow + ' 张，仅送入前 ' + clone.imageLimit + ' 张</div>' : '') +
    (uiMode === 'm2v' && !state.account?.isVip ? '<div class="warn">多模态参考需 VIP，请选「首帧图生视频」</div>' : '');

  const ratios = (ms.ratio || ['9:16']).filter(r => r !== 'adaptive');
  const selRatio = $c('cloneSelRatio');
  const old = selRatio.value;
  selRatio.innerHTML = ratios.map(r => '<option value="' + esc(r) + '">' + esc(r) + '</option>').join('');
  selRatio.value = ratios.includes(old) ? old : (ratios.includes(state.config.featureClone?.defaultRatio) ? state.config.featureClone.defaultRatio : ratios[0]);

  renderCloneDuration();
  renderCloneImages();
  updateClonePromptLimit();
  scheduleCloneQuote(200);
}

function renderCloneDuration() {
  if (!clone.durationReason || !clone.videoDuration) clone.duration = computeCloneDuration();
  const ref = clone.videoDuration ? `参考视频 ${Number(clone.videoDuration).toFixed(1)} 秒` : '待上传参考视频';
  const reason = clone.durationReason || `${ref} → 自动匹配 ${clone.duration} 秒（按当前模型时长规格，不可人工选择）`;
  $c('cloneAutoDuration').innerHTML = `<strong>${clone.duration} 秒</strong><span class="auto-duration-reason">${esc(reason)}</span>`;
}

function renderCloneImages() {
  const strip = $c('cloneImageStrip');
  const box = $c('cloneBoxImages');
  const filled = $c('cloneImagesFilled');
  const analysisByUrl = {};
  const hasVisionAnalysis = clone.analysis?.visionMeta?.provider === 'doubao';
  for (const img of (hasVisionAnalysis ? (clone.analysis?.images || []) : [])) if (img.url) analysisByUrl[img.url] = img;
  const has = clone.images.length > 0;
  if (box) {
    box.classList.toggle('has-images', has);
    const ph = box.querySelector('.upload-placeholder');
    if (ph) ph.classList.toggle('hidden', has);
  }
  if (filled) filled.classList.toggle('hidden', !has);
  if ($c('cloneImgCount')) $c('cloneImgCount').textContent = String(clone.images.length);
  if ($c('cloneImgLimitHint')) $c('cloneImgLimitHint').textContent = clone.imageLimit ? `（当前模型最多 ${clone.imageLimit} 张${clone.images.length > clone.imageLimit ? '，超出部分提交时自动截断' : ''}）` : '';
  if (!has) { strip.innerHTML = ''; return; }
  strip.innerHTML = clone.images.map((im, i) => {
    const a = analysisByUrl[im.localUrl];
    const over = i >= clone.imageLimit;
    const label = a ? (a.usageLabel || a.type) : im.fileName;
    return `<div class="clone-thumb${over ? ' over-limit' : ''}" title="${esc(im.fileName)}">
      <div class="clone-thumb-img">
        <img src="${esc(im.localUrl)}" alt="${esc(im.fileName)}" />
        <span class="clone-thumb-idx">${i + 1}</span>
        <button class="clone-thumb-del" data-clone-del="${i}" title="移除">×</button>
        ${over ? '<span class="clone-thumb-over">超限</span>' : ''}
      </div>
      <div class="clone-thumb-meta">${a ? `<b class="usage-tag">${esc(label)}</b>` : `<span class="clone-thumb-name">${esc(im.fileName)}</span>`}</div>
    </div>`;
  }).join('');
}

/* ---------- 上传 ---------- */
async function cloneUploadAsset(kind, file) {
  const status = $c('cloneUploadStatus');
  status.className = 'upload-status';
  status.textContent = `正在上传 ${file.name} …`;
  try {
    const fd = new FormData();
    fd.append('file', file);
    fd.append('type', kind);
    if (state.projectId) fd.append('projectId', state.projectId);
    const r = await api('/api/assets', { method: 'POST', body: fd });
    state.projectId = r.projectId;
    $('canvasId').textContent = state.projectId;
    if (kind === 'video') {
      clone.video = r;
      clone.videoDuration = null;
      clone.durationReason = '';
      // 换参考视频后旧深度视频失效
      resetCloneDepth();
      const box = $c('cloneBoxVideo');
      box.classList.add('filled');
      box.querySelector('.upload-placeholder').classList.add('hidden');
      box.querySelector('.upload-preview').classList.remove('hidden');
      $c('clonePreviewVideo').src = r.localUrl;
      $c('cloneMetaVideo').textContent = r.fileName;
      $c('btnCloneDepth').disabled = false;
      const probe = document.createElement('video');
      probe.preload = 'metadata';
      probe.onloadedmetadata = () => {
        clone.videoDuration = probe.duration;
        clone.durationReason = '';
        renderCloneDuration();
        updateCloneCapacity();
      };
      probe.src = r.localUrl;
      $c('cloneDepthStatus').textContent = '可提取深度参考';
    } else {
      clone.images.push(r);
      clone.analysis = null;
      clone.visionInfo = null;
      clone.visionError = null;
      $c('cloneAnalysisPanel').classList.add('hidden');
      $c('cloneAnalysisPanel').innerHTML = '';
    }
    updateCloneCapacity();
    status.textContent = `上传成功：${file.name}`;
    return r;
  } catch (e) {
    status.className = 'upload-status error';
    status.textContent = '上传失败：' + e.message;
    toast('上传失败：' + e.message, 'error');
    return null;
  }
}

async function cloneUploadImages(files) {
  const list = Array.from(files || []);
  if (!list.length) return;
  const status = $c('cloneUploadStatus');
  let ok = 0;
  for (let i = 0; i < list.length; i++) {
    status.textContent = `正在上传参考图片 ${i + 1}/${list.length}：${list[i].name}`;
    const r = await cloneUploadAsset('image', list[i]);
    if (r) ok++;
  }
  status.className = 'upload-status';
  status.textContent = `已上传 ${ok} 张参考图片，当前共 ${clone.images.length} 张（上限 ${clone.imageLimit} 张）`;
  toast(`已添加 ${ok} 张参考图片`, ok ? 'success' : 'error');
}

/* ---------- 深度/白膜视频提取 ---------- */
function resetCloneDepth() {
  if (clone.depth.timer) { clearInterval(clone.depth.timer); clone.depth.timer = null; }
  clone.depth = { status: 'idle', submitId: null, nodeId: null, outputFile: null, error: null, timer: null, resolution: null };
  $c('cloneDepthPanel').classList.add('hidden');
  $c('cloneDepthVideo').removeAttribute('src');
  $c('cloneDepthMeta').textContent = '';
  $c('cloneDepthStatus').className = 'clone-depth-status';
  const btn = $c('btnCloneDepth');
  btn.disabled = !clone.video?.nodeId;
  btn.textContent = '提取深度视频';
}

function cloneUseDepth() {
  return !!$c('chkCloneUseDepth').checked && !!clone.depth.nodeId;
}

function cloneVideoRef() {
  if (!clone.video?.nodeId) return null;
  if (cloneUseDepth() && clone.depth.nodeId) return 'node:' + clone.depth.nodeId;
  return 'node:' + clone.video.nodeId;
}

async function cloneDepthExtract() {
  if (!clone.video?.nodeId) return toast('请先上传参考视频', 'error');
  if (clone.depth.status === 'running') return;
  const btn = $c('btnCloneDepth');
  const st = $c('cloneDepthStatus');
  btn.disabled = true;
  btn.textContent = '提取中…';
  st.className = 'clone-depth-status running';
  st.textContent = '正在提取深度视频…';
  clone.depth.status = 'running';
  clone.depth.error = null;
  try {
    const r = await post('/api/clone/depth', {
      nodeId: clone.video.nodeId,
      projectId: state.projectId,
      resolution: state.config.featureClone?.depthResolution || '480p'
    });
    if (!r.ok) throw new Error(r.error || '深度提取失败');
    clone.depth.status = 'done';
    clone.depth.submitId = r.submitId || null;
    clone.depth.nodeId = r.depthNodeId || null;
    clone.depth.outputFile = r.outputFile || null;
    clone.depth.resolution = state.config.featureClone?.depthResolution || '480p';
    btn.disabled = false;
    btn.textContent = '重新提取深度';
    st.className = 'clone-depth-status done';
    if (r.outputFile) {
      st.textContent = `深度视频已生成`;
      $c('cloneDepthPanel').classList.remove('hidden');
      $c('cloneDepthVideo').src = r.outputFile;
      $c('cloneDepthMeta').textContent = `${esc(clone.depth.resolution)} · 深度参考`;
    } else {
      st.textContent = '深度视频已生成（本地预览不可用）';
    }
    toast('深度视频已生成', 'success');
    if (clone.analysis) cloneGeneratePrompt().catch(() => {});
    scheduleCloneQuote(200);
  } catch (e) {
    clone.depth.status = 'error';
    clone.depth.error = e.message;
    btn.disabled = false;
    btn.textContent = '重新提取深度';
    st.className = 'clone-depth-status error';
    st.textContent = '深度提取失败：' + e.message;
    toast('深度提取失败：' + e.message, 'error');
  }
}

/* ---------- 素材分析（豆包看图 + 本地规则） ---------- */
function renderCloneAnalysis(data) {
  const panel = $c('cloneAnalysisPanel');
  const s = data.summary || {};
  const usageEntries = Object.entries(s.usageDistribution || {});
  const usageLabels = s.usageLabels || {};
  const fromDoubao = !!clone.visionInfo?.used;
  const chips = usageEntries.map(([k, v]) => `<span class="type-chip usage">${esc(usageLabels[k] || k)} ×${v}</span>`).join('');
  const v = data.video || {};
  const shots = Array.isArray(v.shots) ? v.shots : [];
  const shotHtml = shots.length
    ? `<div class="story-board"><div class="analysis-line"><b>参考视频分镜（豆包识别）</b>${v.summary ? '：' + esc(v.summary) : ''}</div>
        <ol class="shot-list">${shots.map(sh => `<li><span class="shot-time">${sc_sec(sh.start)}-${sc_sec(sh.end)}s</span><span class="shot-body">${esc(sh.action || '')}${sh.camera ? `<em>镜头：${esc(sh.camera)}</em>` : ''}${sh.transition && sh.transition !== '无' ? `<em>转场：${esc(sh.transition)}</em>` : ''}</span></li>`).join('')}</ol>
        ${v.pace ? `<div class="analysis-line">节奏：${esc(v.pace)}</div>` : ''}</div>`
    : '';
  const byUrl = {};
  for (const im of (data.images || [])) if (im.url) byUrl[im.url] = im;

  panel.innerHTML = `
    <div class="analysis-summary">
      <div class="analysis-title">素材分析 · 共 ${s.validCount ?? 0} 张参考图
        <span class="src-badge ${fromDoubao ? 'ai' : ''}">${fromDoubao ? `豆包视觉 · ${esc((clone.visionInfo && clone.visionInfo.model) || '')}` : (clone.visionError ? '豆包结果未生效' : '豆包结果未生效')}</span>
      </div>
      <div class="analysis-chips">${chips || '<span class="type-chip">无</span>'}</div>
      <div class="analysis-line">角色分工：<b>${esc(s.planDesc || '-')}</b></div>
      ${s.tone ? `<div class="analysis-line">整体色调：${esc(s.tone)}</div>` : ''}
      ${data.visionError ? `<div class="analysis-line warn">豆包未生效：${esc(data.visionError)}</div>` : ''}
      ${(s.groups || []).length > 1 ? `<div class="analysis-line">同系列分组：${(s.groups || []).map(g => `第${g.index}组（${g.count}张）`).join('；')}</div>` : ''}
      ${(v.duration || v.summary) ? `<div class="analysis-line"><b>参考视频</b>：${v.duration ? `约 ${Number(v.duration).toFixed(1)} 秒` : ''}${v.scene ? ` · 场景：${esc(v.scene)}` : ''}${clone.visionInfo?.frameCount ? ` · 已抽 ${clone.visionInfo.frameCount} 帧交豆包识别` : ''}</div>` : ''}
      ${shotHtml}
    </div>
    <div class="analysis-list">
      ${clone.images.map((im, i) => {
        const a = byUrl[im.localUrl];
        if (!a) return `<div class="analysis-item"><img src="${esc(im.localUrl)}" alt="" /><div class="analysis-item-body"><div class="analysis-item-name">${i + 1}. ${esc(im.fileName)}</div><div class="analysis-item-type">未识别</div></div></div>`;
        return `<div class="analysis-item">
          <img src="${esc(im.localUrl)}" alt="" />
          <div class="analysis-item-body">
            <div class="analysis-item-name">${i + 1}. ${esc(im.fileName)} <span class="usage-tag">${esc(a.usageLabel || a.type)}</span></div>
            <div class="analysis-item-type">${a.analysisSource === 'doubao' ? ' · 豆包识别' : ' · 豆包未识别（请重试分析）'}</div>
            ${a.visionSubject ? `<div class="analysis-item-sub">主体：${esc(a.visionSubject)}</div>` : ''}
            ${a.outfit ? `<div class="analysis-item-sub">服装/配饰：${esc(a.outfit)}</div>` : ''}
            ${a.scene ? `<div class="analysis-item-sub">场景：${esc(a.scene)}</div>` : ''}
            <div class="analysis-item-sub">${esc(a.role || '')}${a.tone ? ' · ' + esc(a.tone) : ''}</div>
          </div>
        </div>`;
      }).join('')}
    </div>`;
  panel.classList.remove('hidden');
}

function sc_sec(n) {
  const x = Number(n);
  return Number.isFinite(x) ? (Math.round(x * 10) / 10).toString() : '0';
}

async function cloneAnalyzeAndPrompt() {
  if (clone.busy) return;
  if (!clone.video?.nodeId) return toast('请先上传参考视频', 'error');
  if (!clone.images.length) return toast('请至少上传一张参考图片（替换的人物与穿搭）', 'error');

  const warnEl = $c('analyzeWarn');
  if (warnEl) { warnEl.textContent = ''; warnEl.classList.add('hidden'); }

  // 必须确认豆包视觉已就绪：拒绝用本地像素粗判冒充看图分析
  let visionOk = false;
  try { visionOk = !!(await api('/api/vision')).ready; } catch (e) { visionOk = false; }
  if (!visionOk) {
    const msg = '请先填写豆包 API Key，保存并测试连接';
    if (warnEl) { warnEl.textContent = msg; warnEl.classList.remove('hidden'); }
    $c('visionNeedKeyBar')?.classList.remove('hidden');
    const vs = $c('visionState');
    if (vs) { vs.textContent = '未配置（需填 Key 与视觉模型）'; vs.className = 'hint warn'; }
    $c('visionCard')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setTimeout(() => { $c('visionKey')?.focus(); }, 350);
    toast('请先配置豆包视觉 API Key 与模型，再执行看图分析', 'error');
    return;
  }

  // 清除可能残留的本地粗判结果
  if (clone.analysis && clone.analysis.visionMeta?.provider !== 'doubao') {
    clone.analysis = null;
    $c('cloneAnalysisPanel')?.classList.add('hidden');
  }

  clone.busy = true;
  const btn = $c('btnCloneAnalyze');
  const oldText = btn.textContent;
  btn.disabled = true;
  const hasVision = state.config.featureClone?.vision?.hasKey && state.config.featureClone?.vision?.enabled;
  btn.textContent = hasVision ? '豆包正在看图分析…' : '分析中…';
  const st = $c('cloneUploadStatus');
  try {
    const { model, mode } = cloneSpecInfo();
    if (hasVision) {
      st.className = 'upload-status';
      st.textContent = '豆包正在阅读参考图片与参考视频抽帧（约 20–60 秒）…';
    }
    const { uiMode } = cloneSpecInfo();
    const r = await post('/api/clone/analyze', {
      model, mode,
      passVideo: uiMode === 'm2v',
      videoDuration: clone.videoDuration,
      video: { url: clone.video.localUrl, name: clone.video.fileName },
      images: clone.images.map(x => ({ url: x.localUrl, name: x.fileName })),
      brief: $c('cloneBrief').value.trim(),
      projectId: state.projectId,
      frameCount: 6
    });
    if (!r.ok) throw new Error(r.error || '素材分析失败');
    clone.analysis = r.analysis;
    clone.visionInfo = r.vision || null;
    clone.visionError = r.visionError || null;
    clone.duration = r.duration;
    clone.durationReason = r.durationReason;
    clone.imageLimit = r.imageLimit;
    renderCloneDuration();
    renderCloneAnalysis(r.analysis);
    renderCloneImages();
    updateCloneCapacity();
    await cloneGeneratePrompt();
    const s = r.analysis.summary || {};
    toast(`分析完成：豆包已识别 ${s.validCount ?? 0} 张参考图与视频分镜，自动时长 ${r.duration} 秒`, 'success');
    if (r.visionError) toast('豆包未生效：' + r.visionError, 'error');
  } catch (e) {
    if (warnEl) { warnEl.textContent = '分析未完成：' + e.message; warnEl.classList.remove('hidden'); }
    toast('分析失败：' + e.message, 'error');
  } finally {
    clone.busy = false;
    btn.disabled = false;
    btn.textContent = oldText;
    st.textContent = '';
  }
}

async function cloneGeneratePrompt() {
  if (!clone.analysis || clone.analysis.visionMeta?.provider !== 'doubao') throw new Error('请先完成豆包视觉素材分析（基于真实看图结果生成提示词）');
  const { model, mode, uiMode } = cloneSpecInfo();
  const r = await post('/api/clone/prompt', {
    analysis: clone.analysis,
    brief: $c('cloneBrief').value.trim(),
    ratio: $c('cloneSelRatio').value,
    duration: clone.duration || computeCloneDuration(),
    model, mode,
    imageOnly: uiMode === 'm2v_image',
    useDepth: uiMode === 'm2v' && cloneUseDepth(),
    templateId: $c('cloneSelTemplate')?.value || ''
  });
  if (!r.ok) throw new Error(r.error || '提示词生成失败');
  $c('clonePrompt').value = r.prompt;
  if (r.template?.name && $c('clonePromptTemplate')) $c('clonePromptTemplate').textContent = `模板：${r.template.name}`;
  updateClonePromptLimit();
  scheduleCloneQuote(250);
  return r;
}

function updateClonePromptLimit() {
  const len = $c('clonePrompt').value.length;
  $c('cloneCharCount').textContent = len + ' 字';
  const { ms } = cloneSpecInfo();
  const limit = ms?.promptMax || 15000;
  const warn = $c('clonePromptWarn');
  if (len > limit) {
    warn.textContent = `当前 ${len} 字，超过当前模型上限 ${limit} 字，提交时会自动精简。`;
    warn.classList.remove('hidden');
  } else {
    warn.classList.add('hidden');
  }
}

/* ---------- 实时积分报价 ---------- */
function cloneQuotePayload() {
  const { model, mode, uiMode, ms } = cloneSpecInfo();
  if (!model || !ms) return null;
  const images = clone.images.slice(0, clone.imageLimit).map(x => 'node:' + x.nodeId).filter(Boolean);
  if (!clone.video?.nodeId || !images.length) return null;
  const duration = clone.duration || computeCloneDuration();
  const ratio = $c('cloneSelRatio').value;
  const base = { model, mode, ratio, resolution: cloneResolution(), duration, projectId: state.projectId, prompt: '爆款视频复刻' };
  if (uiMode === 'first_last_frame') return { ...base, mode: 'first_last_frame', imageRefs: images, videoRef: null, autoDuration: false };
  if (uiMode === 'm2v_image') return { ...base, mode: 'm2v', imageRefs: images, videoRef: null, autoDuration: true, videoDuration: clone.videoDuration };
  return { ...base, mode: 'm2v', imageRefs: images, videoRef: cloneVideoRef(), autoDuration: true, videoDuration: clone.videoDuration };
}

function scheduleCloneQuote(delay = 400) {
  if (typeof scheduleQuote !== 'function') return;
  scheduleQuote('clone', cloneQuotePayload, delay);
}

function currentCloneCreditCeiling() {
  const r = window.quoteState?.clone?.result;
  return r && r.ok && r.credits != null ? r.credits : null;
}

/* ---------- 提交 ---------- */
async function submitClone(creditCeiling = null, submitId = null) {
  if (clone.busy) return;
  if (!clone.video?.nodeId) return toast('请先上传参考视频', 'error');
  if (!clone.images.length) return toast('请至少上传一张参考图片', 'error');
  if (!$c('cloneSelRatio').value) return toast('请填写视频比例', 'error');
  const prompt = $c('clonePrompt').value.trim();
  if (!prompt) return toast('请先分析素材生成提示词（可再手动修改）', 'error');

  const { model, mode, uiMode } = cloneSpecInfo();
  const payload = {
    feature: 'clone',
    mode,
    model,
    prompt,
    ratio: $c('cloneSelRatio').value,
    resolution: cloneResolution(),
    duration: clone.duration || computeCloneDuration(),
    autoDuration: true,
    videoDuration: clone.videoDuration,
    imageRefs: clone.images.slice(0, clone.imageLimit).map(x => 'node:' + x.nodeId).filter(Boolean),
    videoRef: uiMode === 'm2v' ? cloneVideoRef() : null,
    brief: $c('cloneBrief').value.trim(),
    analysisSummary: clone.analysis?.summary || null,
    useDepth: uiMode === 'm2v' && cloneUseDepth(),
    projectId: state.projectId,
    creditCeiling: creditCeiling != null && creditCeiling !== '' ? Number(creditCeiling) : null,
    submitId: submitId || null
  };

  const btn = $c('btnCloneSubmit');
  const lbl = $c('cloneSubmitLabel');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 185000);
  btn.disabled = true;
  if (lbl) lbl.textContent = '提交中…'; else btn.textContent = '提交中…';
  try {
    const r = await post('/api/generate', payload, { signal: ctrl.signal });
    if (r.job?.projectId) state.projectId = r.job.projectId;
    if (r.truncatedImages > 0) toast(`已按模型上限自动截断 ${r.truncatedImages} 张参考图片`, 'error');
    if (r.needsApproval) {
      showApproval(r.quote, payload, 'clone');
      return;
    }
    if (!r.ok) throw new Error(r.error || '提交失败');
    showCloneResult(r.job);
    startPolling(r.job.submitId);
    toast('复刻任务已提交，等待生成', 'success');
    loadJobs();
    loadAccount();
  } catch (e) {
    const msg = e.message || '提交失败';
    if (/VIP|会员|permission denied/i.test(msg)) {
      toast('所选模型或模式需要 VIP 会员，请在模型下拉选择「首帧图生视频」分组', 'error');
    } else {
      toast('提交失败：' + msg, 'error');
    }
  } finally {
    clearTimeout(timer);
    btn.disabled = false;
    if (lbl) lbl.textContent = '';
    if (typeof updateCostUI === 'function') updateCostUI('clone');
  }
}

function showCloneResult(job) {
  if (!job) return;
  const emptyCard = $c('cloneResultEmpty');
  if (emptyCard) emptyCard.classList.add('hidden');
  if (typeof state !== 'undefined') state.activeJobId = job.id || state.activeJobId;
  $c('cloneResultCard').classList.remove('hidden');
  const pill = $c('cloneResultStatus');
  pill.className = 'status-pill ' + (job.status || '');
  pill.textContent = ({ submitted: '生成中', done: '已完成', failed: '失败', needs_approval: '待确认积分' })[job.status] || job.status;
  const media = $c('cloneResultMedia');
  if (job.outputFile) {
    media.innerHTML = `<video src="${esc(job.outputFile)}" controls autoplay loop muted playsinline></video>`;
  } else {
    media.innerHTML = `<div class="result-media-ph"><span class="spin"></span><p>${job.status === 'failed' ? '生成失败' : '视频生成中…'}</p></div>`;
  }
  const modeLabel = job.mode === 'first_last_frame' ? '首帧图生视频' : job.mode === 'm2v' ? (job.videoRef || (job.refs || []).some(r => r && !String(r).startsWith('node:'))) ? '多模态参考' : '参考生成' : job.mode;
  $c('cloneResultInfo').innerHTML = [
    ['创建时间', typeof fmtTime === 'function' ? fmtTime(job.createdAt) : job.createdAt],
    ['提交 ID', job.submitId],
    ['模型', job.model],
    ['模式', modeLabel],
    ['自动时长', job.duration ? `${job.duration} 秒（${job.durationReason || '按参考视频自动匹配'}）` : null],
    ['视频比例', job.ratio],
    ['分辨率', job.resolution],
    ['参考素材', job.refs ? `${(job.refs || []).filter(x => String(x).startsWith('node:')).length} 个节点` : null],
    ['超限截断', job.truncatedImages ? `${job.truncatedImages} 张` : null],
    ['错误', job.error]
  ].filter(([, v]) => v).map(([k, v]) => `<div class="kv"><b>${esc(k)}：</b>${esc(v)}</div>`).join('') +
    (job.outputFile ? `<div class="result-actions"><a class="btn btn-soft btn-sm" href="${esc(job.outputFile)}" download>保存成片</a></div>` : '');
}

/* ---------- 豆包视觉设置 ---------- */
async function loadVisionUI() {
  try {
    const r = await api('/api/vision');
    const c = r.config || {};
    $c('visionBaseUrl').value = c.baseUrl || 'https://ark.cn-beijing.volces.com/api/v3';
    $c('visionModel').value = c.model || 'doubao-seed-2-1-turbo-260628';
    $c('visionKey').value = '';
    $c('visionKey').placeholder = c.hasKey ? '已保存（留空则不修改）' : 'API Key';
    $c('visionState').textContent = r.ready ? `已就绪 · ${c.model}` : '未配置（需填 Key 与视觉模型）';
    $c('visionState').className = 'hint ' + (r.ready ? 'ok' : 'warn');
    $c('visionNeedKeyBar')?.classList.toggle('hidden', !!r.ready);
    const guide = $c('visionGuide');
    if (guide && r.ready) {
      guide.classList.add('collapsed');
      const t = $c('btnVisionGuideToggle');
      if (t) t.textContent = '展开';
    }
    if (state.config.featureClone) {
      state.config.featureClone.vision = { enabled: !!c.enabled, baseUrl: c.baseUrl || '', model: c.model || '', hasKey: !!c.hasKey };
    }
  } catch (e) {
    $c('visionState').textContent = '读取失败';
  }
}

async function saveVisionUI() {
  const st = $c('visionStatus');
  st.textContent = '保存中…';
  try {
    const body = {
      enabled: true,
      baseUrl: $c('visionBaseUrl').value.trim() || 'https://ark.cn-beijing.volces.com/api/v3',
      model: $c('visionModel').value.trim() || 'doubao-seed-2-1-turbo-260628'
    };
    const key = $c('visionKey').value.trim();
    if (key) body.apiKey = key;
    const r = await put('/api/vision', body);
    st.textContent = r.ready ? '已保存，豆包视觉已启用' : '已保存，但还缺 API Key 或模型名';
    await loadVisionUI();
    if (state.config.featureClone) {
      state.config.featureClone.vision = { enabled: true, baseUrl: $c('visionBaseUrl').value.trim(), model: r.config?.model || $c('visionModel').value.trim(), hasKey: !!r.config?.hasKey };
    }
    if (r.ready && $c('analyzeWarn')) $c('analyzeWarn').classList.add('hidden');
    toast(r.ready ? '豆包视觉已启用' : '已保存，请补全 API Key 与模型名', r.ready ? 'success' : 'error');
  } catch (e) {
    st.textContent = '保存失败：' + e.message;
    toast('保存失败：' + e.message, 'error');
  }
}

async function testVisionUI() {
  const st = $c('visionStatus');
  st.textContent = '测试中…';
  try {
    const r = await post('/api/vision/test', {
      baseUrl: $c('visionBaseUrl').value.trim(),
      model: $c('visionModel').value.trim() || 'doubao-seed-2-1-turbo-260628',
      apiKey: $c('visionKey').value.trim()
    });
    if (r.ok) {
      st.textContent = `连接成功（${r.model || ''}）：${r.reply || 'OK'}`;
      toast('豆包连接成功', 'success');
    } else {
      st.textContent = '连接失败：' + (r.error || '未知错误');
      toast('豆包连接失败：' + (r.error || ''), 'error');
    }
  } catch (e) {
    st.textContent = '连接失败：' + e.message;
    toast('豆包连接失败：' + e.message, 'error');
  }
}

/* ---------- 事件 ---------- */
function cloneRegenDebounced() {
  if (!clone.analysis) return;
  if (clone.briefTimer) clearTimeout(clone.briefTimer);
  clone.briefTimer = setTimeout(() => { cloneGeneratePrompt().catch(() => {}); }, 700);
}

function refreshCloneTemplateSelect() {
  const sel = $c('cloneSelTemplate');
  if (!sel) return;
  const items = state.templates || [];
  const cur = sel.value;
  sel.innerHTML = '<option value="">默认模板</option>' + items.map(t =>
    `<option value="${esc(t.id)}">${esc(t.name)}</option>`
  ).join('');
  if (cur && items.some(t => t.id === cur)) sel.value = cur;
}

function bindCloneEvents() {
  const boxVideo = $c('cloneBoxVideo');
  const inpVideo = $c('cloneFileVideo');
  boxVideo.addEventListener('click', (e) => {
    if (e.target.closest('.remove-btn')) return;
    if (!clone.video) inpVideo.click();
  });
  inpVideo.addEventListener('change', async () => {
    const f = inpVideo.files[0];
    if (f) await cloneUploadAsset('video', f);
    inpVideo.value = '';
  });
  $c('cloneRemoveVideo').addEventListener('click', (e) => {
    e.stopPropagation();
    clone.video = null;
    clone.videoDuration = null;
    clone.durationReason = '';
    resetCloneDepth();
    const box = boxVideo;
    box.classList.remove('filled');
    box.querySelector('.upload-placeholder').classList.remove('hidden');
    box.querySelector('.upload-preview').classList.add('hidden');
    $c('clonePreviewVideo').removeAttribute('src');
    renderCloneDuration();
    updateCloneCapacity();
  });

  const boxImages = $c('cloneBoxImages');
  const inpImages = $c('cloneFileImages');
  boxImages.addEventListener('click', (e) => {
    if (e.target.closest('.clone-thumb')) return; // 点缩略图/删除不弹选择框
    inpImages.click();
  });
  inpImages.addEventListener('change', async () => {
    await cloneUploadImages(inpImages.files);
    inpImages.value = '';
  });
  ['dragover', 'dragleave', 'drop'].forEach(ev => boxImages.addEventListener(ev, (e) => {
    e.preventDefault();
    boxImages.classList.toggle('drag-over', ev === 'dragover');
    if (ev === 'drop') cloneUploadImages(e.dataTransfer.files);
  }));
  $c('cloneImageStrip').addEventListener('click', (e) => {
    const delBtn = e.target.closest('[data-clone-del]');
    if (!delBtn) return;
    e.stopPropagation();
    clone.images.splice(Number(delBtn.dataset.cloneDel), 1);
    clone.analysis = null;
    $c('cloneAnalysisPanel').classList.add('hidden');
    updateCloneCapacity();
  });

  $c('btnCloneDepth').addEventListener('click', cloneDepthExtract);
  $c('chkCloneUseDepth').addEventListener('change', () => {
    if (clone.analysis) cloneGeneratePrompt().catch(() => {});
    scheduleCloneQuote(250);
  });

  $c('cloneSelModel').addEventListener('change', () => {
    renderModelTrigger();
    clone.durationReason = '';
    updateCloneCapacity();
    if (clone.analysis) cloneGeneratePrompt().catch(() => {});
  });
  $c('cloneSelRatio').addEventListener('change', () => {
    scheduleCloneQuote(150);
    if (clone.analysis) cloneGeneratePrompt().catch(() => {});
  });
  $c('cloneSelTemplate').addEventListener('change', () => {
    if (clone.analysis) cloneGeneratePrompt().catch((e) => toast('重写失败：' + e.message, 'error'));
  });
  $c('cloneBrief').addEventListener('input', cloneRegenDebounced);
  $c('clonePrompt').addEventListener('input', updateClonePromptLimit);
  $c('btnCloneAnalyze').addEventListener('click', cloneAnalyzeAndPrompt);
  $c('btnCloneRegen').addEventListener('click', async () => {
    try { await cloneGeneratePrompt(); toast('已按最新要求重写提示词', 'success'); }
    catch (e) { toast('重写失败：' + e.message, 'error'); }
  });
  $c('btnCloneSubmit').addEventListener('click', () => submitClone(currentCloneCreditCeiling()));

  $c('btnVisionSave').addEventListener('click', saveVisionUI);
  $c('btnVisionTest').addEventListener('click', testVisionUI);
  $c('btnVisionGuideToggle')?.addEventListener('click', () => {
    const guide = $c('visionGuide');
    const collapsed = guide.classList.toggle('collapsed');
    $c('btnVisionGuideToggle').textContent = collapsed ? '展开' : '收起';
  });
  $c('btnGetApiKey')?.addEventListener('click', () => {
    const guide = $c('visionGuide');
    guide?.classList.remove('collapsed');
    if ($c('btnVisionGuideToggle')) $c('btnVisionGuideToggle').textContent = '收起';
    window.open('https://ark.volcengine.com/region:cn-beijing/apikey', '_blank', 'noopener');
    toast('已打开火山方舟 API Key 页面，复制 ark- 开头的 Key 粘贴到下方即可');
  });
}

window.submitClone = submitClone;
window.showCloneResult = showCloneResult;
window.refreshCloneUI = function () {
  renderCloneModels();
};
window.refreshCloneTemplateSelect = refreshCloneTemplateSelect;
window.initClone = function () {
  bindCloneEvents();
  resetCloneDepth();
  renderCloneModels();
  refreshCloneTemplateSelect();
  renderCloneDuration();
  loadVisionUI();
  scheduleCloneQuote(300);
};
