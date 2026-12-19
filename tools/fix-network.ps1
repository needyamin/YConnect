# YConnect LAN repair helper.
# Fixes the two Windows-side reasons another PC / phone on the same network
# cannot reach YConnect (pairing "cannot connect to port 47802"):
#
#   1. The connected network profile is "Public". YConnect's firewall rules
#      are private-profile only, so on a Public network Windows drops every
#      inbound packet even when the rules exist. -> switch it to Private.
#   2. The YConnect firewall rules are missing (portable copy, skipped
#      installer component, or a reset firewall). -> add all four rules.
#
# Rules stay private-profile only, never public: that invariant is unchanged.
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File tools\fix-network.ps1 -Elevate
#   (the app's "Fix connection" button calls it this way, one UAC prompt)
#   or from an already elevated prompt:
#   powershell -ExecutionPolicy Bypass -File tools\fix-network.ps1 [-NoTrustedLan]
#
# -ResultPath <file> writes a small JSON result the app reads back:
#   {ok, cancelled, elevated, profiles_changed, profiles_failed,
#    rules_added, rules_failed, error}
param(
  [switch]$NoTrustedLan,
  [string]$ResultPath = "",
  [string]$LanIp = "",
  [switch]$Elevate
)

$ErrorActionPreference = "Continue"

$Rules = @(
  @{ Name = "YConnect Control";     Protocol = "TCP"; Port = "47800-47801" },
  @{ Name = "YConnect UI";          Protocol = "TCP"; Port = "47880-47881" },
  @{ Name = "YConnect Discovery";   Protocol = "UDP"; Port = "47810" },
  @{ Name = "YConnect Trusted LAN"; Protocol = "TCP"; Port = "47802" }
)

function Test-Elevated {
  try {
    $id = [Security.Principal.WindowsIdentity]::GetCurrent()
    $p = New-Object Security.Principal.WindowsPrincipal($id)
    return $p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  } catch { return $false }
}

function Write-Result($Obj) {
  if ($ResultPath -and $ResultPath.Trim() -ne "") {
    try {
      $json = $Obj | ConvertTo-Json -Depth 4 -Compress
      Set-Content -LiteralPath $ResultPath -Value $json -Encoding UTF8
    } catch { }
  }
}

