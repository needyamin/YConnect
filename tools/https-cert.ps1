<#
 YConnect HTTPS certificate tool.

 Gives https://<pc>:47881 and wss://<pc>:47800 a certificate that browsers trust,
 so the pairing link opens with no "not secure" warning and the WebSocket
 handshake works from https pages.

 Modes
   LocalCa (default)  Create (or reuse) a private "YConnect Local CA", then sign a
                      server certificate for every LAN IPv4 address of this PC,
                      its host name and localhost. The CA is trusted on THIS PC
                      automatically (current-user Trusted Root, no prompt), so
                      browsers on this PC need no approval. Other devices trust
                      it once by installing:
                        data\certs\yconnect-ca.cer
                      served at  http://<pc>:47880/yconnect-ca.cer
                      Pass -NoInstallCa to skip trusting it on this PC.
                      The app renews the leaf automatically before it expires
                      (https.expires.txt) and when the LAN IP changes.
   Pfx                Use a certificate from a public CA (for example Let's
                      Encrypt for a domain you own that resolves to this PC's LAN
                      IP). Browsers trust it everywhere with zero setup:
                        -PfxPath cert.pfx -PfxPassword secret -HostName pc.example.com
                      The source path is remembered (https.source.txt); if that
                      file is replaced by a renewal, the app imports it again on
                      the next start. A public certificate is never overwritten
                      by the local CA.
   LetsEncrypt        Obtain (and renew) a Let's Encrypt certificate
                      automatically with win-acme (wacs.exe), then import it:
                        -Domain pc.example.com -Email you@example.com
                      Requirements: the domain resolves to this PC from the
                      internet, TCP port 80 reaches this PC during validation,
                      and win-acme is installed (or pass -AcmeClient <wacs.exe>).
                      win-acme stores its renewal and scheduled task so the PFX
                      in data\certs\acme\ is refreshed automatically; YConnect
                      picks the renewed PFX up on the next start.
   Refresh            Re-import the PFX named in https.source.txt when it is
                      newer than https.p12 (used by the app at startup).

 Output (data\certs\): https.p12 (leaf certificate + key only), https.pass.txt,
 https.mode.txt (localca|pfx), https.expires.txt (unix seconds),
 https.lan.txt, https_host.txt (Pfx/LetsEncrypt/-HostName), https.source.txt +
 https.source.pass.txt (external PFX), yconnect-ca.cer (DER) and
 yconnect-ca.pem. Restart YConnect afterwards (or let it bootstrap on startup).
#>
param(
  [ValidateSet("LocalCa", "Pfx", "LetsEncrypt", "Refresh")]
  [string]$Mode = "LocalCa",
  [string]$OutDir = (Join-Path $PSScriptRoot "..\data\certs"),
  [string]$HostName = "",
  [string]$LanIp = "",
  [string]$PfxPath = "",
  [string]$PfxPassword = "",
  [string]$Domain = "",
  [string]$Email = "",
  [string]$AcmeClient = "",
  [switch]$Staging,
  [switch]$InstallCa,
  [switch]$NoInstallCa
)
$ErrorActionPreference = "Stop"
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$OutDir = (Resolve-Path $OutDir).Path
$p12Out = Join-Path $OutDir "https.p12"
$passOut = Join-Path $OutDir "https.pass.txt"
$hostOut = Join-Path $OutDir "https_host.txt"
$lanOut = Join-Path $OutDir "https.lan.txt"
$modeOut = Join-Path $OutDir "https.mode.txt"
$expOut = Join-Path $OutDir "https.expires.txt"
$sourceOut = Join-Path $OutDir "https.source.txt"
$sourcePassOut = Join-Path $OutDir "https.source.pass.txt"
$caOut = Join-Path $OutDir "yconnect-ca.cer"
$caPemOut = Join-Path $OutDir "yconnect-ca.pem"

function Lock-File([string]$f) {
  $me = "$env:USERDOMAIN\$env:USERNAME"
  & icacls $f /inheritance:r /grant:r "${me}:(R,W)" | Out-Null
}
function New-Pass { "yc-" + [guid]::NewGuid().ToString("N").Substring(0, 20) }

