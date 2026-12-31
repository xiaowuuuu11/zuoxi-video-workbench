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
    busy: false,
    scriptVideo: null,
    scriptAdopted: false,
    scriptSkipped: false,
    scriptManual: false,
    script: { status: 'idle', taskId: null, timer: null, text: '', error: null },
    threeview: { state: 'idle', url: '', error: '' },
    threeviewTimer: null,
    extraTvs: {},
    extraTvTimer: null,
    extras: [],
    extraUploadIdx: -1,
    wizStep: 1,
    setupDone: false,
    quote: null,
    running: false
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
    renderStoryGuide();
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
    if (vhint) vhint.textContent = info.name + ' · ' + dur + ' 秒切 ' + n + ' 段 · 商品原图/主角形象/配角/场景卡自动引用';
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
    updateReadiness();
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

  /* ---------- 对标视频还原剧本 ---------- */
  function renderScriptThumb() {
    const wrap = $s('storyScriptThumb');
    const empty = $s('storyScriptEmpty');
    const box = $s('storyScriptBox');
    if (!wrap || !empty) return;
    const sv = story.scriptVideo;
    if (!sv) {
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
      <div class="story-thumb" data-script-thumb="1">
        <span class="story-thumb-tag">对标视频</span>
        <span class="story-thumb-name">${esc(sv.name)}</span>
        <button type="button" class="story-thumb-remove" data-script-remove="1" title="移除">×</button>
      </div>`;
  }

  async function uploadScriptVideo(fileList) {
    const files = [...(fileList || [])].filter(f => /^video\//.test(f.type) || /\.(mp4|mov|mkv|avi)$/i.test(f.name || ''));
    if (!files.length) return toast('请上传视频文件（mp4/mov/mkv/avi）', 'error');
    const f = files[0];
    setText('storyScriptStatus', '正在上传对标视频…');
    try {
      const fd = new FormData();
      fd.append('file', f, f.name);
      const res = await fetch('/api/story/upload', { method: 'POST', body: fd });
      const j = await res.json();
      if (!res.ok || !j.ok) throw new Error(j.error || '上传失败');
      story.scriptVideo = { file: j.file, name: j.name || f.name };
      renderScriptThumb();
      $s('btnStoryScriptRestore').disabled = false;
      setText('storyScriptStatus', '上传完成，点击「还原剧本」');
    } catch (e) {
      setText('storyScriptStatus', '上传失败：' + e.message);
      toast('上传对标视频失败：' + e.message, 'error');
    }
  }

  const MANUAL_SCRIPT_TEMPLATE = [
    '## 故事梗概',
    '（一两句话讲清整个故事，如：大年初一，男孩换上新红毛衣开心拜年）',
    '',
    '【场景环境】新年客厅，暖黄灯光，贴着春联，挂着红灯笼',
    '',
    '△中景：男孩盯着礼盒里的新毛衣发呆，妈妈笑着走过来',
    '△近景：妈妈说"新年穿红才精神"，男孩开心接过毛衣',
    '△中景：男孩换上新毛衣，转身展示，妈妈竖起大拇指',
    '△近景：男孩对镜头拜年说"新年快乐"，特写毛衣小羊图案'
  ].join('\n');

  function renderScriptUI() {
    const panel = $s('storyScriptPanel');
    const btn = $s('btnStoryScriptRestore');
    const st = $s('storyScriptStatus');
    const meta = $s('storyScriptMeta');
    if (!panel) return;
    renderStyleChips();
    const reqEl = $s('storyAiScriptReq');
    if (reqEl) reqEl.placeholder = ($s('storyScriptText')?.value || '').includes('△')
      ? '对这版不满意？写修改意见，如：姑姑别太凶，改成温柔的调侃'
      : '先写大致需求，如：大年初一孩子给加班回家的妈妈一个惊喜';
    if (story.scriptManual) {
      // 手写模式：无对标视频时直接编辑剧本，可留空用内置剧情
      panel.classList.remove('hidden');
      const ta = $s('storyScriptText');
      if (ta && document.activeElement !== ta) ta.value = story.script.text || MANUAL_SCRIPT_TEMPLATE;
      meta.textContent = story.scriptAdopted ? '已采用手写剧本 · 生成分镜时按镜头拆分' : '手写模式 · 可留空直接用内置剧情';
      if (btn) { btn.textContent = '重新还原'; btn.disabled = false; }
      if (st) { st.textContent = '写好剧本后点「采用此剧本」，或留空点采用直接用内置剧情'; }
      return;
    }
    if (story.script.status === 'done' && story.script.text) {
      panel.classList.remove('hidden');
      const ta = $s('storyScriptText');
      if (ta && document.activeElement !== ta) ta.value = story.script.text;
      meta.textContent = (story.scriptAdopted ? '已采用 · ' : '') + '还原完成（文本可直接编辑）';
      if (btn) { btn.textContent = '重新还原'; btn.disabled = false; }
      if (st) { st.textContent = story.scriptAdopted ? '已采用：生成剧情分镜时按此剧本的镜头拆分' : '点「采用此剧本」后，生成剧情分镜将按剧本镜头拆分'; }
    } else if (story.script.status === 'error') {
      if (st) st.textContent = '还原失败：' + (story.script.error || '未知错误');
      if (btn) { btn.textContent = '重试还原'; btn.disabled = false; }
    }
  }

  function storyScriptPoll(taskId) {
    const pollOnce = async () => {
      let r = null;
      try {
        r = await api(`/api/drama/restore?taskId=${encodeURIComponent(taskId)}`, { timeoutMs: 60000 });
      } catch (e) {
        r = { ok: false, error: e.message };
      }
      if (story.script.taskId !== taskId) return;
      if (!r.ok) {
        story.script.status = 'error';
        story.script.error = r.error || '查询失败';
        renderScriptUI();
        return;
      }
      if (r.status === 'SUCCESS') {
        story.script.status = 'done';
        story.script.text = r.text || '';
        story.script.usage = r.usage || null;
        if (!story.script.text) {
          story.script.status = 'error';
          story.script.error = '任务完成但未返回剧本内容，可重试';
        }
        renderScriptUI();
      } else if (r.status === 'FAILED') {
        story.script.status = 'error';
        story.script.error = r.errorMessage || r.errorCode || '未知错误';
        renderScriptUI();
      } else {
        story.script.timer = setTimeout(pollOnce, 5000);
      }
    };
    pollOnce();
  }

  async function storyScriptRestore() {
    if (!story.scriptVideo) return toast('请先上传对标视频', 'error');
    if (story.script.timer) { clearTimeout(story.script.timer); story.script.timer = null; }
    const btn = $s('btnStoryScriptRestore');
    if (btn) { btn.disabled = true; btn.textContent = '还原中…'; }
    story.script.status = 'busy';
    story.script.taskId = null;
    story.scriptAdopted = false;
    setText('storyScriptStatus', '正在上传视频到 RunningHub 并提交还原任务…');
    $s('storyScriptPanel')?.classList.add('hidden');
    try {
      const r = await post('/api/drama/restore', { video: { url: story.scriptVideo.file, name: story.scriptVideo.name } }, { timeoutMs: 600000 });
      if (!r.ok) throw new Error(r.error || '提交失败');
      story.script.taskId = r.taskId;
      story.script.status = 'polling';
      setText('storyScriptStatus', '任务已提交，还原中（一般 2~5 分钟，可先做别的设置）…');
      storyScriptPoll(r.taskId);
    } catch (e) {
      story.script.status = 'error';
      story.script.error = e.message;
      if (btn) { btn.disabled = false; btn.textContent = '重试还原'; }
      setText('storyScriptStatus', '还原失败：' + e.message);
      toast('剧本还原失败：' + e.message, 'error');
    }
  }

  function adoptStoryScript(adopt) {
    const hasText = !!(story.script.text && story.script.text.trim()) && story.script.text.trim() !== MANUAL_SCRIPT_TEMPLATE.trim();
    const okSource = story.scriptManual ? true : story.script.status === 'done';
    story.scriptAdopted = !!(adopt && hasText && okSource);
    if (story.scriptAdopted) story.scriptSkipped = false;
    renderScriptUI();
    renderStoryGuide();
    if (story.scriptAdopted) {
      toast('已采用剧本：可在向导里继续修改剧本、设定主角与配角', 'success');
    }
  }

  /* ---------- 设定向导（弹窗分步） ---------- */
  const WIZ_TITLES = ['剧本与主题', '主角与配角', '商品与场景', '参数与完成'];

  function openStorySetup(step) {
    story.wizStep = Math.min(4, Math.max(1, step || 1));
    const se = $s('storyScriptEdit');
    if (se) se.value = story.script.text || '';
    $s('storySetupModal')?.classList.remove('hidden');
    renderWizStep();
  }

  function closeStorySetup() {
    syncScriptFromWizard();
    $s('storySetupModal')?.classList.add('hidden');
    renderSetupSummary();
    updateReadiness();
  }

  function renderWizStep() {
    const step = story.wizStep;
    document.querySelectorAll('#storySetupModal .wiz-pane').forEach(el => {
      el.classList.toggle('hidden', el.dataset.pane !== String(step));
    });
    setText('storyWizSub', `第 ${step} / 4 步 · ${WIZ_TITLES[step - 1]}`);
    const prev = $s('btnStoryWizPrev');
    if (prev) prev.disabled = step === 1;
    const next = $s('btnStoryWizNext');
    if (next) next.textContent = step === 4 ? '完成设定 ✓' : '下一步 →';
    const dots = $s('storyWizDots');
    if (dots) dots.innerHTML = WIZ_TITLES.map((t, i) => {
      const cls = i + 1 === step ? 'active' : (i + 1 < step ? 'done' : '');
      return `<span class="wiz-dot ${cls}" title="${esc(t)}">${i + 1}</span>`;
    }).join('');
    // 进入第 3 步时刷新形象预览与场景提示
    if (step === 3) { renderExtraTvs(); renderThreeView(); renderSceneHint(); }
  }

  function syncScriptFromWizard() {
    const se = $s('storyScriptEdit');
    if (se && story.script.status === 'done') story.script.text = se.value.trim();
  }

  function prefillFromScript() {
    if (!story.scriptAdopted || !story.script.text) return;
    const g = parseScriptGuide(story.script.text);
    const protoEl = $s('storyProtagonist');
    if (g.persona && protoEl && !protoEl.value.trim()) protoEl.value = g.persona;
    const sceneEl = $s('storySceneDesc');
    if (g.scene && sceneEl && !sceneEl.value.trim()) sceneEl.value = g.scene.slice(0, 120);
  }

  function finishSetup() {
    syncScriptFromWizard();
    prefillFromScript();
    if (!story.images.length) {
      story.wizStep = 3; renderWizStep();
      return toast('请先在第 3 步上传至少 1 张商品图', 'error');
    }
    if (!$s('storyProductName')?.value.trim()) {
      story.wizStep = 3; renderWizStep();
      return toast('请先在第 3 步填写商品名', 'error');
    }
    story.setupDone = true;
    closeStorySetup();
    renderSetupSummary();
    toast('设定完成：点「生成分镜并报价」开始生成', 'success');
  }

  function renderSetupSummary() {
    const el = $s('storySetupSummary');
    if (!el) return;
    const name = $s('storyProductName')?.value.trim();
    const extraConfirmed = story.extras.filter(x => !!x.image).length;
    const sceneAdopted = story.scriptAdopted && story.script.text && parseScriptGuide(story.script.text).scene;
    const manualScript = story.scriptManual && story.script.text && story.script.text.trim();
    const items = [
      // ok: true=✓已确认  false=○必填未填  null=可选未定（灰色提示默认行为）
      { ok: story.scriptAdopted, t: story.scriptAdopted ? '剧本已采用（可编辑）' : (manualScript ? '手写剧本待采用' : (story.scriptSkipped ? '剧本未写（留空则用内置剧情）' : '剧本未处理')) },
      { ok: (story.roleImage || $s('storyProtagonist')?.value.trim() || story.threeview?.state === 'done') ? true : null, t: story.threeview?.state === 'done' ? '主角：形象已确认（三视图）' : (story.roleImage ? '主角：参考图' : (($s('storyProtagonist')?.value.trim()) ? '主角：文字描述' : '主角：未填写（不填则 AI 默认 8-10 岁小男孩）')) },
      { ok: story.extras.length ? true : null, t: story.extras.length ? `配角 ${story.extras.length} 个（形象已确认 ${extraConfirmed} 个）` : '配角：未添加（可选，不填 AI 不出配角）' },
      { ok: story.images.length > 0, t: story.images.length ? `商品图 ${story.images.length} 张` : '商品图未传' },
      { ok: !!name, t: name ? `商品名：${name}` : '商品名未填' },
      { ok: story.sceneImage ? true : (($s('storySceneDesc')?.value.trim() || sceneAdopted) ? true : null), t: story.sceneImage ? '场景：参考图直绑' : (sceneAdopted ? '场景：已按剧本填入（可改）' : (($s('storySceneDesc')?.value.trim()) ? '场景：自定义描述' : '场景：未填写（默认按主题生成）')) },
      { ok: null, t: `风格 ${($s('storyStyle')?.selectedOptions?.[0]?.textContent || '').split(' · ')[0] || '合家亲情'} · 时长 ${$s('storyDuration')?.value || 15} 秒 · 比例 ${$s('storyRatio')?.value || '9:16'}（当前选择，可在向导里改）` }
    ];
    el.innerHTML = items.map(x => `<div class="guide-item ${x.ok === true ? 'ok' : x.ok === false ? 'missing' : 'dim'}">${x.ok === true ? '✓' : x.ok === false ? '○' : '·'} ${esc(x.t)}</div>`).join('');
    const openBtn = $s('btnStorySetupOpen');
    if (openBtn) openBtn.textContent = story.setupDone ? '修改设定' : '打开设定向导';
  }

  /* ---------- 配角 ---------- */
  function renderExtras() {
    const list = $s('storyExtrasList');
    if (!list) return;
    list.innerHTML = story.extras.map((x, i) => `
      <div class="story-extra-row" data-idx="${i}">
        <div class="story-extra-inputs">
          <input class="extra-name" maxlength="12" placeholder="称呼（如：表哥）" value="${esc(x.name || '')}" />
          <input class="extra-desc" maxlength="120" placeholder="外形描述（留空则 AI 原创生成）" value="${esc(x.desc || '')}" />
        </div>
        <div class="story-extra-ops">
          <button type="button" class="btn btn-soft btn-sm extra-img">${x.image ? '换图 ✓' : '传图'}</button>
          <button type="button" class="story-thumb-remove extra-del" title="删除">×</button>
          ${x.image ? `<img class="extra-thumb" src="${esc(x.image.file)}" alt="" title="${esc(x.image.name || '')}" />` : ''}
        </div>
      </div>`).join('');
  }

  async function uploadExtraImage(file) {
    const idx = story.extraUploadIdx;
    if (!Number.isFinite(idx) || !story.extras[idx] || !file) return;
    if (!/^image\//.test(file.type)) return toast('请上传图片文件', 'error');
    try {
      const fd = new FormData();
      fd.append('file', file, file.name);
      const res = await fetch('/api/story/upload', { method: 'POST', body: fd });
      const j = await res.json();
      if (!res.ok || !j.ok) throw new Error(j.error || '上传失败');
      story.extras[idx].image = { file: j.file, name: j.name || file.name };
      renderExtras();
      toast(`配角「${story.extras[idx].name || idx + 1}」参考图已上传，将直绑原图`, 'success');
    } catch (e) {
      toast('上传配角参考图失败：' + e.message, 'error');
    }
  }

  /* ---------- 三步向导：剧本引导 + 完成度检查 ---------- */
  function wizardUnlocked() {
    return story.scriptAdopted || story.scriptSkipped || !!story.sid;
  }

  function setWizardLock() {
    const unlocked = wizardUnlocked();
    for (const id of ['storyWizStep2', 'storyStep2Wrap']) {
      const el = $s(id);
      if (el) el.classList.toggle('locked', !unlocked);
    }
    const hint = $s('storyWizStep2Hint');
    if (hint) {
      hint.textContent = unlocked
        ? (story.scriptAdopted ? '按剧本提示补齐商品图与商品名' : '补齐商品图与商品名')
        : '采用剧本后解锁';
    }
    const h3 = $s('storyWizStep3Hint');
    if (h3 && !unlocked) h3.textContent = '完成第 1 步后解锁';
  }

  function parseScriptGuide(text) {
    const t = String(text || '');
    const shots = (t.match(/^\s*△/gm) || []).length;
    let scene = '';
    const sm = t.match(/【场景环境】\s*[:：]?\s*([^\n【]+)/);
    if (sm) scene = sm[1].trim();
    let persona = '';
    const pm = t.match(/人设[^\n]*\n?([\s\S]{0,120})/);
    if (pm) persona = pm[1].split('\n')[0].trim().slice(0, 60);
    if (!persona) {
      const pm2 = t.match(/([^\n]*[男女]\s*[童孩][^\n]{0,50})/);
      if (pm2) persona = pm2[1].trim().slice(0, 60);
    }
    return { shots, scene, persona };
  }

  function renderStoryGuide() {
    const box = $s('storyGuide');
    if (!box) return;
    if (story.scriptAdopted && story.script.text) {
      const g = parseScriptGuide(story.script.text);
      const protoEl = $s('storyProtagonist');
      if (g.persona && protoEl && !protoEl.value.trim()) protoEl.value = g.persona;
      const sceneEl = $s('storySceneDesc');
      if (g.scene && sceneEl && !sceneEl.value.trim()) sceneEl.value = g.scene.slice(0, 120);
      box.classList.remove('hidden');
      box.innerHTML = `
        <div class="guide-title">剧本已采用 · 共 ${g.shots || 1} 个镜头，生成时按镜头拆分</div>
        ${g.scene ? `<div class="guide-line">场景：${esc(g.scene.slice(0, 50))}（已填入场景描述，传场景图可替换）</div>` : ''}
        ${g.persona ? `<div class="guide-line">主角：${esc(g.persona.slice(0, 50))}（已填入主角描述，传主角图可替换）</div>` : ''}
        <div class="guide-check" id="storyGuideCheck"></div>`;
    } else {
      box.classList.add('hidden');
      box.innerHTML = '';
    }
    updateReadiness();
  }

  function updateReadiness() {
    setWizardLock();
    const imgs = story.images.length;
    const name = $s('storyProductName')?.value.trim() || '';
    const items = [
      { ok: imgs > 0, label: imgs > 0 ? `商品图 · 已传 ${imgs} 张` : '商品图（必传）' },
      { ok: !!name, label: name ? `商品名 · ${name}` : '商品名（必填）' }
    ];
    const missing = items.filter(x => !x.ok);
    const check = $s('storyGuideCheck');
    if (check && story.scriptAdopted) {
      check.innerHTML = items.map(x =>
        `<div class="guide-item ${x.ok ? 'ok' : 'missing'}">${x.ok ? '✓' : '○'} ${esc(x.label)}</div>`
      ).join('') + (missing.length ? '' : '<div class="guide-done">素材齐了，点下方「直接生成剧情分镜」</div>');
    }
    const btn = $s('btnStoryPlan');
    if (btn && !story.busy) btn.disabled = missing.length > 0 || !wizardUnlocked();
    const h3 = $s('storyWizStep3Hint');
    if (h3) h3.textContent = missing.length
      ? ('还差：' + missing.map(x => x.label).join('、'))
      : '已就绪，生成分镜并报价';
    renderThreeView();
    renderExtraTvs();
    renderSceneHint();
    renderSetupSummary();
  }

  // 场景提示：采用对标剧本时默认参照对标视频（剧本场景已预填），想换可改
  function renderSceneHint() {
    const el = $s('storySceneHint');
    if (!el) return;
    if (story.scriptAdopted && story.script.text) {
      const g = parseScriptGuide(story.script.text);
      el.textContent = g.scene
        ? '默认参照对标视频：场景已按剧本自动填入下方描述，想换就改描述或传场景图'
        : '剧本未写明场景：默认按主题生成，可改描述或传场景图';
    } else {
      el.textContent = '可选：传图直绑 / 填描述生成（官方 16:9 空镜标准）；不填按主题生成';
    }
  }

  /* ---------- 形象预览：主角穿商品三视图 + 配角形象 ---------- */
  function renderThreeView() {
    const tv = story.threeview || { state: 'idle', url: '', error: '' };
    const btn = $s('btnStoryThreeView');
    const hint = $s('storyThreeViewHint');
    const box = $s('storyThreeViewBox');
    const img = $s('storyThreeViewImg');
    const note = $s('storyThreeViewNote');
    const ready = story.images.length > 0 && !!($s('storyProductName')?.value.trim());
    if (btn) {
      btn.disabled = !ready || tv.state === 'running';
      btn.textContent = tv.state === 'running' ? '正在生成形象预览…' : (tv.state === 'done' ? '重新生成形象预览' : '生成形象预览（主角穿商品）');
    }
    if (hint) {
      hint.textContent = tv.state === 'running' ? 'AI 正在按官方无头三视图标准生成（约 1~3 分钟），完成后自动作为主角参考'
        : tv.state === 'error' ? ('生成失败：' + (tv.error || '未知错误') + '，可重试')
        : tv.state === 'done' ? '已生成并作为主角参考；不满意回第 2 步改主角描述，再点一次重新生成'
        : '按官方无头三视图标准生成「主角穿商品」形象（商品原图作参考，不重画变形）；不满意回第 2 步改描述再生成';
    }
    if (box && img) {
      if (tv.state === 'done' && tv.url) {
        img.src = tv.url + (tv.url.includes('?') ? '&' : '?') + 't=' + (tv.finishedAt || '');
        box.classList.remove('hidden');
        if (note) note.textContent = '主角形象已确认：后续视频生成分镜将引用这张三视图'
          + (tv.finishedAt ? '（' + new Date(tv.finishedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) + ' 生成）' : '');
      } else {
        box.classList.add('hidden');
        img.removeAttribute('src');
      }
    }
  }

  function renderExtraTvs() {
    const list = $s('storyExtraTvList');
    if (!list) return;
    if (!story.extras.length) {
      list.innerHTML = '<div class="hint">第 2 步添加配角后，这里可为每个配角生成形象预览</div>';
      return;
    }
    list.innerHTML = story.extras.map((x, i) => {
      const idx = i + 1;
      const tv = story.extraTvs[idx] || { state: 'idle' };
      const bound = !!x.image;
      const running = tv.state === 'running';
      return `
        <div class="story-extra-row" data-tvidx="${idx}">
          <div class="story-extra-inputs" style="align-items:center">
            <b>${esc(x.name || '配角' + idx)}</b>
            <span class="hint">${esc(((x.desc || (bound ? '以参考图为准' : 'AI 原创')) || '').slice(0, 40))}</span>
          </div>
          <div class="story-extra-ops">
            ${tv.state === 'done' && tv.url ? `<img class="extra-thumb" src="${esc(tv.url)}" alt="" title="形象预览" />` : ''}
            ${bound && tv.state !== 'done' ? '<span class="hint">✓ 已有参考图直绑</span>' : ''}
            ${!bound ? `<button type="button" class="btn btn-soft btn-sm extra-tv-gen" ${running ? 'disabled' : ''}>${running ? '生成中…' : (tv.state === 'done' ? '重新生成' : '生成形象预览')}</button>` : ''}
            ${tv.state === 'done' && !bound ? '<button type="button" class="story-thumb-remove extra-tv-clear" title="清除预览，回到按描述生成">×</button>' : ''}
            ${tv.state === 'error' ? `<span class="hint">${esc(tv.error || '生成失败')}</span>` : ''}
          </div>
        </div>`;
    }).join('');
  }

  function stopExtraTvPolling() {
    if (story.extraTvTimer) { clearInterval(story.extraTvTimer); story.extraTvTimer = null; }
  }

  async function ensureStoryProjectSilent() {
    if (story.project) return;
    // 形象预览节点挂在项目画布里：还没有分镜项目时先静默生成本地分镜（不扣积分、秒完成）
    const pr = await post('/api/story/plan', Object.assign({ sid: story.sid || undefined }, collectInputs()), { timeoutMs: 60000 });
    story.sid = pr.sid;
    story.project = pr.project;
    try { localStorage.setItem('zxwb_story_sid', pr.sid); } catch {}
    renderStoryProject();
  }

  async function storyExtraThreeView(idx) {
    const x = story.extras[idx - 1];
    if (!x || (story.extraTvs[idx] || {}).state === 'running') return;
    if (!story.images.length) return toast('请先上传至少 1 张商品图', 'error');
    if (!$s('storyProductName')?.value.trim()) return toast('请先填写商品名', 'error');
    try {
      await ensureStoryProjectSilent();
      story.extraTvs[idx] = { state: 'running', url: '', error: '' };
      renderExtraTvs();
      await post('/api/story/threeview', { sid: story.sid, extraIdx: idx }, { timeoutMs: 120000 });
      stopExtraTvPolling();
      story.extraTvTimer = setInterval(async () => {
        try {
          const r = await api('/api/story/threeview?sid=' + encodeURIComponent(story.sid));
          story.extraTvs = r.extraThreeviews || story.extraTvs;
          renderExtraTvs();
          const tv = story.extraTvs[idx];
          if (tv && tv.state === 'done') {
            stopExtraTvPolling();
            if (story.extras[idx - 1] && tv.uploadFile) story.extras[idx - 1].image = { file: tv.uploadFile, name: '配角形象预览' };
            renderExtras();
            renderSetupSummary();
            toast(`配角「${(story.extras[idx - 1] || {}).name || idx}」形象已生成并作为参考`, 'success');
          } else if (tv && tv.state === 'error') {
            stopExtraTvPolling();
            toast('配角形象生成失败：' + (tv.error || '未知错误'), 'error');
          }
        } catch {}
      }, 3000);
    } catch (e) {
      story.extraTvs[idx] = { state: 'error', url: '', error: e.message };
      renderExtraTvs();
      toast('生成配角形象失败：' + e.message, 'error');
    }
  }

  async function clearExtraTv(idx) {
    try {
      await post('/api/story/threeview/clear', { sid: story.sid, extraIdx: idx }, { timeoutMs: 30000 });
      delete story.extraTvs[idx];
      if (story.extras[idx - 1] && story.extras[idx - 1].image && story.extras[idx - 1].image.name === '配角形象预览') {
        story.extras[idx - 1].image = null;
      }
      renderExtraTvs();
      renderExtras();
      toast('已清除预览：回到按描述生成 / AI 原创', 'success');
    } catch (e) {
      toast('清除失败：' + e.message, 'error');
    }
  }

  function stopThreeViewPolling() {
    if (story.threeviewTimer) { clearInterval(story.threeviewTimer); story.threeviewTimer = null; }
  }

  async function storyThreeView() {
    if (story.threeview && story.threeview.state === 'running') return;
    if (!story.images.length) return toast('请先上传至少 1 张商品图', 'error');
    if (!$s('storyProductName')?.value.trim()) return toast('请先填写商品名', 'error');
    try {
      await ensureStoryProjectSilent();
      story.threeview = { state: 'running', url: '', error: '' };
      renderThreeView();
      await post('/api/story/threeview', { sid: story.sid }, { timeoutMs: 120000 });
      stopThreeViewPolling();
      story.threeviewTimer = setInterval(async () => {
        try {
          const r = await api('/api/story/threeview?sid=' + encodeURIComponent(story.sid));
          story.threeview = r.threeview || story.threeview;
          renderThreeView();
          if (story.threeview.state === 'done') {
            stopThreeViewPolling();
            toast('三视图已生成，主角参考已替换为「穿商品三视图」', 'success');
          } else if (story.threeview.state === 'error') {
            stopThreeViewPolling();
            toast('三视图生成失败：' + (story.threeview.error || '未知错误'), 'error');
          }
        } catch {}
      }, 3000);
    } catch (e) {
      story.threeview = { state: 'error', url: '', error: e.message };
      renderThreeView();
      toast('生成三视图失败：' + e.message, 'error');
    }
  }

  /* ---------- 生成分镜 ---------- */
  // 剧情风格 chips 高亮（与向导 storyStyle 下拉同一状态源）
  function renderStyleChips() {
    const cur = $s('storyStyle')?.value || 'family';
    document.querySelectorAll('#storyStyleChips .style-chip').forEach(ch => {
      ch.classList.toggle('active', ch.dataset.style === cur);
    });
    const aiDur = $s('storyAiDuration');
    if (aiDur && $s('storyDuration')) aiDur.value = $s('storyDuration').value;
  }

  function collectInputs() {
    return {
      theme: $s('storyTheme')?.value.trim() || '',
      style: $s('storyStyle')?.value || 'family',
      duration: Number($s('storyDuration')?.value || 15),
      ratio: $s('storyRatio')?.value || '9:16',
      productName: $s('storyProductName')?.value.trim() || '',
      protagonist: $s('storyProtagonist')?.value.trim() || '',
      sceneDesc: $s('storySceneDesc')?.value.trim() || '',
      roleImage: story.roleImage ? { file: story.roleImage.file, name: story.roleImage.name || '主角参考图' } : null,
      sceneImage: story.sceneImage ? { file: story.sceneImage.file, name: story.sceneImage.name || '场景参考图' } : null,
      model: $s('storyModel')?.value || '',
      resolution: $s('storyResolution')?.value || '720p',
      images: story.images.slice(),
      characters: story.extras
        .map(x => ({ name: (x.name || '').trim(), desc: (x.desc || '').trim(), image: x.image ? { file: x.image.file, name: x.image.name } : null }))
        .filter(x => x.name || x.desc || x.image),
      scriptText: story.scriptAdopted ? (story.script.text || '') : ''
    };
  }

  async function generateStoryPlan() {
    if (story.busy) return;
    if (!story.images.length) return toast('请先上传至少 1 张商品图', 'error');
    if (!$s('storyProductName')?.value.trim()) return toast('请先填写商品名', 'error');
    const btn = $s('btnStoryPlan');
    const label = $s('storyPlanLabel');
    const box = $s('storyQuoteBox');
    story.busy = true;
    if (btn) btn.disabled = true;
    if (label) label.textContent = '正在准备与报价…';
    if (box) { box.classList.remove('hidden'); box.innerHTML = '<div class="quote-line">正在生成分镜并创建项目…</div>'; }
    try {
      const r = await post('/api/story/plan', Object.assign({ sid: story.sid || undefined }, collectInputs()), { timeoutMs: 60000 });
      story.sid = r.sid;
      story.project = r.project;
      // 分镜重新生成后，服务端在商品图/商品名/主角描述变化时会重置三视图状态，这里同步
      story.threeview = r.project.threeview || { state: 'idle', url: '', error: '' };
      story.extraTvs = (r.project.extraThreeviews && typeof r.project.extraThreeviews === 'object') ? r.project.extraThreeviews : {};
      renderThreeView();
      renderExtraTvs();
      try { localStorage.setItem('zxwb_story_sid', r.sid); } catch {}
      renderStoryProject();
      if (box) box.innerHTML = '<div class="quote-line">正在创建短剧项目并绑定商品图（不扣积分）…</div>';
      await post('/api/story/init', { sid: story.sid }, { timeoutMs: 300000 });
      renderStoryProject();
      if (box) box.innerHTML = '<div class="quote-line">正在计算报价…</div>';
      const ae = await post('/api/story/assets', { sid: story.sid, action: 'estimate' }, { timeoutMs: 120000 });
      const ve = await post('/api/story/video', { sid: story.sid, action: 'estimate' }, { timeoutMs: 180000 });
      story.quote = { assets: ae.estimate, videos: ve.estimate };
      renderQuote();
      toast('报价完成：确认后开始自动生成', 'success');
    } catch (e) {
      if (box) box.innerHTML = `<div class="quote-line err">准备失败：${esc(e.message)}</div>`;
      toast('生成分镜并报价失败：' + e.message, 'error');
    } finally {
      story.busy = false;
      updateReadiness();
      if (label) label.textContent = story.quote ? '重新报价' : '生成分镜并报价';
    }
  }

  function renderQuote() {
    const box = $s('storyQuoteBox');
    if (!box) return;
    const q = story.quote;
    if (!q) { box.classList.add('hidden'); box.innerHTML = ''; return; }
    const a = q.assets?.price ?? null;
    const v = q.videos?.price ?? null;
    const total = (a != null && v != null) ? a + v : null;
    const bal = q.videos?.balance ?? q.assets?.balance ?? null;
    const short = q.videos?.affordable === false || q.assets?.affordable === false;
    box.innerHTML = `
      <div class="quote-line">报价：资产图 <b>${fmtCredits(a)}</b> + 视频生成 <b>${fmtCredits(v)}</b> = <b>${total != null ? total : '—'}</b> 积分${bal != null ? `（余额 ${bal}）` : ''}</div>
      ${short ? '<div class="quote-line err">积分余额不足，请先充值</div>' : ''}
      <div class="quote-actions">
        <button type="button" class="btn btn-primary btn-sm" id="btnStoryQuoteGo" ${short ? 'disabled' : ''}>确认开始生成</button>
        <span class="hint">确认后自动执行：资产图 → 分段视频 → 合成，中途不再询问</span>
      </div>`;
    $s('btnStoryQuoteGo')?.addEventListener('click', storyConfirmRun);
  }

  async function storyWaitState(check, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const r = await api('/api/story/project?sid=' + encodeURIComponent(story.sid));
      const st = (r.project && r.project.status) || {};
      if (r.project) { story.project = r.project; renderStoryProject(); }
      if (check(st)) return st;
      await new Promise(res => setTimeout(res, 5000));
    }
    throw new Error('等待超时，可到右侧制作进度查看详情后继续');
  }

  async function storyConfirmRun() {
    if (story.running) return;
    const q = story.quote;
    if (!q) return;
    const box = $s('storyQuoteBox');
    story.running = true;
    const setMsg = (t, cls) => { if (box) box.innerHTML = `<div class="quote-line ${cls || ''}">${esc(t)}</div>`; };
    try {
      setMsg('正在生成形象卡（主角 / 配角 / 场景）…');
      await post('/api/story/assets', { sid: story.sid, action: 'run', confirmCredits: q.assets?.price ?? undefined }, { timeoutMs: 120000 });
      await storyWaitState(st => st.assets && (st.assets.state === 'done' || st.assets.state === 'error'), 900000);
      let pr = await api('/api/story/project?sid=' + encodeURIComponent(story.sid));
      if (pr.project.status.assets.state === 'error') throw new Error(pr.project.status.assets.error || '资产图生成失败');
      renderStoryProject();
      setMsg('资产图完成，正在生成分段视频（耗时最长，可离开本页）…');
      const ve = await post('/api/story/video', { sid: story.sid, action: 'estimate' }, { timeoutMs: 180000 });
      await post('/api/story/video', { sid: story.sid, action: 'run', confirmCredits: ve.estimate?.price ?? undefined }, { timeoutMs: 120000 });
      await storyWaitState(st => st.videos && (st.videos.state === 'done' || st.videos.state === 'error'), 1800000);
      pr = await api('/api/story/project?sid=' + encodeURIComponent(story.sid));
      if (pr.project.status.videos.state === 'error') throw new Error(pr.project.status.videos.error || '视频生成失败');
      renderStoryProject();
      setMsg('分段视频完成，正在合成了…');
      const c = await post('/api/story/compose', { sid: story.sid }, { timeoutMs: 320000 });
      if (!c.ok) throw new Error(c.error || '合成失败');
      setMsg('全部完成！成片已生成，见右侧「合成成片」');
      renderStoryProject();
      toast('剧情短视频已生成完毕', 'success');
    } catch (e) {
      setMsg(`生成中断：${e.message}（可到右侧制作进度查看详情并重试）`, 'err');
      toast('生成中断：' + e.message, 'error');
    } finally {
      story.running = false;
      renderStoryProject();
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
        if ($s('storyAiDuration')) $s('storyAiDuration').value = String(inp.duration || 15);
        if ($s('storyStyle') && inp.style) $s('storyStyle').value = String(inp.style);
        if ($s('storyRatio')) $s('storyRatio').value = inp.ratio || '9:16';
        story.roleImage = inp.roleImage && inp.roleImage.file ? { file: inp.roleImage.file, name: inp.roleImage.name || '主角参考图' } : null;
        renderRoleThumb();
        story.sceneImage = inp.sceneImage && inp.sceneImage.file ? { file: inp.sceneImage.file, name: inp.sceneImage.name || '场景参考图' } : null;
        renderSceneThumb();
        if ($s('storyProtagonist')) $s('storyProtagonist').value = inp.protagonist || '';
        if ($s('storyProductName')) $s('storyProductName').value = inp.productName || '';
        if ($s('storySceneDesc')) $s('storySceneDesc').value = inp.sceneDesc || '';
        // 项目此前采用了还原剧本：恢复采用状态
        if (inp.scriptText && inp.scriptText.length > 40) {
          story.script.status = 'done';
          story.script.text = inp.scriptText;
          story.scriptAdopted = true;
          story.scriptSkipped = false;
          renderScriptUI();
        }
        if ($s('storyModel')) $s('storyModel').value = inp.model || $s('storyModel')?.value || '';
        fillResolutionOptions();
        if ($s('storyResolution')) $s('storyResolution').value = inp.resolution || $s('storyResolution').value;
      }
      if (Array.isArray(r.project.images)) {
        story.images = r.project.images.map(x => ({ file: x.file, name: x.name }));
        renderThumbs();
      }
      story.extras = Array.isArray(inp.characters)
        ? inp.characters.map(x => ({ name: x.name || '', desc: x.desc || '', image: x.image && x.image.file ? { file: x.image.file, name: x.image.name || '配角参考图' } : null }))
        : [];
      renderExtras();
      story.setupDone = !!(story.images.length && inp.productName);
      story.threeview = r.project.threeview || { state: 'idle', url: '', error: '' };
      story.extraTvs = (r.project.extraThreeviews && typeof r.project.extraThreeviews === 'object') ? r.project.extraThreeviews : {};
      renderThreeView();
      renderExtraTvs();
      renderSceneHint();
      renderSetupSummary();
      renderStoryGuide();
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
    const prog = a.progress && a.progress.total ? `${a.progress.done}/${a.progress.total}` : '';
    if (st) {
      st.textContent = state === 'running' ? (prog ? `生成中 ${prog}` : '生成中…') : stepStateText(state, '生成中…');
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
      quoteEl.innerHTML = state === 'done' ? '已完成' : (state === 'running' ? (prog ? `正在生成形象卡（${prog}），约 1 分钟…` : '正在生成形象卡，约 1 分钟…') : (state === 'error' ? ('失败：' + esc(a.error || '')) : (a.price != null ? quoteHtml(a.price, a.balance, a.affordable) : '')));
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
    const prog = v.progress && v.progress.total ? `${v.progress.done}/${v.progress.total} 段` : '';
    if (st) {
      st.textContent = state === 'running' ? (prog ? `生成中 ${prog}` : '生成中…') : stepStateText(state, '生成中…');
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
      quoteEl.innerHTML = state === 'done' ? '已完成' : (state === 'running' ? (prog ? `正在生成视频（${prog}），单段通常 2–5 分钟，可先做别的…` : '正在生成视频，单段通常 2–5 分钟，可先做别的…') : (state === 'error' ? ('失败：' + esc(v.error || '')) : (v.price != null ? quoteHtml(v.price, v.balance, v.affordable) : '')));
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
        return toast('准备形象卡失败：' + e.message, 'error');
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
        if (now.assets?.state === 'done' && prev.assets?.state !== 'done') toast('形象卡已生成', 'success');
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
    const scriptInput = $s('storyFileScriptVideo');
    const scriptBox = $s('storyScriptBox');
    if (scriptInput) scriptInput.addEventListener('change', (e) => { uploadScriptVideo(e.target.files); e.target.value = ''; });
    if (scriptBox) {
      scriptBox.addEventListener('click', (e) => {
        if (e.target.closest('.story-thumb-remove')) return;
        scriptInput?.click();
      });
      scriptBox.addEventListener('dragover', (e) => { e.preventDefault(); scriptBox.classList.add('dragging'); });
      scriptBox.addEventListener('dragleave', () => scriptBox.classList.remove('dragging'));
      scriptBox.addEventListener('drop', (e) => {
        e.preventDefault();
        scriptBox.classList.remove('dragging');
        uploadScriptVideo(e.dataTransfer?.files);
      });
      scriptBox.addEventListener('click', (e) => {
        const rm = e.target.closest('[data-script-remove]');
        if (!rm) return;
        e.stopPropagation();
        story.scriptVideo = null;
        if (story.script.timer) { clearTimeout(story.script.timer); story.script.timer = null; }
        story.script = { status: 'idle', taskId: null, timer: null, text: '', error: null };
        story.scriptAdopted = false;
        story.scriptSkipped = false;
        story.scriptManual = false;
        renderScriptThumb();
        $s('btnStoryScriptRestore').disabled = true;
        setText('storyScriptStatus', '上传对标视频后一键还原成结构化剧本');
        $s('storyScriptPanel')?.classList.add('hidden');
        renderStoryGuide();
        setWizardLock();
      });
    }
    $s('btnStoryScriptRestore')?.addEventListener('click', storyScriptRestore);
    $s('btnStoryScriptUse')?.addEventListener('click', () => { adoptStoryScript(true); openStorySetup(story.scriptAdopted ? 2 : 1); });
    $s('btnStoryScriptClear')?.addEventListener('click', () => adoptStoryScript(false));
    $s('storyScriptText')?.addEventListener('input', (e) => {
      // 面板里的剧本可直接编辑（还原模式或手写模式），实时同步到采用内容
      if (story.script.status === 'done' || story.scriptManual) story.script.text = e.target.value;
    });
    $s('btnStoryScriptSkip')?.addEventListener('click', () => {
      // 手写模式：无对标视频也能编辑剧本；留空则用内置剧情
      story.scriptManual = true;
      story.scriptSkipped = true;
      if (!story.script.text) story.script.text = '';
      renderScriptUI();
      renderStoryGuide();
      renderSetupSummary();
      toast('手写模式：可点「AI 写剧本」自动出稿，或直接编辑；留空点「采用」用内置剧情', 'success');
    });
    // 剧情风格 chips：与向导里的 storyStyle 下拉同一状态源
    $s('storyStyleChips')?.addEventListener('click', (e) => {
      const chip = e.target.closest('.style-chip');
      if (!chip) return;
      if ($s('storyStyle')) $s('storyStyle').value = chip.dataset.style;
      renderStyleChips();
      renderSetupSummary();
    });
    $s('storyStyle')?.addEventListener('change', renderStyleChips);
    // 时长：AI 面板下拉与向导参数双向同步（单一事实来源 = 向导 storyDuration）
    $s('storyAiDuration')?.addEventListener('change', (e) => {
      if ($s('storyDuration')) $s('storyDuration').value = e.target.value;
      renderSetupSummary();
    });
    $s('storyDuration')?.addEventListener('change', (e) => {
      if ($s('storyAiDuration')) $s('storyAiDuration').value = e.target.value;
    });
    // AI 出稿 / 按意见修改：同一个入口，revising 决定带不带原稿
    async function aiScriptCall(revising) {
      const reqEl = $s('storyAiScriptReq');
      const req = reqEl?.value.trim();
      if (!req) return toast(revising ? '请先在输入框写修改意见，如：姑姑别太凶，改成温柔的调侃' : '请先写一句大致需求（想讲什么故事）', 'error');
      const ta = $s('storyScriptText');
      const cur = (ta?.value || '').trim();
      if (revising && !cur.includes('△')) return toast('还没有剧本可改：先点「AI 出稿」生成一版', 'error');
      if (!revising && cur.includes('△') && !confirm('已有剧本，重新出稿会覆盖当前内容。继续？')) return;
      // AI 面板的时长为主，写回向导参数保证生成成片时长一致
      if ($s('storyAiDuration') && $s('storyDuration')) $s('storyDuration').value = $s('storyAiDuration').value;
      const btn = revising ? $s('btnStoryAiRevise') : $s('btnStoryAiScript');
      const label = revising ? 'AI 修改中…' : 'AI 出稿中…';
      if (btn) { btn.disabled = true; btn.textContent = label; }
      try {
        const r = await post('/api/drama/ai-script', {
          requirement: req,
          theme: $s('storyTheme')?.value.trim() || '',
          productName: $s('storyProductName')?.value.trim() || '',
          duration: Number($s('storyAiDuration')?.value || 15),
          ratio: $s('storyRatio')?.value || '9:16',
          style: $s('storyStyle')?.value || 'family',
          protagonist: $s('storyProtagonist')?.value.trim() || '',
          characters: story.extras.map(x => ({ name: (x.name || '').trim(), desc: (x.desc || '').trim() })).filter(x => x.name),
          currentScript: revising ? cur : ''
        }, { timeoutMs: 150000 });
        if (!r.ok) throw new Error(r.error || '生成失败');
        story.scriptManual = true;
        story.script.text = r.text;
        if (ta) ta.value = r.text;
        if (reqEl && revising) reqEl.value = '';
        renderScriptUI();
        renderStoryGuide();
        renderSetupSummary();
        toast(revising ? '已按意见修改（约 ' + ((r.usage?.total_tokens || 0) / 1000).toFixed(1) + ' 千 token），可继续改或点「采用」' : 'AI 剧本已出稿（约 ' + ((r.usage?.total_tokens || 0) / 1000).toFixed(1) + ' 千 token），不满意就写意见修改', 'success');
      } catch (e) {
        toast((revising ? '修改失败：' : 'AI 出稿失败：') + e.message, 'error');
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = revising ? '按要求修改' : 'AI 出稿'; }
      }
    }
    $s('btnStoryAiScript')?.addEventListener('click', () => aiScriptCall(false));
    $s('btnStoryAiRevise')?.addEventListener('click', () => aiScriptCall(true));
    // 设定向导
    $s('btnStorySetupOpen')?.addEventListener('click', () => openStorySetup(1));
    $s('btnStoryWizClose')?.addEventListener('click', closeStorySetup);
    $s('btnStoryWizPrev')?.addEventListener('click', () => { if (story.wizStep > 1) { story.wizStep--; renderWizStep(); } });
    $s('btnStoryWizNext')?.addEventListener('click', () => {
      if (story.wizStep === 1) syncScriptFromWizard();
      if (story.wizStep === 2) prefillFromScript();
      if (story.wizStep === 4) return finishSetup();
      story.wizStep++;
      renderWizStep();
    });
    $s('storySetupModal')?.addEventListener('click', (e) => {
      if (e.target === $s('storySetupModal')) closeStorySetup();
    });
    // 配角
    $s('storyExtrasList')?.addEventListener('click', (e) => {
      const row = e.target.closest('.story-extra-row');
      if (!row) return;
      const i = Number(row.dataset.idx);
      if (e.target.closest('.extra-del')) { story.extras.splice(i, 1); renderExtras(); renderExtraTvs(); return; }
      if (e.target.closest('.extra-img')) { story.extraUploadIdx = i; $s('storyFileExtra')?.click(); }
    });
    // 配角形象预览（第 3 步）
    $s('storyExtraTvList')?.addEventListener('click', (e) => {
      const row = e.target.closest('[data-tvidx]');
      if (!row) return;
      const idx = Number(row.dataset.tvidx);
      if (e.target.closest('.extra-tv-gen')) storyExtraThreeView(idx);
      if (e.target.closest('.extra-tv-clear')) clearExtraTv(idx);
    });
    $s('storyExtrasList')?.addEventListener('input', (e) => {
      const row = e.target.closest('.story-extra-row');
      if (!row) return;
      const i = Number(row.dataset.idx);
      if (!story.extras[i]) return;
      if (e.target.classList.contains('extra-name')) story.extras[i].name = e.target.value;
      if (e.target.classList.contains('extra-desc')) story.extras[i].desc = e.target.value;
    });
    $s('btnStoryExtraAdd')?.addEventListener('click', () => {
      if (story.extras.length >= 4) return toast('配角最多 4 个', 'error');
      story.extras.push({ name: '', desc: '', image: null });
      renderExtras();
    });
    $s('storyFileExtra')?.addEventListener('change', (e) => {
      const f = e.target.files && e.target.files[0];
      e.target.value = '';
      uploadExtraImage(f);
    });
    $s('storyProductName')?.addEventListener('input', updateReadiness);
    $s('btnStoryThreeView')?.addEventListener('click', storyThreeView);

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
          updateReadiness();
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
        title: '确认开始自动生成？',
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
