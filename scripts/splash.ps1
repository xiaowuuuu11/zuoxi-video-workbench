param([int]$Port = 8765, [switch]$NoBrowser)
# 左西视频工作台 · 桌面启动页（Windows 自带 WPF，零依赖）
# 流程：检查环境 → 等本地服务就绪 → 等即梦 CLI 连通 → 打开工作台页面后自动淡出关闭
# 兜底：WPF 初始化失败时直接打开浏览器，绝不挡住用户进入页面
$ErrorActionPreference = 'Stop'

$Root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$Url  = "http://127.0.0.1:$Port/"

try {
  Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase
  Add-Type -AssemblyName System.Net.Http
} catch { Start-Process $Url; exit }

$xaml = @"
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        Width="440" Height="310" WindowStyle="None" AllowsTransparency="True"
        Background="Transparent" ResizeMode="NoResize" Topmost="True"
        WindowStartupLocation="CenterScreen" ShowInTaskbar="False">
  <Border x:Name="RootBorder" CornerRadius="14" Background="#FDFBF6" BorderBrush="#EAD9B8" BorderThickness="1" Padding="26,22,26,20">
    <Grid>
      <Grid.RowDefinitions>
        <RowDefinition Height="Auto"/>
        <RowDefinition Height="*"/>
        <RowDefinition Height="Auto"/>
      </Grid.RowDefinitions>
      <Grid Grid.Row="0">
        <StackPanel Orientation="Horizontal">
          <Grid Width="40" Height="40" Margin="0,0,12,0">
            <Ellipse Fill="#B98A3E"/>
            <TextBlock Text="左" Foreground="White" FontSize="18" FontWeight="Bold"
                       HorizontalAlignment="Center" VerticalAlignment="Center"/>
          </Grid>
          <StackPanel VerticalAlignment="Center">
            <TextBlock Text="左西视频工作台" FontSize="19" FontWeight="SemiBold" Foreground="#3A3226"/>
            <TextBlock Text="小吴 · Wu Studio" FontSize="11.5" Foreground="#9A8F7A" Margin="0,2,0,0"/>
          </StackPanel>
        </StackPanel>
        <Button x:Name="CloseBtn" Content="✕" Width="28" Height="28" HorizontalAlignment="Right" VerticalAlignment="Top"
                Background="Transparent" BorderThickness="0" Foreground="#B0A794" FontSize="13" Cursor="Hand"/>
      </Grid>
      <StackPanel Grid.Row="1" Margin="6,20,0,0">
        <Grid Margin="0,7,0,0">
          <Grid.ColumnDefinitions><ColumnDefinition Width="24"/><ColumnDefinition Width="Auto"/><ColumnDefinition Width="*"/></Grid.ColumnDefinitions>
          <TextBlock x:Name="G1" Text="●" FontSize="11" Foreground="#C9C0AE" HorizontalAlignment="Center" VerticalAlignment="Center"/>
          <TextBlock x:Name="T1" Grid.Column="1" Text="检查运行环境" FontSize="13" Foreground="#6E6553" VerticalAlignment="Center"/>
          <TextBlock x:Name="N1" Grid.Column="2" Text="" FontSize="11.5" Foreground="#B0A794" Margin="14,0,0,0" VerticalAlignment="Center"/>
        </Grid>
        <Grid Margin="0,7,0,0">
          <Grid.ColumnDefinitions><ColumnDefinition Width="24"/><ColumnDefinition Width="Auto"/><ColumnDefinition Width="*"/></Grid.ColumnDefinitions>
          <TextBlock x:Name="G2" Text="●" FontSize="11" Foreground="#C9C0AE" HorizontalAlignment="Center" VerticalAlignment="Center"/>
          <TextBlock x:Name="T2" Grid.Column="1" Text="启动本地服务" FontSize="13" Foreground="#6E6553" VerticalAlignment="Center"/>
          <TextBlock x:Name="N2" Grid.Column="2" Text="" FontSize="11.5" Foreground="#B0A794" Margin="14,0,0,0" VerticalAlignment="Center"/>
        </Grid>
        <Grid Margin="0,7,0,0">
          <Grid.ColumnDefinitions><ColumnDefinition Width="24"/><ColumnDefinition Width="Auto"/><ColumnDefinition Width="*"/></Grid.ColumnDefinitions>
          <TextBlock x:Name="G3" Text="●" FontSize="11" Foreground="#C9C0AE" HorizontalAlignment="Center" VerticalAlignment="Center"/>
          <TextBlock x:Name="T3" Grid.Column="1" Text="连接即梦短剧 CLI" FontSize="13" Foreground="#6E6553" VerticalAlignment="Center"/>
          <TextBlock x:Name="N3" Grid.Column="2" Text="" FontSize="11.5" Foreground="#B0A794" Margin="14,0,0,0" VerticalAlignment="Center"/>
        </Grid>
        <Grid Margin="0,7,0,0">
          <Grid.ColumnDefinitions><ColumnDefinition Width="24"/><ColumnDefinition Width="Auto"/><ColumnDefinition Width="*"/></Grid.ColumnDefinitions>
          <TextBlock x:Name="G4" Text="●" FontSize="11" Foreground="#C9C0AE" HorizontalAlignment="Center" VerticalAlignment="Center"/>
          <TextBlock x:Name="T4" Grid.Column="1" Text="打开工作台" FontSize="13" Foreground="#6E6553" VerticalAlignment="Center"/>
          <TextBlock x:Name="N4" Grid.Column="2" Text="" FontSize="11.5" Foreground="#B0A794" Margin="14,0,0,0" VerticalAlignment="Center"/>
        </Grid>
      </StackPanel>
      <ProgressBar x:Name="Progress" Grid.Row="2" Height="4" IsIndeterminate="True"
                   Foreground="#B98A3E" Background="#EFE8D8" BorderThickness="0" Margin="4,16,0,0"/>
    </Grid>
  </Border>
