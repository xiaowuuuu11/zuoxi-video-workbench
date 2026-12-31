/**
 * 剧情短视频服务（工作台「剧情短视频」栏目后端）
 *
 * 通过 scripts/novel-bridge.js 调用即梦短剧 CLI（jimeng-novel），把
 * 立项 → 建短剧项目并绑定商品原图 → 角色/场景图 → 视频分段 → 合成成片
 * 全流程包成工作台接口；所有付费步骤都先报价、等前端用户确认后再提交。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const engine = require('./story-engine');
const cliRunner = require('./scripts/cli-runner-client');

const ROOT = __dirname;
const DATA = path.join(ROOT, 'data');
const STORY_ROOT = path.join(DATA, 'story');
const UPLOADS = path.join(DATA, 'uploads');
const OUTPUTS = path.join(DATA, 'outputs');
const BRIDGE = path.join(__dirname, 'scripts', 'novel-bridge.js');
const NODE_EXE = process.execPath;

fs.mkdirSync(STORY_ROOT, { recursive: true });
fs.mkdirSync(UPLOADS, { recursive: true });
fs.mkdirSync(OUTPUTS, { recursive: true });

/* ---------------- 基础工具 ---------------- */
function parseJsonLoose(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  try { const j = JSON.parse(raw); if (j && typeof j === 'object') return j; } catch {}
  const lines = raw.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].startsWith('{')) continue;
    try { return JSON.parse(lines[i]); } catch {}
  }
  return null;
}

async function runNovelOnce(args, opts = {}) {
  const cwd = opts.cwd || ROOT;
  const timeoutMs = opts.timeoutMs || 60000;
  // 首选走独立 runner（规避服务进程内 spawn CLI 退化为退出码 5 的顽疾）；runner 不在则回退进程内 spawn
  const via = await cliRunner.runnerRun('novel', args, { cwd, timeoutMs });
  if (via) {
    return { code: via.code, stdout: via.stdout || '', stderr: via.stderr || '', json: parseJsonLoose(via.stdout || ''), error: via.error || '' };
  }
  return new Promise((resolve) => {
    const child = spawn(NODE_EXE, [BRIDGE, JSON.stringify(args), cwd], { windowsHide: true, cwd: ROOT });
    let stdout = '', stderr = '', settled = false;
    const finish = (code, extra) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const json = parseJsonLoose(stdout);
      resolve({ code, stdout, stderr, json, error: extra || '' });
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      finish(124, 'CLI 执行超时');
    }, timeoutMs);
    child.stdout.on('data', d => { stdout += d.toString(); });
    child.stderr.on('data', d => { stderr += d.toString(); });
    child.on('error', err => finish(1, '启动短剧 CLI 失败：' + err.message));
    child.on('close', code => finish(code == null ? 1 : code));
  });
}

// 即梦 CLI 偶发返回退出码 5 且无任何输出（本项目已知问题，server.js runCliRetry 同源注释：
// "服务进程直接 spawn 即梦 CLI 时，首次调用成功、随后连续返回退出码 5"）。
// 重试条件收紧：退出码非 0、完全无输出、无 JSON、非超时（124）——这是 CLI 启动即崩溃的
// 特征，任务不可能已提交，重试安全；超时与带 JSON 的业务回执一律不重试，防 node run 双重扣费。
async function runNovel(args, opts = {}) {
  const attempts = opts.attempts || 3;
  let last = null;
  for (let i = 0; i < attempts; i++) {
    last = await runNovelOnce(args, opts);
    if (last.code === 0) return last;
    if (last.json && (last.json.ok === false || last.json.data)) return last;
    const crashed = last.code !== 124
      && !(last.stdout || '').trim() && !(last.stderr || '').trim()
      && !last.json && !last.error;
    if (!crashed || i === attempts - 1) return last;
    await new Promise(r => setTimeout(r, 600 * (i + 1)));
  }
  return last;
}

function cliError(r) {
  if (!r) return '未知错误';
  const j = r.json;
  if (j) {
    const err = j.error;
    if (typeof err === 'string' && err.trim()) return err.trim();
    if (err && typeof err === 'object') {
      const msg = err.message || err.hint || err.code || '';
      if (msg) return String(msg);
    }
    if (typeof j.message === 'string' && j.message.trim()) return j.message.trim();
    if (typeof j.hint === 'string' && j.hint.trim()) return j.hint.trim();
  }
  const s = (r.stderr || r.stdout || '').trim();
  if (s) return s.replace(/\s+/g, ' ').slice(0, 300);
  return r.error || ('CLI 退出码 ' + r.code);
}

function cliOk(r) {
  if (!r || r.code !== 0) return false;
  const j = r.json;
  if (!j) return false;
  if (typeof j.status === 'string') return j.status === 'success' || j.status === 'ok';
  if (typeof j.ok === 'boolean') return j.ok;
  if (typeof j.success === 'boolean') return j.success;
  return true;
}

function envObj(j) {
  if (!j) return {};
  if (j.data && typeof j.data === 'object') return j.data;
  return j;
}

