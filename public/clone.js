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
  durationManual: false,
  imageLimit: 2,
  useDepth: true,
  depth: { status: 'idle', submitId: null, nodeId: null, outputFile: null, error: null, timer: null, resolution: null, credits: 0 },
  busy: false,
  activeSid: null,
  uploading: 0,
  briefTimer: null,
  // 提示词编辑状态：手动编辑保存后不会被自动覆盖；参数/素材/模板变化只标记「需重写」，由用户点「重写提示词」统一重生成
  promptManual: false,
  promptEditing: false,
  promptDirty: false,
  promptDirtyKind: '',
  promptDirtyDuringEdit: false,
  promptEditBackup: ''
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

// 一个模型可能有多种可用方式：物体替换(原片复刻) / 首帧图生视频 / 多模态(视频+图) / 多图参考(仅图片)
function cloneModesOf(m) {
  const out = [];
  if (m.recreate && m.recreate.videoRefMax > 0 && m.recreate.imageRefMax > 0) {
    out.push({ uiMode: 'object_swap', cliMode: 'object_swap', group: 'swap' });
  }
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
  const mode = uiMode === 'first_last_frame' || uiMode === 'object_swap' ? uiMode : 'm2v';
  const m = state.models.find(x => x.model === model) || null;
  const ms = m ? (mode === 'object_swap' ? m.recreate : mode === 'first_last_frame' ? m.flf : m.m2v) : null;
  return { model, mode, uiMode, m, ms };
}

// 当前模型/模式可选的分辨率：直接取即梦模型目录（model ls）里的 resolution，
// 与即梦保持一致；vipResolutions 里的档位对非会员标记为需 VIP。
function resolutionOptionsOf(ms) {
  const opts = (ms?.resolution || []).filter(Boolean).map(String);
  if (!opts.length) return [];
  const vipRes = (ms.vipResolutions || []).map(r => String(r).toLowerCase());
  const vip = !!state.account?.isVip;
  const hasFree = opts.some(r => !vipRes.includes(r.toLowerCase()));
  return opts.map(r => {
    const vipOnly = vipRes.includes(r.toLowerCase());
    return {
      value: r,
      vipOnly,
      locked: !vip && vipOnly,
      // 非会员：有可用免费档位时禁用需 VIP 的档位；全部都要 VIP 时仍可选中（报价会给出明确提示）
      disabled: !vip && vipOnly && hasFree
    };
  });
}

function pickCloneResolution(ms, allowed) {
  const pool = (allowed && allowed.length) ? allowed : ((ms?.resolution || []).filter(Boolean).map(String));
  if (!pool.length) return state.config.featureClone?.defaultResolution || '720p';
  const want = state.config.featureClone?.defaultResolution || '720p';
  const wantHit = pool.find(r => r.toLowerCase() === String(want).toLowerCase());
  if (wantHit) return wantHit;
  const low = pool.find(r => r.toLowerCase() === '480p');
  if (low) return low;
  return pool[0];
}

function renderCloneResolutions() {
  const { ms, uiMode } = cloneSpecInfo();
  const field = $c('cloneResolutionField');
  const sel = $c('cloneSelResolution');
  if (!sel) return;
  const opts = resolutionOptionsOf(ms);
  const hide = !opts.length;
  if (field) field.classList.toggle('hidden', hide);
  if (!opts.length) { sel.innerHTML = ''; return; }
  const prev = sel.value;
  const vip = !!state.account?.isVip;
  sel.innerHTML = opts.map(o =>
    `<option value="${esc(o.value)}"${o.disabled ? ' disabled' : ''}>${esc(o.value)}${(!vip && o.vipOnly) ? '（需 VIP）' : ''}</option>`
  ).join('');
  const allowed = opts.filter(o => !o.disabled).map(o => o.value);
  const keep = prev && allowed.find(v => v.toLowerCase() === String(prev).toLowerCase());
  sel.value = keep || pickCloneResolution(ms, allowed);
}

function cloneResolution() {
  const { ms } = cloneSpecInfo();
  const sel = $c('cloneSelResolution');
  const opts = resolutionOptionsOf(ms);
  const allowed = opts.filter(o => !o.disabled).map(o => o.value);
  const cur = sel ? sel.value : '';
  if (cur) {
    const hit = allowed.find(v => v.toLowerCase() === String(cur).toLowerCase());
    if (hit) return hit;
  }
  return pickCloneResolution(ms, allowed);
}

// 分辨率需要 VIP 时：自动切到该模型可用的免费档位并重新报价
function offerLowerResolution(result) {
  const { ms } = cloneSpecInfo();
  if (!ms) return;
  const cur = cloneResolution();
  const vipRes = (ms.vipResolutions || []).map(r => String(r).toLowerCase());
  const free = (ms.resolution || []).filter(r => !vipRes.includes(String(r).toLowerCase()));
  if (!free.length) return;
  const alt = free.find(r => String(r).toLowerCase() !== String(cur).toLowerCase());
  if (!alt) return;
  state.config.featureClone = state.config.featureClone || {};
  state.config.featureClone.defaultResolution = alt;
  const sel = $c('cloneSelResolution');
  if (sel) sel.value = alt;
  toast(`「${cur}」需要 VIP，已自动切换到 ${alt} 并重新报价`, 'error');
  scheduleCloneQuote(150);
  markPromptDirty('param');
}

function capForMode(ms, uiMode) {
  if (!ms) return 0;
  if (uiMode === 'm2v' || uiMode === 'object_swap') {
    return Math.max(0, Math.min(ms.imageRefMax || 0, (ms.refsMax || 50) - 1));
  }
  return Math.max(0, Math.min(ms.imageRefMax || 0, ms.refsMax || ms.imageRefMax || 0));
}

function computeCloneImageLimit() {
  const { uiMode, ms } = cloneSpecInfo();
  if (!ms) return 0;
  return capForMode(ms, uiMode);
}

function cloneDurationRange() {
  const { ms } = cloneSpecInfo();
  return durationRangeOfJs(ms?.duration);
}

function snapCloneDuration(v) {
  const r = cloneDurationRange();
  const raw = Number(v);
  const clamped = Math.min(r.max, Math.max(r.min, Number.isFinite(raw) ? raw : r.min));
  let out = r.min + Math.round((clamped - r.min) / (r.step || 1)) * (r.step || 1);
  if (r.values && r.values.length) {
    out = r.values.reduce((best, cur) => Math.abs(cur - clamped) < Math.abs(best - clamped) ? cur : best, r.values[0]);
  }
  return Math.min(r.max, Math.max(r.min, out));
}

function computeCloneDuration() {
  const raw = clone.videoDuration || Number(state.config.defaults?.duration) || 8;
  return snapCloneDuration(raw);
}

function setManualDuration(v) {
  const r = cloneDurationRange();
  const next = snapCloneDuration(v);
  clone.durationManual = true;
  clone.duration = next;
  clone.durationReason = '';
  const input = $c('cloneDurationInput');
  if (input) input.value = next;
  if ($c('btnDurUp')) $c('btnDurUp').disabled = next >= r.max;
  if ($c('btnDurDown')) $c('btnDurDown').disabled = next <= r.min;
  scheduleCloneQuote(250);
  markPromptDirty('param');
}

function stepCloneDuration(dir) {
  const r = cloneDurationRange();
  const input = $c('cloneDurationInput');
  const cur = Number(input?.value ?? clone.duration);
  let next;
  if (r.values && r.values.length) {
    const vals = r.values;
    let idx = vals.findIndex(v => v >= cur);
    if (idx < 0) idx = vals.length - 1;
    const target = idx + dir;
    if (target < 0 || target >= vals.length) return;
    next = vals[target];
  } else {
    next = snapCloneDuration(cur + dir * (r.step || 1));
    if (next === cur) return;
  }
  setManualDuration(next);
}

