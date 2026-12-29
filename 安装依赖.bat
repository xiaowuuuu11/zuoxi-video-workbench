@echo off
cd /d "%~dp0"
title 安装 Python 依赖 - 左西视频工作台
echo 正在安装素材分析所需的 Python 依赖...
python -m pip install -r requirements.txt
if errorlevel 1 (
  echo.
  echo [错误] 安装失败，请确认已安装 Python 3.10+ 并勾选 Add to PATH
) else (
  echo.
  echo 安装完成，可以双击 run.bat 启动工作台
)
pause
