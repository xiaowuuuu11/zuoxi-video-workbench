@echo off
setlocal EnableExtensions EnableDelayedExpansion
cd /d "%~dp0"
title 检查更新 - 左西视频工作台
set "NODE_EXE=node"
where node >nul 2>nul || (
  set "NODE_VER_DIR=%USERPROFILE%\.workbuddy\binaries\node\versions"
  for /f "delims=" %%D in ('dir /b /ad /o-n "!NODE_VER_DIR!" 2^>nul') do (
    if exist "!NODE_VER_DIR!\%%D\node.exe" set "NODE_EXE=!NODE_VER_DIR!\%%D\node.exe"
  )
)
"%NODE_EXE%" scripts\update.js --check
echo.
set /p "ANS=是否现在检查并安装更新？(Y/N): "
if /i not "%ANS%"=="Y" exit /b 0

netstat -ano | findstr /c:":8765" | findstr /i "LISTENING" >nul 2>nul
if not errorlevel 1 (
  echo 请先关闭正在运行的左西视频工作台窗口，再运行本脚本。
  pause
  exit /b 1
)
"%NODE_EXE%" scripts\update.js --check-and-apply
echo.
pause