/* ---------- 模型选择器（模糊搜索 + 分组下拉） ---------- */
const MODEL_GROUPS = [
  { key: 'swap', label: '物体替换（保留原片背景与动作 · 只换人物主体 · 非会员可用）', short: '物体替换' },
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
      const ms = md.uiMode === 'object_swap' ? m.recreate : md.uiMode === 'first_last_frame' ? m.flf : m.m2v;
      const cap = capForMode(ms, md.uiMode);
      const dur = md.uiMode === 'object_swap' ? '跟随原片' : durTextOf(ms);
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
  const dur = uiMode === 'object_swap' ? '跟随原片' : durTextOf(ms);
  const groupKey = uiMode === 'object_swap' ? 'swap' : uiMode === 'first_last_frame' ? 'flf' : uiMode === 'm2v_image' ? 'imgref' : 'm2v';
  cur.innerHTML =
    '<span class="msel-name">' + esc(m.displayName || model) + '</span>' +
    '<span class="msel-tag">' + esc(MODEL_GROUPS.find(g => g.key === groupKey)?.short || '') + '</span>' +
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

  // 选择优先级：保留原选择（含模式）；否则用配置的默认模型；没有默认模型时再按会员状态兜底
  const opts = [...sel.options].filter(o => o.value);
  let target = prevKey ? opts.find(o => o.dataset.key === prevKey) || null : null;
  if (!target) {
    const def = fc.defaultModel || 'seedance_2.0_mini';
    // 配置里明确指定的默认模型优先（多模态 m2v 优先，其次同模型其他模式）
    target = opts.find(o => o.value === def && o.dataset.mode === 'm2v')
      || opts.find(o => o.value === def)
      || null;
  }
  if (!target) {
    const def = fc.defaultModel || 'seedance_2.0_mini';
    if (vip) {
      target = opts.find(o => o.value === def && o.dataset.mode === 'm2v') || opts.find(o => o.value === def) || opts[0] || null;
    } else {
      // 非会员兜底：m2v 多模态普遍需要 VIP，优先选带免费分辨率档位的模型
      const freeOk = opts.filter(o => {
        const m = state.models.find(x => x.model === o.value);
        const md = m ? (o.dataset.mode === 'first_last_frame' ? m.flf : o.dataset.mode === 'object_swap' ? m.recreate : m.m2v) : null;
        return md && (md.freeResolutions || []).length > 0;
      });
      target = freeOk.find(o => o.value === 'seedance_pro_fast' && o.dataset.mode === 'first_last_frame')
        || freeOk.find(o => o.value === def)
        || freeOk[0]
        || opts.find(o => o.dataset.mode === 'first_last_frame')
        || opts[0] || null;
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
  const isSwap = uiMode === 'object_swap';
  clone.imageLimit = computeCloneImageLimit();
  const used = clone.images.length;
  const overflow = Math.max(0, used - clone.imageLimit);
  const modeLabel = isSwap ? '物体替换（只换人）' : uiMode === 'first_last_frame' ? '首帧图生视频' : uiMode === 'm2v_image' ? '多图参考（仅图片）' : '多模态参考';
  $c('cloneCapacity').textContent = `图片 ${Math.min(used, clone.imageLimit)}/${clone.imageLimit}`;
  const assetHint = $c('cloneAssetHint');
  if (assetHint) {
    assetHint.textContent = uiMode === 'm2v_image'
      ? `参考图片 ${used}/${clone.imageLimit}` + (overflow ? ' · 超出自动截断' : '')
      : `参考视频 ×1 + 图 ${used}/${clone.imageLimit}` + (overflow ? ' · 超出自动截断' : '');
  }
  const depthLabel = $c('cloneDepthUseLabel');
  if (depthLabel) depthLabel.textContent = '用深度参考';
  $c('cloneDepthBar')?.classList.toggle('hidden', isSwap);
  // 勾选与否只决定「提交时用深度视频还是原视频」；深度视频本身始终自动生成并显示在页面上
  if (uiMode === 'm2v' && clone.video?.nodeId
      && !clone.depth.nodeId && clone.depth.status === 'idle') {
    cloneDepthExtract();
  }
  renderCloneDepthStatus();
  $c('cloneSwapNote')?.classList.toggle('hidden', !isSwap);
  $c('cloneRatioField')?.classList.toggle('hidden', isSwap);
  $c('cloneDurationField')?.classList.toggle('hidden', isSwap);
  renderCloneResolutions();

  if (!isSwap) {
    const ratios = (ms.ratio || ['9:16']).filter(r => r !== 'adaptive');
    const selRatio = $c('cloneSelRatio');
    const old = selRatio.value;
    selRatio.innerHTML = ratios.map(r => '<option value="' + esc(r) + '">' + esc(r) + '</option>').join('');
    selRatio.value = ratios.includes(old) ? old : (ratios.includes(state.config.featureClone?.defaultRatio) ? state.config.featureClone.defaultRatio : ratios[0]);
  }

  renderCloneDuration();
  renderCloneImages();
  updateClonePromptLimit();
  scheduleCloneQuote(200);
}

function renderCloneDuration() {
  const { uiMode } = cloneSpecInfo();
  if (uiMode === 'object_swap') {
    clone.duration = clone.videoDuration || null;
    return;
  }
  const r = cloneDurationRange();
  const input = $c('cloneDurationInput');
  if (input) {
    input.min = r.min;
    input.max = r.max;
    input.step = r.step || 1;
  }
  if (clone.durationManual) {
    clone.duration = snapCloneDuration(clone.duration ?? computeCloneDuration());
  } else {
    if (!clone.durationReason || !clone.videoDuration) clone.duration = computeCloneDuration();
    else clone.duration = snapCloneDuration(clone.duration);
  }
  if (input) input.value = clone.duration;
  if ($c('btnDurUp')) $c('btnDurUp').disabled = clone.duration >= r.max;
  if ($c('btnDurDown')) $c('btnDurDown').disabled = clone.duration <= r.min;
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
  if (!has) { strip.innerHTML = ''; refreshRefChips(); return; }
  strip.innerHTML = clone.images.map((im, i) => {
    const a = analysisByUrl[im.localUrl];
    const over = i >= clone.imageLimit;
    const pending = !!im.pending;
    const label = a ? (a.usageLabel || a.type) : im.fileName;
    return `<div class="clone-thumb${over ? ' over-limit' : ''}${pending ? ' uploading' : ''}" draggable="${pending ? 'false' : 'true'}" data-clone-idx="${i}" title="${esc(im.fileName)}${pending ? '（上传中…）' : '（拖拽可调整顺序，悬停可编辑图片）'}">
      <div class="clone-thumb-img">
        <img src="${esc(im.localUrl)}" alt="${esc(im.fileName)}" draggable="false" />
        <span class="clone-thumb-idx">${i + 1}</span>
        ${pending ? '<span class="clone-thumb-loading">上传中</span>' : `<button class="clone-thumb-edit" data-clone-edit="${i}" title="画板编辑（裁剪 / 框选 / 涂抹）" aria-label="编辑图片">✎</button>`}
        <button class="clone-thumb-del" data-clone-del="${i}" title="移除">×</button>
        ${over ? '<span class="clone-thumb-over">超限</span>' : ''}
      </div>
      <div class="clone-thumb-meta">${pending ? '<span class="clone-thumb-name">上传中…</span>' : a ? `<b class="usage-tag">${esc(label)}</b>` : `<span class="clone-thumb-name">${esc(im.fileName)}</span>`}</div>
    </div>`;
  }).join('');
  refreshRefChips();
}

function reorderCloneImage(from, to) {
  const arr = clone.images;
  if (from === to || from < 0 || to < 0 || from >= arr.length || to >= arr.length) return;
  const [moved] = arr.splice(from, 1);
  arr.splice(to, 0, moved);
  // 分析结果按图片地址对齐后重新编号，保证"第 N 张参考图"与新顺序一致
  if (Array.isArray(clone.analysis?.images) && clone.analysis.images.length) {
    const byUrl = new Map(clone.analysis.images.map(im => [im.url, im]));
    const reordered = [];
    arr.forEach((im, i) => {
      const old = byUrl.get(im.localUrl);
      if (old) reordered.push({ ...old, index: i + 1 });
    });
    clone.analysis.images = reordered;
    renderCloneAnalysis(clone.analysis);
  }
  renderCloneImages();
  updateCloneCapacity();
  markPromptDirty('param');
  scheduleCloneQuote(200);
  toast(`已调整参考图顺序：原第 ${from + 1} 张 → 第 ${to + 1} 张`, 'success');
}

/* ---------- 参考图画板编辑（裁剪 / 框选标注 / 涂抹，参照视觉工作台） ---------- */
// 图片被替换后，提示词里引用同一张图的标签（@ 插入的 chip）跟着换成新地址，保持标签与缩略图不丢
function rekeyRefChips(oldUrl, newUrl) {
  if (!oldUrl || !newUrl || oldUrl === newUrl) return;
  document.querySelectorAll('.ref-chip[data-ref="image"]').forEach((chip) => {
    if (chip.dataset.key === oldUrl) chip.dataset.key = newUrl;
  });
  refreshRefChips();
}

function openCloneImageEditor(idx) {
  const im = clone.images[idx];
  if (!im) return;
  if (im.pending) { toast('图片还在上传中，稍后再编辑', 'error'); return; }
  if (typeof window.openDrawingCanvas !== 'function') { toast('画板组件未加载，请刷新页面后重试', 'error'); return; }
  window.openDrawingCanvas({
    imageUrl: im.localUrl,
    title: `编辑参考图 ${idx + 1}`,
    onConfirm: (file) => { replaceCloneImage(idx, file); }
  });
}

async function replaceCloneImage(idx, file) {
  const old = clone.images[idx];
  if (!old || !file) return;
  // 先用本地 blob 占位显示编辑结果，再后台上传到即梦；原识别结果对应旧图，直接作废并提示重写
  const tmp = { pending: true, fileName: file.name || 'edited.png', localUrl: URL.createObjectURL(file), nodeId: null };
  clone.images[idx] = tmp;
  rekeyRefChips(old.localUrl, tmp.localUrl);
  clone.analysis = null;
  clone.visionInfo = null;
  clone.visionError = null;
  const panel = $c('cloneAnalysisPanel');
  if (panel) { panel.classList.add('hidden'); panel.innerHTML = ''; }
  const status = $c('cloneUploadStatus');
  if (status) { status.className = 'upload-status'; status.textContent = `正在保存第 ${idx + 1} 张参考图的编辑结果…`; }
  clone.uploading = (clone.uploading || 0) + 1;
  markPromptDirty('asset');
  renderCloneImages();
  updateCloneCapacity();
  try {
    const r = await cloneUploadAsset('image', file);
    const at = clone.images.indexOf(tmp);
    if (at >= 0) { clone.images[at] = r; rekeyRefChips(tmp.localUrl, r.localUrl); }
    if (status) { status.className = 'upload-status'; status.textContent = `已保存第 ${at >= 0 ? at + 1 : idx + 1} 张参考图的编辑结果`; }
    toast(`第 ${idx + 1} 张参考图已更新`, 'success');
  } catch (e) {
    const at = clone.images.indexOf(tmp);
    if (at >= 0) { clone.images[at] = old; rekeyRefChips(tmp.localUrl, old.localUrl); }
    if (status) { status.className = 'upload-status error'; status.textContent = '保存编辑结果失败：' + e.message; }
    toast('保存编辑结果失败：' + e.message, 'error');
  } finally {
    try { URL.revokeObjectURL(tmp.localUrl); } catch (err) { /* ignore */ }
    clone.uploading = Math.max(0, (clone.uploading || 1) - 1);
    renderCloneImages();
    updateCloneCapacity();
  }
}

/* ---------- 上传 ---------- */
// 用 XHR 上传：能拿到真实进度，且不受默认 25 秒 fetch 超时限制（大视频转存即梦可能较久）
function uploadAssetXhr(fd, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/assets');
    xhr.timeout = 600000;
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && typeof onProgress === 'function') {
        try { onProgress(e.loaded / Math.max(1, e.total)); } catch {}
      }
    };
    xhr.onload = () => {
      let data = null;
      try { data = JSON.parse(xhr.responseText || '{}'); } catch {}
      if (xhr.status >= 200 && xhr.status < 300 && data && data.ok !== false) resolve(data);
      else reject(new Error((data && data.error) || ('上传失败（HTTP ' + xhr.status + '）')));
    };
    xhr.onerror = () => reject(new Error('上传中断，请检查网络后重试'));
    xhr.ontimeout = () => reject(new Error('上传超时，请重试'));
    xhr.onabort = () => reject(new Error('上传已取消'));
    xhr.send(fd);
  });
}

async function cloneUploadAsset(kind, file, opts = {}) {
  const fd = new FormData();
  fd.append('file', file);
  fd.append('type', kind);
  if (state.projectId) fd.append('projectId', state.projectId);
  const r = await uploadAssetXhr(fd, opts.onProgress);
  state.projectId = r.projectId;
  if ($('canvasId')) { $('canvasId').textContent = (state.canvas && state.canvas.name) || state.projectId; $('canvasId').title = state.projectId || ''; }
  if (window.refreshCloneCanvasBar) window.refreshCloneCanvasBar();
  return r;
}

// 参考视频：先本地秒显示预览，再后台上传到即梦，进度实时显示在卡片上
async function cloneUploadVideo(file) {
  const status = $c('cloneUploadStatus');
  const box = $c('cloneBoxVideo');
  const blobUrl = URL.createObjectURL(file);
  const hadVideo = !!clone.video;
  box.classList.add('filled');
  box.querySelector('.upload-placeholder').classList.add('hidden');
  box.querySelector('.upload-preview').classList.remove('hidden');
  $c('clonePreviewVideo').poster = '';
  $c('clonePreviewVideo').src = blobUrl;
  $c('cloneMetaVideo').textContent = file.name + ' · 上传中 0%';
  status.className = 'upload-status';
  status.textContent = `正在上传 ${file.name} …`;
  try {
    const r = await cloneUploadAsset('video', file, {
      onProgress: (p) => {
        const pct = Math.min(100, Math.round(p * 100));
        $c('cloneMetaVideo').textContent = `${file.name} · 上传中 ${pct}%`;
        status.textContent = `正在上传 ${file.name} … ${pct}%`;
      }
    });
    clone.video = r;
    clone.videoDuration = null;
    clone.durationReason = '';
    clone.durationManual = false;
    // 换参考视频后旧深度视频与旧的手动时长失效，重新按新视频自动识别
    resetCloneDepth();
    markPromptDirty('asset');
    $c('clonePreviewVideo').src = r.localUrl;
    $c('cloneMetaVideo').textContent = r.fileName;
    $c('btnCloneDepth').disabled = false;
    const probe = document.createElement('video');
    probe.preload = 'metadata';
    probe.onloadedmetadata = () => {
      clone.videoDuration = probe.duration;
      clone.durationReason = '';
      clone.durationManual = false;
      renderCloneDuration();
      updateCloneCapacity();
    };
    probe.src = r.localUrl;
    // 深度视频在上传完成后自动提取，结果直接显示在页面上；
    // 「开始生成」只负责提交任务，不再在提交时等待深度捕捉
    renderCloneDepthStatus();
    updateCloneCapacity();
    // 上传完成即自动生成深度视频并显示，不再依赖是否勾选「用深度参考」
    if (cloneSpecInfo().uiMode === 'm2v' && clone.video?.nodeId) {
      cloneDepthExtract();
    }
    status.textContent = `上传成功：${file.name}`;
    return r;
  } catch (e) {
    // 没替换成功就恢复原状态，避免界面显示了一个其实没上传成功的视频
    if (!hadVideo && !clone.video) {
      box.classList.remove('filled');
      box.querySelector('.upload-placeholder').classList.remove('hidden');
      box.querySelector('.upload-preview').classList.add('hidden');
      $c('clonePreviewVideo').removeAttribute('src');
      $c('cloneMetaVideo').textContent = '';
    }
    status.className = 'upload-status error';
    status.textContent = '上传失败：' + e.message;
    toast('上传失败：' + e.message, 'error');
    return null;
  } finally {
    try { URL.revokeObjectURL(blobUrl); } catch {}
  }
}

