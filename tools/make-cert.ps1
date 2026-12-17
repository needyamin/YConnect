param(
  [string]$OutDir = (Join-Path $PSScriptRoot "..\data\certs"),
  [string]$Pass = ""
)
$ErrorActionPreference = "Stop"
if (-not $Pass) { $Pass = "yc-" + [guid]::NewGuid().ToString("N").Substring(0,16) }
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$ip = (Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
       Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' } |
       Select-Object -First 1 -ExpandProperty IPAddress)
if (-not $ip) { $ip = "127.0.0.1" }
$san = "2.5.29.17={text}DNS=localhost&IPAddress=127.0.0.1&IPAddress=$ip&DNS=$env:COMPUTERNAME"
$cert = New-SelfSignedCertificate -Type Custom -Subject "CN=YConnect Local" `
  -KeyAlgorithm RSA -KeyLength 2048 -HashAlgorithm SHA256 `
  -KeyExportPolicy Exportable -KeyUsage DigitalSignature,KeyEncipherment `
  -CertStoreLocation "Cert:\CurrentUser\My" -TextExtension @($san) -NotAfter (Get-Date).AddYears(2)
$sec = ConvertTo-SecureString -String $Pass -Force -AsPlainText
$p12 = Join-Path $OutDir "server.p12"
$cer = Join-Path $OutDir "server.cer"
$passFile = Join-Path $OutDir "pass.txt"
Export-PfxCertificate -Cert $cert -FilePath $p12 -Password $sec | Out-Null
# server.cer is PEM (Base64), because tls_connect's ca_cert option reads PEM text.
$b64 = [Convert]::ToBase64String($cert.RawData, [System.Base64FormattingOptions]::InsertLineBreaks)
$pem = "-----BEGIN CERTIFICATE-----`n$b64`n-----END CERTIFICATE-----`n"
[System.IO.File]::WriteAllText($cer, $pem, [System.Text.Encoding]::ASCII)
Set-Content -Path $passFile -Value $Pass -NoNewline -Encoding ascii

# Lock the files down to the current user only (remove inherited ACEs).
$me = "$env:USERDOMAIN\$env:USERNAME"
foreach ($f in @($p12, $cer, $passFile)) {
  & icacls $f /inheritance:r /grant:r "${me}:(R,W)" | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "icacls failed for $f" }
}

Write-Host "Wrote server.p12 (SAN: $san)"
Write-Host "Wrote server.cer and pass.txt; ACL restricted to $me"
