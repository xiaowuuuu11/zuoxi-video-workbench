@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
title ZuoXi Video Workbench
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start-windows.ps1"
if errorlevel 1 (
  echo.
  echo Startup failed. See the messages above.
  pause
)
