# Runs a helper script (tools\firewall.ps1) elevated via a UAC prompt and waits.
# Used by the NSIS installer/uninstaller: the installer itself runs as a normal
# user, but adding/removing firewall rules needs administrator rights.
#
# Usage:  powershell -ExecutionPolicy Bypass -File run_elevated.ps1 -Script <path> -Action <add|remove> [-TrustedLan]
# Exit:   0 on success, 1 on failure or when the prompt is cancelled.
param(
  [string]$Script = "",
  [string]$Action = "",
  [switch]$TrustedLan
)
$ErrorActionPreference = "Stop"
if (-not $Script -or -not $Action) { exit 1 }
if (-not (Test-Path $Script)) { exit 1 }
$childArgs = @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", $Script, $Action)
if ($TrustedLan) { $childArgs += "-TrustedLan" }
try {
  $p = Start-Process -FilePath "powershell.exe" -Verb RunAs -Wait -PassThru -ArgumentList $childArgs
  if ($p -and $p.ExitCode -eq 0) { exit 0 }
  exit 1
} catch {
  exit 1
}
