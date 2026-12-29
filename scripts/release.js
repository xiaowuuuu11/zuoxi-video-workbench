// 一键发版：升版本号 -> 打包 -> git commit/tag/push -> 创建 GitHub Release 并上传安装包
// 用法: node scripts/release.js 1.1.0 [--notes "更新说明"] [--token ghp_xxx] [--dry-run]
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const core = require('./update-core');
const runtime = require('./runtime');

const args = process.argv.slice(2);
const version = args[0] && !args[0].startsWith('--') ? args[0].replace(/^v/i, '') : '';
const dryRun = args.includes('--dry-run');
const notesIdx = args.indexOf('--notes');
const tokenIdx = args.indexOf('--token');
const token = (tokenIdx >= 0 ? args[tokenIdx + 1] : process.env.GITHUB_TOKEN || '').trim();
const notes = (notesIdx >= 0 ? args[notesIdx + 1] : '') || `左西视频工作台 v${version}\n\n- 常规功能优化与问题修复\n`;

function die(msg) { console.error('[release] 错误:', msg); process.exit(1); }
function run(cmd, argv, opts = {}) {
  const r = spawnSync(cmd, argv, Object.assign({ encoding: 'utf8', cwd: core.APP_ROOT }, opts));
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`${cmd} ${argv.join(' ')} 失败：${(r.stderr || r.stdout || '').trim().slice(-500)}`);
  return (r.stdout || '').trim();
}
async function api(url, method, body, extraHeaders = {}) {
  const headers = Object.assign({
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'zuoxi-video-workbench-releaser'
  }, extraHeaders);
  if (token) headers.Authorization = `Bearer ${token}`;
  const r = await core.httpRequest(url, {
    method, headers,
    body: body ? (Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body), 'utf8')) : null,
    timeoutMs: 120000
  });
  let parsed = null;
  try { parsed = JSON.parse(r.body.toString('utf8')); } catch {}
  if (r.status < 200 || r.status >= 300) {
    throw new Error(`GitHub API ${method} ${url} 返回 ${r.status}：${parsed?.message || r.body.toString('utf8').slice(0, 300)}`);
  }
  return parsed;
}

(async () => {
  if (!/^\d+\.\d+\.\d+$/.test(version)) die('请提供 semver 版本号，例如：node scripts/release.js 1.1.0');
  const repo = core.getRepo();
  if (!repo) die('未配置 package.json 的 update.repo');
  if (!dryRun && !token) die('缺少 GitHub Token：请设置环境变量 GITHUB_TOKEN 或传入 --token <token>（需 repo 权限）');

  const pkg = core.getPkg();
  console.log(`[release] ${pkg.version} -> ${version} (${repo})${dryRun ? ' [DRY RUN]' : ''}`);

  if (!dryRun) {
    pkg.version = version;
    fs.writeFileSync(path.join(core.APP_ROOT, 'package.json'), JSON.stringify(pkg, null, 2) + '\n', 'utf8');
    const packed = run(runtime.pythonExe(), ['scripts/pack.py']);
    console.log(packed);
    const info = JSON.parse(packed);
    if (!info.ok) die(info.error);

    // git 提交与打标签（若当前目录是 git 仓库）
    if (fs.existsSync(path.join(core.APP_ROOT, '.git'))) {
      run('git', ['add', 'package.json']);
      const status = run('git', ['status', '--porcelain', 'package.json']);
      if (status) run('git', ['commit', '-m', `chore: release v${version}`]);
      const tag = `v${version}`;
      try { run('git', ['tag', '-d', tag]); } catch {}
      run('git', ['tag', tag]);
      try { run('git', ['push', 'origin', 'HEAD']); console.log('[release] 已推送代码'); } catch (e) { console.warn('[release] 推送代码失败:', e.message); }
      try { run('git', ['push', 'origin', tag]); console.log('[release] 已推送标签'); } catch (e) { console.warn('[release] 推送标签失败:', e.message); }
    }

    const release = await api(`https://api.github.com/repos/${repo}/releases`, 'POST', {
      tag_name: `v${version}`,
      name: `左西视频工作台 v${version}`,
      body: notes,
      draft: false,
      prerelease: false
    });
    console.log('[release] 已创建 Release:', release.html_url);

    const uploadBase = String(release.upload_url || '').replace(/\{.*$/, '');
    const assets = [
      { file: info.zipPath, name: info.zipName, type: 'application/zip' },
      { file: path.join(core.APP_ROOT, 'dist', 'checksums.txt'), name: 'checksums.txt', type: 'text/plain' }
    ];
    for (const a of assets) {
      const buf = fs.readFileSync(a.file);
      await api(`${uploadBase}?name=${encodeURIComponent(a.name)}`, 'POST', buf, { 'Content-Type': a.type });
      console.log('[release] 已上传:', a.name, `(${(buf.length / 1024 / 1024).toFixed(2)} MB)`);
    }
    console.log('[release] 完成！用户启动工作台后会自动检测到 v' + version);
  } else {
    console.log('[release] dry-run 通过，未做任何修改');
  }
})().catch(e => die(e.message || String(e)));
