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
   Pfx                Use a certificate from a public CA (for example Let's
                      Encrypt for a domain you own that resolves to this PC's LAN
                      IP). Browsers trust it everywhere with zero setup:
                        -PfxPath cert.pfx -PfxPassword secret -HostName pc.example.com

 Output (data\certs\): https.p12 (leaf certificate + key only), https.pass.txt,
 https.lan.txt, https_host.txt (Pfx/-HostName), yconnect-ca.cer (DER) and
 yconnect-ca.pem. Restart YConnect afterwards (or let it bootstrap on startup).
 Re-run LocalCa whenever the PC's LAN IP changes (the certificate lists IPs).
#>
param(
  [ValidateSet("LocalCa", "Pfx")]
  [string]$Mode = "LocalCa",
  [string]$OutDir = (Join-Path $PSScriptRoot "..\data\certs"),
  [string]$HostName = "",
  [string]$LanIp = "",
  [string]$PfxPath = "",
  [string]$PfxPassword = "",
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

if ($Mode -eq "Pfx") {
  if (-not $PfxPath -or -not (Test-Path $PfxPath)) { throw "Pass -PfxPath <file.pfx> (and -PfxPassword)." }
  $sec = ConvertTo-SecureString -String $PfxPassword -Force -AsPlainText
  $c = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2 -ArgumentList (Resolve-Path $PfxPath).Path, $sec, ([System.Security.Cryptography.X509Certificates.X509KeyStorageFlags]::Exportable)
  if (-not $c.HasPrivateKey) { throw "That PFX has no private key." }
  $pass = New-Pass
  Export-LeafPfx $c $p12Out $pass
  Set-Content -Path $passOut -Value $pass -NoNewline -Encoding ascii
  if ($HostName) { Set-Content -Path $hostOut -Value $HostName -NoNewline -Encoding ascii } else { Remove-Item $hostOut -ErrorAction SilentlyContinue }
  if ($LanIp) { Set-Content -Path $lanOut -Value $LanIp -NoNewline -Encoding ascii } else { Remove-Item $lanOut -ErrorAction SilentlyContinue }
  Remove-Item $caOut -ErrorAction SilentlyContinue
  Remove-Item $caPemOut -ErrorAction SilentlyContinue
  foreach ($f in @($p12Out, $passOut)) { Lock-File $f }
  Write-Host "Imported $($c.Subject) (expires $($c.NotAfter.ToString('yyyy-MM-dd')))."
  if ($HostName) { Write-Host "Pairing links will use https://$HostName:47881/" }
  Write-Host "Restart YConnect (start.bat) to apply."
  exit 0
}

# ---- LocalCa ---------------------------------------------------------------
$caSubject = "CN=YConnect Local CA ($env:COMPUTERNAME)"
$ca = Get-ChildItem Cert:\CurrentUser\My | Where-Object { $_.Subject -eq $caSubject -and $_.HasPrivateKey -and $_.NotAfter -gt (Get-Date).AddDays(30) } | Sort-Object NotAfter -Descending | Select-Object -First 1
if (-not $ca) {
  Write-Host "Creating local CA: $caSubject"
  $ca = New-SelfSignedCertificate -Type Custom -Subject $caSubject `
    -KeyAlgorithm RSA -KeyLength 2048 -HashAlgorithm SHA256 `
    -KeyExportPolicy Exportable -KeyUsage CertSign, CRLSign, DigitalSignature `
    -CertStoreLocation "Cert:\CurrentUser\My" `
    -TextExtension @("2.5.29.19={critical}{text}CA=true&pathlength=0") `
    -NotAfter (Get-Date).AddYears(10)
} else {
  Write-Host "Reusing existing local CA (expires $($ca.NotAfter.ToString('yyyy-MM-dd')))."
}

$ips = @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
  Where-Object { $_.IPAddress -notlike '169.254.*' -and $_.PrefixOrigin -ne 'WellKnown' } |
  Select-Object -ExpandProperty IPAddress -Unique)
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
$existing = Get-ChildItem Cert:\CurrentUser\My |
  Where-Object { $_.Subject -eq $leafSubject -and $_.Issuer -eq $ca.Subject -and $_.HasPrivateKey -and $_.NotAfter -gt (Get-Date).AddDays(30) } |
  Sort-Object NotAfter -Descending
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
Export-Certificate -Cert $ca -FilePath $caOut -Type CERT | Out-Null   # DER .cer
$caB64 = [Convert]::ToBase64String($ca.RawData, [System.Base64FormattingOptions]::InsertLineBreaks)
$caPem = "-----BEGIN CERTIFICATE-----`n$caB64`n-----END CERTIFICATE-----`n"
[System.IO.File]::WriteAllText($caPemOut, $caPem, [System.Text.Encoding]::ASCII)
if ($HostName) { Set-Content -Path $hostOut -Value $HostName -NoNewline -Encoding ascii } else { Remove-Item $hostOut -ErrorAction SilentlyContinue }
$markerIp = $LanIp
if (-not $markerIp) {
  $markerIp = ($ips | Where-Object { $_ -like "192.168.*" -or $_ -like "10.*" } | Select-Object -First 1)
  if (-not $markerIp) { $markerIp = ($ips | Where-Object { $_ -ne "127.0.0.1" } | Select-Object -First 1) }
  if (-not $markerIp) { $markerIp = "127.0.0.1" }
}
Set-Content -Path $lanOut -Value $markerIp -NoNewline -Encoding ascii
foreach ($f in @($p12Out, $passOut)) { Lock-File $f }

$trusted = $false
if (-not $NoInstallCa) {
  $trusted = Trust-LocalCa $caOut
}

Write-Host ""
Write-Host "Server certificate valid for: $($sanParts -join ', ')"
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
