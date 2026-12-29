// 内置运行时解析：优先使用随包附带的 Node / Python，回退到系统环境
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

function bundledPython() {
  return path.join(ROOT, 'runtime', 'python', 'python.exe');
}

function pythonExe() {
  if (process.env.PYTHON) return process.env.PYTHON;
  const p = bundledPython();
  return fs.existsSync(p) ? p : 'python';
}

function nodeExe() {
  const p = path.join(ROOT, 'runtime', 'node', 'node.exe');
  return fs.existsSync(p) ? p : process.execPath;
}

function hasBundledRuntime() {
  return fs.existsSync(path.join(ROOT, 'runtime', 'node', 'node.exe')) && fs.existsSync(bundledPython());
}

module.exports = { ROOT, pythonExe, nodeExe, hasBundledRuntime, bundledPython };
