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

# Win32 cursor compositing. GDI CopyFromScreen() (BitBlt) never includes the
# mouse pointer, so the captured frames used to show no cursor at all — neither
# the PC user's own pointer nor one moved by remote control (SetCursorPos).
# GetCursorInfo + DrawIconEx paint the live system cursor onto the frame before
# it is scaled, so its size and position match the real desktop. The process is
# also made DPI-aware so screen bounds, captured pixels and cursor coordinates
# are all in physical pixels on scaled displays (125% / 150%).
$cursorSrc = @'
using System;
using System.Runtime.InteropServices;

public static class YcCursor {
  [StructLayout(LayoutKind.Sequential)]
  public struct POINT { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)]
  public struct CURSORINFO { public int cbSize; public int flags; public IntPtr hCursor; public POINT ptScreenPos; }
  [StructLayout(LayoutKind.Sequential)]
  public struct ICONINFO { public bool fIcon; public int xHotspot; public int yHotspot; public IntPtr hbmMask; public IntPtr hbmColor; }

  [DllImport("user32.dll")] public static extern bool GetCursorInfo(ref CURSORINFO pci);
  [DllImport("user32.dll")] public static extern bool GetIconInfo(IntPtr hIcon, out ICONINFO piconinfo);
  [DllImport("user32.dll")] public static extern bool DrawIconEx(IntPtr hdc, int xLeft, int yTop, IntPtr hIcon, int cxWidth, int cyWidth, int istepIfAniCur, IntPtr hbrFlickerFreeDraw, int diFlags);
  [DllImport("gdi32.dll")] public static extern bool DeleteObject(IntPtr hObject);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();

  // Draws the current system cursor at its live position, offset by the
  // captured screen origin. Returns 1 when a visible cursor was drawn.
  public static int Draw(IntPtr hdc, int originX, int originY) {
    CURSORINFO ci = new CURSORINFO();
    ci.cbSize = Marshal.SizeOf(typeof(CURSORINFO));
    if (!GetCursorInfo(ref ci)) return 0;
    if ((ci.flags & 1) == 0) return 0;            // CURSOR_SHOWING
    if (ci.hCursor == IntPtr.Zero) return 0;
    int hotX = 0;
    int hotY = 0;
    ICONINFO ii;
    if (GetIconInfo(ci.hCursor, out ii)) {
      hotX = ii.xHotspot;
      hotY = ii.yHotspot;
      if (ii.hbmMask != IntPtr.Zero) DeleteObject(ii.hbmMask);
      if (ii.hbmColor != IntPtr.Zero) DeleteObject(ii.hbmColor);
    }
    int x = ci.ptScreenPos.X - originX - hotX;
    int y = ci.ptScreenPos.Y - originY - hotY;
    // DI_NORMAL = 0x0003 (image + mask)
    bool ok = DrawIconEx(hdc, x, y, ci.hCursor, 0, 0, 0, IntPtr.Zero, 3);
    return ok ? 1 : 0;
  }

  public static void MakeDpiAware() {
    try { SetProcessDPIAware(); } catch { }
  }
}
'@
try { Add-Type -TypeDefinition $cursorSrc -Language CSharp } catch { }
try { [YcCursor]::MakeDpiAware() } catch { }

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
    # Paint the live mouse cursor (local user and remote-control moves alike).
    try {
      $hdc = $g.GetHdc()
      try { [void][YcCursor]::Draw($hdc, $bounds.X, $bounds.Y) } finally { $g.ReleaseHdc($hdc) }
    } catch { }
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