async function cloneUploadImages(files) {
  const list = Array.from(files || []).filter(f => f && (String(f.type || '').startsWith('image/') || /\.(png|jpe?g|webp|bmp|gif)$/i.test(f.name || '')));
  if (!list.length) return;
  const status = $c('cloneUploadStatus');
  const readyCount = clone.images.filter(x => !x.pending).length;
  const remain = Math.max(0, clone.imageLimit - readyCount);
  if (remain <= 0) { toast(`当前模型最多 ${clone.imageLimit} 张参考图片`, 'error'); return; }
  const accepted = list.slice(0, remain);
  if (list.length > remain) toast(`超出上限，仅添加前 ${remain} 张`, 'error');

  // 先放本地占位缩略图（用 blob 地址），不用等即梦转存完成就能看到、能排版
  const slots = accepted.map((f) => {
    const tmp = { pending: true, fileName: f.name, localUrl: URL.createObjectURL(f), nodeId: null };
    clone.images.push(tmp);
    return tmp;
  });
  clone.analysis = null;
  clone.visionInfo = null;
  clone.visionError = null;
  $c('cloneAnalysisPanel').classList.add('hidden');
  $c('cloneAnalysisPanel').innerHTML = '';
  clone.uploading = (clone.uploading || 0) + accepted.length;
  markPromptDirty('asset');
  renderCloneImages();
  updateCloneCapacity();

  let ok = 0;
  const total = accepted.length;
  status.className = 'upload-status';
  status.textContent = total > 1 ? `正在上传 ${total} 张参考图片…` : `正在上传 ${accepted[0].name} …`;
  for (let i = 0; i < accepted.length; i++) {
    const f = accepted[i];
    const slot = slots[i];
    try {
      status.textContent = `正在上传参考图片 ${i + 1}/${total}：${f.name}`;
      const r = await cloneUploadAsset('image', f);
      const at = clone.images.indexOf(slot);
      if (at >= 0) clone.images[at] = r; // 上传期间被删除则丢弃结果
      ok++;
    } catch (e) {
      const at = clone.images.indexOf(slot);
      if (at >= 0) clone.images.splice(at, 1);
      status.className = 'upload-status error';
      status.textContent = `上传失败：${f.name}（${e.message}）`;
      toast('上传失败：' + e.message, 'error');
    } finally {
      try { URL.revokeObjectURL(slot.localUrl); } catch {}
      clone.uploading = Math.max(0, (clone.uploading || 1) - 1);
      renderCloneImages();
      if (clone.uploading === 0) updateCloneCapacity(); // 全部传完再统一报价一次
    }
  }
  if (ok) {
    status.className = 'upload-status';
    status.textContent = `已上传 ${ok} 张参考图片，当前共 ${clone.images.filter(x => !x.pending).length} 张（上限 ${clone.imageLimit} 张）`;
    toast(`已添加 ${ok} 张参考图片`, 'success');
  }
}

/* ---------- 深度/白膜视频提取（直接调用即梦 CLI 的「深度捕捉」node depth-capture，非本地生成） ---------- */
let cloneDepthSeq = 0; // 切换视频后让旧的提取结果失效

function setDepthPlayVisible(show) {
  const b = $c('btnCloneDepthPlay');
  if (b) b.classList.toggle('hidden', !show);
}

function resetCloneDepth() {
  if (clone.depth.timer) { clearInterval(clone.depth.timer); clone.depth.timer = null; }
  cloneDepthSeq++;
  clone.depth = { status: 'idle', submitId: null, nodeId: null, outputFile: null, error: null, timer: null, resolution: null, credits: 0 };
  $c('cloneDepthPanel').classList.add('hidden');
  $c('cloneDepthVideo').pause?.();
  $c('cloneDepthVideo').removeAttribute('src');
  $c('cloneDepthVideo').classList.remove('hidden');
  setDepthPlayVisible(false);
  $c('cloneDepthMeta').textContent = '';
  const btn = $c('btnCloneDepth');
  btn.disabled = !clone.video?.nodeId;
  btn.textContent = clone.video?.nodeId ? '重新提取深度' : '提取深度视频';
  renderCloneDepthStatus();
}

function cloneUseDepth() {
  return !!$c('chkCloneUseDepth').checked && !!clone.depth.nodeId;
}

function cloneVideoRef() {
  if (!clone.video?.nodeId) return null;
  if (cloneUseDepth() && clone.depth.nodeId) return 'node:' + clone.depth.nodeId;
  return 'node:' + clone.video.nodeId;
}

function cloneSubmitIdleLabel() {
  const r = window.quoteState?.clone?.result;
  const c = r && r.ok && r.credits != null ? r.credits : null;
  if (r && r.preflightBlocked) return '原片不符合复刻要求';
  return c != null ? `开始生成 · 预计 ${c} 积分` : '开始生成';
}

// 深度视频生成中 / 任务已提交生成中时禁用「开始生成」，避免不确定是否已经提交、重复提交
function syncCloneSubmitState() {
  const btn = $c('btnCloneSubmit');
  const lbl = $c('cloneSubmitLabel');
  if (!btn || !lbl || clone.busy) return;
  if (clone.activeSid) {
    btn.disabled = true;
    lbl.textContent = '已提交 · 生成中…';
    btn.title = '当前任务正在生成，完成后可再次提交';
    return;
  }
  const uiMode = cloneSpecInfo().uiMode;
  const checked = !!$c('chkCloneUseDepth')?.checked;
  const waiting = uiMode === 'm2v' && checked && (clone.depth.status === 'running'
    || (!!clone.video?.nodeId && !clone.depth.nodeId && clone.depth.status !== 'error'));
  if (waiting) {
    btn.disabled = true;
    lbl.textContent = clone.depth.status === 'running' ? '深度视频生成中…' : '等待生成深度视频…';
    btn.title = '深度视频生成完成后会自动显示，出现后再点开始生成（不会自动提交）';
  } else {
    btn.disabled = false;
    if (!lbl.textContent.trim() || /深度视频生成中|等待生成深度视频|已提交 · 生成中/.test(lbl.textContent)) lbl.textContent = cloneSubmitIdleLabel();
    btn.removeAttribute('title');
  }
}

window.clearCloneActiveSubmit = function () {
  clone.activeSid = null;
  syncCloneSubmitState();
  if (typeof updateCostUI === 'function') updateCostUI('clone');
};

/** 明确展示本次提交会传入哪个视频：深度视频（即梦深度捕捉产物）还是原视频 */
function renderCloneDepthStatus() {
  const st = $c('cloneDepthStatus');
  if (!st) return;
  if (clone.depth.status === 'running') {
    st.className = 'clone-depth-status running';
    st.textContent = '正在用即梦深度捕捉提取深度视频（约 30–90 秒），完成后会直接显示在下方，无需再点提取…';
    syncCloneSubmitState();
    return;
  }
  const checked = !!$c('chkCloneUseDepth')?.checked;
  if (cloneUseDepth()) {
    st.className = 'clone-depth-status done';
    st.textContent = '深度视频已生成（见下方预览）· 点「开始生成」直接提交：深度视频 + 参考图 + 提示词';
  } else if (!checked) {
    st.className = 'clone-depth-status';
    st.textContent = clone.depth.nodeId
      ? '未勾选 · 提交时传入原视频（深度视频已生成，见下方预览）'
      : '未勾选 · 提交时传入原视频（深度视频仍会自动生成并显示）';
  } else if (!clone.video?.nodeId) {
    st.className = 'clone-depth-status';
    st.textContent = '上传参考视频后会自动生成深度视频';
  } else if (clone.depth.status === 'error') {
    st.className = 'clone-depth-status error';
    st.textContent = '深度捕捉失败 · 提交时会传原视频，可点左侧重新提取';
  } else {
    st.className = 'clone-depth-status';
    st.textContent = '准备生成深度视频…';
  }
  syncCloneSubmitState();
}

async function cloneDepthExtract() {
  if (!clone.video?.nodeId) { toast('请先上传参考视频', 'error'); return false; }
  if (clone.depth.status === 'running') return false;
  const forNode = clone.video.nodeId;
  const seq = ++cloneDepthSeq;
  const btn = $c('btnCloneDepth');
  const st = $c('cloneDepthStatus');
  const panel = $c('cloneDepthPanel');
  const vid = $c('cloneDepthVideo');
  const meta = $c('cloneDepthMeta');
  btn.disabled = true;
  btn.textContent = '深度捕捉中…';
  clone.depth.status = 'running';
  clone.depth.error = null;
  clone.depth.nodeId = null;
  clone.depth.outputFile = null;
  // 立即在页面上显示「生成中」占位，生成完成后替换为深度视频预览
  if (panel) panel.classList.remove('hidden');
  if (vid) { vid.pause?.(); vid.removeAttribute('src'); vid.classList.add('hidden'); }
  setDepthPlayVisible(false);
  if (meta) meta.innerHTML = '<span class="depth-spin"></span><span>深度视频生成中，完成后自动显示…</span>';
  renderCloneDepthStatus();
  try {
    // 即梦深度捕捉最长等待 3 分钟，前端超时必须大于它，否则会被 25 秒默认超时掐断
    const r = await post('/api/clone/depth', {
      nodeId: forNode,
      projectId: state.projectId,
      resolution: state.config.featureClone?.depthResolution || '480p',
      accountName: state.account?.displayName || null
    }, { timeoutMs: 220000 });
    if (seq !== cloneDepthSeq || clone.video?.nodeId !== forNode) return false; // 已换视频，丢弃旧结果
    if (!r.ok) throw new Error(r.error || '深度提取失败');
    clone.depth.status = 'done';
    clone.depth.submitId = r.submitId || null;
    clone.depth.nodeId = r.depthNodeId || null;
    clone.depth.outputFile = r.outputFile || null;
    clone.depth.credits = r.credits || 0;
    clone.depth.resolution = state.config.featureClone?.depthResolution || '480p';
    btn.disabled = false;
    btn.textContent = '重新提取深度';
    if (r.outputFile) {
      panel.classList.remove('hidden');
      vid.classList.remove('hidden');
      vid.src = r.outputFile;
      setDepthPlayVisible(true);
      meta.textContent = `${clone.depth.resolution} · 深度参考 · 生成完成`;
    } else {
      panel.classList.remove('hidden');
      meta.textContent = '深度视频已生成（未返回预览地址）';
    }
    renderCloneDepthStatus();
    toast('深度视频已生成，可直接点「开始生成」提交', 'success');
    // 深度视频就绪后只标记提示词需要重写，不自动覆盖用户正在编辑 / 已手动保存的内容
    if (clone.analysis) markPromptDirty('param');
    scheduleCloneQuote(200);
    return true;
  } catch (e) {
    if (seq !== cloneDepthSeq || clone.video?.nodeId !== forNode) return false;
    clone.depth.status = 'error';
    clone.depth.error = e.message;
    btn.disabled = false;
    btn.textContent = '重新提取深度';
    panel.classList.add('hidden');
    vid.classList.remove('hidden');
    setDepthPlayVisible(false);
    meta.textContent = '';
    st.className = 'clone-depth-status error';
    st.textContent = '深度捕捉失败：' + e.message + ' · 提交会传原视频';
    toast('深度捕捉失败：' + e.message, 'error');
    syncCloneSubmitState();
    return false;
  }
}

/* ---------- 素材分析（豆包看图 + 本地规则） ---------- */
function renderCloneAnalysis(data) {
  const panel = $c('cloneAnalysisPanel');
  if (!panel) return;
  const s = data.summary || {};
  const usageEntries = Object.entries(s.usageDistribution || {});
  const usageLabels = s.usageLabels || {};
  const fromDoubao = !!clone.visionInfo?.used;
  const chips = usageEntries.map(([k, v]) => `<span class="type-chip usage">${esc(usageLabels[k] || k)} ×${v}</span>`).join('');
  const chipsText = usageEntries.map(([k, n]) => `${esc(usageLabels[k] || k)}×${n}`).join(' · ');
  const v = data.video || {};
  const shots = Array.isArray(v.shots) ? v.shots : [];
  const shotHtml = shots.length
    ? `<div class="story-board"><div class="story-board-title">参考视频分镜${v.summary ? ' · ' + esc(v.summary) : ''}</div>
        <ol class="shot-list">${shots.map(sh => `<li><span class="shot-time">${sc_sec(sh.start)}-${sc_sec(sh.end)}s</span><span class="shot-body">${esc(sh.action || '')}${sh.camera ? `<em>镜头：${esc(sh.camera)}</em>` : ''}${sh.transition && sh.transition !== '无' ? `<em>转场：${esc(sh.transition)}</em>` : ''}</span></li>`).join('')}</ol>
        ${v.pace ? `<div class="analysis-line">节奏：${esc(v.pace)}</div>` : ''}</div>`
    : '';
  const byUrl = {};
  for (const im of (data.images || [])) if (im.url) byUrl[im.url] = im;
  const summaryText = `已识别 ${s.validCount ?? clone.images.length} 张参考图${chipsText ? ' · ' + chipsText : ''}${shots.length ? ` · ${shots.length} 段分镜` : ''}`;
  const srcText = fromDoubao ? `豆包视觉 · ${esc(clone.visionInfo?.model || '')}` : '豆包结果未生效';

  panel.classList.remove('open');
  panel.innerHTML = `
    <button class="analysis-toggle" type="button" id="btnAnalysisToggle" aria-expanded="false">
      <span class="at-icon">✦</span>
      <span class="at-main">素材识别<span class="at-sub">${summaryText}</span></span>
      <span class="src-badge ${fromDoubao ? 'ai' : ''}">${srcText}</span>
      <span class="at-arrow">▾</span>
    </button>
    <div class="analysis-detail">
      <div class="analysis-brief">
        <span class="analysis-title">角色分工</span>
        <span class="analysis-line" style="margin:0">${esc(s.planDesc || '-')}</span>
        ${chips}
      </div>
      ${s.tone ? `<div class="analysis-line">整体色调：${esc(s.tone)}</div>` : ''}
      ${data.visionError ? `<div class="analysis-line warn">豆包未生效：${esc(data.visionError)}</div>` : ''}
      ${(s.groups || []).length > 1 ? `<div class="analysis-line">同系列分组：${(s.groups || []).map(g => `第${g.index}组（${g.count}张）`).join('；')}</div>` : ''}
      ${(v.duration || v.summary) ? `<div class="analysis-line"><b>参考视频</b>：${v.duration ? `约 ${Number(v.duration).toFixed(1)} 秒` : ''}${v.scene ? ` · 场景：${esc(v.scene)}` : ''}${clone.visionInfo?.frameCount ? ` · 已抽 ${clone.visionInfo.frameCount} 帧交豆包识别` : ''}</div>` : ''}
      <div class="analysis-img-grid">
        ${clone.images.map((im, i) => {
          const a = byUrl[im.localUrl];
          const desc = a ? [a.visionSubject && `主体：${a.visionSubject}`, a.outfit && `服装：${a.outfit}`, a.scene && `场景：${a.scene}`].filter(Boolean).join(' · ') : '未识别';
          const label = a ? (a.usageLabel || a.type) : '未识别';
          return `<div class="analysis-img-card">
            <img src="${esc(im.localUrl)}" alt="" />
            <div class="analysis-img-meta">
              <div class="analysis-img-name">${i + 1}. ${esc(im.fileName)} <span class="usage-tag">${esc(label)}</span></div>
              <div class="analysis-img-sub" title="${esc(desc)}">${esc(desc)}</div>
            </div>
          </div>`;
        }).join('')}
      </div>
      ${shotHtml}
    </div>`;
  $c('btnAnalysisToggle')?.addEventListener('click', () => {
    const open = panel.classList.toggle('open');
    $c('btnAnalysisToggle')?.setAttribute('aria-expanded', String(open));
  });
  panel.classList.remove('hidden');
}