function Export-LeafPfx($cert, [string]$path, [string]$password) {
  # X509Certificate2.Export(Pfx) writes ONLY this certificate and its private
  # key. Export-PfxCertificate would also embed the parent CA, and the TLS
  # listener would then present the CA certificate instead of the server leaf.
  $bytes = $cert.Export([System.Security.Cryptography.X509Certificates.X509ContentType]::Pfx, $password)
  [System.IO.File]::WriteAllBytes($path, $bytes)
}

function Trust-LocalCa([string]$cerPath) {
  # certutil adds the CA to the current user's Trusted Root store silently
  # (no UAC prompt, no browser warning). Browsers on this PC now trust
  # https://<pc>:47881 and wss://<pc>:47800 without any click-through.
  $out = & certutil.exe -user -addstore -f Root $cerPath 2>&1 | Out-String
  if ($LASTEXITCODE -eq 0) {
    Write-Host "Trusted the local CA for this Windows user (no browser warning on this PC)."
    return $true
  }
  Write-Host "Could not add the CA to the current-user Trusted Root store automatically:"
  Write-Host ("  " + $out.Trim())
  Write-Host "  Import it manually: double-click $cerPath > Install Certificate > Current User > Trusted Root Certification Authorities."
  return $false
}

function Get-UnixSeconds($cert) {
  $epoch = New-Object DateTime(1970, 1, 1, 0, 0, 0, [DateTimeKind]::Utc)
  return [int64](($cert.NotAfter.ToUniversalTime() - $epoch).TotalSeconds)
}

function Write-Markers([string]$mode, $cert) {
  Set-Content -Path $modeOut -Value $mode -NoNewline -Encoding ascii
  Set-Content -Path $expOut -Value ([string](Get-UnixSeconds $cert)) -NoNewline -Encoding ascii
}

function Clear-LocalCaFiles {
  Remove-Item $caOut -ErrorAction SilentlyContinue
  Remove-Item $caPemOut -ErrorAction SilentlyContinue
}

function Clear-SourceMarkers {
  Remove-Item $sourceOut -ErrorAction SilentlyContinue
  Remove-Item $sourcePassOut -ErrorAction SilentlyContinue
}

function Write-SourceMarkers([string]$path, [string]$password) {
  Set-Content -Path $sourceOut -Value $path -NoNewline -Encoding ascii
  Set-Content -Path $sourcePassOut -Value $password -NoNewline -Encoding ascii
  Lock-File $sourceOut
  Lock-File $sourcePassOut
}

function Pick-LanMarker([string]$explicitIp, $ips) {
  if ($explicitIp) { return $explicitIp }
  $ip = ($ips | Where-Object { $_ -like "192.168.*" -or $_ -like "10.*" } | Select-Object -First 1)
  if (-not $ip) { $ip = ($ips | Where-Object { $_ -ne "127.0.0.1" } | Select-Object -First 1) }
  if (-not $ip) { $ip = "127.0.0.1" }
  return $ip
}

function Get-LocalIPv4 {
  return @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
    Where-Object { $_.IPAddress -notlike '169.254.*' -and $_.PrefixOrigin -ne 'WellKnown' } |
    Select-Object -ExpandProperty IPAddress -Unique)
}

