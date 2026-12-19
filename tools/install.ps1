# YConnect per-user installer (Phase 10, steps 07, 09).
# No administrator rights needed: installs under %LOCALAPPDATA%\Programs\YConnect
# and keeps data in %LOCALAPPDATA%\YConnect. Firewall rules DO need elevation;
# without it the install still succeeds and Settings > Windows Firewall >
# "Add rules" (or tools\firewall.ps1 add from an elevated prompt) finishes it.
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File install.ps1 [-Dir <path>] [-NoFirewall]
#                                                         [-NoTrustedLan] [-Autostart] [-NoStartMenu]
# Trusted LAN mode is on by default (plain WS 47802); the firewall rules added
# at install include the :47802 rule unless -NoTrustedLan is passed. -TrustedLan
# is still accepted for older scripts and matches the default.
param(
  [string]$Dir = "",
  [string]$Source = "",
  [switch]$NoFirewall,
  [switch]$TrustedLan,
  [switch]$NoTrustedLan,
  [switch]$Autostart,
  [switch]$NoStartMenu
)

$ErrorActionPreference = "Stop"

if (-not $Source) {
  if (Test-Path (Join-Path $PSScriptRoot "YConnect.exe")) { $Source = $PSScriptRoot }
  elseif (Test-Path (Join-Path (Split-Path -Parent $PSScriptRoot) "YConnect.exe")) { $Source = Split-Path -Parent $PSScriptRoot }
  else { throw "YConnect.exe not found next to this script. Extract the release zip and run install.ps1 from that folder." }
}
if (-not $Dir) { $Dir = Join-Path $env:LOCALAPPDATA "Programs\YConnect" }
$dataDir = Join-Path $env:LOCALAPPDATA "YConnect"

$required = @("YConnect.exe", "index.html", "ui\desktop\index.html", "ui\mobile\index.html", "tools\make-cert.ps1", "tools\https-cert.ps1", "tools\firewall.ps1", "tools\fix-network.ps1", "tools\tray.ps1", "bin\yconnect-input.exe")
foreach ($rel in $required) {
  if (-not (Test-Path (Join-Path $Source $rel))) { throw ("Package is incomplete: missing " + $rel + " in " + $Source) }
}

function Test-Elevated {
  try {
    $id = [Security.Principal.WindowsIdentity]::GetCurrent()
    $p = New-Object Security.Principal.WindowsPrincipal($id)
    return $p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  } catch { return $false }
}

Write-Host ("Installing YConnect")
Write-Host ("  from: " + $Source)
Write-Host ("  to:   " + $Dir)

# Stop an older copy running from the target folder so files can be replaced.
# The bundled launcher runs a runtime child (spidr.exe gui --payload <exe>) that
# holds the install files open, so both are stopped, children first.
function Stop-YConnectUnder([string]$Root) {
  for ($pass = 0; $pass -lt 4; $pass++) {
    $all = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue
    $targets = @()
    foreach ($p in $all) {
      if ($p.Name -eq "YConnect.exe" -and $p.ExecutablePath -like ($Root + "*")) { $targets += $p }
      elseif ($p.Name -like "spid*" -and $p.CommandLine -like ("*--payload*" + $Root + "*")) { $targets += $p }
    }
    if ($targets.Count -eq 0) { return }
    foreach ($p in ($targets | Where-Object { $_.Name -like "spid*" })) {
      Write-Host ("  stopping pid " + $p.ProcessId + " (" + $p.Name + ", runtime child)")
      Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
    }
    foreach ($p in ($targets | Where-Object { $_.Name -eq "YConnect.exe" })) {
      Write-Host ("  stopping pid " + $p.ProcessId + " (" + $p.Name + ")")
      Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
    }
    Start-Sleep -Milliseconds 500
  }
}
Stop-YConnectUnder $Dir

