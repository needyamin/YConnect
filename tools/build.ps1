# YConnect release build (Phase 10, steps 02, 03, 09 + NSIS installer + Store MSIX).
# Produces:
#   dist/YConnect-<version>-win-x64/            portable folder (run YConnect.exe)
#   dist/YConnect-<version>-portable-win-x64.zip
#   dist/YConnect-<version>-setup-win-x64.exe   NSIS installer (when makensis is found)
#   dist/YConnect-<version>-x64.msix            Microsoft Store package (tools\msix.ps1, Windows SDK makeappx)
#   dist/SHA256SUMS.txt
#
# Usage:  powershell -ExecutionPolicy Bypass -File tools\build.ps1 [-Version 0.1.0] [-SkipTests] [-NoInstaller] [-NoMsix]
param(
  [string]$Version = "",
  [string]$OutDir = "",
  [switch]$SkipTests,
  [switch]$NoZip,
  [switch]$NoInstaller,
  [switch]$NoMsix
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

# Removes a directory tree even when the app hardened its cert files (make-cert.ps1
# strips delete rights from pass.txt/server.p12) or OneDrive adds a DENY(DC) ACE.
# A running copy must be stopped first (tools\nsis\stop_app.ps1 -Root <dir>).
function Remove-Tree([string]$Path) {
  if (-not (Test-Path $Path)) { return }
  $who = ($env:USERDOMAIN + "\" + $env:USERNAME)
  try { & icacls $Path /grant ($who + ":(OI)(CI)F") /T /C /Q | Out-Null } catch { }
  Remove-Item -Recurse -Force $Path -ErrorAction SilentlyContinue
  if (Test-Path $Path) { & cmd /c ("rmdir /s /q `"" + $Path + "`"") 2>$null | Out-Null }
  if (Test-Path $Path) {
    throw ("Could not remove " + $Path + " - stop a running copy first: powershell -File tools\nsis\stop_app.ps1 -Root `"" + $Path + "`"")
  }
}

function Find-MakeNsis {  $cands = @()
  $c = Get-Command makensis.exe -ErrorAction SilentlyContinue
  if ($c) { $cands += $c.Source }
  $cands += (Join-Path ${env:ProgramFiles(x86)} "NSIS\makensis.exe")
  $cands += (Join-Path $env:ProgramFiles "NSIS\makensis.exe")
  foreach ($p in $cands) {
    if ($p -and (Test-Path $p)) { return $p }
  }
  return $null
}

$spidr = Find-Spid3r
Write-Host ("spid3r: " + $spidr)
Write-Host ("version: " + $Version)

# 1. Type-check (and tests unless -SkipTests)
Write-Host "== check src"
$chkOut = & $spidr check src
if ($LASTEXITCODE -ne 0) {
  $chkOut | ForEach-Object { Write-Host $_ }
  throw ("Step failed (check src): exit " + $LASTEXITCODE)
}
if (-not $SkipTests) {
  foreach ($t in @("desktop_test", "package_test", "screen_guard_test", "remote_guard_test", "pwa_api_test", "smoke_test")) {
    Write-Host ("== tests/" + $t)
    $testOut = & $spidr run ("tests/" + $t + ".matrix")
    $testCode = $LASTEXITCODE
    if ($testCode -ne 0) {
      # Show the failing assertions (the log is the only place CI can see them).
      $testOut | ForEach-Object { Write-Host $_ }
      throw ("Test suite failed: " + $t + " (exit " + $testCode + ")")
    }
  }
}

# 2. Compile bytecode (no application source ships in the exe).
New-Item -ItemType Directory -Force $build | Out-Null
$matrixc = Join-Path $build "app.matrixc"
Invoke-Step "compile bytecode" { & $spidr compile src/main.matrix -o $matrixc | Out-Null }

# 3. Stage the window payload: the desktop UI flat at the payload root (the
#    launcher loads index.html) and again under ui/desktop (explicit --html).
Remove-Tree $stage
New-Item -ItemType Directory -Force $stage | Out-Null
Copy-Item (Join-Path $root "ui\desktop\index.html") (Join-Path $stage "index.html") -Force
Copy-Item (Join-Path $root "ui\desktop\app.js") (Join-Path $stage "app.js") -Force
Copy-Item -Recurse -Force (Join-Path $root "ui\desktop\vendor") (Join-Path $stage "vendor")
New-Item -ItemType Directory -Force (Join-Path $stage "ui\desktop") | Out-Null
Copy-Item (Join-Path $root "ui\desktop\index.html") (Join-Path $stage "ui\desktop\index.html") -Force
Copy-Item (Join-Path $root "ui\desktop\app.js") (Join-Path $stage "ui\desktop\app.js") -Force
Copy-Item -Recurse -Force (Join-Path $root "ui\desktop\vendor") (Join-Path $stage "ui\desktop\vendor")
foreach ($f in @("icon.ico", "icon.png", "icon.svg")) {
  $src = Join-Path $root ("ui\desktop\" + $f)
  if (Test-Path $src) {
    Copy-Item $src (Join-Path $stage $f) -Force
    Copy-Item $src (Join-Path $stage ("ui\desktop\" + $f)) -Force
  }
}

# 4. Build the single-file launcher (runtime bundled, bytecode payload).
Remove-Tree $appDir
New-Item -ItemType Directory -Force $appDir | Out-Null
$exe = Join-Path $appDir "YConnect.exe"
$iconPath = Join-Path $root "ui\desktop\icon.ico"
if (-not (Test-Path $iconPath)) { throw ("Missing app icon: " + $iconPath) }
Invoke-Step "build YConnect.exe" {
  & $spidr build src/main.matrix -o $exe --release --allow-gui --subsystem windows `
    --bundle-runtime --bytecode $matrixc --staging $stage `
    --icon $iconPath --product-name "YConnect" --version $Version | Out-Null
}
if (-not (Test-Path $exe)) { throw "Build did not produce $exe" }
# spid3r's version resource has no CompanyName / LegalCopyright; Windows shows
# "Company" on the exe Details tab, so stamp the publisher (preserving the
# runtime + bytecode overlay that spid3r appends after the PE image).
$infoScript = Join-Path $root "tools\set-exe-info.ps1"
Write-Host "== stamp YConnect.exe publisher (ANSNEW TECH.)"
& $infoScript -Path $exe -Company "ANSNEW TECH." -Copyright "Copyright (c) 2026 ANSNEW TECH. MIT license"

# 5. Ship the files the node reads from disk beside the exe.
Copy-Item (Join-Path $root "ui\desktop\index.html") (Join-Path $appDir "index.html") -Force
Copy-Item -Recurse -Force (Join-Path $root "ui") (Join-Path $appDir "ui")
New-Item -ItemType Directory -Force (Join-Path $appDir "tools") | Out-Null
foreach ($f in @("capture_worker.ps1", "audio_worker.ps1", "make-cert.ps1", "https-cert.ps1", "firewall.ps1", "fix-network.ps1", "tray.ps1")) {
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
# The product page hard-codes the SHA-256 of the setup exe and the zip, so it
# cannot ship inside those very artifacts (the hash would change with it).
# Keep the repo copy; drop it from the portable folder.
$selfRef = Join-Path $appDir "docs\documents.html"
if (Test-Path $selfRef) { Remove-Item -Force $selfRef }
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

# 7. NSIS installer (per-user, no admin) when makensis.exe is available.
$setupPath = Join-Path $OutDir ("YConnect-" + $Version + "-setup-win-x64.exe")
$setupHash = ""
if (-not $NoInstaller) {
  $makensis = Find-MakeNsis
  if ($makensis) {
    Write-Host ("makensis: " + $makensis)
    # Bitmaps are regenerated from the icon + version so the welcome page never drifts.
    $branding = Join-Path $root "tools\nsis\make_branding.py"
    if (Test-Path $branding) {
      try { & python $branding | Out-Null } catch { Write-Host "  (branding bitmaps not regenerated: $_)" }
    }
    if (Test-Path $setupPath) { Remove-Item -Force $setupPath }
    Invoke-Step "build NSIS installer" {
      & $makensis /V2 ("/DVERSION=" + $Version) ("/DAPP_SRC=" + $appDir) ("/DOUT_FILE=" + $setupPath) (Join-Path $root "tools\installer.nsi") | Out-Null
      if ($LASTEXITCODE -ne 0) { throw ("makensis failed: exit " + $LASTEXITCODE) }
    }
    if (-not (Test-Path $setupPath)) { throw ("NSIS build did not produce " + $setupPath) }
    $setupHash = (Get-FileHash -Algorithm SHA256 $setupPath).Hash.ToLower()
    $hashLines += ($setupHash + "  " + (Split-Path -Leaf $setupPath))
    Write-Host ("installer: " + $setupPath + " (" + [math]::Round((Get-Item $setupPath).Length / 1MB, 1) + " MB)")
  } else {
    Write-Host "makensis.exe not found - skipping the NSIS installer (install NSIS 3 or pass -NoInstaller)."
  }
}

# 8. Microsoft Store MSIX package (makeappx.exe from the Windows SDK; identity
#    from store\AppxManifest.xml.in -> Partner Center product ANSNEWTECH.YConnect).
$msixPath = Join-Path $OutDir ("YConnect-" + $Version + "-x64.msix")
$msixHash = ""
if (-not $NoMsix) {
  $msixScript = Join-Path $root "tools\msix.ps1"
  if (-not (Test-Path $msixScript)) { throw ("Missing MSIX builder: " + $msixScript) }
  if (Test-Path $msixPath) { Remove-Item -Force $msixPath }
  Invoke-Step "build Microsoft Store MSIX" {
    & $msixScript -Version $Version -AppDir $appDir -OutDir $OutDir
  }
  if (-not (Test-Path $msixPath)) { throw ("MSIX build did not produce " + $msixPath) }
  $msixHash = (Get-FileHash -Algorithm SHA256 $msixPath).Hash.ToLower()
  $hashLines += ($msixHash + "  " + (Split-Path -Leaf $msixPath))
  Write-Host ("msix: " + $msixPath + " (" + [math]::Round((Get-Item $msixPath).Length / 1MB, 1) + " MB)")
}

$eh = (Get-FileHash -Algorithm SHA256 $exe).Hash.ToLower()
$hashLines += ($eh + "  YConnect-" + $Version + "-win-x64/YConnect.exe")
Set-Content -Path (Join-Path $OutDir "SHA256SUMS.txt") -Value ($hashLines -join "`n") -Encoding ascii

$exeMb = [math]::Round((Get-Item $exe).Length / 1MB, 1)
Write-Host ""
Write-Host ("portable folder: " + $appDir)
Write-Host ("YConnect.exe:    " + $exeMb + " MB")
Write-Host ("SHA-256:         " + $eh)
if ($setupHash) {
  Write-Host ("setup SHA-256:   " + $setupHash)
}
if ($msixHash) {
  Write-Host ("msix SHA-256:    " + $msixHash)
}
Write-Host ("checksums:       " + (Join-Path $OutDir "SHA256SUMS.txt"))
Write-Host "Done."
