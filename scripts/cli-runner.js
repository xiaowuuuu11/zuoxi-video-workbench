#!/usr/bin/env node
/**
 * 即梦 CLI 常驻执行服务（runner）
 *
 * 背景（本项目已知顽疾，cli-bridge.js 头部注释有记载）：网页服务进程（及其所在进程树）
 * 内直接 spawn 即梦 CLI 时，首次调用成功、随后连续返回退出码 5 且无任何输出；而同一个
 * CLI 在独立进程里始终正常。本服务设计为从独立进程树常驻运行（run.bat / WMI / 手动启动），
 * 专职执行 CLI；网页服务通过 HTTP（127.0.0.1:8767）把调用转发过来，彻底绕开故障进程树。
 *
 * 用法：node scripts/cli-runner.js（默认端口 8767，可用环境变量 CLI_RUNNER_PORT 覆盖）
 * 接口：
 *   GET  /health → {ok:true, pid, uptime}
 *   POST /run    body {bridge:'novel'|'dreamina', args:[...], cwd?, timeoutMs?}
 *                → {code, stdout, stderr, error}
 * 复用现有桥脚本（novel-bridge.js / cli-bridge.js）：CLI 定位与 FFMPEG 环境注入逻辑不变。
 * 端口被占用时静默退出（说明已有 runner 在跑，单实例语义）。
 * 日志：data/cli-runner.log
 */
const http = require('http');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.CLI_RUNNER_PORT || 8767);
const BRIDGES = {
  novel: path.join(__dirname, 'novel-bridge.js'),
  dreamina: path.join(__dirname, 'cli-bridge.js')
};
const LOG = path.join(ROOT, 'data', 'cli-runner.log');

function log(line) {
  try {
    fs.mkdirSync(path.dirname(LOG), { recursive: true });
    fs.appendFileSync(LOG, `[${new Date().toISOString()}] ${line}\n`);
  } catch {}
}

const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, pid: process.pid, uptime: process.uptime() }));
  }
  if (req.method !== 'POST' || req.url !== '/run') {
    res.writeHead(404, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ ok: false, error: 'unknown endpoint' }));
  }
  let body = '';
  req.on('data', d => { body += d; if (body.length > 2e6) req.destroy(); });
  req.on('end', () => {
    let p = {};
    try { p = JSON.parse(body || '{}'); } catch {}
    const bridge = BRIDGES[p.bridge];
    const args = Array.isArray(p.args) ? p.args : null;
    if (!bridge || !args) {
      res.writeHead(400, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ ok: false, error: 'bad request: need bridge + args' }));
    }
    const cwd = typeof p.cwd === 'string' && p.cwd ? p.cwd : ROOT;
    const timeoutMs = Math.max(1000, Math.min(Number(p.timeoutMs) || 60000, 1200000));
    const t0 = Date.now();
    const child = spawn(process.execPath, [bridge, JSON.stringify(args), cwd], { windowsHide: true, cwd: ROOT });
    let stdout = '', stderr = '', settled = false;
    const finish = (code, extra) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      log(`${p.bridge} ${String(args[0] || '')} ${String(args[1] || '')} -> code=${code} ${Date.now() - t0}ms${extra ? ' ' + extra : ''}`);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ code, stdout, stderr, error: extra || '' }));
    };
    const timer = setTimeout(() => { try { child.kill(); } catch {} finish(124, 'timeout'); }, timeoutMs);
    child.stdout.on('data', d => { stdout += d.toString('utf8'); });
    child.stderr.on('data', d => { stderr += d.toString('utf8'); });
    child.on('error', err => finish(1, 'spawn: ' + err.message));
    child.on('close', code => finish(code == null ? 1 : code));
  });
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') { log('端口被占用：已有 runner 在跑，本实例退出'); process.exit(0); }
  log('runner 异常退出：' + e.message);
  process.exit(1);
});

server.listen(PORT, '127.0.0.1', () => log(`runner 已启动 127.0.0.1:${PORT} pid=${process.pid}`));