# Imports a PFX from a public CA (or Let's Encrypt) as the YConnect TLS identity.
# Only the leaf certificate and its key are exported to https.p12; the parent
# chain stays in the source PFX. The source path + password are remembered so a
# renewal written to the same path is picked up on the next start.
function Import-PublicPfx([string]$src, [string]$password, [string]$hostName, [string]$explicitLanIp) {
  if (-not $src -or -not (Test-Path -LiteralPath $src)) { throw "Pass -PfxPath <file.pfx> (and -PfxPassword)." }
  $srcAbs = (Resolve-Path -LiteralPath $src).Path
  $sec = ConvertTo-SecureString -String $password -Force -AsPlainText
  $c = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2 -ArgumentList $srcAbs, $sec, ([System.Security.Cryptography.X509Certificates.X509KeyStorageFlags]::Exportable)
  if (-not $c.HasPrivateKey) { throw "That PFX has no private key." }
  $pass = New-Pass
  Export-LeafPfx $c $p12Out $pass
  Set-Content -Path $passOut -Value $pass -NoNewline -Encoding ascii
  Write-Markers "pfx" $c
  if ($hostName) { Set-Content -Path $hostOut -Value $hostName -NoNewline -Encoding ascii } else { Remove-Item $hostOut -ErrorAction SilentlyContinue }
  $ips = Get-LocalIPv4
  if ($explicitLanIp -and ($ips -notcontains $explicitLanIp)) { $ips += $explicitLanIp }
  Set-Content -Path $lanOut -Value (Pick-LanMarker $explicitLanIp $ips) -NoNewline -Encoding ascii
  Write-SourceMarkers $srcAbs $password
  Clear-LocalCaFiles
  foreach ($f in @($p12Out, $passOut, $modeOut, $expOut, $lanOut)) { Lock-File $f }
  Write-Host "Imported $($c.Subject) (expires $($c.NotAfter.ToString('yyyy-MM-dd')))."
  if ($hostName) { Write-Host "Pairing links will use https://${hostName}:47881/" }
  else { Write-Host "Tip: pass -HostName <name> matching the certificate so pairing links use that name." }
  Write-Host "The app re-imports $srcAbs automatically when a renewal replaces that file."
  Write-Host "Restart YConnect (start.bat) to apply."
}

function Find-AcmeClient([string]$explicit) {
  $cands = @()
  if ($explicit) { $cands += $explicit }
  $cmd = Get-Command wacs.exe -ErrorAction SilentlyContinue
  if ($cmd) { $cands += $cmd.Source }
  $cands += (Join-Path $env:LOCALAPPDATA "Programs\win-acme\wacs.exe")
  $cands += (Join-Path $env:ProgramFiles "win-acme\wacs.exe")
  $cands += (Join-Path ${env:ProgramFiles(x86)} "win-acme\wacs.exe")
  $cands += "C:\win-acme\wacs.exe"
  foreach ($p in $cands) {
    if ($p -and (Test-Path -LiteralPath $p)) { return (Resolve-Path -LiteralPath $p).Path }
  }
  return ""
}

if ($Mode -eq "Pfx") {
  if (-not $PfxPath -or -not (Test-Path -LiteralPath $PfxPath)) { throw "Pass -PfxPath <file.pfx> (and -PfxPassword)." }
  Import-PublicPfx -src $PfxPath -password $PfxPassword -hostName $HostName -explicitLanIp $LanIp
  exit 0
}

if ($Mode -eq "Refresh") {
  if (-not (Test-Path -LiteralPath $sourceOut)) { Write-Host "No external certificate source configured."; exit 0 }
  $src = (Get-Content -LiteralPath $sourceOut -Raw).Trim()
  if (-not $src -or -not (Test-Path -LiteralPath $src)) {
    Write-Host "External certificate source is missing: $src (keeping the current https.p12)."
    exit 0
  }
  $pw = ""
  if (Test-Path -LiteralPath $sourcePassOut) { $pw = (Get-Content -LiteralPath $sourcePassOut -Raw).Trim() }
  $hostName = ""
  if (Test-Path -LiteralPath $hostOut) { $hostName = (Get-Content -LiteralPath $hostOut -Raw).Trim() }
  Import-PublicPfx -src $src -password $pw -hostName $hostName -explicitLanIp $LanIp
  exit 0
}

