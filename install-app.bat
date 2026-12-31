@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 正在安装「小吴视频工作台」桌面快捷方式...
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\install-app.ps1"
pause