function sc_sec(n) {
  const x = Number(n);
  return Number.isFinite(x) ? (Math.round(x * 10) / 10).toString() : '0';
}

async function cloneAnalyzeAndPrompt() {
  if (clone.busy) return;
  if (clone.uploading > 0 || clone.images.some(x => x.pending)) return toast('图片还在上传中，请稍候再生成提示词', 'error');
  if (!clone.video?.nodeId) return toast('请先上传参考视频', 'error');
  if (!clone.images.length) return toast('请至少上传一张参考图片（替换的人物与穿搭）', 'error');
  if (clone.promptEditing) return toast('提示词正在编辑中，请先「保存」或「取消」', 'error');
  // 已有豆包分析结果时，「生成提示词」只按最新参数重写提示词，不重复调用视觉识别
  if (clone.analysis && clone.analysis.visionMeta?.provider === 'doubao') {
    return regenerateClonePrompt({ confirmManual: true });
  }

  const warnEl = $c('analyzeWarn');
  if (warnEl) { warnEl.textContent = ''; warnEl.classList.add('hidden'); }

  // 必须确认豆包视觉已就绪：拒绝用本地像素粗判冒充看图分析
  let visionOk = false;
  try { visionOk = !!(await api('/api/vision')).ready; } catch (e) { visionOk = false; }
  if (!visionOk) {
    const msg = '请先填写豆包 API Key，保存并测试连接';
    if (warnEl) { warnEl.textContent = msg; warnEl.classList.remove('hidden'); }
    $c('visionNeedKeyBar')?.classList.remove('hidden');
    setVisionState(false, '未配置 · 点此设置');
    jumpToVisionSettings();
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
      st.textContent = '豆包正在阅读参考图片与参考视频抽帧（约 20–60 秒，多图会更久，请勿关闭页面）…';
    }
    const { uiMode } = cloneSpecInfo();
    // 豆包多图识别最长可能需要几分钟，前端超时必须覆盖服务端最坏耗时（抽帧 60s + 识别 150s + 补漏），
    // 否则页面 25 秒就报「请求超时」，而服务端其实还在识别
    const r = await post('/api/clone/analyze', {
      model, mode,
      passVideo: uiMode === 'm2v',
      videoDuration: clone.videoDuration,
      video: { url: clone.video.localUrl, name: clone.video.fileName },
      images: clone.images.map(x => ({ url: x.localUrl, name: x.fileName })),
      brief: editorText($c('cloneBrief')).trim(),
      projectId: state.projectId,
      frameCount: 6
    }, { timeoutMs: 480000 });
    if (!r.ok) throw new Error(r.error || '素材分析失败');
    clone.analysis = r.analysis;
    clone.visionInfo = r.vision || null;
    clone.visionError = r.visionError || null;
    if (!clone.durationManual) {
      clone.duration = r.duration;
      clone.durationReason = r.durationReason;
    }
    clone.imageLimit = r.imageLimit;
    renderCloneDuration();
    renderCloneAnalysis(r.analysis);
    renderCloneImages();
    updateCloneCapacity();
    await cloneGeneratePrompt();
    const s = r.analysis.summary || {};
    toast(`分析完成：豆包已识别 ${s.validCount ?? 0} 张参考图与视频分镜${clone.durationManual ? '' : `，自动时长 ${r.duration} 秒`}`, 'success');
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
    brief: editorText($c('cloneBrief')).trim(),
    ratio: $c('cloneSelRatio').value,
    resolution: cloneResolution(),
    duration: uiMode === 'object_swap' ? (clone.videoDuration || null) : (clone.duration || computeCloneDuration()),
    model, mode,
    imageOnly: uiMode === 'm2v_image',
    useDepth: uiMode === 'm2v' && cloneUseDepth(),
    templateId: $c('cloneSelTemplate')?.value || ''
  }, { timeoutMs: 300000 });
  if (!r.ok) throw new Error(r.error || '提示词生成失败');
  editorSetText($c('clonePrompt'), r.prompt || '');
  // 重写生成后清除「手动编辑 / 待重写」状态
  clone.promptManual = false;
  clone.promptDirty = false;
  clone.promptDirtyKind = '';
  clone.promptDirtyDuringEdit = false;
  clone.promptEditBackup = '';
  clone.promptEditing = false;
  applyPromptEditUI(false);
  const tplLabel = r.template?.name || '';
  const aiTag = r.ai?.used ? ` · AI 思考：${r.ai.model || '已启用'}` : (r.ai?.enabled && r.ai?.error ? ' · 本地生成（AI 失败已回退）' : '');
  if ((tplLabel || aiTag) && $c('clonePromptTemplate')) $c('clonePromptTemplate').textContent = (tplLabel ? `模板：${tplLabel}` : '') + aiTag;
  updateClonePromptLimit();
  scheduleCloneQuote(250);
  return r;
}

/* ---------- 提示词：手动编辑 / 保存 / 重写 ---------- */
function applyPromptEditUI(editing) {
  const el = $c('clonePrompt');
  if (!el) return;
  const editBtn = $c('btnCloneEditPrompt');
  const saveBtn = $c('btnCloneSavePrompt');
  const cancelBtn = $c('btnCloneCancelPrompt');
  const regenBtn = $c('btnCloneRegen');
  const tplSel = $c('cloneSelTemplate');
  el.contentEditable = editing ? 'true' : 'false';
  el.classList.toggle('editing', editing);
  el.classList.toggle('readonly', !editing);
  editBtn?.classList.toggle('hidden', editing);
  saveBtn?.classList.toggle('hidden', !editing);
  cancelBtn?.classList.toggle('hidden', !editing);
  if (regenBtn) regenBtn.disabled = editing;
  if (tplSel) tplSel.disabled = editing;
}

function updateClonePromptState() {
  const badge = $c('clonePromptState');
  const regenBtn = $c('btnCloneRegen');
  if (!badge) return;
  badge.className = 'prompt-state';
  let text = '';
  if (clone.promptEditing) {
    text = '编辑中…';
    badge.classList.add('editing');
  } else if (clone.promptDirty) {
    text = clone.promptDirtyKind === 'asset'
      ? '素材已变化，点击「重写提示词」重新分析并生成'
      : '参数或模板已变化，点击「重写提示词」更新';
    badge.classList.add('dirty');
  } else if (clone.promptManual) {
    text = '已手动编辑';
    badge.classList.add('manual');
  }
  badge.textContent = text;
  badge.classList.toggle('hidden', !text);
  if (regenBtn) regenBtn.classList.toggle('needs-regen', !!clone.promptDirty && !clone.promptEditing);
}

// 参数 / 模板 / 素材变化只标记提示词需要重写，不自动覆盖（避免改到一半被冲掉、也避免手动编辑丢失）
function markPromptDirty(kind = 'param') {
  const el = $c('clonePrompt');
  if (!el || !editorText(el).trim()) { updateClonePromptState(); return; }
  clone.promptDirty = true;
  clone.promptDirtyKind = kind === 'asset' ? 'asset' : 'param';
  if (clone.promptEditing) clone.promptDirtyDuringEdit = true;
  updateClonePromptState();
}

function startClonePromptEdit() {
  const el = $c('clonePrompt');
  if (!el || clone.promptEditing) return;
  if (clone.busy) return toast('正在处理中，请稍候再编辑', 'error');
  clone.promptEditing = true;
  clone.promptEditBackup = editorText(el);
  applyPromptEditUI(true);
  updateClonePromptState();
  el.focus();
  // 光标移到末尾
  const sel = window.getSelection();
  const r = document.createRange();
  r.selectNodeContents(el);
  r.collapse(false);
  if (sel) { sel.removeAllRanges(); sel.addRange(r); }
  updateClonePromptLimit();
}

function cancelClonePromptEdit() {
  const el = $c('clonePrompt');
  if (!el || !clone.promptEditing) return;
  editorSetText(el, clone.promptEditBackup || '');
  clone.promptEditing = false;
  clone.promptEditBackup = '';
  clone.promptDirtyDuringEdit = false;
  applyPromptEditUI(false);
  updateClonePromptLimit();
  toast('已取消编辑，恢复原提示词');
}

function saveClonePromptEdit() {
  const el = $c('clonePrompt');
  if (!el || !clone.promptEditing) return;
  const txt = editorText(el).trim();
  if (!txt) return toast('提示词不能为空，请填写内容或点「取消」', 'error');
  editorSetText(el, txt);
  clone.promptManual = true;
  // 编辑期间如果参数/模板/素材变过，保存后仍提示需要重写，避免把旧参数版本当成已同步
  clone.promptDirty = !!clone.promptDirtyDuringEdit;
  clone.promptDirtyDuringEdit = false;
  clone.promptEditing = false;
  clone.promptEditBackup = '';
  applyPromptEditUI(false);
  updateClonePromptLimit();
  toast('提示词已保存', 'success');
}

async function regenerateClonePrompt({ confirmManual = true } = {}) {
  if (clone.promptEditing) return toast('提示词正在编辑中，请先「保存」或「取消」', 'error');
  if (clone.busy) return toast('正在处理中，请稍候再重写', 'error');
  if (!clone.video?.nodeId) return toast('请先上传参考视频', 'error');
  if (!clone.images.some(x => !x.pending && x.nodeId)) return toast('请至少上传一张参考图片', 'error');
  if (clone.uploading > 0) return toast('图片还在上传中，请稍候再重写', 'error');
  const hasPrompt = !!editorText($c('clonePrompt')).trim();
  if (confirmManual && hasPrompt && clone.promptManual) {
    const ok = await wbConfirm({
      title: '重写提示词？',
      body: '当前提示词已手动编辑保存，重写会按最新模板、参数与素材重新生成并覆盖当前内容。',
      okText: '重写',
      danger: true
    });
    if (!ok) return;
  }
  if (clone.analysis && clone.analysis.visionMeta?.provider === 'doubao') {
    await cloneGeneratePrompt();
    toast('已按最新模板、参数与素材重写提示词', 'success');
  } else {
    // 素材变化后分析已失效：重写时自动重新做豆包分析再生成提示词
    await cloneAnalyzeAndPrompt();
  }
}

function autoSizeClonePrompt() {
  const el = $c('clonePrompt');
  if (!el) return;
  el.style.height = 'auto';
  el.style.height = Math.min(360, Math.max(150, el.scrollHeight)) + 'px';
}

function updateClonePromptLimit() {
  const len = editorText($c('clonePrompt')).length;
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
  autoSizeClonePrompt();
  updateClonePromptState();
}

