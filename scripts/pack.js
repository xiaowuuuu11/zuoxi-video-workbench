// 打包发行版 zip 与 checksums.txt
const { spawnSync } = require('child_process');
const path = require('path');
const r = spawnSync(process.env.PYTHON || 'python', [path.join(__dirname, 'pack.py')], {
  cwd: path.resolve(__dirname, '..'), encoding: 'utf8'
});
if (r.stdout) process.stdout.write(r.stdout);
if (r.stderr) process.stderr.write(r.stderr);
process.exit(r.status ?? 1);