if ($Mode -eq "LetsEncrypt") {
  $dom = $Domain
  if (-not $dom) { $dom = $HostName }
  if (-not $dom) { throw "Pass -Domain pc.example.com (a public name that resolves to this PC) and -Email you@example.com." }
  if (-not $Email) { throw "Pass -Email you@example.com (Let's Encrypt account / expiry notices)." }
  $client = Find-AcmeClient $AcmeClient
  if (-not $client) {
    throw ("win-acme (wacs.exe) was not found. Install it from https://github.com/win-acme/win-acme/releases " +
      "(unzip, run wacs.exe once, or pass -AcmeClient <path\to\wacs.exe>), then run this command again. " +
      "Let's Encrypt also needs $dom to resolve to this PC from the internet and TCP port 80 to reach this PC.")
  }
  $acmeDir = Join-Path $OutDir "acme"
  New-Item -ItemType Directory -Force -Path $acmeDir | Out-Null
  $lePass = New-Pass
  $leArgs = @(
    "--source", "manual", "--host", $dom,
    "--validation", "selfhosting", "--validationmode", "http-01",
    "--store", "pfxfile", "--pfxfilepath", $acmeDir, "--pfxfilename", "yconnect-le", "--pfxpassword", $lePass,
    "--accepttos", "--emailaddress", $Email
  )
  if ($Staging) { $leArgs += @("--baseuri", "https://acme-staging-v02.api.letsencrypt.org/directory") }
  Write-Host "Requesting a Let's Encrypt certificate for $dom with $client ..."
  Write-Host "  (the domain must resolve to this PC and TCP port 80 must reach it for HTTP-01 validation)"
  if ([System.IO.Path]::GetExtension($client).ToLower() -eq ".ps1") {
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $client @leArgs
  } else {
    & $client @leArgs
  }
  if ($LASTEXITCODE -ne 0) { throw "win-acme exited with code $LASTEXITCODE; no certificate was imported." }
  $pfx = Join-Path $acmeDir "yconnect-le.pfx"
  if (-not (Test-Path -LiteralPath $pfx)) {
    $found = Get-ChildItem -LiteralPath $acmeDir -Filter "*.pfx" -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if ($found) { $pfx = $found.FullName }
  }
  if (-not (Test-Path -LiteralPath $pfx)) { throw "win-acme finished but no PFX was found in $acmeDir." }
  Import-PublicPfx -src $pfx -password $lePass -hostName $dom -explicitLanIp $LanIp
  Write-Host "Let's Encrypt certificate installed. win-acme keeps the renewal task; YConnect imports the renewed PFX on the next start."
  exit 0
}

# ---- LocalCa ---------------------------------------------------------------
$caSubject = "CN=YConnect Local CA ($env:COMPUTERNAME)"
$ca = Get-ChildItem Cert:\CurrentUser\My | Where-Object { $_.Subject -eq $caSubject -and $_.HasPrivateKey -and $_.NotAfter -gt (Get-Date).AddDays(30) } | Sort-Object NotAfter -Descending | Select-Object -First 1
$caIsNew = $false
if (-not $ca) {
  Write-Host "Creating local CA: $caSubject"
  $ca = New-SelfSignedCertificate -Type Custom -Subject $caSubject `
    -KeyAlgorithm RSA -KeyLength 2048 -HashAlgorithm SHA256 `
    -KeyExportPolicy Exportable -KeyUsage CertSign, CRLSign, DigitalSignature `
    -CertStoreLocation "Cert:\CurrentUser\My" `
    -TextExtension @("2.5.29.19={critical}{text}CA=true&pathlength=0") `
    -NotAfter (Get-Date).AddYears(10)
  $caIsNew = $true
} else {
  Write-Host "Reusing existing local CA (expires $($ca.NotAfter.ToString('yyyy-MM-dd')))."
}

$ips = Get-LocalIPv4
if ($LanIp -and ($ips -notcontains $LanIp)) { $ips += $LanIp }
if ($ips -notcontains "127.0.0.1") { $ips += "127.0.0.1" }
$names = @("localhost", $env:COMPUTERNAME)
if ($HostName) { $names += $HostName }
$names = @($names | Where-Object { $_ } | Select-Object -Unique)
$ips = @($ips | Select-Object -Unique)
$sanParts = @()
foreach ($n in $names) { $sanParts += "DNS=$n" }
foreach ($i in $ips) { $sanParts += "IPAddress=$i" }
$san = "2.5.29.17={text}" + ($sanParts -join "&")

$leafSubject = "CN=YConnect PC ($env:COMPUTERNAME)"
$leaf = $null
$existing = @()
if (-not $caIsNew) {
  # A freshly created CA has no leaf yet; an old leaf with the same subject
  # would not chain to the new CA key, so never reuse across CA rotation.
  $existing = Get-ChildItem Cert:\CurrentUser\My |
    Where-Object { $_.Subject -eq $leafSubject -and $_.Issuer -eq $ca.Subject -and $_.HasPrivateKey -and $_.NotAfter -gt (Get-Date).AddDays(30) } |
    Sort-Object NotAfter -Descending
}
foreach ($cand in $existing) {
  $sanExt = $cand.Extensions | Where-Object { $_.Oid.Value -eq "2.5.29.17" } | Select-Object -First 1
  if (-not $sanExt) { continue }
  $sanText = $sanExt.Format($false)
  $covers = $true
  foreach ($n in $names) { if ($sanText -notmatch ("DNS Name=" + [regex]::Escape($n))) { $covers = $false; break } }
  if ($covers) {
    foreach ($i in $ips) { if ($sanText -notmatch ("IP Address=" + [regex]::Escape($i))) { $covers = $false; break } }
  }
  if ($covers) { $leaf = $cand; break }
}
if ($leaf) {
  Write-Host "Reusing existing server certificate (expires $($leaf.NotAfter.ToString('yyyy-MM-dd')))."
} else {
  Write-Host "Creating server certificate for: $($sanParts -join ', ')"
  $leaf = New-SelfSignedCertificate -Type Custom -Subject $leafSubject `
    -Signer $ca -KeyAlgorithm RSA -KeyLength 2048 -HashAlgorithm SHA256 `
    -KeyExportPolicy Exportable -KeyUsage DigitalSignature, KeyEncipherment `
    -CertStoreLocation "Cert:\CurrentUser\My" `
    -TextExtension @($san, "2.5.29.37={text}1.3.6.1.5.5.7.3.1", "2.5.29.19={text}CA=false") `
    -NotAfter (Get-Date).AddDays(800)
}

