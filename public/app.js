/* 左西视频工作台 · 前端主脚本（爆款视频复刻 / 任务历史 / 提示词模板 / 账号与画布） */
const $ = (id) => document.getElementById(id);

const state = {
  view: 'clone',
  models: [],
  config: {},
  template: '',
  templates: [],
  activeTemplateId: '',
  editTplId: null,
  tplPreviewTimer: null,
  account: null,
  space: null,
  teams: [],
  projectId: null,
  canvas: null,
  canvasList: [],
  canvasListLoading: false,
  accountTab: 'account',
  jobs: [],
  currentJob: null,
  pollTimer: null,
  pendingApproval: null,
  approvalSource: 'clone',
  activeJobId: null,
  historyFilter: 'all',
  historyKeyword: '',
  historyRange: 'all',
  historyBatch: false,
  historySelected: new Set()
};

/* ---------- 基础工具 ---------- */
async function api(path, opts = {}) {
  const limitMs = Number(opts.timeoutMs) || 25000;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), limitMs);
  try {
    const r = await fetch(path, Object.assign({}, opts, { signal: ctrl.signal }));
    let data;
    try { data = await r.json(); } catch { data = { ok: false, error: '服务响应异常' }; }
    if (!r.ok || data.ok === false) throw new Error(data.error || '请求失败');
    return data;
  } catch (e) {
    if (e.name === 'AbortError') throw new Error(`请求超时（${Math.max(1, Math.round(limitMs / 1000))} 秒）`);
    throw e;
  } finally { clearTimeout(timer); }
}
function post(path, body, opts = {}) {
  return api(path, Object.assign({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) }, opts));
}
function put(path, body) {
  return api(path, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
}
function del(path) { return api(path, { method: 'DELETE' }); }
// 界面兜底：任何纯英文 CLI 原文都不直接展示给用户
function friendlyToastText(msg) {
  const s = String(msg ?? '').trim();
  const body = s.replace(/^(提交失败|生成失败|分析失败|操作失败|请求失败|错误|提示)[：:]\s*/, '');
  if (!body || /[\u4e00-\u9fa5]/.test(body)) return s;
  if (/[A-Za-z]{2,}/.test(body) && (/\s[A-Za-z]{2,}/.test(body) || body.startsWith('{') || body.startsWith('['))) {
    return '即梦服务暂时无法处理本次请求，请检查模型权限、素材规格或稍后重试（本次未扣费）';
  }
  return s;
}
function toast(msg, type = '') {
  const el = document.createElement('div');
  el.className = 'toast ' + type;
  el.textContent = type === 'error' ? friendlyToastText(msg) : msg;
  $('toastWrap').appendChild(el);
  setTimeout(() => el.remove(), 4200);
}
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
const JOB_STATUS_TEXT = { submitted: '生成中', done: '已完成', failed: '失败', needs_approval: '待确认积分' };
function jobStatusText(s) { return JOB_STATUS_TEXT[s] || s || ''; }
function fmtTime(t) {
  if (!t) return '-';
  try { return new Date(t).toLocaleString('zh-CN', { hour12: false }); } catch { return String(t); }
}

/* ---------- 初始化 ---------- */
/* ---------- 外观（深浅色）与侧栏折叠 ---------- */
function applyAppearance(dark) {
  document.documentElement.classList.toggle('dark', !!dark);
  document.documentElement.dataset.appearance = dark ? 'dark' : 'light';
  const label = $('themeLabel'), track = $('toggleTrack'), ico = $('themeIco');
  if (label) label.textContent = dark ? '深色模式' : '浅色模式';
  if (track) track.classList.toggle('on', !!dark);
  if (ico) ico.textContent = dark ? '☾' : '☀';
}
function initAppearance() {
  let dark = false;
  try { dark = localStorage.getItem('zxwb_appearance') === 'dark'; } catch {}
  applyAppearance(dark);
}
function initSidebarCollapsed() {
  let collapsed = false;
  try { collapsed = localStorage.getItem('workbench_sidebar_collapsed') === '1'; } catch {}
  document.body.classList.toggle('sidebar-collapsed', collapsed);
}

/* ---------- 通用确认弹窗（WorkbenchDialog） ---------- */
function wbConfirm({ title = '确认操作', subtitle = '', body = '', okText = '确认', danger = false } = {}) {
  return new Promise((resolve) => {
    const mask = $('wbConfirmModal');
    $('wbConfirmTitle').textContent = title;
    $('wbConfirmSubtitle').textContent = subtitle || '';
    $('wbConfirmBody').innerHTML = body;
    const icon = $('wbConfirmIcon');
    icon.textContent = danger ? '!' : 'i';
    icon.classList.toggle('danger', !!danger);
    const ok = $('btnWbOk');
    ok.textContent = okText;
    ok.className = danger ? 'btn btn-danger' : 'btn btn-primary';
    mask.classList.remove('hidden');
    const done = (val) => {
      mask.classList.add('hidden');
      ok.onclick = null;
      $('btnWbCancel').onclick = null;
      $('btnWbClose').onclick = null;
      mask.onmousedown = null;
      resolve(val);
    };
    ok.onclick = () => done(true);
    $('btnWbCancel').onclick = () => done(false);
    $('btnWbClose').onclick = () => done(false);
    mask.onmousedown = (e) => { if (e.target === mask) done(false); };
    const onKey = (e) => {
      if (e.key === 'Escape') { window.removeEventListener('keydown', onKey, true); done(false); }
      else if (e.key === 'Enter') {
        const t = e.target;
        if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return;
        window.removeEventListener('keydown', onKey, true); done(true);
      }
    };
    window.addEventListener('keydown', onKey, true);
  });
}

async function init() {
  initAppearance();
  initSidebarCollapsed();
  initAccountTab();
  bindEvents();
  // 先恢复上次停留的页面（hash → localStorage → 服务端记忆 → 默认复刻页），再加载各板块数据
  const valid = ['clone', 'story', 'history', 'usage', 'template', 'account'];
  let initial = (location.hash || '').replace('#', '');
  if (!valid.includes(initial)) {
    try { initial = localStorage.getItem('zxwb_view') || ''; } catch { initial = ''; }
  }
  if (!valid.includes(initial)) {
    // 浏览器存储没记住（如内置预览面板会清空）→ 问服务端要上次停留的页面
    api('/api/ui/state', { timeoutMs: 3000 }).then(r => {
      const v = r.view || '';
      const cur = (location.hash || '').replace('#', '');
      if (valid.includes(v) && !valid.includes(cur)) switchView(v);
    }).catch(() => {});
    initial = 'clone';
  }
  switchView(initial);
  await Promise.all([loadConfig(), loadModels(), loadAccount(), loadCanvas(), loadTemplate(), loadJobs()]);
  if (window.initClone) window.initClone();
}

async function loadConfig() {
  try {
    const r = await api('/api/config');
    state.config = r.config || {};
  } catch (e) { toast('配置加载失败：' + e.message, 'error'); }
}

async function loadModels(silent) {
  try {
    const r = await api('/api/models');
    state.models = r.items || [];
    state.modelError = r.error || '';
    if (state.modelError && !silent) toast('模型列表加载失败：' + state.modelError, 'error');
    if (window.refreshCloneUI) window.refreshCloneUI();
    return r;
  } catch (e) {
    state.models = [];
    state.modelError = e.message || '模型列表请求失败';
    if (!silent) toast('模型列表加载失败：' + state.modelError, 'error');
    if (window.refreshCloneUI) window.refreshCloneUI();
    return { ok: false, items: [], error: state.modelError };
  }
}

let accountRetryTimer = null;
// 会员状态判定：CLI 的 isVip 是可选字段，字段缺失不能直接当成"非会员"；
// 同时兼容只有会员档位/到期时间、或 isVip 与档位不一致的情况。
function accountVipInfo(a) {
  const acct = a || {};
  const lvl = String(acct.vipLevel || '').trim();
  const lvlNorm = lvl && !/^(none|free|0|null)$/i.test(lvl) ? lvl : '';
  const expMs = acct.vipLevelExpiresAt ? new Date(acct.vipLevelExpiresAt).getTime() : NaN;
  const expActive = Number.isFinite(expMs) && expMs > Date.now();
  if (acct.isVip === true) return { vip: true, known: true, text: '会员' + (lvlNorm ? ` · ${lvlNorm}` : '') };
  if (expActive) return { vip: true, known: true, text: '会员' + (lvlNorm ? ` · ${lvlNorm}` : '') };
  if (lvlNorm && acct.isVip !== false && !Number.isFinite(expMs)) return { vip: true, known: true, text: '会员 · ' + lvlNorm };
  if (acct.isVip === false) return { vip: false, known: true, text: '非会员' };
  return { vip: false, known: false, text: '未知（账号接口未返回会员字段，可点刷新）' };
}
function renderAccountDetail(r) {
  const a = (r && r.account) || state.account || {};
  const st = (r && r.status) || {};
  const logged = st.loggedIn ?? (state.account ? true : !!a.displayName);
  const space = (r && r.space) || state.space || null;
  const teams = Array.isArray(r && r.teams) ? r.teams : (state.teams || []);
  state.space = space;
  state.teams = teams;
  // 会员与积分按「当前空间」生效：团队空间显示团队会员与团队积分
  const isTeam = space?.kind === 'team';
  // 团队会员档位字段固定是 teams，不用当成普通会员等级展示
  const vipLevel = isTeam ? '' : (space?.vipLevel || '');
  const vipInfo = accountVipInfo(space ? { isVip: space.isVip, vipLevel, vipLevelExpiresAt: space.vipLevelExpiresAt } : a);
  const credits = space && space.credits != null ? space.credits : a.availableCredits;
  const rows = [
    ['当前空间', space ? (isTeam ? `团队空间 · ${space.name}` : '个人空间') : '-', false],
    ['会员状态', vipInfo.text + (isTeam ? '（团队会员）' : ''), false],
    ['可用积分', credits != null ? `${credits} ${isTeam ? '（团队积分）' : '（个人积分）'}` : '-', false],
    ['账号昵称', a.displayName || '-', false],
    ['账号 ID', a.userId != null ? String(a.userId) : '-', false],
    ['登录状态', logged ? '已授权' : '未授权', false],
    ['区域 / 版本', `${st.region || 'cn'} / ${st.version || ''}`, false]
  ];
  if (a.personal) {
    rows.push(['个人身份', `${a.personal.displayName || a.displayName || '-'} · ${a.personal.isVip ? '会员' : '非会员'} · ${a.personal.availableCredits ?? '-'} 积分`, false]);
  }
  if (state.accountError) {
    rows.push(['账号同步', '同步失败：' + esc(state.accountError) + ' <button class="link-btn" id="btnRetryAccount" type="button">重试</button>', true]);
  } else {
    rows.push(['账号同步', '会员与积分实时取自即梦 <button class="link-btn" id="btnRefreshAccount" type="button">刷新</button>', true]);
  }
  $('accountDetail').innerHTML = rows.map(([k, v, html]) => `<div class="kv-row"><span>${esc(k)}</span><span>${html ? v : esc(v)}</span></div>`).join('');
  $('btnRetryAccount')?.addEventListener('click', () => loadAccount());
  $('btnRefreshAccount')?.addEventListener('click', () => loadAccount());

  // 空间切换：个人空间 / 团队空间（团队空间用团队会员与团队积分）
  const box = $('spaceSwitch');
  if (box) {
    const btns = [];
    if (isTeam) {
      btns.push(`<button class="btn btn-soft btn-sm" data-space-kind="personal" type="button">切回个人空间</button>`);
    }
    for (const t of teams) {
      if (isTeam && String(t.teamId) === String(space?.teamId)) continue;
      const tip = t.isVip === true ? `团队会员${t.vipLevel ? ' · ' + t.vipLevel : ''}` : (t.isVip === false ? '无团队会员' : '团队空间');
      const cr = t.credits != null ? `${t.credits} 积分` : '';
      btns.push(`<button class="btn btn-soft btn-sm" data-space-kind="team" data-team-id="${esc(String(t.teamId))}" type="button">切换到团队空间：${esc(t.name || t.teamId)}（${esc([tip, cr].filter(Boolean).join(' · '))}）</button>`);
    }
    box.innerHTML = btns.length
      ? `<div class="space-switch-tip">${isTeam ? '当前使用团队会员权益与团队积分。' : '检测到团队空间：切换后使用团队会员权益与团队积分。'}</div><div class="space-switch-btns">${btns.join('')}</div>`
      : '';
    box.querySelectorAll('[data-space-kind]').forEach(b => b.addEventListener('click', () => useSpace(b.dataset.spaceKind, b.dataset.teamId || '')));
  }
}

async function useSpace(kind, teamId) {
  const box = $('spaceSwitch');
  if (box) box.querySelectorAll('button').forEach(b => { b.disabled = true; });
  const label = kind === 'team' ? '正在切换到团队空间…' : '正在切回个人空间…';
  toast(label, 'info');
  try {
    const r = await api('/api/space/use', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind, teamId }), timeoutMs: 180000
    });
    if (r.canvasError) toast('空间已切换，但画布准备失败：' + r.canvasError, 'error');
    else toast(kind === 'team' ? '已切换到团队空间，消耗团队积分' : '已切回个人空间', 'success');
    await loadAccount();
    await loadCanvas();
    if (state.view === 'account' || !$('canvasPickModal')?.classList.contains('hidden')) loadCanvasList({ silent: true });
    await loadModels(true);
  } catch (e) {
    toast('切换空间失败：' + e.message, 'error');
    if (box) box.querySelectorAll('button').forEach(b => { b.disabled = false; });
  }
}