function validSid(sid) {
  return typeof sid === 'string' && /^[a-z0-9]{6,24}$/i.test(sid);
}
function sidDir(sid) { return path.join(STORY_ROOT, sid); }
function metaFile(sid) { return path.join(sidDir(sid), 'meta.json'); }
function loadMeta(sid) {
  if (!validSid(sid)) return null;
  try { return JSON.parse(fs.readFileSync(metaFile(sid), 'utf8')); } catch { return null; }
}
function saveMeta(meta) {
  meta.updatedAt = Date.now();
  try {
    fs.mkdirSync(sidDir(meta.sid), { recursive: true });
    fs.writeFileSync(metaFile(meta.sid), JSON.stringify(meta, null, 2), 'utf8');
  } catch {}
}
function newSid() { return crypto.randomBytes(5).toString('hex'); }
function safeName(name) {
  return String(name || '').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 80) || 'file';
}
function uniqueOutputRel(sid, rel) { return `story_${sid}/${rel}`; }
function copyToOutputs(sid, srcFile, rel) {
  try {
    const dest = path.join(OUTPUTS, 'story_' + sid, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(srcFile, dest);
    return '/outputs/' + uniqueOutputRel(sid, rel.split(path.sep).join('/'));
  } catch { return ''; }
}
function listFiles(dir, exts) {
  try {
    return fs.readdirSync(dir)
      .filter(f => exts.includes(path.extname(f).toLowerCase()))
      .map(f => path.join(dir, f))
      .filter(f => { try { return fs.statSync(f).isFile(); } catch { return false; } });
  } catch { return []; }
}

function defaultStatus() {
  return {
    init: { state: 'idle', error: '' },
    assets: { state: 'idle', price: null, balance: null, affordable: null, error: '', outputs: [] },
    videos: { state: 'idle', price: null, balance: null, affordable: null, error: '', segments: [] },
    compose: { state: 'idle', error: '', url: '' }
  };
}

function projectSummary(meta) {
  const s = meta.status || {};
  let stage = '待立项';
  if (s.compose?.state === 'done') stage = '已成片';
  else if (s.videos?.state === 'done') stage = '视频已出';
  else if (s.assets?.state === 'done') stage = '资产已出';
  else if (meta.projectId) stage = '已建项目';
  else if (meta.plan) stage = '已出分镜';
  return { sid: meta.sid, title: meta.input?.title || meta.plan?.input?.title || '未命名', updatedAt: meta.updatedAt, projectId: meta.projectId || null, stage };
}

/* ---------------- 具体步骤 ---------------- */
/* ---------------- 配置与自动空间 ---------------- */
function loadConfig() {
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.default.json'), 'utf8')) || {}; } catch {}
  try {
    const u = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
    if (u && typeof u === 'object') cfg = Object.assign({}, cfg, u);
  } catch {}
  return cfg;
}

const TEAM_SPACE_ID = String((loadConfig().story || {}).teamSpaceId || '7678901726447047961');

// 自动切到配置的团队空间：登录后当前空间不一致时自动执行一次 space use
const spaceFixState = { at: 0, inflight: null };
async function autoFixSpace() {
  if (!TEAM_SPACE_ID) return;
  if (Date.now() - spaceFixState.at < 120000) return;
  if (spaceFixState.inflight) return spaceFixState.inflight;
  spaceFixState.at = Date.now();
  spaceFixState.inflight = (async () => {
    try {
      const sp = await runNovel(['space', 'list', '-j'], { timeoutMs: 20000 });
      const cur = envObj(sp.json)?.current;
      if (!cur || String(cur.team_id) === TEAM_SPACE_ID) return;
      const use = await runNovel(['space', 'use', TEAM_SPACE_ID, '-j'], { timeoutMs: 30000 });
      if (cliOk(use)) console.log('[story] 已自动切换到团队空间 ' + TEAM_SPACE_ID);
      else console.warn('[story] 自动切换空间失败：' + cliError(use));
    } catch (e) {
      console.warn('[story] 自动切换空间异常：' + (e.message || e));
    } finally {
      spaceFixState.inflight = null;
      spaceFixState.at = Date.now();
    }
  })();
  return spaceFixState.inflight;
}

// meta 查询做短缓存 + 串行化，避免并发重复探测 CLI
let cliMetaCache = { at: 0, data: null, inflight: null };
async function fetchCliMeta(force) {
  if (!force && cliMetaCache.data && Date.now() - cliMetaCache.at < 4000) return cliMetaCache.data;
  if (cliMetaCache.inflight) return cliMetaCache.inflight;
  cliMetaCache.inflight = (async () => {
    const [st, acc, cr, sp] = await Promise.all([
      runNovel(['status', '-j'], { timeoutMs: 15000 }),
      runNovel(['account', 'get', '-j'], { timeoutMs: 20000 }),
      runNovel(['credit', 'get', '-j'], { timeoutMs: 20000 }),
      runNovel(['space', 'list', '-j'], { timeoutMs: 20000 })
    ]);
    const stJson = st.json || {};
    const loggedIn = stJson.logged_in === true || stJson.data?.loggedIn === true || stJson.status === 'logged_in';
    const accData = envObj(acc.json);
    const crData = envObj(cr.json);
    const spData = envObj(sp.json);
    const installed = !!(st.json || acc.json || cr.json);
    if (loggedIn) await autoFixSpace();
    const data = {
      installed,
      loggedIn,
      account: accData?.name || '',
      space: spData?.current ? { name: spData.current.name || '', teamId: String(spData.current.team_id || '0') } : null,
      balance: typeof crData?.balance === 'number' ? crData.balance : null,
      statusHint: stJson.hint || '',
      error: installed ? '' : cliError(st),
      rawError: installed ? '' : (st.stderr || st.error || '')
    };
    cliMetaCache = { at: Date.now(), data, inflight: null };
    return data;
  })();
  const r = await cliMetaCache.inflight;
  cliMetaCache.inflight = null;
  return r;
}

/* ---------------- 页面内登录（device-code 授权流） ---------------- */
let loginWait = null; // { proc, stdout, stderr, done, result, challenge, startedAt }

function loginWaitSnapshot() {
  if (!loginWait) return null;
  return {
    pending: !loginWait.done,
    challenge: loginWait.challenge || null,
    result: loginWait.result || null,
    startedAt: loginWait.startedAt
  };
}

function parseLoginResult(stdout) {
  const j = parseJsonLoose(stdout);
  const d = envObj(j);
  const s = String(d.status || '');
  if (s === 'logged_in' || s === 'reused') return { loggedIn: true };
  if (s === 'authorization_required') return { pending: true };
  return { ok: false, error: cliError({ code: 1, stdout, json: j }) };
}

async function loginStart() {
  // 已登录直接返回
  const st = await runNovel(['status', '-j'], { timeoutMs: 15000 });
  const stJson = st.json || {};
  const loggedIn = stJson.logged_in === true || stJson.data?.loggedIn === true || stJson.status === 'logged_in';
  if (loggedIn) {
    cliMetaCache = { at: 0, data: null, inflight: null };
    return { ok: true, loggedIn: true };
  }
  // 已有等待中的授权流程则复用
  if (loginWait && !loginWait.done) {
    return { ok: true, pending: true, challenge: loginWait.challenge, reuse: true };
  }
  // 发起非交互授权，拿到 challenge
  const r = await runNovel(['login', '--non-interactive', '-j'], { timeoutMs: 60000 });
  if (!cliOk(r)) return { ok: false, error: '发起登录失败：' + cliError(r) };
  const d = envObj(r.json);
  if (d.status === 'logged_in' || d.status === 'reused') {
    cliMetaCache = { at: 0, data: null, inflight: null };
    return { ok: true, loggedIn: true };
  }
  const challenge = d.challenge || null;
  if (!challenge || !challenge.deviceCode) {
    return { ok: false, error: 'CLI 未返回授权链接：' + JSON.stringify(d).slice(0, 200) };
  }
  // 启动后台等待进程，完成凭据交换
  const proc = spawn(NODE_EXE, [BRIDGE, JSON.stringify(['login', '--wait', '--device-code', String(challenge.deviceCode), '--timeout', '900', '-j']), ROOT], { windowsHide: true, cwd: ROOT });
  loginWait = { proc, stdout: '', stderr: '', done: false, result: null, challenge, startedAt: Date.now() };
  proc.stdout.on('data', x => { loginWait.stdout += x.toString(); });
  proc.stderr.on('data', x => { loginWait.stderr += x.toString(); });
  proc.on('error', err => { if (loginWait) { loginWait.done = true; loginWait.result = { ok: false, error: err.message }; } });
  proc.on('close', code => {
    const w = loginWait;
    if (!w) return;
    w.done = true;
    const parsed = parseLoginResult(w.stdout);
    w.result = parsed.loggedIn ? { ok: true, loggedIn: true } : { ok: false, error: parsed.error || ('登录等待退出码 ' + code) };
    if (parsed.loggedIn) cliMetaCache = { at: 0, data: null, inflight: null };
  });
  return { ok: true, pending: true, challenge };
}

function loginCancel() {
  if (loginWait && !loginWait.done) {
    try { loginWait.proc.kill(); } catch {}
    loginWait.done = true;
    loginWait.result = { ok: false, error: '已取消登录' };
  }
  loginWait = null;
  return { ok: true };
}

function loginPoll() {
  if (!loginWait) return { ok: true, pending: false };
  if (!loginWait.done) return Object.assign({ ok: true }, loginWaitSnapshot());
  const result = loginWait.result || { ok: false, error: '登录未完成' };
  if (result.loggedIn) loginWait = null;
  return Object.assign({ ok: true }, result);
}


function writeProjectFiles(meta) {
  const dir = sidDir(meta.sid);
  fs.mkdirSync(path.join(dir, 'source'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'shots'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'cast'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'out', 'E01'), { recursive: true });
  // 保存本地分镜文档，便于排查与重放
  try { fs.writeFileSync(path.join(dir, 'story.md'), meta.plan.scriptText || '', 'utf8'); } catch {}
}

function segmentList(meta) {
  try {
    return engine.groupSegments(meta.plan, meta.input.model);
  } catch { return []; }
}

async function bindRoleImageNode(meta) {
  const ri = meta.input && meta.input.roleImage;
  if (!ri || !ri.file) return null;
  const cwd = sidDir(meta.sid);
  const srcDir = path.join(cwd, 'source');
  fs.mkdirSync(srcDir, { recursive: true });
  const srcUpload = path.join(UPLOADS, path.basename(ri.file));
  if (!fs.existsSync(srcUpload)) throw new Error('找不到已上传的主角参考图，请重新上传');
  const ext = path.extname(srcUpload).toLowerCase() || '.png';
  const dest = path.join(srcDir, `主角参考图${ext}`);
  if (!fs.existsSync(dest)) fs.copyFileSync(srcUpload, dest);
  const key = meta.plan.role.key;
  const r = await runNovel(['node', 'create', '--key', key, '--type', 'image', '--name', '主角参考图', '--asset', `file:${dest}`, '-j'], { cwd, timeoutMs: 180000 });
  if (!cliOk(r)) throw new Error('绑定主角参考图失败：' + cliError(r));
  meta.roleNode = { key, file: '/uploads/' + path.basename(ri.file), name: ri.name || '主角参考图' };
  meta.roleRefKey = key;
  return key;
}

async function bindSceneImageNode(meta) {
  const si = meta.input && meta.input.sceneImage;
  if (!si || !si.file) return null;
  const cwd = sidDir(meta.sid);
  const srcDir = path.join(cwd, 'source');
  fs.mkdirSync(srcDir, { recursive: true });
  const srcUpload = path.join(UPLOADS, path.basename(si.file));
  if (!fs.existsSync(srcUpload)) throw new Error('找不到已上传的场景参考图，请重新上传');
  const ext = path.extname(srcUpload).toLowerCase() || '.png';
  const dest = path.join(srcDir, `场景参考图${ext}`);
  if (!fs.existsSync(dest)) fs.copyFileSync(srcUpload, dest);
  const key = meta.plan.scene.key;
  const r = await runNovel(['node', 'create', '--key', key, '--type', 'image', '--name', '场景参考图', '--asset', `file:${dest}`, '-j'], { cwd, timeoutMs: 180000 });
  if (!cliOk(r)) throw new Error('绑定场景参考图失败：' + cliError(r));
  meta.sceneNode = { key, file: '/uploads/' + path.basename(si.file), name: si.name || '场景参考图' };
  return key;
}

function pendingAssetKeys(meta) {
  const keys = [];
  // 三视图（穿商品）已生成时，视频参考直接引用三视图，不再生成/绑普通角色卡
  if (!(meta.input && meta.input.roleImage && meta.input.roleImage.file) && !(meta.threeview && meta.threeview.key && meta.threeview.state === 'done')) keys.push(meta.plan.role.key);
  // 配角：未传参考图的才需要 AI 生成
  for (const ex of (meta.plan.extras || [])) {
    if (!(ex.image && ex.image.file)) keys.push(ex.key);
  }
  if (!(meta.input && meta.input.sceneImage && meta.input.sceneImage.file)) keys.push(meta.plan.scene.key);
  return keys;
}

// 配角参考图直绑（原图不重画）
async function bindExtraImageNode(meta, ex) {
  const cwd = sidDir(meta.sid);
  const srcDir = path.join(cwd, 'source');
  fs.mkdirSync(srcDir, { recursive: true });
  const srcUpload = path.join(UPLOADS, path.basename(ex.image.file));
  if (!fs.existsSync(srcUpload)) throw new Error(`找不到配角「${ex.alias}」的参考图，请重新上传`);
  const ext = path.extname(srcUpload).toLowerCase() || '.png';
  const dest = path.join(srcDir, `配角${ex.idx}参考图${ext}`);
  if (!fs.existsSync(dest)) fs.copyFileSync(srcUpload, dest);
  const r = await runNovel(['node', 'create', '--key', ex.key, '--type', 'image', '--name', `配角${ex.idx}·${ex.alias}参考图`, '--asset', `file:${dest}`, '-j'], { cwd, timeoutMs: 180000 });
  if (!cliOk(r)) throw new Error(`绑定配角「${ex.alias}」参考图失败：` + cliError(r));
  return ex.key;
}

// 确保 CLI 项目与商品原图节点就绪（第 1 步 init 与三视图生成共用）
async function ensureProjectCore(meta) {
  const cwd = sidDir(meta.sid);
  writeProjectFiles(meta);
  if (!meta.projectId) {
    const r = await runNovel(['init', '--title', meta.input.title, '-j'], { cwd, timeoutMs: 120000 });
    if (!cliOk(r)) throw new Error('新建短剧项目失败：' + cliError(r));
    const d = envObj(r.json);
    if (!d.projectId) throw new Error('新建短剧项目未返回项目 ID');
    meta.projectId = d.projectId;
    meta.projectName = d.name || meta.input.title;
    meta.canvasUrl = d.url || '';
  }
  // 商品原图落到项目 source/ 并直绑（绝不 node run 重画）
  if (!(meta.productNodes && meta.productNodes.length)) {
    const srcDir = path.join(cwd, 'source');
    fs.mkdirSync(srcDir, { recursive: true });
    const productNodes = [];
    for (let i = 0; i < meta.images.length; i++) {
      const img = meta.images[i];
      const srcUpload = path.join(UPLOADS, path.basename(img.file));
      if (!fs.existsSync(srcUpload)) throw new Error('找不到已上传的商品图，请重新上传');
      const ext = path.extname(srcUpload).toLowerCase() || '.png';
      const destName = `商品图${i + 1}${ext}`;
      const dest = path.join(srcDir, destName);
      if (!fs.existsSync(dest)) fs.copyFileSync(srcUpload, dest);
      const key = i === 0 ? 'product/商品.正面' : `product/商品.图${i + 1}`;
      const label = i === 0 ? '正面' : `图${i + 1}`;
      const r = await runNovel(['node', 'create', '--key', key, '--type', 'image', '--name', `商品原图·${label}`, '--asset', `file:${dest}`, '-j'], { cwd, timeoutMs: 180000 });
      if (!cliOk(r)) throw new Error(`绑定商品图「${img.name}」失败：` + cliError(r));
      productNodes.push({ key, label, file: '/uploads/' + path.basename(img.file), name: img.name });
    }
    meta.productNodes = productNodes;
  }
  return cwd;
}

async function ensureAssetNodes(meta) {
  const role = meta.plan.role;
  const scene = meta.plan.scene;
  const cwd = sidDir(meta.sid);
  if (meta.threeview && meta.threeview.key && meta.threeview.state === 'done') {
    // 「主角穿着商品」三视图已生成：视频参考直接引用它，跳过普通角色卡
    // （三视图失败/生成中不算数：回落到角色卡或直绑图，避免引用空节点）
  } else if (meta.input && meta.input.roleImage && meta.input.roleImage.file) {
    // 已上传主角参考图：直绑原图，不用图片模型重画（不扣图片积分）
    await bindRoleImageNode(meta);
  } else {
    // 官方规范：角色无头三视图为 16:9 横构图；场景母版为 16:9 横版（竖屏片也直接挂 16:9）
    const r1 = await runNovel(['node', 'create', '--key', role.key, '--type', 'role', '--name', role.name, '--model', engine.IMAGE_MODEL, '--prompt', role.prompt, '--param', 'ratio=16:9', '-j'], { cwd, timeoutMs: 60000 });
    if (!cliOk(r1)) throw new Error('创建角色卡失败：' + cliError(r1));
  }
  if (meta.input && meta.input.sceneImage && meta.input.sceneImage.file) {
    // 已上传场景参考图：直绑原图，不重画
    await bindSceneImageNode(meta);
  } else {
    const r2 = await runNovel(['node', 'create', '--key', scene.key, '--type', 'scene', '--name', scene.name, '--model', engine.IMAGE_MODEL, '--prompt', scene.prompt, '--param', 'ratio=16:9', '-j'], { cwd, timeoutMs: 60000 });
    if (!cliOk(r2)) throw new Error('创建场景卡失败：' + cliError(r2));
  }
  // 配角：传图直绑，否则 AI 生成官方无头三视图卡
  for (const ex of (meta.plan.extras || [])) {
    if (ex.image && ex.image.file) {
      await bindExtraImageNode(meta, ex);
    } else {
      const re = await runNovel(['node', 'create', '--key', ex.key, '--type', 'role', '--name', ex.alias, '--model', engine.IMAGE_MODEL, '--prompt', ex.prompt, '--param', 'ratio=16:9', '-j'], { cwd, timeoutMs: 60000 });
      if (!cliOk(re)) throw new Error(`创建配角「${ex.alias}」角色卡失败：` + cliError(re));
    }
  }
  meta.assetKeys = pendingAssetKeys(meta);
  meta.assetsModel = engine.IMAGE_MODEL;
  saveMeta(meta);
}

async function ensureVideoNodes(meta) {
  const cwd = sidDir(meta.sid);
  await ensureAssetNodes(meta);
  const segments = segmentList(meta);
  // 写 shots/E01.md
  const md = engine.buildShotsMarkdown(meta.plan, segments);
  fs.writeFileSync(path.join(cwd, 'shots', 'E01.md'), md, 'utf8');
  // 商品原图节点
  const productKey = meta.productNodes?.[0]?.key;
  if (!productKey) throw new Error('还没有绑定商品原图节点，请先完成第 1 步');
  for (const seg of segments) {
    const args = ['node', 'create', '--key', seg.key, '--type', 'video', '--name', seg.name, '--model', meta.input.model, '--prompt-file', `shots/E01.md#S${seg.key.split('S').pop()}`];
    if (seg.useProduct) args.push('--ref', `商品=node:${productKey}`);
    // 主角参考：三视图成功用三视图；否则用资产阶段就绪的角色卡/直绑图节点
    const roleRef = (meta.threeview && meta.threeview.state === 'done' && meta.roleRefKey) ? meta.roleRefKey : meta.plan.role.key;
    args.push('--ref', `${meta.plan.role.alias}=node:${roleRef}`);
    // 配角：只绑本段提示词里实际出场的（官方规则：{{别名}} 与 --ref 一一对应，绑而不用反而害一致性）
    const castList = Array.isArray(seg.cast) ? seg.cast : null;
    for (const ex of (meta.plan.extras || [])) {
      if (ex.alias !== meta.plan.role.alias && (!castList || castList.includes(ex.alias))) {
        args.push('--ref', `${ex.alias}=node:${ex.key}`);
      }
    }
    args.push('--ref', `${meta.plan.scene.alias}=node:${meta.plan.scene.key}`);
    args.push('--param', `ratio=${meta.input.ratio}`, '--param', `resolution=${meta.input.resolution}`, '--param', `duration=${seg.duration}`, '-j');
    const r = await runNovel(args, { cwd, timeoutMs: 60000 });
    if (!cliOk(r)) throw new Error(`创建视频节点 ${seg.key} 失败：` + cliError(r));
  }
  meta.videoSegments = segments.map(s => ({ key: s.key, name: s.name, start: s.start, end: s.end, duration: s.duration }));
  saveMeta(meta);
}

async function estimateKeys(meta, keys) {
  const cwd = sidDir(meta.sid);
  const args = ['credit', 'estimate'];
  for (const k of keys) args.push('--key', k);
  args.push('-j');
  const r = await runNovel(args, { cwd, timeoutMs: 60000 });
  if (!cliOk(r)) throw new Error('报价失败：' + cliError(r));
  const d = envObj(r.json);
  let price = null;
  if (typeof d.estimatedCredits === 'number') price = d.estimatedCredits;
  else if (typeof d.totalCredits === 'number') price = d.totalCredits;
  else if (typeof d.total === 'number') price = d.total;
  else if (Array.isArray(d.items)) price = d.items.reduce((sum, it) => sum + (Number(it.estimatedCredits) || 0), 0);
  if (price == null) price = 0;
  let balance = null;
  try {
    const cr = await runNovel(['credit', 'get', '-j'], { cwd, timeoutMs: 20000 });
    if (cliOk(cr)) balance = envObj(cr.json).balance ?? null;
  } catch {}
  const affordable = typeof balance === 'number' ? balance >= price : (typeof d.affordable === 'boolean' ? d.affordable : null);
  return { price, balance, affordable, items: d.items || [], raw: d };
}

function setError(meta, step, msg) {
  meta.status[step] = Object.assign({}, meta.status[step], { state: 'error', error: String(msg || '未知错误'), finishedAt: Date.now() });
  saveMeta(meta);
}

function runAsync(meta, step, task) {
  task().catch(err => {
    const fresh = loadMeta(meta.sid) || meta;
    setError(fresh, step, err.message || err);
  });
}

async function collectAssetsOutputs(meta) {
  const cwd = sidDir(meta.sid);
  const castFiles = listFiles(path.join(cwd, 'cast'), ['.png', '.jpg', '.jpeg', '.webp']);
  const outputs = [];
  const roleName = meta.plan.role.name;
  const sceneName = meta.plan.scene.name;
  if (meta.threeview && meta.threeview.key && meta.threeview.url) {
    outputs.push({ key: meta.threeview.key, label: '主角三视图（穿商品）', url: meta.threeview.url, file: path.basename(meta.threeview.url) });
  }
  if (meta.roleNode && meta.roleNode.file) {
    outputs.push({ key: meta.plan.role.key, label: '主角参考图（上传）', url: meta.roleNode.file, file: path.basename(meta.roleNode.file) });
  }
  if (meta.sceneNode && meta.sceneNode.file) {
    outputs.push({ key: meta.plan.scene.key, label: '场景参考图（上传）', url: meta.sceneNode.file, file: path.basename(meta.sceneNode.file) });
  }
  for (const ex of (meta.plan.extras || [])) {
    if (ex.image && ex.image.file) {
      outputs.push({ key: ex.key, label: `配角「${ex.alias}」参考图（上传）`, url: ex.image.file, file: path.basename(ex.image.file) });
    }
  }
  for (const file of castFiles) {
    const base = path.basename(file);
    let key = '', label = base.replace(/\.[^.]+$/, '');
    if (base.startsWith(roleName)) { key = meta.plan.role.key; label = roleName; }
    else if (base.startsWith(sceneName)) { key = meta.plan.scene.key; label = sceneName; }
    else {
      const ex = (meta.plan.extras || []).find(e => base.startsWith(e.alias) || base.includes(`配角${e.idx}`));
      if (ex) { key = ex.key; label = `配角·${ex.alias}`; }
      else continue;
    }
    const url = copyToOutputs(meta.sid, file, path.join('cast', base));
    if (url) outputs.push({ key, label, url, file: base });
  }
  return outputs;
}

async function collectVideoOutputs(meta) {
  const cwd = sidDir(meta.sid);
  const outDir = path.join(cwd, 'out', 'E01');
  const files = listFiles(outDir, ['.mp4', '.mov', '.webm']);
  const segs = meta.videoSegments || [];
  const results = [];
  for (const seg of segs) {
    // CLI 命名：E01/S01 -> S01.mp4；容错按文件名匹配
    const code = seg.key.split('/').pop();
    let file = files.find(f => path.basename(f).toLowerCase() === (code + '.mp4').toLowerCase())
      || files.find(f => path.basename(f).toLowerCase().startsWith(code.toLowerCase()) && /\.(mp4|mov|webm)$/i.test(f));
    if (!file) continue;
    const url = copyToOutputs(meta.sid, file, path.join('out', 'E01', path.basename(file)));
    if (url) results.push({ key: seg.key, name: seg.name, start: seg.start, end: seg.end, duration: seg.duration, url, file: path.basename(file) });
  }
  return results;
}

/* ---------------- 路由处理 ---------------- */
async function handle(req, res, p, helpers) {
  const { send, readBody, parseMultipart } = helpers;

  if (p === '/api/story/meta' && req.method === 'GET') {
    const [cli, projects] = await Promise.all([
      fetchCliMeta(),
      Promise.resolve(listProjects())
    ]);
    return send(res, 200, {
      ok: true,
      novel: cli,
      models: engine.VIDEO_MODELS,
      imageModel: engine.IMAGE_MODEL,
      ratios: engine.RATIOS,
      durations: engine.DURATIONS,
      projects
    });
  }

  if (p === '/api/story/login' && req.method === 'POST') {
    try {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      if (body.action === 'cancel') return send(res, 200, loginCancel());
      const r = await loginStart();
      return send(res, 200, r);
    } catch (e) {
      return send(res, 400, { ok: false, error: '登录流程异常：' + (e.message || e) });
    }
  }

  if (p === '/api/story/login' && req.method === 'GET') {
    return send(res, 200, loginPoll());
  }

  if (p === '/api/story/upload' && req.method === 'POST') {
    try {
      const buf = await readBody(req);
      const parts = parseMultipart(buf, req.headers['content-type']);
      const filePart = parts.find(x => x.filename);
      if (!filePart) return send(res, 400, { ok: false, error: '未收到文件' });
      const ext = path.extname(filePart.filename || '').toLowerCase();
      if (!['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.mp4', '.mov', '.mkv', '.avi'].includes(ext)) return send(res, 400, { ok: false, error: '只支持上传图片（png/jpg/webp）或视频（mp4/mov/mkv/avi）' });
      const name = `story_${Date.now()}_${crypto.randomBytes(3).toString('hex')}${ext}`;
      fs.writeFileSync(path.join(UPLOADS, name), filePart.data);
      return send(res, 200, { ok: true, file: '/uploads/' + name, name: filePart.filename || name, size: filePart.data.length });
    } catch (e) {
      return send(res, 400, { ok: false, error: '上传失败：' + (e.message || e) });
    }
  }

  if (p === '/api/story/plan' && req.method === 'POST') {
    try {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const images = (Array.isArray(body.images) ? body.images : [])
        .map(x => ({ file: String(x.file || ''), name: String(x.name || '商品图') }))
        .filter(x => x.file && fs.existsSync(path.join(UPLOADS, path.basename(x.file))));
      if (!images.length) return send(res, 400, { ok: false, error: '请先上传至少 1 张商品图' });
      let roleImage = null;
      if (body.roleImage && body.roleImage.file) {
        const rn = path.basename(String(body.roleImage.file));
        if (!fs.existsSync(path.join(UPLOADS, rn))) return send(res, 400, { ok: false, error: '主角参考图不存在，请重新上传' });
        roleImage = { file: '/uploads/' + rn, name: String(body.roleImage.name || '主角参考图').slice(0, 80) };
      }
      let sceneImage = null;
      if (body.sceneImage && body.sceneImage.file) {
        const sn = path.basename(String(body.sceneImage.file));
        if (!fs.existsSync(path.join(UPLOADS, sn))) return send(res, 400, { ok: false, error: '场景参考图不存在，请重新上传' });
        sceneImage = { file: '/uploads/' + sn, name: String(body.sceneImage.name || '场景参考图').slice(0, 80) };
      }
      // 配角（0~4 个）：称呼 + 描述 / 参考图 / 留空 AI 原创生成
      const characters = [];
      for (const c of (Array.isArray(body.characters) ? body.characters : []).slice(0, 4)) {
        const entry = {
          name: String((c && c.name) || '').trim().slice(0, 12),
          desc: String((c && c.desc) || '').trim().slice(0, 120)
        };
        if (c && c.image && c.image.file) {
          const cn = path.basename(String(c.image.file));
          if (!fs.existsSync(path.join(UPLOADS, cn))) return send(res, 400, { ok: false, error: `配角「${entry.name || c.image.name}」的参考图不存在，请重新上传` });
          entry.image = { file: '/uploads/' + cn, name: String(c.image.name || '配角参考图').slice(0, 80) };
        }
        if (entry.name || entry.desc || entry.image) characters.push(entry);
      }
      const input = engine.normalizeInput(Object.assign({}, body, { images, roleImage, sceneImage, characters }));
      const plan = engine.buildPlan(input);
      let meta = body.sid && validSid(body.sid) ? loadMeta(body.sid) : null;
      const isNew = !meta;
      if (!meta) {
        meta = { sid: newSid(), createdAt: Date.now(), status: defaultStatus() };
      }
      const prevRoleImage = meta.input?.roleImage?.file || '';
      if (prevRoleImage !== (roleImage?.file || '')) meta.roleNode = null;
      const prevSceneImage = meta.input?.sceneImage?.file || '';
      if (prevSceneImage !== (sceneImage?.file || '')) meta.sceneNode = null;
      // 商品图 / 商品名 / 主角描述变化后，旧的商品绑定与「穿商品三视图」失效，需重新绑定/生成
      const prodKeyOf = (arr) => (arr || []).map(x => x.file).join('|');
      if (prodKeyOf(meta.images) !== prodKeyOf(images)
        || (meta.input?.productName || '') !== (input.productName || '')
        || (meta.input?.protagonistCustom || '') !== (input.protagonistCustom || '')) {
        meta.productNodes = null;
        meta.threeview = null;
        meta.roleRefKey = null;
      }
      meta.input = input;
      meta.images = images.map(x => ({ file: x.file, name: x.name }));
      meta.plan = plan;
      // 配角「形象预览」回填：已生成预览且这次没传新参考图时，以预览图为准（直绑原图，不再盲生成）
      // 用户在前端传了新图则传图优先；用户删除配角后按称呼匹配，避免错位
      const etv = meta.extraThreeviews || {};
      (meta.plan.extras || []).forEach((ex, i) => {
        const st = etv[i + 1];
        const uploaded = input.characters && input.characters[i] && input.characters[i].image;
        if (st && st.state === 'done' && st.uploadFile && !uploaded) {
          const sameName = !st.name || !input.characters[i]?.name || st.name === input.characters[i].name;
          if (sameName) {
            ex.image = { file: st.uploadFile, name: '配角形象预览' };
            ex.key = `cast/配角${i + 1}.参考`;
            meta.input.characters[i] = Object.assign({}, meta.input.characters[i] || { name: ex.alias, desc: ex.desc }, { image: ex.image });
          }
        }
      });
      meta.status = Object.assign(defaultStatus(), {
        // 重新生成剧情时，已建项目和商品绑定保留，其余生成结果重置
        init: meta.projectId ? { state: 'done', error: '' } : { state: 'idle', error: '' }
      });
      meta.assets = { state: 'idle', price: null, balance: null, affordable: null, error: '', outputs: [] };
      meta.videos = { state: 'idle', price: null, balance: null, affordable: null, error: '', segments: [] };
      meta.compose = { state: 'idle', error: '', url: '' };
      meta.finalUrl = '';
      meta.assetKeys = [];
      meta.videoSegments = [];
      saveMeta(meta);
      writeProjectFiles(meta);
      return send(res, 200, { ok: true, sid: meta.sid, created: isNew, project: meta });
    } catch (e) {
      return send(res, 400, { ok: false, error: '生成分镜失败：' + (e.message || e) });
    }
  }

  if (p === '/api/story/project' && req.method === 'GET') {
    const u = new URL(req.url, 'http://local');
    const sid = u.searchParams.get('sid');
    const meta = loadMeta(sid);
    if (!meta) return send(res, 404, { ok: false, error: '项目不存在' });
    // 运行中实时计算 x/y 进度（读产出目录，不落盘）：资产数 cast/ 新图，视频数 out/E01 分段文件
    try {
      const cwd = sidDir(meta.sid);
      if (meta.status.assets?.state === 'running' && meta.status.assets.startedAt) {
        const total = (meta.assetKeys || []).length;
        const castDir = path.join(cwd, 'cast');
        const done = total ? ((listFiles(castDir, ['.png', '.jpg', '.jpeg', '.webp']) || [])
          .filter(f => fs.statSync(f).mtimeMs > meta.status.assets.startedAt - 5000)).length : 0;
        meta.status.assets = Object.assign({}, meta.status.assets, { progress: { done: Math.min(done, total), total } });
      }
      if (meta.status.videos?.state === 'running') {
        const segs = meta.videoSegments || [];
        const outDir = path.join(cwd, 'out', 'E01');
        const files = (listFiles(outDir, ['.mp4', '.mov', '.webm']) || []).map(f => path.basename(f).toLowerCase());
        const done = segs.filter(s => {
          const code = s.key.split('/').pop().toLowerCase();
          return files.includes(code + '.mp4') || files.some(f => f.startsWith(code) && /\.(mp4|mov|webm)$/.test(f));
        }).length;
        meta.status.videos = Object.assign({}, meta.status.videos, { progress: { done, total: segs.length } });
      }
    } catch {}
    return send(res, 200, { ok: true, project: meta });
  }

  // 「主角穿着商品」/「配角形象」官方无头三视图：生成后自动替换视频生成的角色参考
  // body.extraIdx >= 1 时为第 extraIdx 个配角生成形象预览（不穿商品）；否则为主角穿商品三视图
  if (p === '/api/story/threeview' && req.method === 'POST') {
    let errSid = '';
    let extraIdx = 0;
    try {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      errSid = body.sid;
      extraIdx = Math.max(0, Math.min(4, Number(body.extraIdx) || 0));
      const meta = loadMeta(body.sid);
      if (!meta || !meta.plan) return send(res, 400, { ok: false, error: '请先上传商品图并生成剧情分镜' });
      if (!meta.input.productName) return send(res, 400, { ok: false, error: '请先填写商品名' });
      if (!meta.images.length) return send(res, 400, { ok: false, error: '请先上传商品图' });
      const ex = extraIdx ? (meta.plan.extras || [])[extraIdx - 1] : null;
      if (extraIdx && !ex) return send(res, 400, { ok: false, error: '该配角不存在，请先在第 2 步添加' });
      if (!extraIdx && meta.threeview && meta.threeview.state === 'running') return send(res, 409, { ok: false, error: '三视图正在生成中，请稍候' });
      if (extraIdx) {
        const st = (meta.extraThreeviews || {})[extraIdx];
        if (st && st.state === 'running') return send(res, 409, { ok: false, error: `配角「${ex.alias}」的形象正在生成中，请稍候` });
      }
      // 自动补齐第 1 步：建项目 + 绑商品原图（不扣积分），主角三视图要用商品原图作参考
      const cwd = await ensureProjectCore(meta);
      let roleRefArgs = [];
      let prompt = '';
      let tvKey = '';
      let nodeName = '';
      if (extraIdx) {
        prompt = ex.prompt;
        tvKey = `cast/配角${extraIdx}.三视图`;
        nodeName = `配角${extraIdx}·${ex.alias}形象预览`;
      } else {
        const ri = meta.input.roleImage;
        if (ri && ri.file) {
          const srcUpload = path.join(UPLOADS, path.basename(ri.file));
          if (!fs.existsSync(srcUpload)) throw new Error('主角参考图不存在，请重新上传');
          const srcDir = path.join(cwd, 'source');
          fs.mkdirSync(srcDir, { recursive: true });
          const ext = path.extname(srcUpload).toLowerCase() || '.png';
          const dest = path.join(srcDir, `主角参考图${ext}`);
          if (!fs.existsSync(dest)) fs.copyFileSync(srcUpload, dest);
          roleRefArgs = ['--ref', `主角原图=file:${dest}`];
        }
        tvKey = 'cast/主角.商品三视图';
        prompt = engine.buildThreeViewPrompt(meta.input);
        nodeName = '主角商品三视图';
      }
      const args = ['node', 'create', '--key', tvKey, '--type', 'role', '--name', nodeName,
        '--model', engine.IMAGE_MODEL, '--prompt', prompt,
        ...(extraIdx ? [] : ['--ref', `商品=node:${meta.productNodes[0].key}`]), ...roleRefArgs,
        '--param', 'ratio=16:9', '-j'];
      const r = await runNovel(args, { cwd, timeoutMs: 120000 });
      if (!cliOk(r)) throw new Error('创建三视图节点失败：' + cliError(r));
      const startedAt = Date.now();
      if (extraIdx) {
        meta.extraThreeviews = meta.extraThreeviews || {};
        meta.extraThreeviews[extraIdx] = { state: 'running', key: tvKey, url: '', uploadFile: '', name: ex.alias, error: '', startedAt, finishedAt: null };
      } else {
        meta.threeview = { state: 'running', key: tvKey, url: '', error: '', startedAt, finishedAt: null };
        meta.roleRefKey = tvKey;
      }
      saveMeta(meta);
      const sid = meta.sid;
      (async () => {
        try {
          const r2 = await runNovel(['node', 'run', '--key', tvKey, '--wait', '240', '--out', 'cast/', '-j'], { cwd: sidDir(sid), timeoutMs: 400000 });
          const fresh = loadMeta(sid);
          if (!fresh) return;
          if (!cliOk(r2)) throw new Error('生成三视图失败：' + cliError(r2));
          const d = envObj(r2.json);
          const items = Array.isArray(d.items) ? d.items : [];
          const bad = items.find(it => it.status === 'failed');
          if (bad) throw new Error('三视图生成失败：' + (bad.error || bad.error_message || bad.status));
          // 找 cast/ 下生成时间晚于提交的产出图
          const outDir = path.join(sidDir(sid), 'cast');
          const files = (listFiles(outDir, ['.png', '.jpg', '.jpeg', '.webp']) || [])
            .map(f => ({ f, m: fs.statSync(f).mtimeMs }))
            .filter(x => x.m > startedAt - 5000)
            .sort((a, b) => b.m - a.m);
          if (!files.length) throw new Error('三视图生成完成但未找到产出图');
          const url = copyToOutputs(sid, files[0].f, path.join('cast', path.basename(files[0].f)));
          if (extraIdx) {
            // 产出图同时落到 uploads/ 作为「已确认参考图」，后续资产阶段直绑原图、不重复生成
            const upName = `extra${extraIdx}_threeview_${Date.now()}${path.extname(files[0].f).toLowerCase() || '.png'}`;
            fs.copyFileSync(files[0].f, path.join(UPLOADS, upName));
            const uploadFile = '/uploads/' + upName;
            fresh.extraThreeviews = fresh.extraThreeviews || {};
            fresh.extraThreeviews[extraIdx] = { state: 'done', key: tvKey, url: url || '', uploadFile, name: ex.alias, error: '', startedAt, finishedAt: Date.now() };
            // 写回主角数据：input.characters 与 plan.extras 同步直绑
            if (fresh.input && Array.isArray(fresh.input.characters) && fresh.input.characters[extraIdx - 1]) {
              fresh.input.characters[extraIdx - 1].image = { file: uploadFile, name: '配角形象预览' };
            }
            if (fresh.plan && Array.isArray(fresh.plan.extras) && fresh.plan.extras[extraIdx - 1]) {
              fresh.plan.extras[extraIdx - 1].image = { file: uploadFile, name: '配角形象预览' };
              fresh.plan.extras[extraIdx - 1].key = `cast/配角${extraIdx}.参考`;
            }
          } else {
            fresh.threeview = { state: 'done', key: tvKey, url: url || '', error: '', startedAt, finishedAt: Date.now() };
            fresh.roleRefKey = tvKey;
          }
          saveMeta(fresh);
        } catch (err) {
          const fresh = loadMeta(sid);
          if (fresh) {
            if (extraIdx) {
              fresh.extraThreeviews = fresh.extraThreeviews || {};
              fresh.extraThreeviews[extraIdx] = Object.assign({}, fresh.extraThreeviews[extraIdx], { state: 'error', error: String(err.message || err), finishedAt: Date.now() });
            } else {
              fresh.threeview = Object.assign({}, fresh.threeview, { state: 'error', error: String(err.message || err), finishedAt: Date.now() });
              // 失败后清掉主角参考指向，回落到角色卡/直绑图，避免视频引用空节点
              fresh.roleRefKey = null;
            }
            saveMeta(fresh);
          }
        }
      })();
      return send(res, 200, { ok: true, project: meta });
    } catch (e) {
      if (errSid) {
        const m = loadMeta(errSid);
        if (m) {
          if (extraIdx) {
            m.extraThreeviews = m.extraThreeviews || {};
            if (m.extraThreeviews[extraIdx] && m.extraThreeviews[extraIdx].state === 'running') {
              m.extraThreeviews[extraIdxNum] = Object.assign({}, m.extraThreeviews[extraIdxNum], { state: 'error', error: String(e.message || e), finishedAt: Date.now() });
              saveMeta(m);
            }
          } else if (m.threeview && m.threeview.state === 'running') {
            m.threeview = Object.assign({}, m.threeview, { state: 'error', error: String(e.message || e), finishedAt: Date.now() });
            saveMeta(m);
          }
        }
      }
      return send(res, 400, { ok: false, error: e.message || String(e) });
    }
  }

  if (p === '/api/story/threeview' && req.method === 'GET') {
    const u = new URL(req.url, 'http://local');
    const meta = loadMeta(u.searchParams.get('sid'));
    if (!meta) return send(res, 404, { ok: false, error: '项目不存在' });
    return send(res, 200, {
      ok: true,
      threeview: meta.threeview || { state: 'idle', key: '', url: '', error: '' },
      extraThreeviews: meta.extraThreeviews || {},
      roleRefKey: meta.roleRefKey || ''
    });
  }

  // 清除配角形象预览：回到「按描述生成 / AI 原创」状态（extraIdx >= 1）
  if (p === '/api/story/threeview/clear' && req.method === 'POST') {
    try {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const extraIdx = Math.max(0, Math.min(4, Number(body.extraIdx) || 0));
      const meta = loadMeta(body.sid);
      if (!meta) return send(res, 404, { ok: false, error: '项目不存在' });
      if (!extraIdx) return send(res, 400, { ok: false, error: '缺少配角序号' });
      const st = (meta.extraThreeviews || {})[extraIdx];
      if (meta.extraThreeviews) delete meta.extraThreeviews[extraIdx];
      const drop = img => !!(img && st && img.file === st.uploadFile);
      if (meta.input && Array.isArray(meta.input.characters) && meta.input.characters[extraIdx - 1]
        && drop(meta.input.characters[extraIdx - 1].image)) {
        meta.input.characters[extraIdx - 1].image = null;
      }
      if (meta.plan && Array.isArray(meta.plan.extras) && meta.plan.extras[extraIdx - 1]) {
        const ex = meta.plan.extras[extraIdx - 1];
        if (drop(ex.image)) { ex.image = null; ex.key = `cast/配角${extraIdx}.默认`; }
      }
      saveMeta(meta);
      return send(res, 200, { ok: true });
    } catch (e) {
      return send(res, 400, { ok: false, error: e.message || String(e) });
    }
  }

  if (p === '/api/story/init' && req.method === 'POST') {
    let errSid = '';
    try {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      errSid = body.sid;
      const meta = loadMeta(body.sid);
      if (!meta) return send(res, 404, { ok: false, error: '项目不存在' });
      if (meta.status.init?.state === 'running') return send(res, 409, { ok: false, error: '正在创建项目中，请稍候' });
      meta.status.init = { state: 'running', error: '' };
      saveMeta(meta);
      const cwd = await ensureProjectCore(meta);
      if (meta.input?.roleImage?.file) await bindRoleImageNode(meta);
      if (meta.input?.sceneImage?.file) await bindSceneImageNode(meta);
      // 主角图与场景图都直绑时，第 2 步无需生成，直接标记完成
      if (!pendingAssetKeys(meta).length) {
        const outputs = await collectAssetsOutputs(meta);
        meta.assetKeys = [];
        meta.status.assets = { state: 'done', price: 0, balance: null, affordable: true, error: '', outputs };
      }
      // 剧本同步到画布文本节点（不连媒体参考、不扣积分）
      const rScript = await runNovel(['node', 'create', '--key', 'story/E01', '--type', 'text', '--name', '第1集剧本', '--prompt', meta.plan.scriptText || '', '-j'], { cwd, timeoutMs: 60000 });
      meta.scriptNodeOk = cliOk(rScript);
      meta.status.init = { state: 'done', error: '' };
      saveMeta(meta);
      return send(res, 200, { ok: true, project: meta });
    } catch (e) {
      if (errSid) { const m = loadMeta(errSid); if (m) setError(m, 'init', e.message); }
      return send(res, 400, { ok: false, error: e.message || String(e) });
    }
  }

  if (p === '/api/story/assets' && req.method === 'POST') {
    try {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const meta = loadMeta(body.sid);
      if (!meta) return send(res, 404, { ok: false, error: '项目不存在' });
      if (!meta.projectId || meta.status.init?.state !== 'done') return send(res, 400, { ok: false, error: '请先完成第 1 步：创建短剧项目并绑定商品图' });
      const action = body.action || 'prepare';
      if (action === 'prepare') {
        await ensureAssetNodes(meta);
        if (!meta.assetKeys.length) {
          const outputs = await collectAssetsOutputs(meta);
          meta.status.assets = { state: 'done', price: 0, balance: null, affordable: true, error: '', outputs };
          saveMeta(meta);
        }
        return send(res, 200, { ok: true, project: meta });
      }
      if (action === 'estimate') {
        if (meta.status.assets.state === 'running') return send(res, 409, { ok: false, error: '资产图正在生成中' });
        await ensureAssetNodes(meta);
        if (!meta.assetKeys.length) {
          const outputs = await collectAssetsOutputs(meta);
          meta.status.assets = { state: 'done', price: 0, balance: null, affordable: true, error: '', outputs };
          saveMeta(meta);
          return send(res, 200, { ok: true, estimate: { price: 0, balance: null, affordable: true, items: [], raw: {} }, project: meta });
        }
        const est = await estimateKeys(meta, meta.assetKeys);
        meta.status.assets = { state: 'idle', price: est.price, balance: est.balance, affordable: est.affordable, error: '', outputs: meta.status.assets?.outputs || [] };
        saveMeta(meta);
        return send(res, 200, { ok: true, estimate: est, project: meta });
      }
      if (action === 'run') {
        if (meta.status.assets.state === 'running') return send(res, 409, { ok: false, error: '资产图正在生成中，请稍候' });
        if (body.confirmCredits != null && meta.status.assets.price != null && Number(body.confirmCredits) !== meta.status.assets.price) {
          return send(res, 400, { ok: false, error: '报价已变化，请重新报价后再确认' });
        }
        await ensureAssetNodes(meta);
        const keys = meta.assetKeys.slice();
        if (!keys.length) {
          const outputs = await collectAssetsOutputs(meta);
          meta.status.assets = { state: 'done', price: 0, balance: null, affordable: true, error: '', outputs };
          saveMeta(meta);
          return send(res, 200, { ok: true, started: false, project: meta });
        }
        meta.status.assets = Object.assign({}, meta.status.assets, { state: 'running', error: '', startedAt: Date.now() });
        saveMeta(meta);
        const sid = meta.sid;
        runAsync(meta, 'assets', async () => {
          const args = ['node', 'run'];
          for (const k of keys) args.push('--key', k);
          args.push('--wait', '240', '--out', 'cast/', '-j');
          const r = await runNovel(args, { cwd: sidDir(sid), timeoutMs: 400000 });
          const fresh = loadMeta(sid);
          if (!cliOk(r)) throw new Error('生成资产图失败：' + cliError(r));
          const d = envObj(r.json);
          const items = Array.isArray(d.items) ? d.items : [];
          const bad = items.find(it => it.status === 'failed');
          if (bad) throw new Error('资产图生成失败：' + (bad.error || bad.error_message || bad.status));
          const outputs = await collectAssetsOutputs(fresh);
          fresh.status.assets = Object.assign({}, fresh.status.assets, { state: 'done', error: '', finishedAt: Date.now(), outputs });
          saveMeta(fresh);
        });
        return send(res, 200, { ok: true, started: true, project: meta });
      }
      return send(res, 400, { ok: false, error: '未知操作' });
    } catch (e) {
      return send(res, 400, { ok: false, error: e.message || String(e) });
    }
  }

  if (p === '/api/story/video' && req.method === 'POST') {
    try {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const meta = loadMeta(body.sid);
      if (!meta) return send(res, 404, { ok: false, error: '项目不存在' });
      if (!meta.projectId || meta.status.init?.state !== 'done') return send(res, 400, { ok: false, error: '请先完成第 1 步：创建短剧项目并绑定商品图' });
      if (meta.status.assets?.state !== 'done') return send(res, 400, { ok: false, error: '请先生成第 2 步的角色与场景图' });
      const action = body.action || 'prepare';
      if (action === 'prepare') {
        await ensureVideoNodes(meta);
        return send(res, 200, { ok: true, project: meta, segments: meta.videoSegments });
      }
      if (action === 'estimate') {
        if (meta.status.videos.state === 'running') return send(res, 409, { ok: false, error: '视频正在生成中' });
        // 报价前把资产节点与视频节点都建好（node create 不扣积分），这样才能在生成前给出完整报价
        await ensureAssetNodes(meta);
        await ensureVideoNodes(meta);
        const est = await estimateKeys(meta, ['E01/']);
        meta.status.videos = { state: 'idle', price: est.price, balance: est.balance, affordable: est.affordable, error: '', segments: meta.status.videos?.segments || [] };
        saveMeta(meta);
        return send(res, 200, { ok: true, estimate: est, project: meta });
      }
      if (action === 'run') {
        if (meta.status.videos.state === 'running') return send(res, 409, { ok: false, error: '视频正在生成中，请稍候' });
        if (body.confirmCredits != null && meta.status.videos.price != null && Number(body.confirmCredits) !== meta.status.videos.price) {
          return send(res, 400, { ok: false, error: '报价已变化，请重新报价后再确认' });
        }
        await ensureVideoNodes(meta);
        meta.status.videos = Object.assign({}, meta.status.videos, { state: 'running', error: '', startedAt: Date.now() });
        saveMeta(meta);
        const sid = meta.sid;
        runAsync(meta, 'videos', async () => {
          const r = await runNovel(['node', 'run', '--key', 'E01/', '--wait', '480', '--out', 'out/E01/', '-j'], { cwd: sidDir(sid), timeoutMs: 900000 });
          const fresh = loadMeta(sid);
          if (!cliOk(r)) throw new Error('生成视频失败：' + cliError(r));
          const d = envObj(r.json);
          const items = Array.isArray(d.items) ? d.items : [];
          const bad = items.find(it => it.status === 'failed');
          if (bad) throw new Error('视频生成失败：' + (bad.error || bad.error_message || bad.status));
          const outs = await collectVideoOutputs(fresh);
          const states = (fresh.videoSegments || []).map(seg => {
            const hit = outs.find(o => o.key === seg.key);
            return Object.assign({}, seg, { url: hit ? hit.url : '', file: hit ? hit.file : '' });
          });
          const doneAll = states.length > 0 && states.every(s => s.url);
          fresh.status.videos = Object.assign({}, fresh.status.videos, {
            state: doneAll ? 'done' : (states.some(s => s.url) ? 'done' : 'error'),
            error: doneAll ? '' : (states.some(s => s.url) ? '' : '未取得视频文件，可能仍在生成中，请稍后重试或到画布查看'),
            finishedAt: Date.now(),
            segments: states
          });
          saveMeta(fresh);
        });
        return send(res, 200, { ok: true, started: true, project: meta });
      }
      return send(res, 400, { ok: false, error: '未知操作' });
    } catch (e) {
      return send(res, 400, { ok: false, error: e.message || String(e) });
    }
  }

  if (p === '/api/story/compose' && req.method === 'POST') {
    let errSid = '';
    try {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      errSid = body.sid;
      const meta = loadMeta(body.sid);
      if (!meta) return send(res, 404, { ok: false, error: '项目不存在' });
      if (meta.status.videos?.state !== 'done') return send(res, 400, { ok: false, error: '请先生成第 3 步的视频分段' });
      const cwd = sidDir(meta.sid);
      const segs = (meta.status.videos.segments || []).filter(s => s.file && fs.existsSync(path.join(cwd, 'out', 'E01', s.file)));
      if (!segs.length) return send(res, 400, { ok: false, error: '找不到可合成的视频分段文件' });
      meta.status.compose = { state: 'running', error: '', url: '' };
      saveMeta(meta);
      const clips = segs.map(s => path.join(cwd, 'out', 'E01', s.file));
      const srtText = engine.buildSrt(meta.plan);
      const srtFile = path.join(cwd, 'out', 'E01.srt');
      if (srtText) fs.writeFileSync(srtFile, srtText, 'utf8');
      const outFile = path.join(cwd, 'out', 'E01.mp4');
      const args = ['compose', '--out', outFile];
      for (const c of clips) args.push('--clip', c);
      if (srtText) { args.push('--srt', srtFile, '--even-volume'); }
      const r = await runNovel(args, { cwd, timeoutMs: 300000 });
      if (r.code !== 0 || !fs.existsSync(outFile)) throw new Error('合成成片失败：' + cliError(r));
      const url = copyToOutputs(meta.sid, outFile, path.join('out', 'E01.mp4'));
      meta.finalUrl = url;
      meta.status.compose = { state: 'done', error: '', url };
      saveMeta(meta);
      // 成片回挂画布（尽力而为，失败不影响本地成片交付）
      try {
        await runNovel(['node', 'create', '--key', 'E01/成片', '--type', 'video', '--name', '第1集成片', '--asset', `file:${outFile}`, '-j'], { cwd, timeoutMs: 180000 });
      } catch {}
      return send(res, 200, { ok: true, url, project: meta });
    } catch (e) {
      if (errSid) { const m = loadMeta(errSid); if (m) setError(m, 'compose', e.message); }
      return send(res, 400, { ok: false, error: e.message || String(e) });
    }
  }

  if (p === '/api/story/delete' && req.method === 'POST') {
    try {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const meta = loadMeta(body.sid);
      if (!meta) return send(res, 404, { ok: false, error: '项目不存在' });
      if (meta.status.assets?.state === 'running' || meta.status.videos?.state === 'running') return send(res, 409, { ok: false, error: '有任务正在运行，暂时不能删除' });
      fs.rmSync(sidDir(meta.sid), { recursive: true, force: true });
      try { fs.rmSync(path.join(OUTPUTS, 'story_' + meta.sid), { recursive: true, force: true }); } catch {}
      return send(res, 200, { ok: true });
    } catch (e) {
      return send(res, 400, { ok: false, error: e.message || String(e) });
    }
  }

  return false;
}

function listProjects() {
  let dirs = [];
  try { dirs = fs.readdirSync(STORY_ROOT).filter(validSid); } catch {}
  const items = [];
  for (const sid of dirs) {
    const meta = loadMeta(sid);
    if (meta) items.push(projectSummary(meta));
  }
  return items.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, 12);
}

module.exports = { handle, listProjects, runNovel, cliOk, cliError, envObj, loadMeta, saveMeta, fetchCliMeta };
