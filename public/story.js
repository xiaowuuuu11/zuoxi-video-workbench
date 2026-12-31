/* 剧情短视频：用即梦短剧 CLI 做 15 秒新年剧情短片
   流程：上传商品图 → 生成剧情分镜 → ① 建短剧项目并绑定商品图 → ② 角色/场景图（报价→确认）→ ③ 视频分段（报价→确认）→ ④ 合成成片 */
(function () {
  const story = {
    meta: null,
    project: null,
    images: [],
    roleImage: null,
    sceneImage: null,
    sid: null,
    bound: false,
    pollTimer: null,
    busy: false
  };

  const $s = (id) => document.getElementById(id);

  function setText(id, text) {
    const el = $s(id);
    if (el) el.textContent = text;
  }

  function fmtCredits(v) {
    return v == null ? '—' : String(v);
  }

  /* ---------- 初始化 ---------- */
  async function storyInitView() {
    if (!story.bound) {
      bindStoryEvents();
      story.bound = true;
    }
    if (!story.meta) await loadStoryMeta();
    if (!story.sid) {
      const last = (() => { try { return localStorage.getItem('zxwb_story_sid'); } catch { return ''; } })();
      if (last) await loadStoryProject(last, true);
    }
    renderStoryProject();
  }

  async function loadStoryMeta() {
    try {
      const r = await api('/api/story/meta');
      story.meta = r;
      fillStyleOptions();
      fillModelOptions();
      renderCliState();
    } catch (e) {
      const el = $s('storyCliState');
      if (el) {
        el.className = 'story-cli-state error';
        el.textContent = '短剧环境检测失败：' + e.message;
      }
    }
  }

  /* ---------- 页面内登录 ---------- */
  let loginPollTimer = null;

  function setCliMsg(text, cls) {
    const el = $s('storyCliState');
    if (!el) return;
    el.className = 'story-cli-state' + (cls ? ' ' + cls : '');
    el.textContent = text;
  }

  async function startStoryLogin() {
    try {
      const r = await post('/api/story/login', { action: 'start' }, { timeoutMs: 90000 });
      if (r.ok && r.loggedIn) {
        stopLoginPolling();
        await loadStoryMeta();
        toast('即梦短剧已登录', 'success');
        return;
      }
      if (r.ok && r.pending && r.challenge && r.challenge.verificationUriComplete) {
        setCliMsg('已发起授权：请在弹出的即梦页面点击确认，完成后本页会自动就绪…', 'error');
        try { window.open(r.challenge.verificationUriComplete, '_blank'); } catch {}
        stopLoginPolling();
        loginPollTimer = setInterval(pollStoryLogin, 3000);
        pollStoryLogin();
        return;
      }
      throw new Error(r.error || '未返回授权链接');
    } catch (e) {
      setCliMsg('登录失败：' + e.message + '（可重试，或运行 bin\\jimeng-novel\\jimeng-novel.exe login）', 'error');
    }
  }

  async function pollStoryLogin() {
    try {
      const r = await api('/api/story/login');
      if (r.ok && r.loggedIn) {
        stopLoginPolling();
        await loadStoryMeta();
        toast('即梦短剧已登录，空间已自动就绪', 'success');
      } else if (!r.ok && r.error) {
        stopLoginPolling();
        setCliMsg('登录失败：' + r.error, 'error');
      }
    } catch {}
  }

  function stopLoginPolling() {
    if (loginPollTimer) { clearInterval(loginPollTimer); loginPollTimer = null; }
  }

  function renderCliState() {
    const el = $s('storyCliState');
    if (!el || !story.meta) return;
    const n = story.meta.novel || {};
    if (!n.installed) {
      el.className = 'story-cli-state error';
      el.textContent = '未检测到即梦短剧 CLI：请确认安装包完整（bin\\jimeng-novel\\ 目录存在），或运行 curl -s https://jimeng.jianying.com/novel-cli | bash 安装后重试';
      return;
    }
    if (!n.loggedIn) {
      el.className = 'story-cli-state error';
      el.innerHTML = '即梦短剧尚未登录 <button class="link-btn" id="storyLoginBtn" type="button">一键授权登录</button>（弹出即梦页面完成授权后自动生效，无需装其他东西）';
      const btn = $s('storyLoginBtn');
      if (btn) btn.addEventListener('click', startStoryLogin);
      return;
    }
    el.className = 'story-cli-state ok';
    el.innerHTML = '<span class="sc-dot"></span>即梦短剧已就绪' +
      (n.space?.name ? ' · 空间 <b>' + esc(n.space.name) + '</b>' : '') +
      (n.account ? ' · 账号 <b>' + esc(n.account) + '</b>' : '') +
      (n.balance != null ? ' · 积分 <b>' + esc(String(n.balance)) + '</b>' : '');
    setText('storyBalanceHint', n.balance != null ? ('即梦积分余额：' + n.balance + '（生成前会按实际报价再确认）') : '即梦积分余额：—');
  }

  function fillStyleOptions() {}

  function fillModelOptions() {
    const sel = $s('storyModel');
    if (!sel || !story.meta) return;
    const cur = sel.value || '';
    sel.innerHTML = (story.meta.models || []).map(m =>
      '<option value="' + esc(m.key) + '">' + esc(m.name) + '</option>'
    ).join('');
    if (!cur || ![...sel.options].some(o => o.value === cur)) {
      sel.value = (story.meta.models && story.meta.models[0] && story.meta.models[0].key) || '';
    }
    fillResolutionOptions();
  }

  function currentModelInfo() {
    const key = $s('storyModel')?.value || '';
    return (story.meta?.models || []).find(m => m.key === key) || null;
  }

  function fillResolutionOptions() {
    const sel = $s('storyResolution');
    const info = currentModelInfo();
    if (!sel || !info) return;
    const cur = sel.value;
    sel.innerHTML = (info.res || []).map(r => '<option value="' + esc(r) + '">' + esc(r.toUpperCase()) + '</option>').join('');
    sel.value = info.res.includes(cur) ? cur : info.defaultRes;
    renderModelHint();
  }

  function estimateSegmentCount() {
    const info = currentModelInfo();
    const duration = Number($s('storyDuration')?.value || 15);
    if (!info) return 1;
    const maxDur = info.maxDur || 15;
    return duration > maxDur ? Math.ceil(duration / maxDur) : 1;
  }

  function renderModelHint() {
    const info = currentModelInfo();
    const hint = $s('storyModelHint');
    const vhint = $s('storyVideoModelHint');
    if (!info) return;
    const dur = Number($s('storyDuration')?.value || 15);
    const n = estimateSegmentCount();
    const txt = esc(info.name) + '｜单段 ' + info.minDur + '–' + info.maxDur + ' 秒｜' + esc(info.priceHint) +
      '｜本片 ' + dur + ' 秒将生成 ' + n + ' 段视频' + (n > 1 ? '（每段约 ' + Math.floor(dur / n) + ' 秒）' : '');
    if (hint) hint.textContent = txt;
    if (vhint) vhint.textContent = info.name + ' · ' + dur + ' 秒切 ' + n + ' 段 · 商品原图/角色卡/场景卡自动引用';
  }

  /* ---------- 商品图上传 ---------- */
  function renderThumbs() {
    const wrap = $s('storyThumbs');
    const empty = $s('storyUploadEmpty');
    const box = $s('storyUploadBox');
    if (!wrap || !empty) return;
    if (!story.images.length) {
      wrap.classList.add('hidden');
      empty.classList.remove('hidden');
      if (box) box.classList.remove('filled');
      return;
    }
    wrap.classList.remove('hidden');
    empty.classList.add('hidden');
    if (box) box.classList.add('filled');
    wrap.innerHTML = story.images.map((im, i) => `
      <div class="story-thumb" data-idx="${i}">
        <img src="${esc(im.file)}" alt="${esc(im.name)}" title="${esc(im.name)}" />
        <span class="story-thumb-tag">${i === 0 ? '正面' : '图' + (i + 1)}</span>
        <button type="button" class="story-thumb-remove" data-remove="${i}" title="移除">×</button>
      </div>`).join('') + `
      <button type="button" class="story-thumb-add" id="storyThumbAdd" title="继续添加">+</button>`;
  }

  async function uploadStoryFiles(fileList) {
    const files = [...(fileList || [])].filter(f => /^image\//.test(f.type));
    if (!files.length) return;
    if (story.images.length >= 6) return toast('商品图最多 6 张', 'error');
    setText('storyCliState', '正在上传商品图…');
    for (const f of files) {
      if (story.images.length >= 6) break;
      try {
        const fd = new FormData();
        fd.append('file', f, f.name);
        const res = await fetch('/api/story/upload', { method: 'POST', body: fd });
        const j = await res.json();
        if (!res.ok || !j.ok) throw new Error(j.error || '上传失败');
        story.images.push({ file: j.file, name: j.name || f.name });
      } catch (e) {
        toast('上传「' + f.name + '」失败：' + e.message, 'error');
      }
    }
    renderThumbs();
    renderCliState();
  }

  /* ---------- 主角参考图上传 ---------- */
  function renderRoleThumb() {
    const wrap = $s('storyRoleThumbs');
    const empty = $s('storyRoleEmpty');
    const box = $s('storyRoleBox');
    if (!wrap || !empty) return;
    const ri = story.roleImage;
    if (!ri) {
      wrap.classList.add('hidden');
      empty.classList.remove('hidden');
      if (box) box.classList.remove('filled');
      wrap.innerHTML = '';
      return;
    }
    wrap.classList.remove('hidden');
    empty.classList.add('hidden');
    if (box) box.classList.add('filled');
    wrap.innerHTML = `
      <div class="story-thumb" data-role-thumb="1">
        <img src="${esc(ri.file)}" alt="${esc(ri.name)}" title="${esc(ri.name)}" />
        <span class="story-thumb-tag">主角</span>
        <button type="button" class="story-thumb-remove" data-role-remove="1" title="移除">×</button>
      </div>`;
  }

  async function uploadRoleFile(fileList) {
    const files = [...(fileList || [])].filter(f => /^image\//.test(f.type));
    if (!files.length) return;
    const f = files[0];
    setText('storyCliState', '正在上传主角参考图…');
    try {
      const fd = new FormData();
      fd.append('file', f, f.name);
      const res = await fetch('/api/story/upload', { method: 'POST', body: fd });
      const j = await res.json();
      if (!res.ok || !j.ok) throw new Error(j.error || '上传失败');
      story.roleImage = { file: j.file, name: j.name || f.name };
      renderRoleThumb();
      toast('主角参考图已上传，后续直接引用原图、不重画', 'success');
    } catch (e) {
      toast('上传主角图失败：' + e.message, 'error');
    } finally {
      renderCliState();
    }
  }

  /* ---------- 场景参考图上传 ---------- */
  function renderSceneThumb() {
    const wrap = $s('storySceneThumbs');
    const empty = $s('storySceneEmpty');
    const box = $s('storySceneBox');
    if (!wrap || !empty) return;
    const si = story.sceneImage;
    if (!si) {
      wrap.classList.add('hidden');
      empty.classList.remove('hidden');
      if (box) box.classList.remove('filled');
      wrap.innerHTML = '';
      return;
    }
    wrap.classList.remove('hidden');
    empty.classList.add('hidden');
    if (box) box.classList.add('filled');
    wrap.innerHTML = `
      <div class="story-thumb" data-scene-thumb="1">
        <img src="${esc(si.file)}" alt="${esc(si.name)}" title="${esc(si.name)}" />
        <span class="story-thumb-tag">场景</span>
        <button type="button" class="story-thumb-remove" data-scene-remove="1" title="移除">×</button>
      </div>`;
  }

  async function uploadSceneFile(fileList) {
    const files = [...(fileList || [])].filter(f => /^image\//.test(f.type));
    if (!files.length) return;
    const f = files[0];
    setText('storyCliState', '正在上传场景参考图…');
    try {
      const fd = new FormData();
      fd.append('file', f, f.name);
      const res = await fetch('/api/story/upload', { method: 'POST', body: fd });
      const j = await res.json();
      if (!res.ok || !j.ok) throw new Error(j.error || '上传失败');
      story.sceneImage = { file: j.file, name: j.name || f.name };
      renderSceneThumb();
      toast('场景参考图已上传，后续直接引用原图、不重画', 'success');
    } catch (e) {
      toast('上传场景图失败：' + e.message, 'error');
    } finally {
      renderCliState();
    }
  }

  /* ---------- 生成分镜 ---------- */
  function collectInputs() {
    return {
      theme: $s('storyTheme')?.value.trim() || '',
      duration: Number($s('storyDuration')?.value || 15),
      ratio: $s('storyRatio')?.value || '9:16',
      productName: $s('storyProductName')?.value.trim() || '',
      protagonist: $s('storyProtagonist')?.value.trim() || '',
      sceneDesc: $s('storySceneDesc')?.value.trim() || '',
      roleImage: story.roleImage ? { file: story.roleImage.file, name: story.roleImage.name || '主角参考图' } : null,
      sceneImage: story.sceneImage ? { file: story.sceneImage.file, name: story.sceneImage.name || '场景参考图' } : null,
      model: $s('storyModel')?.value || '',
      resolution: $s('storyResolution')?.value || '720p',
      images: story.images.slice()
    };
  }

  async function generateStoryPlan() {
    if (story.busy) return;
    if (!story.images.length) return toast('请先上传至少 1 张商品图', 'error');
    if (!$s('storyProductName')?.value.trim()) return toast('请先填写商品名', 'error');
    const btn = $s('btnStoryPlan');
    const label = $s('storyPlanLabel');
    story.busy = true;
    if (btn) btn.disabled = true;
    if (label) label.textContent = '正在生成分镜…';
    try {
      const r = await post('/api/story/plan', Object.assign({ sid: story.sid || undefined }, collectInputs()), { timeoutMs: 60000 });
      story.sid = r.sid;
      story.project = r.project;
      try { localStorage.setItem('zxwb_story_sid', r.sid); } catch {}
      renderStoryProject();
      toast('剧情分镜已生成，可以按右侧步骤开始制作', 'success');
    } catch (e) {
      toast('生成分镜失败：' + e.message, 'error');
    } finally {
      story.busy = false;
      if (btn) btn.disabled = false;
      if (label) label.textContent = story.project ? '重新生成剧情分镜' : '生成剧情分镜';
    }
  }

  async function loadStoryProject(sid, silent) {
    try {
      const r = await api('/api/story/project?sid=' + encodeURIComponent(sid));
      story.project = r.project;
      story.sid = r.project.sid;
      const inp = r.project.input || {};
      if (story.project) {
        if ($s('storyTheme')) $s('storyTheme').value = inp.theme || '';
        if ($s('storyDuration')) $s('storyDuration').value = String(inp.duration || 15);
        if ($s('storyRatio')) $s('storyRatio').value = inp.ratio || '9:16';
        story.roleImage = inp.roleImage && inp.roleImage.file ? { file: inp.roleImage.file, name: inp.roleImage.name || '主角参考图' } : null;
        renderRoleThumb();
        story.sceneImage = inp.sceneImage && inp.sceneImage.file ? { file: inp.sceneImage.file, name: inp.sceneImage.name || '场景参考图' } : null;
        renderSceneThumb();
        if ($s('storyProtagonist')) $s('storyProtagonist').value = inp.protagonist || '';
        if ($s('storyProductName')) $s('storyProductName').value = inp.productName || '';
        if ($s('storySceneDesc')) $s('storySceneDesc').value = inp.sceneDesc || '';
        if ($s('storyModel')) $s('storyModel').value = inp.model || $s('storyModel')?.value || '';
        fillResolutionOptions();
        if ($s('storyResolution')) $s('storyResolution').value = inp.resolution || $s('storyResolution').value;
      }
      if (Array.isArray(r.project.images)) {
        story.images = r.project.images.map(x => ({ file: x.file, name: x.name }));
        renderThumbs();
      }
      renderStoryProject();
      startStoryPolling();
    } catch (e) {
      if (!silent) toast('读取剧情项目失败：' + e.message, 'error');
    }
  }

  /* ---------- 渲染项目 ---------- */
  function stepStateText(state, runningText) {
    return { idle: '待执行', running: runningText || '进行中…', done: '已完成', error: '失败' }[state] || '待执行';
  }

  function renderStoryProject() {
    const p = story.project;
    renderPlanCard(p);
    renderInitStep(p);
    renderAssetsStep(p);
    renderVideoStep(p);
    renderComposeStep(p);
    if (p) startStoryPolling();
  }

  function renderPlanCard(p) {
    const empty = $s('storyPlanEmpty');
    const beats = $s('storyBeats');
    const status = $s('storyPlanStatus');
    const metaEl = $s('storyPlanMeta');
    if (!empty || !beats) return;
    if (!p || !p.plan) {
      empty.classList.remove('hidden');
      beats.classList.add('hidden');
      if (status) status.classList.add('hidden');
      if (metaEl) metaEl.textContent = '';
      return;
    }
    const plan = p.plan;
    empty.classList.add('hidden');
    beats.classList.remove('hidden');
    if (status) {
      status.classList.remove('hidden');
      status.textContent = '已生成';
    }
    if (metaEl) metaEl.textContent = p.input.theme + ' · ' + p.input.duration + ' 秒 · ' + p.input.ratio;
    const products = (p.productNodes || []).map(n => n.label).join('、');
    let html = `<div class="story-logline"><span class="sl-tag">${esc(p.input.theme || '剧情')}</span>${esc(plan.logline)}</div>`;
    html += '<div class="story-beat-list">';
    for (const b of plan.beats) {
      const dlg = (b.dialogue || []).map(d => `<div class="story-dlg"><span>${esc(d.speaker)}</span>「${esc(d.text)}」</div>`).join('');
      html += `<div class="story-beat">
        <div class="story-beat-time"><b>${b.start}-${b.end}s</b><span class="sb-expose">${esc(b.exposure)}</span></div>
        <div class="story-beat-main">
          <div class="story-beat-title">${esc(b.title)}</div>
          <div class="story-beat-row"><em>画面</em><p>${esc(b.action)}</p></div>
          <div class="story-beat-row"><em>镜头</em><p>${esc(b.camera)}</p></div>
          ${dlg}
          <div class="story-beat-row"><em>声音</em><p>${esc(b.sound)}</p></div>
        </div>
      </div>`;
    }
    html += '</div>';
    html += `<div class="story-plan-foot">
      <div><b>商品真值</b>：${esc(plan.product.truth)}</div>
      <div><b>固定空间</b>：${esc(plan.scene.desc)}</div>
      <div><b>主角</b>：${esc(plan.role.desc)}（原创角色，不使用真人肖像）</div>
      ${products ? `<div><b>已绑定商品原图</b>：${esc(products)}</div>` : ''}
    </div>`;
    beats.innerHTML = html;
  }

  function renderInitStep(p) {
    const st = $s('storyInitState');
    const btn = $s('btnStoryInit');
    const link = $s('storyCanvasLink');
    const hint = $s('storyInitHint');
    const state = p?.status?.init?.state || 'idle';
    if (st) {
      st.textContent = p?.projectId ? '已完成' : stepStateText(state);
      st.className = 'story-step-state' + (p?.projectId || state === 'done' ? ' done' : state === 'error' ? ' error' : state === 'running' ? ' running' : '');
    }
    if (btn) {
      btn.disabled = !p || state === 'running' || !p.plan;
      btn.textContent = p?.projectId ? '重新绑定商品图' : (state === 'running' ? '正在创建…' : '创建项目并绑定素材');
    }
    if (link) {
      if (p?.canvasUrl) {
        link.href = p.canvasUrl;
        link.classList.remove('hidden');
      } else {
        link.classList.add('hidden');
      }
    }
    if (hint) {
      if (p?.projectId) hint.textContent = '短剧项目已创建' + (p.projectName ? '「' + p.projectName + '」' : '') + '，商品原图已直绑。';
      else if (state === 'error') hint.textContent = p.status.init.error || '创建失败';
      else if (!p?.plan) hint.textContent = '先在上方生成剧情分镜';
      else hint.textContent = '会新建独立短剧画布，不碰即梦视频工作台现有画布';
    }
  }

  function quoteHtml(price, balance, affordable) {
    if (price == null) return '';
    const bal = balance != null ? `（余额 ${balance}）` : '';
    const warn = affordable === false ? ' · 余额不足，需充值或换更便宜的模型' : '';
    return `预计消耗 <b>${price}</b> 积分${bal}${warn}`;
  }

  function renderAssetsStep(p) {
    const st = $s('storyAssetsState');
    const quoteBtn = $s('btnStoryAssetsQuote');
    const runBtn = $s('btnStoryAssetsRun');
    const quoteEl = $s('storyAssetsQuote');
    const media = $s('storyAssetsMedia');
    const a = p?.status?.assets || {};
    const state = a.state || 'idle';
    const ready = !!(p && p.plan && p.status?.init?.state === 'done');
    if (st) {
      st.textContent = stepStateText(state, '生成中…');
      st.className = 'story-step-state' + (state === 'done' ? ' done' : state === 'error' ? ' error' : state === 'running' ? ' running' : '');
    }
    if (quoteBtn) quoteBtn.disabled = !ready || state === 'running' || state === 'done';
    if (runBtn) {
      const canRun = ready && state !== 'running' && a.price != null && state !== 'done';
      runBtn.classList.toggle('hidden', !canRun);
      runBtn.disabled = !canRun || a.affordable === false;
      runBtn.textContent = a.affordable === false ? '余额不足' : `确认生成（${a.price} 积分）`;
    }
    if (quoteEl) {
      quoteEl.innerHTML = state === 'done' ? '已完成' : (state === 'running' ? '正在生成角色卡与场景卡，约 1 分钟…' : (state === 'error' ? ('失败：' + esc(a.error || '')) : (a.price != null ? quoteHtml(a.price, a.balance, a.affordable) : '')));
    }
    if (media) {
      const outs = a.outputs || [];
      media.innerHTML = outs.length ? outs.map(o => `
        <div class="story-asset-card">
          <img src="${esc(o.url)}" alt="${esc(o.label)}" />
          <div class="story-asset-label">${esc(o.label)}</div>
        </div>`).join('') : '';
    }
  }

  function renderVideoStep(p) {
    const st = $s('storyVideoState');
    const quoteBtn = $s('btnStoryVideoQuote');
    const runBtn = $s('btnStoryVideoRun');
    const quoteEl = $s('storyVideoQuote');
    const media = $s('storyVideoMedia');
    const v = p?.status?.videos || {};
    const state = v.state || 'idle';
    const ready = !!(p && p.plan && p.status?.init?.state === 'done' && p.status?.assets?.state === 'done');
    if (st) {
      st.textContent = stepStateText(state, '生成中…');
      st.className = 'story-step-state' + (state === 'done' ? ' done' : state === 'error' ? ' error' : state === 'running' ? ' running' : '');
    }
    if (quoteBtn) quoteBtn.disabled = !ready || state === 'running' || state === 'done';
    if (runBtn) {
      const canRun = ready && state !== 'running' && v.price != null && state !== 'done';
      runBtn.classList.toggle('hidden', !canRun);
      runBtn.disabled = !canRun || v.affordable === false;
      runBtn.textContent = v.affordable === false ? '余额不足' : `确认生成（${v.price} 积分）`;
    }
    if (quoteEl) {
      quoteEl.innerHTML = state === 'done' ? '已完成' : (state === 'running' ? '正在生成视频，单段通常 2–5 分钟，可先做别的…' : (state === 'error' ? ('失败：' + esc(v.error || '')) : (v.price != null ? quoteHtml(v.price, v.balance, v.affordable) : '')));
    }
    if (media) {
      const segs = v.segments || [];
      media.innerHTML = segs.filter(s => s.url).map(s => `
        <div class="story-video-card">
          <video src="${esc(s.url)}" controls playsinline preload="metadata"></video>
          <div class="story-video-meta"><b>${esc(s.name)}</b><span>${s.start}-${s.end} 秒</span><a href="${esc(s.url)}" target="_blank" rel="noopener">单独打开 ↗</a></div>
        </div>`).join('');
    }
  }

  function renderComposeStep(p) {
    const st = $s('storyComposeState');
    const btn = $s('btnStoryCompose');
    const hint = $s('storyComposeHint');
    const media = $s('storyFinalMedia');
    const c = p?.status?.compose || {};
    const state = c.state || 'idle';
    const videoDone = p?.status?.videos?.state === 'done';
    if (st) {
      st.textContent = stepStateText(state, '合成中…');
      st.className = 'story-step-state' + (state === 'done' ? ' done' : state === 'error' ? ' error' : state === 'running' ? ' running' : '');
    }
    if (btn) btn.disabled = !videoDone || state === 'running';
    if (hint) {
      if (state === 'error') hint.textContent = '失败：' + (c.error || '合成失败');
      else if (state === 'running') hint.textContent = '本地合成中…';
      else if (!videoDone) hint.textContent = '先完成第 3 步生成视频分段';
      else hint.textContent = '不花积分，本地合成并烧录台词字幕，成片回挂短剧画布';
    }
    if (media) {
      const url = c.url || p?.finalUrl || '';
      media.innerHTML = url ? `
        <div class="story-final-card">
          <video src="${esc(url)}" controls playsinline preload="metadata"></video>
          <div class="story-video-meta">
            <b>成片</b>
            <a class="btn btn-soft btn-sm" href="${esc(url)}" download>下载成片</a>
            <a class="btn btn-soft btn-sm" href="${esc(url)}" target="_blank" rel="noopener">新窗口打开 ↗</a>
          </div>
        </div>` : '';
    }
  }

  /* ---------- 步骤动作 ---------- */
  async function storyInitProject() {
    if (!story.project || !story.project.plan) return toast('请先生成剧情分镜', 'error');
    const btn = $s('btnStoryInit');
    if (btn) btn.disabled = true;
    try {
      const r = await post('/api/story/init', { sid: story.sid }, { timeoutMs: 180000 });
      story.project = r.project;
      renderStoryProject();
      toast('已创建短剧项目并绑定商品原图', 'success');
    } catch (e) {
      toast('创建短剧项目失败：' + e.message, 'error');
      await refreshProject();
    }
  }

  async function assetsAction(action) {
    if (!story.sid) return toast('请先生成剧情分镜', 'error');
    const quoteEl = $s('storyAssetsQuote');
    if ((action === 'prepare' || action === 'estimate') && quoteEl) quoteEl.textContent = '正在准备节点并报价…';
    if (action === 'prepare' || action === 'estimate') {
      try {
        const r1 = await post('/api/story/assets', { sid: story.sid, action: 'prepare' }, { timeoutMs: 60000 });
        story.project = r1.project;
      } catch (e) {
        return toast('准备角色卡/场景卡失败：' + e.message, 'error');
      }
    }
    try {
      const r = await post('/api/story/assets', { sid: story.sid, action }, { timeoutMs: 90000 });
      story.project = r.project || story.project;
      renderStoryProject();
      if (action === 'estimate') {
        if (r.project?.status?.assets?.state === 'done') toast('主角图/场景图均已上传直绑，无需生成、不扣积分', 'success');
        else toast('报价完成，确认后才会扣积分', 'success');
      }
      if (action === 'run') startStoryPolling();
    } catch (e) {
      toast('操作失败：' + e.message, 'error');
      await refreshProject();
    }
  }

  async function videoAction(action, confirmCredits) {
    if (!story.sid) return toast('请先生成剧情分镜', 'error');
    const quoteEl = $s('storyVideoQuote');
    if ((action === 'prepare' || action === 'estimate') && quoteEl) quoteEl.textContent = '正在准备视频节点并报价…';
    if (action === 'prepare' || action === 'estimate') {
      try {
        const r1 = await post('/api/story/video', { sid: story.sid, action: 'prepare' }, { timeoutMs: 90000 });
        story.project = r1.project;
      } catch (e) {
        return toast('准备视频节点失败：' + e.message, 'error');
      }
    }
    try {
      const r = await post('/api/story/video', { sid: story.sid, action, confirmCredits }, { timeoutMs: 120000 });
      story.project = r.project || story.project;
      renderStoryProject();
      if (action === 'estimate') toast('报价完成，确认后才会扣积分', 'success');
      if (action === 'run') startStoryPolling();
    } catch (e) {
      toast('操作失败：' + e.message, 'error');
      await refreshProject();
    }
  }

  async function composeStory() {
    if (!story.sid) return;
    const btn = $s('btnStoryCompose');
    if (btn) btn.disabled = true;
    try {
      await post('/api/story/compose', { sid: story.sid }, { timeoutMs: 300000 });
      await refreshProject();
      toast('成片已合成', 'success');
    } catch (e) {
      toast('合成失败：' + e.message, 'error');
      await refreshProject();
    }
  }

  async function refreshProject() {
    if (!story.sid) return;
    try {
      const r = await api('/api/story/project?sid=' + encodeURIComponent(story.sid));
      story.project = r.project;
      renderStoryProject();
    } catch {}
  }

  /* ---------- 轮询运行中的任务 ---------- */
  function hasRunning() {
    const s = story.project?.status || {};
    return s.assets?.state === 'running' || s.videos?.state === 'running';
  }

  function startStoryPolling() {
    if (story.pollTimer) return;
    if (!hasRunning()) return;
    story.pollTimer = setInterval(async () => {
      if (!story.sid) return stopStoryPolling();
      try {
        const r = await api('/api/story/project?sid=' + encodeURIComponent(story.sid));
        const prev = story.project?.status || {};
        story.project = r.project;
        renderStoryProject();
        const now = story.project?.status || {};
        if (now.assets?.state === 'done' && prev.assets?.state !== 'done') toast('角色卡与场景卡已生成', 'success');
        if (now.assets?.state === 'error' && prev.assets?.state !== 'error') toast('资产图生成失败：' + (now.assets.error || ''), 'error');
        if (now.videos?.state === 'done' && prev.videos?.state !== 'done') toast('视频分段已生成', 'success');
        if (now.videos?.state === 'error' && prev.videos?.state !== 'error') toast('视频生成失败：' + (now.videos.error || ''), 'error');
        if (!hasRunning()) stopStoryPolling();
      } catch {}
    }, 2500);
  }

  function stopStoryPolling() {
    if (story.pollTimer) {
      clearInterval(story.pollTimer);
      story.pollTimer = null;
    }
  }

  /* ---------- 事件绑定 ---------- */
  function bindStoryEvents() {
    const input = $s('storyFileImages');
    const box = $s('storyUploadBox');
    if (input) input.addEventListener('change', (e) => { uploadStoryFiles(e.target.files); e.target.value = ''; });
    if (box) {
      box.addEventListener('click', (e) => {
        if (e.target.closest('.story-thumb-remove')) return;
        if (e.target.closest('.story-thumb-add') || e.target.closest('.story-upload-empty')) input?.click();
        else if (e.target.closest('.story-thumb')) return;
        else input?.click();
      });
      box.addEventListener('dragover', (e) => { e.preventDefault(); box.classList.add('dragging'); });
      box.addEventListener('dragleave', () => box.classList.remove('dragging'));
      box.addEventListener('drop', (e) => {
        e.preventDefault();
        box.classList.remove('dragging');
        uploadStoryFiles(e.dataTransfer?.files);
      });
    }
    const thumbs = $s('storyThumbs');
    thumbs?.addEventListener('click', (e) => {
      const add = e.target.closest('.story-thumb-add');
      if (add) { input?.click(); return; }
      const rm = e.target.closest('[data-remove]');
      if (rm) {
        e.stopPropagation();
        const idx = Number(rm.dataset.remove);
        if (Number.isFinite(idx)) {
          story.images.splice(idx, 1);
          renderThumbs();
        }
      }
    });

    const roleInput = $s('storyFileRole');
    const roleBox = $s('storyRoleBox');
    if (roleInput) roleInput.addEventListener('change', (e) => { uploadRoleFile(e.target.files); e.target.value = ''; });
    if (roleBox) {
      roleBox.addEventListener('click', (e) => {
        const rm = e.target.closest('[data-role-remove]');
        if (rm) {
          e.stopPropagation();
          story.roleImage = null;
          renderRoleThumb();
          return;
        }
        roleInput?.click();
      });
      roleBox.addEventListener('dragover', (e) => { e.preventDefault(); roleBox.classList.add('dragging'); });
      roleBox.addEventListener('dragleave', () => roleBox.classList.remove('dragging'));
      roleBox.addEventListener('drop', (e) => {
        e.preventDefault();
        roleBox.classList.remove('dragging');
        uploadRoleFile(e.dataTransfer?.files);
      });
    }

    const sceneInput = $s('storyFileScene');
    const sceneBox = $s('storySceneBox');
    if (sceneInput) sceneInput.addEventListener('change', (e) => { uploadSceneFile(e.target.files); e.target.value = ''; });
    if (sceneBox) {
      sceneBox.addEventListener('click', (e) => {
        const rm = e.target.closest('[data-scene-remove]');
        if (rm) {
          e.stopPropagation();
          story.sceneImage = null;
          renderSceneThumb();
          return;
        }
        sceneInput?.click();
      });
      sceneBox.addEventListener('dragover', (e) => { e.preventDefault(); sceneBox.classList.add('dragging'); });
      sceneBox.addEventListener('dragleave', () => sceneBox.classList.remove('dragging'));
      sceneBox.addEventListener('drop', (e) => {
        e.preventDefault();
        sceneBox.classList.remove('dragging');
        uploadSceneFile(e.dataTransfer?.files);
      });
    }

    $s('storyDuration')?.addEventListener('change', renderModelHint);
    $s('storyModel')?.addEventListener('change', () => { fillResolutionOptions(); renderStoryProject(); });

    $s('btnStoryPlan')?.addEventListener('click', generateStoryPlan);
    $s('btnStoryInit')?.addEventListener('click', storyInitProject);
    $s('btnStoryAssetsQuote')?.addEventListener('click', () => assetsAction('estimate'));
    $s('btnStoryAssetsRun')?.addEventListener('click', async () => {
      const a = story.project?.status?.assets || {};
      if (a.price == null) return toast('请先点击「报价」', 'error');
      const ok = await window.wbConfirm({
        title: '确认生成角色卡与场景卡？',
        subtitle: `预计消耗 ${a.price} 积分${a.balance != null ? '（当前余额 ' + a.balance + '）' : ''}`,
        okText: '确认生成'
      });
      if (!ok) return;
      await assetsAction('run');
    });
    $s('btnStoryVideoQuote')?.addEventListener('click', () => videoAction('estimate'));
    $s('btnStoryVideoRun')?.addEventListener('click', async () => {
      const v = story.project?.status?.videos || {};
      if (v.price == null) return toast('请先点击「报价」', 'error');
      const info = currentModelInfo();
      const ok = await window.wbConfirm({
        title: '确认生成视频分段？',
        subtitle: `预计消耗 ${v.price} 积分${v.balance != null ? '（当前余额 ' + v.balance + '）' : ''}`,
        body: `<div class="canvas-confirm"><ul class="canvas-confirm-list">
          <li>模型：${esc(info?.name || story.project?.input?.model || '')}</li>
          <li>参数：${esc(String(story.project?.input?.ratio || '9:16'))} · ${esc(String(story.project?.input?.resolution || '720p'))} · ${esc(String(story.project?.input?.duration || 15))} 秒</li>
          <li>提交后约 2–5 分钟完成，期间不要关闭服务</li>
        </ul></div>`,
        okText: '确认生成'
      });
      if (!ok) return;
      await videoAction('run', v.price);
    });
    $s('btnStoryCompose')?.addEventListener('click', composeStory);
  }

  window.storyInitView = storyInitView;
})();