/* ---------- 实时积分报价 ---------- */
function cloneQuotePayload() {
  const { model, mode, uiMode, ms } = cloneSpecInfo();
  if (!model || !ms) return null;
  const images = clone.images.slice(0, clone.imageLimit).map(x => 'node:' + x.nodeId).filter(Boolean);
  if (!clone.video?.nodeId || !images.length) return null;
  const duration = clone.duration || computeCloneDuration();
  const ratio = $c('cloneSelRatio').value;
  const base = { model, mode, ratio, resolution: cloneResolution(), duration, durationManual: clone.durationManual, projectId: state.projectId, prompt: '爆款视频复刻' };
  if (uiMode === 'object_swap') return { ...base, mode: 'object_swap', imageRefs: images, videoRef: null, sourceNodeId: clone.video.nodeId, autoDuration: true, videoDuration: clone.videoDuration };
  if (uiMode === 'first_last_frame') return { ...base, mode: 'first_last_frame', imageRefs: images, videoRef: null, autoDuration: false };
  if (uiMode === 'm2v_image') return { ...base, mode: 'm2v', imageRefs: images, videoRef: null, autoDuration: !clone.durationManual, videoDuration: clone.durationManual ? null : clone.videoDuration };
  return { ...base, mode: 'm2v', imageRefs: images, videoRef: cloneVideoRef(), autoDuration: !clone.durationManual, videoDuration: clone.durationManual ? null : clone.videoDuration };
}

function scheduleCloneQuote(delay = 400) {
  if (typeof scheduleQuote !== 'function') return;
  // 上传还没结束时不重复报价：每次上传完成都重报会连续占满 CLI，等全部传完统一报一次
  if (clone.uploading > 0) return;
  scheduleQuote('clone', cloneQuotePayload, delay);
}

function currentCloneCreditCeiling() {
  const r = window.quoteState?.clone?.result;
  return r && r.ok && r.credits != null ? r.credits : null;
}

/* ---------- 提交 ---------- */
async function submitClone(creditCeiling = null, submitId = null) {
  if (clone.busy) return;
  if (clone.promptEditing) return toast('提示词正在编辑中，请先点「保存」或「取消」后再开始生成', 'error');
  if (clone.uploading > 0 || clone.images.some(x => x.pending)) return toast('图片还在上传中，请稍候再提交', 'error');
  if (!clone.video?.nodeId) return toast('请先上传参考视频', 'error');
  if (!clone.images.length) return toast('请至少上传一张参考图片', 'error');
  if (!$c('cloneSelRatio').value) return toast('请填写视频比例', 'error');
  const prompt = editorText($c('clonePrompt')).trim();
  if (!prompt) return toast('请先分析素材生成提示词（可再手动修改）', 'error');

  const { model, mode, uiMode } = cloneSpecInfo();
  const preQuote = window.quoteState?.clone?.result;
  if (uiMode === 'object_swap' && preQuote?.preflightBlocked) {
    return toast(preQuote.error || '原片未通过即梦复刻预检，请更换原片', 'error');
  }
  // 深度视频在上传视频后就会自动生成并显示在页面上；
  // 点击「开始生成」只做提交，不再在这里等待深度捕捉（未就绪时明确拦截，不提交、也不消耗）
  if (uiMode === 'm2v' && $c('chkCloneUseDepth').checked) {
    if (clone.depth.status === 'running') {
      return toast('深度视频还在生成中，页面下方会出现结果，完成后再点「开始生成」（本次未提交）', 'error');
    }
    if (!clone.depth.nodeId && clone.depth.status !== 'error') {
      cloneDepthExtract();
      return toast('已开始生成深度视频，完成后会自动显示，请再点「开始生成」（本次未提交）', 'error');
    }
  }
  const payload = {
    feature: 'clone',
    mode,
    model,
    prompt,
    ratio: $c('cloneSelRatio').value,
    resolution: cloneResolution(),
    duration: clone.duration || computeCloneDuration(),
    durationManual: clone.durationManual,
    autoDuration: !clone.durationManual,
    videoDuration: clone.durationManual ? null : clone.videoDuration,
    imageRefs: clone.images.slice(0, clone.imageLimit).map(x => 'node:' + x.nodeId).filter(Boolean),
    videoRef: uiMode === 'object_swap' ? null : (uiMode === 'm2v' ? cloneVideoRef() : null),
    sourceNodeId: uiMode === 'object_swap' ? clone.video.nodeId : null,
    brief: editorText($c('cloneBrief')).trim(),
    assets: {
      video: clone.video ? { nodeId: clone.video.nodeId, fileName: clone.video.fileName } : null,
      images: clone.images.map(x => ({ nodeId: x.nodeId, fileName: x.fileName }))
    },
    analysisSummary: clone.analysis?.summary || null,
    useDepth: uiMode === 'm2v' && cloneUseDepth(),
    depthNodeId: cloneUseDepth() ? clone.depth.nodeId : null,
    depthCredits: cloneUseDepth() ? (clone.depth.credits || 0) : 0,
    projectId: state.projectId,
    creditCeiling: creditCeiling != null && creditCeiling !== '' ? Number(creditCeiling) : null,
    accountName: state.account?.displayName || null,
    submitId: submitId || null
  };

  const btn = $c('btnCloneSubmit');
  const lbl = $c('cloneSubmitLabel');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 185000);
  clone.busy = true;
  btn.disabled = true;
  if (lbl) lbl.textContent = '提交中…（不会重复提交）'; else btn.textContent = '提交中…';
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
    clone.activeSid = r.job.submitId || r.job.id || 'active';
    startPolling(r.job.submitId);
    toast('复刻任务已提交，等待生成', 'success');
    loadJobs();
    loadAccount();
  } catch (e) {
    const msg = e.message || '提交失败';
    if (/VIP|会员|permission denied/i.test(msg)) {
      toast('当前账号未开通该模型所需的 VIP 权限，请在模型下拉选择标注「非会员可用」的模型', 'error');
    } else {
      toast('提交失败：' + msg, 'error');
    }
  } finally {
    clearTimeout(timer);
    clone.busy = false;
    btn.disabled = false;
    if (lbl) lbl.textContent = cloneSubmitIdleLabel();
    syncCloneSubmitState();
    if (typeof updateCostUI === 'function') updateCostUI('clone');
  }
}

/* ---------- 生成中进度：外圈进度线 + 百分比徽标（参照即梦画布） ---------- */
let genProgressTimer = null;
let genProgressJobId = null;
let genProgressStartedAt = 0;
let genProgressPct = 0;
let genProgressJob = null;
let genProgressRealPct = false;
let genProgressStage = '';

function clearGenProgress() {
  if (genProgressTimer) { clearInterval(genProgressTimer); genProgressTimer = null; }
  genProgressJobId = null;
  genProgressJob = null;
  genProgressRealPct = false;
}

// 即梦 CLI 不返回真实百分比，这里按「模型/分辨率/时长」估算一条平滑的进度曲线：
// 前面涨得快、后面趋近 96%，等真正完成时再切到成片，避免看起来卡死。
function genExpectedSeconds(job) {
  const dur = Number(job?.duration) || 10;
  let est = 42 + dur * 4.5;
  const res = String(job?.resolution || '').toLowerCase();
  if (res.includes('1080')) est *= 1.32;
  else if (res.includes('480')) est *= 0.85;
  if (job?.mode === 'm2v' && job?.videoRef) est *= 1.22;
  return Math.max(32, est);
}

function genEstimatePct(job, elapsedMs) {
  const est = genExpectedSeconds(job) * 1000;
  const t = Math.max(0, elapsedMs);
  const p = 96 * (t / (t + est * 0.62));
  return Math.max(1, Math.min(96, Math.round(p)));
}

function genElapsedMsNow() {
  return Math.max(0, Date.now() - genProgressStartedAt);
}

function paintGenProgress() {
  const job = genProgressJob;
  if (!job) return;
  const badge = $c('genBadge');
  const ring = $c('genRingFill');
  const stageEl = $c('genStage');
  const elapsedEl = $c('genElapsed');
  if (!badge && !ring) return;
  const elapsed = genElapsedMsNow();
  const pct = genProgressRealPct ? genProgressPct : genEstimatePct(job, elapsed);
  if (!genProgressRealPct) genProgressPct = pct;
  const queued = /queue|pending|wait/.test(genProgressStage);
  const label = queued ? '排队中' : '生成中';
  if (badge) badge.textContent = `${pct}% ${label}`;
  if (ring) ring.setAttribute('stroke-dasharray', `${pct} 100`);
  if (stageEl) stageEl.textContent = queued ? '正在排队…' : '正在生成视频…';
  if (elapsedEl) elapsedEl.textContent = `已用时 ${Math.floor(elapsed / 1000)} 秒`;
}

function renderGenProgress(job, data) {
  const media = $c('cloneResultMedia');
  if (!media) return;
  const sid = job.submitId || job.id || 'pending';
  const st = String(data?.state || data?.status || '').toLowerCase();
  genProgressStage = /queue|pending|wait/.test(st) ? 'queued' : 'running';
  const real = Number(data?.progress ?? data?.percent ?? data?.progressPercent);
  const hasReal = Number.isFinite(real) && real > 0 && real <= 100;

  if (genProgressJobId !== sid || !$c('genWrap')) {
    clearGenProgress();
    genProgressJobId = sid;
    genProgressJob = job;
    // 优先用任务创建时间，刷新页面后用时/进度能接上
    const created = job.createdAt ? Date.parse(job.createdAt) : NaN;
    genProgressStartedAt = Number.isFinite(created) && Date.now() - created < 30 * 60 * 1000
      ? created : Date.now();
    genProgressRealPct = hasReal;
    genProgressPct = hasReal ? Math.round(real) : 1;
    media.innerHTML = '<div class="result-media-ph gen-wrap" id="genWrap">' +
      '<svg class="gen-ring" viewBox="0 0 192 256" preserveAspectRatio="none" aria-hidden="true">' +
        '<rect class="gen-ring-track" x="1.5" y="1.5" width="189" height="253" rx="11" ry="11"/>' +
        '<rect class="gen-ring-fill" id="genRingFill" x="1.5" y="1.5" width="189" height="253" rx="11" ry="11" pathLength="100" stroke-dasharray="1 100"/>' +
      '</svg>' +
      '<div class="gen-badge" id="genBadge">1% 生成中</div>' +
      '<div class="gen-center">' +
        '<span class="gen-spin"></span>' +
        '<p class="gen-stage" id="genStage">正在生成视频…</p>' +
        '<p class="gen-elapsed" id="genElapsed">已用时 0 秒</p>' +
      '</div>' +
    '</div>';
    paintGenProgress();
    genProgressTimer = setInterval(paintGenProgress, 250);
  } else {
    genProgressJob = job;
    if (hasReal) {
      genProgressRealPct = true;
      genProgressPct = Math.round(real);
    }
    paintGenProgress();
  }
}

function showCloneResult(job, data = null) {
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
    clearGenProgress();
    media.innerHTML = `<video src="${esc(job.outputFile)}" controls autoplay loop muted playsinline></video>`;
  } else if (job.status === 'failed') {
    clearGenProgress();
    media.innerHTML = '<div class="result-media-ph"><p>生成失败</p></div>';
  } else {
    renderGenProgress(job, data);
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

/* ---------- 豆包视觉设置（独立在「账号与画布」页） ---------- */
function setVisionState(ready, text) {
  const label = $c('visionState');
  if (label) label.textContent = text;
  const chip = $c('btnVisionJump');
  if (chip) chip.className = 'vision-state-chip ' + (ready ? 'ready' : 'warn');
  const mirror = $c('visionStateMirror');
  if (mirror) { mirror.textContent = text; mirror.className = 'hint ' + (ready ? 'ok' : 'warn'); }
}

function jumpToVisionSettings() {
  document.querySelector('.nav-item[data-view="account"]')?.click();
  if (window.switchAccountTab) window.switchAccountTab('vision');
  setTimeout(() => { $c('visionCard')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); }, 120);
}

