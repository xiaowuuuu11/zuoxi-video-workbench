@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 正在卸载「左西视频工作台」桌面快捷方式...
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\uninstall-app.ps1"
pause
