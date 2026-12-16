#requires -Version 7.2
param([switch]$CheckOnly)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
if (Test-Path -LiteralPath (Join-Path $env:LOCALAPPDATA 'Seri Mechan Accounting/Subscriber CLI/desktop.active')) {
  pwsh -NoProfile -File (Join-Path $PSScriptRoot '../subscribers/Local.ps1') -Action $(if ($CheckOnly) {'Check'} else {'Start'})
  if (!$CheckOnly) {Start-Process -FilePath 'http://127.0.0.1:54877/sign-in'}
  return
}
$folder = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Seri Mechan Accounting/Subscriptions'
$profileArgs = @()
$gateway = 'seri-subscriptions-gateway-1'
if (Test-Path -LiteralPath (Join-Path $folder 'password-test.active')) {
  $folder += '-password-test'
  $gateway = 'seri-subscriptions-password-test-gateway-1'
  $profileArgs = @('-PasswordTest')
}
$certificate = (Resolve-Path -LiteralPath (Join-Path $folder 'root.crt')).Path
$hash = (Get-FileHash -LiteralPath $certificate -Algorithm SHA256).Hash
$profile = Join-Path $folder ('subscriber-firefox-' + $hash.Substring(0,16))
$marker = Join-Path $profile 'subscription-root.sha256'
$browser = Join-Path $env:ProgramFiles 'Mozilla Firefox\firefox.exe'
if (!(Test-Path -LiteralPath $browser)) {throw 'Firefox is required for the separate subscriber browser.'}
pwsh -NoProfile -File (Join-Path $PSScriptRoot 'Start.ps1') -Action Verify @profileArgs
if ((docker context inspect desktop-linux --format '{{.Endpoints.docker.Host}}') -notlike 'npipe:*') {
  throw 'Use the local Docker Desktop engine.'
}
# Compare with the running subscription gateway before trusting the public certificate.
$gatewayHash = (docker --context desktop-linux exec $gateway sha256sum /data/caddy/pki/authorities/local/root.crt).Split(' ')[0]
if ($hash -ne $gatewayHash) { throw 'The subscriber gateway certificate has changed.' }
if ($CheckOnly -or !(Test-Path -LiteralPath $marker)) {
  $image = 'postgres:17.12-alpine@sha256:f9cf3e1f0066f0eb0c48707d864f0ac5941e9ff454a072077d97a4d278d07d73'
  $mount = @('--tmpfs','/profile')
  if (!$CheckOnly) {
    if (Test-Path -LiteralPath (Join-Path $profile 'cert9.db')) { throw 'An unexpected browser profile already exists.' }
    [void][IO.Directory]::CreateDirectory($profile)
    $mount = @('--mount',"type=bind,source=$profile,target=/profile")
  }
  $install = 'set -eu; apk add --no-cache nss-tools >/dev/null; certutil -N --empty-password -d sql:/profile; certutil -A -d sql:/profile -n subscriber-local -t "C,," -a -i /public-ca.crt; certutil -V -d sql:/profile -n subscriber-local -u L'
  docker --context desktop-linux run --rm @mount --mount "type=bind,source=$certificate,target=/public-ca.crt,readonly" --entrypoint sh $image -c $install
  if ($CheckOnly) {return}
  [IO.File]::WriteAllText($marker,$hash)
}
if ([IO.File]::ReadAllText($marker) -ne $hash) {throw 'Unexpected subscriber certificate fingerprint.'}
Start-Process -FilePath $browser -ArgumentList @('-no-remote','-profile',('"'+$profile+'"'),'https://localhost:54877/sign-in') -WindowStyle Normal