async function loadVisionUI() {
  try {
    const r = await api('/api/vision');
    const c = r.config || {};
    $c('visionBaseUrl').value = c.baseUrl || 'https://ark.cn-beijing.volces.com/api/v3';
    $c('visionModel').value = c.model || 'doubao-seed-2-1-turbo-260628';
    $c('visionKey').value = '';
    $c('visionKey').placeholder = c.hasKey ? '已保存（留空则不修改）' : 'API Key';
    setVisionState(r.ready, r.ready ? `已就绪 · ${c.model}` : '未配置 · 点此设置');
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
    setVisionState(false, '读取失败');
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

/* ---------- RunningHub LLM：AI 思考写提示词配置 ---------- */
// 原生 datalist 会按输入框现有值做过滤（已填 deepseek/deepseek-v4-pro 时只显示匹配项），
// 所以改用自绘下拉，展开即列出网关返回的全部模型。
const PROMPT_AI_FALLBACK_MODELS = [
  'deepseek/deepseek-v4-pro',
  'deepseek/deepseek-v4.1-flash',
  'qwen/qwen3.8-max',
  'qwen/qwen3.8-flash-next',
  'moonshotai/kimi-k3.1-pro',
  'bytedance/doubao-seed-2.1-pro',
  'glm/glm-5.4'
];
let promptAiModels = PROMPT_AI_FALLBACK_MODELS.slice();
let promptAiModelsFetched = false;

function renderPromptAiModelMenu(filter) {
  const menu = $c('promptAiModelMenu');
  const input = $c('promptAiModel');
  if (!menu || !input) return;
  const q = String(filter ?? '').trim().toLowerCase();
  // 输入框里是完整模型名（或为空）时展示全部；正在输入模糊词时才过滤
  const all = promptAiModels.slice();
  const list = (q && !all.some(m => m.toLowerCase() === q)) ? all.filter(m => m.toLowerCase().includes(q)) : all;
  const cur = input.value.trim();
  if (!list.length) {
    menu.innerHTML = '<div class="model-combo-empty">没有匹配的模型</div>';
  } else {
    menu.innerHTML = list.map(m => `<button type="button" class="model-combo-item${m === cur ? ' active' : ''}" data-model="${esc(m)}" role="option">${esc(m)}</button>`).join('');
  }
}

function openPromptAiModelMenu() {
  const menu = $c('promptAiModelMenu');
  const input = $c('promptAiModel');
  if (!menu || !input) return;
  renderPromptAiModelMenu(input.value);
  menu.classList.remove('hidden');
  input.setAttribute('aria-expanded', 'true');
  // 让当前选中的模型滚到可见位置
  const active = menu.querySelector('.model-combo-item.active');
  if (active && active.scrollIntoView) active.scrollIntoView({ block: 'nearest' });
}

function closePromptAiModelMenu() {
  const menu = $c('promptAiModelMenu');
  const input = $c('promptAiModel');
  if (menu) menu.classList.add('hidden');
  if (input) input.setAttribute('aria-expanded', 'false');
}

/* 通用模型下拉：静态候选列表 + 输入过滤，展开时当前值为完整模型名则显示全部（与 AI 写提示词下拉一致） */
function bindStaticModelCombo(ids, models) {
  const combo = $c(ids.combo), input = $c(ids.input), menu = $c(ids.menu), btn = $c(ids.btn);
  if (!combo || !input || !menu) return;
  const render = (filter) => {
    const q = String(filter ?? '').trim().toLowerCase();
    const list = (q && !models.some(m => m.toLowerCase() === q)) ? models.filter(m => m.toLowerCase().includes(q)) : models.slice();
    const cur = input.value.trim();
    menu.innerHTML = list.length
      ? list.map(m => `<button type="button" class="model-combo-item${m === cur ? ' active' : ''}" data-model="${esc(m)}" role="option">${esc(m)}</button>`).join('')
      : '<div class="model-combo-empty">没有匹配的模型</div>';
  };
  const open = () => {
    render(input.value);
    menu.classList.remove('hidden');
    input.setAttribute('aria-expanded', 'true');
    const active = menu.querySelector('.model-combo-item.active');
    if (active && active.scrollIntoView) active.scrollIntoView({ block: 'nearest' });
  };
  const close = () => { menu.classList.add('hidden'); input.setAttribute('aria-expanded', 'false'); };
  input.addEventListener('focus', open);
  input.addEventListener('click', open);
  input.addEventListener('input', () => { render(input.value); menu.classList.remove('hidden'); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { close(); input.blur(); }
    if (e.key === 'ArrowDown' && menu.classList.contains('hidden')) { e.preventDefault(); open(); }
  });
  btn?.addEventListener('click', () => { if (menu.classList.contains('hidden')) { open(); input.focus(); } else close(); });
  menu.addEventListener('mousedown', (e) => {
    const item = e.target.closest ? e.target.closest('.model-combo-item') : null;
    if (!item) return;
    e.preventDefault();
    input.value = item.dataset.model || '';
    close();
  });
  document.addEventListener('mousedown', (e) => { if (!combo.contains(e.target)) close(); });
}

function bindPromptAiModelCombo() {
  const input = $c('promptAiModel');
  const menu = $c('promptAiModelMenu');
  if (!input || !menu) return;
  input.addEventListener('focus', openPromptAiModelMenu);
  input.addEventListener('click', openPromptAiModelMenu);
  input.addEventListener('input', () => { renderPromptAiModelMenu(input.value); menu.classList.remove('hidden'); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { closePromptAiModelMenu(); input.blur(); return; }
    if (e.key === 'ArrowDown') { e.preventDefault(); if (menu.classList.contains('hidden')) openPromptAiModelMenu(); }
    if (e.key === 'Enter' && !menu.classList.contains('hidden')) {
      const first = menu.querySelector('.model-combo-item');
      if (first && !menu.querySelector('.model-combo-item.active')) { e.preventDefault(); input.value = first.dataset.model || ''; closePromptAiModelMenu(); }
      else closePromptAiModelMenu();
    }
  });
  $c('btnPromptAiModelDrop')?.addEventListener('click', () => {
    if (menu.classList.contains('hidden')) { openPromptAiModelMenu(); input.focus(); }
    else closePromptAiModelMenu();
  });
  menu.addEventListener('mousedown', (e) => {
    const item = e.target.closest ? e.target.closest('.model-combo-item') : null;
    if (!item) return;
    e.preventDefault();
    input.value = item.dataset.model || '';
    closePromptAiModelMenu();
  });
  document.addEventListener('mousedown', (e) => {
    const combo = $c('promptAiModelCombo');
    if (combo && !combo.contains(e.target)) closePromptAiModelMenu();
  });
}

async function loadPromptAiUI() {
  try {
    const r = await api('/api/prompt-ai');
    const c = r.config || {};
    if ($c('promptAiBaseUrl')) $c('promptAiBaseUrl').value = c.baseUrl || 'https://llm.runninghub.cn/v1';
    if ($c('promptAiModel')) $c('promptAiModel').value = c.model || 'deepseek/deepseek-v4-pro';
    if ($c('promptAiEnabled')) $c('promptAiEnabled').checked = c.enabled !== false;
    if ($c('promptAiKey')) {
      $c('promptAiKey').value = '';
      $c('promptAiKey').placeholder = c.hasKey ? '已保存（留空则不修改）' : 'API Key';
    }
    const ok = r.ready;
    if ($c('promptAiStateMirror')) $c('promptAiStateMirror').textContent = ok ? ('已就绪 · ' + (c.model || '')) : (c.hasKey ? '已关闭 · 勾选启用后生效' : '未配置 · 将使用本地生成');
    if (state.config.featureClone) {
      state.config.featureClone.promptAI = { enabled: c.enabled !== false, baseUrl: c.baseUrl || '', model: c.model || '', hasKey: !!c.hasKey };
    }
    // 首次进入时静默拉一次模型列表，保证点开下拉就是全部可用模型
    if (!promptAiModelsFetched) fetchPromptAiModels(true);
  } catch (e) {
    if ($c('promptAiStateMirror')) $c('promptAiStateMirror').textContent = '读取失败';
  }
}

async function savePromptAiUI() {
  const st = $c('promptAiStatus');
  if (!st) return;
  st.textContent = '保存中…';
  try {
    const body = {
      enabled: !!$c('promptAiEnabled')?.checked,
      baseUrl: ($c('promptAiBaseUrl').value.trim() || 'https://llm.runninghub.cn/v1'),
      model: ($c('promptAiModel').value.trim() || 'deepseek/deepseek-v4-pro')
    };
    const key = $c('promptAiKey').value.trim();
    if (key) body.apiKey = key;
    const r = await put('/api/prompt-ai', body);
    st.textContent = r.ready ? '已保存，AI 思考改写已启用' : (body.enabled ? '已保存，但还缺 API Key 或模型名' : '已保存，AI 思考改写已关闭');
    await loadPromptAiUI();
    toast(r.ready ? 'AI 写提示词已启用' : (body.enabled ? '已保存，请补全 API Key 与模型名' : '已关闭 AI 改写，使用本地生成'), r.ready || !body.enabled ? 'success' : 'error');
  } catch (e) {
    st.textContent = '保存失败：' + e.message;
    toast('保存失败：' + e.message, 'error');
  }
}

async function testPromptAiUI() {
  const st = $c('promptAiStatus');
  if (!st) return;
  st.textContent = '测试中…';
  try {
    const r = await post('/api/prompt-ai/test', {
      baseUrl: $c('promptAiBaseUrl').value.trim(),
      model: $c('promptAiModel').value.trim() || 'deepseek/deepseek-v4-pro',
      apiKey: $c('promptAiKey').value.trim()
    });
    if (r.ok) {
      st.textContent = '连接成功（' + (r.model || '') + '）：' + (r.reply || 'OK');
      toast('RunningHub LLM 连接成功', 'success');
    } else {
      st.textContent = '连接失败：' + (r.error || '未知错误');
      toast('RunningHub LLM 连接失败：' + (r.error || ''), 'error');
    }
  } catch (e) {
    st.textContent = '连接失败：' + e.message;
    toast('RunningHub LLM 连接失败：' + e.message, 'error');
  }
}

async function fetchPromptAiModels(silent) {
  const st = $c('promptAiStatus');
  if (!st) return;
  if (!silent) st.textContent = '拉取模型中…';
  try {
    const qs = new URLSearchParams();
    const base = $c('promptAiBaseUrl').value.trim();
    const key = $c('promptAiKey').value.trim();
    if (base) qs.set('baseUrl', base);
    if (key) qs.set('apiKey', key);
    const r = await api('/api/prompt-ai/models' + (qs.toString() ? '?' + qs.toString() : ''));
    if (Array.isArray(r.models) && r.models.length) {
      promptAiModels = r.models.slice();
      promptAiModelsFetched = true;
    } else if (!silent) {
      promptAiModels = PROMPT_AI_FALLBACK_MODELS.slice();
    }
    renderPromptAiModelMenu($c('promptAiModel')?.value);
    if (!silent) st.textContent = r.ok ? ('已拉取 ' + (r.models || []).length + ' 个模型，点模型名右侧 ▾ 或输入框即可下拉选择') : ('拉取失败，已使用内置常用列表：' + (r.error || ''));
  } catch (e) {
    if (!silent) st.textContent = '拉取失败：' + e.message;
  }
}

/* ---------- 事件 ---------- */
/* 复刻要求 / 提示词是富文本输入框（contenteditable）：@ 引用以带缩略图的标签（chip）内嵌显示，
   对外读写仍然走纯文本（chip 序列化为「第N张参考图」/「参考视频」），提交与后端逻辑不变 */
const mention = { el: null, box: null, open: false, items: [], sel: 0, removeLen: 0, query: '' };

function refChipInfo(chip) {
  const kind = chip.dataset.ref || 'image';
  if (kind === 'video') {
    if (!clone.video) return null;
    return { kind: 'video', label: '视频', token: '参考视频', thumb: clone.video.localUrl || '', isVideo: true };
  }
  const idx = clone.images.findIndex(im => im.localUrl === chip.dataset.key);
  if (idx < 0) return null;
  const im = clone.images[idx];
  return { kind: 'image', label: `图${idx + 1}`, token: `第${idx + 1}张参考图`, thumb: im.localUrl || '', isVideo: false };
}

function nodePlainText(node) {
  if (node.nodeType === 3) return node.nodeValue || '';
  if (node.nodeType !== 1) return '';
  if (node.classList?.contains('ref-chip')) {
    const info = refChipInfo(node);
    return info ? info.token : (node.dataset.token || '');
  }
  if (node.tagName === 'BR') return '\n';
  let s = '';
  for (const c of node.childNodes) s += nodePlainText(c);
  if (/^(DIV|P|LI)$/.test(node.tagName) && s && !s.endsWith('\n')) s += '\n';
  return s;
}

function editorText(el) {
  if (!el) return '';
  return nodePlainText(el).replace(/\u200b/g, '').replace(/\n+$/, '');
}

function fillRefChip(chip) {
  const info = refChipInfo(chip);
  if (info) chip.dataset.token = info.token;
  const token = chip.dataset.token || '';
  const label = info ? info.label : token;
  const thumb = info?.thumb || '';
  const thumbHtml = !thumb ? '' : (info.isVideo
    ? `<span class="ref-chip-thumb ref-chip-thumb-video"><video src="${esc(thumb)}#t=0.1" muted playsinline preload="metadata"></video><span class="ref-chip-play">▶</span></span>`
    : `<img class="ref-chip-thumb" src="${esc(thumb)}" alt="" draggable="false" />`);
  chip.innerHTML = `${thumbHtml}<span class="ref-chip-label">${esc(label)}</span>`;
}

function buildRefChip(kind, key) {
  const chip = document.createElement('span');
  chip.className = 'ref-chip' + (kind === 'video' ? ' ref-chip-video' : '');
  chip.contentEditable = 'false';
  chip.dataset.ref = kind;
  chip.dataset.key = key || '';
  fillRefChip(chip);
  return chip;
}

// 参考图顺序调整 / 移除、参考视频替换后，刷新已有标签的编号与缩略图；失效的标签退化为文字
function refreshRefChips() {
  document.querySelectorAll('.ref-chip').forEach(chip => fillRefChip(chip));
}

function editorSetText(el, text) {
  if (!el) return;
  if (mention.el === el) closeMention();
  el.innerHTML = '';
  const src = String(text || '');
  const re = /第(\d+)张参考图|参考视频/g;
  const frag = document.createDocumentFragment();
  let last = 0;
  let m;
  while ((m = re.exec(src))) {
    if (m.index > last) frag.appendChild(document.createTextNode(src.slice(last, m.index)));
    let chip = null;
    if (m[0] === '参考视频') {
      if (clone.video) chip = buildRefChip('video', 'video');
    } else {
      const im = clone.images[Number(m[1]) - 1];
      if (im && !im.pending) chip = buildRefChip('image', im.localUrl);
    }
    frag.appendChild(chip || document.createTextNode(m[0]));
    last = m.index + m[0].length;
  }
  if (last < src.length) frag.appendChild(document.createTextNode(src.slice(last)));
  el.appendChild(frag);
}

// 素材回填完成后，把纯文本里的「第N张参考图」重新变成可点击样式的标签
function rerenderCloneEditors() {
  for (const id of ['cloneBrief', 'clonePrompt']) {
    const el = $c(id);
    if (!el) continue;
    if (id === 'clonePrompt' && clone.promptEditing) continue;
    const txt = editorText(el);
    editorSetText(el, txt);
  }
  updateClonePromptLimit();
}

function mentionCandidates(query) {
  const q = String(query || '').toLowerCase();
  const byUrl = new Map((clone.analysis?.images || []).map(im => [im.url, im]));
  const items = [];
  clone.images.forEach((im, i) => {
    if (im.pending) return;
    const a = byUrl.get(im.localUrl);
    const desc = String(a?.usageLabel || a?.type || '').trim() || (im.fileName || '参考图片');
    items.push({
      kind: 'image',
      key: im.localUrl || '',
      text: `第${i + 1}张参考图`,
      label: `图${i + 1}`,
      desc,
      thumb: im.localUrl || '',
      isVideo: false,
      kw: `图片${i + 1} 图${i + 1} 图片 参考图 ${desc} ${im.fileName || ''}`.toLowerCase()
    });
  });
  if (clone.video) {
    items.push({
      kind: 'video',
      key: 'video',
      text: '参考视频',
      label: '视频',
      desc: clone.video.fileName || '参考视频',
      thumb: clone.video.localUrl || '',
      isVideo: true,
      kw: '视频 参考视频 原视频'.toLowerCase()
    });
  }
  if (!q) return items;
  return items.filter(it => it.kw.includes(q));
}

function ensureMentionBox() {
  if (mention.box) return mention.box;
  const legacy = document.getElementById('clonePromptMention');
  if (legacy) legacy.remove();
  const box = document.createElement('div');
  box.className = 'mention-pop mention-float hidden';
  box.id = 'cloneMentionPop';
  box.setAttribute('role', 'listbox');
  box.setAttribute('aria-label', '引用图片或视频');
  document.body.appendChild(box);
  box.addEventListener('mousedown', (e) => {
    const btn = e.target.closest('[data-mention-idx]');
    if (!btn) return;
    e.preventDefault(); // 防止输入框失焦导致列表先关闭
    insertMention(Number(btn.dataset.mentionIdx));
  });
  mention.box = box;
  return box;
}

function closeMention() {
  mention.open = false;
  mention.items = [];
  mention.removeLen = 0;
  mention.query = '';
  if (mention.box) { mention.box.classList.add('hidden'); mention.box.innerHTML = ''; }
}

function positionMentionBox() {
  const box = mention.box;
  const el = mention.el;
  if (!box || !el) return;
  const r = el.getBoundingClientRect();
  const w = Math.max(240, Math.min(460, r.width - 16));
  box.style.width = w + 'px';
  const bh = box.offsetHeight || 180;
  let top = r.bottom + 4;
  if (top + bh > window.innerHeight - 8) top = Math.max(8, r.top - bh - 4);
  const left = Math.max(8, Math.min(r.left + 8, window.innerWidth - w - 8));
  box.style.left = left + 'px';
  box.style.top = top + 'px';
}

function renderMention() {
  const box = ensureMentionBox();
  if (!mention.open || !mention.items.length) { box.classList.add('hidden'); box.innerHTML = ''; return; }
  box.innerHTML = mention.items.map((it, i) => {
    const thumb = it.thumb
      ? `<span class="mention-thumb-wrap">${it.isVideo
          ? `<video class="mention-thumb" src="${esc(it.thumb)}#t=0.1" muted playsinline preload="metadata"></video><span class="mention-thumb-play">▶</span>`
          : `<img class="mention-thumb" src="${esc(it.thumb)}" alt="" draggable="false" />`}</span>`
      : '';
    return `<button type="button" class="mention-item${i === mention.sel ? ' active' : ''}" data-mention-idx="${i}">${thumb}<span class="mention-label">${esc(it.label)}</span><span class="mention-desc">${esc(it.desc)}</span></button>`;
  }).join('');
  box.classList.remove('hidden');
  positionMentionBox();
}

// 光标之前的纯文本（标签按引用文字算），用于识别 @xxx
function editorTextBeforeCaret(el) {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return null;
  const range = sel.getRangeAt(0);
  if (!el.contains(range.startContainer)) return null;
  const pre = range.cloneRange();
  pre.selectNodeContents(el);
  try { pre.setEnd(range.startContainer, range.startOffset); } catch { return null; }
  const wrap = document.createElement('span');
  wrap.appendChild(pre.cloneContents());
  return nodePlainText(wrap).replace(/\u200b/g, '');
}

function detectMention(el) {
  if (!el) return;
  const before = editorTextBeforeCaret(el);
  if (before == null) return;
  const m = /@([^\s@]{0,12})$/.exec(before);
  if (!m) { if (mention.open) closeMention(); return; }
  const items = mentionCandidates(m[1]);
  if (!items.length) { if (mention.open) closeMention(); return; }
  if (mention.query !== m[1] || mention.el !== el) mention.sel = 0;
  mention.el = el;
  mention.open = true;
  mention.items = items;
  mention.query = m[1];
  mention.removeLen = m[0].length;
  renderMention();
}

// 删除光标前 n 个字符（替代的 @query 文本），成功返回 true
function deleteCharsBeforeCaret(n) {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return false;
  const r0 = sel.getRangeAt(0);
  if (r0.startContainer.nodeType === 3 && r0.startOffset >= n) {
    const r = document.createRange();
    r.setStart(r0.startContainer, r0.startOffset - n);
    r.setEnd(r0.startContainer, r0.startOffset);
    r.deleteContents();
    sel.removeAllRanges();
    sel.addRange(r);
    return true;
  }
  if (typeof sel.modify === 'function') {
    try {
      for (let i = 0; i < n; i++) sel.modify('extend', 'backward', 'character');
      const r = sel.getRangeAt(0);
      r.deleteContents();
      sel.removeAllRanges();
      sel.addRange(r);
      return true;
    } catch {}
  }
  return false;
}

function insertMention(idx) {
  const el = mention.el;
  const it = mention.items[idx];
  if (!el || !it) return;
  const len = Math.max(1, mention.removeLen || 1);
  // 删除已经输入的「@关键词」，替换成带缩略图的引用标签 + 一个空格
  if (!deleteCharsBeforeCaret(len)) { closeMention(); return; }
  const sel = window.getSelection();
  const ins = sel.getRangeAt(0);
  const chip = buildRefChip(it.kind, it.key);
  const space = document.createTextNode(' ');
  const frag = document.createDocumentFragment();
  frag.appendChild(chip);
  frag.appendChild(space);
  ins.insertNode(frag);
  const after = document.createRange();
  after.setStartAfter(space);
  after.collapse(true);
  sel.removeAllRanges();
  sel.addRange(after);
  closeMention();
  if (el.id === 'clonePrompt') {
    updateClonePromptLimit();
    scheduleCloneQuote(250);
  } else if (el.id === 'cloneBrief') {
    cloneRegenDebounced();
  }
}

function bindMention(el) {
  if (!el) return;
  el.addEventListener('input', () => detectMention(el));
  el.addEventListener('click', () => detectMention(el));
  el.addEventListener('keyup', (e) => {
    if (['ArrowUp', 'ArrowDown', 'Enter', 'Tab', 'Escape'].includes(e.key)) return;
    detectMention(el);
  });
  el.addEventListener('keydown', (e) => {
    if (!mention.open || mention.el !== el) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      mention.sel = (mention.sel + 1) % mention.items.length;
      renderMention();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      mention.sel = (mention.sel - 1 + mention.items.length) % mention.items.length;
      renderMention();
    } else if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      insertMention(mention.sel);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeMention();
    }
  });
  // 只粘贴纯文本，避免带入外部 HTML 样式破坏标签结构
  el.addEventListener('paste', (e) => {
    e.preventDefault();
    const text = (e.clipboardData || window.clipboardData)?.getData('text/plain') || '';
    if (!text) return;
    document.execCommand('insertText', false, text);
  });
  el.addEventListener('blur', () => {
    setTimeout(() => { if (mention.open && mention.el === el) closeMention(); }, 150);
    // 清空后浏览器可能残留 <br>，清掉让占位提示重新显示
    if (!editorText(el).trim() && !el.querySelector('.ref-chip')) el.innerHTML = '';
  });
  el.addEventListener('scroll', () => { if (mention.open && mention.el === el) positionMentionBox(); });
}