</Window>
"@

try { $window = [Windows.Markup.XamlReader]::Parse($xaml) } catch { Start-Process $Url; exit }

$G = @{}; $T = @{}; $N = @{}
1..4 | ForEach-Object {
  $G[$_] = $window.FindName("G$_")
  $T[$_] = $window.FindName("T$_")
  $N[$_] = $window.FindName("N$_")
}
$progress  = $window.FindName('Progress')
$closeBtn  = $window.FindName('CloseBtn')
$rootArea  = $window.FindName('RootBorder')

$bc = New-Object Windows.Media.BrushConverter
function Brush([string]$hex) { $script:bc.ConvertFromString($hex) }

function Start-Spin($el) {
  try {
    $rt = New-Object Windows.Media.RotateTransform
    $el.RenderTransformOrigin = New-Object Windows.Point(0.5, 0.5)
    $el.RenderTransform = $rt
    $anim = New-Object Windows.Media.Animation.DoubleAnimation(0, 360, (New-Object Windows.Duration([TimeSpan]::FromSeconds(0.9))))
    $anim.RepeatBehavior = [Windows.Media.Animation.RepeatBehavior]::Forever
    $rt.BeginAnimation([Windows.Media.RotateTransform]::AngleProperty, $anim)
  } catch {}
}
function Stop-Spin($el) { try { $el.RenderTransform = $null } catch {} }

function Set-Step([int]$i, [string]$state, [string]$note = '') {
  $glyph = $script:G[$i]; $t = $script:T[$i]; $n = $script:N[$i]
  switch ($state) {
    'done'   { Stop-Spin $glyph; $glyph.Text = '✓'; $glyph.FontWeight = 'Bold'; $glyph.Foreground = Brush '#B98A3E'; $t.Foreground = Brush '#3A3226' }
    'active' { $glyph.Text = '◐'; $glyph.FontWeight = 'Normal'; $glyph.Foreground = Brush '#B98A3E'; $t.Foreground = Brush '#3A3226'; Start-Spin $glyph }
    'warn'   { Stop-Spin $glyph; $glyph.Text = '!'; $glyph.FontWeight = 'Bold'; $glyph.Foreground = Brush '#C79A3B'; $t.Foreground = Brush '#6E6553' }
    'err'    { Stop-Spin $glyph; $glyph.Text = '✕'; $glyph.FontWeight = 'Bold'; $glyph.Foreground = Brush '#C0564A'; $t.Foreground = Brush '#6E6553' }
    default  { Stop-Spin $glyph; $glyph.Text = '●'; $glyph.FontWeight = 'Normal'; $glyph.Foreground = Brush '#C9C0AE'; $t.Foreground = Brush '#6E6553' }
  }
  $n.Text = $note
}

