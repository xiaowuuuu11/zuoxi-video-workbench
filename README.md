# 左西视频工作台

本地运行的 AI 视频创作与「爆款视频复刻」工作台，由即梦 Dreamina Canvas 驱动，支持素材智能分析、豆包视觉识别、提示词模板管理与任务历史。

## 适合谁

需要在 Windows 本机批量做视频复刻、管理提示词模板、查看积分消耗的创作者。所有数据保存在本机 `data/`，账号由你自己扫码登录，不经过第三方服务器。

## 环境要求

- Windows 10/11（64 位）
- Node.js 18+（安装包无需单独安装 Python 依赖即可启动基础功能；素材分析/抽帧需要 Python 3.10+）
- 即梦 CLI：`bin/dreamina-canvas.exe` 已随包附带，无需单独安装
- Python 依赖（素材分析用）：`Pillow`、`imageio-ffmpeg`，可双击 `安装依赖.bat` 一键安装；若本机已有 `ffmpeg` 在 PATH 中，则非必需

## 快速开始（使用者）

1. 打开本仓库 [Releases](../../releases/latest)，下载最新 `zuoxi-video-workbench-x.y.z-win-x64.zip`
2. 解压到任意文件夹（路径建议不含中文空格也可以，但含中文完全支持）
3. 双击 `安装依赖.bat` 安装 Python 依赖（首次运行一次即可）
4. 双击 `run.bat` 启动，浏览器会自动打开 `http://127.0.0.1:8765/`
5. 在「账号与画布」中扫码登录即梦账号；在「爆款视频复刻」的「豆包视觉」卡片里点击「不知道去哪拿？点我指引」，按页面 3 步从[火山方舟 API Key 管理页](https://ark.volcengine.com/region:cn-beijing/apikey)获取 `ark-` 开头的 Key 并粘贴保存（用于素材识别，Base URL 和模型名保持默认即可）
6. 关闭 `run.bat` 窗口即停止服务

> 配置文件 `config.json` 在首次启动时自动生成，不会包含任何预置密钥。你的 API Key、画布 ID、模板和任务历史都保存在本地，更新程序会完整保留它们。

## 自动更新

和桌面软件一样：

- **自动检测**：启动后自动向 GitHub Releases 查询新版本，右上角版本号旁出现金点，并显示「发现新版本」横幅
- **一键更新**：点击「立即更新」→ 自动下载安装包、校验 SHA256、关闭服务、替换程序文件并重启，配置与历史数据不受影响
- **手动检查**：双击 `check-update.bat`，或点击页面右上角版本号
- **离线使用**：检查失败不影响任何本地功能，只会在手动检查时提示网络原因

自动更新需要通过 `run.bat` 启动（它会作为监管进程完成文件替换与重启）。若直接执行 `node server.js`，则仅能检测版本，无法自动替换。

## 维护者发版（开发者）

1. 把代码推送到 GitHub 仓库（默认更新源在 `package.json` 的 `update.repo`）
2. 设置带 `repo` 权限的 Token：`set GITHUB_TOKEN=ghp_xxx`
3. 执行一键发版：

```bash
node scripts/release.js 1.1.0 --notes "更新说明"
```

该命令会自动：升级 `package.json` 版本号 → 打包 zip 与 `checksums.txt` → git commit/tag/push → 创建 GitHub Release 并上传安装包。用户下次打开工作台即可自动检测到新版本。

单独打包测试：`npm run pack`（产物在 `dist/`）。

## 隐私说明

- 源码仓库与安装包不含任何个人 API Key、画布 ID、上传素材或任务记录
- `bin/dreamina-canvas.exe` 为即梦官方公开版 CLI（v1.6.1），如需更新 CLI 本身可执行 `bin\dreamina-canvas.exe update`
- `assets/prompt-template.txt` 与 `assets/prompt-reference-sample.txt` 为内置默认提示词模板，可按需要替换
