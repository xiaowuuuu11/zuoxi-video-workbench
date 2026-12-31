const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const ROOT = __dirname;
const PUBLIC = path.join(ROOT, 'public');
const DATA = path.join(ROOT, 'data');
const UPLOADS = path.join(DATA, 'uploads');
const OUTPUTS = path.join(DATA, 'outputs');
const JOBS_FILE = path.join(DATA, 'jobs.json');
const CONFIG_FILE = path.join(ROOT, 'config.json');
const AUTO_DIR = path.join(ROOT, 'assets');
const TEMPLATE_FILE = path.join(AUTO_DIR, 'prompt-template.txt');
const SAMPLE_FILE = path.join(AUTO_DIR, 'prompt-reference-sample.txt');
const cloneEngine = require('./clone-engine');
const vision = require('./vision');
const templates = require('./templates');
const promptAi = require('./prompt-ai');
const storyService = require('./story-service');
const drama = require('./drama');
// 模型列表缓存（按 baseUrl）：RunningHub 偶发网络失败时仍能给出上次成功拉到的完整列表
const promptAiModelsCache = { baseUrl: '', models: [], at: 0 };
const updater = require('./scripts/update-core');
const runtime = require('./scripts/runtime');
const cliRunner = require('./scripts/cli-runner-client');
const FRAMES_DIR = path.join(DATA, 'tmp_frames');

// 即梦 CLI 解析优先级：环境变量 > 随包附带 > 用户目录 > PATH
const CLI = (() => {
  if (process.env.DREAMINA_CLI) return process.env.DREAMINA_CLI;
  const bundled = path.join(ROOT, 'bin', 'dreamina-canvas.exe');
  if (fs.existsSync(bundled)) return bundled;
  const userBin = path.join(process.env.USERPROFILE || process.env.HOME || '', 'bin', 'dreamina-canvas.exe');
  if (fs.existsSync(userBin)) return userBin;
  return 'dreamina-canvas';
})();
// Python 解析优先级：环境变量 > 随包附带便携版 > 系统 PATH
const PY_EXE = runtime.pythonExe();
const APP_VERSION = (() => {
  try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version; }
  catch { return '0.2.1'; }
})();
const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT || 8765);
const MAX_BODY = 260 * 1024 * 1024;

for (const dir of [DATA, UPLOADS, OUTPUTS]) fs.mkdirSync(dir, { recursive: true });
// 首次运行生成默认配置（不含任何个人密钥）
if (!fs.existsSync(CONFIG_FILE)) {
  const def = path.join(ROOT, 'config.default.json');
  fs.copyFileSync(def, CONFIG_FILE);
}

function loadJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function saveJson(file, obj) {
  fs.writeFileSync(file, JSON.stringify(obj, null, 2), 'utf8');
}
function getJobs() { return loadJson(JOBS_FILE, []); }
function setJobs(jobs) { saveJson(JOBS_FILE, jobs); }

function parseJsonLines(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  // 整体就是一段 JSON（CLI 失败时常输出多行美化 JSON）
  try { const whole = JSON.parse(raw); if (whole && typeof whole === 'object') return whole; } catch {}
  const lines = raw.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  let last = null;
  for (const line of lines) {
    if (!line.startsWith('{')) continue;
    try { last = JSON.parse(line); } catch {}
  }
  if (last) return last;
  // NDJSON 中夹杂进度行时，尝试按花括号块截取最后一个完整对象
  const start = raw.lastIndexOf('\n{');
  if (start >= 0) { try { return JSON.parse(raw.slice(start + 1)); } catch {} }
  return null;
}

// CLI 内部会在需要时刷新 OAuth 凭据；多个 CLI 进程并发刷新可能互相把登录态刷失效，
// 因此所有 CLI 调用统一排队串行执行（单次调用很快，排队代价可以接受）。
let cliChain = Promise.resolve();
function enqueueCli(fn) {
  const next = cliChain.then(fn, fn);
  cliChain = next.catch(() => {});
  return next;
}

function runCli(args, timeoutMs = 0) {
  return enqueueCli(() => Promise.resolve().then(async () => {
    // 首选独立 runner：规避服务进程内 spawn CLI 退化为退出码 5 的顽疾；runner 不在再走进程内 spawn
    const via = await cliRunner.runnerRun('dreamina', args, { timeoutMs: timeoutMs > 0 ? timeoutMs : 600000 });
    if (via) return { code: via.code, stdout: via.stdout || '', stderr: via.stderr || '', json: parseJsonLines(via.stdout || '') || parseJsonLines(via.stderr || ''), error: null };
    return null;
  }).then((via) => {
    if (via) return via;
    return new Promise((resolve) => {
    const child = spawn(CLI, args, { windowsHide: true, cwd: ROOT });
    let stdout = '', stderr = '';
    let settled = false;
    const timer = timeoutMs > 0 ? setTimeout(() => {
      if (!settled) { settled = true; child.kill(); resolve({ code: 124, stdout, stderr, json: null, error: 'CLI timeout' }); }
    }, timeoutMs) : null;
    child.stdout.on('data', d => { stdout += d.toString('utf8'); });
    child.stderr.on('data', d => { stderr += d.toString('utf8'); });
    child.on('error', err => {
      if (!settled) { settled = true; if (timer) clearTimeout(timer); resolve({ code: 1, stdout, stderr, json: null, error: err.message }); }
    });
    child.on('close', code => {
      if (!settled) {
        settled = true;
        if (timer) clearTimeout(timer);
        // 失败时 CLI 会把 JSON 错误写到 stderr，这里统一解析，避免错误/VIP 判定丢失
        const parsed = parseJsonLines(stdout) || parseJsonLines(stderr);
        resolve({ code: code ?? 1, stdout, stderr, json: parsed, error: null });
      }
    });
    });
  }));
}

// 在本机实测：即梦 CLI 由 Node 服务进程直接 spawn 时，首次调用成功、随后连续返回
// 退出码 5 且无任何输出（CLI 自身合法退出码只有 0/1/2/10/11/13/20，说明是被外部中断）。
// 但同一个 CLI 在「独立于服务进程」的普通子进程里始终正常。
// 因此涉及真实报价/提交（需要稳定多次往返）的调用，统一交给一个独立的 Node 子进程去执行，
// 由它负责 spawn CLI 并把结果回传，服务进程只做转发。
const CLI_BRIDGE = path.join(ROOT, 'scripts', 'cli-bridge.js');
let cliBridgeOk = null;

function runCliIsolated(args, timeoutMs = 120000) {
  return enqueueCli(() => Promise.resolve().then(async () => {
    // 首选独立 runner（同 runCli）；runner 不在再走本地隔离桥子进程
    const via = await cliRunner.runnerRun('dreamina', args, { timeoutMs });
    if (via) return { code: via.code, stdout: via.stdout || '', stderr: via.stderr || '', json: parseJsonLines(via.stdout || '') || parseJsonLines(via.stderr || ''), error: null };
    return null;
  }).then((via) => {
    if (via) return via;
    return new Promise((resolve) => {
    if (!fs.existsSync(CLI_BRIDGE)) return resolve({ code: 127, stdout: '', stderr: 'cli-bridge missing', json: null, error: 'cli-bridge missing' });
    let child;
    try {
      child = spawn(process.execPath, [CLI_BRIDGE, JSON.stringify(args)], {
        windowsHide: true, cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe']
      });
    } catch (e) {
      return resolve({ code: 1, stdout: '', stderr: '', json: null, error: e.message });
    }
    let stdout = '', stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) { settled = true; try { child.kill(); } catch {} resolve({ code: 124, stdout, stderr, json: null, error: 'CLI timeout' }); }
    }, timeoutMs + 15000);
    child.stdout.on('data', d => { stdout += d.toString('utf8'); });
    child.stderr.on('data', d => { stderr += d.toString('utf8'); });
    child.on('error', err => {
      if (!settled) { settled = true; clearTimeout(timer); resolve({ code: 1, stdout, stderr, json: null, error: err.message }); }
    });
    child.on('close', code => {
      if (!settled) {
        settled = true; clearTimeout(timer);
        // 桥进程把 CLI 的原始 stdout/stderr 原样回传，这里再解析一次
        const parsed = parseJsonLines(stdout) || parseJsonLines(stderr);
        resolve({ code: code ?? 1, stdout, stderr, json: parsed, error: null });
      }
    });
    });
  }));
}

// 报价/提交这类需要连续多次 CLI 往返的场景走隔离进程；只读单次调用留在本进程（更快）
async function runCliStable(args, timeoutMs = 120000) {
  const direct = await runCli(args, timeoutMs);
  if (direct.code === 0) return direct;
  const iso = await runCliIsolated(args, timeoutMs);
  if (iso.code === 0 || (iso.json && (iso.json.ok === false || iso.json.data))) return iso;
  return direct.json ? direct : iso;
}

// 即梦 CLI 在本机偶发返回非 0 退出码（如 5），重试一次即可恢复；
// 报价/提交依赖 CLI 稳定性，这里统一做一次短退避重试
async function runCliRetry(args, timeoutMs = 0, attempts = 2) {
  let last = null;
  for (let i = 0; i < attempts; i++) {
    last = await runCli(args, timeoutMs);
    if (last.code === 0) return last;
    // JSON 错误回执（如 VIP 拒绝、参数非法）是业务结果，重试无意义
    if (last.json && (last.json.ok === false || last.json.data)) return last;
    if (i < attempts - 1) await new Promise(r => setTimeout(r, 600));
  }
  return last;
}

function runPy(script, args, timeoutMs = 90000) {
  return new Promise((resolve) => {
    const child = spawn(PY_EXE, [script, ...args], { windowsHide: true, cwd: ROOT });
    let stdout = '', stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) { settled = true; child.kill(); resolve({ ok: false, error: 'Python 脚本超时' }); }
    }, timeoutMs);
    child.stdout.on('data', d => { stdout += d.toString('utf8'); });
    child.stderr.on('data', d => { stderr += d.toString('utf8'); });
    child.on('error', err => { if (!settled) { settled = true; clearTimeout(timer); resolve({ ok: false, error: err.message }); } });
    child.on('close', code => {
      if (settled) return;
      settled = true; clearTimeout(timer);
      if (code !== 0) return resolve({ ok: false, error: stderr.trim().slice(-500) || '脚本执行失败' });
      try {
        const lines = stdout.split(/\r?\n/).filter(l => l.trim().startsWith('{'));
        resolve({ ok: true, data: JSON.parse(lines[lines.length - 1]) });
      } catch (e) { resolve({ ok: false, error: '解析脚本输出失败：' + e.message }); }
    });
  });
}

function send(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', c => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error('文件过大（上限 260MB）')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function parseMultipart(buf, contentType) {
  const m = /boundary=(?:"([^"]+)"|([^;\s]+))/.exec(contentType || '');
  if (!m) throw new Error('缺少 multipart boundary');
  const boundary = Buffer.from('--' + (m[1] || m[2]));
  const parts = [];
  let pos = buf.indexOf(boundary);
  while (pos !== -1) {
    const start = pos + boundary.length;
    if (buf.slice(start, start + 2).toString() === '--') break;
    const next = buf.indexOf(boundary, start);
    if (next === -1) break;
    let chunk = buf.slice(start + 2, next - 2);
    const headerEnd = chunk.indexOf('\r\n\r\n');
    if (headerEnd !== -1) {
      const head = chunk.slice(0, headerEnd).toString('utf8');
      const data = chunk.slice(headerEnd + 4);
      const name = /name="([^"]+)"/.exec(head)?.[1];
      const filename = /filename="([^"]*)"/.exec(head)?.[1];
      const ctype = /Content-Type:\s*([^\r\n]+)/i.exec(head)?.[1] || 'application/octet-stream';
      if (name) parts.push({ name, filename, contentType: ctype, data });
    }
    pos = next;
  }
  return parts;
}

function canvasIdOf(data) {
  if (!data) return null;
  return data.currentCanvas?.canvas?.projectId
    || data.currentCanvas?.projectId
    || data.canvas?.projectId
    || data.project?.projectId
    || data.projectId
    || (typeof data.projectId === 'string' ? data.projectId : null)
    || null;
}

// 把 CLI `space current` / `space use` 的返回整理成前端好用的结构
function normSpace(sd) {
  if (!sd || typeof sd !== 'object') return null;
  const kind = sd.kind === 'team' ? 'team' : 'personal';
  const team = sd.team || null;
  const sub = team?.subscription || null;
  const isVip = typeof sd.isVip === 'boolean' ? sd.isVip : (typeof sub?.isVip === 'boolean' ? sub.isVip : null);
  return {
    kind,
    name: kind === 'team' ? (team?.name || '团队空间') : '个人空间',
    teamId: team?.teamId ? String(team.teamId) : null,
    teamName: team?.name || null,
    role: team?.role || null,
    isVip,
    vipLevel: sd.vipLevel || sub?.level || '',
    vipLevelExpiresAt: sd.vipLevelExpiresAt || sub?.levelExpiresAt || '',
    credits: sd.credits?.available ?? team?.credits?.available ?? sd.availableCredits ?? null,
    projectId: canvasIdOf(sd)
  };
}

let canvasCache = null; // { id, ts }
let canvasInflight = null;
const WORKBENCH_CANVAS_PREFIX = '即梦视频工作台';
function rememberCanvasId(id) {
  if (!id) return;
  try {
    const cfg = loadJson(CONFIG_FILE, {});
    let changed = false;
    if (cfg.workbenchCanvasId !== id) { cfg.workbenchCanvasId = id; changed = true; }
    // 记录所有由本工作台创建/使用的画布，画布列表只认这些，避免把即梦里的其他画布认进来
    const ids = Array.isArray(cfg.workbenchCanvasIds) ? cfg.workbenchCanvasIds.map(String) : [];
    if (!ids.includes(String(id))) { ids.unshift(String(id)); cfg.workbenchCanvasIds = ids.slice(0, 200); changed = true; }
    if (changed) saveJson(CONFIG_FILE, cfg);
  } catch {}
}
// 是否属于本工作台的画布（按记录 ID / 别名 / 默认命名前缀判断，不把用户即梦里的其他画布纳入）
function isWorkbenchCanvas(item, cfg, currentId, aliases) {
  if (!item || !item.projectId) return false;
  const id = String(item.projectId);
  if (id === currentId) return true;
  if (cfg && cfg.workbenchCanvasId === id) return true;
  if (cfg && Array.isArray(cfg.workbenchCanvasIds) && cfg.workbenchCanvasIds.map(String).includes(id)) return true;
  if (aliases && aliases[id]) return true;
  return String(item.name || '').startsWith(WORKBENCH_CANVAS_PREFIX);
}
function debugCanvas(stage, info) {
  try {
    const slim = r => r && typeof r === 'object' ? { code: r.code, hasJson: !!r.json, jsonOk: r.json?.ok, jsonErr: r.json?.error, err: r.error, outHead: String(r.stdout || '').slice(0, 400), errHead: String(r.stderr || '').slice(0, 400) } : r;
    const out = {};
    for (const [k, v] of Object.entries(info)) out[k] = slim(v);
    saveJson(path.join(DATA, 'canvas_debug.json'), { stage, time: new Date().toISOString(), ...out });
  } catch {}
}