$closeBtn.Add_Click({ $script:timer.Stop(); $window.Close() })
$rootArea.Add_MouseLeftButtonDown({ try { $window.DragMove() } catch {} })

function Test-AppPort {
  try {
    $client = New-Object System.Net.Sockets.TcpClient
    $async = $client.BeginConnect('127.0.0.1', $Port, $null, $null)
    $connected = $async.AsyncWaitHandle.WaitOne(400)
    if ($connected -and $client.Connected) { $client.EndConnect($async); $client.Close(); return $true }
    $client.Close(); return $false
  } catch { return $false }
}

$http = New-Object System.Net.Http.HttpClient
$http.Timeout = [TimeSpan]::FromSeconds(3)

$script:phase = 1     # 1=等服务 2=等CLI 3=开页面 4=淡出 0=出错停住
$script:t0 = [DateTime]::Now
$script:t1 = $script:t0
$script:t2 = $script:t0

Set-Step 1 'done'
Set-Step 2 'active'

$script:timer = New-Object Windows.Threading.DispatcherTimer
$script:timer.Interval = [TimeSpan]::FromMilliseconds(400)

$script:timer.Add_Tick({
  try {
    switch ($script:phase) {
      1 {
        if (Test-AppPort) {
          Set-Step 2 'done'
          Set-Step 3 'active'
          $script:phase = 2; $script:t1 = [DateTime]::Now
        } elseif ((Get-Date) - $script:t0 -gt [TimeSpan]::FromSeconds(45)) {
          Set-Step 2 'err' '启动超时，请回到启动窗口查看日志'
          $script:phase = 0
        }
      }
      2 {
        $ok = $false; $cli = $false
        try {
          $body = $http.GetStringAsync("$Url/api/story/meta").Result
          $meta = $body | ConvertFrom-Json
          $ok = $true
          $cli = [bool]($meta.novel -and $meta.novel.installed)
        } catch {}
        if ($ok) {
          if ($cli) { Set-Step 3 'done' } else { Set-Step 3 'warn' 'CLI 暂未就绪，可稍后在页面重试' }
          Set-Step 4 'active'
          $script:phase = 3
        } elseif ((Get-Date) - $script:t1 -gt [TimeSpan]::FromSeconds(60)) {
          Set-Step 3 'warn' 'CLI 检查超时，先进入页面'
          Set-Step 4 'active'
          $script:phase = 3
        }
      }
      3 {
        if (!$NoBrowser) {
          # 优先 Edge/Chrome 应用模式：独立窗口、无地址栏、任务栏独立图标，桌面软件观感
          $opened = $false
          foreach ($exe in @('msedge.exe', 'chrome.exe')) {
            try {
              $exePath = (Get-ItemProperty "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\$exe" -ErrorAction SilentlyContinue).'(default)'
              if ($exePath -and (Test-Path $exePath)) { Start-Process $exePath -ArgumentList "--app=$Url"; $opened = $true; break }
            } catch {}
          }
          if (!$opened) { Start-Process $Url }
        }
        Set-Step 4 'done'
        $progress.IsIndeterminate = $false
        $progress.Value = 100
        $script:phase = 4; $script:t2 = [DateTime]::Now
      }
      4 {
        if ((Get-Date) - $script:t2 -gt [TimeSpan]::FromMilliseconds(700)) {
          $script:timer.Stop()
          try {
            $anim = New-Object Windows.Media.Animation.DoubleAnimation(1, 0, (New-Object Windows.Duration([TimeSpan]::FromMilliseconds(280))))
            $anim.Add_Completed({ $window.Close() })
            $window.BeginAnimation([Windows.Media.Animation]::OpacityProperty, $anim)
          } catch { $window.Close() }
        }
      }
    }
  } catch {}
})

$script:timer.Start()
$window.ShowDialog() | Out-Null