$pass = New-Pass
Export-LeafPfx $leaf $p12Out $pass
Set-Content -Path $passOut -Value $pass -NoNewline -Encoding ascii
Write-Markers "localca" $leaf
Export-Certificate -Cert $ca -FilePath $caOut -Type CERT | Out-Null   # DER .cer
$caB64 = [Convert]::ToBase64String($ca.RawData, [System.Base64FormattingOptions]::InsertLineBreaks)
$caPem = "-----BEGIN CERTIFICATE-----`n$caB64`n-----END CERTIFICATE-----`n"
[System.IO.File]::WriteAllText($caPemOut, $caPem, [System.Text.Encoding]::ASCII)
Clear-SourceMarkers
if ($HostName) { Set-Content -Path $hostOut -Value $HostName -NoNewline -Encoding ascii } else { Remove-Item $hostOut -ErrorAction SilentlyContinue }
Set-Content -Path $lanOut -Value (Pick-LanMarker $LanIp $ips) -NoNewline -Encoding ascii
foreach ($f in @($p12Out, $passOut, $modeOut, $expOut, $lanOut)) { Lock-File $f }

$trusted = $false
if (-not $NoInstallCa) {
  $trusted = Trust-LocalCa $caOut
}

Write-Host ""
Write-Host "Server certificate valid for: $($sanParts -join ', ')"
Write-Host "Expires: $($leaf.NotAfter.ToString('yyyy-MM-dd')) (renewed automatically before then)"
Write-Host "Wrote: https.p12 (leaf only), https.pass.txt, yconnect-ca.cer/.pem in $OutDir"
Write-Host ""
Write-Host "NEXT:"
Write-Host "  1. Restart YConnect (start.bat)."
Write-Host "  2. This PC trusts the local CA in the current-user Trusted Root store (browsers need no warning)."
Write-Host "  3. Other devices install the CA once:"
Write-Host "       open http://<pc-ip>:47880/yconnect-ca.cer  ->  install into 'Trusted Root Certification Authorities'"
Write-Host "       (Windows: double-click > Install Certificate > Local Machine/Current User > Trusted Root."
Write-Host "        Android: Settings > Security > Install a certificate > CA certificate."
Write-Host "        iOS: install the profile, then Settings > General > About > Certificate Trust Settings.)"
Write-Host "  4. The Pair dialog now copies an https:// link that opens with no warning."
Write-Host ""
Write-Host "Using a public domain? Run -Mode LetsEncrypt -Domain <name> -Email <address> (win-acme)"
Write-Host "or -Mode Pfx -PfxPath cert.pfx -PfxPassword <pass> -HostName <name> for a Let's Encrypt / public CA file."