if (-not (Test-Elevated)) {
  if ($Elevate) {
    # Relaunch this script elevated (one UAC prompt) and wait for it.
    $argLine = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $PSCommandPath + '"'
    if ($NoTrustedLan) { $argLine += ' -NoTrustedLan' }
    if ($LanIp -and $LanIp.Trim() -ne "") { $argLine += ' -LanIp "' + $LanIp.Trim() + '"' }
    if ($ResultPath -and $ResultPath.Trim() -ne "") { $argLine += ' -ResultPath "' + $ResultPath + '"' }
    try {
      $p = Start-Process -FilePath "powershell.exe" -Verb RunAs -Wait -PassThru -ArgumentList $argLine -ErrorAction Stop
      exit $p.ExitCode
    } catch {
      $msg = "Administrator approval was declined or unavailable."
      Write-Result @{
        ok = $false; cancelled = $true; elevated = $false
        profiles_changed = @(); profiles_failed = @()
        rules_added = @(); rules_failed = @()
        error = $msg
      }
      Write-Host $msg
      exit 1223
    }
  }
  $need = "This repair needs administrator rights. Run it from an elevated PowerShell, or click Fix connection in YConnect."
  Write-Result @{
    ok = $false; cancelled = $false; elevated = $false
    profiles_changed = @(); profiles_failed = @()
    rules_added = @(); rules_failed = @()
    error = $need
  }
  Write-Host $need
  Write-Host ("  powershell -ExecutionPolicy Bypass -File `"{0}`" -Elevate" -f $PSCommandPath)
  exit 2
}

# ---- 1. Public network profile -> Private ---------------------------------

$profilesChanged = @()
$profilesFailed = @()
$profiles = @()
try { $profiles = @(Get-NetConnectionProfile -ErrorAction SilentlyContinue) } catch { $profiles = @() }

foreach ($pr in $profiles) {
  $cat = ""
  try { $cat = [string]$pr.NetworkCategory } catch { $cat = "" }
  if ($cat -ne "Public") { continue }

  # Only touch adapters that actually carry a real IPv4 LAN address (skip
  # disconnected, APIPA-only and loopback entries).
  $addrs = @()
  try {
    $addrs = @(Get-NetIPAddress -InterfaceIndex $pr.InterfaceIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue |
      Where-Object { $_.IPAddress -notlike '169.254.*' -and $_.IPAddress -notlike '127.*' })
  } catch { $addrs = @() }
  if ($addrs.Count -eq 0) { continue }

  # Change the adapter that owns the YConnect LAN address or has a default
  # gateway (the network other devices are actually on).
  $hasGw = $false
  try {
    $cfg = Get-NetIPConfiguration -InterfaceIndex $pr.InterfaceIndex -ErrorAction SilentlyContinue
    if ($cfg -and $cfg.IPv4DefaultGateway) { $hasGw = $true }
  } catch { $hasGw = $false }
  $hasLanIp = $false
  if ($LanIp -and $LanIp.Trim() -ne "") {
    foreach ($a in $addrs) { if ([string]$a.IPAddress -eq $LanIp.Trim()) { $hasLanIp = $true } }
  }
  if (-not $hasGw -and -not $hasLanIp) { continue }

  try {
    Set-NetConnectionProfile -InterfaceIndex $pr.InterfaceIndex -NetworkCategory Private -ErrorAction Stop
    $profilesChanged += [string]$pr.Name
    Write-Host ("  private  {0} ({1})" -f $pr.Name, $pr.InterfaceAlias)
  } catch {
    $profilesFailed += ([string]$pr.Name + ": " + $_.Exception.Message)
    Write-Host ("  FAILED   {0}: {1}" -f $pr.Name, $_.Exception.Message)
  }
}

# ---- 2. Firewall rules (private profile only, never public) ----------------

$rulesAdded = @()
$rulesFailed = @()

function Add-Rule($Rule) {
  & netsh advfirewall firewall delete rule "name=$($Rule.Name)" 2>&1 | Out-Null
  $out = & netsh advfirewall firewall add rule "name=$($Rule.Name)" dir=in action=allow "protocol=$($Rule.Protocol)" "localport=$($Rule.Port)" profile=private enable=yes 2>&1 | Out-String
  if ($LASTEXITCODE -eq 0) {
    Write-Host ("  added    {0} ({1} {2}, private profile)" -f $Rule.Name, $Rule.Protocol, $Rule.Port)
    return $true
  }
  Write-Host ("  FAILED   {0}: {1}" -f $Rule.Name, $out.Trim())
  return $false
}

foreach ($r in $Rules) {
  if ($r.Name -eq "YConnect Trusted LAN" -and $NoTrustedLan) {
    & netsh advfirewall firewall delete rule "name=$($r.Name)" 2>&1 | Out-Null
    continue
  }
  if (Add-Rule $r) { $rulesAdded += $r.Name } else { $rulesFailed += $r.Name }
}

$ok = ($profilesFailed.Count -eq 0 -and $rulesFailed.Count -eq 0)
$errorText = ""
if (-not $ok) {
  $bits = @()
  if ($profilesFailed.Count -gt 0) { $bits += ("network profile: " + ($profilesFailed -join "; ")) }
  if ($rulesFailed.Count -gt 0) { $bits += ("firewall rules: " + ($rulesFailed -join ", ")) }
  $errorText = ($bits -join " | ")
}

Write-Result @{
  ok = $ok
  cancelled = $false
  elevated = $true
  profiles_changed = @($profilesChanged)
  profiles_failed = @($profilesFailed)
  rules_added = @($rulesAdded)
  rules_failed = @($rulesFailed)
  error = $errorText
}

if ($ok) {
  Write-Host "Done - network profile is Private and the YConnect firewall rules are in place."
  exit 0
}
Write-Host ("Some steps failed: " + $errorText)
exit 1
