# YConnect uninstaller (Phase 10, steps 07, 09).
# Removes: running processes started from the install dir, the per-user Run
# entry, the four firewall rules, the Start Menu shortcut, the install dir and
# (unless -KeepData) %LOCALAPPDATA%\YConnect. Then verifies each one is gone.
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File uninstall.ps1 [-KeepData] [-KeepFirewall] [-Dir <path>]
param(
  [string]$Dir = "",
  [switch]$KeepData,
  [switch]$KeepFirewall
)

$ErrorActionPreference = "Continue"
Set-Location $env:TEMP

if (-not $Dir) { $Dir = Join-Path $env:LOCALAPPDATA "Programs\YConnect" }
$dataDir = Join-Path $env:LOCALAPPDATA "YConnect"
$markerPath = Join-Path $Dir "yconnect-install.json"
if (Test-Path $markerPath) {
  try {
    $m = Get-Content $markerPath -Raw | ConvertFrom-Json
    if ($m.install_dir) { $Dir = [string]$m.install_dir }
    if ($m.data_dir) { $dataDir = [string]$m.data_dir }
  } catch { }
}

$RunKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
$RunName = "YConnect"
$RuleNames = @("YConnect Control", "YConnect UI", "YConnect Discovery", "YConnect Trusted LAN")
$problems = 0

function Test-Elevated {
  try {
    $id = [Security.Principal.WindowsIdentity]::GetCurrent()
    $p = New-Object Security.Principal.WindowsPrincipal($id)
    return $p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  } catch { return $false }
}

Write-Host "Uninstalling YConnect"
Write-Host ("  install dir: " + $Dir)
Write-Host ("  data dir:    " + $dataDir + $(if ($KeepData) { " (kept)" } else { "" }))

# 1. Stop processes started from the install dir: the launcher (YConnect.exe)
#    and its runtime child (spidr.exe gui --payload <exe>), children first.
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

# 2. Per-user autostart entry.
$hadRun = $false
try {
  $v = Get-ItemProperty -Path $RunKey -Name $RunName -ErrorAction SilentlyContinue
  if ($v) { $hadRun = $true; Remove-ItemProperty -Path $RunKey -Name $RunName -ErrorAction SilentlyContinue }
} catch { }
Write-Host ("autostart entry: " + $(if ($hadRun) { "removed (HKCU Run\YConnect)" } else { "not present" }))

# 3. Firewall rules (needs elevation).
if ($KeepFirewall) {
  Write-Host "firewall rules: kept (-KeepFirewall)"
} else {
  foreach ($n in $RuleNames) {
    # show works without elevation, so only try to delete rules that exist.
    $show = & netsh advfirewall firewall show rule "name=$n" 2>&1 | Out-String
    if (-not ($LASTEXITCODE -eq 0 -and $show -match "Rule Name:")) {
      Write-Host ("firewall rule:   absent   " + $n)
      continue
    }
    $out = & netsh advfirewall firewall delete rule "name=$n" 2>&1 | Out-String
    if ($LASTEXITCODE -eq 0) {
      Write-Host ("firewall rule:   removed  " + $n)
    } elseif ($out -match "No rules match") {
      Write-Host ("firewall rule:   absent   " + $n)
    } else {
      Write-Host ("firewall rule:   FAILED   " + $n + " - " + $out.Trim())
      $problems++
    }
  }
}

# 4. Start Menu shortcut.
$lnk = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs\YConnect.lnk"
if (Test-Path $lnk) {
  Remove-Item -Force $lnk -ErrorAction SilentlyContinue
  Write-Host "start menu:      shortcut removed"
} else {
  Write-Host "start menu:      no shortcut"
}

# 5. Data folder.
if ($KeepData) {
  Write-Host ("data folder:     kept at " + $dataDir)
} elseif (Test-Path $dataDir) {
  try {
    Remove-Item -Recurse -Force $dataDir -ErrorAction Stop
    Write-Host ("data folder:     removed " + $dataDir)
  } catch {
    Write-Host ("data folder:     FAILED to remove " + $dataDir + " - " + $_.Exception.Message)
    $problems++
  }
} else {
  Write-Host "data folder:     not present"
}

# 6. Install folder (the script itself is already in memory; files can go).
if (Test-Path $Dir) {
  for ($try = 0; $try -lt 6; $try++) {
    try { Remove-Item -Recurse -Force $Dir -ErrorAction Stop; break } catch { Start-Sleep -Milliseconds 700 }
  }
}

# 7. Verify everything is gone.
Write-Host ""
Write-Host "Verification:"
function Report([string]$Label, [bool]$Gone, [string]$Detail) {
  if ($Gone) { Write-Host ("  OK    " + $Label + " (" + $Detail + ")") }
  else { Write-Host ("  LEFT  " + $Label + " (" + $Detail + ")"); $script:problems++ }
}

Report "install folder" (-not (Test-Path $Dir)) $Dir
$runLeft = $false
try { if (Get-ItemProperty -Path $RunKey -Name $RunName -ErrorAction SilentlyContinue) { $runLeft = $true } } catch { }
Report "HKCU Run entry" (-not $runLeft) "HKCU\Software\Microsoft\Windows\CurrentVersion\Run\YConnect"
if (-not $KeepFirewall) {
  foreach ($n in $RuleNames) {
    $out = & netsh advfirewall firewall show rule "name=$n" 2>&1 | Out-String
    $present = ($LASTEXITCODE -eq 0 -and $out -match "Rule Name:")
    Report ("firewall " + $n) (-not $present) $(if ($present) { "still present" } else { "absent" })
  }
}
if ($KeepData) {
  Write-Host ("  KEPT  data folder (" + $dataDir + ")")
} else {
  Report "data folder" (-not (Test-Path $dataDir)) $dataDir
}
$lnkLeft = Test-Path $lnk
Report "start menu shortcut" (-not $lnkLeft) $lnk

Write-Host ""
if ($problems -eq 0) {
  Write-Host "YConnect uninstalled cleanly - no service, firewall rule, Run entry, shortcut, app folder or data left behind."
  exit 0
}
Write-Host ("Uninstall finished with " + $problems + " item(s) left behind (see LEFT/FAILED above).")
if (-not (Test-Elevated)) {
  Write-Host "Firewall rules need administrator rights: re-run this script from an elevated PowerShell to remove them."
}
exit 1
