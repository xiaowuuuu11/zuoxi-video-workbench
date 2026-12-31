/**
 * CLI runner HTTP 客户端（server.js / story-service.js 共用）
 *
 * runner（scripts/cli-runner.js）从独立进程树执行即梦 CLI，绕开服务进程内 spawn
 * 退化（退出码 5）的顽疾。runner 不可用时返回 null，调用方回退到原有进程内 spawn。
 */
const RUNNER_URL = 'http://127.0.0.1:' + (process.env.CLI_RUNNER_PORT || 8767);
let downUntil = 0;

async function isRunnerAlive() {
  if (Date.now() < downUntil) return false;
  try {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 1200);
    const r = await fetch(RUNNER_URL + '/health', { signal: ac.signal });
    clearTimeout(t);
    return r.ok;
  } catch {
    downUntil = Date.now() + 30000;
    return false;
  }
}

/**
 * runnerRun('novel'|'dreamina', args, {cwd, timeoutMs}) → {code, stdout, stderr, error} 或 null
 */
async function runnerRun(bridge, args, opts = {}) {
  if (!(await isRunnerAlive())) return null;
  try {
    const timeoutMs = opts.timeoutMs || 60000;
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), timeoutMs + 30000);
    const r = await fetch(RUNNER_URL + '/run', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ bridge, args, cwd: opts.cwd, timeoutMs }),
      signal: ac.signal
    });
    clearTimeout(t);
    if (!r.ok) { downUntil = Date.now() + 5000; return null; }
    const d = await r.json();
    if (typeof d.code !== 'number') { downUntil = Date.now() + 5000; return null; }
    return d;
  } catch {
    downUntil = Date.now() + 5000;
    return null;
  }
}

module.exports = { runnerRun, isRunnerAlive, RUNNER_URL };
