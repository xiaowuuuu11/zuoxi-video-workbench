$ErrorActionPreference = 'Stop'
# 左西视频工作台 · 卸载快捷方式（只删除快捷方式本身，不动任何数据）
$Root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$targets = @(
  (Join-Path ([Environment]::GetFolderPath('Desktop')) '左西视频工作台.lnk'),
  (Join-Path ([Environment]::GetFolderPath('Programs')) '左西视频工作台.lnk')
)
foreach ($t in $targets) {
  if (Test-Path $t) { Remove-Item $t -Force; Write-Host "已删除：$t" }
}
Write-Host '卸载完成（项目文件与作品数据均未受影响）。'
