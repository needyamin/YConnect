# Stops a running YConnect copy that lives under -Root (used by the NSIS
# installer and uninstaller before replacing/removing files).
# The app minimizes to the background on close, so it is often still running.
# Both processes are stopped, children first: the bundled launcher YConnect.exe
# and the runtime child (spid3r.exe gui --payload <root>\YConnect.exe) that
# keeps the payload exe open.
#
# Usage:  powershell -ExecutionPolicy Bypass -File stop_app.ps1 -Root <dir>
param(
  [string]$Root = ""
)
$ErrorActionPreference = "SilentlyContinue"
if (-not $Root) { exit 0 }
$Root = $Root.TrimEnd('\')
if (-not $Root) { exit 0 }
# -like patterns treat [ ] as character classes; escape them so paths such as
# "C:\Apps\[beta]\YConnect" still match literally.
$pat = $Root.Replace("[", "[[]")
for ($pass = 0; $pass -lt 4; $pass++) {
  $all = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue
  $targets = @()
  foreach ($p in $all) {
    $exe = ""
    $cmd = ""
    if ($p.ExecutablePath) { $exe = [string]$p.ExecutablePath }
    if ($p.CommandLine) { $cmd = [string]$p.CommandLine }
    if ($p.Name -eq "YConnect.exe" -and $exe -like ($pat + "*")) { $targets += $p }
    elseif ($p.Name -like "spid*" -and $cmd -like ("*--payload*" + $pat + "*")) { $targets += $p }
  }
  if ($targets.Count -eq 0) { exit 0 }
  foreach ($p in ($targets | Where-Object { $_.Name -like "spid*" })) {
    Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
  }
  foreach ($p in ($targets | Where-Object { $_.Name -eq "YConnect.exe" })) {
    Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
  }
  Start-Sleep -Milliseconds 400
}
exit 0