function cloneRegenDebounced() {
  // 复刻要求变化不再自动覆盖提示词，只标记需要重写
  markPromptDirty('param');
}

function refreshCloneTemplateSelect() {
  const sel = $c('cloneSelTemplate');
  if (!sel) return;
  const items = state.templates || [];
  const cur = sel.value;
  // 不提供「默认模板」空选项：直接列出模板本身，默认选中第一个（或保留当前选择）
  if (!items.length) {
    sel.innerHTML = '';
    sel.classList.add('hidden');
    return;
  }
  sel.classList.remove('hidden');
  sel.innerHTML = items.map(t =>
    `<option value="${esc(t.id)}">${esc(t.name)}</option>`
  ).join('');
  if (cur && items.some(t => t.id === cur)) sel.value = cur;
  else sel.selectedIndex = 0;
}

function bindCloneEvents() {
  $c('btnDurUp').addEventListener('click', () => stepCloneDuration(1));
  $c('btnDurDown').addEventListener('click', () => stepCloneDuration(-1));
  const durInput = $c('cloneDurationInput');
  durInput.addEventListener('change', () => setManualDuration(durInput.value));

  const boxVideo = $c('cloneBoxVideo');
  const inpVideo = $c('cloneFileVideo');
  boxVideo.addEventListener('click', (e) => {
    if (e.target.closest('.remove-btn')) return;
    if (!clone.video) inpVideo.click();
  });
  inpVideo.addEventListener('change', async () => {
    const f = inpVideo.files[0];
    if (f) await cloneUploadVideo(f);
    inpVideo.value = '';
  });
  $c('cloneRemoveVideo').addEventListener('click', (e) => {
    e.stopPropagation();
    clone.video = null;
    clone.videoDuration = null;
    clone.durationReason = '';
    clone.durationManual = false;
    resetCloneDepth();
    const box = boxVideo;
    box.classList.remove('filled');
    box.querySelector('.upload-placeholder').classList.remove('hidden');
    box.querySelector('.upload-preview').classList.add('hidden');
    $c('clonePreviewVideo').removeAttribute('src');
    renderCloneDuration();
    updateCloneCapacity();
    refreshRefChips();
    markPromptDirty('asset');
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
    const editBtn = e.target.closest('[data-clone-edit]');
    if (editBtn) {
      e.stopPropagation();
      openCloneImageEditor(Number(editBtn.dataset.cloneEdit));
      return;
    }
    const delBtn = e.target.closest('[data-clone-del]');
    if (!delBtn) return;
    e.stopPropagation();
    clone.images.splice(Number(delBtn.dataset.cloneDel), 1);
    clone.analysis = null;
    $c('cloneAnalysisPanel').classList.add('hidden');
    renderCloneImages();
    updateCloneCapacity();
    markPromptDirty('asset');
  });

  // 参考图拖拽排序：拖动缩略图调整顺序，序号、分析结果与提示词会按新顺序同步
  const imageStrip = $c('cloneImageStrip');
  let thumbDragIdx = -1;
  imageStrip.addEventListener('dragstart', (e) => {
    const el = e.target.closest('[data-clone-idx]');
    if (!el) return;
    thumbDragIdx = Number(el.dataset.cloneIdx);
    el.classList.add('dragging');
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'move';
      try { e.dataTransfer.setData('text/plain', String(thumbDragIdx)); } catch {}
    }
    e.stopPropagation();
  });
  imageStrip.addEventListener('dragover', (e) => {
    if (thumbDragIdx < 0) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    const el = e.target.closest('[data-clone-idx]');
    [...imageStrip.querySelectorAll('.drag-over')].forEach(x => { if (x !== el) x.classList.remove('drag-over'); });
    if (el) el.classList.add('drag-over');
  });
  imageStrip.addEventListener('dragleave', (e) => {
    const el = e.target.closest('[data-clone-idx]');
    if (el) el.classList.remove('drag-over');
  });
  imageStrip.addEventListener('drop', (e) => {
    if (thumbDragIdx < 0) return;
    e.preventDefault();
    e.stopPropagation();
    const el = e.target.closest('[data-clone-idx]');
    const to = el ? Number(el.dataset.cloneIdx) : thumbDragIdx;
    const from = thumbDragIdx;
    thumbDragIdx = -1;
    [...imageStrip.querySelectorAll('.drag-over, .dragging')].forEach(x => x.classList.remove('drag-over', 'dragging'));
    if (to !== from) reorderCloneImage(from, to);
  });
  imageStrip.addEventListener('dragend', () => {
    thumbDragIdx = -1;
    [...imageStrip.querySelectorAll('.drag-over, .dragging')].forEach(x => x.classList.remove('drag-over', 'dragging'));
  });

  $c('btnCloneDepth').addEventListener('click', cloneDepthExtract);
  const depthVid = $c('cloneDepthVideo');
  $c('btnCloneDepthPlay')?.addEventListener('click', () => {
    if (!depthVid?.getAttribute('src')) return;
    depthVid.play().catch(() => {});
  });
  depthVid?.addEventListener('play', () => setDepthPlayVisible(false));
  depthVid?.addEventListener('pause', () => { if (clone.depth.nodeId) setDepthPlayVisible(true); });
  depthVid?.addEventListener('ended', () => setDepthPlayVisible(true));
  $c('chkCloneUseDepth').addEventListener('change', () => {
    // 勾选时如果还没有深度视频，直接调即梦深度捕捉（已有视频且未提取过才自动跑）
    if ($c('chkCloneUseDepth').checked && clone.video?.nodeId && !clone.depth.nodeId && clone.depth.status !== 'running') {
      cloneDepthExtract();
    } else {
      renderCloneDepthStatus();
    }
    markPromptDirty('param');
    scheduleCloneQuote(250);
  });

  $c('cloneSelModel').addEventListener('change', () => {
    renderModelTrigger();
    clone.durationReason = '';
    updateCloneCapacity();
    markPromptDirty('param');
  });
  $c('cloneSelRatio').addEventListener('change', () => {
    scheduleCloneQuote(150);
    markPromptDirty('param');
  });
  $c('cloneSelResolution')?.addEventListener('change', () => {
    scheduleCloneQuote(150);
    markPromptDirty('param');
  });
  $c('cloneSelTemplate').addEventListener('change', () => {
    markPromptDirty('param');
  });
  $c('cloneBrief').addEventListener('input', cloneRegenDebounced);
  const promptTa = $c('clonePrompt');
  promptTa.addEventListener('input', () => updateClonePromptLimit());
  bindMention($c('cloneBrief'));
  bindMention(promptTa);
  $c('btnCloneAnalyze').addEventListener('click', cloneAnalyzeAndPrompt);
  $c('btnCloneRegen').addEventListener('click', () => { regenerateClonePrompt().catch((e) => toast('重写失败：' + e.message, 'error')); });
  $c('btnCloneEditPrompt').addEventListener('click', startClonePromptEdit);
  $c('btnCloneSavePrompt').addEventListener('click', saveClonePromptEdit);
  $c('btnCloneCancelPrompt').addEventListener('click', cancelClonePromptEdit);
  $c('btnCloneSubmit').addEventListener('click', () => submitClone(currentCloneCreditCeiling()));

  $c('btnVisionSave').addEventListener('click', saveVisionUI);
  if ($c('btnPromptAiSave')) $c('btnPromptAiSave').addEventListener('click', savePromptAiUI);
  if ($c('btnPromptAiTest')) $c('btnPromptAiTest').addEventListener('click', testPromptAiUI);
  if ($c('btnPromptAiModels')) $c('btnPromptAiModels').addEventListener('click', () => fetchPromptAiModels());
  bindPromptAiModelCombo();
  bindStaticModelCombo(
    { combo: 'visionModelCombo', input: 'visionModel', menu: 'visionModelMenu', btn: 'btnVisionModelDrop' },
    ['doubao-seed-2-1-turbo-260628', 'doubao-1-5-vision-pro-32k-250115', 'doubao-1-5-thinking-vision-pro-250428', 'doubao-seed-1-6-250615']
  );
  $c('btnVisionTest').addEventListener('click', testVisionUI);
  $c('btnVisionJump')?.addEventListener('click', jumpToVisionSettings);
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

