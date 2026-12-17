param(
  [string]$Out = "data\screen\frame.jpg",
  [int]$Width = 1280,
  [int]$Height = 720
)

# Persistent screen-capture worker for YConnect screen view (Phase 9, step 01).
# One process stays alive and captures on demand over stdin/stdout lines:
#   node -> worker : grab
#   node -> worker : quit   (or EOF)
#   worker -> node : ready <screenW>x<screenH>
#   worker -> node : ok <bytes> <capture_ms>
#   worker -> node : locked          (lock screen / LogonUI detected: no capture)
#   worker -> node : err <message>
# The frame is written to -Out as JPEG (scaled to Width x Height). The node
# reads the bytes immediately after "ok" and deletes the file again.
# Saved with the default JPEG encoder: the custom EncoderParameters quality
# path is blocked by AMSI heuristics on some Windows machines.

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Windows.Forms, System.Drawing

$dir = Split-Path -Parent $Out
if ($dir -and -not (Test-Path -LiteralPath $dir)) {
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
}

$bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$sw = [int]$bounds.Width
$sh = [int]$bounds.Height
if ($sw -lt 1) { $sw = 1 }
if ($sh -lt 1) { $sh = 1 }

function Test-Locked {
  # LogonUI.exe only runs while the lock screen / secure desktop is active.
  # (LockApp.exe stays resident even when unlocked, so it is not a signal.)
  try {
    if ([System.Diagnostics.Process]::GetProcessesByName("LogonUI").Length -gt 0) { return $true }
  } catch { }
  return $false
}

function Grab-Frame {
  $t0 = [System.Diagnostics.Stopwatch]::StartNew()
  $full = New-Object System.Drawing.Bitmap $sw, $sh
  $g = [System.Drawing.Graphics]::FromImage($full)
  try {
    $g.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
  } finally {
    $g.Dispose()
  }
  if ($sw -eq $Width -and $sh -eq $Height) {
    $target = $full
  } else {
    $target = New-Object System.Drawing.Bitmap $Width, $Height
    $tg = [System.Drawing.Graphics]::FromImage($target)
    $tg.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBilinear
    $tg.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $tg.DrawImage($full, 0, 0, $Width, $Height)
    $tg.Dispose()
    $full.Dispose()
  }
  try {
    $target.Save($Out, [System.Drawing.Imaging.ImageFormat]::Jpeg)
  } finally {
    $target.Dispose()
  }
  $t0.Stop()
  $bytes = (Get-Item -LiteralPath $Out).Length
  return "ok $bytes $([int]$t0.ElapsedMilliseconds)"
}

[Console]::Out.WriteLine("ready $($sw)x$($sh)")
[Console]::Out.Flush()

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  $cmd = $line.Trim().ToLower()
  if ($cmd -eq "") { continue }
  if ($cmd -eq "quit" -or $cmd -eq "exit") { break }
  if ($cmd -eq "grab") {
    try {
      if (Test-Locked) {
        [Console]::Out.WriteLine("locked")
      } else {
        [Console]::Out.WriteLine((Grab-Frame))
      }
    } catch {
      $msg = $_.Exception.Message -replace "[\r\n]+", " "
      [Console]::Out.WriteLine("err $msg")
    }
    [Console]::Out.Flush()
    continue
  }
  [Console]::Out.WriteLine("err unknown_command")
  [Console]::Out.Flush()
}
