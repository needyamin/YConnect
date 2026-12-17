# YConnect release build (Phase 10, steps 02, 03, 09).
# Produces:
#   dist/YConnect-<version>-win-x64/            portable folder (run YConnect.exe)
#   dist/YConnect-<version>-portable-win-x64.zip
#   dist/SHA256SUMS.txt
#
# Usage:  powershell -ExecutionPolicy Bypass -File tools\build.ps1 [-Version 0.1.0] [-SkipTests]
param(
  [string]$Version = "",
  [string]$OutDir = "",
  [switch]$SkipTests,
  [switch]$NoZip
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

if (-not $Version) {
  $toml = Get-Content (Join-Path $root "spider.toml") -Raw
  if ($toml -match 'version\s*=\s*"([^"]+)"') { $Version = $Matches[1] } else { $Version = "0.0.0" }
}
if (-not $OutDir) { $OutDir = Join-Path $root "dist" }
$build = Join-Path $root "build"
$stage = Join-Path $build "stage"
$appDir = Join-Path $OutDir ("YConnect-" + $Version + "-win-x64")
$zipPath = Join-Path $OutDir ("YConnect-" + $Version + "-portable-win-x64.zip")

function Find-Spid3r {
  $cands = @()
  $c = Get-Command spid3r.exe -ErrorAction SilentlyContinue
  if ($c) { $cands += $c.Source }
  $c2 = Get-Command spid3r -ErrorAction SilentlyContinue
  if ($c2) { $cands += $c2.Source }
  $cands += (Join-Path $env:LOCALAPPDATA "Programs\Spid3r\spid3r.exe")
  foreach ($p in $cands) {
    if ($p -and (Test-Path $p)) { return $p }
  }
  throw "spid3r not found (PATH or %LOCALAPPDATA%\Programs\Spid3r\spid3r.exe)"
}

function Invoke-Step([string]$Label, [scriptblock]$Body) {
  Write-Host ("== " + $Label)
  & $Body
  if ($LASTEXITCODE -ne 0 -and $LASTEXITCODE -ne $null) {
    throw ("Step failed (" + $Label + "): exit " + $LASTEXITCODE)
  }
}

$spidr = Find-Spid3r
Write-Host ("spid3r: " + $spidr)
Write-Host ("version: " + $Version)

# 1. Type-check (and tests unless -SkipTests)
Invoke-Step "check src" { & $spidr check src | Out-Null }
if (-not $SkipTests) {
  foreach ($t in @("desktop_test", "package_test", "screen_guard_test", "remote_guard_test", "pwa_api_test", "smoke_test")) {
    Write-Host ("== tests/" + $t)
    & $spidr run ("tests/" + $t + ".matrix") | Out-Null
    if ($LASTEXITCODE -ne 0) { throw ("Test suite failed: " + $t) }
  }
}

# 2. Compile bytecode (no application source ships in the exe).
New-Item -ItemType Directory -Force $build | Out-Null
$matrixc = Join-Path $build "app.matrixc"
Invoke-Step "compile bytecode" { & $spidr compile src/main.matrix -o $matrixc | Out-Null }

# 3. Stage the window payload: the desktop UI flat at the payload root (the
#    launcher loads index.html) and again under ui/desktop (explicit --html).
if (Test-Path $stage) { Remove-Item -Recurse -Force $stage }
New-Item -ItemType Directory -Force $stage | Out-Null
Copy-Item (Join-Path $root "ui\desktop\index.html") (Join-Path $stage "index.html") -Force
Copy-Item (Join-Path $root "ui\desktop\app.js") (Join-Path $stage "app.js") -Force
Copy-Item -Recurse -Force (Join-Path $root "ui\desktop\vendor") (Join-Path $stage "vendor")
New-Item -ItemType Directory -Force (Join-Path $stage "ui\desktop") | Out-Null
Copy-Item (Join-Path $root "ui\desktop\index.html") (Join-Path $stage "ui\desktop\index.html") -Force
Copy-Item (Join-Path $root "ui\desktop\app.js") (Join-Path $stage "ui\desktop\app.js") -Force
Copy-Item -Recurse -Force (Join-Path $root "ui\desktop\vendor") (Join-Path $stage "ui\desktop\vendor")

# 4. Build the single-file launcher (runtime bundled, bytecode payload).
if (Test-Path $appDir) { Remove-Item -Recurse -Force $appDir }
New-Item -ItemType Directory -Force $appDir | Out-Null
$exe = Join-Path $appDir "YConnect.exe"
Invoke-Step "build YConnect.exe" {
  & $spidr build src/main.matrix -o $exe --release --allow-gui --subsystem windows `
    --bundle-runtime --bytecode $matrixc --staging $stage `
    --product-name "YConnect" --version $Version | Out-Null
}
if (-not (Test-Path $exe)) { throw "Build did not produce $exe" }

# 5. Ship the files the node reads from disk beside the exe.
Copy-Item (Join-Path $root "ui\desktop\index.html") (Join-Path $appDir "index.html") -Force
Copy-Item -Recurse -Force (Join-Path $root "ui") (Join-Path $appDir "ui")
New-Item -ItemType Directory -Force (Join-Path $appDir "tools") | Out-Null
foreach ($f in @("capture_worker.ps1", "make-cert.ps1", "firewall.ps1")) {
  Copy-Item (Join-Path $root ("tools\" + $f)) (Join-Path $appDir ("tools\" + $f)) -Force
}
New-Item -ItemType Directory -Force (Join-Path $appDir "bin") | Out-Null
Copy-Item (Join-Path $root "bin\yconnect-input.exe") (Join-Path $appDir "bin\yconnect-input.exe") -Force
Copy-Item (Join-Path $root "tools\install.ps1") (Join-Path $appDir "install.ps1") -Force
Copy-Item (Join-Path $root "tools\uninstall.ps1") (Join-Path $appDir "uninstall.ps1") -Force
if (Test-Path (Join-Path $root "README.md")) { Copy-Item (Join-Path $root "README.md") (Join-Path $appDir "README.md") -Force }
if (Test-Path (Join-Path $root "SECURITY.md")) { Copy-Item (Join-Path $root "SECURITY.md") (Join-Path $appDir "SECURITY.md") -Force }
if (Test-Path (Join-Path $root "TROUBLESHOOTING.md")) { Copy-Item (Join-Path $root "TROUBLESHOOTING.md") (Join-Path $appDir "TROUBLESHOOTING.md") -Force }
if (Test-Path (Join-Path $root "CHANGELOG.md")) { Copy-Item (Join-Path $root "CHANGELOG.md") (Join-Path $appDir "CHANGELOG.md") -Force }
if (Test-Path (Join-Path $root "docs")) { Copy-Item -Recurse -Force (Join-Path $root "docs") (Join-Path $appDir "docs") }
$builtAt = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
Set-Content -Path (Join-Path $appDir "VERSION.txt") -Value ("YConnect " + $Version + "`nbuilt " + $builtAt + "`nportable: data stays in .\data next to YConnect.exe`ninstalled: run install.ps1 (data goes to %LOCALAPPDATA%\YConnect)") -Encoding ascii

# 6. Portable zip + checksums.
$hashLines = @()
if (-not $NoZip) {
  if (Test-Path $zipPath) { Remove-Item -Force $zipPath }
  Compress-Archive -Path (Join-Path $appDir "*") -DestinationPath $zipPath -Force
  $zh = (Get-FileHash -Algorithm SHA256 $zipPath).Hash.ToLower()
  $hashLines += ($zh + "  " + (Split-Path -Leaf $zipPath))
  Write-Host ("zip: " + $zipPath + " (" + [math]::Round((Get-Item $zipPath).Length / 1MB, 1) + " MB)")
}
$eh = (Get-FileHash -Algorithm SHA256 $exe).Hash.ToLower()
$hashLines += ($eh + "  YConnect-" + $Version + "-win-x64/YConnect.exe")
Set-Content -Path (Join-Path $OutDir "SHA256SUMS.txt") -Value ($hashLines -join "`n") -Encoding ascii

$exeMb = [math]::Round((Get-Item $exe).Length / 1MB, 1)
Write-Host ""
Write-Host ("portable folder: " + $appDir)
Write-Host ("YConnect.exe:    " + $exeMb + " MB")
Write-Host ("SHA-256:         " + $eh)
Write-Host ("checksums:       " + (Join-Path $OutDir "SHA256SUMS.txt"))
Write-Host "Done."
