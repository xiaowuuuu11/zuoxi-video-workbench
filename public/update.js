/* 左西视频工作台 · 版本检测与一键自动更新 */
(function () {
  const $ = (id) => document.getElementById(id);
  const CACHE_KEY = 'zxwb_update_check';
  const CACHE_TTL = 30 * 60 * 1000;
  let updateInfo = null;
  let checking = false;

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
    const el = $('versionText');
    if (el) el.textContent = 'v' + String(v || '0.2.1').replace(/^v/i, '');
  }

  function showBanner(info) {
    const banner = $('updateBanner');
    if (!banner) return;
    const dismissed = sessionStorage.getItem('zxwb_dismiss_update') || '';
    if (dismissed === info.latestVersion || !info.updateAvailable) {
      banner.classList.add('hidden');
      return;
    }
    $('updateBannerText').textContent = `发现新版本 v${info.latestVersion}（当前 v${info.currentVersion}），点击即可自动下载并替换`;
    const link = $('updateBannerLink');
    if (link) link.href = info.htmlUrl || '#';
    banner.classList.remove('hidden');
    $('btnCheckUpdate')?.classList.add('has-update');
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
        if (manual && !info.updateAvailable) showToast(`当前已是最新版本 v${info.currentVersion}`, 'success');
        if (manual && info.updateAvailable) showToast(`发现新版本 v${info.latestVersion}`);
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

  function showUpdatingOverlay(version) {
    let mask = $('updateOverlay');
    if (!mask) {
      mask = document.createElement('div');
      mask.id = 'updateOverlay';
      mask.style.cssText = 'position:fixed;inset:0;z-index:99999;display:flex;align-items:center;justify-content:center;background:rgba(20,20,20,.55);backdrop-filter:blur(4px)';
      mask.innerHTML = '<div style="background:#fff;border-radius:16px;padding:28px 34px;text-align:center;box-shadow:0 24px 70px rgba(0,0,0,.25);min-width:320px">'
        + '<div style="font-size:26px;margin-bottom:12px">⬆</div>'
        + '<div style="font-size:15px;font-weight:600;color:#1A1A1A">正在下载更新并自动重启</div>'
        + '<div id="updateOverlayMsg" style="font-size:12px;color:#64748B;margin-top:8px"></div>'
        + '</div>';
      document.body.appendChild(mask);
    }
    $('updateOverlayMsg').textContent = `目标版本 v${version}，请勿关闭窗口，约需 10~60 秒`;
  }

  async function waitForRestart(oldVersion) {
    const started = Date.now();
    let seenDown = false;
    while (Date.now() - started < 120000) {
      await new Promise(r => setTimeout(r, 2000));
      try {
        const r = await fetch('/api/health?t=' + Date.now(), { cache: 'no-store' });
        if (!r.ok) continue;
        const h = await r.json();
        if (!h.ok) continue;
        if (!seenDown && h.version === oldVersion) continue;
        if (h.version && h.version !== oldVersion) {
          sessionStorage.removeItem('zxwb_dismiss_update');
          sessionStorage.removeItem(CACHE_KEY);
          showToast(`已更新至 v${h.version}，页面即将刷新`, 'success');
          setTimeout(() => location.reload(), 1200);
          return true;
        }
        if (seenDown) {
          location.reload();
          return true;
        }
      } catch {
        seenDown = true;
      }
    }
    return false;
  }

  async function applyUpdate() {
    const info = updateInfo || await checkUpdate(true);
    if (!info || !info.updateAvailable) return;
    if (!info.canApply) {
      showToast('请通过 run.bat 启动工作台后再使用自动更新', 'error');
      return;
    }
    let ok = true;
    if (typeof window.wbConfirm === 'function') {
      ok = await window.wbConfirm({
        title: '安装新版本',
        subtitle: `v${info.currentVersion} → v${info.latestVersion}`,
        body: '将自动下载安装包、替换程序文件并重启工作台。<br>你的账号配置、提示词模板和任务历史都会保留。',
        okText: '立即更新'
      });
    } else {
      ok = window.confirm(`确定更新到 v${info.latestVersion}？你的配置与历史记录会保留。`);
    }
    if (!ok) return;

    showUpdatingOverlay(info.latestVersion);
    try {
      const r = await fetch('/api/update/apply', { method: 'POST' });
      const data = await r.json();
      if (!data.ok) throw new Error(data.error || '发起更新失败');
      await waitForRestart(info.currentVersion);
    } catch (e) {
      const mask = $('updateOverlay');
      if (mask) mask.remove();
      showToast('更新失败：' + e.message, 'error');
    }
  }

  function init() {
    setVersion('0.2.1');
    $('btnCheckUpdate')?.addEventListener('click', () => checkUpdate(true));
    $('btnUpdateNow')?.addEventListener('click', applyUpdate);
    $('btnUpdateLater')?.addEventListener('click', () => {
      if (updateInfo?.latestVersion) sessionStorage.setItem('zxwb_dismiss_update', updateInfo.latestVersion);
      $('updateBanner')?.classList.add('hidden');
    });
    $('updateBannerLink')?.addEventListener('click', () => {
      if (updateInfo?.latestVersion) sessionStorage.setItem('zxwb_dismiss_update', updateInfo.latestVersion);
      $('updateBanner')?.classList.add('hidden');
    });

    let cached = null;
    try {
      const raw = sessionStorage.getItem(CACHE_KEY);
      if (raw) {
        const c = JSON.parse(raw);
        if (Date.now() - c.at < CACHE_TTL) cached = c.info;
      }
    } catch {}
    if (cached) {
      updateInfo = cached;
      setVersion(cached.currentVersion);
      showBanner(cached);
    } else {
      setTimeout(() => checkUpdate(false), 1500);
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
