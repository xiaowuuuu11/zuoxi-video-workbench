// 上传桌面版安装包到 GitHub Release（一次性运维脚本）
const path = require('path');
const core = require('./update-core');
const fs = require('fs');

const TOKEN = process.env.GITHUB_TOKEN;
const REPO = core.getRepo();
const VER = process.argv[2] || require('./package.json').version;
const SRC = path.join(__dirname, '..', 'desktop', 'dist', `小吴视频工作台 Setup ${VER}.exe`);
const NAME = `xiaowu-workbench-setup-${VER}.exe`;

(async () => {
  if (!TOKEN) throw new Error('缺少 GITHUB_TOKEN');
  if (!fs.existsSync(SRC)) throw new Error('找不到安装包: ' + SRC);
  const rel = await new Promise((res, rej) => {
    require('https').get(`https://api.github.com/repos/${REPO}/releases/tags/v${VER}`, {
      headers: { 'User-Agent': 'releaser', 'Authorization': 'Bearer ' + TOKEN, 'Accept': 'application/vnd.github+json' }
    }, (r) => { let b = ''; r.on('data', d => b += d); r.on('end', () => res(JSON.parse(b))); }).on('error', rej);
  });
  if (!rel.upload_url) throw new Error('release 未找到: ' + (rel.message || ''));
  if ((rel.assets || []).some(a => a.name === NAME)) { console.log('资产已存在，跳过'); return; }
  console.log('上传中:', SRC, '->', NAME);
  const buf = fs.readFileSync(SRC);
  const uploadBase = rel.upload_url.replace(/\{.*$/, '');
  // 原生 https 上传（大文件，不走通用 httpRequest 以免响应解析干扰）
  const j = await new Promise((res, rej) => {
    const u = new URL(`${uploadBase}?name=${encodeURIComponent(NAME)}`);
    const req = require('https').request(u, {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + TOKEN, 'Content-Type': 'application/octet-stream', 'Content-Length': buf.length, 'User-Agent': 'releaser' },
      timeout: 600000
    }, (r) => {
      let b = '';
      r.on('data', d => b += d);
      r.on('end', () => {
        if (r.statusCode >= 300) return rej(new Error('HTTP ' + r.statusCode + ': ' + b.slice(0, 200)));
        try { res(JSON.parse(b)); } catch (e) { rej(new Error('响应解析失败: ' + b.slice(0, 200))); }
      });
    });
    req.on('error', rej);
    req.write(buf);
    req.end();
  });
  console.log('已上传:', j.name, (j.size / 1048576).toFixed(1) + 'MB');
})().catch(e => { console.error(e.message); process.exit(1); });
