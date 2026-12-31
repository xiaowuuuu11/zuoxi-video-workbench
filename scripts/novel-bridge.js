#!/usr/bin/env node
/**
 * 即梦短剧 CLI 执行桥
 *
 * 用法：node novel-bridge.js '<JSON 数组形式的 CLI 参数>' '<工作目录>'
 * 输出：把 jimeng-novel 的 stdout / stderr 原样透传，退出码透传。
 * 同时为 CLI 补齐 FFMPEG：优先环境变量，其次随包 python 里的 imageio_ffmpeg 静态 ffmpeg。
 */
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');

function findNovelCli() {
  if (process.env.JIMENG_NOVEL_CLI && fs.existsSync(process.env.JIMENG_NOVEL_CLI)) return process.env.JIMENG_NOVEL_CLI;
  const home = process.env.USERPROFILE || process.env.HOME || '';
  const releases = path.join(home, '.local', 'share', 'jimeng-novel', 'releases');
  try {
    const dirs = fs.readdirSync(releases)
      .map(name => ({ name, full: path.join(releases, name) }))
      .filter(x => fs.statSync(x.full).isDirectory())
      .sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
    for (let i = dirs.length - 1; i >= 0; i--) {
      const exe = path.join(dirs[i].full, process.platform === 'win32' ? 'jimeng-novel.exe' : 'jimeng-novel');
      if (fs.existsSync(exe)) return exe;
    }
  } catch {}
  const localBin = path.join(home, '.local', 'bin', 'jimeng-novel');
  if (fs.existsSync(localBin)) return localBin;
  // 随安装包内置的副本（bin/jimeng-novel/），保证新机器解压即用
  const bundled = path.join(ROOT, 'bin', 'jimeng-novel', process.platform === 'win32' ? 'jimeng-novel.exe' : 'jimeng-novel');
  if (fs.existsSync(bundled)) return bundled;
  return 'jimeng-novel';
}

function bundledFfmpeg() {
  const cand = path.join(ROOT, 'runtime', 'python', 'Lib', 'site-packages', 'imageio_ffmpeg', 'binaries');
  try {
    const f = fs.readdirSync(cand).find(n => /^ffmpeg.*\.exe$/i.test(n) || /^ffmpeg$/i.test(n));
    if (f) return path.join(cand, f);
  } catch {}
  return '';
}

let args = [];
let cwd = ROOT;
try {
  args = JSON.parse(process.argv[2] || '[]');
  if (!Array.isArray(args)) args = [];
  if (process.argv[3]) cwd = process.argv[3];
} catch (e) {
  process.stderr.write('novel-bridge: 参数解析失败 ' + e.message + '\n');
  process.exit(2);
}

const CLI = findNovelCli();
const env = Object.assign({}, process.env, { JIMENG_NOVEL_FORMAT: 'json' });
if (!env.FFMPEG) {
  const ff = bundledFfmpeg();
  if (ff) env.FFMPEG = ff;
}
try { fs.mkdirSync(cwd, { recursive: true }); } catch {}

const child = spawn(CLI, args, { windowsHide: true, cwd, env });
child.stdout.on('data', d => process.stdout.write(d));
child.stderr.on('data', d => process.stderr.write(d));
child.on('error', err => {
  process.stderr.write('novel-bridge: 启动失败 ' + err.message + '\n');
  process.exit(1);
});
child.on('close', code => process.exit(code == null ? 1 : code));
