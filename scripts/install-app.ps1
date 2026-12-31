$ErrorActionPreference = 'Stop'
# 小吴视频工作台 · 桌面版快捷方式安装（桌面 + 开始菜单），零依赖，不复制文件、不改注册表
# 目标：Setup 安装版程序（D:\Program Files\zuoxi-workbench-desktop）
$ExeDir = 'D:\Program Files\zuoxi-workbench-desktop'
$Exe    = Join-Path $ExeDir '小吴视频工作台.exe'

if (!(Test-Path $Exe)) {
  Write-Host "未找到桌面版程序：$Exe" -ForegroundColor Red
  Write-Host '请先确认桌面版已安装，或手动调整本脚本中的 $ExeDir 路径。' -ForegroundColor DarkGray
  pause
  exit 1
}

$ws = New-Object -ComObject WScript.Shell

function New-Shortcut([string]$dir, [string]$name) {
  if (!(Test-Path $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
  $lnk = $ws.CreateShortcut((Join-Path $dir "$name.lnk"))
  $lnk.TargetPath       = $Exe
  $lnk.WorkingDirectory = $ExeDir
  $lnk.IconLocation     = "$Exe,0"
  $lnk.Description       = '小吴视频工作台 · 本地创作工作台'
  $lnk.Save()
}

$desktop   = [Environment]::GetFolderPath('Desktop')
$startMenu = [Environment]::GetFolderPath('Programs')
New-Shortcut $desktop   '小吴视频工作台'
New-Shortcut $startMenu '小吴视频工作台'

# 清理过时的旧「左西视频工作台」快捷方式（指向已废弃的 Edge 启动方案）
foreach ($dir in @($desktop, $startMenu)) {
  $old = Join-Path $dir '左西视频工作台.lnk'
  if (Test-Path $old) { Remove-Item $old -Force; Write-Host "已清理旧快捷方式：$old" -ForegroundColor DarkGray }
}

Write-Host ''
Write-Host '安装完成！已创建快捷方式：' -ForegroundColor Green
Write-Host "  - 桌面：$desktop\小吴视频工作台.lnk"
Write-Host "  - 开始菜单：$startMenu\小吴视频工作台.lnk"
Write-Host ''
Write-Host '以后双击桌面图标即可启动：启动页 → 就绪后自动进入工作台；关窗即停服务。' -ForegroundColor DarkGray
