#requires -Version 7.2
[CmdletBinding()]
param([ValidateSet('Prepare','Open')][string]$Action='Open')
$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$true
$folder=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Seri Mechan Accounting/HQ Credentialed'
$certificate=(Resolve-Path -LiteralPath (Join-Path $folder 'candidate-root.crt')).Path
$fingerprint=(Get-FileHash -LiteralPath $certificate -Algorithm SHA256).Hash
$profile=Join-Path $folder ('firefox-'+$fingerprint.Substring(0,16))
$marker=Join-Path $profile 'candidate-ca.sha256'
if (!(Test-Path -LiteralPath $marker)) {
  $engine=docker context inspect desktop-linux --format '{{.Endpoints.docker.Host}}'
  if ($engine -notlike 'npipe:*') { throw 'A local Docker Desktop engine is required.' }
  if (Test-Path -LiteralPath (Join-Path $profile 'cert9.db')) {throw 'This Firefox profile already has a certificate store. Use Firefox to inspect it before retrying.'}
  [void][IO.Directory]::CreateDirectory($profile)
  $image='postgres:17.12-alpine@sha256:f9cf3e1f0066f0eb0c48707d864f0ac5941e9ff454a072077d97a4d278d07d73'
  $install='set -eu; apk add --no-cache nss-tools >/dev/null; certutil -N --empty-password -d sql:/profile; certutil -A -d sql:/profile -n seri-hq-local -t "C,," -a -i /public-ca.crt; certutil -V -d sql:/profile -n seri-hq-local -u L'
  docker --context desktop-linux run --rm --mount "type=bind,source=$profile,target=/profile" --mount "type=bind,source=$certificate,target=/public-ca.crt,readonly" --entrypoint sh $image -c $install
  [IO.File]::WriteAllText($marker,$fingerprint)
}
if ([IO.File]::ReadAllText($marker) -ne $fingerprint) {throw 'Unexpected certificate fingerprint.'}
if ($Action -eq 'Prepare') {Write-Output 'The dedicated Firefox profile trusts the candidate certificate.'; return}
$browser=@("${env:ProgramFiles}\Mozilla Firefox\firefox.exe","${env:ProgramFiles(x86)}\Mozilla Firefox\firefox.exe") | Where-Object {Test-Path -LiteralPath $_} | Select-Object -First 1
if (!$browser) {throw 'Firefox is required to open this dedicated profile.'}
Start-Process -FilePath $browser -ArgumentList @('-no-remote','-profile',('"'+$profile+'"'),'https://127.0.0.1:4866/sign-in') -WindowStyle Normal