async function loadAccount(opts = {}) {
  const isRetry = typeof opts === 'object' && !!opts.retry;
  try {
    const r = await api('/api/account');
    const a = r.account || {};
    const logged = r.status?.loggedIn ?? !!a.displayName;
    state.accountError = r.error || '';
    if (a.displayName) {
      state.account = a;
      $('accountName').textContent = a.displayName || (logged ? '已登录' : '未登录');
      $('creditsText').textContent = (a.availableCredits ?? '--') + ' 积分';
      $('authDot').className = 'dot' + (logged ? ' on' : '');
    } else if (r.status && r.status.loggedIn === false) {
      // 已退出登录：清掉旧账号信息，避免把上一个账号的昵称/积分/会员状态留在界面上
      state.account = null;
      $('accountName').textContent = '未登录';
      $('creditsText').textContent = '-- 积分';
      $('authDot').className = 'dot';
    } else {
      // 登录有效但账号详情没取到：不要把旧账号数据当成新账号展示
      state.accountError = state.accountError || '账号详情暂未返回（可能刚切换账号或接口波动），请点刷新';
    }
    renderAccountDetail(r);
    const sp = state.space;
    $('accountChip').title = state.accountError
      ? ('账号同步提示：' + state.accountError)
      : ('即梦账号与剩余积分' + (sp ? `（当前空间：${sp.kind === 'team' ? '团队空间 · ' + sp.name : '个人空间'}）` : ''));
    updateCostUI('clone');
    if (window.refreshCloneUI) window.refreshCloneUI();
  } catch (e) {
    state.accountError = e.message || '账号信息同步失败';
    if (!state.account?.displayName) {
      $('accountName').textContent = '同步中…';
      $('creditsText').textContent = '-- 积分';
      $('authDot').className = 'dot';
    }
    $('accountChip').title = '账号信息同步失败：' + state.accountError + '（点击右上角账号重试）';
    renderAccountDetail(null);
    if (!isRetry && !accountRetryTimer) {
      accountRetryTimer = setTimeout(() => { accountRetryTimer = null; loadAccount({ retry: true }); }, 3000);
    }
  }
}

function refreshCloneCanvasBar() {
  const nameEl = $('cloneCanvasName');
  if (!nameEl) return;
  const name = state.canvas?.name || state.canvas?.projectId || state.projectId || '';
  nameEl.textContent = name || '未绑定';
  nameEl.title = state.projectId ? `${name}（${state.projectId}）` : '';
}