/* ---------- 从历史任务回填生成参数与素材 ---------- */
function cloneShowVideoAsset(asset) {
  const box = $c('cloneBoxVideo');
  box.classList.add('filled');
  box.querySelector('.upload-placeholder')?.classList.add('hidden');
  box.querySelector('.upload-preview')?.classList.remove('hidden');
  $c('clonePreviewVideo').src = asset.localUrl;
  $c('cloneMetaVideo').textContent = asset.fileName;
  $c('btnCloneDepth').disabled = false;
  const probe = document.createElement('video');
  probe.preload = 'metadata';
  probe.onloadedmetadata = () => {
    clone.videoDuration = probe.duration;
    if (clone.duration == null) {
      clone.durationReason = '';
      renderCloneDuration();
    }
  };
  probe.src = asset.localUrl;
}

async function restoreCloneAssets(j) {
  try {
    const r = await post('/api/jobs/assets', { id: j.id });
    if (!r.ok) throw new Error(r.error || '获取素材失败');
    // 历史任务可能属于旧画布：不要偷偷把工作台切回旧画布，
    // 而是把这些本地素材重新传一份到当前画布，保证新任务仍写入当前画布。
    if (r.projectId && state.projectId && r.projectId !== state.projectId && (r.video || (r.images || []).length)) {
      const status = $c('cloneUploadStatus');
      if (status) { status.className = 'upload-status'; status.textContent = '该历史任务属于旧画布，正在把素材复制到当前画布…'; }
      const reupload = async (kind, asset) => {
        if (!asset?.localUrl) return asset;
        const resp = await fetch(asset.localUrl);
        if (!resp.ok) throw new Error('读取本地素材失败');
        const blob = await resp.blob();
        const file = new File([blob], asset.fileName || (kind === 'video' ? 'video.mp4' : 'image.png'), { type: blob.type || (kind === 'video' ? 'video/mp4' : 'image/png') });
        const up = await cloneUploadAsset(kind, file);
        return { ...asset, nodeId: up.nodeId, localUrl: up.localUrl || asset.localUrl, fileName: up.fileName || asset.fileName, resourceId: up.resourceId || asset.resourceId };
      };
      if (r.video) r.video = await reupload('video', r.video);
      const nextImages = [];
      for (const im of (r.images || [])) nextImages.push(await reupload('image', im));
      r.images = nextImages;
      if (status) status.textContent = '';
    } else if (r.projectId && !state.projectId) {
      state.projectId = r.projectId;
    }
    clone.video = r.video || null;
    clone.videoDuration = null;
    clone.durationReason = '';
    clone.durationManual = false;
    clone.images = r.images || [];
    clone.analysis = null;
    clone.visionInfo = null;
    clone.visionError = null;
    resetCloneDepth();
    const boxVideo = $c('cloneBoxVideo');
    boxVideo.classList.remove('filled');
    boxVideo.querySelector('.upload-placeholder')?.classList.remove('hidden');
    boxVideo.querySelector('.upload-preview')?.classList.add('hidden');
    $c('clonePreviewVideo').removeAttribute('src');
    $c('cloneMetaVideo').textContent = '';
    if (r.video) cloneShowVideoAsset(r.video);
    updateCloneCapacity();
    renderCloneImages();
    rerenderCloneEditors();
    scheduleCloneQuote(200);
  } catch (e) {
    toast('素材回填失败：' + e.message, 'error');
  }
}

function restoreCloneJob(j) {
  if (!j || j.feature === 'depth') return;
  const sel = $c('cloneSelModel');
  const opts = [...sel.options];
  const wantMode = j.mode === 'first_last_frame' ? 'first_last_frame' : j.mode === 'object_swap' ? 'object_swap' : 'm2v';
  const opt = opts.find(o => o.value === j.model && o.dataset.mode === wantMode)
    || opts.find(o => o.value === j.model);
  if (opt) {
    sel.selectedIndex = opts.indexOf(opt);
    renderModelTrigger();
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  }
  const ratio = $c('cloneSelRatio');
  if (j.ratio && [...ratio.options].some(o => o.value === j.ratio)) ratio.value = j.ratio;
  editorSetText($c('cloneBrief'), j.brief || '');
  editorSetText($c('clonePrompt'), j.prompt || '');
  // 历史任务的提示词视为用户已确认的内容，不标记待重写
  clone.promptManual = true;
  clone.promptDirty = false;
  clone.promptDirtyKind = '';
  clone.promptDirtyDuringEdit = false;
  clone.promptEditing = false;
  clone.promptEditBackup = '';
  applyPromptEditUI(false);
  clone.durationManual = false;
  clone.duration = j.duration ? Number(j.duration) : null;
  clone.durationReason = j.durationReason || '按历史任务恢复';
  clone.videoDuration = j.analysisSummary?.videoDuration || Number(j.duration) || null;
  renderCloneDuration();
  updateClonePromptLimit();
  updateCloneCapacity();
  scheduleCloneQuote(200);
  restoreCloneAssets(j);
}

/* ---------- 新建任务（清空上一单，保留模型与豆包配置） ---------- */
function newCloneTask(opts = {}) {
  if (typeof stopPolling === 'function') stopPolling();
  clone.activeSid = null;
  clone.video = null;
  clone.videoDuration = null;
  clone.images = [];
  clone.analysis = null;
  clone.visionInfo = null;
  clone.visionError = null;
  clone.duration = null;
  clone.durationReason = '';
  clone.durationManual = false;
  if (clone.briefTimer) { clearTimeout(clone.briefTimer); clone.briefTimer = null; }
  resetCloneDepth();

  const boxVideo = $c('cloneBoxVideo');
  boxVideo.classList.remove('filled');
  boxVideo.querySelector('.upload-placeholder')?.classList.remove('hidden');
  boxVideo.querySelector('.upload-preview')?.classList.add('hidden');
  $c('clonePreviewVideo').removeAttribute('src');
  $c('cloneMetaVideo').textContent = '';
  $c('btnCloneDepth').disabled = true;
  $c('cloneDepthStatus').textContent = '上传参考视频后会自动生成深度视频';
  $c('cloneUploadStatus').textContent = '';
  editorSetText($c('cloneBrief'), '');
  editorSetText($c('clonePrompt'), '');
  clone.promptManual = false;
  clone.promptEditing = false;
  clone.promptDirty = false;
  clone.promptDirtyKind = '';
  clone.promptDirtyDuringEdit = false;
  clone.promptEditBackup = '';
  applyPromptEditUI(false);
  if ($c('clonePromptTemplate')) $c('clonePromptTemplate').textContent = '';
  if ($c('cloneAnalysisPanel')) $c('cloneAnalysisPanel').classList.add('hidden');
  $c('cloneResultCard').classList.add('hidden');
  $c('cloneResultEmpty').classList.remove('hidden');
  $c('cloneResultMedia').innerHTML = '';
  $c('cloneResultInfo').innerHTML = '';
  if (typeof state !== 'undefined') state.activeJobId = null;

  renderCloneDuration();
  renderCloneImages();
  updateCloneCapacity();
  updateClonePromptLimit();
  if (typeof renderRail === 'function') renderRail();
  scheduleCloneQuote(200);
  if (!opts || !opts.silent) toast('已新建任务', 'success');
}

window.submitClone = submitClone;
window.showCloneResult = showCloneResult;
window.restoreCloneJob = restoreCloneJob;
window.newCloneTask = newCloneTask;
window.clearGenProgress = clearGenProgress;
window.scheduleCloneQuote = scheduleCloneQuote;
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
  applyPromptEditUI(false);
  updateClonePromptState();
  loadVisionUI();
  loadPromptAiUI();
  scheduleCloneQuote(300);
};
