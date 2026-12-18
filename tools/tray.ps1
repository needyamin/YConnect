# YConnect system tray helper (Windows).
#
# Spid3r's GUI runtime has no tray API, so the app spawns this hidden
# PowerShell/WinForms process next to its window. It owns the notification-area
# icon and stays in sync with the app through tiny flag files in the data
# folder (no socket, no port, nothing on the network):
#
#   tray.quit  the app's watcher consumes it and runs the normal quit path
#              (clean shutdown); the posted WM_CLOSE below is only a fallback
#   tray.show  a second launch asks the running copy to show its window
#   tray.log   last helper events (diagnostics only, never required)
#
# Minimizing or closing the window leaves it iconic. The timer below hides it
# from the taskbar (SW_HIDE) so the node keeps running in the tray only:
# servers, discovery and transfers are untouched. "Open YConnect" (or a click
# on the icon) restores it; "Quit YConnect" writes tray.quit so the app shuts
# its servers down cleanly, and stops the process itself if the app has not
# closed after 10 s. When the app process exits for any reason the icon
# disappears and this helper exits too.
#
# ASCII only: Windows PowerShell 5.1 reads BOM-less scripts as ANSI.

param(
  [Parameter(Mandatory = $true)][int]$AppPid,
  [Parameter(Mandatory = $true)][string]$DataHome,
  [string]$Icon = '',
  [string]$Title = 'YConnect',
  [int]$Port = 47880
)

$ErrorActionPreference = 'Stop'
$script:logPath = Join-Path $DataHome 'tray.log'

function Write-Log([string]$line) {
  try {
    if ((Test-Path -LiteralPath $script:logPath) -and ((Get-Item -LiteralPath $script:logPath).Length -gt 16384)) {
      Remove-Item -LiteralPath $script:logPath -Force -ErrorAction SilentlyContinue
    }
    Add-Content -LiteralPath $script:logPath -Value ((Get-Date).ToString('yyyy-MM-dd HH:mm:ss') + ' ' + $line) -Encoding ASCII -ErrorAction SilentlyContinue
  } catch { }
}