async function loadCanvas() {
  try {
    const r = await api('/api/canvas');
    const c = r.data?.currentCanvas?.canvas || r.data?.currentCanvas || null;
    state.projectId = r.projectId || c?.projectId || null;
    state.canvas = {
      projectId: state.projectId,
      name: r.name || c?.name || '',
      realName: r.realName || c?.name || '',
      webUrl: r.webUrl || '',
      createdAt: r.createdAt || c?.createdAt || null,
      jobCount: r.jobCount ?? 0
    };
    const idEl = $('canvasId');
    if (idEl) {
      idEl.textContent = state.canvas.name || state.projectId || '未绑定';
      idEl.title = state.projectId ? `${state.canvas.name || ''}${state.canvas.name ? ' · ' : ''}${state.projectId}` : '';
    }
    const rows = [
      ['当前画布', state.canvas.name || '-'],
      ['画布 ID', state.projectId || '未绑定'],
      ['创建时间', state.canvas.createdAt ? canvasDateText(state.canvas.createdAt) : '-'],
      ['本画布已提交', `${state.canvas.jobCount} 个任务`]
    ];
    $('canvasDetail').innerHTML = rows.map(([k, v]) => `<div class="kv-row"><span>${esc(k)}</span><span title="${esc(v)}">${esc(v)}</span></div>`).join('');
    const hint = $('canvasStateHint');
    if (hint) hint.textContent = state.canvas.jobCount >= 20 ? '节点较多，建议新建或切换画布' : '新任务写入此画布';
    const open = $('btnOpenCanvas');
    if (open) {
      if (state.canvas.webUrl) { open.href = state.canvas.webUrl; open.classList.remove('disabled'); open.removeAttribute('aria-disabled'); }
      else { open.href = '#'; open.classList.add('disabled'); open.setAttribute('aria-disabled', 'true'); }
    }
    refreshCloneCanvasBar();
    renderCanvasLists();
  } catch (e) {
    $('canvasId').textContent = '查询失败';
    const nameEl = $('cloneCanvasName');
    if (nameEl) nameEl.textContent = '画布查询失败';
    const hint = $('canvasStateHint');
    if (hint) hint.textContent = '画布查询失败';
  }
}

/* ---------- 画布列表 / 切换 / 重命名 ---------- */
function canvasDateText(t) {
  if (t == null || t === '') return '-';
  const d = new Date(typeof t === 'number' || /^\d+$/.test(String(t)) ? Number(t) : t);
  if (isNaN(d.getTime())) return '-';
  return d.toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' });
}
function canvasShortId(id) { return String(id || '').slice(0, 8); }

async function loadCanvasList(opts = {}) {
  if (state.canvasListLoading) return state.canvasList;
  state.canvasListLoading = true;
  if (!opts.silent) renderCanvasLists();
  try {
    const r = await api('/api/canvas/list', { timeoutMs: 40000 });
    state.canvasList = Array.isArray(r.items) ? r.items : [];
    state.canvasListError = r.error || '';
  } catch (e) {
    state.canvasListError = e.message || '读取画布列表失败';
  } finally {
    state.canvasListLoading = false;
    renderCanvasLists();
  }
  return state.canvasList;
}

function canvasRowHtml(c, mode) {
  const id = c.projectId;
  const cur = !!state.projectId && id === state.projectId;
  const aliasLine = (c.alias && c.name && c.alias !== c.name) ? `原名 ${esc(c.name)} · ` : '';
  const useText = mode === 'pick' ? '切换到此画布' : '使用此画布';
  return `<div class="canvas-row${cur ? ' is-current' : ''}" data-cid="${esc(id)}">
    <div class="canvas-row-main">
      <div class="canvas-row-title">
        <span class="canvas-row-name" title="${esc(c.displayName || c.name || id)}">${esc(c.displayName || c.name || '未命名画布')}</span>
        ${cur ? '<span class="canvas-tag">当前执行</span>' : ''}
      </div>
      <div class="canvas-row-meta">${aliasLine}ID ${esc(canvasShortId(id))}… · 创建于 ${esc(canvasDateText(c.createdAt))}${c.jobCount ? ` · 本工作台 ${c.jobCount} 个任务` : ''}</div>
    </div>
    <div class="canvas-row-actions">
      ${cur ? '' : `<button class="btn btn-primary btn-sm" type="button" data-cact="use">${useText}</button>`}
      <button class="btn btn-soft btn-sm" type="button" data-cact="rename">重命名</button>
      <a class="btn btn-soft btn-sm" href="${esc(c.webUrl || '#')}" target="_blank" rel="noopener" title="在即梦中打开此画布">打开 ↗</a>
    </div>
  </div>`;
}

function renderCanvasLists() {
  const match = (q) => {
    const s = String(q || '').trim().toLowerCase();
    if (!s) return state.canvasList;
    return state.canvasList.filter(c => [c.displayName, c.name, c.alias, c.projectId].filter(Boolean).join(' ').toLowerCase().includes(s));
  };
  const emptyHtml = state.canvasListLoading
    ? '<div class="canvas-list-empty">正在读取画布列表…</div>'
    : (state.canvasListError
      ? `<div class="canvas-list-empty err">读取画布列表失败：${esc(state.canvasListError)}</div>`
      : '<div class="canvas-list-empty">没有可显示的画布</div>');
  const paint = (el, q, mode) => {
    if (!el) return;
    const list = match(q);
    el.innerHTML = list.length ? list.map(c => canvasRowHtml(c, mode)).join('') : emptyHtml;
  };
  paint($('canvasList'), $('canvasSearch')?.value, 'page');
  paint($('canvasPickList'), $('canvasPickSearch')?.value, 'pick');
}

function cloneHasWork() {
  return typeof clone !== 'undefined' && !!((clone.images && clone.images.length) || clone.video || clone.analysis || clone.depth?.nodeId);
}

async function renameWorkbenchCanvas(projectId) {
  const c = state.canvasList.find(x => x.projectId === projectId)
    || (state.canvas && state.canvas.projectId === projectId ? state.canvas : null);
  if (!c) return toast('找不到这个画布的信息，请稍后重试', 'error');
  const curName = c.displayName || c.name || '';
  const ok = await wbConfirm({
    title: '重命名画布',
    subtitle: '修改工作台里显示的画布名称，方便区分多个画布',
    okText: '保存名称',
    body: `<div class="canvas-confirm">
      <label class="field canvas-name-field"><span class="field-label">画布显示名称</span><input id="renameCanvasInput" type="text" maxlength="60" value="${esc(curName)}" autocomplete="off" /></label>
      <p class="canvas-confirm-note">只修改工作台内显示的名称；即梦网页里该画布的原始名称不会改变。</p>
    </div>`
  });
  if (!ok) return;
  const name = String($('renameCanvasInput')?.value || '').replace(/\s+/g, ' ').trim();
  if (!name) return toast('画布名称不能为空', 'error');
  if (name === curName) return;
  try {
    const r = await post('/api/canvas/rename', { projectId, name });
    toast(`已重命名为「${r.displayName}」`, 'success');
    await loadCanvas();
    await loadCanvasList({ silent: true });
  } catch (e) {
    toast('重命名失败：' + e.message, 'error');
  }
}

async function useCanvasById(projectId) {
  if (!projectId) return;
  if (state.projectId === projectId) { toast('当前已经在用这个画布了', 'info'); return; }
  if (typeof clone !== 'undefined' && (clone.busy || state.pollTimer)) {
    return toast('有任务正在生成中，请等待完成后再切换画布', 'error');
  }
  const hasWork = cloneHasWork();
  const target = state.canvasList.find(x => x.projectId === projectId);
  const targetName = target?.displayName || target?.name || projectId;
  if (hasWork) {
    const ok = await wbConfirm({
      title: '切换执行画布？',
      subtitle: `后续任务将提交到画布「${targetName}」`,
      okText: '切换并清空表单',
      body: `<div class="canvas-confirm"><ul class="canvas-confirm-list">
        <li>当前表单里已上传的素材属于旧画布，切换后会被清空，需要重新上传。</li>
        <li>旧画布上的作品和历史任务都会保留，随时可以切回旧画布继续用。</li>
        <li>切换后上传素材、提取深度视频、生成视频都会写入新画布。</li>
      </ul></div>`
    });
    if (!ok) return;
  }
  try {
    const r = await post('/api/canvas/use', { projectId, name: targetName }, { timeoutMs: 60000 });
    toast(`已切换执行画布为「${r.displayName || targetName}」`, 'success');
    closeCanvasPicker();
    await loadCanvas();
    if (hasWork && window.newCloneTask) window.newCloneTask({ silent: true });
    else if (window.scheduleCloneQuote) window.scheduleCloneQuote(200);
    loadJobs();
    loadCanvasList({ silent: true });
  } catch (e) {
    toast('切换画布失败：' + e.message, 'error');
  }
}

function openCanvasPicker() {
  const mask = $('canvasPickModal');
  if (!mask) return;
  mask.classList.remove('hidden');
  const s = $('canvasPickSearch');
  if (s) s.value = '';
  renderCanvasLists();
  loadCanvasList({ silent: true });
}
function closeCanvasPicker() {
  $('canvasPickModal')?.classList.add('hidden');
}

