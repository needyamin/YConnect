# YConnect firewall rules (Phase 10, step 01).
# Private profile only - never the public profile. Rule names are fixed so the
# uninstaller can delete exactly these four.
#
# Usage (elevated for add/remove):
#   powershell -ExecutionPolicy Bypass -File tools\firewall.ps1 status
#   powershell -ExecutionPolicy Bypass -File tools\firewall.ps1 add [-NoTrustedLan]
#   powershell -ExecutionPolicy Bypass -File tools\firewall.ps1 remove
# "add" installs all four rules: Trusted LAN mode is on by default, so the
# :47802 rule is included unless -NoTrustedLan is passed (-TrustedLan is still
# accepted for older scripts and means the same as the default).
param(
  [Parameter(Position = 0)]
  [ValidateSet("status", "add", "remove")]
  [string]$Action = "status",
  [switch]$TrustedLan,
  [switch]$NoTrustedLan
)

$ErrorActionPreference = "Continue"

$Rules = @(
  @{ Name = "YConnect Control";     Protocol = "TCP"; Port = "47800-47801"; Purpose = "Control (TLS/WSS) and bulk transfer (TLS)" },
  @{ Name = "YConnect UI";          Protocol = "TCP"; Port = "47880-47881"; Purpose = "Phone UI (HTTP/HTTPS) and upload/download API" },
  @{ Name = "YConnect Discovery";   Protocol = "UDP"; Port = "47810";       Purpose = "Signed discovery beacons" },
  @{ Name = "YConnect Trusted LAN"; Protocol = "TCP"; Port = "47802";       Purpose = "Plain-WS control (only while Trusted LAN mode is on)" }
)

function Test-Elevated {
  try {
    $id = [Security.Principal.WindowsIdentity]::GetCurrent()
    $p = New-Object Security.Principal.WindowsPrincipal($id)
    return $p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  } catch { return $false }
}

function Show-Rule([string]$Name) {
  $out = & netsh advfirewall firewall show rule "name=$Name" 2>&1 | Out-String
  if ($LASTEXITCODE -eq 0 -and $out -match "Rule Name:") {
    $profiles = ""
    $enabled = ""
    foreach ($line in ($out -split "`r?`n")) {
      $l = $line.Trim()
      if ($l -like "Profiles:*") { $profiles = ($l -split ":", 2)[1].Trim() }
      if ($l -like "Enabled:*")  { $enabled  = ($l -split ":", 2)[1].Trim() }
    }
    return @{ Present = $true; Profiles = $profiles; Enabled = $enabled }
  }
  return @{ Present = $false; Profiles = ""; Enabled = "" }
}

function Add-Rule($Rule) {
  # Delete first so re-running is idempotent.
  & netsh advfirewall firewall delete rule "name=$($Rule.Name)" 2>&1 | Out-Null
  $out = & netsh advfirewall firewall add rule "name=$($Rule.Name)" dir=in action=allow "protocol=$($Rule.Protocol)" "localport=$($Rule.Port)" profile=private enable=yes 2>&1 | Out-String
  if ($LASTEXITCODE -eq 0) {
    Write-Host ("  added    {0} ({1} {2}, private profile)" -f $Rule.Name, $Rule.Protocol, $Rule.Port)
    return $true
  }
  Write-Host ("  FAILED   {0}: {1}" -f $Rule.Name, $out.Trim())
  return $false
}

function Remove-Rule([string]$Name) {
  $out = & netsh advfirewall firewall delete rule "name=$Name" 2>&1 | Out-String
  if ($LASTEXITCODE -eq 0) {
    Write-Host ("  removed  {0}" -f $Name)
    return $true
  }
  if ($out -match "No rules match") {
    Write-Host ("  absent   {0} (nothing to remove)" -f $Name)
    return $true
  }
  Write-Host ("  FAILED   {0}: {1}" -f $Name, $out.Trim())
  return $false
}

if ($Action -eq "status") {
  Write-Host "YConnect firewall rules (private profile only):"
  $baseOk = $true
  foreach ($r in $Rules) {
    $s = Show-Rule $r.Name
    if ($s.Present) {
      $flag = ""
      if ($s.Profiles -ne "Private") { $flag = "  <- NOT private-only: $($s.Profiles)" }
      Write-Host ("  present  {0,-22} {1} {2}  enabled={3} profiles={4}{5}" -f $r.Name, $r.Protocol, $r.Port, $s.Enabled, $s.Profiles, $flag)
    } else {
      Write-Host ("  missing  {0,-22} {1} {2}" -f $r.Name, $r.Protocol, $r.Port)
      if ($r.Name -ne "YConnect Trusted LAN") { $baseOk = $false }
    }
  }
  if (-not $baseOk) { exit 1 }
  exit 0
}

if (-not (Test-Elevated)) {
  Write-Host "This action needs administrator rights (netsh is blocked from a normal prompt)."
  Write-Host "Right-click PowerShell > Run as administrator, then run:"
  Write-Host ("  powershell -ExecutionPolicy Bypass -File `"{0}`" {1}" -f $PSCommandPath, $Action)
  exit 2
}

if ($Action -eq "add") {
  Write-Host "Adding YConnect firewall rules (private profile only):"
  $includeTrustedLan = -not $NoTrustedLan
  $ok = $true
  foreach ($r in $Rules) {
    if ($r.Name -eq "YConnect Trusted LAN" -and -not $includeTrustedLan) { continue }
    if (-not (Add-Rule $r)) { $ok = $false }
  }
  if (-not $includeTrustedLan) {
    Write-Host "  (YConnect Trusted LAN :47802 skipped: -NoTrustedLan; Trusted LAN mode is on by default)"
  }
  if ($ok) { Write-Host "Done."; exit 0 }
  Write-Host "Some rules could not be added - see the messages above."
  exit 1
}

if ($Action -eq "remove") {
  Write-Host "Removing YConnect firewall rules:"
  $ok = $true
  foreach ($r in $Rules) {
    if (-not (Remove-Rule $r.Name)) { $ok = $false }
  }
  if ($ok) { Write-Host "Done."; exit 0 }
  Write-Host "Some rules could not be removed - see the messages above."
  exit 1
}
