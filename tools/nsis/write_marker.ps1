# Writes yconnect-install.json after the NSIS installer has copied the files.
# Same shape as tools/install.ps1: the app treats the marker's presence as
# "installed" (data lives in %LOCALAPPDATA%\YConnect instead of .\data).
#
# Usage:  powershell -ExecutionPolicy Bypass -File write_marker.ps1 -Dir <install dir> -Version <ver>
param(
  [string]$Dir = "",
  [string]$Version = "0.0.0",
  [string]$Source = "nsis"
)
$ErrorActionPreference = "Stop"
if (-not $Dir -or -not (Test-Path $Dir)) { exit 1 }
$dataDir = Join-Path $env:LOCALAPPDATA "YConnect"
$marker = [ordered]@{
  product      = "YConnect"
  version      = $Version
  installed_at = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
  install_dir  = $Dir
  data_dir     = $dataDir
  source       = $Source
}
$json = $marker | ConvertTo-Json
Set-Content -Path (Join-Path $Dir "yconnect-install.json") -Value $json -Encoding ascii
exit 0