New-Item -ItemType Directory -Force $Dir | Out-Null
Copy-Item (Join-Path $Source "YConnect.exe") (Join-Path $Dir "YConnect.exe") -Force
Copy-Item (Join-Path $Source "index.html") (Join-Path $Dir "index.html") -Force
foreach ($d in @("ui", "tools", "bin")) {
  $dst = Join-Path $Dir $d
  if (Test-Path $dst) { Remove-Item -Recurse -Force $dst }
  Copy-Item -Recurse -Force (Join-Path $Source $d) $dst
}
foreach ($f in @("install.ps1", "uninstall.ps1", "README.md", "SECURITY.md", "TROUBLESHOOTING.md", "VERSION.txt")) {
  if (Test-Path (Join-Path $Source $f)) { Copy-Item (Join-Path $Source $f) (Join-Path $Dir $f) -Force }
}

$version = "0.0.0"
$verFile = Join-Path $Dir "VERSION.txt"
if (Test-Path $verFile) {
  $first = (Get-Content $verFile -TotalCount 1)
  if ($first -match 'YConnect\s+(\S+)') { $version = $Matches[1] }
}

# Install marker: switches data to %LOCALAPPDATA%\YConnect and tells the app it
# was installed (not a dev checkout).
$marker = @{
  product      = "YConnect"
  version      = $version
  installed_at = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
  install_dir  = $Dir
  data_dir     = $dataDir
  source       = $Source
}
$marker | ConvertTo-Json | Set-Content -Path (Join-Path $Dir "yconnect-install.json") -Encoding ascii

# Firewall rules (private profile only). Elevation is optional: report clearly.
if (-not $NoFirewall) {
  Write-Host "Firewall rules (private profile only):"
  $fwArgs = @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", (Join-Path $Dir "tools\firewall.ps1"), "add")
  if ($NoTrustedLan) { $fwArgs += "-NoTrustedLan" } else { $fwArgs += "-TrustedLan" }
  & powershell.exe @fwArgs
  $fwExit = $LASTEXITCODE
  if ($fwExit -eq 2) {
    Write-Host "  NOTE: not elevated - rules were NOT added. Run tools\firewall.ps1 add from an administrator"
    Write-Host "        PowerShell, or open YConnect > Settings > Windows Firewall > Add rules."
  } elseif ($fwExit -ne 0) {
    Write-Host "  NOTE: some firewall rules could not be added (see above). Add them from Settings."
  }
} else {
  Write-Host "Firewall rules: skipped (-NoFirewall)"
}

# Optional per-user autostart (HKCU Run, launches --minimized).
if ($Autostart) {
  $runCmd = '"' + (Join-Path $Dir "YConnect.exe") + '" --minimized'
  Set-ItemProperty -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run" -Name "YConnect" -Value $runCmd -Type String
  Write-Host ("Autostart: on (HKCU Run\\YConnect = " + $runCmd + ")")
} else {
  Write-Host "Autostart: off (enable later in Settings > Start with Windows)"
}

# Start Menu shortcut.
if (-not $NoStartMenu) {
  $lnk = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs\YConnect.lnk"
  try {
    $ws = New-Object -ComObject WScript.Shell
    $sc = $ws.CreateShortcut($lnk)
    $sc.TargetPath = Join-Path $Dir "YConnect.exe"
    $sc.WorkingDirectory = $Dir
    $sc.IconLocation = (Join-Path $Dir "YConnect.exe") + ",0"
    $sc.Description = "YConnect - private LAN mesh for files, remote control, and power"
    $sc.Save()
    Write-Host ("Start Menu shortcut: " + $lnk)
  } catch {
    Write-Host ("Start Menu shortcut skipped: " + $_.Exception.Message)
  }
}

Write-Host ""
Write-Host ("Installed YConnect " + $version + " to " + $Dir)
Write-Host ("Data folder (created on first launch): " + $dataDir)
Write-Host ("Launch: " + (Join-Path $Dir "YConnect.exe"))
Write-Host "Trusted LAN mode: on by default (plain WS :47802; turn it off in Settings > Trusted LAN mode)."
Write-Host "First launch generates the TLS certificate (tools\make-cert.ps1, current user only)."
Write-Host ("Uninstall: " + (Join-Path $Dir "uninstall.ps1") + "   (add -KeepData to keep devices/transfers)")
exit 0