async function ensureCanvasInner(preferredId) {
  if (preferredId) { canvasCache = { id: preferredId, ts: Date.now() }; return { projectId: preferredId, created: false }; }
  if (canvasCache && Date.now() - canvasCache.ts < 600000) return { projectId: canvasCache.id, created: false };

  // 1) 优先复用 config 中记录的专用画布
  const cfg = loadJson(CONFIG_FILE, {});
  const savedId = cfg.workbenchCanvasId;
  if (savedId) {
    const ls = await runCliStable(['canvas', 'ls', '--non-interactive', '--format', 'json'], 20000);
    const items = ls.json?.data?.items || [];
    if (items.some(x => x.projectId === savedId)) {
      canvasCache = { id: savedId, ts: Date.now() };
      return { projectId: savedId, created: false };
    }
  }

  // 2) 查已存在的「即梦视频工作台」画布复用（同名多个时取最近创建的一个）
  const ls = await runCliStable(['canvas', 'ls', '--non-interactive', '--format', 'json'], 20000);
  const tsOf = (x) => { const n = Number(x?.createdAt); return Number.isFinite(n) ? n : (Date.parse(x?.createdAt || '') || 0); };
  const found = (ls.json?.data?.items || [])
    .filter(x => x.projectId && String(x.name || '').startsWith('即梦视频工作台'))
    .sort((a, b) => tsOf(b) - tsOf(a))[0];
  if (found?.projectId) {
    canvasCache = { id: found.projectId, ts: Date.now() };
    rememberCanvasId(found.projectId);
    return { projectId: found.projectId, created: false };
  }

  // 3) 实在没有才新建
  const created = await runCliStable(['canvas', 'create', '即梦视频工作台', '--use', '--non-interactive', '--format', 'json'], 30000);
  if (!created.json?.ok) {
    debugCanvas('create_failed', { ls, created });
    throw new Error('创建画布失败：' + (cleanErr(created) || created.error || '未知原因'));
  }
  const newId = canvasIdOf(created.json?.data);
  if (!newId) {
    debugCanvas('no_id', { ls, created });
    throw new Error('创建画布失败：接口未返回画布 ID');
  }
  canvasCache = { id: newId, ts: Date.now() };
  rememberCanvasId(newId);
  return { projectId: newId, created: true };
}

async function ensureCanvas(preferredId) {
  if (preferredId) return { projectId: preferredId, created: false };
  if (canvasInflight) return canvasInflight;
  canvasInflight = ensureCanvasInner(null).finally(() => { canvasInflight = null; });
  return canvasInflight;
}

function stderrOr(s) { return s || ''; }

let authSwitchTask = null;

// 自动更新任务状态（前端通过 /api/update/status 轮询获取进度）
let updateTask = { state: 'idle', version: null, error: null, child: null, startedAt: 0, exiting: false };
function buildUpdateStatus() {
  const base = {
    ok: true, state: updateTask.state, version: updateTask.version, error: updateTask.error,
    startedAt: updateTask.startedAt, currentVersion: APP_VERSION,
    canApply: process.env.ZUOXI_SUPERVISOR === '1'
  };
  if (updateTask.state === 'running') {
    const p = updater.readProgress(15 * 60 * 1000);
    if (p && p.stage !== 'cancelled') {
      return Object.assign(base, {
        stage: p.stage, message: p.message || '', received: Number(p.received) || 0,
        total: Number(p.total) || 0, percent: Number(p.percent) || 0, speed: Number(p.speed) || 0,
        startedAt: p.startedAt || updateTask.startedAt
      });
    }
    return Object.assign(base, { stage: 'starting', message: '正在准备下载更新包', received: 0, total: 0, percent: 0, speed: 0 });
  }
  if (updateTask.state === 'restarting') {
    return Object.assign(base, { stage: 'restarting', message: '下载完成，正在替换文件并重启工作台', received: 0, total: 0, percent: 100, speed: 0 });
  }
  return base;
}

async function handleAuthSwitchSuccess() {
  try {
    const [st, acct] = await Promise.all([
      runCliStable(['auth', 'status', '--non-interactive', '--format', 'json'], 15000),
      runCliStable(['auth', 'account', '--non-interactive', '--format', 'json'], 15000)
    ]);
    const logged = st.json?.data?.loggedIn !== false && (acct.json?.ok === true);
    if (!logged) {
      if (authSwitchTask) { authSwitchTask.state = 'error'; authSwitchTask.error = '授权结束后未检测到已登录的新账号'; }
      return;
    }
    // 授权完成后：如果该账号属于团队空间、且用户没有明确选择过「个人空间」，
    // 自动切到团队空间（使用团队会员权益与团队积分），避免网页端切了团队但 CLI 仍是个人空间
    try {
      const cfg = loadJson(CONFIG_FILE, {});
      const acctData = acct.json?.data || {};
      const uid = String(acctData.userId || '');
      // 每个账号单独记住空间选择：没选过默认用团队空间（有团队时），明确选过个人空间则尊重个人空间
      const prefs = (cfg.spacePrefs && typeof cfg.spacePrefs === 'object') ? cfg.spacePrefs : {};
      const pref = prefs[uid] || '';
      if (pref !== 'personal') {
        const sp = await runCliStable(['space', 'current', '--format', 'json'], 15000);
        const curKind = sp.json?.data?.kind;
        const disc = acctData.teamSpaceDiscovery;
        const firstTeam = (disc?.teams || [])[0];
        if (curKind !== 'team' && disc?.hasTeamSpace && firstTeam?.teamId) {
          const sw = await runCliStable(['space', 'use', 'team', String(firstTeam.teamId), '--non-interactive', '--format', 'json'], 30000);
          if (sw.json?.ok) {
            prefs[uid] = 'team';
            cfg.spacePrefs = prefs;
            try { delete cfg.spacePreference; saveJson(CONFIG_FILE, cfg); } catch {}
          }
        }
      }
    } catch {}
    // 清除旧账号的画布绑定缓存，为新账号准备并绑定工作台画布
    canvasCache = null;
    try {
      const cfg = loadJson(CONFIG_FILE, {});
      if (cfg.workbenchCanvasId) { delete cfg.workbenchCanvasId; saveJson(CONFIG_FILE, cfg); }
    } catch {}
    let pid = null;
    try {
      const cv = await ensureCanvasInner(null);
      pid = cv.projectId;
      await runCliStable(['canvas', 'use', pid, '--non-interactive', '--format', 'json'], 20000);
    } catch {}
    if (authSwitchTask) {
      authSwitchTask.state = 'success';
      authSwitchTask.account = acct.json?.data || null;
      authSwitchTask.projectId = pid;
      authSwitchTask.error = null;
    }
  } catch (e) {
    if (authSwitchTask) { authSwitchTask.state = 'error'; authSwitchTask.error = '切换后初始化失败：' + (e.message || String(e)); }
  }
}

// 即梦 CLI 的英文原文错误不直接暴露给前端，统一翻译为可理解的中文提示
function friendlyErrorText(raw) {
  const s = String(raw || '').trim();
  if (!s) return '即梦服务暂未返回具体原因，请稍后重试';
  const rules = [
    // 分辨率 VIP 与模型 VIP 是两回事：前者可换低分辨率绕过，后者必须换模型
    [/selected resolution requires VIP|resolution requires VIP/i,
      '当前分辨率需要 VIP 会员，可改用更低的分辨率（如 480p）后重试（本次未扣费）'],
    [/selected model requires VIP|account membership does not meet the access requirements|requires VIP membership|VIP membership|membership/i,
      '当前账号不满足该模型的会员权限要求，需开通即梦 VIP 会员或改选标注「非会员可用」的模型（本次未扣费）'],
    [/could not quote every requested item|quotation failed|quote failed/i,
      '即梦未能给出本次报价，任务未提交也未扣费，请检查模型权限与素材后重试'],
    [/insufficient credits|not enough credits|credit balance|out of credits/i,
      '账号积分不足，请先充值或领取积分后重试'],
    [/request parameters are invalid|invalid parameter|unrecognized subcommand/i,
      '请求参数不符合模型要求，请检查原片时长、帧率、参考图数量与所选模型'],
    [/is unavailable in canvas|resource is unavailable|NOT_FOUND|not found/i,
      '素材在当前画布中不可用，请重新上传后再试'],
    [/rate limit|too many requests/i, '请求过于频繁，请稍后再试'],
    [/timeout|timed out/i, '即梦服务响应超时，请稍后重试'],
    [/unauthorized|login.*expired|authentication/i, '即梦登录状态已失效，请重新授权账号']
  ];
  for (const [re, zh] of rules) if (re.test(s)) return zh;
  // 其余纯英文报错一律给中文兜底，不把英文原文或 JSON 丢给用户
  if (!/[\u4e00-\u9fa5]/.test(s)) {
    if (s.startsWith('{') || s.startsWith('[')) return '即梦服务返回异常，请稍后重试（本次未扣费）';
    return '即梦服务暂时无法处理本次请求，请检查模型权限、素材规格或稍后重试（本次未扣费）';
  }
  return s.slice(0, 600);
}

function cleanErr(r) {
  const raw = (r.stderr || r.stdout || r.error || 'CLI 执行失败').trim();
  // CLI 有时把 {"schemaVersion":"2","ok":false,"error":{"message":...}} 原样作为字符串放在 error 字段里
  const candidates = [];
  if (typeof r.error === 'string' && r.error.trim().startsWith('{')) candidates.push(r.error);
  candidates.push(raw);
  const lastLineJson = raw.split(/\r?\n/).filter(l => l.trim().startsWith('{')).pop();
  if (lastLineJson) candidates.unshift(lastLineJson);
  for (const c of candidates) {
    try {
      const j = JSON.parse(c);
      const msg = j?.error?.message || (typeof j?.error === 'string' ? j.error : null);
      if (msg) {
        const diag = j?.error?.diagnostics?.[0]?.detail;
        return friendlyErrorText(diag ? `${msg}（${diag}）` : msg);
      }
    } catch {}
  }
  return friendlyErrorText(raw.slice(-1200));
}

// CLI --ref 统一使用 node:<id> 形式；兼容前端传裸 nodeId（node_xxx）
function normRef(r) {
  const s = String(r || '').trim();
  if (!s) return null;
  if (s.startsWith('node_')) return 'node:' + s;
  return s;
}

function localFileFromUrl(u) {
  if (!u) return null;
  const name = path.basename(String(u).split('?')[0]);
  const f = path.join(UPLOADS, name);
  return fs.existsSync(f) ? f : null;
}

function modeSpec(mode) {
  if (!mode) return null;
  const refs = mode.references || {};
  const refMax = t => (refs.types || []).find(x => x.mediaType === t)?.max || 0;
  const flag = name => (mode.flags || []).find(f => f.flag === name) || null;
  const resolutions = flag('--resolution')?.values || [];
  // vipResolutions 列出的是「该模式下需要 VIP 的分辨率」，其余分辨率对非会员可用
  const vipResolutions = mode.vipResolutions || [];
  return {
    videoRefMax: refMax('video'),
    imageRefMax: refMax('image'),
    audioRefMax: refMax('audio'),
    refsMin: refs.min ?? 0,
    refsMax: refs.max ?? 0,
    ratio: flag('--ratio')?.values || [],
    resolution: resolutions,
    // 非会员可用的分辨率（排除 VIP 专属档位）
    freeResolutions: resolutions.filter(r => !vipResolutions.some(v => String(v).toLowerCase() === String(r).toLowerCase())),
    vipResolutions,
    duration: flag('--duration') || null,
    promptMax: flag('--prompt')?.maxLength || (mode.name === 'recreate' ? 2000 : 15000),
    promptRequired: !!flag('--prompt')?.required
  };
}

// ================= 视频模型目录缓存 =================
// 即梦 CLI 在本机偶发返回退出码 5（无任何输出），服务进程内首次调用成功后
// 后续调用可能连续失败。模型目录本身是静态的，缓存后报价链路不再依赖实时 CLI 调用。
const MODELS_CACHE_FILE = path.join(DATA, 'models-cache.json');
let modelsMemCache = null;          // { items, savedAt }
let modelsCachePrimed = false;      // 是否已尝试过一次真实拉取

function getCachedModels(allowStale = false) {
  if (modelsMemCache && modelsMemCache.items.length) {
    if (allowStale) return modelsMemCache;
    // 内存缓存 6 小时内直接用
    if (Date.now() - modelsMemCache.savedAt < 6 * 3600 * 1000) return modelsMemCache;
  }
  try {
    const raw = JSON.parse(fs.readFileSync(MODELS_CACHE_FILE, 'utf8'));
    if (raw && Array.isArray(raw.items) && raw.items.length) {
      const age = Date.now() - (raw.savedAt || 0);
      if (allowStale || age < 24 * 3600 * 1000) {
        modelsMemCache = { items: raw.items, savedAt: raw.savedAt || Date.now() };
        return modelsMemCache;
      }
    }
  } catch {}
  return null;
}

function saveCachedModels(items) {
  const payload = { savedAt: Date.now(), items };
  modelsMemCache = payload;
  try { fs.writeFileSync(MODELS_CACHE_FILE, JSON.stringify(payload), 'utf8'); } catch {}
}

// 服务启动时预热一次模型目录：CLI 首次调用最容易成功
async function primeModelsCache() {
  if (modelsCachePrimed) return;
  modelsCachePrimed = true;
  try {
    const r = await runCliRetry(['model', 'ls', '--type', 'video', '--format', 'json'], 60000, 3);
    const raw = (r.json?.data?.items || []).map(m => {
      const find = name => m.modes.find(x => x.name === name);
      const rec = find('recreate');
      return {
        model: m.model,
        displayName: m.displayName,
        modes: m.modes.map(x => x.name),
        m2v: modeSpec(find('m2v')),
        flf: modeSpec(find('first_last_frame')),
        t2v: modeSpec(find('t2v')),
        recreate: rec ? modeSpec(rec) : null
      };
    });
    if (raw.length) { saveCachedModels(raw); console.log(`[models] 预热缓存成功：${raw.length} 个视频模型`); }
    else console.warn(`[models] 预热失败（CLI code=${r.code}），将使用落盘缓存`);
  } catch (e) {
    console.warn('[models] 预热异常：' + (e.message || e));
  }
}

async function getVideoModelsDetailed() {
  // 优先用内存缓存，其次用落盘缓存；只有都没有时才真调 CLI
  const cached = getCachedModels();
  if (cached && cached.items.length) return { items: cached.items, error: null, fromCache: true };

  const r = await runCliRetry(['model', 'ls', '--type', 'video', '--format', 'json']);
  if (r.code !== 0 && (!r.json || !r.json.data)) {
    console.error(`[models] CLI 失败 code=${r.code} err=${r.error || ''} stderr=${String(r.stderr || '').slice(0, 500)} stdout=${String(r.stdout || '').slice(0, 300)}`);
  }
  const items = (r.json?.data?.items || []).map(m => {
    const find = name => m.modes.find(x => x.name === name);
    const rec = find('recreate');
    return {
      model: m.model,
      displayName: m.displayName,
      modes: m.modes.map(x => x.name),
      m2v: modeSpec(find('m2v')),
      flf: modeSpec(find('first_last_frame')),
      t2v: modeSpec(find('t2v')),
      recreate: rec ? modeSpec(rec) : null
    };
  });
  if (items.length) { saveCachedModels(items); return { items, error: null, fromCache: false }; }

  // CLI 失败但落盘缓存里有 → 用缓存兜底，不让报价链路整条断掉
  const stale = getCachedModels(true);
  if (stale && stale.items.length) return { items: stale.items, error: null, fromCache: true, stale: true };

  let err = r.json?.error?.message || r.json?.error?.detail || r.json?.message || String(r.stderr || '').trim().slice(-400) || r.error || '';
  if (!err && r.code !== 0) err = `即梦 CLI 执行失败（退出码 ${r.code}）`;
  if (!err) err = '即梦 CLI 未返回视频模型列表';
  // 附带登录态诊断：模型目录依赖 CLI 本地登录态
  try {
    const st = await runCli(['auth', 'status', '--format', 'json'], 15000);
    if (st.json?.data?.loggedIn === false) err = '即梦账号未登录或登录已过期，请在右上角扫码授权后重试';
    else if (st.error && !r.json?.error) err = `即梦 CLI 无法启动：${st.error}（请确认杀毒软件未拦截 bin/dreamina-canvas.exe）`;
  } catch {}
  return { items: [], error: err };
}

