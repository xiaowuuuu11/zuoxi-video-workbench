#!/usr/bin/env node
/**
 * 即梦 CLI 隔离执行桥
 *
 * 背景：在本机实测，服务进程直接 spawn 即梦 CLI 时，首次调用成功、随后连续返回
 * 退出码 5 且无任何输出；而同一个 CLI 在独立于服务进程的普通子进程里始终正常。
 * 因此所有需要多次 CLI 往返（报价、提交、删除草稿）的动作，都交由本桥在独立进程
 * 中执行 CLI 并把原始输出回传，服务进程只负责转发。
 *
 * 用法：node cli-bridge.js '<JSON 数组形式的 CLI 参数>'
 * 输出：把 CLI 的 stdout 原样写到 stdout，stderr 原样写到 stderr，退出码透传。
 */
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');

function resolveCli() {
  if (process.env.DREAMINA_CLI && fs.existsSync(process.env.DREAMINA_CLI)) return process.env.DREAMINA_CLI;
  const bundled = path.join(ROOT, 'bin', 'dreamina-canvas.exe');
  if (fs.existsSync(bundled)) return bundled;
  const userBin = path.join(process.env.USERPROFILE || process.env.HOME || '', 'bin', 'dreamina-canvas.exe');
  if (fs.existsSync(userBin)) return userBin;
  return 'dreamina-canvas';
}

let args = [];
try {
  const raw = process.argv[2] || '[]';
  args = JSON.parse(raw);
  if (!Array.isArray(args)) args = [];
} catch (e) {
  process.stderr.write('cli-bridge: 参数解析失败 ' + e.message + '\n');
  process.exit(2);
}

const CLI = resolveCli();
const child = spawn(CLI, args, { windowsHide: true, cwd: ROOT });
child.stdout.on('data', d => process.stdout.write(d));
child.stderr.on('data', d => process.stderr.write(d));
child.on('error', err => {
  process.stderr.write('cli-bridge: 启动失败 ' + err.message + '\n');
  process.exit(1);
});
child.on('close', code => process.exit(code == null ? 1 : code));
