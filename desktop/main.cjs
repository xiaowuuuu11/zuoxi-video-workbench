// 左西视频工作台 · Electron 桌面壳
// 职责：创建软件窗口 → 自动拉起本地服务(server.js)与即梦 CLI 常驻 runner(cli-runner.js)
//      → 启动页显示真实进度 → 就绪后加载工作台页面 → 关窗时回收自己拉起的服务
// 与 T8-penguin-canvas 同款架构：Electron 主进程 + 本地后端 + Web UI
const { app, BrowserWindow, Menu, dialog, ipcMain } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const https = require('https');
const net = require('net');
const os = require('os');
const path = require('path');

const PORT = 8765;
const URLBASE = 'http://127.0.0.1:' + PORT;
const ROOT = app.isPackaged
  ? path.join(process.resourcesPath, 'workbench')
  : path.resolve(__dirname, '..');

let win = null;
let serverProc = null;
let runnerProc = null;

function nodeRun(args, logPath) {
  // ELECTRON_RUN_AS_NODE：把 Electron 自带的 Node 当纯运行时用，安装包无需额外带 node.exe
  const child = spawn(process.execPath, args, {
    cwd: ROOT,
    env: Object.assign({}, process.env, { ELECTRON_RUN_AS_NODE: '1' }),
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  if (logPath) {
    try {
      const stream = fs.createWriteStream(logPath, { flags: 'a' });
      child.stdout.pipe(stream);
      child.stderr.pipe(stream);
    } catch (e) { /* 日志写不进去不影响功能 */ }
  }
  return child;
}

function startBackend() {
  try { fs.mkdirSync(path.join(ROOT, 'data'), { recursive: true }); } catch (e) {}
  runnerProc = nodeRun(['scripts/cli-runner.js'], path.join(ROOT, 'data', 'cli-runner.log'));
  serverProc = nodeRun(['server.js'], path.join(ROOT, 'data', 'server-desktop.log'));
}

function portOpen() {
  return new Promise((resolve) => {
    const s = net.connect(PORT, '127.0.0.1');
    s.on('connect', () => { s.destroy(); resolve(true); });
    s.on('error', () => resolve(false));
    s.setTimeout(600, () => { s.destroy(); resolve(false); });
  });
}

function fetchMeta() {
  return new Promise((resolve) => {
    const req = http.get(URLBASE + '/api/story/meta', (res) => {
      let body = '';
      res.on('data', (d) => { body += d; });
      res.on('end', () => { try { resolve(JSON.parse(body)); } catch (e) { resolve(null); } });
    });
    req.on('error', () => resolve(null));
    req.setTimeout(3000, () => { req.destroy(); resolve(null); });
  });
}

function send(step, state, note) {
  if (win && !win.isDestroyed()) win.webContents.send('splash', { step, state, note: note || '' });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitBackend() {
  send(1, 'done');
  send(2, 'active');
  const t0 = Date.now();
  while (!(await portOpen())) {
    if (Date.now() - t0 > 45000) { send(2, 'err', '启动超时，请到安装目录 data 文件夹查看日志'); return false; }
    await sleep(400);
  }
  send(2, 'done');
  send(3, 'active');
  const t1 = Date.now();
  while (true) {
    const meta = await fetchMeta();
    if (meta) {
      if (meta.novel && meta.novel.installed) send(3, 'done');
      else send(3, 'warn', 'CLI 暂未就绪，可稍后在页面重试');
      break;
    }
    if (Date.now() - t1 > 60000) { send(3, 'warn', 'CLI 检查超时，先进入页面'); break; }
    await sleep(500);
  }
  send(4, 'active');
  return true;
}

async function createWindow() {
  Menu.setApplicationMenu(null);
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    backgroundColor: '#F5F6F8',
    icon: path.join(__dirname, 'build', 'icon.ico'),
    title: '小吴视频工作台',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  win.on('closed', () => { win = null; });
  // 外部链接（新窗口/新域名）交给系统默认浏览器，工作台内跳转不受影响
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(URLBASE)) return { action: 'allow' };
    try { require('electron').shell.openExternal(url); } catch (e) {}
    return { action: 'deny' };
  });
  win.once('ready-to-show', () => win.show());
  await win.loadFile(path.join(__dirname, 'splash.html'));

  const ok = await waitBackend();
  if (!ok || !win) return;
  send(4, 'done');
  await sleep(600);
  if (win && !win.isDestroyed()) await win.loadURL(URLBASE + '/');
  // 进入主界面后自动检查更新（静默，发现新版本才弹窗）
  setTimeout(() => { checkForUpdates(true); }, 8000);
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
  });
  app.whenReady().then(async () => {
    // 端口空闲才自己拉后端；run.bat 已在跑时只开窗口，避免双服务抢端口
    if (!(await portOpen())) startBackend();
    await createWindow();
  });
}