async function getVideoModels() {
  return (await getVideoModelsDetailed()).items;
}

// 报价前的本地参数预检：把「引用数量/类型不符」这类问题在本地就拦下，
// 给出可操作的提示，避免浪费一次即梦 CLI 往返（以及在画布留下临时节点）
function preflightRefs({ mode, ms, imgs, vid, refs }) {
  if (!ms) return { ok: false, error: '所选模型缺少该模式的规格信息，请重新加载模型列表' };
  const imgCount = imgs.length;
  const vidCount = vid ? 1 : 0;

  // 视频引用上限：m2v 很多模型根本不接视频 ref，传了必然被拒
  if (vidCount && ms.videoRefMax === 0) {
    return {
      ok: false,
      error: `「${mode === 'm2v' ? '多模态参考' : mode}」模式不支持参考视频，当前模型只接受图片参考。请改用「多图参考」模式或选择支持视频参考的模型`,
      reason: 'video_ref_unsupported',
      suggestion: 'm2v_image'
    };
  }
  if (vidCount && ms.videoRefMax != null && vidCount > ms.videoRefMax) {
    return {
      ok: false,
      error: `参考视频数量超出模型上限（最多 ${ms.videoRefMax} 个）`,
      reason: 'too_many_video_refs'
    };
  }
  if (imgCount && ms.imageRefMax === 0) {
    return {
      ok: false,
      error: '当前模式不接受参考图片，请调整素材或改选其他模式',
      reason: 'image_ref_unsupported'
    };
  }
  // 引用总数与模型要求
  if (ms.refsMin && refs.length && refs.length < ms.refsMin) {
    return {
      ok: false,
      error: `当前模型至少需要 ${ms.refsMin} 个参考素材，当前只有 ${refs.length} 个`,
      reason: 'too_few_refs'
    };
  }
  if (ms.refsMax && refs.length > ms.refsMax) {
    return {
      ok: false,
      error: `参考素材数量超出模型上限（最多 ${ms.refsMax} 个，当前 ${refs.length} 个）`,
      reason: 'too_many_refs'
    };
  }
  return { ok: true };
}

// 报价草稿节点状态（单例草稿节点，参数变化时 edit 复用，避免画布堆满空节点）
const QUOTE_STATE_FILE = path.join(DATA, 'quote-state.json');
let quoteQueue = Promise.resolve();
function quoteSerialized(fn) {
  const p = quoteQueue.then(fn, fn);
  quoteQueue = p.catch(() => {});
  return p;
}

function quoteArgs(p, projectId, nodeId) {
  const args = ['node', nodeId ? 'edit' : 'create', 'video', '--project-id', projectId];
  if (nodeId) args.push('--node-id', nodeId);
  args.push('--mode', p.mode, '--model', p.model);
  if (p.prompt) args.push('--prompt', p.prompt);
  if (p.ratio) args.push('--ratio', p.ratio);
  if (p.resolution) args.push('--resolution', p.resolution);
  if (p.duration) args.push('--duration', String(p.duration));
  for (const ref of (p.refs || [])) if (ref) args.push('--ref', ref);
  args.push('--non-interactive', '--format', 'json');
  return args;
}

function isVipDenied(r) {
  const reason = r.json?.error?.reason || '';
  const detail = JSON.stringify(r.json?.error || {}) + '\n' + (r.stderr || '');
  return /vip|membership/i.test(reason)
    || /requires VIP|VIP membership|account membership does not meet the access requirements/i.test(detail)
    || r.json?.error?.code === 5006;
}

// 「分辨率要 VIP」和「模型要 VIP」是两种不同问题：前者换低分辨率即可，后者必须换模型
function isResolutionVip(r) {
  const detail = JSON.stringify(r.json?.error || {}) + '\n' + (r.stderr || '');
  return /selected resolution requires VIP|resolution requires VIP/i.test(detail);
}

async function deleteDraftNode(projectId, nodeId) {
  try {
    const updateId = crypto.randomUUID();
    const c = await runCliStable(['node', 'delete', 'confirm', '--project-id', projectId, '--node-id', nodeId, '--update-id', updateId, '--non-interactive', '--format', 'json']);
    const token = c.json?.data?.deleteConfirmationToken;
    if (!token) return false;
    const d = await runCliStable(['node', 'delete', '--project-id', projectId, '--node-id', nodeId, '--update-id', updateId, '--delete-token', token, '--non-interactive', '--format', 'json']);
    return d.json?.ok === true;
  } catch { return false; }
}

// 原片复刻只读预检：把 CLI 的 blocked/errorCode 翻译成可执行的中文原因
async function inspectRecreate(projectId, sourceNodeId, model, spec, fallbackDuration = null) {
  const r = await runCli(['node', 'recreate', 'video', 'inspect', '--project-id', projectId,
    '--node-id', sourceNodeId, '--model', model, '--format', 'json', '--non-interactive']);
  const item = r.json?.data?.items?.[0] || null;
  const pf = item?.preflight || null;
  const actual = pf?.actual?.video || {};
  const duration = actual.durationSeconds ?? fallbackDuration;
  const limits = spec?.recreate?.materials?.types?.find(t => t.mediaType === 'video')?.limits || {};
  const minSec = limits.minDurationMs ? limits.minDurationMs / 1000 : 4;
  const maxSec = limits.maxDurationMs ? limits.maxDurationMs / 1000 : 30.2;
  const minFps = limits.minFps || 24;
  const maxFps = limits.maxFps || 60;
  const label = spec?.displayName || model;
  const info = {
    status: pf?.status || null,
    errorCode: item?.errorCode ?? null,
    durationSeconds: duration ?? null,
    fps: actual.fps ?? null,
    width: actual.width ?? null,
    height: actual.height ?? null,
    resolved: pf?.resolved || null,
    requestId: r.json?.meta?.requestId || null
  };
  if (r.json?.ok === false || !pf || pf.status !== 'ready') {
    let reason = '';
    if (info.durationSeconds != null && info.durationSeconds < minSec) {
      reason = `源视频只有 ${info.durationSeconds} 秒，低于「${label}」最低要求 ${minSec} 秒（支持 ${minSec}–${maxSec} 秒、${minFps}–${maxFps} fps），请换一段不短于 ${minSec} 秒的原片`;
    } else if (info.durationSeconds != null && info.durationSeconds > maxSec) {
      reason = `源视频 ${info.durationSeconds} 秒，超过「${label}」最长 ${maxSec} 秒的限制，请先剪短原片`;
    } else if (info.fps != null && (info.fps < minFps || info.fps > maxFps)) {
      reason = `源视频帧率 ${info.fps} fps 不在「${label}」要求范围（${minFps}–${maxFps} fps）内`;
    } else {
      reason = `原片未通过即梦「${label}」复刻预检（errorCode ${info.errorCode ?? '未知'}），请确认原片为 ${minSec}–${maxSec} 秒、${minFps}–${maxFps} fps 的可播放 MP4/MOV`
        + (info.requestId ? `；requestId: ${info.requestId}` : '');
    }
    return { ok: false, preflight: info, error: reason };
  }
  return { ok: true, preflight: info };
}

async function quoteVideo(body) {
  return quoteSerialized(async () => {
    const mode = body.mode || 'm2v';
    if (mode === 'recreate' || ['object_swap', 'motion_transfer', 'creative_recast'].includes(mode)) {
      const sourceNodeId = String(body.sourceNodeId || body.videoRef || '').replace(/^node:/, '');
      if (!sourceNodeId || !body.model) {
        return { ok: false, error: '请先上传参考视频并选择复刻模型' };
      }
      const projectId = body.projectId || (await ensureCanvas(null)).projectId;
      const models = await getVideoModels();
      const spec = models.find(m => m.model === body.model) || null;
      const ins = await inspectRecreate(projectId, sourceNodeId, body.model, spec, body.videoDuration);
      if (!ins.ok) return { ok: false, preflightBlocked: true, preflight: ins.preflight, error: ins.error };
      const dur = ins.preflight.durationSeconds;
      return {
        ok: true, credits: null, estimated: true,
        preflight: ins.preflight,
        note: `原片 ${dur != null ? dur + ' 秒 · ' : ''}预检通过；原片复刻按原片时长计费，点击生成时由即梦实时报价并确认积分`
      };
    }
    const projectId = body.projectId || (await ensureCanvas(null)).projectId;
    const prompt = String(body.prompt || '') || (mode === 't2v' ? '视频预览' : '');
    const params = {
      mode,
      model: body.model,
      ratio: body.ratio || '',
      resolution: body.resolution || '',
      duration: body.duration ? Number(body.duration) : null,
      prompt,
      refs: (body.refs || []).filter(Boolean)
    };
    if (!params.model) return { ok: false, error: '缺少模型' };

    const sig = crypto.createHash('md5').update(JSON.stringify([projectId, params])).digest('hex');
    const state = loadJson(QUOTE_STATE_FILE, {});
    if (state.cache && state.cache.sig === sig && Date.now() - state.cache.ts < 12000 && state.cache.result?.ok) {
      return { ...state.cache.result, cached: true };
    }

    // 每次报价都新建独立草稿节点：复用同一节点改模型会沿用旧模型/旧权益，导致非会员模型报出假报价
    const qa = quoteArgs(params, projectId, null);
    const createRes = await runCliStable(qa);
    console.error('[quote] args=' + JSON.stringify(qa) + ' code=' + createRes.code + ' out=' + String(createRes.stdout || '').slice(0, 300) + ' err=' + String(createRes.stderr || '').slice(0, 300) + ' json=' + JSON.stringify(createRes.json?.error || null));
    if (createRes.json?.ok === false) {
      if (isVipDenied(createRes)) return vipQuote(createRes, params);
      return { ok: false, error: cleanErr(createRes), reason: createRes.json?.error?.reason || null };
    }
    const nodeId = createRes.json?.data?.node?.nodeId || createRes.json?.data?.nodeId || null;
    if (!nodeId) return { ok: false, error: '未能创建报价草稿' };

    try {
      const cur = { ...params };
      let adjustedRatio = null;
      let adjustedResolution = null;
      let q = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        q = await runCliStable(['node', 'quote', '--project-id', projectId, '--node-id', nodeId, '--non-interactive', '--format', 'json']);
        const inlineDiff = q.json?.data?.items?.[0]?.generationDiff || [];
        for (const d of inlineDiff) {
          const fp = String(d.fieldPath || '');
          if (/aspect_ratio/i.test(fp) && d.to) adjustedRatio = d.to;
          if (/resolution/i.test(fp) && d.to) adjustedResolution = d.to;
        }
        if (q.json?.event === 'generation.parameters_adjusted') {
          const diff = q.json?.data?.items?.[0]?.generationDiff || [];
          let changed = false;
          for (const d of diff) {
            const fp = String(d.fieldPath || '');
            if (/aspect_ratio/i.test(fp) && d.to && d.to !== cur.ratio) { cur.ratio = d.to; adjustedRatio = d.to; changed = true; }
            if (/resolution/i.test(fp) && d.to && d.to !== cur.resolution) { cur.resolution = d.to; adjustedResolution = d.to; changed = true; }
          }
          if (!changed) break;
          const ed = await runCliStable(quoteArgs(cur, projectId, nodeId));
          if (ed.json?.ok === false) {
            if (isVipDenied(ed)) return vipQuote(ed, params);
            return { ok: false, error: cleanErr(ed), reason: ed.json?.error?.reason || null };
          }
          continue;
        }
        break;
      }
      if (q?.json?.ok === false || q?.json?.error) {
        if (isVipDenied(q)) return vipQuote(q, params);
        const est = extractQuote(q);
        if (est.estimate != null || est.minimumCreditCeiling != null) {
          const credits = est.minimumCreditCeiling ?? est.estimate;
          const result = { ok: true, credits, adjustedRatio, adjustedResolution, mode, model: params.model, duration: params.duration, ratio: cur.ratio, resolution: cur.resolution, estimated: true };
          saveJson(QUOTE_STATE_FILE, { projectId, cache: { sig, ts: Date.now(), result } });
          return result;
        }
        return { ok: false, error: cleanErr(q), reason: q.json?.error?.reason || null };
      }
      const credits = q?.json?.data?.totalMaxCredits ?? q?.json?.data?.items?.[0]?.maxCredits ?? null;
      if (credits == null) return { ok: false, error: '未能取得积分报价' };
      const result = { ok: true, credits, adjustedRatio, adjustedResolution, mode, model: params.model, duration: params.duration, ratio: cur.ratio, resolution: cur.resolution };
      saveJson(QUOTE_STATE_FILE, { projectId, cache: { sig, ts: Date.now(), result } });
      return result;
    } finally {
      await deleteDraftNode(projectId, nodeId);
    }
  });
}

function vipQuote(r, params) {
  // 分辨率 VIP：可换更低分辨率，不必让用户以为整个模型都用不了
  if (isResolutionVip(r)) {
    return {
      ok: false,
      vipRequired: true,
      resolutionVip: true,
      credits: null,
      error: '当前分辨率需要 VIP 会员，可改用更低分辨率（如 480p）后重试（本次未扣费）',
      reason: r.json?.error?.reason || 'generation_vip_required',
      model: params.model,
      resolution: params.resolution
    };
  }
  const msg = friendlyErrorText(r.json?.error?.message || cleanErr(r));
  return {
    ok: false,
    vipRequired: true,
    resolutionVip: false,
    credits: null,
    error: msg,
    reason: r.json?.error?.reason || 'generation_vip_required',
    model: params.model
  };
}

function isApprovalNeeded(r) {
  const txt = (r.stderr || '') + '\n' + (r.stdout || '');
  return r.code === 10 || /creditConfirmation|minimumCreditCeiling|credit_confirmation/i.test(txt);
}

function extractSubmission(r) {
  const d = r.json?.data || {};
  return d.submission?.submitId || d.submitId || (Array.isArray(d.items) ? d.items[0]?.submitId : null) || null;
}

function extractQuote(r) {
  const d = r.json?.data || {};
  const cc = d.creditConfirmation || d.partialData?.creditConfirmation || d.partialData?.items?.[0]?.creditConfirmation || {};
  return {
    estimate: cc.estimate ?? cc.credits ?? cc.cost ?? null,
    minimumCreditCeiling: cc.minimumCreditCeiling ?? d.creditConfirmation?.minimumCreditCeiling ?? null,
    reason: cc.reason || null,
    submitId: extractSubmission(r),
    raw: cc
  };
}