/* ---------- 账号设置页签（账号 / 画布 / 豆包视觉 / AI 写提示词） ---------- */
const ACCOUNT_TAB_LIST = ['account', 'canvas', 'vision', 'ai'];
function applyAccountTabUI(tab) {
  const t = ACCOUNT_TAB_LIST.includes(tab) ? tab : 'account';
  state.accountTab = t;
  document.querySelectorAll('#accountTabs .account-tab').forEach(b => {
    const on = b.dataset.atab === t;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  document.querySelectorAll('#view-account .account-pane').forEach(p => p.classList.toggle('hidden', p.dataset.apane !== t));
  try { localStorage.setItem('zxwb_account_tab', t); } catch {}
}
function switchAccountTab(tab) {
  applyAccountTabUI(tab);
  if (state.accountTab === 'canvas') loadCanvasList({ silent: true });
}
function initAccountTab() {
  let tab = 'account';
  try { tab = localStorage.getItem('zxwb_account_tab') || 'account'; } catch {}
  if (!ACCOUNT_TAB_LIST.includes(tab)) tab = 'account';
  state.accountTab = tab;
}

async function newWorkbenchCanvas() {
  if (typeof clone !== 'undefined' && (clone.busy || state.pollTimer)) {
    return toast('有任务正在生成中，请等待完成后再新建画布', 'error');
  }
  if (state.pollTimer) return toast('有任务正在生成中，请等待完成后再新建画布', 'error');
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const defaultName = `即梦视频工作台 ${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
  const hasWork = cloneHasWork();
  const ok = await wbConfirm({
    title: '新建工作台画布？',
    subtitle: '后续任务将提交到新的即梦画布',
    okText: '新建并切换',
    body: `<div class="canvas-confirm">
      <ul class="canvas-confirm-list">
        <li>会在即梦里创建一个全新的画布，并设为工作台当前执行画布。</li>
        <li>之后上传素材、提取深度视频、生成视频都会写入新画布。</li>
        <li>旧画布和以前生成的作品、历史任务都会保留，不会删除。</li>
        <li>适合画布节点太多、生成变慢时新建；无需在即梦网页里手动建。</li>
      </ul>
      <label class="field canvas-name-field"><span class="field-label">新画布名称</span><input id="newCanvasName" type="text" maxlength="60" value="${esc(defaultName)}" /></label>
      ${hasWork ? '<p class="canvas-confirm-warn">当前表单里已上传的素材属于旧画布，新建后会清空当前表单，需要重新上传素材才能生成。</p>' : ''}
    </div>`
  });
  if (!ok) return;
  const name = ($('newCanvasName')?.value || defaultName).trim() || defaultName;
  const btn = $('btnNewCanvas');
  if (btn) { btn.disabled = true; btn.textContent = '正在新建画布…'; }
  try {
    const r = await post('/api/canvas', { name }, { timeoutMs: 90000 });
    if (!r.projectId) throw new Error(r.error || '创建画布失败');
    toast(`已新建画布「${r.name || name}」，后续任务会提交到新画布`, 'success');
    await loadCanvas();
    if (hasWork && window.newCloneTask) window.newCloneTask({ silent: true });
    else if (window.scheduleCloneQuote) window.scheduleCloneQuote(200);
    loadJobs();
    loadCanvasList({ silent: true });
  } catch (e) {
    toast('新建画布失败：' + e.message, 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '＋ 新建画布'; }
  }
}

/* ---------- 动态积分报价（即梦 node quote 实时预估） ---------- */
const quoteState = {
  clone: { seq: 0, timer: null, result: null, loading: false }
};
window.quoteState = quoteState;

function formatBalanceSub(r) {
  const avail = Number(state.account?.availableCredits);
  if (!Number.isFinite(avail)) return { text: '报价为即梦实时预估，以实际扣费为准', warn: false };
  if (r && r.ok && r.credits != null) {
    const left = avail - r.credits;
    return left < 0
      ? { text: `积分不足：当前余额 ${avail}，本次预计需要 ${r.credits} 积分`, warn: true }
      : { text: `当前余额 ${avail} 积分 · 生成后约剩 ${left} 积分`, warn: false };
  }
  return { text: `当前余额 ${avail} 积分 · 以实际扣费为准`, warn: false };
}

function updateCostUI(page) {
  const st = quoteState[page];
  const val = $(page + 'CostValue'), badge = $(page + 'CostBadge'), sub = $(page + 'CostSub');
  if (!val || !st) return;
  const r = st.result;
  // badge / sub 可能被精简掉（界面上不显示），这里统一做空值保护，避免影响账号同步等调用方
  const setBadge = (text, cls) => {
    if (!badge) return;
    badge.className = 'cost-badge' + (cls ? ' ' + cls : '');
    badge.textContent = text || '';
  };
  val.classList.remove('loading', 'error');
  if (sub) sub.classList.remove('warn');
  let subText = '', warn = false;

  if (st.loading) {
    val.textContent = '…'; val.classList.add('loading');
    setBadge('报价中', 'estimating');
    subText = '正在按当前模型与参数向即梦查询实时积分';
  } else if (r && r.ok) {
    if (r.credits != null) {
      val.textContent = r.credits;
      setBadge(r.estimated ? '参考报价' : '实时报价', r.estimated ? 'estimating' : '');
      const b = formatBalanceSub(r);
      subText = b.text; warn = b.warn;
    } else {
      val.textContent = '—';
      setBadge(r.preflight?.status === 'ready' ? '预检通过 · 提交时报价' : '提交时报价', 'estimating');
      subText = r.note || '提交时由即梦实时报价';
    }
    if (r.adjustedRatio) subText += ` · 比例已自动调整为 ${r.adjustedRatio}`;
    if (r.adjustedResolution) subText += ` · 分辨率已自动调整为 ${r.adjustedResolution}`;
  } else if (r && r.preflightBlocked) {
    val.textContent = '—'; val.classList.add('error');
    setBadge('预检未通过', 'error');
    subText = r.error || '原片未通过即梦复刻预检'; warn = true;
  } else if (r && r.resolutionVip) {
    // 分辨率要 VIP：可换低分辨率绕过，属于可自助解决的问题
    val.textContent = '需 VIP'; val.classList.add('error');
    setBadge('分辨率需 VIP', 'error');
    subText = r.error || '当前分辨率需要 VIP 会员，可改用更低分辨率后重试'; warn = true;
    if (typeof offerLowerResolution === 'function') offerLowerResolution(r);
  } else if (r && r.vipRequired) {
    val.textContent = '需 VIP'; val.classList.add('error');
    setBadge('当前账号不可用', 'error');
    subText = r.error || '所选模型或分辨率需要 VIP 会员'; warn = true;
  } else if (r && r.reason === 'video_ref_unsupported') {
    val.textContent = '—'; val.classList.add('error');
    setBadge('不支持视频参考', 'error');
    subText = r.error || '当前模式不支持参考视频'; warn = true;
  } else if (r && r.error) {
    val.textContent = '—'; val.classList.add('error');
    setBadge('报价失败', 'error');
    subText = r.error; warn = true;
  } else {
    val.textContent = '—';
    setBadge('', '');
    subText = '上传素材并选择参数后自动报价';
  }
  if (sub) {
    sub.textContent = subText;
    sub.classList.toggle('warn', warn);
  }

  const btn = $('btnCloneSubmit');
  if (btn && !btn.disabled) {
    const c = r && r.ok && r.credits != null ? r.credits : null;
    const lbl = $('cloneSubmitLabel');
    const text = r && r.preflightBlocked ? '原片不符合复刻要求'
      : c != null ? `开始生成 · 预计 ${c} 积分` : '开始生成';
    if (lbl) lbl.textContent = text; else btn.textContent = text;
  }
}

async function requestQuote(page, payload) {
  const st = quoteState[page];
  const seq = ++st.seq;
  st.loading = true;
  updateCostUI(page);
  try {
    const r = await post('/api/quote', payload);
    if (seq !== st.seq) return null;
    st.result = r;
    return r;
  } catch (e) {
    if (seq !== st.seq) return null;
    st.result = { ok: false, error: e.message || '报价请求失败' };
    return st.result;
  } finally {
    if (seq === st.seq) {
      st.loading = false;
      updateCostUI(page);
    }
  }
}

function scheduleQuote(page, payloadFn, delay = 450) {
  const st = quoteState[page];
  if (!st) return;
  if (st.timer) clearTimeout(st.timer);
  st.timer = setTimeout(() => {
    const payload = payloadFn();
    if (!payload) {
      st.seq++;
      st.loading = false;
      st.result = null;
      updateCostUI(page);
      return;
    }
    requestQuote(page, payload);
  }, delay);
}

/* ---------- 积分批准弹窗 ---------- */
function showApproval(quote, payload, source = 'clone') {
  state.pendingApproval = payload;
  state.approvalSource = source;
  const q = quote || {};
  $('approvalBody').innerHTML = `
    <p>即梦需要对本次生成确认积分消费上限。</p>
    <div class="kv-list" style="margin-top:10px">
      <div class="kv-row"><span>模型</span><span>${esc(payload.model)}</span></div>
      <div class="kv-row"><span>模式</span><span>${esc(payload.mode)}</span></div>
      <div class="kv-row"><span>本次报价</span><span>${esc(q.estimate ?? '见服务端报价')}</span></div>
      <div class="kv-row"><span>建议批准上限</span><span>${esc(q.minimumCreditCeiling ?? '按服务端报价')}</span></div>
    </div>
    <label class="field" style="margin-top:12px">
      <span class="field-label">本次批准积分上限（可调整，不低于报价）</span>
      <input type="number" id="approvalCeiling" min="0" step="1" value="${esc(q.minimumCreditCeiling ?? '')}" placeholder="输入积分上限" />
    </label>
    <p style="margin-top:10px;font-size:12px;color:var(--muted)">批准后将使用同一提交 ID 继续，不会重复创建任务。</p>`;
  $('approvalModal').classList.remove('hidden');
}
function cancelApproval() {
  $('approvalModal').classList.add('hidden');
  state.pendingApproval = null;
}

/* ---------- 任务轮询 ---------- */
async function pollJob(submitId) {
  try {
    const r = await post('/api/jobs/status', { submitId });
    if (r.job) {
      state.currentJob = r.job;
      if (window.showCloneResult) window.showCloneResult(r.job, r.data);
    }
    if (r.done || r.failed) {
      stopPolling();
      if (window.clearCloneActiveSubmit) window.clearCloneActiveSubmit();
      toast(r.done ? '视频已生成，可预览下载' : '生成失败：' + (r.job?.error || '请查看任务详情'), r.done ? 'success' : 'error');
      loadJobs();
      loadAccount();
    }
  } catch (e) { stopPolling(); toast('状态查询失败：' + e.message, 'error'); }
}
function startPolling(sid) {
  stopPolling();
  state.pollTimer = setInterval(() => pollJob(sid), 3000);
}
function stopPolling() {
  if (state.pollTimer) { clearInterval(state.pollTimer); state.pollTimer = null; }
  if (window.clearGenProgress) window.clearGenProgress();
}

/* ---------- 任务历史 & 右侧最近任务 ---------- */
async function loadJobs() {
  try {
    const r = await api('/api/jobs');
    state.jobs = r.jobs || [];
    renderHistoryFilters();
    renderJobs();
    renderRail();
    if (window.renderUsage) window.renderUsage();
  } catch (e) { toast('历史加载失败：' + e.message, 'error'); }
}

function jobTitle(j) {
  const modeLabel = j.mode === 'first_last_frame' ? '首尾帧' : j.mode === 'm2v' ? '多模态参考' : j.mode;
  return `${j.model || '任务'} · ${modeLabel || ''}`;
}

/* ---------- 历史记录：左侧「视图」筛选 + 卡片网格（排布参照左西视觉工作台） ---------- */
/**
 * 左侧「视图」筛选项。
 * 后续新增视频功能时，只需在这里追加一项（key 与任务记录的 feature 对应），
 * 页面筛选、标题与卡片会自动跟上，无需改动其它逻辑。
 */
const HISTORY_FILTERS = [
  {
    key: 'all', label: '全部', features: null,
    icon: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>'
  },
  {
    key: 'clone', label: '爆款视频复刻', features: ['clone'],
    icon: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><rect x="2.5" y="5" width="14" height="14" rx="2.5"/><path d="M16.5 10.5l5-2.5v8l-5-2.5z"/></svg>'
  }
];

function historyFilterDef(key) {
  return HISTORY_FILTERS.find(f => f.key === key) || HISTORY_FILTERS[0];
}

function renderHistoryFilters() {
  const box = $('historyFilterList');
  if (!box) return;
  box.innerHTML = HISTORY_FILTERS.map(f => `
    <button class="filter-item${state.historyFilter === f.key ? ' active' : ''}" type="button" data-hfilter="${esc(f.key)}">
      <span class="filter-ico">${f.icon}</span><span class="filter-name">${esc(f.label)}</span>
    </button>`).join('');
}

function historyJobs() {
  const def = historyFilterDef(state.historyFilter);
  const kw = (state.historyKeyword || '').trim().toLowerCase();
  const now = Date.now();
  const range = state.historyRange;
  return (state.jobs || []).filter(j => {
    if (def.features && !def.features.includes(j.feature)) return false;
    if (kw) {
      const hay = [j.id, j.model, j.mode, j.status, j.error, jobTitle(j)]
        .map(x => String(x == null ? '' : x)).join(' ').toLowerCase();
      if (!hay.includes(kw)) return false;
    }
    if (range && range !== 'all') {
      const ts = Date.parse(j.createdAt || '') || 0;
      if (!ts) return false;
      if (range === 'today') {
        if (new Date(ts).toDateString() !== new Date(now).toDateString()) return false;
      } else if (now - ts > Number(range) * 86400000) return false;
    }
    return true;
  });
}

function renderJobs() {
  const box = $('jobsList');
  if (!box) return;
  const list = historyJobs();
  const label = $('historyFilterLabel');
  if (label) label.textContent = historyFilterDef(state.historyFilter).label;
  renderHistoryBatchBar(list);
  if (!list.length) {
    box.innerHTML = `<div class="empty">${(state.historyKeyword || '').trim() ? '没有匹配的记录' : '该模块暂无历史记录'}</div>`;
    return;
  }
  box.innerHTML = list.map(historyCardHtml).join('');
}

function historyCardHtml(j) {
  const statusText = jobStatusText(j.status);
  const cover = j.outputFile
    ? `<video class="hist-cover-media" src="${esc(j.outputFile)}" muted playsinline preload="metadata" controls></video>`
    : `<div class="hist-cover-empty">${j.status === 'failed'
      ? '生成失败'
      : (j.status === 'submitted' ? '<i class="mini-spin"></i>生成中' : '暂无预览')}</div>`;
  const meta = [
    j.duration ? j.duration + ' 秒' : '时长随原片',
    j.ratio || '',
    j.resolution || ''
  ].filter(Boolean).join(' · ');
  return `<article class="hist-card" data-id="${esc(j.id)}">
    <div class="hist-cover">
      ${cover}
      <span class="status-pill ${esc(j.status || '')}">${esc(statusText)}</span>
      ${state.historyBatch ? `<label class="hist-check"><input type="checkbox" data-pick="${esc(j.id)}"${state.historySelected.has(j.id) ? ' checked' : ''} /></label>` : ''}
    </div>
    <div class="hist-body">
      <div class="hist-title">${esc(jobTitle(j))}</div>
      <div class="hist-meta">时间：${esc(fmtTime(j.createdAt))}</div>
      <div class="hist-meta">${esc(meta)}</div>
      ${j.error ? `<div class="hist-meta hist-err" title="${esc(j.error)}">${esc(j.error)}</div>` : ''}
      <div class="hist-acts">
        ${j.outputFile ? `<a class="btn btn-soft btn-sm" href="${esc(j.outputFile)}" download>下载</a>` : ''}
        ${j.status === 'submitted' ? `<button class="btn btn-soft btn-sm" type="button" data-refresh="${esc(j.submitId)}">查状态</button>` : ''}
        <button class="btn btn-soft btn-sm" type="button" data-reuse="${esc(j.id)}">复用参数</button>
        <button class="btn btn-danger-soft btn-sm" type="button" data-del="${esc(j.id)}">删除</button>
      </div>
    </div>
  </article>`;
}

function renderHistoryBatchBar(list) {
  const bar = $('historyBatchBar');
  if (!bar) return;
  bar.classList.toggle('hidden', !state.historyBatch);
  const cnt = $('historyBatchCount');
  if (cnt) cnt.textContent = `已选 ${state.historySelected.size}/${list.length}`;
  const all = $('btnHistorySelectAll');
  if (all) all.textContent = list.length && state.historySelected.size >= list.length ? '取消全选' : '全选';
  ['btnHistoryDownload', 'btnHistoryDelete'].forEach(id => {
    const b = $(id);
    if (b) b.disabled = !state.historySelected.size;
  });
}

function renderRail() {
  const box = $('railList');
  if (!box) return;
  const list = state.jobs.slice(0, 10);
  if (!list.length) { box.innerHTML = '<div class="rail-empty">暂无</div>'; return; }
  box.innerHTML = list.map(j => {
    const sel = j.id === state.activeJobId;
    const inner = j.outputFile
      ? `<video src="${esc(j.outputFile)}" muted playsinline preload="metadata"></video>`
      : `<span class="rail-ph">${j.status === 'failed' ? '!' : '…'}</span>`;
    const overlay = j.status === 'done' ? '' :
      (j.status === 'failed'
        ? '<span class="rail-overlay failed">失败</span>'
        : '<span class="rail-overlay running"><i class="mini-spin"></i>生成中</span>');
    return `<button class="rail-card ${esc(j.status || '')}${sel ? ' selected' : ''}" data-rail-id="${esc(j.id)}" title="${esc(jobTitle(j))} · ${esc(jobStatusText(j.status))}">
      ${inner}${overlay}
    </button>`;
  }).join('');
}

/* ---------- 提示词模板库（精简版） ---------- */
function tplById(id) { return (state.templates || []).find(x => x.id === id) || null; }
function guessTplKind(content, fallback) {
  const c = String(content || '');
  if (c.includes('全局视听DNA')) return 'dna';
  // 各模型官方格式均为结构化通用模板，不再自动判为 compact（避免预览被 2000 字上限误截断）
  return fallback || 'dna';
}

function renderTplSelects() {
  if (window.refreshCloneTemplateSelect) window.refreshCloneTemplateSelect();
}

function renderTplList() {
  const wrap = $('tplList');
  if (!wrap) return;
  $('tplCount').textContent = `${state.templates.length} 套`;
  wrap.innerHTML = state.templates.map(t => {
    const active = t.id === state.activeTemplateId;
    const editing = t.id === state.editTplId;
    return `<div class="tpl-item${editing ? ' editing' : ''}" data-tpl-id="${esc(t.id)}">
      <b class="tpl-item-name">${esc(t.name)}</b>
      ${active ? '<span class="tpl-badge active">默认</span>' : ''}
    </div>`;
  }).join('');
}

function updateTplCounts() {
  const el = $('txtTemplate');
  if (el && $('tplCharCount')) $('tplCharCount').textContent = el.value.length + ' 字';
}

function resetTplDropText() {
  if ($('tplDropTitle')) $('tplDropTitle').textContent = '拖入文件自动识别文字，或点击上传';
  if ($('tplFileHint')) $('tplFileHint').textContent = '支持 Word（.docx）、TXT、MD（PDF 请先另存为 Word）';
}

function syncTplButtons(hasSaved) {
  const isDefault = !!hasSaved && hasSaved.id === state.activeTemplateId;
  $('btnTplSave').textContent = hasSaved ? '保存修改' : '保存为新模板';
  $('btnTplActivate').disabled = !hasSaved || isDefault;
  $('btnTplActivate').textContent = isDefault ? '已是默认' : '设为默认';
  $('btnTplDelete').disabled = !hasSaved;
}

function fillTplEditor(t) {
  state.editTplId = t?.id || null;
  $('tplName').value = t?.name || '';
  $('txtTemplate').value = t?.content || '';
  $('tplEditTitle').textContent = t ? `编辑：${t.name}` : '新建模板';
  syncTplButtons(t);
  resetTplDropText();
  $('tplSaveState').textContent = t ? '' : '新模板尚未保存';
  updateTplCounts();
  renderTplList();
  if ($('tplPreviewFold')?.open) scheduleTplPreview(150);
}

function scheduleTplPreview(delay = 500) {
  if (!$('tplPreviewFold')?.open) return;
  if (state.tplPreviewTimer) clearTimeout(state.tplPreviewTimer);
  state.tplPreviewTimer = setTimeout(() => { previewTpl().catch(() => {}); }, delay);
}

async function previewTpl() {
  const content = $('txtTemplate').value;
  if (!content.trim()) {
    $('tplPreview').textContent = '（模板正文为空，输入文字或拖入文件后这里会显示填充效果）';
    $('tplPreviewCount').textContent = '0 字';
    return { prompt: '' };
  }
  const saved = tplById(state.editTplId);
  const kind = guessTplKind(content, saved?.kind);
  const r = await post('/api/templates/preview', { content, kind });
  $('tplPreview').textContent = r.prompt || '';
  $('tplPreviewCount').textContent = `${r.chars} 字`;
  $('tplPreviewMeta').textContent = `示例素材预览 · 上限 ${r.limit} 字`;
  return r;
}

async function saveTpl() {
  const content = $('txtTemplate').value;
  if (!content.trim()) { toast('模板内容不能为空', 'error'); return; }
  const name = ($('tplName').value || '').trim() || '未命名模板';
  const saved = tplById(state.editTplId);
  const body = {
    name,
    content,
    kind: guessTplKind(content, saved?.kind)
  };
  if (state.editTplId) body.id = state.editTplId;
  const isCreate = !state.editTplId;
  const r = await post('/api/templates', body);
  await loadTemplate(r.item?.id);
  toast(isCreate ? '已添加新模板' : '模板已保存', 'success');
}

async function loadTemplate(selectId) {
  try {
    const r = await api('/api/templates');
    state.templates = r.items || [];
    state.activeTemplateId = r.activeId || '';
    const active = tplById(state.activeTemplateId) || state.templates[0] || null;
    state.template = active?.content || '';
    renderTplSelects();
    let keep = null;
    if (selectId && tplById(selectId)) keep = selectId;
    else if (state.editTplId && tplById(state.editTplId)) keep = state.editTplId;
    else if (active) keep = active.id;
    fillTplEditor(keep ? tplById(keep) : null);
  } catch (e) { toast('模板加载失败：' + e.message, 'error'); }
}

let tplImporting = false;
async function importTemplateFile(file) {
  if (tplImporting) return;
  const ext = ('.' + (file.name.split('.').pop() || '')).toLowerCase();
  const okExts = ['.docx', '.txt', '.md', '.markdown', '.csv', '.json', '.log', '.xml'];
  if (ext === '.pdf') return toast('暂不支持直接读取 PDF，请另存为 Word（.docx）或 TXT 后再拖入', 'error');
  if (!okExts.includes(ext)) return toast('不支持该格式，请拖入 .docx、.txt 或 .md 文件', 'error');

  tplImporting = true;
  const dz = $('tplDropZone');
  dz?.classList.add('busy');
  $('tplDropTitle').textContent = `正在识别「${file.name}」…`;
  $('tplFileHint').textContent = '正在从文件中提取文字内容，请稍候';
  try {
    const fd = new FormData();
    fd.append('file', file);
    const res = await fetch('/api/templates/import', { method: 'POST', body: fd });
    const r = await res.json();
    if (!r.ok) throw new Error(r.error || '文件识别失败');

    // 导入文件作为新模板草稿，避免覆盖正在查看的旧模板
    state.editTplId = null;
    $('tplEditTitle').textContent = '新建模板（来自文件）';
    $('tplName').value = r.baseName || '';
    $('txtTemplate').value = r.text;
    $('tplSaveState').textContent = `已识别 ${r.chars} 字，尚未保存`;
    syncTplButtons(null);
    $('tplDropTitle').textContent = `已识别「${r.fileName}」`;
    $('tplFileHint').textContent = '文字已填入下方正文，点「保存为新模板」即可加入模板库';
    updateTplCounts();
    scheduleTplPreview(250);
    renderTplList();
    toast(`已识别 ${r.chars} 字，点「保存为新模板」即可添加`, 'success');
  } catch (e) {
    $('tplDropTitle').textContent = '文件识别失败';
    $('tplFileHint').textContent = e.message || String(e);
    toast('识别失败：' + (e.message || e), 'error');
  } finally {
    tplImporting = false;
    dz?.classList.remove('busy');
  }
}

function bindTemplateEvents() {
  if (!$('tplList')) return;
  $('tplList').addEventListener('click', (e) => {
    const it = e.target.closest('[data-tpl-id]');
    if (!it) return;
    const t = tplById(it.dataset.tplId);
    if (t) fillTplEditor(t);
  });
  $('txtTemplate').addEventListener('input', () => {
    updateTplCounts();
    $('tplSaveState').textContent = '有未保存的修改';
    scheduleTplPreview(700);
  });
  $('tplName').addEventListener('input', () => { $('tplSaveState').textContent = '有未保存的修改'; });
  $('tplPreviewFold').addEventListener('toggle', () => {
    if ($('tplPreviewFold').open) previewTpl().catch(() => {});
  });
  $('btnTplPreview').addEventListener('click', (e) => {
    e.preventDefault();
    previewTpl().catch(err => toast('预览失败：' + err.message, 'error'));
  });
  $('btnTplSave').addEventListener('click', () => saveTpl().catch(e => toast('保存失败：' + e.message, 'error')));
  $('btnTplNew').addEventListener('click', () => {
    fillTplEditor(null);
    $('tplName').focus();
  });

  // 上传 / 拖入模板文件自动识别文字
  const tplDz = $('tplDropZone');
  const tplInp = $('tplFileInput');
  if (tplDz && tplInp) {
    tplDz.addEventListener('click', () => { if (!tplImporting) tplInp.click(); });
    tplInp.addEventListener('change', () => {
      const f = tplInp.files && tplInp.files[0];
      if (f) importTemplateFile(f);
      tplInp.value = '';
    });
  }
  for (const zone of [tplDz, $('txtTemplate')].filter(Boolean)) {
    zone.addEventListener('dragover', (e) => {
      e.preventDefault(); e.stopPropagation();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
      tplDz?.classList.add('dragover');
    });
    zone.addEventListener('dragleave', (e) => {
      e.preventDefault(); e.stopPropagation();
      tplDz?.classList.remove('dragover');
    });
    zone.addEventListener('drop', (e) => {
      e.preventDefault(); e.stopPropagation();
      tplDz?.classList.remove('dragover');
      const f = e.dataTransfer?.files?.[0];
      if (f) importTemplateFile(f);
    });
  }
  $('btnTplActivate').addEventListener('click', async () => {
    if (!state.editTplId) return;
    try {
      await post('/api/templates/active', { id: state.editTplId });
      await loadTemplate(state.editTplId);
      toast('已设为当前使用', 'success');
    } catch (e) { toast('设置失败：' + e.message, 'error'); }
  });
  $('btnTplDelete').addEventListener('click', async () => {
    if (!state.editTplId) return;
    const t = tplById(state.editTplId);
    if (!t) return;
    if (!await wbConfirm({
      title: '删除这套模板？',
      subtitle: `模板：${t.name}`,
      body: '删除后不可恢复，已生成的提示词不受影响。',
      okText: '删除', danger: true
    })) return;
    try {
      await del('/api/templates?id=' + encodeURIComponent(t.id));
      state.editTplId = null;
      await loadTemplate();
      toast('模板已删除', 'success');
    } catch (e) { toast('删除失败：' + e.message, 'error'); }
  });
}

/* ---------- 视图切换与事件 ---------- */
function switchView(view) {
  state.view = view;
  document.querySelectorAll('.view').forEach(v => v.classList.add('hidden'));
  $('view-' + view).classList.remove('hidden');
  document.querySelectorAll('.nav-item').forEach(n => n.classList.toggle('active', n.dataset.view === view));
  $('sidebar').classList.remove('open');
  if (location.hash !== '#' + view) history.replaceState(null, '', '#' + view);
  try { localStorage.setItem('zxwb_view', view); } catch {}
  try { post('/api/ui/state', { view }, { timeoutMs: 3000 }).catch(() => {}); } catch {}
  if (view === 'history') loadJobs();
  if (view === 'usage') loadJobs();
  if (view === 'account') {
    loadAccount();
    loadCanvas();
    applyAccountTabUI(state.accountTab);
    if (state.accountTab === 'canvas') loadCanvasList({ silent: true });
  }
  if (view === 'template') loadTemplate();
  if (view === 'story' && window.storyInitView) window.storyInitView();
}

function bindEvents() {
  document.querySelectorAll('.nav-item').forEach(n => n.addEventListener('click', () => switchView(n.dataset.view)));
  $('mobileMenu').addEventListener('click', () => $('sidebar').classList.toggle('open'));
  $('accountChip').addEventListener('click', () => { switchView('account'); loadAccount(); });
  $('btnCollapseSidebar').addEventListener('click', () => {
    const collapsed = document.body.classList.toggle('sidebar-collapsed');
    try { localStorage.setItem('workbench_sidebar_collapsed', collapsed ? '1' : '0'); } catch {}
  });
  $('btnThemeToggle').addEventListener('click', () => {
    const dark = !document.documentElement.classList.contains('dark');
    applyAppearance(dark);
    try { localStorage.setItem('zxwb_appearance', dark ? 'dark' : 'light'); } catch {}
  });
  bindTemplateEvents();
  // 账号设置页签
  document.querySelectorAll('#accountTabs .account-tab').forEach(b => b.addEventListener('click', () => switchAccountTab(b.dataset.atab)));
  // 画布：重命名 / 切换 / 新建 / 列表交互
  $('btnRenameCanvas')?.addEventListener('click', () => {
    const id = state.projectId || state.canvas?.projectId;
    if (!id) return toast('当前还没有绑定画布', 'error');
    if (!state.canvasList.length) loadCanvasList({ silent: true }).then(() => renameWorkbenchCanvas(id));
    else renameWorkbenchCanvas(id);
  });
  const onCanvasRowClick = (e) => {
    const btn = e.target.closest('[data-cact]');
    if (!btn) return;
    const row = btn.closest('[data-cid]');
    const id = row?.dataset.cid;
    if (!id) return;
    if (btn.dataset.cact === 'use') useCanvasById(id);
    else if (btn.dataset.cact === 'rename') {
      if (!state.canvasList.length) loadCanvasList({ silent: true }).then(() => renameWorkbenchCanvas(id));
      else renameWorkbenchCanvas(id);
    }
  };
  $('canvasList')?.addEventListener('click', onCanvasRowClick);
  $('canvasPickList')?.addEventListener('click', onCanvasRowClick);
  $('canvasSearch')?.addEventListener('input', renderCanvasLists);
  $('canvasPickSearch')?.addEventListener('input', renderCanvasLists);
  $('btnCloneCanvasPick')?.addEventListener('click', openCanvasPicker);
  $('btnCanvasPickClose')?.addEventListener('click', closeCanvasPicker);
  $('btnCanvasPickDone')?.addEventListener('click', closeCanvasPicker);
  $('canvasPickModal')?.addEventListener('mousedown', (e) => { if (e.target === $('canvasPickModal')) closeCanvasPicker(); });
  $('btnCanvasPickNew')?.addEventListener('click', () => { closeCanvasPicker(); newWorkbenchCanvas(); });
  $('sidebar')?.addEventListener('click', (e) => { if (e.target.closest('.canvas-info')) openCanvasPicker(); });
  $('btnNewCanvas')?.addEventListener('click', newWorkbenchCanvas);
  $('btnOpenCanvas')?.addEventListener('click', (e) => {
    if (!state.canvas?.webUrl) { e.preventDefault(); toast('当前画布还没有可打开的链接', 'error'); }
  });

  $('btnRefreshJobs').addEventListener('click', loadJobs);
  // 历史记录：视图筛选 / 搜索 / 时间范围 / 批量操作
  $('historyFilterList').addEventListener('click', (e) => {
    const b = e.target.closest('[data-hfilter]');
    if (!b) return;
    state.historyFilter = b.dataset.hfilter;
    state.historySelected.clear();
    renderHistoryFilters();
    renderJobs();
  });
  $('historySearch').addEventListener('input', (e) => {
    state.historyKeyword = e.target.value;
    state.historySelected.clear();
    renderJobs();
  });
  $('historyRange').addEventListener('change', (e) => {
    state.historyRange = e.target.value;
    state.historySelected.clear();
    renderJobs();
  });
  $('btnHistoryBatch').addEventListener('click', () => {
    state.historyBatch = !state.historyBatch;
    state.historySelected.clear();
    renderJobs();
  });
  $('btnHistoryBatchCancel').addEventListener('click', () => {
    state.historyBatch = false;
    state.historySelected.clear();
    renderJobs();
  });
  $('btnHistorySelectAll').addEventListener('click', () => {
    const list = historyJobs();
    const all = list.length && state.historySelected.size >= list.length;
    state.historySelected = all ? new Set() : new Set(list.map(j => j.id));
    renderJobs();
  });
  $('btnHistoryDownload').addEventListener('click', () => {
    const picked = historyJobs().filter(j => state.historySelected.has(j.id) && j.outputFile);
    if (!picked.length) return toast('选中的记录没有可下载的视频', 'error');
    picked.forEach((j, i) => setTimeout(() => {
      const a = document.createElement('a');
      a.href = j.outputFile;
      a.download = '';
      document.body.appendChild(a);
      a.click();
      a.remove();
    }, i * 400));
  });
  $('btnHistoryDelete').addEventListener('click', async () => {
    const ids = [...state.historySelected];
    if (!ids.length) return;
    const ok = await wbConfirm({ title: `删除选中的 ${ids.length} 条记录？`, body: '仅从本机任务历史中移除这些记录。', okText: '删除', danger: true });
    if (!ok) return;
    for (const id of ids) await post('/api/jobs/delete', { id });
    state.historySelected.clear();
    loadJobs();
  });
  $('jobsList').addEventListener('change', (e) => {
    const pick = e.target.closest('[data-pick]');
    if (!pick) return;
    if (pick.checked) state.historySelected.add(pick.dataset.pick);
    else state.historySelected.delete(pick.dataset.pick);
    renderJobs();
  });
  $('jobsList').addEventListener('click', async (e) => {
    const delBtn = e.target.closest('[data-del]');
    const refreshBtn = e.target.closest('[data-refresh]');
    const reuseBtn = e.target.closest('[data-reuse]');
    if (delBtn) {
      const ok = await wbConfirm({ title: '删除这条任务记录？', body: '仅从本机任务历史中移除该条记录。', okText: '删除', danger: true });
      if (!ok) return;
      await post('/api/jobs/delete', { id: delBtn.dataset.del });
      state.historySelected.delete(delBtn.dataset.del);
      loadJobs();
    } else if (refreshBtn) {
      toast('正在查询状态…');
      const r = await post('/api/jobs/status', { submitId: refreshBtn.dataset.refresh });
      if (r.done || r.failed) toast(r.done ? '生成完成' : '生成失败', r.done ? 'success' : 'error');
      loadJobs();
    } else if (reuseBtn) {
      const j = state.jobs.find(x => x.id === reuseBtn.dataset.reuse);
      if (!j) return;
      switchView('clone');
      if (window.restoreCloneJob) window.restoreCloneJob(j);
      if (window.showCloneResult) window.showCloneResult(j);
    }
  });
  $('railList').addEventListener('click', (e) => {
    const card = e.target.closest('[data-rail-id]');
    if (!card) return;
    state.activeJobId = card.dataset.railId;
    const j = state.jobs.find(x => x.id === state.activeJobId);
    switchView('clone');
    renderRail();
    if (j && window.showCloneResult) {
      if (window.restoreCloneJob) window.restoreCloneJob(j);
      window.showCloneResult(j);
    }
  });
  $('btnRailAll').addEventListener('click', () => switchView('history'));
  $('btnRailNew').addEventListener('click', () => {
    if (window.newCloneTask) window.newCloneTask();
    else toast('请稍候再试', 'error');
  });
  // 切换即梦账号
  let authSwitchTimer = null;
  const closeAuthSwitchModal = async (cancelRemote) => {
    if (authSwitchTimer) { clearInterval(authSwitchTimer); authSwitchTimer = null; }
    $('authSwitchModal')?.classList.add('hidden');
    if (cancelRemote) { try { await post('/api/auth/switch/cancel'); } catch {} }
    await loadAccount();
  };
  async function beginAuthFlow(isSwitch) {
    $('authSwitchModal').classList.remove('hidden');
    $('authSwitchStatus').textContent = isSwitch ? '正在发起新账号授权，请稍候…' : '正在发起授权，请稍候…';
    $('authSwitchCodeWrap').classList.add('hidden');
    $('authSwitchOpenLink').setAttribute('href', '#');
    if (isSwitch) {
      // 切换期间旧账号已失效：先清掉界面上的旧昵称与积分，避免把上一个账号的数据留在页面上
      state.account = null;
      $('accountName').textContent = '切换中…';
      $('creditsText').textContent = '-- 积分';
      $('authDot').className = 'dot';
      renderAccountDetail(null);
    }
    try {
      const r = await post(isSwitch ? '/api/auth/switch/start' : '/api/auth/login');
      if (r.directSuccess) {
        closeAuthSwitchModal(false);
        await loadAccount(); await loadCanvas(); await loadModels(true);
        return toast(isSwitch ? '已切换并登录成功' : '授权成功', 'success');
      }
      if (!r.ok || !r.verificationUrl) throw new Error(r.error || '未获取到授权链接');
      $('authSwitchOpenLink').setAttribute('href', r.verificationUrl);
      if (r.userCode) {
        $('authSwitchCodeWrap').classList.remove('hidden');
        $('authSwitchCode').textContent = r.userCode;
      }
      $('authSwitchStatus').textContent = isSwitch ? '等待你在浏览器/手机上确认授权（请确认授权的是新账号）…' : '等待你在浏览器/手机上确认授权…';
      if (authSwitchTimer) clearInterval(authSwitchTimer);
      authSwitchTimer = setInterval(async () => {
        try {
          const st = await api('/api/auth/switch/status');
          if (st.state === 'success') {
            clearInterval(authSwitchTimer); authSwitchTimer = null;
            state.projectId = st.projectId || null;
            $('authSwitchModal').classList.add('hidden');
            await loadAccount();
            await loadCanvas();
            await loadModels(true);
            // 刚切换完成时即梦侧会员/积分可能延迟生效，稍后再同步一次
            setTimeout(() => { loadAccount(); }, 1200);
            setTimeout(() => { loadAccount(); }, 3500);
            toast((isSwitch ? '已切换到账号：' : '授权成功：') + (st.account?.displayName || '已登录账号'), 'success');
          } else if (st.state === 'error') {
            clearInterval(authSwitchTimer); authSwitchTimer = null;
            $('authSwitchStatus').textContent = '授权未完成：' + (st.error || '已取消或超时');
            toast((isSwitch ? '切换未完成：' : '授权未完成：') + (st.error || ''), 'error');
          }
        } catch {}
      }, 2000);
    } catch (e) {
      $('authSwitchStatus').textContent = '发起失败：' + (e.message || e);
      toast((isSwitch ? '发起切换失败：' : '发起授权失败：') + (e.message || e), 'error');
    }
  }
  $('btnAuthSwitch')?.addEventListener('click', async () => {
    const ok = await wbConfirm({
      title: '切换到其他即梦账号？',
      subtitle: '当前账号：' + (state.account?.displayName || '未登录'),
      body: '确认后将发起新账号授权：授权期间当前登录会暂时失效，你在浏览器或手机 App 上用新账号确认后，工作台会自动登录新账号并绑定新账号的画布。',
      okText: '继续切换'
    });
    if (!ok) return;
    beginAuthFlow(true);
  });
  $('btnAuthSwitchClose')?.addEventListener('click', () => closeAuthSwitchModal(false));
  $('btnAuthSwitchCancel')?.addEventListener('click', () => closeAuthSwitchModal(true));
  $('authSwitchModal')?.addEventListener('mousedown', (e) => { if (e.target === $('authSwitchModal')) closeAuthSwitchModal(true); });
  $('btnAuthLogin').addEventListener('click', () => beginAuthFlow(false));

  $('btnCloseApproval').addEventListener('click', cancelApproval);
  $('btnCancelApproval').addEventListener('click', cancelApproval);
  $('approvalModal').addEventListener('mousedown', (e) => { if (e.target === $('approvalModal')) cancelApproval(); });
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!$('approvalModal').classList.contains('hidden')) cancelApproval();
    else if (!$('canvasPickModal')?.classList.contains('hidden')) closeCanvasPicker();
  });
  $('btnApprove').addEventListener('click', () => {
    const ceiling = $('approvalCeiling')?.value;
    const p = state.pendingApproval;
    $('approvalModal').classList.add('hidden');
    if (!p) return;
    if (window.submitClone) window.submitClone(ceiling ? Number(ceiling) : null, p.submitId);
  });
}

window.wbConfirm = wbConfirm;
window.jobStatusText = jobStatusText;
window.fmtTime = fmtTime;
window.loadModels = loadModels;
window.switchAccountTab = switchAccountTab;
window.refreshCloneCanvasBar = refreshCloneCanvasBar;
window.openCanvasPicker = openCanvasPicker;

if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', init);
else init();
