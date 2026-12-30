/* 左西视频工作台 · 消耗记录（参照左西视觉工作台） */
(function () {
  const PAGE_SIZE = 20;
  const st = {
    tab: 'summary',       // summary | trend | detail
    range: 'all',         // all | today | 7 | 30
    status: 'all',        // all | done | failed | running
    feature: 'all',       // all | clone | depth
    detailDate: null,
    page: 1,
    expandedId: null
  };
  window.usageState = st;

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

  function tsOf(v) {
    if (!v) return 0;
    const n = typeof v === 'number' ? v : Date.parse(String(v));
    return Number.isFinite(n) ? n : 0;
  }
  function dateKeyOf(v) {
    const t = tsOf(v);
    if (!t) return '—';
    const d = new Date(t);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }
  function timeOf(v) {
    const t = tsOf(v);
    if (!t) return '';
    const d = new Date(t);
    const p = (n) => String(n).padStart(2, '0');
    return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  }
  const fullTime = (v) => `${dateKeyOf(v)} ${timeOf(v)}`;
  const shortId = (id) => String(id || '').replace(/[^0-9a-zA-Z]/g, '').slice(-8) || '—';
  const fmtCredits = (n) => (typeof n === 'number' && Number.isFinite(n))
    ? (Number.isInteger(n) ? String(n) : n.toFixed(2))
    : '—';
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const featureOf = (j) => (j.feature === 'depth' ? 'depth' : 'clone');
  const featureName = (j) => (j.feature === 'depth' ? '深度/白膜提取' : '爆款视频复刻');
  function statusOf(j) {
    if (j.status === 'done') return 'done';
    if (j.status === 'failed') return 'failed';
    return 'running';
  }
  const statusLabel = (s) => (s === 'done' ? '成功' : s === 'failed' ? '失败' : '进行中');
  const modeLabel = (j) => {
    if (j.feature === 'depth') return '深度提取';
    const m = j.mode || '';
    if (m === 'first_last_frame') return '首尾帧';
    if (m === 'm2v') return '多模态参考';
    if (m === 'object_swap') return '物体替换';
    if (m === 'motion_transfer') return '动作迁移';
    if (m === 'creative_recast') return '创意复刻';
    return m || '—';
  };
  const friendlyErr = (e) => {
    if (!e) return '';
    const text = typeof friendlyToastText === 'function' ? friendlyToastText(e) : String(e);
    return String(text || '').slice(0, 300);
  };

  function allJobs() {
    const list = (typeof state !== 'undefined' && Array.isArray(state.jobs)) ? state.jobs : [];
    return list.slice().sort((a, b) => tsOf(b.createdAt) - tsOf(a.createdAt));
  }

  function filteredJobs() {
    const now = Date.now();
    const dayStart = new Date(now);
    dayStart.setHours(0, 0, 0, 0);
    return allJobs().filter((j) => {
      const t = tsOf(j.createdAt);
      if (st.status !== 'all' && statusOf(j) !== st.status) return false;
      if (st.feature !== 'all' && featureOf(j) !== st.feature) return false;
      if (st.range === 'today' && t < dayStart.getTime()) return false;
      if (st.range === '7' && t < now - 7 * 864e5) return false;
      if (st.range === '30' && t < now - 30 * 864e5) return false;
      return true;
    });
  }

  function dayRowsOf(list) {
    const map = new Map();
    for (const j of list) {
      const key = dateKeyOf(j.createdAt);
      let row = map.get(key);
      if (!row) {
        row = { date: key, amount: 0, taskCount: 0, done: 0, failed: 0, running: 0, clips: 0, successRate: null };
        map.set(key, row);
      }
      row.taskCount += 1;
      if (j.status === 'done') {
        row.done += 1;
        row.amount += num(j.credits) ?? 0;
        if (j.outputFile) row.clips += 1;
      } else if (j.status === 'failed') row.failed += 1;
      else row.running += 1;
    }
    const rows = [...map.values()].sort((a, b) => b.date.localeCompare(a.date));
    for (const r of rows) {
      const terminal = r.done + r.failed;
      r.successRate = terminal > 0 ? (r.done / terminal) * 100 : null;
    }
    return rows;
  }

  function csvCell(v) {
    const s = v == null ? '' : String(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }

  function exportCsv() {
    const list = filteredJobs();
    const head = ['任务ID', '创建时间', '功能', '模式', '模型', '结果', '使用账号', '消耗积分', '备注'];
    const lines = [head.join(',')];
    for (const j of list) {
      const c = j.status === 'done' ? num(j.credits) : null;
      lines.push([
        j.id, fullTime(j.createdAt), featureName(j), modeLabel(j), j.model || '—',
        statusLabel(statusOf(j)), j.account || '—', c == null ? '' : c,
        friendlyErr(j.error) || (j.creditsEstimated ? '积分按报价估算' : '')
      ].map(csvCell).join(','));
    }
    const blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `消耗明细-${dateKeyOf(Date.now())}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function renderTrendSvg(rows) {
    if (!rows.length) return '<div class="usage-empty">暂无消耗数据</div>';
    const data = rows.slice().reverse();
    const W = 760, H = 220, L = 48, R = 34, T = 14, B = 34;
    const cw = W - L - R, ch = H - T - B;
    const maxAmt = Math.max(1, ...data.map((d) => d.amount));
    const maxCnt = Math.max(1, ...data.map((d) => d.taskCount));
    const step = cw / data.length;
    const bw = Math.min(24, Math.max(8, step * 0.46));
    const xAt = (i) => L + step * (i + 0.5);
    const yAmt = (v) => T + ch - (v / maxAmt) * ch;
    const yCnt = (v) => T + ch - (v / maxCnt) * ch;

    let grid = '';
    for (let k = 0; k <= 4; k++) {
      const y = T + (ch * k) / 4;
      grid += `<line x1="${L}" y1="${y}" x2="${W - R}" y2="${y}" stroke="var(--divider-warm)" stroke-dasharray="3 3"/>`;
      grid += `<text x="${L - 8}" y="${y + 4}" text-anchor="end" font-size="10" fill="var(--muted)">${fmtCredits(maxAmt * (1 - k / 4))}</text>`;
      grid += `<text x="${W - R + 8}" y="${y + 4}" text-anchor="start" font-size="10" fill="var(--muted)">${Math.round(maxCnt * (1 - k / 4))}</text>`;
    }
    let bars = '', xlabels = '', pts = [];
    data.forEach((d, i) => {
      const x = xAt(i);
      const y = yAmt(d.amount);
      const h = Math.max(0, T + ch - y);
      const tip = `${d.date}：消耗 ${fmtCredits(d.amount)} 积分 · ${d.taskCount} 个任务`;
      bars += `<rect x="${x - bw / 2}" y="${y}" width="${bw}" height="${h}" rx="4" fill="var(--gold)" opacity=".88"><title>${esc(tip)}</title></rect>`;
      pts.push(`${x},${yCnt(d.taskCount)}`);
      if (data.length <= 12 || i % Math.ceil(data.length / 10) === 0) {
        xlabels += `<text x="${x}" y="${H - 12}" text-anchor="middle" font-size="10" fill="var(--muted)">${esc(d.date.slice(5))}</text>`;
      }
    });
    return `<svg class="usage-trend" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="消耗趋势图">
      ${grid}${bars}
      <polyline points="${pts.join(' ')}" fill="none" stroke="var(--gold-brown)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
      ${pts.map((p, i) => `<circle cx="${p.split(',')[0]}" cy="${p.split(',')[1]}" r="3" fill="var(--gold-brown)"><title>${esc(data[i].date)}：${data[i].taskCount} 个任务</title></circle>`).join('')}
      ${xlabels}
    </svg>`;
  }

  function summaryHtml(list, rows, total) {
    return `<div class="usage-card">
      <div class="usage-card-head">
        <div><h2>总体消耗</h2><p>按日期汇总每日任务与消耗</p></div>
        <span class="usage-count">${rows.length} 天</span>
      </div>
      <div class="usage-table-wrap">
        <table class="usage-table">
          <thead><tr>
            <th class="left">日期</th><th class="right">消耗积分</th><th class="right">任务数</th>
            <th class="right">成功</th><th class="right">失败 / 进行中</th><th class="right">成片</th>
            <th class="right">成功率</th><th class="right">操作</th>
          </tr></thead>
          <tbody>
            ${rows.length ? rows.map((d) => `<tr class="${st.detailDate === d.date ? 'selected' : ''}">
              <td class="mono left">${esc(d.date)}</td>
              <td class="right usage-amt"><span class="usage-coin">◉</span> ${fmtCredits(d.amount)}</td>
              <td class="right">${d.taskCount}</td>
              <td class="right usage-ok">${d.done}</td>
              <td class="right usage-bad">${d.failed + d.running}</td>
              <td class="right">${d.clips}</td>
              <td class="right">${d.successRate == null ? '—' : d.successRate.toFixed(d.successRate >= 10 ? 0 : 1) + '%'}</td>
              <td class="right"><button class="btn btn-soft btn-sm" type="button" data-usage-date="${esc(d.date)}">查看明细</button></td>
            </tr>`).join('') : `<tr><td colspan="8" class="usage-empty">筛选范围内还没有消耗记录</td></tr>`}
          </tbody>
        </table>
      </div>
    </div>`;
  }

  function trendHtml(rows) {
    return `<div class="usage-card">
      <div class="usage-card-head">
        <div><h2>消耗趋势</h2><p>柱形为消耗积分，折线为任务数</p></div>
        <div class="usage-legend">
          <span><i class="usage-lg-bar"></i>消耗积分</span>
          <span><i class="usage-lg-line"></i>任务数</span>
        </div>
      </div>
      <div class="usage-trend-wrap">${renderTrendSvg(rows)}</div>
    </div>`;
  }

  function detailHtml(list) {
    const detailRows = st.detailDate ? list.filter((j) => dateKeyOf(j.createdAt) === st.detailDate) : list;
    const pageCount = Math.max(1, Math.ceil(detailRows.length / PAGE_SIZE));
    const safePage = Math.min(st.page, pageCount);
    const rows = detailRows.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);
    return `<div class="usage-card">
      <div class="usage-card-head">
        <div><h2>消耗明细</h2><p>${st.detailDate ? `仅显示 ${esc(st.detailDate)} 的任务` : '每条任务一条，含成功 / 失败 / 进行中'}</p></div>
        <span class="usage-count">共 ${detailRows.length} 条</span>
      </div>
      <div class="usage-table-wrap">
        <table class="usage-table usage-detail-table">
          <thead><tr>
            <th class="left">任务 ID</th><th class="left">素材</th><th class="left">功能</th>
            <th class="left">模型</th><th class="left">结果</th><th class="left">创建时间</th>
            <th class="left">使用账号</th><th class="right">消耗</th><th class="right">操作</th>
          </tr></thead>
          <tbody>
            ${rows.length ? rows.map((j) => {
              const s = statusOf(j);
              const c = j.status === 'done' ? num(j.credits) : null;
              const thumb = j.outputFile
                ? `<span class="usage-thumb-wrap"><video class="usage-thumb" src="${esc(j.outputFile)}" muted preload="metadata"></video><i class="usage-thumb-play">▶</i></span>`
                : '<div class="usage-thumb usage-thumb-empty">—</div>';
              const expanded = st.expandedId === j.id ? `<tr class="usage-expand"><td colspan="9">
                <div>完整任务 ID：${esc(j.id)}</div>
                <div>模式：${esc(modeLabel(j))} · 分辨率：${esc(j.resolution || '—')} · 时长：${esc(j.duration ? j.duration + ' 秒' : '随原片')}</div>
                <div>成片：${j.outputFile ? 1 : 0} · 授权上限：${esc(j.creditCeiling ?? '—')} 积分 · 更新：${esc(fullTime(j.updatedAt))}</div>
                ${j.error ? `<div class="usage-err">失败原因：${esc(friendlyErr(j.error))}</div>` : ''}
                ${j.creditsEstimated ? '<div>说明：积分按即梦报价估算，实际扣费以即梦账单为准</div>' : ''}
              </td></tr>` : '';
              return `<tr>
                <td class="mono left">${esc(shortId(j.id))}</td>
                <td class="left">${thumb}</td>
                <td class="left">${esc(featureName(j))}</td>
                <td class="left usage-model" title="${esc(j.model || '')}">${esc(j.model || '—')}</td>
                <td class="left"><span class="usage-status ${s}">${statusLabel(s)}</span></td>
                <td class="mono left">${esc(fullTime(j.createdAt))}</td>
                <td class="left">${esc(j.account || '—')}</td>
                <td class="right usage-amt">${c == null ? '—' : `<span class="usage-coin">◉</span> ${fmtCredits(c)}`}</td>
                <td class="right"><button class="btn btn-soft btn-sm" type="button" data-usage-expand="${esc(j.id)}">${st.expandedId === j.id ? '收起' : '详情'}</button></td>
              </tr>${expanded}`;
            }).join('') : '<tr><td colspan="9" class="usage-empty">没有匹配的消耗明细</td></tr>'}
          </tbody>
        </table>
      </div>
      <div class="usage-pager">
        <span>共 ${detailRows.length} 条</span>
        <div class="usage-pager-btns">
          <button class="btn btn-soft btn-sm" type="button" data-usage-page="${safePage - 1}" ${safePage <= 1 ? 'disabled' : ''}>上一页</button>
          <span>${safePage} / ${pageCount}</span>
          <button class="btn btn-soft btn-sm" type="button" data-usage-page="${safePage + 1}" ${safePage >= pageCount ? 'disabled' : ''}>下一页</button>
        </div>
      </div>
    </div>`;
  }

  function renderUsage() {
    const box = $('usagePage');
    if (!box) return;
    const list = filteredJobs();
    const rows = dayRowsOf(list);
    const total = rows.reduce((s, r) => s + r.amount, 0);
    const features = [...new Set(allJobs().map(featureName))];

    box.innerHTML = `
      <div class="usage-hero">
        <div>
          <h1><span class="usage-gold">消耗</span> 记录</h1>
          <p>按日期汇总每日消耗，下方可查看每条任务的消耗明细</p>
        </div>
        <div class="usage-hero-right">
          <div class="usage-total">
            <span>累计总消耗</span>
            <b><span class="usage-coin">◉</span> ${fmtCredits(total)} 积分</b>
          </div>
          <button class="btn btn-soft btn-sm" id="btnUsageExport" type="button">导出记录</button>
        </div>
      </div>

      <div class="usage-filters">
        <select class="usage-select" id="usageFeature" aria-label="功能">
          <option value="all">全部功能</option>
          ${features.map((f) => `<option value="${f === '深度/白膜提取' ? 'depth' : 'clone'}" ${st.feature === (f === '深度/白膜提取' ? 'depth' : 'clone') ? 'selected' : ''}>${esc(f)}</option>`).join('')}
        </select>
        <select class="usage-select" id="usageRange" aria-label="日期范围">
          <option value="all" ${st.range === 'all' ? 'selected' : ''}>全部日期</option>
          <option value="today" ${st.range === 'today' ? 'selected' : ''}>今天</option>
          <option value="7" ${st.range === '7' ? 'selected' : ''}>近 7 天</option>
          <option value="30" ${st.range === '30' ? 'selected' : ''}>近 30 天</option>
        </select>
        <select class="usage-select" id="usageStatus" aria-label="状态">
          <option value="all" ${st.status === 'all' ? 'selected' : ''}>全部状态</option>
          <option value="done" ${st.status === 'done' ? 'selected' : ''}>成功</option>
          <option value="failed" ${st.status === 'failed' ? 'selected' : ''}>失败</option>
          <option value="running" ${st.status === 'running' ? 'selected' : ''}>进行中</option>
        </select>
        ${st.detailDate ? `<button class="usage-date-tag" type="button" data-usage-cleardate="1">${esc(st.detailDate)} ×</button>` : ''}
        <span class="usage-filter-count">共 ${list.length} 条任务 · ${rows.length} 天</span>
      </div>

      <div class="usage-tabs" role="tablist">
        ${[['summary', '总体消耗'], ['trend', '消耗趋势'], ['detail', '消耗明细']].map(([k, label]) =>
          `<button class="usage-tab ${st.tab === k ? 'active' : ''}" type="button" data-usage-tab="${k}">${label}</button>`).join('')}
      </div>

      ${st.tab === 'summary' ? summaryHtml(list, rows, total) : st.tab === 'trend' ? trendHtml(rows) : detailHtml(list)}

      <p class="usage-note">说明：积分来自即梦实时报价与生成结果回传，实际扣费以即梦账单为准；失败或进行中的任务不累计消耗，深度提取等免费工序记 0 积分。</p>
    `;
  }
  window.renderUsage = renderUsage;

  function bindUsageEvents() {
    const box = $('usagePage');
    if (!box) return;
    box.addEventListener('click', (e) => {
      const btn = e.target.closest('button');
      if (!btn) return;
      if (btn.id === 'btnUsageExport') { exportCsv(); return; }
      if (btn.dataset.usageTab) { st.tab = btn.dataset.usageTab; st.page = 1; renderUsage(); return; }
      if (btn.dataset.usageDate) {
        st.detailDate = st.detailDate === btn.dataset.usageDate ? null : btn.dataset.usageDate;
        st.tab = 'detail'; st.page = 1; st.expandedId = null; renderUsage(); return;
      }
      if (btn.dataset.usageCleardate) { st.detailDate = null; st.page = 1; renderUsage(); return; }
      if (btn.dataset.usageExpand) {
        st.expandedId = st.expandedId === btn.dataset.usageExpand ? null : btn.dataset.usageExpand;
        renderUsage(); return;
      }
      if (btn.dataset.usagePage) {
        const p = Number(btn.dataset.usagePage);
        if (Number.isFinite(p) && p >= 1) { st.page = p; st.expandedId = null; renderUsage(); }
      }
    });
    box.addEventListener('change', (e) => {
      const el = e.target;
      if (el.id === 'usageFeature') st.feature = el.value;
      else if (el.id === 'usageRange') st.range = el.value;
      else if (el.id === 'usageStatus') st.status = el.value;
      else return;
      st.page = 1; st.detailDate = null; st.expandedId = null;
      renderUsage();
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bindUsageEvents);
  else bindUsageEvents();
})();