app.on('window-all-closed', () => {
  // 只回收自己拉起的进程；复用 run.bat 服务时不碰它
  try { if (serverProc) serverProc.kill(); } catch (e) {}
  try { if (runnerProc) runnerProc.kill(); } catch (e) {}
  app.quit();
});

// ===== 桌面版自动更新（GitHub Releases，更新方式：下载新 Setup 安装包覆盖安装） =====
// 页面 preload 通过 zuoxiDesktop.checkUpdate() 唤起这里的原生更新流程
ipcMain.handle('desktop-check-update', async () => { await checkForUpdates(false); return true; });
ipcMain.handle('desktop-get-version', () => app.getVersion());

const UPDATE_REPO = 'xiaowuuuu11/zuoxi-video-workbench';
// 桌面版安装包资产命名约定：xiaowu-workbench-setup-<版本>.exe（发布时上传到 release）
const DESKTOP_ASSET_RE = /^xiaowu-workbench-setup-\d+\.\d+\.\d+\.exe$/i;

function ghGet(url, cb) {
  https.get(url, {
    headers: { 'User-Agent': 'xiaowu-workbench-desktop', 'Accept': 'application/vnd.github+json' }
  }, (res) => {
    if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
      return ghGet(res.headers.location, cb);
    }
    let body = '';
    res.on('data', (d) => { body += d; });
    res.on('end', () => {
      try { cb(null, JSON.parse(body)); } catch (e) { cb(e, null); }
    });
  }).on('error', (e) => cb(e, null));
}

function parseVer(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(v || '').trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [0, 0, 0];
}
function isNewer(remote, local) {
  const a = parseVer(remote), b = parseVer(local);
  for (let i = 0; i < 3; i++) { if (a[i] !== b[i]) return a[i] > b[i]; }
  return false;
}

function downloadFile(url, dest) {
  return new Promise((resolve, reject) => {
    const get = (u) => {
      https.get(u, { headers: { 'User-Agent': 'xiaowu-workbench-desktop' } }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) return get(res.headers.location);
        if (res.statusCode !== 200) return reject(new Error('HTTP ' + res.statusCode));
        const file = fs.createWriteStream(dest);
        res.pipe(file);
        file.on('finish', () => file.close(() => resolve(dest)));
        file.on('error', reject);
      }).on('error', reject);
    };
    get(url);
  });
}

async function checkForUpdates(auto) {
  try {
    const rel = await new Promise((res, rej) => ghGet(`https://api.github.com/repos/${UPDATE_REPO}/releases/latest`, (e, j) => e ? rej(e) : res(j)));
    if (!rel || !Array.isArray(rel.assets)) return;
    const asset = rel.assets.find((a) => DESKTOP_ASSET_RE.test(a.name) && a.state !== 'removed');
    if (!asset) return;
    if (!isNewer(rel.tag_name, app.getVersion())) return;

    const ask = await dialog.showMessageBox(win, {
      type: 'info',
      buttons: ['下载并安装', '暂不更新'],
      defaultId: 0,
      title: '发现新版本',
      message: `发现新版本 ${rel.tag_name}（当前 v${app.getVersion()}）`,
      detail: `更新方式：下载新安装包（${(asset.size / 1048576).toFixed(0)} MB）后退出软件并启动安装程序，按向导点下一步即可完成升级。`
    });
    if (ask.response !== 0) return;

    const dest = path.join(os.tmpdir(), asset.name);
    await downloadFile(asset.browser_download_url, dest);

    const go = await dialog.showMessageBox(win, {
      type: 'info',
      buttons: ['立即安装并关闭软件', '稍后手动安装'],
      defaultId: 0,
      title: '下载完成',
      message: '新版本安装包已下载完成',
      detail: dest
    });
    if (go.response === 0) {
      spawn(dest, [], { detached: true, stdio: 'ignore' }).unref();
      app.quit();
    }
  } catch (e) {
    // 自动检查失败静默（无网/未发布桌面资产等都属常态），手动触发才提示
    if (!auto && win && !win.isDestroyed()) {
      dialog.showMessageBox(win, { type: 'info', title: '检查更新', message: '当前已是最新版本，或暂时无法连接更新服务器。' });
    }
  }
}
