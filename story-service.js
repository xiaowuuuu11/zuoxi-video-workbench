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

function runNovel(args, opts = {}) {
  return new Promise((resolve) => {
    const cwd = opts.cwd || ROOT;
    const timeoutMs = opts.timeoutMs || 60000;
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
  if (!(meta.input && meta.input.roleImage && meta.input.roleImage.file)) keys.push(meta.plan.role.key);
  if (!(meta.input && meta.input.sceneImage && meta.input.sceneImage.file)) keys.push(meta.plan.scene.key);
  return keys;
}

async function ensureAssetNodes(meta) {
  const role = meta.plan.role;
  const scene = meta.plan.scene;
  const cwd = sidDir(meta.sid);
  if (meta.input && meta.input.roleImage && meta.input.roleImage.file) {
    // 已上传主角参考图：直绑原图，不用图片模型重画（不扣图片积分）
    await bindRoleImageNode(meta);
  } else {
    const r1 = await runNovel(['node', 'create', '--key', role.key, '--type', 'role', '--name', role.name, '--model', engine.IMAGE_MODEL, '--prompt', role.prompt, '--param', 'ratio=9:16', '-j'], { cwd, timeoutMs: 60000 });
    if (!cliOk(r1)) throw new Error('创建角色卡失败：' + cliError(r1));
  }
  if (meta.input && meta.input.sceneImage && meta.input.sceneImage.file) {
    // 已上传场景参考图：直绑原图，不重画
    await bindSceneImageNode(meta);
  } else {
    const r2 = await runNovel(['node', 'create', '--key', scene.key, '--type', 'scene', '--name', scene.name, '--model', engine.IMAGE_MODEL, '--prompt', scene.prompt, '--param', 'ratio=9:16', '-j'], { cwd, timeoutMs: 60000 });
    if (!cliOk(r2)) throw new Error('创建场景卡失败：' + cliError(r2));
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
    args.push('--ref', `${meta.plan.role.alias}=node:${meta.plan.role.key}`);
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
  if (meta.roleNode && meta.roleNode.file) {
    outputs.push({ key: meta.plan.role.key, label: '主角参考图（上传）', url: meta.roleNode.file, file: path.basename(meta.roleNode.file) });
  }
  if (meta.sceneNode && meta.sceneNode.file) {
    outputs.push({ key: meta.plan.scene.key, label: '场景参考图（上传）', url: meta.sceneNode.file, file: path.basename(meta.sceneNode.file) });
  }
  for (const file of castFiles) {
    const base = path.basename(file);
    let key = '', label = base.replace(/\.[^.]+$/, '');
    if (base.startsWith(roleName)) { key = meta.plan.role.key; label = roleName; }
    else if (base.startsWith(sceneName)) { key = meta.plan.scene.key; label = sceneName; }
    else continue;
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
      if (!['.png', '.jpg', '.jpeg', '.webp', '.bmp'].includes(ext)) return send(res, 400, { ok: false, error: '只支持上传图片（png/jpg/webp）' });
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
      const input = engine.normalizeInput(Object.assign({}, body, { images, roleImage, sceneImage }));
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
      meta.input = input;
      meta.images = images.map(x => ({ file: x.file, name: x.name }));
      meta.plan = plan;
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
    return send(res, 200, { ok: true, project: meta });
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
      if (srtText) args.push('--srt', srtFile);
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
