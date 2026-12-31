$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
try { chcp 65001 > $null } catch {}

# 统一 Path，避免重复键导致 Start-Process 启动子进程失败
$processPath = $env:Path
foreach ($key in @([Environment]::GetEnvironmentVariables("Process").Keys)) {
  if ([string]$key -ieq "Path") {
    [Environment]::SetEnvironmentVariable($key, $null, "Process")
  }
}
[Environment]::SetEnvironmentVariable("Path", $processPath, "Process")

$Root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
Set-Location $Root
$env:ZUOXI_SUPERVISOR = "1"
$Port = 8765

function Show-Welcome {
  Write-Host ""
  Write-Host "============================================================" -ForegroundColor DarkCyan
  Write-Host "              左西视频工作台欢迎你" -ForegroundColor Cyan
  Write-Host "                    小吴 · Wu Studio" -ForegroundColor Magenta
  Write-Host "============================================================" -ForegroundColor DarkCyan
  Write-Host ""
}

function Test-AppPort {
  try {
    $client = New-Object System.Net.Sockets.TcpClient
    $async = $client.BeginConnect("127.0.0.1", $Port, $null, $null)
    $connected = $async.AsyncWaitHandle.WaitOne(500)
    if ($connected -and $client.Connected) {
      $client.EndConnect($async)
      $client.Close()
      return $true
    }
    $client.Close()
    return $false
  } catch { return $false }
}

function Find-NodeExe {
  $bundled = Join-Path $Root "runtime\node\node.exe"
  if (Test-Path $bundled) { return $bundled }
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  $verDir = Join-Path $env:USERPROFILE ".workbuddy\binaries\node\versions"
  if (Test-Path $verDir) {
    $dirs = Get-ChildItem -Path $verDir -Directory | Sort-Object Name -Descending
    foreach ($d in $dirs) {
      $candidate = Join-Path $d.FullName "node.exe"
      if (Test-Path $candidate) { return $candidate }
    }
  }
  return $null
}

Show-Welcome
$nodeExe = Find-NodeExe
if (!$nodeExe) {
  Write-Host "[错误] 未检测到 Node.js 18 或更高版本，请先安装：https://nodejs.org/" -ForegroundColor Red
  Write-Host "[提示] 若已解压安装包，请确认 runtime\node\node.exe 存在。" -ForegroundColor Yellow
  Read-Host "按回车键关闭"
  exit 1
}

try {
  $ver = & $nodeExe -v 2>&1
  if ($LASTEXITCODE -ne 0) { throw "Node 运行时返回错误" }
} catch {
  Write-Host "[错误] Node 运行时无法启动：$($_.Exception.Message)" -ForegroundColor Red
  Write-Host "[提示] 请重新完整解压，并允许 Windows 安全中心/杀毒软件放行。" -ForegroundColor Yellow
  Read-Host "按回车键关闭"
  exit 1
}

if (Test-AppPort) {
  Start-Process "http://127.0.0.1:$Port/"
  Write-Host "工作台已在运行：http://127.0.0.1:$Port/" -ForegroundColor Green
  Write-Host "此窗口 5 秒后自动关闭。" -ForegroundColor DarkGray
  Start-Sleep -Seconds 5
  exit 0
}

Write-Host "工作台正在启动：http://127.0.0.1:$Port/" -ForegroundColor Green
Write-Host "本地服务地址：http://127.0.0.1:$Port/" -ForegroundColor DarkGray
Write-Host "使用期间请保持此窗口开启，关闭窗口即停止服务。" -ForegroundColor DarkGray
Write-Host ""

# 即梦 CLI 常驻 runner（scripts/cli-runner.js）：服务进程内 spawn CLI 会退化（退出码 5），
# CLI 调用统一转发给这个独立进程（127.0.0.1:8767）；已在跑时新实例会静默退出（单实例）。
Start-Process -FilePath $nodeExe -ArgumentList "scripts\cli-runner.js" -WorkingDirectory $Root -WindowStyle Hidden | Out-Null

# 桌面启动页（scripts/splash.ps1）：独立进程显示真实启动进度，服务与 CLI 就绪后
# 自动打开工作台页面并淡出关闭；WPF 兜底失败时它自己会直接开浏览器。
# 取代旧 open-page.bat 的"傻等 3 秒开页"逻辑。
$splash = Join-Path $Root "scripts\splash.ps1"
if (Test-Path $splash) {
  Start-Process powershell.exe -ArgumentList @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "`"$splash`"") -WindowStyle Hidden | Out-Null
  Start-Sleep -Milliseconds 500
}

while ($true) {
  & $nodeExe server.js
  $code = $LASTEXITCODE
  if ($code -eq 42) {
    Write-Host ""
    Write-Host "[更新] 已下载新版安装包，正在替换文件并重启..." -ForegroundColor Yellow
    $updaterNode = $nodeExe
    if ($nodeExe -notmatch '^node$') {
      $tmpNode = Join-Path $env:TEMP "zuoxi-updater-node.exe"
      try { Copy-Item -Path $nodeExe -Destination $tmpNode -Force; $updaterNode = $tmpNode } catch {}
    }
    & $updaterNode scripts\update.js --apply
    if ($LASTEXITCODE -ne 0) {
      Write-Host "[更新] 自动替换失败，将以当前版本继续启动" -ForegroundColor Yellow
    }
    continue
  }
  if ($code -eq 0) { break }
  Write-Host ""
  Write-Host "[错误] 服务异常退出（代码 $code），请查看上方日志。" -ForegroundColor Red
  Read-Host "按回车键关闭"
  exit $code
}
