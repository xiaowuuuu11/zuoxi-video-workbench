"""打包 Windows 发行版 zip（仅包含运行所需文件，不含用户数据与密钥）。"""
import os
import sys
import json
import hashlib
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
pkg = json.load(open(os.path.join(ROOT, 'package.json'), encoding='utf-8'))
version = pkg['version']
ROOT_DIR = 'zuoxi-video-workbench'
DIST = os.path.join(ROOT, 'dist')
os.makedirs(DIST, exist_ok=True)
ZIP_NAME = f'{ROOT_DIR}-{version}-win-x64.zip'
ZIP_PATH = os.path.join(DIST, ZIP_NAME)

FILES = [
    'package.json',
    'config.default.json',
    'requirements.txt',
    'README.md',
    'run.bat',
    'open-page.bat',
    'check-update.bat',
    '安装依赖.bat',
    'server.js',
    'clone-engine.js',
    'story-engine.js',
    'story-service.js',
    'vision.js',
    'prompt-ai.js',
    'drama.js',
    'templates.js',
    'analyze_assets.py',
    'extract_frames.py',
    'scripts/runtime.js',
    'scripts/start-windows.ps1',
    'scripts/update-core.js',
    'scripts/update.js',
    'scripts/extract.py',
    'scripts/cli-bridge.js',
    'scripts/novel-bridge.js',
    'bin/dreamina-canvas.exe',
    'public/index.html',
    'public/favicon.png',
    'public/favicon-64.png',
    'public/apple-touch-icon.png',
    'public/style.css',
    'public/app.js',
    'public/drawcanvas.js',
    'public/clone.js',
    'public/story.js',
    'public/usage.js',
    'public/update.js',
    'assets/prompt-template.txt',
    'assets/prompt-reference-sample.txt',
]

missing = [f for f in FILES if not os.path.isfile(os.path.join(ROOT, f))]
if missing:
    print(json.dumps({'ok': False, 'error': '缺少打包文件: ' + ', '.join(missing)}, ensure_ascii=False))
    sys.exit(1)

# 内置运行时（Node + 便携 Python + Pillow/ffmpeg），实现解压即用
RUNTIME = os.path.join(ROOT, 'runtime')
RUNTIME_FILES = []
for dirpath, dirnames, filenames in os.walk(RUNTIME):
    dirnames[:] = [d for d in dirnames if d != '__pycache__']
    for fn in filenames:
        if fn.endswith(('.pyc', '.pyo')):
            continue
        rel = os.path.relpath(os.path.join(dirpath, fn), ROOT).replace('\\', '/')
        RUNTIME_FILES.append(rel)
RUNTIME_FILES.sort()
if not RUNTIME_FILES:
    print(json.dumps({'ok': False, 'error': '缺少内置运行时 runtime/，请先准备 Node 与 Python'}, ensure_ascii=False))
    sys.exit(1)

ALL_FILES = FILES + RUNTIME_FILES

# 内置即梦短剧 CLI（bin/jimeng-novel/，含 exe、runtime 与 skills，随包分发）
NOVEL_BIN = os.path.join(ROOT, 'bin', 'jimeng-novel')
if os.path.isdir(NOVEL_BIN):
    for dirpath, dirnames, filenames in os.walk(NOVEL_BIN):
        dirnames[:] = [d for d in dirnames if d != '__pycache__']
        for fn in filenames:
            rel = os.path.relpath(os.path.join(dirpath, fn), ROOT).replace('\\', '/')
            ALL_FILES.append(rel)
ALL_FILES.sort()

with zipfile.ZipFile(ZIP_PATH, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
    for rel in ALL_FILES:
        zf.write(os.path.join(ROOT, rel), f'{ROOT_DIR}/{rel}')

h = hashlib.sha256()
with open(ZIP_PATH, 'rb') as f:
    for chunk in iter(lambda: f.read(1024 * 1024), b''):
        h.update(chunk)
sha = h.hexdigest()
with open(os.path.join(DIST, 'checksums.txt'), 'w', encoding='utf-8') as f:
    f.write(f'{sha}  {ZIP_NAME}\n')

print(json.dumps({
    'ok': True,
    'version': version,
    'zipPath': ZIP_PATH,
    'zipName': ZIP_NAME,
    'size': os.path.getsize(ZIP_PATH),
    'sha256': sha,
    'files': len(ALL_FILES)
}, ensure_ascii=False, indent=2))
