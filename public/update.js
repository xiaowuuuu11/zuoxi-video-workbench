/* 左西视频工作台 · 版本检测与一键自动更新（带进度、可最小化/取消） */
(function () {
  const $ = (id) => document.getElementById(id);
  const CACHE_KEY = 'zxwb_update_check';
  const DISMISS_KEY = 'zxwb_dismiss_update';
  const HIDE_BANNER_KEY = 'zxwb_hide_banner';
  const CACHE_TTL = 30 * 60 * 1000;
  let updateInfo = null;
  let checking = false;

  // 桌面版（Electron 壳）里更新由壳接管：检查/下载/安装都走原生弹窗，
  // 页面自身的 run.bat 式 web 更新流程整体停用
  const IS_DESKTOP = !!(window.zuoxiDesktop && window.zuoxiDesktop.checkUpdate);

  // 更新任务前端状态
  const upd = {
    active: false,
    phase: 'idle',        // idle | running | restarting | failed | done
    oldVersion: '',
    version: '',
    status: null,
    startedAt: 0,
    lastReceived: -1,
    lastReceivedAt: 0,
    pollTimer: null,
    tickTimer: null,
    waitingRestart: false,
    miniDismissed: false,
    requestSeq: 0
  };

  function showToast(msg, type) {
    try {
      if (typeof window.toast === 'function') return window.toast(msg, type);
    } catch {}
    const wrap = $('toastWrap');
    if (!wrap) return;
    const el = document.createElement('div');
    el.className = 'toast ' + (type || '');
    el.textContent = msg;
    wrap.appendChild(el);
    setTimeout(() => el.remove(), 4200);
  }

  function setVersion(v) {
    const text = 'v' + String(v || '').replace(/^v/i, '');
    const el = $('versionText');
    if (el) el.textContent = text;
    const brand = $('brandVersion');
    if (brand && v) brand.textContent = text;
  }

  function escHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function formatInline(s) {
    return escHtml(s)
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/`([^`]+)`/g, '<code>$1</code>');
  }

  // 后端 / 内部改动特征，不出现在用户界面
  const INTERNAL_RE = /(后端|服务端|server\.js|接口|\bAPI\b|数据库|重构|性能|依赖|缓存|打包|部署|脚本|日志|进程|checksum|SHA256|内部实现|代码结构|单元测试|^(fix|chore|refactor|build|ci)[(:])/i;
  const USER_VISIBLE_RE = /(界面|页面|弹窗|按钮|模板|模型|提示词|上传|下载|预览|快捷方式|自动更新|报价|功能|体验|参数|模式)/;

  // 将 Release 正文解析为「功能更新」条目，屏蔽后端 / 内部改动
  function parseReleaseNotes(raw) {
    const lines = String(raw || '').replace(/\r\n/g, '\n').split('\n');
    // 若发版说明按「功能更新 / 内部优化」分区，只取功能更新区块
    let section = null;
    const featureLines = [];
    for (const line of lines) {
      const t = line.trim();
      const h = t.match(/^#{1,6}\s*(.+)$/);
      const bracket = t.match(/^[【\[]\s*(.+?)\s*[】\]]\s*$/);
      const title = h ? h[1].trim() : bracket ? bracket[1].trim() : null;
      if (title) {
        if (/功能更新|新增功能|用户功能|新功能/.test(title)) { section = 'features'; continue; }
        if (/内部|后端|技术|优化|修复|改动|变更|其他/.test(title)) { section = 'other'; continue; }
        continue; // 首行版本标题等
      }
      if (section === 'features') featureLines.push(line);
    }

    const hasFeatureSection = featureLines.length > 0;
    const srcLines = hasFeatureSection ? featureLines : lines;
    const items = [];
    let buf = [];
    const flush = () => {
      const t = buf.join(' ').trim();
      if (t) items.push(t);
      buf = [];
    };
    for (let i = 0; i < srcLines.length; i++) {
      let line = srcLines[i].trim();
      if (!line) { flush(); continue; }
      if (!hasFeatureSection && i < 3 && !items.length && !buf.length &&
          (/^#{1,3}\s/.test(line) || /[vV]?\d+\.\d+\.\d+\s*$/.test(line))) continue;
      const m = line.match(/^(?:[-*+]|\d+[.)])\s+(.+)$/);
      if (m) { flush(); items.push(m[1].trim()); continue; }
      line = line.replace(/^#{1,6}\s+/, '').trim();
      if (line) buf.push(line);
    }
    flush();
    const filtered = hasFeatureSection ? items : items.filter(n => !(INTERNAL_RE.test(n) && !USER_VISIBLE_RE.test(n)));
    return filtered.slice(0, 24);
  }

  function showBanner(info) {
    const banner = $('updateBanner');
    if (!banner) return;
    const hidden = sessionStorage.getItem(HIDE_BANNER_KEY) || '';
    if (hidden === info.latestVersion || !info.updateAvailable) {
      banner.classList.add('hidden');
      return;
    }
    $('updateBannerText').textContent = `发现新版本 v${info.latestVersion}（当前 v${info.currentVersion}），点击即可自动下载并替换`;
    const link = $('updateBannerLink');
    if (link) link.href = info.htmlUrl || '#';
    banner.classList.remove('hidden');
    $('btnCheckUpdate')?.classList.add('has-update');
    $('btnBrandUpdate')?.classList.add('has-update');
  }

  function closeVersionModal() {
    $('versionModal')?.classList.add('hidden');
  }

  function showVersionModal(info, force) {
    const modal = $('versionModal');
    if (!modal || !info || !info.ok || !info.updateAvailable) return;
    if (upd.active && (upd.phase === 'running' || upd.phase === 'restarting')) return;
    if (!force && sessionStorage.getItem(DISMISS_KEY) === info.latestVersion) return;
    $('versionModalSub').textContent = '工作台有新版本可用，建议更新以获得最新功能与修复';
    const date = info.publishedAt ? String(info.publishedAt).slice(0, 10) : '';
    const size = info.asset?.size ? fmtBytes(info.asset.size) : '';
    $('versionBadges').innerHTML =
      `<span class="version-badge">当前 v${escHtml(info.currentVersion)}</span>` +
      `<span class="version-arrow">→</span>` +
      `<span class="version-badge new">v${escHtml(info.latestVersion)}</span>` +
      (date ? `<span class="version-badge muted">发布于 ${escHtml(date)}</span>` : '') +
      (size ? `<span class="version-badge muted">安装包 ${escHtml(size)}</span>` : '') +
      (!info.canApply ? `<span class="version-badge muted">需通过 run.bat 启动以启用自动更新</span>` : '');
    const notes = parseReleaseNotes(info.releaseNotes);
    $('versionNotes').innerHTML = notes.length
      ? notes.map(n => `<li>${formatInline(n)}</li>`).join('')
      : '<li>优化了功能体验并修复了已知问题，详情可查看 GitHub 更新说明</li>';
    modal.classList.remove('hidden');
    $('btnCheckUpdate')?.classList.add('has-update');
    $('btnBrandUpdate')?.classList.add('has-update');
  }

  async function checkUpdate(manual) {
    if (checking) return;
    checking = true;
    const btn = $('btnCheckUpdate');
    if (btn) btn.title = '正在检查更新…';
    try {
      const r = await fetch('/api/update/check', { cache: 'no-store' });
      const info = await r.json();
      updateInfo = info;
      setVersion(info.currentVersion);
      if (info.ok) {
        sessionStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), info }));
        showBanner(info);
        showVersionModal(info, !!manual);
        if (manual && !info.updateAvailable) showToast(`当前已是最新版本 v${info.currentVersion}`, 'success');
      } else if (manual) {
        showToast('检查更新失败：' + (info.error || '无法连接 GitHub'), 'error');
      }
      return info;
    } catch (e) {
      if (manual) showToast('检查更新失败：' + e.message, 'error');
      return null;
    } finally {
      checking = false;
      if (btn) btn.title = '检查是否有新版本';
    }
  }

  /* ---------------- 进度弹窗与后台进度条 ---------------- */

  function fmtBytes(n) {
    n = Number(n) || 0;
    if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
    if (n >= 1024) return (n / 1024).toFixed(0) + ' KB';
    return n + ' B';
  }
  function fmtSpeed(n) {
    n = Number(n) || 0;
    if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB/s';
    if (n >= 1024) return (n / 1024).toFixed(0) + ' KB/s';
    return n + ' B/s';
  }
  function fmtDuration(sec) {
    sec = Math.max(0, Math.floor(sec));
    if (sec < 60) return sec + ' 秒';
    return Math.floor(sec / 60) + ' 分 ' + String(sec % 60).padStart(2, '0') + ' 秒';
  }
  function elapsedSec() {
    return Math.max(0, (Date.now() - (upd.startedAt || Date.now())) / 1000);
  }
  function setHidden(el, hidden) { if (el) el.classList.toggle('hidden', !!hidden); }

  function showOverlay() {
    const mask = $('updateOverlay');
    if (mask) mask.classList.remove('hidden');
  }
  function showMini(text) {
    const mini = $('updMini');
    if (!mini) return;
    $('updMiniText').textContent = text || '正在更新…';
    mini.classList.remove('hidden');
  }
  function hideMini() { $('updMini')?.classList.add('hidden'); }

  function minimizeOverlay() {
    if (!upd.active || upd.phase === 'failed' || upd.phase === 'done') { closeOverlay(); return; }
    $('updateOverlay')?.classList.add('hidden');
    upd.miniDismissed = false;
    showMini('正在更新…');
    renderProgress(upd.status || {});
    showToast('更新将在后台继续，可点击右下角进度查看');
  }

  function closeOverlay() {
    stopAllTimers();
    $('updateOverlay')?.classList.add('hidden');
    hideMini();
    upd.active = false;
    upd.phase = 'idle';
    upd.waitingRestart = false;
  }

  function barSet(determinate, percent, barError) {
    const bar = $('updBar');
    const fill = $('updBarFill');
    if (!bar || !fill) return;
    bar.classList.toggle('indeterminate', !determinate);
    bar.classList.toggle('error', !!barError);
    if (determinate) fill.style.width = Math.max(0, Math.min(100, percent)) + '%';
    else fill.style.width = '38%';
  }

  function renderProgress(st) {
    st = st || upd.status || {};
    const title = $('updTitle');
    const sub = $('updSub');
    const icon = $('updIcon');
    const stageEl = $('updStage');
    const pctEl = $('updPercent');
    const detail = $('updDetail');
    const errEl = $('updError');
    const tip = $('updTip');
    const btnMin = $('btnUpdMin');
    const btnCancel = $('btnUpdCancel');
    const btnRetry = $('btnUpdRetry');
    const btnDone = $('btnUpdDone');
    const manual = $('updManualLink');

    const ver = upd.version || st.version || '';
    if (sub) sub.textContent = upd.oldVersion ? `v${upd.oldVersion} → v${ver}` : (ver ? `目标版本 v${ver}` : '');
    if (manual && updateInfo?.htmlUrl) manual.href = updateInfo.htmlUrl;

    // 失败
    if (upd.phase === 'failed' || st.state === 'failed') {
      if (title) title.textContent = '更新失败';
      if (icon) { icon.textContent = '!'; icon.classList.add('danger'); }
      if (stageEl) stageEl.textContent = '更新未能完成';
      if (pctEl) pctEl.textContent = '';
      barSet(true, 100, true);
      if (detail) detail.textContent = '你的当前版本和配置未受影响，可重试或手动下载安装包。';
      if (errEl) { errEl.textContent = st.error || upd.error || '未知错误'; errEl.classList.remove('hidden'); }
      if (tip) tip.classList.add('hidden');
      setHidden(btnMin, true); setHidden(btnCancel, true);
      setHidden(btnRetry, false); setHidden(btnDone, false); setHidden(manual, false);
      return;
    }

    if (icon) icon.classList.remove('danger');
    if (errEl) errEl.classList.add('hidden');
    if (title) title.textContent = `正在更新到 v${ver}`;
    setHidden(btnRetry, true);
    setHidden(btnDone, true);
    setHidden(manual, true);
    setHidden(btnMin, false);
    if (tip) tip.classList.remove('hidden');

    // 服务器已退出：替换文件 / 重启阶段
    if (upd.phase === 'restarting' || st.state === 'restarting') {
      if (icon) icon.textContent = '⚙';
      if (stageEl) stageEl.textContent = '正在解压并替换程序文件，随后自动重启';
      if (pctEl) pctEl.textContent = '';
      barSet(false, 0, false);
      if (detail) detail.textContent = `已用时 ${fmtDuration(elapsedSec())} · 请稍候，完成后页面会自动刷新`;
      setHidden(btnCancel, true);
      return;
    }

    // 下载与准备阶段
    const stage = st.stage || 'starting';
    const total = Number(st.total) || 0;
    const received = Number(st.received) || 0;
    let stageText = st.message || '正在准备更新…';
    let pct = Number(st.percent) || 0;
    let determinate = false;
    let detailText = '';

    if (stage === 'downloading') {
      stageText = '正在下载安装包';
      if (total > 0) {
        determinate = true;
        pct = Math.max(0, Math.min(100, Math.round(received / total * 100)));
        detailText = `已下载 ${fmtBytes(received)} / ${fmtBytes(total)}` + (st.speed ? ` · 速度 ${fmtSpeed(st.speed)}` : '');
      } else if (received > 0) {
        determinate = false;
        detailText = `已下载 ${fmtBytes(received)}` + (st.speed ? ` · 速度 ${fmtSpeed(st.speed)}` : '');
      } else {
        detailText = '正在连接下载服务器…';
      }
      // 长时间无进度提醒
      if (upd.lastReceived !== received) { upd.lastReceived = received; upd.lastReceivedAt = Date.now(); }
      else if (Date.now() - upd.lastReceivedAt > 15000) detailText += ' · 网络较慢或已停滞，可取消后重试';
      detailText += ` · 已用时 ${fmtDuration(elapsedSec())}`;
    } else if (stage === 'verifying') {
      stageText = '下载完成，正在校验文件完整性';
      determinate = true; pct = 100;
      detailText = `安装包 ${fmtBytes(received || total)} · 已用时 ${fmtDuration(elapsedSec())}`;
    } else if (stage === 'ready') {
      stageText = '校验通过，准备安装';
      determinate = true; pct = 100;
      detailText = `已用时 ${fmtDuration(elapsedSec())}`;
    } else if (stage === 'checking') {
      stageText = '正在检查最新版本信息…';
      determinate = false;
      detailText = `已用时 ${fmtDuration(elapsedSec())}`;
    } else {
      stageText = '正在准备下载更新包…';
      determinate = false;
      detailText = `已用时 ${fmtDuration(elapsedSec())}`;
    }

    if (stageEl) stageEl.textContent = stageText;
    if (pctEl) pctEl.textContent = determinate ? pct + '%' : '';
    barSet(determinate, pct, false);
    if (detail) detail.textContent = detailText;
    const cancellable = upd.phase === 'running' && ['checking', 'starting', 'downloading'].includes(stage);
    setHidden(btnCancel, !cancellable);
    if (tip) tip.textContent = '更新在后台继续进行，可点击右下角进度条恢复此窗口。';

    // 如果弹窗被最小化，更新右下角悬浮条文字
    if (upd.phase === 'running' || upd.phase === 'restarting') {
      const mini = $('updMini');
      if (mini && !mini.classList.contains('hidden')) {
        $('updMiniText').textContent = determinate ? `${stageText} ${pct}%` : stageText;
      }
    }
  }

  function startTick() {
    stopTick();
    upd.tickTimer = setInterval(() => {
      if (!upd.active) return;
      renderProgress(upd.status || {});
    }, 1000);
  }
  function stopTick() {
    if (upd.tickTimer) { clearInterval(upd.tickTimer); upd.tickTimer = null; }
  }
  function stopPoll() {
    if (upd.pollTimer) { clearTimeout(upd.pollTimer); upd.pollTimer = null; }
  }
  function stopAllTimers() { stopPoll(); stopTick(); }

  function schedulePoll(delay) {
    stopPoll();
    const seq = upd.requestSeq;
    upd.pollTimer = setTimeout(() => pollStatus(seq), delay);
  }

  function handleServerDown() {
    // apply 接口发起后服务器退出，说明进入安装重启阶段
    if (!upd.active || upd.phase === 'failed' || upd.phase === 'done') return;
    upd.phase = 'restarting';
    upd.status = { state: 'restarting', stage: 'restarting', message: '正在解压并替换程序文件，随后自动重启' };
    showOverlay();
    hideMini();
    renderProgress(upd.status);
    if (!upd.waitingRestart) waitForRestart();
  }

  async function pollStatus(seq) {
    if (!upd.active || seq !== upd.requestSeq) return;
    try {
      const r = await fetch('/api/update/status?t=' + Date.now(), { cache: 'no-store' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const st = await r.json();
      if (!upd.active || seq !== upd.requestSeq) return;

      if (st.state === 'running') {
        upd.phase = 'running';
        upd.status = st;
        if (st.version) upd.version = st.version;
        if (!upd.startedAt && st.startedAt) upd.startedAt = st.startedAt;
        if (!$('updateOverlay')?.classList.contains('hidden')) renderProgress(st);
        else if (!$('updMini')?.classList.contains('hidden')) renderProgress(st);
        schedulePoll(500);
        return;
      }
      if (st.state === 'restarting') {
        upd.phase = 'restarting';
        upd.status = { state: 'restarting', stage: 'restarting' };
        renderProgress(upd.status);
        schedulePoll(500);
        return;
      }
      if (st.state === 'failed') {
        handleFailed(st.error || '下载更新失败');
        return;
      }
      if (st.state === 'cancelled') {
        closeOverlay();
        showToast('已取消更新', 'success');
        return;
      }
      if (st.state === 'uptodate') {
        closeOverlay();
        showToast('当前已是最新版本', 'success');
        return;
      }
      // state === idle：任务已随服务器重启结束
      if (upd.phase === 'restarting') { waitForRestart(); return; }
      if (upd.phase === 'running') {
        // 服务器已重启（尚未切换到新进程时可能读到旧状态）
        handleServerDown();
        return;
      }
      schedulePoll(600);
    } catch {
      if (!upd.active || seq !== upd.requestSeq) return;
      handleServerDown();
    }
  }

  function handleFailed(msg) {
    stopAllTimers();
    upd.phase = 'failed';
    upd.waitingRestart = false;
    upd.error = msg;
    upd.status = { state: 'failed', error: msg };
    showOverlay();
    hideMini();
    renderProgress(upd.status);
  }

  async function waitForRestart() {
    if (upd.waitingRestart) return;
    upd.waitingRestart = true;
    const seq = upd.requestSeq;
    const oldVer = upd.oldVersion;
    const started = Date.now();
    let seenDown = false;
    while (upd.active && seq === upd.requestSeq && Date.now() - started < 180000) {
      await new Promise(r => setTimeout(r, 1200));
      if (!upd.active || seq !== upd.requestSeq) return;
      try {
        const r = await fetch('/api/health?t=' + Date.now(), { cache: 'no-store' });
        if (!r.ok) { seenDown = true; continue; }
        const h = await r.json();
        if (!h.ok) { seenDown = true; continue; }
        if (h.version && h.version !== oldVer) {
          // 更新成功，即将刷新页面
          upd.phase = 'done';
          stopAllTimers();
          upd.status = { state: 'restarting' };
          const stageEl = $('updStage'); if (stageEl) stageEl.textContent = `已更新至 v${h.version}，正在刷新页面…`;
          const pctEl = $('updPercent'); if (pctEl) pctEl.textContent = '100%';
          barSet(true, 100, false);
          sessionStorage.removeItem('zxwb_dismiss_update');
          sessionStorage.removeItem(CACHE_KEY);
          try { showToast(`已更新至 v${h.version}，页面即将刷新`, 'success'); } catch {}
          setTimeout(() => location.reload(), 1000);
          return;
        }
        if (seenDown && h.version === oldVer) {
          // 服务器已用旧版本重新启动，说明替换失败
          handleFailed('自动替换未能完成，工作台已用旧版本重新启动。请查看 run.bat 窗口的提示，或点击「手动下载安装包」覆盖安装。');
          return;
        }
      } catch {
        seenDown = true;
      }
    }
    if (upd.active && seq === upd.requestSeq) {
      handleFailed('等待工作台重启超时。请查看 run.bat 窗口是否有报错，或点击「手动下载安装包」手动更新。');
    }
  }

  function startPolling() {
    stopPoll();
    upd.requestSeq++;
    upd.pollTimer = null;
    // 立即查一次，之后按需自调度
    const seq = upd.requestSeq;
    pollStatus(seq).catch(() => {});
  }

  async function applyUpdate() {
    if (IS_DESKTOP) { window.zuoxiDesktop.checkUpdate(); return; }
    if (upd.active && (upd.phase === 'running' || upd.phase === 'restarting')) {
      showOverlay();
      return;
    }
    const info = updateInfo || await checkUpdate(true);
    if (!info || !info.updateAvailable) {
      if (info && info.ok && !info.updateAvailable) showToast(`当前已是最新版本 v${info.currentVersion}`, 'success');
      return;
    }
    if (!info.canApply) {
      showToast('请通过 run.bat 启动工作台后再使用自动更新', 'error');
      return;
    }
    closeVersionModal();
    upd.active = true;
    upd.phase = 'running';
    upd.oldVersion = info.currentVersion;
    upd.version = info.latestVersion;
    upd.startedAt = Date.now();
    upd.status = { state: 'running', stage: 'starting' };
    upd.lastReceived = -1;
    upd.lastReceivedAt = Date.now();
    upd.waitingRestart = false;
    upd.miniDismissed = false;
    hideMini();
    showOverlay();
    renderProgress(upd.status);
    startTick();

    try {
      const r = await fetch('/api/update/apply', { method: 'POST' });
      const data = await r.json();
      if (!data.ok) throw new Error(data.error || '发起更新失败');
      startPolling();
    } catch (e) {
      // 网络中断可能是服务器已退出进入安装阶段
      const msg = e.message || String(e);
      if (/Failed to fetch|NetworkError|Load failed|fetch/i.test(msg)) {
        handleServerDown();
      } else {
        handleFailed(msg);
      }
    }
  }

  async function cancelUpdate() {
    const btn = $('btnUpdCancel');
    if (btn) { btn.disabled = true; btn.textContent = '正在取消…'; }
    try {
      const r = await fetch('/api/update/cancel', { method: 'POST' });
      const data = await r.json();
      if (data.ok) {
        closeOverlay();
        showToast('已取消更新', 'success');
      } else {
        showToast(data.error || '当前阶段无法取消更新', 'error');
      }
    } catch {
      showToast('取消失败：无法连接工作台', 'error');
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '取消更新'; }
    }
  }

  function bindOverlayEvents() {
    $('btnUpdClose')?.addEventListener('click', minimizeOverlay);
    $('btnUpdMin')?.addEventListener('click', minimizeOverlay);
    $('btnUpdCancel')?.addEventListener('click', cancelUpdate);
    $('btnUpdRetry')?.addEventListener('click', () => { upd.active = false; upd.phase = 'idle'; applyUpdate(); });
    $('btnUpdDone')?.addEventListener('click', closeOverlay);
    $('updMini')?.addEventListener('click', (e) => {
      if (e.target && e.target.id === 'updMiniClose') return;
      hideMini();
      showOverlay();
      renderProgress(upd.status || {});
    });
    $('updMiniClose')?.addEventListener('click', (e) => {
      e.stopPropagation();
      hideMini();
      upd.miniDismissed = true;
      showToast('更新仍在后台进行，失败时会自动提醒');
    });
    window.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if ($('updateOverlay')?.classList.contains('hidden')) return;
      if (upd.active && (upd.phase === 'running' || upd.phase === 'restarting')) minimizeOverlay();
      else closeOverlay();
    });
  }

  async function resumeIfUpdating() {
    try {
      const r = await fetch('/api/update/status', { cache: 'no-store' });
      const st = await r.json();
      if (st && (st.state === 'running' || st.state === 'restarting')) {
        const info = updateInfo || {};
        upd.active = true;
        upd.phase = st.state === 'restarting' ? 'restarting' : 'running';
        upd.oldVersion = st.currentVersion || info.currentVersion || '';
        upd.version = st.version || info.latestVersion || '';
        upd.startedAt = st.startedAt || Date.now();
        upd.status = st;
        showOverlay();
        renderProgress(st);
        startTick();
        startPolling();
      }
    } catch {}
  }

  function init() {
    // 先用后端真实版本号占位（桌面版会被安装包版本覆盖）
    fetch('/api/version', { cache: 'no-store' }).then((r) => r.json())
      .then((j) => { if (j && j.version) setVersion(j.version); }).catch(() => {});
    if (IS_DESKTOP) {
      // 桌面版：版本号取自壳（安装包真实版本），检查更新唤起壳的原生流程；
      // 不做页面级自动检查、不弹 web 横幅/弹窗（壳启动 8 秒后会自动静默检查）
      window.zuoxiDesktop.getVersion().then((v) => { if (v) setVersion(v); }).catch(() => {});
      const desktopCheck = () => {
        if (upd.active) { showOverlay(); return; }
        window.zuoxiDesktop.checkUpdate();
      };
      $('btnCheckUpdate')?.addEventListener('click', desktopCheck);
      $('btnBrandUpdate')?.addEventListener('click', desktopCheck);
      $('btnUpdateNow')?.addEventListener('click', applyUpdate);
      $('btnVersionNow')?.addEventListener('click', () => { closeVersionModal(); applyUpdate(); });
      bindOverlayEvents();
      resumeIfUpdating();
      return;
    }
    $('btnCheckUpdate')?.addEventListener('click', () => {
      if (upd.active) { showOverlay(); return; }
      checkUpdate(true);
    });
    $('btnBrandUpdate')?.addEventListener('click', () => {
      if (upd.active) { showOverlay(); return; }
      checkUpdate(true);
    });
    $('btnUpdateNow')?.addEventListener('click', applyUpdate);
    const dismissBanner = () => {
      if (updateInfo?.latestVersion) sessionStorage.setItem(HIDE_BANNER_KEY, updateInfo.latestVersion);
      $('updateBanner')?.classList.add('hidden');
    };
    $('btnUpdateLater')?.addEventListener('click', dismissBanner);
    $('updateBannerLink')?.addEventListener('click', dismissBanner);
    const laterVersionModal = () => {
      if (updateInfo?.latestVersion) sessionStorage.setItem(DISMISS_KEY, updateInfo.latestVersion);
      closeVersionModal();
      // 稍后更新：本次会话不再弹窗，保留顶部横幅方便随时手动更新
      if (updateInfo?.updateAvailable) {
        $('updateBanner')?.classList.remove('hidden');
        $('btnCheckUpdate')?.classList.add('has-update');
      }
    };
    $('btnVersionNow')?.addEventListener('click', () => { closeVersionModal(); applyUpdate(); });
    $('btnVersionLater')?.addEventListener('click', laterVersionModal);
    $('btnVersionClose')?.addEventListener('click', laterVersionModal);
    bindOverlayEvents();

    let cached = null;
    try {
      const raw = sessionStorage.getItem(CACHE_KEY);
      if (raw) {
        const c = JSON.parse(raw);
        if (Date.now() - c.at < CACHE_TTL) cached = c.info;
      }
    } catch {}
    resumeIfUpdating();
    if (cached) {
      updateInfo = cached;
      setVersion(cached.currentVersion);
      showBanner(cached);
      showVersionModal(cached, false);
    } else {
      setTimeout(() => checkUpdate(false), 1500);
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