// 从即梦返回数据中提取本次消耗积分（优先真实扣费，其次授权上限）
function extractCreditsFromData(d) {
  if (!d || typeof d !== 'object') return null;
  const items = Array.isArray(d.items) ? d.items : [];
  const cands = [
    d.actualCredits, d.consumedCredits, d.credits,
    d.usage?.actualCredits, d.usage?.credits, d.usage?.totalCredits,
    items[0]?.actualCredits, items[0]?.authorizedCredits, items[0]?.credits,
    d.totalMaxCredits, d.authorizedCredits,
    d.data?.totalMaxCredits, d.data?.items?.[0]?.authorizedCredits
  ];
  for (const c of cands) {
    const n = Number(c);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${HOST}:${PORT}`);
  const p = url.pathname;
  try {
    // 静态资源
    if (req.method === 'GET' && (p === '/' || p === '/index.html')) {
      const html = fs.readFileSync(path.join(PUBLIC, 'index.html'));
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
      return res.end(html);
    }
    if (req.method === 'GET' && p === '/favicon.ico') {
      const file = path.join(PUBLIC, 'favicon.png');
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'max-age=3600' });
      return res.end(fs.readFileSync(file));
    }
    if (req.method === 'GET' && p.startsWith('/static/')) {
      const name = path.basename(p);
      const file = path.join(PUBLIC, name);
      if (fs.existsSync(file) && fs.statSync(file).isFile()) {
        const ext = path.extname(file).toLowerCase();
        const types = { '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
        res.writeHead(200, { 'Content-Type': types[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
        return res.end(fs.readFileSync(file));
      }
      return send(res, 404, { ok: false, error: 'Not found' });
    }
    if (req.method === 'GET' && p.startsWith('/outputs/')) {
      let rel = '';
      try { rel = decodeURIComponent(p.slice('/outputs/'.length)); } catch { rel = ''; }
      const file = path.resolve(OUTPUTS, rel);
      if (!rel || !file.startsWith(OUTPUTS + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
        return send(res, 404, { ok: false, error: '文件不存在' });
      }
      const ext = path.extname(file).toLowerCase();
      const types = { '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.srt': 'text/plain; charset=utf-8' };
      res.writeHead(200, { 'Content-Type': types[ext] || 'application/octet-stream', 'Accept-Ranges': 'bytes' });
      return res.end(fs.readFileSync(file));
    }
    if (req.method === 'GET' && p.startsWith('/uploads/')) {
      const name = path.basename(p);
      const file = path.join(UPLOADS, name);
      if (!fs.existsSync(file)) return send(res, 404, { ok: false, error: '文件不存在' });
      const ext = path.extname(file).toLowerCase();
      const types = { '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };
      res.writeHead(200, { 'Content-Type': types[ext] || 'application/octet-stream', 'Accept-Ranges': 'bytes' });
      return res.end(fs.readFileSync(file));
    }

    // 剧情短视频（即梦短剧 CLI）全部接口
    if (p.startsWith('/api/story/')) {
      const handled = await storyService.handle(req, res, p, { send, readBody, parseMultipart });
      if (handled !== false) return;
    }

    if (p === '/api/health' && req.method === 'GET') {
      return send(res, 200, { ok: true, cli: CLI, version: APP_VERSION, supervisor: process.env.ZUOXI_SUPERVISOR === '1' });
    }

    if (p === '/api/version' && req.method === 'GET') {
      return send(res, 200, { ok: true, version: APP_VERSION, updateRepo: updater.getRepo(), canApply: process.env.ZUOXI_SUPERVISOR === '1' });
    }

    if (p === '/api/update/check' && req.method === 'GET') {
      const info = await updater.buildUpdateInfo();
      return send(res, 200, info);
    }

    if (p === '/api/update/status' && req.method === 'GET') {
      return send(res, 200, buildUpdateStatus());
    }

    if (p === '/api/update/apply' && req.method === 'POST') {
      if (process.env.ZUOXI_SUPERVISOR !== '1') {
        return send(res, 200, { ok: false, error: '请通过 run.bat 启动工作台以启用自动更新' });
      }
      if (updateTask.state === 'running' || updateTask.state === 'restarting') {
        return send(res, 200, { ok: true, already: true, restarting: true, message: '更新正在进行中' });
      }
      const { spawn } = require('child_process');
      updater.clearProgress();
      updateTask = { state: 'running', version: null, error: null, child: null, startedAt: Date.now(), exiting: false };
      const child = spawn(process.execPath, [path.join(ROOT, 'scripts', 'update.js'), '--prepare', '--require-update'], {
        cwd: ROOT, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
      });
      updateTask.child = child;
      let out = '', err = '';
      child.stdout.on('data', b => { out = (out + b.toString('utf8')).slice(-8000); });
      child.stderr.on('data', b => { err = (err + b.toString('utf8')).slice(-8000); });
      child.on('error', (e) => {
        if (updateTask.state !== 'running') return;
        updateTask.state = 'failed';
        updateTask.error = '无法启动更新进程：' + (e.message || String(e));
        updateTask.child = null;
      });
      child.on('close', code => {
        if (updateTask.state === 'cancelled' || updateTask.state === 'failed') return;
        if (code === 2) {
          updateTask.state = 'uptodate';
          updateTask.error = '当前已是最新版本';
          updateTask.child = null;
          return;
        }
        if (code !== 0) {
          const prog = updater.readProgress(10 * 60 * 1000);
          let msg = prog && prog.stage === 'failed' ? prog.error : '';
          if (!msg) { try { const j = JSON.parse(out.trim()); if (j && j.error) msg = j.error; } catch {} }
          if (!msg) msg = (err || out || '').trim().slice(-300);
          if (!msg) msg = `下载更新包失败（退出码 ${code}）`;
          updateTask.state = 'failed';
          updateTask.error = msg;
          updateTask.child = null;
          console.error('[update] 更新失败：', msg);
          return;
        }
        updateTask.state = 'restarting';
        updateTask.exiting = true;
        updateTask.child = null;
        console.log('[update] 更新包已下载，正在退出以替换文件...');
        try { server.close(() => process.exit(42)); } catch { process.exit(42); }
        if (typeof server.closeAllConnections === 'function') { try { server.closeAllConnections(); } catch {} }
        setTimeout(() => process.exit(42), 2500);
      });
      return send(res, 200, { ok: true, restarting: true, started: true, message: '已开始下载更新包' });
    }

    // 下载阶段允许取消（安装/替换阶段不可取消）
    if (p === '/api/update/cancel' && req.method === 'POST') {
      if (updateTask.state !== 'running' || !updateTask.child) {
        return send(res, 200, { ok: false, error: '当前阶段无法取消更新' });
      }
      const child = updateTask.child;
      updateTask.state = 'cancelled';
      updateTask.child = null;
      updateTask.error = '已取消更新';
      try { child.kill(); } catch {}
      updater.writeProgress({ stage: 'cancelled', message: '已取消更新', error: '已取消更新' });
      return send(res, 200, { ok: true, cancelled: true });
    }

    if (p === '/api/account' && req.method === 'GET') {
      const st = await runCliStable(['auth', 'status', '--format', 'json'], 15000);
      const loggedIn = st.json?.data?.loggedIn !== false;
      const acct = loggedIn ? await runCliStable(['auth', 'account', '--format', 'json'], 15000) : { json: null, error: null };
      const account = acct.json?.data || null;
      let space = null;
      let teams = [];
      if (account) {
        const sp = await runCliStable(['space', 'current', '--format', 'json'], 15000);
        space = normSpace(sp.json?.data);
        // 团队空间列表：auth account 里已带团队发现结果，再补一次 team ls 取会员/积分详情
        const disc = account.teamSpaceDiscovery;
        if (disc?.status === 'known' && disc.hasTeamSpace) {
          teams = (disc.teams || []).map(t => ({
            teamId: String(t.teamId), name: t.name || '', role: t.role || '', status: t.status || '',
            isVip: null, vipLevel: '', credits: null, creatorName: '', isCreator: false
          }));
          try {
            const tl = await runCliStable(['team', 'ls', '--non-interactive', '--format', 'json'], 15000);
            if (tl.json?.ok) {
              for (const it of tl.json.data?.items || []) {
                const extra = {
                  name: it.name || '', role: it.role || '', status: it.status || '',
                  isVip: typeof it.subscription?.isVip === 'boolean' ? it.subscription.isVip : null,
                  vipLevel: it.subscription?.level || '',
                  credits: it.credits?.available ?? null,
                  creatorName: it.creatorName || '', isCreator: !!it.isCreator
                };
                const hit = teams.find(x => x.teamId === String(it.teamId));
                if (hit) Object.assign(hit, extra);
                else teams.push(Object.assign({ teamId: String(it.teamId) }, extra));
              }
            }
          } catch {}
        }
        // 个人身份信息保留在 personal 字段，账号上的会员/积分按「当前空间」生效
        account.personal = {
          isVip: typeof acct.json.data.isVip === 'boolean' ? acct.json.data.isVip : null,
          availableCredits: acct.json.data.availableCredits ?? null,
          displayName: acct.json.data.displayName || ''
        };
        if (space) {
          account.spaceKind = space.kind;
          account.spaceName = space.name;
          if (space.isVip !== null) account.isVip = space.isVip;
          if (space.vipLevel) account.vipLevel = space.vipLevel;
          if (space.vipLevelExpiresAt) account.vipLevelExpiresAt = space.vipLevelExpiresAt;
          if (space.credits !== null) account.availableCredits = space.credits;
        }
      }
      const err = acct.json?.ok === false ? friendlyErrorText(cleanErr(acct)) : (acct.error || st.error || null);
      return send(res, 200, { ok: true, account, status: st.json?.data || null, space, teams, error: err });
    }

    // 切换「个人空间 / 团队空间」：团队空间使用团队会员权益与团队积分
    if (p === '/api/space/use' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const kind = body.kind === 'team' ? 'team' : 'personal';
      const teamId = String(body.teamId || '').trim();
      if (kind === 'team' && !/^\d+$/.test(teamId)) return send(res, 200, { ok: false, error: '缺少有效的团队 ID' });
      const args = kind === 'team'
        ? ['space', 'use', 'team', teamId, '--non-interactive', '--format', 'json']
        : ['space', 'use', 'personal', '--non-interactive', '--format', 'json'];
      const r = await runCliStable(args, 30000);
      if (r.json?.ok === false || !r.json?.data) {
        return send(res, 200, { ok: false, error: friendlyErrorText(cleanErr(r) || r.error || '切换空间失败') });
      }
      // 画布必须属于当前空间：切空间后重新选/建该空间下的工作台画布
      canvasCache = null;
      try {
        const cfg = loadJson(CONFIG_FILE, {});
        cfg.spacePrefs = (cfg.spacePrefs && typeof cfg.spacePrefs === 'object') ? cfg.spacePrefs : {};
        const uid = String(r.json?.data?.userId || '');
        if (uid) cfg.spacePrefs[uid] = kind;
        cfg.spacePreference = kind; // 兼容旧字段
        if (cfg.workbenchCanvasId) delete cfg.workbenchCanvasId;
        saveJson(CONFIG_FILE, cfg);
      } catch {}
      try { saveJson(QUOTE_STATE_FILE, { projectId: null, cache: null }); } catch {}
      let projectId = null, canvasError = null;
      try {
        const cv = await ensureCanvasInner(null);
        projectId = cv.projectId;
        await runCliStable(['canvas', 'use', projectId, '--non-interactive', '--format', 'json'], 20000);
      } catch (e) { canvasError = e.message || String(e); }
      const sp = await runCliStable(['space', 'current', '--format', 'json'], 15000);
      return send(res, 200, {
        ok: true, space: normSpace(sp.json?.data) || normSpace(r.json?.data),
        projectId, canvasError
      });
    }

    // 重新授权 / 切换即梦账号：发起 OAuth 设备授权（返回授权链接，后台 auth wait 等待扫码确认）
    // 注意：CLI 的 auth login 只返回设备授权 challenge，不会阻塞等待；必须另起 auth wait 收尾，否则用户确认后登录态不会保存
    if ((p === '/api/auth/login' || p === '/api/auth/switch/start') && req.method === 'POST') {
      if (authSwitchTask && authSwitchTask.state === 'waiting' && authSwitchTask.child) {
        try { authSwitchTask.child.kill(); } catch {}
      }
      // 走隔离桥进程发起授权：服务进程内直接 spawn 该 CLI 会返回空退出码 5
      const r = await runCliIsolated(['auth', 'login', '--force', '--no-browser', '--non-interactive', '--format', 'json'], 25000);
      if (!r.json || r.json.ok !== true) {
        return send(res, 200, { ok: false, error: cleanErr(r) || r.error || '发起登录授权失败' });
      }
      const d = r.json.data || {};
      const ch = d.challenge || {};
      if (!ch.deviceCode) {
        // 已直接登录成功的情况
        await handleAuthSwitchSuccess();
        return send(res, 200, { ok: true, directSuccess: true });
      }
      const dc = ch.deviceCode;
      const url = ch.verificationUriComplete || ch.verificationUri || '';
      authSwitchTask = { deviceCode: dc, state: 'waiting', error: null, account: null, projectId: null, child: null, startedAt: Date.now() };

      const args = ['auth', 'wait', '--device-code', dc, '--timeout', '10m', '--non-interactive', '--format', 'json'];
      const child = spawn(process.execPath, [CLI_BRIDGE, JSON.stringify(args)], { windowsHide: true, cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
      authSwitchTask.child = child;
      let out = '', err = '';
      child.stdout.on('data', b => { out += b.toString('utf8'); });
      child.stderr.on('data', b => { err += b.toString('utf8'); });
      child.on('close', async (code) => {
        if (!authSwitchTask || authSwitchTask.deviceCode !== dc || authSwitchTask.state !== 'waiting') return;
        const j = parseJsonLines(out) || parseJsonLines(stderrOr(err));
        if (code !== 0 || j?.ok === false) {
          authSwitchTask.state = 'error';
          authSwitchTask.error = cleanErr({ json: j, stdout: out, stderr: err }) || (err || out).trim().slice(0, 240) || '授权未完成或已超时';
          return;
        }
        await handleAuthSwitchSuccess();
      });
      child.on('error', (e) => {
        if (authSwitchTask && authSwitchTask.deviceCode === dc && authSwitchTask.state === 'waiting') {
          authSwitchTask.state = 'error';
          authSwitchTask.error = '授权等待进程异常：' + e.message;
        }
      });

      // 服务端自动帮用户打开浏览器授权页（同时前端弹窗里也提供手动打开链接）
      if (url) {
        try {
          const safeUrl = String(url).replace(/"/g, '');
          const opener = spawn('cmd.exe', ['/d', '/s', '/c', `start "" "${safeUrl}"`], {
            windowsVerbatimArguments: true, windowsHide: true, detached: true, stdio: 'ignore'
          });
          opener.unref();
        } catch {}
      }

      return send(res, 200, { ok: true, verificationUrl: url, userCode: ch.userCode || '', expiresAt: ch.expiresAt || null });
    }

    if (p === '/api/auth/switch/status' && req.method === 'GET') {
      const t = authSwitchTask;
      return send(res, 200, { ok: true, state: t?.state || 'idle', error: t?.error || null, account: t?.account || null, projectId: t?.projectId || null });
    }

    if (p === '/api/auth/switch/cancel' && req.method === 'POST') {
      if (authSwitchTask) {
        if (authSwitchTask.child) { try { authSwitchTask.child.kill(); } catch {} }
        authSwitchTask.state = 'idle';
      }
      return send(res, 200, { ok: true });
    }

    if (p === '/api/models' && req.method === 'GET') {
      const d = await getVideoModelsDetailed();
      return send(res, 200, { ok: true, items: d.items, error: d.error });
    }

    // 实时积分报价：用即梦草稿节点 + node quote 取真实消耗
    if (p === '/api/quote' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const mode = body.mode || 'm2v';
      const model = body.model;
      const models = await getVideoModels();
      const spec = models.find(m => m.model === model);
      if (!spec) return send(res, 200, { ok: false, error: '未知模型：' + model });
      const ms = mode === 'first_last_frame' ? spec.flf : mode === 't2v' ? spec.t2v
        : mode === 'm2v' ? spec.m2v : ['object_swap', 'motion_transfer', 'creative_recast'].includes(mode) ? spec.recreate : null;
      if (!ms) return send(res, 200, { ok: false, error: `模型 ${model} 不支持 ${mode} 模式` });

      const imgs = (Array.isArray(body.imageRefs) ? body.imageRefs : []).map(normRef).filter(Boolean);
      const vid = normRef(body.videoRef);
      let refs;
      if (Array.isArray(body.refs) && body.refs.length) refs = body.refs.filter(Boolean);
      else if (mode === 'first_last_frame') refs = imgs.slice(0, Math.max(1, Math.min(2, ms.imageRefMax || 1)));
      else if (mode === 'object_swap' || mode === 'motion_transfer' || mode === 'creative_recast') refs = imgs.slice(0, ms.imageRefMax || imgs.length);
      else if (mode === 'm2v') refs = [...imgs.slice(0, ms.imageRefMax || imgs.length), ...(vid ? [vid] : [])];
      else refs = [];

      // ---- 本地预检：能在本地判定的参数问题不要白跑即梦 CLI ----
      const pre = preflightRefs({ mode, ms, imgs, vid, refs });
      if (!pre.ok) return send(res, 200, { ok: false, ...pre, mode, model, quoteMode: mode });

      let duration = body.duration ? Number(body.duration) : null;
      if (body.durationManual && duration && ms?.duration) {
        duration = cloneEngine.clampDuration(ms.duration, duration);
      } else if (body.autoDuration) {
        duration = cloneEngine.autoDuration(spec, body.videoDuration, duration, mode).duration;
      }
      if (!duration && ms.duration) duration = ms.duration.min ?? null;

      // 分辨率大小写需与模型目录一致（如 720p vs 720P），否则即梦会判参数非法
      const wantRes = body.resolution || ms.resolution?.[0] || '';
      const resHit = (ms.resolution || []).find(r => String(r).toLowerCase() === String(wantRes).toLowerCase());

      const r = await quoteVideo({
        projectId: body.projectId || null,
        mode, model,
        ratio: body.ratio || ms.ratio?.[0] || '',
        resolution: resHit || wantRes,
        duration,
        prompt: body.prompt || '',
        refs,
        sourceNodeId: body.sourceNodeId || null,
        videoRef: body.videoRef || null,
        videoDuration: body.videoDuration || null
      });
      return send(res, 200, { ...r, mode, model, duration, quoteMode: mode });
    }

    if (p === '/api/canvas' && req.method === 'GET') {
      const r = await runCli(['canvas', 'current', '--format', 'json']);
      const data = r.json?.data || null;
      const id = canvasIdOf(data);
      if (id) canvasCache = { id, ts: Date.now() };
      const c = data?.currentCanvas?.canvas || data?.currentCanvas || {};
      const webUrl = c.webUrl || (id ? `https://jimeng.jianying.com/ai-tool/ai-canvas/${id}` : null);
      // 统计当前画布上本工作台提交过的任务数，便于用户判断何时该新建画布
      let jobCount = 0;
      try { jobCount = getJobs().filter(j => j.projectId && j.projectId === id).length; } catch {}
      // 工作台里自定义的显示名优先于即梦原名
      let alias = '';
      try {
        const cfg = loadJson(CONFIG_FILE, {});
        const map = (cfg.canvasAliases && typeof cfg.canvasAliases === 'object') ? cfg.canvasAliases : {};
        alias = id && map[id] ? String(map[id]) : '';
      } catch {}
      return send(res, 200, { ok: true, projectId: id, data, webUrl, name: alias || c.name || null, realName: c.name || null, alias: alias || null, createdAt: c.createdAt || null, jobCount });
    }

    // 画布列表：列出当前账号可访问的画布（含工作台自定义显示名、本工作台任务数）
    if (p === '/api/canvas/list' && req.method === 'GET') {
      try {
        const [ls, cur] = await Promise.all([
          runCliStable(['canvas', 'ls', '--non-interactive', '--format', 'json', '--limit', '100'], 25000),
          runCliStable(['canvas', 'current', '--non-interactive', '--format', 'json'], 15000)
        ]);
        const cfg = loadJson(CONFIG_FILE, {});
        const aliases = (cfg.canvasAliases && typeof cfg.canvasAliases === 'object') ? cfg.canvasAliases : {};
        const curData = cur.json?.data || null;
        const curCanvas = curData?.currentCanvas?.canvas || curData?.currentCanvas || {};
        const currentId = canvasIdOf(curData) || canvasCache?.id || null;
        if (currentId) canvasCache = { id: currentId, ts: Date.now() };
        const countByCanvas = {};
        try {
          for (const j of getJobs()) if (j.projectId) countByCanvas[j.projectId] = (countByCanvas[j.projectId] || 0) + 1;
        } catch {}
        const tsOf = (x) => { const n = Number(x?.createdAt); return Number.isFinite(n) ? n : (Date.parse(x?.createdAt || '') || 0); };
        const makeItem = (it) => {
          const id = it.projectId;
          const realName = it.name || '未命名画布';
          const alias = id && aliases[id] ? String(aliases[id]) : '';
          return {
            projectId: id,
            name: realName,
            alias: alias || null,
            displayName: alias || realName,
            createdAt: it.createdAt || null,
            updatedAt: it.updatedAt || null,
            webUrl: it.webUrl || `https://jimeng.jianying.com/ai-tool/ai-canvas/${id}`,
            jobCount: countByCanvas[id] || 0
          };
        };
        // 只保留本工作台的画布，即梦里其他画布（别人的/历史项目）一律不列出来
        const rawItems = (ls.json?.data?.items || []).filter(x => x.projectId);
        const items = rawItems.filter(x => isWorkbenchCanvas(x, cfg, currentId, aliases)).map(makeItem);
        // 当前画布不一定在列表第一页里，补一条保证可见
        if (currentId && !items.some(x => x.projectId === currentId)) {
          items.unshift(makeItem({
            projectId: currentId, name: curCanvas.name || '当前画布',
            createdAt: curCanvas.createdAt || null, updatedAt: curCanvas.updatedAt || null,
            webUrl: curCanvas.webUrl || ''
          }));
        }
        const timeOf = (v) => { const n = Number(v); return Number.isFinite(n) ? n : (Date.parse(v || '') || 0); };
        items.sort((a, b) => (Number(b.projectId === currentId) - Number(a.projectId === currentId)) || (timeOf(b.updatedAt) - timeOf(a.updatedAt)));
        return send(res, 200, { ok: true, currentId, items, error: ls.json?.ok ? null : (cleanErr(ls) || '读取即梦画布列表失败') });
      } catch (e) {
        return send(res, 500, { ok: false, error: '读取画布列表失败：' + (e.message || String(e)) });
      }
    }

    // 切换当前执行画布（后续上传素材、提取深度、生成视频都写入所选画布）
    if (p === '/api/canvas/use' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const id = String(body.projectId || '').trim();
      if (!id) return send(res, 400, { ok: false, error: '缺少画布 ID' });
      // 只允许在本工作台的画布之间切换，避免误选即梦里的其他画布
      {
        const ls = await runCliStable(['canvas', 'ls', '--non-interactive', '--format', 'json', '--limit', '100'], 25000);
        const target = (ls.json?.data?.items || []).find(x => x.projectId === id);
        if (!target) return send(res, 404, { ok: false, error: '当前账号下找不到这个画布，可能已被删除' });
        const cfg0 = loadJson(CONFIG_FILE, {});
        const map0 = (cfg0.canvasAliases && typeof cfg0.canvasAliases === 'object') ? cfg0.canvasAliases : {};
        if (!isWorkbenchCanvas(target, cfg0, canvasCache?.id || cfg0.workbenchCanvasId || null, map0)) {
          return send(res, 400, { ok: false, error: '只能切换到本工作台新建的画布' });
        }
      }
      const r = await runCliStable(['canvas', 'use', id, '--non-interactive', '--format', 'json'], 30000);
      if (!r.json?.ok) {
        debugCanvas('manual_use_failed', { use: r });
        return send(res, 400, { ok: false, error: cleanErr(r) || '切换画布失败，请确认该画布属于当前账号' });
      }
      canvasCache = { id, ts: Date.now() };
      rememberCanvasId(id);
      // 画布变了，报价缓存（草稿节点都属于旧画布）必须丢弃
      try { saveJson(QUOTE_STATE_FILE, { projectId: null, cache: null }); } catch {}
      let displayName = String(body.name || '').trim() || null;
      try {
        const cfg = loadJson(CONFIG_FILE, {});
        const map = (cfg.canvasAliases && typeof cfg.canvasAliases === 'object') ? cfg.canvasAliases : {};
        if (map[id]) displayName = String(map[id]);
      } catch {}
      return send(res, 200, { ok: true, projectId: id, displayName, webUrl: `https://jimeng.jianying.com/ai-tool/ai-canvas/${id}` });
    }

    // 重命名画布：即梦 CLI 未开放改名能力，这里保存为工作台内显示名（放到 canvasAliases）
    if (p === '/api/canvas/rename' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const id = String(body.projectId || '').trim();
      const name = String(body.name || '').replace(/\s+/g, ' ').trim().slice(0, 60);
      if (!id) return send(res, 400, { ok: false, error: '缺少画布 ID' });
      if (!name) return send(res, 400, { ok: false, error: '画布名称不能为空' });
      const ls = await runCliStable(['canvas', 'ls', '--non-interactive', '--format', 'json', '--limit', '100'], 25000);
      if (ls.json && ls.json.ok === false) {
        return send(res, 400, { ok: false, error: cleanErr(ls) || '读取画布信息失败，请稍后重试' });
      }
      const real = (ls.json?.data?.items || []).find(x => x.projectId === id);
      if (!real) return send(res, 404, { ok: false, error: '当前账号下找不到这个画布，可能已被删除' });
      const cfg = loadJson(CONFIG_FILE, {});
      const map = (cfg.canvasAliases && typeof cfg.canvasAliases === 'object') ? cfg.canvasAliases : {};
      if (!isWorkbenchCanvas(real, cfg, canvasCache?.id || cfg.workbenchCanvasId || null, map)) {
        return send(res, 400, { ok: false, error: '只能重命名本工作台新建的画布' });
      }
      if (name === (real.name || '')) delete map[id];
      else map[id] = name;
      cfg.canvasAliases = map;
      saveJson(CONFIG_FILE, cfg);
      return send(res, 200, { ok: true, projectId: id, alias: map[id] || null, name: map[id] || real.name || name, displayName: map[id] || real.name || name, realName: real.name || '' });
    }

    if (p === '/api/canvas' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const now = new Date();
      const pad = (n) => String(n).padStart(2, '0');
      const fallbackName = `即梦视频工作台 ${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
      const name = String(body.name || fallbackName).trim().slice(0, 80) || fallbackName;
      const r = await runCliStable(['canvas', 'create', name, '--use', '--non-interactive', '--format', 'json'], 60000);
      const id = canvasIdOf(r.json?.data);
      if (!r.json?.ok || !id) {
        debugCanvas('manual_create_failed', { create: r });
        return send(res, 400, { ok: false, error: cleanErr(r) || '创建画布失败，请稍后重试' });
      }
      canvasCache = { id, ts: Date.now() };
      rememberCanvasId(id);
      // 画布变了，报价缓存（草稿节点都属于旧画布）必须丢弃，否则新画布上用不了
      try { saveJson(QUOTE_STATE_FILE, { projectId: null, cache: null }); } catch {}
      return send(res, 200, {
        ok: true, projectId: id, data: r.json?.data || null, name,
        webUrl: `https://jimeng.jianying.com/ai-tool/ai-canvas/${id}`
      });
    }

    // ---- 多套提示词模板库 ----
    const DEMO_BRIEF = '复刻这段走路变装的卡点节奏，把模特换成参考图里的羽绒服，保持街头暖调';
    function demoAnalysis() {
      return {
        summary: {
          planDesc: '人物大头照用于确定五官、发型与人物形象，服装平铺图用于确定服装款式、颜色与细节',
          tone: '暖调 · 明亮', keywords: [],
          subjects: ['主体：年轻女性，黑色长直发、浅棕眼睛；服装/配饰：无'],
          usageDistribution: { portrait: 1, flatlay: 1 },
          typeDistribution: { '人物大头照': 1, '服装平铺图': 1 },
          roleDistribution: { '主体形象': 1, '商品主体': 1 }
        },
        images: [
          { name: '人物大头照.jpg', usageLabel: '人物大头照', role: '主体形象', subject: '年轻女性，黑色长直发、浅棕眼睛', tone: '暖调 · 明亮' },
          { name: '服装平铺图.png', usageLabel: '服装平铺图', role: '商品主体', subject: '米白色短款连帽羽绒服，立领、横向绗缝、前襟拉链、两侧斜插口袋', tone: '暖调 · 明亮' }
        ],
        video: {
          duration: 7.5, ratio: '9:16 竖幅', width: 720, height: 1280,
          summary: '街头秒换三套羽绒服的走路变装', pace: '约1.5–2.5秒一个镜头',
          shots: [
            { start: 0, end: 1.5, action: '模特穿深色大衣从远处向镜头走来，抬手遮挡镜头', camera: '中景正面跟拍', transition: '手遮镜头硬切' },
            { start: 1.5, end: 4.2, action: '手落下已换成米白色羽绒服，原地转半圈甩动下摆', camera: '近景环绕半圈', transition: '甩镜' },
            { start: 4.2, end: 7.5, action: '面向镜头双臂打开定格微笑', camera: '固定近景', transition: '无' }
          ]
        }
      };
    }

    if (p === '/api/templates' && req.method === 'GET') {
      return send(res, 200, { ok: true, ...templates.listTemplates() });
    }

    // 上传模板文件并自动识别文字（支持 .docx / .txt / .md / .csv / .json 等）
    if (p === '/api/templates/import' && req.method === 'POST') {
      try {
        const parts = parseMultipart(await readBody(req), req.headers['content-type']);
        const filePart = parts.find(x => x.name === 'file' && x.data?.length);
        if (!filePart) return send(res, 400, { ok: false, error: '未收到文件' });
        let rawName = filePart.filename || 'template';
        try { rawName = decodeURIComponent(escape(rawName)); } catch {}
        const ext = path.extname(rawName).toLowerCase();
        const textExts = ['.txt', '.md', '.markdown', '.csv', '.json', '.log', '.xml'];
        const cleanText = (t) => String(t || '')
          .replace(/\r\n/g, '\n')
          .replace(/<\/?octo-message[^>]*>/gi, '')
          .replace(/\uFEFF/g, '')
          .replace(/\n{3,}/g, '\n\n')
          .trim();

        let text = '';
        if (textExts.includes(ext)) {
          let dec = filePart.data.toString('utf8');
          if (dec.includes('\uFFFD')) {
            try { dec = new TextDecoder('gbk').decode(filePart.data); } catch {}
          }
          text = cleanText(dec);
        } else if (ext === '.docx') {
          const tmpFile = path.join(DATA, 'tmp_tpl_' + Date.now().toString(36) + '.docx');
          fs.writeFileSync(tmpFile, filePart.data);
          try {
            const py = [
              'import sys, zipfile, xml.etree.ElementTree as ET, json',
              'W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"',
              'with zipfile.ZipFile(sys.argv[1]) as z:',
              '    root = ET.fromstring(z.read("word/document.xml"))',
              'lines = []',
              'for p in root.iter(W + "p"):',
              '    parts = []',
              '    for node in p.iter():',
              '        tag = node.tag',
              '        if tag == W + "t" and node.text: parts.append(node.text)',
              '        elif tag == W + "tab": parts.append("\\t")',
              '        elif tag == W + "br": parts.append("\\n")',
              '    t = "".join(parts).strip()',
              '    if t: lines.append(t)',
              'out = "\\n".join(lines).encode("utf-8")',
              'sys.stdout.buffer.write(out)'
            ].join('\n');
            text = await new Promise((resolve, reject) => {
              const child = spawn(PY_EXE, ['-c', py, tmpFile], { windowsHide: true });
              let out = '', err = '';
              const timer = setTimeout(() => { try { child.kill(); } catch {} reject(new Error('Word 解析超时')); }, 20000);
              child.stdout.on('data', d => { out += d.toString('utf8'); });
              child.stderr.on('data', d => { err += d.toString('utf8'); });
              child.on('error', e => { clearTimeout(timer); reject(e); });
              child.on('close', code => {
                clearTimeout(timer);
                if (code !== 0) return reject(new Error('docx 解析失败：' + (err || code).toString().slice(0, 200)));
                resolve(out);
              });
            });
            text = cleanText(text);
          } finally {
            try { fs.unlinkSync(tmpFile); } catch {}
          }
        } else if (ext === '.pdf') {
          return send(res, 400, { ok: false, error: '暂不支持直接读取 PDF，请把文件另存为 Word（.docx）或 TXT 后再拖入' });
        } else {
          return send(res, 400, { ok: false, error: `不支持该格式「${ext || '未知'}」，请上传 .docx、.txt 或 .md 文件` });
        }

        if (!text) return send(res, 400, { ok: false, error: '没有从该文件中识别到文字内容' });
        const baseName = rawName.replace(/\.[^.]+$/, '').trim();
        return send(res, 200, { ok: true, text, chars: text.length, fileName: rawName, baseName });
      } catch (e) {
        return send(res, 400, { ok: false, error: '文件解析失败：' + (e.message || String(e)) });
      }
    }

    if (p === '/api/templates' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      if (typeof body.content !== 'string' || !body.content.trim()) return send(res, 400, { ok: false, error: '模板内容不能为空' });
      const item = templates.saveTemplate(body);
      const s = templates.listTemplates();
      return send(res, 200, { ok: true, item, activeId: s.activeId });
    }

    if (p === '/api/templates' && req.method === 'DELETE') {
      const u = new URL(req.url, 'http://x');
      const id = u.searchParams.get('id');
      const r = templates.removeTemplate(id);
      return send(res, r.ok ? 200 : 400, r);
    }

    if (p === '/api/templates/active' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const r = templates.setActiveTemplate(body.id);
      return send(res, r.ok ? 200 : 400, r);
    }

    if (p === '/api/templates/preview' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const saved = body.id ? templates.getTemplate(body.id) : null;
      const content = typeof body.content === 'string' ? body.content : (saved?.content || '');
      const kind = body.kind || saved?.kind || 'dna';
      const compactKind = kind === 'compact';
      const mode = compactKind ? 'first_last_frame' : 'm2v';
      const promptMax = compactKind ? 2000 : 15000;
      const built = cloneEngine.buildClonePrompt({
        analysis: demoAnalysis(), brief: body.brief || DEMO_BRIEF, ratio: '9:16', duration: 8,
        model: compactKind ? 'seedance_pro_fast' : 'seedance_2.6',
        mode, promptMax, useDepth: true, template: content
      });
      const c = cloneEngine.compactPrompt(built.prompt, promptMax);
      return send(res, 200, { ok: true, prompt: c.prompt, chars: c.prompt.length, limit: promptMax, kind, compacted: c.compacted });
    }

    // 兼容旧接口：读写「当前使用」的那套模板
    if (p === '/api/template' && req.method === 'GET') {
      const a = templates.activeTemplate();
      return send(res, 200, {
        ok: true,
        template: a?.content || '',
        activeId: a?.id || null,
        sample: fs.existsSync(SAMPLE_FILE) ? fs.readFileSync(SAMPLE_FILE, 'utf8') : ''
      });
    }

    if (p === '/api/template' && req.method === 'PUT') {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      if (typeof body.template !== 'string') return send(res, 400, { ok: false, error: '缺少 template' });
      const a = templates.activeTemplate();
      if (a) templates.saveTemplate({ id: a.id, content: body.template });
      return send(res, 200, { ok: true });
    }

    if (p === '/api/ui/state' && req.method === 'GET') {
      const st = loadJson(path.join(DATA, 'ui-state.json'), {});
      return send(res, 200, { ok: true, view: st.view || '' });
    }

    if (p === '/api/ui/state' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const view = String(body.view || '');
      if (['clone', 'story', 'history', 'usage', 'template', 'account'].includes(view)) {
        saveJson(path.join(DATA, 'ui-state.json'), { view, at: new Date().toISOString() });
      }
      return send(res, 200, { ok: true });
    }

    if (p === '/api/config' && req.method === 'GET') {
      const cfg = loadJson(CONFIG_FILE, {});
      if (cfg.featureClone?.vision) {
        const { apiKey, ...rest } = cfg.featureClone.vision;
        cfg.featureClone.vision = { ...rest, hasKey: !!apiKey };
      }
      if (cfg.featureClone?.promptAI) {
        const { apiKey, ...rest } = cfg.featureClone.promptAI;
        cfg.featureClone.promptAI = { ...rest, hasKey: !!apiKey };
      }
      return send(res, 200, { ok: true, config: cfg });
    }

    // 豆包（火山方舟 Ark）视觉配置：读取（隐藏 Key）/ 保存 / 测试连接
    if (p === '/api/vision' && req.method === 'GET') {
      const cfg = loadJson(CONFIG_FILE, {});
      const v = cfg.featureClone?.vision || {};
      return send(res, 200, {
        ok: true,
        ready: vision.visionReady(v),
        config: { enabled: !!v.enabled, baseUrl: v.baseUrl || vision.DEFAULT_BASE, model: v.model || '', hasKey: !!v.apiKey }
      });
    }

    if (p === '/api/vision' && req.method === 'PUT') {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const cfg = loadJson(CONFIG_FILE, {});
      cfg.featureClone = cfg.featureClone || {};
      const old = cfg.featureClone.vision || {};
      const next = { ...old };
      if (typeof body.enabled === 'boolean') next.enabled = body.enabled;
      if (typeof body.baseUrl === 'string' && body.baseUrl.trim()) next.baseUrl = body.baseUrl.trim();
      if (typeof body.model === 'string') next.model = body.model.trim();
      if (typeof body.apiKey === 'string' && body.apiKey.trim()) next.apiKey = body.apiKey.trim();
      if (body.clearKey) next.apiKey = '';
      cfg.featureClone.vision = next;
      saveJson(CONFIG_FILE, cfg);
      return send(res, 200, { ok: true, ready: vision.visionReady(next), config: { enabled: !!next.enabled, baseUrl: next.baseUrl || vision.DEFAULT_BASE, model: next.model || '', hasKey: !!next.apiKey } });
    }

    if (p === '/api/vision/test' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const cfg = loadJson(CONFIG_FILE, {});
      const saved = cfg.featureClone?.vision || {};
      const v = {
        enabled: true,
        baseUrl: (body.baseUrl || saved.baseUrl || vision.DEFAULT_BASE).trim(),
        apiKey: (body.apiKey || saved.apiKey || '').trim(),
        model: (body.model || saved.model || '').trim()
      };
      if (!v.apiKey || !v.model) return send(res, 200, { ok: false, error: '请先填写 API Key 与模型名' });
      const testImg = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKElEQVR4nO3NsQ0AAAzCMP5/un0CNkuZ41wybXsHAAAAAAAAAAAAxR4yw/wuPL6QkAAAAABJRU5ErkJggg==';
      const r = await vision.chat(v, {
        messages: [{ role: 'user', content: [
          { type: 'text', text: '这张纯色图片是什么颜色？只回答颜色名称，不要解释。' },
          { type: 'image_url', image_url: { url: testImg } }
        ] }],
        maxTokens: 32, temperature: 0, timeoutMs: 30000
      });
      const reply = r.ok ? String(r.content || '').trim().slice(0, 60) : null;
      const errMsg = r.ok ? null : ((r.error || '调用失败') + '（若提示不支持图片输入，说明该模型/接入点不是视觉模型，请换 doubao-seed-1-6-vision 等视觉模型）');
      return send(res, 200, { ok: r.ok, reply, model: v.model, error: errMsg });
    }

    // RunningHub LLM（AI 思考写提示词）配置：读取（隐藏 Key）/ 保存 / 测试 / 拉取模型
    if (p === '/api/prompt-ai' && req.method === 'GET') {
      const cfg = loadJson(CONFIG_FILE, {});
      const a = cfg.featureClone?.promptAI || {};
      return send(res, 200, {
        ok: true,
        ready: promptAi.promptAiReady(a),
        config: {
          enabled: a.enabled !== false,
          baseUrl: a.baseUrl || promptAi.DEFAULT_BASE,
          model: a.model || promptAi.DEFAULT_MODEL,
          hasKey: !!a.apiKey,
          maxTokens: a.maxTokens || 8000,
          timeoutMs: a.timeoutMs || 240000
        }
      });
    }

    if (p === '/api/prompt-ai' && req.method === 'PUT') {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const cfg = loadJson(CONFIG_FILE, {});
      cfg.featureClone = cfg.featureClone || {};
      const old = cfg.featureClone.promptAI || {};
      const next = { ...old };
      if (typeof body.enabled === 'boolean') next.enabled = body.enabled;
      if (typeof body.baseUrl === 'string' && body.baseUrl.trim()) next.baseUrl = body.baseUrl.trim();
      if (typeof body.model === 'string' && body.model.trim()) next.model = body.model.trim();
      if (typeof body.apiKey === 'string' && body.apiKey.trim()) next.apiKey = body.apiKey.trim();
      if (body.clearKey) next.apiKey = '';
      if (Number.isFinite(Number(body.maxTokens)) && Number(body.maxTokens) > 0) next.maxTokens = Number(body.maxTokens);
      if (Number.isFinite(Number(body.timeoutMs)) && Number(body.timeoutMs) > 0) next.timeoutMs = Number(body.timeoutMs);
      cfg.featureClone.promptAI = next;
      saveJson(CONFIG_FILE, cfg);
      return send(res, 200, {
        ok: true,
        ready: promptAi.promptAiReady(next),
        config: {
          enabled: next.enabled !== false,
          baseUrl: next.baseUrl || promptAi.DEFAULT_BASE,
          model: next.model || promptAi.DEFAULT_MODEL,
          hasKey: !!next.apiKey,
          maxTokens: next.maxTokens || 8000,
          timeoutMs: next.timeoutMs || 240000
        }
      });
    }

    if (p === '/api/prompt-ai/test' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const cfg = loadJson(CONFIG_FILE, {});
      const saved = cfg.featureClone?.promptAI || {};
      const a = {
        enabled: true,
        baseUrl: (body.baseUrl || saved.baseUrl || promptAi.DEFAULT_BASE).trim(),
        apiKey: (body.apiKey || saved.apiKey || '').trim(),
        model: (body.model || saved.model || promptAi.DEFAULT_MODEL).trim(),
        timeoutMs: 90000
      };
      if (!a.apiKey || !a.model) return send(res, 200, { ok: false, error: '请先填写 RunningHub API Key 与模型名' });
      const r = await promptAi.chat(a, {
        messages: [{ role: 'user', content: '请只回复两个字符：OK' }],
        maxTokens: 1024, temperature: 0, timeoutMs: 90000
      });
      if (!r.ok) {
        return send(res, 200, { ok: false, error: (r.error || '调用失败') + '（RunningHub LLM/模型 API 需要「企业级-共享」API Key，且国内站与海外站 Key 不互通）', model: a.model });
      }
      return send(res, 200, { ok: true, reply: String(r.content || '').trim().slice(0, 80), model: r.model || a.model, usage: r.usage || null });
    }

    if (p === '/api/prompt-ai/models' && req.method === 'GET') {
      const cfg = loadJson(CONFIG_FILE, {});
      const saved = cfg.featureClone?.promptAI || {};
      const u = new URL(req.url, 'http://local');
      const a = {
        baseUrl: (u.searchParams.get('baseUrl') || saved.baseUrl || promptAi.DEFAULT_BASE).trim(),
        apiKey: (u.searchParams.get('apiKey') || saved.apiKey || '').trim()
      };
      const r = await promptAi.listModels(a);
      if (r.ok && Array.isArray(r.models) && r.models.length) {
        promptAiModelsCache.baseUrl = a.baseUrl;
        promptAiModelsCache.models = r.models.slice();
        promptAiModelsCache.at = Date.now();
      }
      const useCache = !r.ok && promptAiModelsCache.models.length && promptAiModelsCache.baseUrl === a.baseUrl && (Date.now() - promptAiModelsCache.at < 24 * 3600 * 1000);
      return send(res, 200, {
        ok: !!r.ok || !!useCache,
        models: r.ok ? (r.models || promptAi.FALLBACK_MODELS) : (useCache ? promptAiModelsCache.models : promptAi.FALLBACK_MODELS),
        cached: !!useCache,
        error: r.ok || useCache ? null : (r.error || null)
      });
    }

    if (p === '/api/config' && req.method === 'PUT') {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const cfg = loadJson(CONFIG_FILE, {});
      if (body.defaults && typeof body.defaults === 'object') cfg.defaults = { ...(cfg.defaults || {}), ...body.defaults };
      if (body.featureClone && typeof body.featureClone === 'object') {
        const prevVision = cfg.featureClone?.vision || {};
        const prevAi = cfg.featureClone?.promptAI || {};
        const incoming = body.featureClone.vision;
        const incomingAi = body.featureClone.promptAI;
        cfg.featureClone = { ...(cfg.featureClone || {}), ...body.featureClone };
        if (incoming && typeof incoming === 'object') {
          const merged = { ...prevVision, ...incoming };
          if (!incoming.apiKey || !String(incoming.apiKey).trim()) merged.apiKey = prevVision.apiKey || '';
          delete merged.hasKey;
          cfg.featureClone.vision = merged;
        }
        if (incomingAi && typeof incomingAi === 'object') {
          delete incomingAi.hasKey;
          const mergedAi = { ...prevAi, ...incomingAi };
          if (!incomingAi.apiKey || !String(incomingAi.apiKey).trim()) mergedAi.apiKey = prevAi.apiKey || '';
          cfg.featureClone.promptAI = mergedAi;
        }
      }
      saveJson(CONFIG_FILE, cfg);
      return send(res, 200, { ok: true, config: cfg });
    }

    // 爆款视频复刻：分析参考图片类型 + 探测参考视频 + 自动时长 + 模型张数上限
    // 剧本还原（RunningHub drama-script）：配置读取/保存
    if (p === '/api/drama/config' && req.method === 'GET') {
      const cfg = loadJson(CONFIG_FILE, {});
      const ds = cfg.featureClone?.dramaScript || {};
      return send(res, 200, {
        ok: true, ready: drama.dramaReady(cfg),
        config: {
          apiKeyMasked: drama.maskKey(drama.rhKey(cfg)),
          outputLanguage: ds.outputLanguage || 'zh-CN',
          scriptFormatInstructions: ds.scriptFormatInstructions || '',
          reusePromptAiKey: !ds.apiKey && !!cfg.featureClone?.promptAI?.apiKey
        }
      });
    }
    if (p === '/api/drama/config' && req.method === 'PUT') {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const cfg = loadJson(CONFIG_FILE, {});
      if (!cfg.featureClone) cfg.featureClone = {};
      const old = cfg.featureClone.dramaScript || {};
      const next = {
        apiKey: (body.apiKey !== undefined ? String(body.apiKey).trim() : old.apiKey) || '',
        outputLanguage: (body.outputLanguage || old.outputLanguage || 'zh-CN').trim() || 'zh-CN',
        scriptFormatInstructions: body.scriptFormatInstructions !== undefined ? String(body.scriptFormatInstructions) : (old.scriptFormatInstructions || '')
      };
      cfg.featureClone.dramaScript = next;
      saveJson(CONFIG_FILE, cfg);
      return send(res, 200, { ok: true, ready: drama.dramaReady(cfg), config: { apiKeyMasked: drama.maskKey(drama.rhKey(cfg)), outputLanguage: next.outputLanguage } });
    }

    // 剧本还原：上传本地视频到 RunningHub 并提交还原任务（返回 taskId，前端轮询）
    if (p === '/api/drama/restore' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const cfg = loadJson(CONFIG_FILE, {});
      const key = drama.rhKey(cfg);
      if (!key) return send(res, 200, { ok: false, error: '未配置 RunningHub API Key。请先在「AI 写提示词」里保存 Key，或在剧本还原配置里单独填写。' });
      const videoRef = body.video || null;
      const file = videoRef ? localFileFromUrl(videoRef.url || videoRef.localUrl) : null;
      if (!file || !fs.existsSync(file)) return send(res, 200, { ok: false, error: '本地没有找到参考视频文件，请重新上传后再还原剧本。' });
      try {
        const up = await drama.rhUploadFile(key, file);
        const ds = cfg.featureClone?.dramaScript || {};
        const sub = await drama.submitDrama(key, {
          videoUrls: [up.downloadUrl],
          outputLanguage: body.outputLanguage || ds.outputLanguage || 'zh-CN',
          scriptFormatInstructions: body.scriptFormatInstructions || ds.scriptFormatInstructions || undefined
        });
        return send(res, 200, { ok: true, taskId: sub.taskId, status: sub.status, fileName: up.fileName, uploadSize: up.size });
      } catch (e) {
        return send(res, 200, { ok: false, error: friendlyErrorText(e.message || String(e)) });
      }
    }

    // AI 写剧本：按大致需求调 RH LLM 生成平台标准 Markdown 剧本（无对标视频也能出稿）
    if (p === '/api/drama/ai-script' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const cfg = loadJson(CONFIG_FILE, {});
      const key = drama.rhKey(cfg);
      if (!key) return send(res, 200, { ok: false, error: '未配置 RunningHub API Key。请先在「AI 写提示词」里保存 Key。' });
      try {
        const r = await drama.aiScript(key, {
          requirement: body.requirement,
          theme: body.theme,
          productName: body.productName,
          duration: body.duration,
          ratio: body.ratio,
          characters: body.characters,
          protagonist: body.protagonist,
          style: body.style,
          currentScript: body.currentScript,
          model: body.model
        });
        return send(res, 200, { ok: true, text: r.text, model: r.model, usage: r.usage });
      } catch (e) {
        return send(res, 200, { ok: false, error: friendlyErrorText(e.message || String(e)) });
      }
    }

    // 剧本还原：轮询任务状态/结果
    if (p === '/api/drama/restore' && req.method === 'GET') {
      const q = new URL(req.url, 'http://x').searchParams;
      const taskId = String(q.get('taskId') || '').trim();
      if (!taskId) return send(res, 200, { ok: false, error: '缺少 taskId' });
      const cfg = loadJson(CONFIG_FILE, {});
      const key = drama.rhKey(cfg);
      if (!key) return send(res, 200, { ok: false, error: '未配置 RunningHub API Key' });
      try {
        const st = await drama.queryDrama(key, taskId);
        return send(res, 200, { ok: true, ...st });
      } catch (e) {
        return send(res, 200, { ok: false, taskId, error: friendlyErrorText(e.message || String(e)) });
      }
    }

    if (p === '/api/clone/analyze' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const cfg = loadJson(CONFIG_FILE, {});
      const fc = cfg.featureClone || {};
      const models = await getVideoModels();
      const modelId = body.model || fc.defaultModel || fc.model || 'seedance_2.0_mini';
      const spec = models.find(m => m.model === modelId) || models.find(m => m.model === 'seedance_2.6') || models[0];
      const mode = body.mode || (spec?.m2v && spec.m2v.videoRefMax > 0 ? 'm2v' : 'first_last_frame');
      const isSwapMode = mode === 'object_swap' || mode === 'motion_transfer' || mode === 'creative_recast';
      const ms = isSwapMode ? spec?.recreate : mode === 'first_last_frame' ? spec?.flf : spec?.m2v;
      if (!vision.visionReady(fc.vision)) {
        return send(res, 200, {
          ok: false, visionMissing: true,
          error: '未配置豆包视觉（缺少 API Key 或视觉模型）。本地像素粗判会把白底当衣服主色、把上身图误判成平铺图，已停用；请先填写并保存豆包视觉配置。'
        });
      }

      const images = (body.images || []).map(x => ({
        file: localFileFromUrl(x.url || x.localUrl),
        url: x.url || x.localUrl,
        name: x.name || x.fileName || path.basename(String(x.url || 'image'))
      }));
      const videoRef = body.video || null;
      const video = videoRef ? {
        file: localFileFromUrl(videoRef.url || videoRef.localUrl),
        url: videoRef.url || videoRef.localUrl,
        name: videoRef.name || videoRef.fileName || path.basename(String(videoRef.url || 'video'))
      } : null;
      // 剧本还原模式：分镜语言来自 RunningHub 剧本（或前端传回的已还原剧本），豆包只看素材图，不再抽帧分析参考视频
      const scriptText = String(body.scriptText || '').trim();
      const usingScript = scriptText.length > 40;

      const a = await cloneEngine.analyzeAssets({ images, video: usingScript ? null : video, vision: null });
      if (!a.ok) return send(res, 200, { ok: false, error: a.error });
      const analysis = a.data;
      const refSeconds = analysis.video?.duration || Number(body.videoDuration) || null;

      // 豆包视觉理解：看图 + 看参考视频抽帧（剧本模式只看图）。失败即返回错误，绝不用本地粗判冒充 AI 结果去写提示词
      let visionInfo = { used: false, ready: true };
      try {
        const validImages = images.filter(x => x.file && fs.existsSync(x.file));
        let frames = [];
        if (!usingScript && video?.file && fs.existsSync(video.file)) {
          const outDir = path.join(FRAMES_DIR, crypto.randomBytes(4).toString('hex'));
          const fr = await runPy(path.join(ROOT, 'extract_frames.py'), [video.file, outDir, String(body.frameCount || 8), '640'], 60000);
          frames = fr.ok ? (fr.data.frames || []) : [];
        }
        const vres = await vision.describeAssets({
          images: validImages, frames,
          brief: body.brief || '', videoDuration: usingScript ? null : refSeconds, vision: fc.vision
        });
        if (!vres.ok) {
          return send(res, 200, { ok: false, visionError: vres.error || '豆包分析失败', error: '豆包视觉看图失败：' + (vres.error || '未知错误') + '。已停止生成提示词，请检查模型是否为视觉模型、Key 额度与网络后重试。' });
        }
        vision.mergeAnalysis(analysis, vres.data, vres);
        if (usingScript) {
          const sv = cloneEngine.analysisFromScript(scriptText, refSeconds || Number(body.duration) || null);
          if (sv) {
            analysis.video = sv;
            analysis.scriptSource = sv.scriptSource;
          }
        }
        visionInfo = { used: true, model: vres.model, imageCount: vres.imageCount, frameCount: vres.frameCount, missingIndices: vres.missingIndices || [], usage: vres.usage || null };
      } catch (e) {
        return send(res, 200, { ok: false, visionError: e.message || String(e), error: '豆包视觉异常：' + (e.message || String(e)) + '。未生成提示词。' });
      }

      const dur = isSwapMode
        ? { duration: refSeconds || 0, reason: '跟随原片时长' }
        : cloneEngine.autoDuration(spec, refSeconds, cfg.defaults?.duration || 10, mode);
      const passVideo = body.passVideo !== undefined ? !!body.passVideo : (!isSwapMode && mode === 'm2v' && !!(spec?.m2v?.videoRefMax > 0));
      const imageLimit = cloneEngine.imageRefLimit(spec, passVideo, mode);
      const used = images.length;
      return send(res, 200, {
        ok: true,
        analysis,
        vision: visionInfo,
        visionError: null,
        mode,
        model: spec?.model || modelId,
        duration: dur.duration,
        durationReason: dur.reason,
        imageLimit,
        imageCount: used,
        overflow: Math.max(0, used - imageLimit),
        promptMax: ms?.promptMax || 15000,
        ratioOptions: ms?.ratio || [],
        resolutionOptions: ms?.resolution || []
      });
    }

    // 爆款视频复刻：结合图片类型分析结果与要求概述生成结构化提示词
    if (p === '/api/clone/prompt' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const cfg = loadJson(CONFIG_FILE, {});
      const fc = cfg.featureClone || {};
      const modelId = body.model || fc.defaultModel || 'seedance_2.0_mini';
      const models = await getVideoModels();
      const spec = models.find(m => m.model === modelId) || models[0];
      const mode = body.mode || 'm2v';
      if (!body.analysis || body.analysis?.visionMeta?.provider !== 'doubao') {
        return send(res, 200, { ok: false, error: '提示词必须基于豆包视觉的真实看图结果生成。当前分析数据不含豆包视觉标识，请先在「豆包视觉」配置 API Key 并完成素材分析。' });
      }
      const isSwapMode = mode === 'object_swap' || mode === 'motion_transfer' || mode === 'creative_recast';
      const ms = isSwapMode ? spec?.recreate : mode === 'first_last_frame' ? spec?.flf : spec?.m2v;
      const promptMax = ms?.promptMax || (isSwapMode ? 2000 : 15000);
      // 模板选择：显式 templateId > 显式 template 文本 > 物体替换专用模板 > 当前默认模板
      let tplText = undefined;
      let tplUsed = null;
      if (body.templateId) {
        const t = templates.getTemplate(body.templateId);
        if (t) { tplText = t.content; tplUsed = { id: t.id, name: t.name, kind: t.kind || 'dna' }; }
      }
      if (tplText === undefined && body.template != null) tplText = body.template;
      if (tplText === undefined) {
        const store = templates.listTemplates();
        const pick = isSwapMode
          ? (store.items.find(x => x.id === 'object-swap-official') || store.items.find(x => x.id === store.activeId) || store.items[0])
          : (store.items.find(x => x.id === store.activeId) || store.items[0]);
        if (pick) { tplText = pick.content; tplUsed = { id: pick.id, name: pick.name, kind: pick.kind || 'dna' }; }
      }
      const allowedRes = (ms?.resolution || []).map(x => String(x).toLowerCase());
      const resIn = String(body.resolution || '').toLowerCase();
      const resolution = (resIn && (!allowedRes.length || allowedRes.includes(resIn)))
        ? resIn
        : (allowedRes.find(r => r === '720p') || allowedRes[0] || '720p');
      const built = cloneEngine.buildClonePrompt({
        analysis: body.analysis,
        brief: body.brief,
        ratio: body.ratio,
        duration: body.duration,
        model: modelId,
        modelName: spec?.displayName || modelId,
        resolution,
        mode,
        promptMax,
        useDepth: !body.imageOnly && !!body.useDepth,
        imageOnly: !!body.imageOnly,
        template: tplText
      });
      // AI 思考改写：配置了 RunningHub LLM 时，交给 Gemini 等模型在草稿基础上深化成最终提示词；失败自动回退本地模板结果
      let promptOut = built.prompt;
      const aiCfg = cfg.featureClone?.promptAI || {};
      const aiInfo = { enabled: promptAi.promptAiReady(aiCfg), used: false, model: aiCfg.model || null, error: null, usage: null };
      if (aiInfo.enabled) {
        try {
          const ai = await promptAi.writePrompt({
            cfg: aiCfg,
            draft: built.prompt,
            analysis: body.analysis,
            template: tplText || '',
            params: {
              ratio: body.ratio || '9:16',
              resolution,
              duration: body.duration || 10,
              model: modelId,
              modelName: spec?.displayName || modelId,
              brief: body.brief || '',
              promptMax,
              mode,
              useDepth: !body.imageOnly && !!body.useDepth
            }
          });
          if (ai.ok && ai.prompt) {
            promptOut = ai.prompt;
            aiInfo.used = true;
            aiInfo.model = ai.model || aiCfg.model;
            aiInfo.usage = ai.usage || null;
          } else {
            aiInfo.error = ai.error || 'AI 改写失败';
          }
        } catch (e) {
          aiInfo.error = e.message || String(e);
        }
      }
      const c = cloneEngine.compactPrompt(promptOut, promptMax);
      return send(res, 200, {
        ...built,
        ok: true,
        prompt: c.prompt,
        compacted: c.compacted,
        promptMax,
        template: tplUsed,
        ai: aiInfo
      });
    }

    // 爆款视频复刻：提取深度/白膜视频（灰度深度视频，作为动作与运镜参考，弱化原人物与服装影响）
    if (p === '/api/clone/depth' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const projectId = body.projectId || (await ensureCanvas(null)).projectId;
      const nodeId = body.nodeId;
      if (!nodeId) return send(res, 400, { ok: false, error: '缺少参考视频节点' });
      const resolution = body.resolution === '720p' ? '720p' : '480p';
      const submitId = body.submitId || crypto.randomUUID();
      const creditCeiling = body.creditCeiling != null && body.creditCeiling !== '' ? Number(body.creditCeiling) : null;
      const args = ['node', 'depth-capture', 'video', '--project-id', projectId, '--node-id', nodeId,
        '--resolution', resolution, '--submit-id', submitId, '--wait', '--timeout', '3m', '--interval', '2s',
        '--non-interactive', '--format', 'json'];
      if (creditCeiling != null) args.push('--credit-ceiling', String(creditCeiling));
      const r = await runCliStable(args);
      const data = r.json?.data || {};
      const item = (data.items && data.items[0]) || {};
      const quote = extractQuote(r);
      const sid = item.submitId || data.submitId || quote.submitId || submitId;

      if (isApprovalNeeded(r) || (r.json?.ok === false && /credit/i.test(JSON.stringify(r.json?.error || {})))) {
        return send(res, 200, { ok: false, needsApproval: true, quote, submitId: sid, job: { submitId: sid, status: 'needs_approval' } });
      }
      if (r.json?.ok === false) {
        return send(res, 200, { ok: false, error: cleanErr(r), reason: r.json?.error?.reason || null });
      }
      // --wait 已等到终态：解析新生成的深度节点与成片
      let resourceIds = item.resourceIds || data.resourceIds || (data.resources || []).map(x => x.resourceId).filter(Boolean) || [];
      if (!Array.isArray(resourceIds)) resourceIds = [];
      const gs = String(item.generationState || item.state || data.state || '').toLowerCase();
      const failed = gs === 'failed' || gs === 'canceled' || gs === 'cancelled';
      const depthNodeId = item.nodeId || null;
      let outputFile = null;
      if (!failed && resourceIds.length > 0) {
        const outName = `depth_${sid.slice(0, 8)}_${Date.now()}.mp4`;
        const outPath = path.join(OUTPUTS, outName);
        const dl = await runCli(['resource', 'download', resourceIds[0], '--project-id', projectId, '--output', outPath, '--non-interactive', '--format', 'json']);
        if (fs.existsSync(outPath) && fs.statSync(outPath).size > 0) outputFile = '/outputs/' + outName;
        else if (dl.json?.ok === false) { /* 下载失败不影响节点生成 */ }
      }
      const credits = Number(data.totalMaxCredits ?? item.authorizedCredits ?? 0) || 0;
      // 深度捕捉是生成前的中间步骤，不写入任务历史（用户要求历史里只留正式生成任务）
      const job = {
        id: sid, createdAt: new Date().toISOString(), projectId, feature: 'depth', mode: 'depth', model: 'depth-capture',
        ratio: null, duration: null, resolution, prompt: '', refs: [], sourceNodeId: nodeId, depthNodeId,
        credits: credits || 0, creditsEstimated: false, creditCeiling: null, account: body.accountName || null,
        submitId: sid, status: failed ? 'failed' : 'done', outputFile, error: failed ? (item.error || data.error || '深度提取失败') : null
      };
      if (failed) return send(res, 200, { ok: false, error: job.error, submitId: sid, depthNodeId, job });
      return send(res, 200, { ok: true, submitId: sid, depthNodeId, outputFile, credits, job });
    }

    if (p === '/api/assets' && req.method === 'POST') {
      const buf = await readBody(req);
      const parts = parseMultipart(buf, req.headers['content-type']);
      const filePart = parts.find(x => x.filename);
      const field = parts.find(x => x.name === 'type')?.data?.toString('utf8') || '';
      const projectId = parts.find(x => x.name === 'projectId')?.data?.toString('utf8') || '';
      if (!filePart) return send(res, 400, { ok: false, error: '未收到文件' });
      const ext = path.extname(filePart.filename || '').toLowerCase();
      const type = field || (['.mp4', '.mov', '.webm'].includes(ext) ? 'video' : 'image');
      const safeName = `${Date.now()}_${crypto.randomBytes(4).toString('hex')}${ext}`;
      const localPath = path.join(UPLOADS, safeName);
      fs.writeFileSync(localPath, filePart.data);
      const canvas = await ensureCanvas(projectId || null);
      const args = ['resource', 'upload', '--project-id', canvas.projectId, '--file', localPath, '--type', type, '--as-node', '--non-interactive', '--format', 'json'];
      const r = await runCliStable(args);
      if (!r.json || r.json.ok !== true || !(r.json.data && r.json.data.nodeId)) return send(res, 400, { ok: false, error: cleanErr(r) || r.error || '素材上传未返回节点 ID' });
      const d = r.json?.data || {};
      return send(res, 200, {
        ok: true,
        projectId: canvas.projectId,
        localUrl: '/uploads/' + safeName,
        fileName: filePart.filename,
        mediaType: type,
        nodeId: d.nodeId,
        resourceId: d.resourceId,
        raw: d
      });
    }

    if (p === '/api/generate' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const canvas = await ensureCanvas(body.projectId || null);
      const projectId = canvas.projectId;
      const mode = body.mode || 'm2v';
      const model = body.model;
      const feature = body.feature || 'standard';
      const resolution = body.resolution || '';
      const ratio = body.ratio || '';
      const creditCeiling = body.creditCeiling != null && body.creditCeiling !== '' ? Number(body.creditCeiling) : null;
      const submitId = body.submitId || crypto.randomUUID();

      const models = await getVideoModels();
      const spec = models.find(m => m.model === model) || null;
      const isSwapMode = mode === 'object_swap' || mode === 'motion_transfer' || mode === 'creative_recast';
      const ms = isSwapMode ? spec?.recreate : mode === 'first_last_frame' ? spec?.flf : mode === 'm2v' ? spec?.m2v : null;
      let duration = body.duration ? Number(body.duration) : null;
      let durationReason = null;
      if (mode === 'm2v' || mode === 'first_last_frame') {
        if (body.durationManual && duration) {
          if (ms?.duration) duration = cloneEngine.clampDuration(ms.duration, duration);
          durationReason = `手动设置 ${duration} 秒`;
        } else if (body.autoDuration || body.videoDuration) {
          const auto = cloneEngine.autoDuration(spec, body.videoDuration, duration, mode);
          duration = auto.duration;
          durationReason = auto.reason;
        } else if (duration && ms?.duration) {
          const ds = ms.duration;
          duration = Math.min(ds.max, Math.max(ds.min, duration));
        }
      }

      // 按模型容量自动控制参考图片张数，超出则截断并告知
      let imageRefs = (Array.isArray(body.imageRefs) ? body.imageRefs : []).map(normRef).filter(Boolean);
      const videoRef = normRef(body.videoRef);
      const imageLimit = cloneEngine.imageRefLimit(spec, !!videoRef, mode);
      let truncatedImages = 0;
      if (imageRefs.length || videoRef) {
        truncatedImages = Math.max(0, imageRefs.length - imageLimit);
        imageRefs = imageRefs.slice(0, imageLimit);
      }
      // 物体替换/原片复刻：原视频通过 --node-id 传入，--ref 只放参考图片
      const refs = imageRefs.length || (videoRef && !isSwapMode)
        ? (mode === 'first_last_frame' || isSwapMode ? imageRefs : [...imageRefs, ...(videoRef ? [videoRef] : [])])
        : (body.refs || []).filter(Boolean);

      let prompt = String(body.prompt || '');
      const promptMax = ms ? (ms.promptMax || 15000) : (spec?.recreate?.promptMax || 2000);
      const compacted = cloneEngine.compactPrompt(prompt, promptMax);
      prompt = compacted.prompt;

      const effectiveSourceNodeId = body.sourceNodeId || (videoRef ? videoRef.replace(/^node:/, '') : null);
      let args;
      if (mode === 'm2v' || mode === 'first_last_frame') {
        args = ['node', 'create', 'video', '--project-id', projectId, '--mode', mode, '--model', model,
          '--submit-id', submitId, '--non-interactive', '--format', 'json'];
        if (prompt) args.push('--prompt', prompt);
        if (ratio) args.push('--ratio', ratio);
        if (resolution) args.push('--resolution', resolution);
        if (duration) args.push('--duration', String(duration));
        for (const ref of refs) args.push('--ref', ref);
        if (creditCeiling != null) args.push('--credit-ceiling', String(creditCeiling));
        args.push('--run');
      } else {
        // recreate: object_swap | motion_transfer | creative_recast
        const sourceNodeId = effectiveSourceNodeId;
        if (!sourceNodeId) return send(res, 400, { ok: false, error: '缺少参考视频节点 sourceNodeId' });
        const ins = await inspectRecreate(projectId, sourceNodeId, model, spec, body.videoDuration);
        if (!ins.ok) {
          return send(res, 400, { ok: false, preflightBlocked: true, preflight: ins.preflight, error: ins.error });
        }
        args = ['node', 'recreate', 'video', '--project-id', projectId, '--node-id', sourceNodeId,
          '--model', model, '--sub-mode', mode, '--submit-id', submitId, '--non-interactive', '--format', 'json'];
        if (prompt) args.push('--prompt', prompt);
        if (resolution) args.push('--resolution', resolution);
        for (const ref of refs) args.push('--ref', ref);
        if (creditCeiling != null) args.push('--credit-ceiling', String(creditCeiling));
      }

      const r = await runCliStable(args, 180000);
      if (r.code === 124) return send(res, 200, { ok: false, error: '生成请求超时（3 分钟），请检查网络或即梦 CLI 状态后重试', job: null });
      const quote = extractQuote(r);
      const approvalNeeded = isApprovalNeeded(r);
      const sid = extractSubmission(r) || submitId;
      const creditsEstimate = extractCreditsFromData(r.json?.data)
        ?? (quote?.credits != null && Number(quote.credits) >= 0 ? Number(quote.credits) : (creditCeiling != null ? creditCeiling : null));
      // 深度捕捉是本次生成的前置步骤，其积分要并入同一条任务的消耗，避免账目对不上
      const depthCredits = Number(body.depthCredits) > 0 ? Number(body.depthCredits) : 0;
      const totalCredits = creditsEstimate != null ? Number(creditsEstimate) + depthCredits : (depthCredits || null);

      const job = {
        id: sid,
        createdAt: new Date().toISOString(),
        projectId,
        feature,
        mode,
        model,
        ratio: mode === 'm2v' || mode === 'first_last_frame' ? ratio : null,
        duration: mode === 'm2v' || mode === 'first_last_frame' ? duration : null,
        durationReason,
        resolution,
        prompt,
        brief: body.brief || null,
        analysisSummary: body.analysisSummary || null,
        assets: body.assets || null,
        refs,
        imageLimit: imageLimit || null,
        truncatedImages,
        sourceNodeId: isSwapMode ? effectiveSourceNodeId : (body.sourceNodeId || null),
        depthNodeId: body.depthNodeId || null,
        depthCredits: depthCredits || null,
        submitId: sid,
        status: approvalNeeded ? 'needs_approval' : (r.json?.ok === false ? 'failed' : 'submitted'),
        quote: approvalNeeded ? quote : null,
        credits: totalCredits,
        creditsEstimated: creditsEstimate != null,
        creditCeiling: creditCeiling != null ? creditCeiling : (quote?.minimumCreditCeiling ?? null),
        account: body.accountName || null,
        error: r.json?.ok === false ? friendlyErrorText(cleanErr(r)) : null
      };
      const jobs = getJobs();
      jobs.unshift(job);
      setJobs(jobs.slice(0, 100));
      return send(res, 200, { ok: !approvalNeeded && r.json?.ok !== false, needsApproval: approvalNeeded, quote, job, truncatedImages, compactedPrompt: compacted.compacted, raw: r.json?.data || null, error: job.error });
    }

    if (p === '/api/jobs' && req.method === 'GET') {
      // 深度捕捉是生成前的中间步骤，不出现在任务历史里
      return send(res, 200, { ok: true, jobs: getJobs().filter(j => j.feature !== 'depth') });
    }

    // 从历史任务的画布节点恢复当时使用的参考视频与参考图片（本地缓存优先，缺失则从即梦云端下载）
    if (p === '/api/jobs/assets' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const job = getJobs().find(j => j.id === body.id || j.submitId === body.id);
      if (!job) return send(res, 404, { ok: false, error: '未找到任务' });
      const refs = (job.refs || []).map(x => String(x).replace(/^node:/, '')).filter(Boolean);
      const projectId = job.projectId || null;
      if (!refs.length || !projectId) return send(res, 200, { ok: true, video: null, images: [], projectId });
      const showNodes = async (ids) => {
        if (!ids.length) return [];
        const a = ['node', 'show', '--project-id', projectId, '--format', 'json', '--non-interactive'];
        for (const id of ids) a.push('--node-id', id);
        const rr = await runCli(a, 20000);
        return (rr.json?.data?.nodes || []).filter(x => x.result === 'FOUND' && x.node).map(x => x.node);
      };
      let nodes = await showNodes(refs);
      // 部分模式（如首帧图生视频）提交时只用图片节点，但当时也上传了参考视频：
      // 从画布节点中按同批上传的时间戳补齐视频/图片，保证完整还原当时上传的素材
      const hasVideo = nodes.some(n => n.type === 'video' || n.resources?.[0]?.type === 'video');
      const hasImage = nodes.some(n => n.type === 'image' || n.resources?.[0]?.type === 'image');
      if (!hasVideo || !hasImage) {
        const ls = await runCli(['node', 'ls', '--project-id', projectId, '--format', 'json', '--non-interactive'], 20000);
        const uploaded = (ls.json?.data?.items || [])
          .filter(x => /^\d{13}_[a-f0-9]{8}\.[a-z0-9]+$/i.test(x.title || ''))
          .map(x => ({ nodeId: x.nodeId, ts: Number(String(x.title).slice(0, 13)) }));
        const refTs = nodes.map(n => Number(String(n.title || '').slice(0, 13))).filter(Boolean);
        const anchor = refTs.length ? Math.min(...refTs) : (job.createdAt ? Date.parse(job.createdAt) : 0);
        if (anchor) {
          const extra = uploaded.filter(x => Math.abs(x.ts - anchor) <= 30000 && !refs.includes(x.nodeId)).map(x => x.nodeId);
          if (extra.length) nodes = nodes.concat(await showNodes(extra));
        }
      }
      const assetNames = {};
      for (const a of (job.assets?.images || [])) if (a.nodeId) assetNames[a.nodeId] = a.fileName;
      if (job.assets?.video?.nodeId) assetNames[job.assets.video.nodeId] = job.assets.video.fileName;
      let video = null;
      const images = [];
      for (const n of nodes) {
        const res0 = (n.resources || [])[0] || {};
        const resourceId = n.currentResourceId || res0.resourceId || null;
        const title = n.title || res0.name || '';
        const type = n.type === 'video' || res0.type === 'video' || /\.(mp4|mov|webm)$/i.test(title) ? 'video' : 'image';
        const ext = path.extname(title) || (type === 'video' ? '.mp4' : '.jpg');
        const safeName = title && /^[A-Za-z0-9_.-]+$/.test(title) ? title : `${n.nodeId}${ext}`;
        let localPath = path.join(UPLOADS, safeName);
        if (!fs.existsSync(localPath) && resourceId) {
          const dl = await runCli(['resource', 'download', resourceId, '--project-id', projectId, '-o', localPath, '--format', 'json', '--non-interactive'], 60000);
          if (dl.json?.ok !== true || !fs.existsSync(localPath)) continue;
        }
        if (!fs.existsSync(localPath)) continue;
        const asset = {
          localUrl: '/uploads/' + safeName,
          fileName: assetNames[n.nodeId] || safeName,
          mediaType: type,
          nodeId: n.nodeId,
          resourceId
        };
        if (type === 'video') video = asset;
        else images.push(asset);
      }
      return send(res, 200, { ok: true, video, images, projectId });
    }

    if (p === '/api/jobs/delete' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const jobs = getJobs().filter(j => j.id !== body.id);
      setJobs(jobs);
      return send(res, 200, { ok: true });
    }

    if (p === '/api/jobs/status' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const sid = body.submitId;
      if (!sid) return send(res, 400, { ok: false, error: '缺少 submitId' });
      const jobs = getJobs();
      const job = jobs.find(j => j.submitId === sid || j.id === sid);
      const waitArgs = ['operation', 'wait', sid, '--timeout', '0', '--format', 'json'];
      if (job?.projectId) waitArgs.push('--project-id', job.projectId);
      const r = await runCliStable(waitArgs, 60000);
      const d = r.json?.data || {};
      let downloaded = job?.outputFile || null;
      let resourceIds = d.resourceIds || d.resources?.map(x => x.resourceId) || d.items?.map(x => x.resourceId).filter(Boolean) || (d.resourceId ? [d.resourceId] : []);
      if (!Array.isArray(resourceIds)) resourceIds = [];
      const st = String(d.state || d.status || '').toLowerCase();
      const succeeded = r.json?.ok === true && (st === 'succeeded' || st === 'success' || st === 'completed' || d.completed === true || resourceIds.length > 0 || d.outputs?.length > 0);
      const failed = st === 'failed' || st === 'error' || st === 'canceled' || st === 'cancelled';
      if (job && job.feature === 'depth' && !job.depthNodeId) {
        job.depthNodeId = d.items?.[0]?.nodeId || d.nodeId || d.outputs?.[0]?.nodeId || null;
      }
      if (succeeded && resourceIds.length > 0 && job?.projectId && !downloaded) {
        const outName = `${sid.slice(0, 8)}_${Date.now()}.mp4`;
        const outPath = path.join(OUTPUTS, outName);
        await runCli(['resource', 'download', resourceIds[0], '--project-id', job.projectId, '--output', outPath, '--format', 'json']);
        if (fs.existsSync(outPath) && fs.statSync(outPath).size > 0) downloaded = '/outputs/' + outName;
      }
      if (job) {
        job.status = succeeded ? 'done' : failed ? 'failed' : (job.status === 'needs_approval' ? 'needs_approval' : 'submitted');
        if (downloaded) job.outputFile = downloaded;
        if (failed) job.error = friendlyErrorText(d.error || d.errorMessage || '生成失败');
        const actualCredits = extractCreditsFromData(d);
        if (actualCredits != null) {
          job.credits = actualCredits;
          job.creditsEstimated = false;
        }
        job.updatedAt = new Date().toISOString();
        setJobs(jobs);
      }
      return send(res, 200, { ok: true, done: succeeded, failed, outputFile: downloaded, depthNodeId: job?.depthNodeId || null, data: d, job });
    }

    return send(res, 404, { ok: false, error: 'Unknown endpoint: ' + p });
  } catch (e) {
    return send(res, 500, { ok: false, error: e.message || String(e) });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`小吴视频工作台 v${APP_VERSION} 已启动: http://${HOST}:${PORT}`);
  // 启动即预热模型目录：CLI 在本机的首次调用最稳定，之后可能连续失败
  primeModelsCache().catch(() => {});
});