try {
  Add-Type -AssemblyName System.Windows.Forms
  Add-Type -AssemblyName System.Drawing

  $native = @"
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class YCTrayNative {
    public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumProc proc, IntPtr lParam);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr hWnd, StringBuilder sb, int max);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowTextLength(IntPtr hWnd);

    [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] private static extern bool ShowWindow(IntPtr hWnd, int cmd);
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] private static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr w, IntPtr l);

    // Top-level Spid3r webview window of the app process: the one whose class
    // is "Window Class" and that has a title, visible or not. Falls back to
    // any titled top-level window of that process (never the IME helpers).
    public static IntPtr FindAppWindow(uint pid) {
        IntPtr exact = IntPtr.Zero;
        IntPtr fallback = IntPtr.Zero;
        EnumWindows(delegate(IntPtr h, IntPtr l) {
            uint wp;
            GetWindowThreadProcessId(h, out wp);
            if (wp != pid) return true;
            if (GetWindowTextLength(h) <= 0) return true;
            StringBuilder sb = new StringBuilder(256);
            GetClassName(h, sb, 256);
            string cls = sb.ToString();
            if (cls == "Window Class") { exact = h; return false; }
            if (cls != "IME" && cls != "MSCTFIME UI" && fallback == IntPtr.Zero) fallback = h;
            return true;
        }, IntPtr.Zero);
        return exact != IntPtr.Zero ? exact : fallback;
    }

    public static void ShowApp(IntPtr h) {
        if (IsIconic(h)) ShowWindow(h, 9);   // SW_RESTORE
        ShowWindow(h, 5);                    // SW_SHOW
        SetForegroundWindow(h);
    }

    public static void HideApp(IntPtr h) {
        ShowWindow(h, 0);                    // SW_HIDE (gone from taskbar and Alt-Tab)
    }

    public static void CloseApp(IntPtr h) {
        PostMessage(h, 0x0010, IntPtr.Zero, IntPtr.Zero);   // WM_CLOSE
    }
}
"@
  Add-Type -TypeDefinition $native

  function Get-LanAddress {
    try {
      foreach ($ni in [System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()) {
        if ($ni.OperationalStatus -ne [System.Net.NetworkInformation.OperationalStatus]::Up) { continue }
        if ($ni.NetworkInterfaceType -eq [System.Net.NetworkInformation.NetworkInterfaceType]::Loopback) { continue }
        foreach ($ua in $ni.GetIPProperties().UnicastAddresses) {
          if ($ua.Address.AddressFamily -eq [System.Net.Sockets.AddressFamily]::InterNetwork) {
            return $ua.Address.ToString()
          }
        }
      }
    } catch { }
    return ''
  }

  $script:iconObj = $null
  if ($Icon -ne '' -and (Test-Path -LiteralPath $Icon)) {
    try { $script:iconObj = New-Object System.Drawing.Icon($Icon) } catch { $script:iconObj = $null }
  }
  if ($null -eq $script:iconObj) { $script:iconObj = [System.Drawing.SystemIcons]::Application }

  $lan = Get-LanAddress
  $tip = $Title + ' - running in the background'
  if ($lan -ne '') { $tip = $Title + ' - http://' + $lan + ':' + $Port }
  if ($tip.Length -gt 63) { $tip = $tip.Substring(0, 63) }

  $statusText = 'Running in the background'
  if ($lan -ne '') { $statusText = 'Running - http://' + $lan + ':' + $Port }

  $script:menu = New-Object System.Windows.Forms.ContextMenuStrip
  $statusItem = New-Object System.Windows.Forms.ToolStripMenuItem
  $statusItem.Text = $statusText
  $statusItem.Enabled = $false
  $openItem = New-Object System.Windows.Forms.ToolStripMenuItem
  $openItem.Text = 'Open ' + $Title
  try { $openItem.Font = New-Object System.Drawing.Font($openItem.Font, [System.Drawing.FontStyle]::Bold) } catch { }
  $openItem.Add_Click({ Show-App })
  $sep = New-Object System.Windows.Forms.ToolStripSeparator
  $quitItem = New-Object System.Windows.Forms.ToolStripMenuItem
  $quitItem.Text = 'Quit ' + $Title
  $quitItem.Add_Click({ Request-Quit })
  [void]$script:menu.Items.Add($statusItem)
  [void]$script:menu.Items.Add($openItem)
  [void]$script:menu.Items.Add($sep)
  [void]$script:menu.Items.Add($quitItem)

  $script:notify = New-Object System.Windows.Forms.NotifyIcon
  $script:notify.Icon = $script:iconObj
  $script:notify.Text = $tip
  $script:notify.ContextMenuStrip = $script:menu
  $script:notify.Visible = $true
  $script:notify.Add_MouseClick({
    param($sender, $e)
    if ($e.Button -eq [System.Windows.Forms.MouseButtons]::Left) { Show-App }
  })

  $script:hwnd = [IntPtr]::Zero
  $script:hidden = $false
  $script:balloon = $false
  $script:quitRequested = $false
  $script:quitAt = [DateTime]::MinValue
  $script:proc = $null

  function Find-AppWindow {
    if ($script:hwnd -ne [IntPtr]::Zero -and [YCTrayNative]::IsWindow($script:hwnd)) { return $script:hwnd }
    $script:hwnd = [YCTrayNative]::FindAppWindow([uint32]$AppPid)
    return $script:hwnd
  }

  function Show-App {
    $h = Find-AppWindow
    if ($h -eq [IntPtr]::Zero) { return }
    [YCTrayNative]::ShowApp($h)
    $script:hidden = $false
    Write-Log 'show window'
  }

  function Request-Quit {
    $h = Find-AppWindow
    try {
      Set-Content -LiteralPath (Join-Path $DataHome 'tray.quit') -Value 'quit' -Encoding ASCII -ErrorAction Stop
    } catch {
      Write-Log ('quit flag failed: ' + $_.Exception.Message)
    }
    $script:quitRequested = $true
    $script:quitAt = Get-Date
    # The app polls tray.quit and runs its normal quit path; WM_CLOSE is just
    # a fallback for runtimes that honour it (the window thread is the only
    # place the close can happen).
    if ($h -ne [IntPtr]::Zero) { [YCTrayNative]::CloseApp($h) }
    Write-Log 'quit requested'
  }

  function Close-Tray {
    try { $script:timer.Stop() } catch { }
    try { Remove-Item -LiteralPath (Join-Path $DataHome 'tray.quit') -Force -ErrorAction SilentlyContinue } catch { }
    try { $script:notify.Visible = $false } catch { }
    try { $script:notify.Dispose() } catch { }
    Write-Log 'exit'
    [System.Windows.Forms.Application]::Exit()
  }

  $script:timer = New-Object System.Windows.Forms.Timer
  $script:timer.Interval = 150
  $script:timer.Add_Tick({
    try {
      if ($null -eq $script:proc) { $script:proc = [System.Diagnostics.Process]::GetProcessById($AppPid) }
      if ($script:proc.HasExited) { Close-Tray; return }
    } catch { Close-Tray; return }

    $h = Find-AppWindow
    if ($h -ne [IntPtr]::Zero) {
      if ([YCTrayNative]::IsIconic($h)) {
        # Minimized (minimize button, close button with close_to_background,
        # or --minimized at login): drop it from the taskbar, keep it running.
        if ([YCTrayNative]::IsWindowVisible($h)) {
          [YCTrayNative]::HideApp($h)
          Write-Log 'hidden from taskbar'
        }
        if (-not $script:hidden) {
          $script:hidden = $true
          if (-not $script:balloon) {
            $script:balloon = $true
            try {
              $script:notify.ShowBalloonTip(3000, ($Title + ' is still running'), 'Click the tray icon to open the window. Phones stay connected while it is hidden.', [System.Windows.Forms.ToolTipIcon]::Info)
            } catch { }
          }
        }
      } else {
        $script:hidden = $false
      }
    }

    # A second launch asks the running copy to come back to the front.
    $showFlag = Join-Path $DataHome 'tray.show'
    if (Test-Path -LiteralPath $showFlag) {
      Remove-Item -LiteralPath $showFlag -Force -ErrorAction SilentlyContinue
      Show-App
    }

    # A quit request may also arrive as the bare tray.quit flag (the app
    # watcher leaves it in place). Start the timeout here if Request-Quit did
    # not already run.
    $quitFlag = Join-Path $DataHome 'tray.quit'
    if (-not $script:quitRequested -and (Test-Path -LiteralPath $quitFlag)) {
      $script:quitRequested = $true
      $script:quitAt = Get-Date
      Write-Log 'quit flag seen'
    }

    # Quit requested but the app is still here after 10 s (the webview is not
    # answering, or the node is wedged): stop the process ourselves so the
    # menu item always works, and drop the instance lock if it still points
    # at this node. A normal quit closes in well under a second.
    if ($script:quitRequested -and ((Get-Date) - $script:quitAt).TotalSeconds -gt 10) {
      $script:quitRequested = $false
      Write-Log 'quit timed out - stopping the app'
      try { Stop-Process -Id $AppPid -Force -ErrorAction Stop } catch { }
      try {
        $lockFile = Join-Path $DataHome 'instance.lock'
        if (Test-Path -LiteralPath $lockFile) {
          $owner = (Get-Content -LiteralPath $lockFile -ErrorAction SilentlyContinue | Select-Object -First 1)
          if ($null -ne $owner -and ([string]$owner).Trim() -eq [string]$AppPid) {
            Remove-Item -LiteralPath $lockFile -Force -ErrorAction SilentlyContinue
          }
        }
      } catch { }
      Remove-Item -LiteralPath $quitFlag -Force -ErrorAction SilentlyContinue
    }
  })
  $script:timer.Start()

  Write-Log ('start app=' + $AppPid + ' helper=' + $PID + ' hidden-window-helper')
  [System.Windows.Forms.Application]::Run()
} catch {
  Write-Log ('fatal: ' + $_.Exception.Message)
  try { [System.Windows.Forms.Application]::Exit() } catch { }
  exit 1
}
