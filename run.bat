@echo off
setlocal EnableExtensions EnableDelayedExpansion
cd /d "%~dp0"
title 左西视频工作台
set "ZUOXI_SUPERVISOR=1"

echo ============================================
echo   左西视频工作台 正在启动，请稍候...
echo ============================================

rem --- 定位 Node.js：随包内置优先，其次系统 PATH，最后 WorkBuddy 内置 ---
set "NODE_EXE="
if exist "%~dp0runtime\node\node.exe" set "NODE_EXE=%~dp0runtime\node\node.exe"
if not defined NODE_EXE (
  echo [提示] 未找到内置运行时 runtime\node\node.exe，尝试系统 Node...
  where node >nul 2>nul && set "NODE_EXE=node"
)
if not defined NODE_EXE (
  set "NODE_VER_DIR=%USERPROFILE%\.workbuddy\binaries\node\versions"
  if exist "!NODE_VER_DIR!" (
    for /f "delims=" %%D in ('dir /b /ad /o-n "!NODE_VER_DIR!" 2^>nul') do (
      if exist "!NODE_VER_DIR!\%%D\node.exe" (
        set "NODE_EXE=!NODE_VER_DIR!\%%D\node.exe"
        goto :node_found
      )
    )
  )
)
:node_found
if not defined NODE_EXE (
  echo [错误] 未检测到 Node.js 18 或更高版本，请先安装：https://nodejs.org/
  echo [提示] 若已解压安装包，请确认 runtime\node\node.exe 存在。
  pause
  exit /b 1
)
"!NODE_EXE!" -v >nul 2>nul
if errorlevel 1 (
  echo [错误] Node 运行时无法启动，可能是文件损坏或被安全软件拦截。
  echo [提示] 请重新完整解压压缩包，并允许 Windows 安全中心/杀毒软件放行。
  pause
  exit /b 1
)

rem --- 避免重复启动 ---
netstat -ano | findstr /c:":8765" | findstr /i "LISTENING" >nul 2>nul
if not errorlevel 1 (
  echo 视频工作台已在运行，正在打开页面...
  start "" "http://127.0.0.1:8765/"
  exit /b 0
)

set "OPENED_ONCE=0"
:loop
echo 正在启动左西视频工作台：http://127.0.0.1:8765/
if "%OPENED_ONCE%"=="0" (
  start "" /min "%~dp0open-page.bat"
  set "OPENED_ONCE=1"
)

"!NODE_EXE!" server.js
set "EXIT_CODE=!ERRORLEVEL!"

if "!EXIT_CODE!"=="42" (
  echo.
  echo [更新] 已下载新版安装包，正在替换文件并重启...
  rem 使用临时副本的 Node 执行替换，避免占用内置 runtime\node\node.exe
  set "UPDATER_NODE=!NODE_EXE!"
  if /i not "!NODE_EXE!"=="node" (
    set "TMPNODE=%TEMP%\zuoxi-updater-node.exe"
    copy /Y "!NODE_EXE!" "!TMPNODE!" >nul 2>nul
    if not errorlevel 1 set "UPDATER_NODE=!TMPNODE!"
  )
  "!UPDATER_NODE!" scripts\update.js --apply
  if errorlevel 1 (
    echo [更新] 自动替换失败，将以当前版本继续启动
    pause
  )
  goto :loop
)

if "!EXIT_CODE!"=="0" exit /b 0
echo.
echo [错误] 服务异常退出（代码 !EXIT_CODE!），请查看上方日志信息。
pause
exit /b !EXIT_CODE!
