@echo off
cd /d "%~dp0"
title 环境自检 - 左西视频工作台
echo 正在检查内置运行环境...

set "BUNDLED_PY=%~dp0runtime\python\python.exe"
if exist "%BUNDLED_PY%" (
  "%BUNDLED_PY%" -c "import PIL, imageio_ffmpeg; print('[OK] 内置 Python 3.13 + Pillow + ffmpeg 已就绪，无需额外安装')"
  if not errorlevel 1 (
    echo.
    echo 全部依赖已内置，直接双击 run.bat 启动即可。
    pause
    exit /b 0
  )
  echo [提示] 内置 Python 依赖异常，尝试修复...
)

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
