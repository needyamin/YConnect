# YConnect Microsoft Store MSIX builder.
#
# Packages a built app folder (dist\YConnect-<version>-win-x64, produced by
# tools\build.ps1) into dist\YConnect-<version>-x64.msix using the Windows SDK
# makeappx.exe and store\AppxManifest.xml.in.
#
# The Identity written into AppxManifest.xml matches the Partner Center product
# reserved for YConnect (see store\README.md):
#   Name      ANSNEWTECH.YConnect
#   Publisher CN=087A9974-75CB-44FC-B893-8D3999E5E5E5
#   Display   ANSNEW TECH.
#   PFN       ANSNEWTECH.YConnect_7gnedkmjvvvj0   Store ID 9PFJSCDWZKQS
#
# The package is left unsigned by default: Microsoft Store signs Store
# packages during certification. Pass -PfxPath / -PfxPassword (or set
# YCONNECT_MSIX_PFX / YCONNECT_MSIX_PFX_PASSWORD) to sign it with signtool for
# local sideload testing.
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File tools\msix.ps1 [-Version 0.1.0]
#       [-AppDir <built folder>] [-OutDir dist] [-Arch x64]
#       [-IdentityName ANSNEWTECH.YConnect]
#       [-Publisher "CN=087A9974-75CB-44FC-B893-8D3999E5E5E5"]
#       [-PublisherDisplayName "ANSNEW TECH."]
#       [-PfxPath <pfx>] [-PfxPassword <password>] [-KeepStage]
param(
  [string]$Version = "",
  [string]$AppDir = "",
  [string]$OutDir = "",
  [ValidateSet("x64", "arm64", "x86")]
  [string]$Arch = "x64",
  [string]$IdentityName = "",
  [string]$Publisher = "",
  [string]$PublisherDisplayName = "",
  [string]$PfxPath = "",
  [string]$PfxPassword = "",
  [switch]$KeepStage
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

function Fail([string]$msg) {
  Write-Host ("msix: " + $msg)
  exit 1
}

function Remove-Tree([string]$Path) {
  if (-not (Test-Path $Path)) { return }
  $who = ($env:USERDOMAIN + "\" + $env:USERNAME)
  try { & icacls $Path /grant ($who + ":(OI)(CI)F") /T /C /Q | Out-Null } catch { }
  Remove-Item -Recurse -Force $Path -ErrorAction SilentlyContinue
  if (Test-Path $Path) { & cmd /c ("rmdir /s /q `"" + $Path + "`"") 2>$null | Out-Null }
  if (Test-Path $Path) { Fail ("could not remove " + $Path) }
}

function Find-MakeAppx {
  $cands = @()
  $c = Get-Command makeappx.exe -ErrorAction SilentlyContinue
  if ($c) { $cands += $c.Source }
  foreach ($base in @(${env:ProgramFiles(x86)}, $env:ProgramFiles)) {
    if (-not $base) { continue }
    $kits = Join-Path $base "Windows Kits\10\bin"
    if (Test-Path $kits) {
      $found = Get-ChildItem -Path $kits -Directory -ErrorAction SilentlyContinue |
        Sort-Object Name -Descending |
        ForEach-Object { Join-Path $_.FullName ($Arch + "\makeappx.exe") } |
        Where-Object { Test-Path $_ }
      foreach ($f in $found) { $cands += $f }
      $cands += (Join-Path $kits ("App Certification Kit\makeappx.exe"))
    }
  }
  foreach ($p in $cands) {
    if ($p -and (Test-Path $p)) { return $p }
  }
  return $null
}

function Find-SignTool {
  $c = Get-Command signtool.exe -ErrorAction SilentlyContinue
  if ($c) { return $c.Source }
  foreach ($base in @(${env:ProgramFiles(x86)}, $env:ProgramFiles)) {
    if (-not $base) { continue }
    $kits = Join-Path $base "Windows Kits\10\bin"
    if (Test-Path $kits) {
      $found = Get-ChildItem -Path $kits -Directory -ErrorAction SilentlyContinue |
        Sort-Object Name -Descending |
        ForEach-Object { Join-Path $_.FullName ($Arch + "\signtool.exe") } |
        Where-Object { Test-Path $_ }
      foreach ($f in $found) { return $f }
      $kit = Join-Path $kits "App Certification Kit\signtool.exe"
      if (Test-Path $kit) { return $kit }
    }
  }
  return $null
}

function Four-PartVersion([string]$v) {
  $t = $v.Trim().TrimStart("v", "V")
  $parts = $t.Split(".")
  if ($parts.Length -lt 1 -or $parts.Length -gt 4) { Fail ("version '" + $v + "' is not 1-4 numeric parts") }
  $nums = @()
  foreach ($p in $parts) {
    $n = 0
    if (-not [int]::TryParse($p, [ref]$n)) { Fail ("version '" + $v + "' has a non-numeric part") }
    if ($n -lt 0 -or $n -gt 65535) { Fail ("version '" + $v + "' part out of range 0-65535") }
    $nums += $n
  }
  while ($nums.Length -lt 4) { $nums += 0 }
  if (($nums | Measure-Object -Sum).Sum -le 0) { Fail "version must be greater than 0.0.0.0" }
  return (($nums | ForEach-Object { [string]$_ }) -join ".")
}

try {
  if (-not $Version) {
    $toml = Get-Content (Join-Path $root "spider.toml") -Raw
    if ($toml -match 'version\s*=\s*"([^"]+)"') { $Version = $Matches[1] } else { Fail "cannot read version from spider.toml" }
  }
  if (-not $OutDir) { $OutDir = Join-Path $root "dist" }
  if (-not $AppDir) { $AppDir = Join-Path $OutDir ("YConnect-" + $Version + "-win-x64") }
  if (-not $IdentityName) { $IdentityName = $env:MSIX_IDENTITY_NAME }
  if (-not $IdentityName) { $IdentityName = "ANSNEWTECH.YConnect" }
  if (-not $Publisher) { $Publisher = $env:MSIX_PUBLISHER }
  if (-not $Publisher) { $Publisher = "CN=087A9974-75CB-44FC-B893-8D3999E5E5E5" }
  if (-not $PublisherDisplayName) { $PublisherDisplayName = $env:MSIX_PUBLISHER_DISPLAY_NAME }
  if (-not $PublisherDisplayName) { $PublisherDisplayName = "ANSNEW TECH." }
  if (-not $PfxPath) { $PfxPath = $env:YCONNECT_MSIX_PFX }
  if (-not $PfxPassword) { $PfxPassword = $env:YCONNECT_MSIX_PFX_PASSWORD }

  $msixVer = Four-PartVersion $Version
  $msixName = "YConnect-" + $Version + "-" + $Arch + ".msix"
  $msixPath = Join-Path $OutDir $msixName
  $tplPath = Join-Path $root "store\AppxManifest.xml.in"
  $assetsDir = Join-Path $root "store\Assets"

  Write-Host ("msix: identity " + $IdentityName + " / " + $PublisherDisplayName + " / " + $Publisher)
  Write-Host ("msix: version " + $msixVer + " (" + $Arch + ")")

  if (-not (Test-Path $tplPath)) { Fail ("missing manifest template " + $tplPath) }
  if (-not (Test-Path $assetsDir)) { Fail ("missing Store assets folder " + $assetsDir + " (run python tools\msix\make_assets.py)") }
  if (-not (Test-Path $AppDir)) { Fail ("app folder not found: " + $AppDir + " - run tools\build.ps1 first") }

  $makeappx = Find-MakeAppx
  if (-not $makeappx) { Fail "makeappx.exe not found - install the Windows SDK (or run tools\build.ps1 -NoMsix)" }
  Write-Host ("msix: makeappx " + $makeappx)

  # 1. Stage the payload: the built app folder + Store assets + manifest + marker.
  $stageRoot = Join-Path $root "build\msix"
  $stage = Join-Path $stageRoot "stage"
  Remove-Tree $stage
  New-Item -ItemType Directory -Force $stage | Out-Null
  Copy-Item -Recurse -Force (Join-Path $AppDir "*") $stage

  $required = @(
    "YConnect.exe",
    "index.html",
    "ui\desktop\index.html",
    "ui\desktop\app.js",
    "ui\mobile\index.html",
    "ui\mobile\app.js",
    "tools\make-cert.ps1",
    "tools\https-cert.ps1",
    "tools\firewall.ps1",
    "tools\fix-network.ps1",
    "tools\tray.ps1",
    "tools\capture_worker.ps1",
    "tools\audio_worker.ps1",
    "bin\yconnect-input.exe"
  )
  $missing = @()
  foreach ($rel in $required) {
    if (-not (Test-Path (Join-Path $stage $rel))) { $missing += $rel }
  }
  if ($missing.Length -gt 0) { Fail ("app folder is incomplete, missing: " + ($missing -join ", ") + " - run tools\build.ps1") }

  New-Item -ItemType Directory -Force (Join-Path $stage "Assets") | Out-Null
  Copy-Item (Join-Path $assetsDir "*.png") (Join-Path $stage "Assets") -Force

  # Install marker: the app switches data to %LOCALAPPDATA%\YConnect (Windows
  # redirects that to the package's LocalCache\Local\YConnect) instead of
  # trying to write .\data inside the read-only package folder.
  $builtAt = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
  $marker = [ordered]@{
    product      = "YConnect"
    version      = $Version
    installed_at = $builtAt
    install_dir  = "msix"
    data_dir     = "%LOCALAPPDATA%\YConnect"
    source       = "msix"
  }
  ($marker | ConvertTo-Json) | Set-Content -Path (Join-Path $stage "yconnect-install.json") -Encoding ascii
  Set-Content -Path (Join-Path $stage "VERSION.txt") -Encoding ascii -Value ("YConnect " + $Version + "`nbuilt " + $builtAt + "`nmsix: Microsoft Store package (data in %LOCALAPPDATA%\YConnect, redirected by Windows to the package LocalCache)")

  # 2. AppxManifest.xml from the template.
  $manifest = Get-Content $tplPath -Raw
  $manifest = $manifest.Replace("@MSIX_IDENTITY_NAME@", $IdentityName)
  $manifest = $manifest.Replace("@MSIX_PUBLISHER@", $Publisher)
  $manifest = $manifest.Replace("@MSIX_PUBLISHER_DISPLAY@", $PublisherDisplayName)
  $manifest = $manifest.Replace("@MSIX_VERSION@", $msixVer)
  $manifest = $manifest.Replace("@MSIX_ARCH@", $Arch)

  $doc = New-Object System.Xml.XmlDocument
  $doc.PreserveWhitespace = $true
  $doc.LoadXml($manifest)
  $ns = New-Object System.Xml.XmlNamespaceManager($doc.NameTable)
  $ns.AddNamespace("appx", "http://schemas.microsoft.com/appx/manifest/foundation/windows10")
  $ns.AddNamespace("uap", "http://schemas.microsoft.com/appx/manifest/uap/windows10")
  $ns.AddNamespace("rescap", "http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities")

  $identity = $doc.SelectSingleNode("/appx:Package/appx:Identity", $ns)
  if (-not $identity) { Fail "manifest has no Identity element" }
  if ($identity.Name -ne $IdentityName) { Fail ("manifest Identity Name is '" + $identity.Name + "'") }
  if ($identity.Publisher -ne $Publisher) { Fail ("manifest Publisher is '" + $identity.Publisher + "'") }
  if ($identity.Version -ne $msixVer) { Fail ("manifest Version is '" + $identity.Version + "'") }
  if ($identity.ProcessorArchitecture -ne $Arch) { Fail ("manifest ProcessorArchitecture is '" + $identity.ProcessorArchitecture + "'") }
  $pubDisplay = $doc.SelectSingleNode("/appx:Package/appx:Properties/appx:PublisherDisplayName", $ns)
  if (-not $pubDisplay -or $pubDisplay.InnerText -ne $PublisherDisplayName) { Fail "manifest PublisherDisplayName mismatch" }

  $apps = $doc.SelectNodes("/appx:Package/appx:Applications/appx:Application", $ns)
  if ($apps.Count -ne 1) { Fail ("expected exactly 1 Application entry, found " + $apps.Count) }
  $app = $apps[0]
  if ($app.Executable -ne "YConnect.exe") { Fail ("Application Executable is '" + $app.Executable + "'") }
  if ($app.EntryPoint -ne "Windows.FullTrustApplication") { Fail ("Application EntryPoint is '" + $app.EntryPoint + "'") }
  if ($app.GetAttribute("Id") -ne "YConnect") { Fail ("Application Id is '" + $app.GetAttribute("Id") + "'") }
  $fullTrust = $doc.SelectSingleNode("/appx:Package/appx:Capabilities/rescap:Capability[@Name='runFullTrust']", $ns)
  if (-not $fullTrust) { Fail "manifest is missing rescap:Capability runFullTrust" }

  # Every Assets\*.png the manifest references must exist in the package.
  $assetRefs = [regex]::Matches($manifest, 'Assets\\[A-Za-z0-9_.-]+\.png') | ForEach-Object { $_.Value } | Sort-Object -Unique
  if ($assetRefs.Count -lt 6) { Fail ("manifest references only " + $assetRefs.Count + " tile assets") }
  foreach ($a in $assetRefs) {
    if (-not (Test-Path (Join-Path $stage $a))) { Fail ("manifest references missing asset " + $a) }
  }

  [System.IO.File]::WriteAllText((Join-Path $stage "AppxManifest.xml"), $manifest, (New-Object System.Text.UTF8Encoding($false)))

  # 3. Pack.
  if (Test-Path $msixPath) { Remove-Item -Force $msixPath }
  & $makeappx pack /o /d $stage /p $msixPath | Out-Null
  if ($LASTEXITCODE -ne 0) { Fail ("makeappx pack failed: exit " + $LASTEXITCODE) }
  if (-not (Test-Path $msixPath)) { Fail ("makeappx did not produce " + $msixPath) }
  $size = (Get-Item $msixPath).Length
  if ($size -lt 5MB) { Fail ("MSIX is only " + $size + " bytes - the payload is incomplete") }

  # 4. Verify the package itself (zip structure + unpacked manifest round trip).
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $zip = [System.IO.Compression.ZipFile]::OpenRead($msixPath)
  try {
    $names = @{}
    foreach ($e in $zip.Entries) { $names[$e.FullName.Replace("/", "\")] = $e.Length }
  } finally {
    $zip.Dispose()
  }
  foreach ($need in @("AppxManifest.xml", "AppxBlockMap.xml", "[Content_Types].xml", "YConnect.exe", "yconnect-install.json", "Assets\StoreLogo.png", "Assets\Wide310x150Logo.png", "ui\mobile\index.html", "bin\yconnect-input.exe")) {
    if (-not $names.ContainsKey($need)) { Fail ("packed MSIX is missing " + $need) }
  }
  if ($names.ContainsKey("AppxSignature.p7x") -and -not $PfxPath) { Fail "package unexpectedly signed" }

  $verify = Join-Path $stageRoot "verify"
  Remove-Tree $verify
  & $makeappx unpack /o /p $msixPath /d $verify | Out-Null
  if ($LASTEXITCODE -ne 0) { Fail ("makeappx unpack failed: exit " + $LASTEXITCODE) }
  $vDoc = New-Object System.Xml.XmlDocument
  $vDoc.Load((Join-Path $verify "AppxManifest.xml"))
  $vns = New-Object System.Xml.XmlNamespaceManager($vDoc.NameTable)
  $vns.AddNamespace("appx", "http://schemas.microsoft.com/appx/manifest/foundation/windows10")
  $vId = $vDoc.SelectSingleNode("/appx:Package/appx:Identity", $vns)
  if ($vId.Name -ne $IdentityName -or $vId.Publisher -ne $Publisher -or $vId.Version -ne $msixVer -or $vId.ProcessorArchitecture -ne $Arch) {
    Fail "unpacked AppxManifest.xml identity does not match"
  }
  foreach ($need in @("YConnect.exe", "yconnect-install.json", "ui\desktop\index.html", "tools\tray.ps1", "bin\yconnect-input.exe")) {
    if (-not (Test-Path (Join-Path $verify $need))) { Fail ("unpacked package is missing " + $need) }
  }
  if (-not $KeepStage) { Remove-Tree $verify }

  # 5. Optional signing for local sideload testing (the Store signs its own).
  $signed = $false
  if ($PfxPath) {
    if (-not (Test-Path $PfxPath)) { Fail ("pfx not found: " + $PfxPath) }
    $signtool = Find-SignTool
    if (-not $signtool) { Fail "signtool.exe not found - install the Windows SDK" }
    $signArgs = @("sign", "/fd", "SHA256", "/f", $PfxPath)
    if ($PfxPassword) { $signArgs += @("/p", $PfxPassword) }
    $signArgs += @("/d", "YConnect", $msixPath)
    & $signtool @signArgs | Out-Null
    if ($LASTEXITCODE -ne 0) { Fail ("signtool sign failed: exit " + $LASTEXITCODE) }
    $signed = $true
  }

  if (-not $KeepStage) { Remove-Tree $stage }

  $sha = (Get-FileHash -Algorithm SHA256 $msixPath).Hash.ToLower()
  $mb = [math]::Round($size / 1MB, 1)
  Write-Host ("msix: " + $msixPath + " (" + $mb + " MB)")
  Write-Host ("msix: identity " + $IdentityName + " version " + $msixVer + " arch " + $Arch)
  Write-Host ("msix: signed " + $signed + " (unsigned packages are signed by Microsoft Store during certification)")
  Write-Host ("msix: sha256 " + $sha)
  exit 0
} catch {
  Write-Host ("msix: ERROR " + $_.Exception.Message)
  exit 1
}
