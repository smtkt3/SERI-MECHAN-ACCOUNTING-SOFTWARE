$ErrorActionPreference='Stop'
$address='http://127.0.0.1:4867'
$profileArgs=@()
if (Test-Path -LiteralPath (Join-Path $env:LOCALAPPDATA 'Seri Mechan Accounting/Subscriptions/password-test.active')) {
  $profileArgs=@('-PasswordTest')
}
function Test-PlatformWeb {
  try {return (Invoke-WebRequest -Uri $address -TimeoutSec 3).Content.Contains('Seri Mechan · Super Admin')} catch {return $false}
}
if (!(Test-PlatformWeb)) {
  docker desktop status
  if ($LASTEXITCODE -ne 0) {docker desktop start --timeout 100}
  pwsh -NoProfile -File (Join-Path $PSScriptRoot 'Start.ps1') -Action Start @profileArgs
  if ($LASTEXITCODE -ne 0) {throw 'Could not start the selected profile.'}
  for ($i=0; $i -lt 12 -and !(Test-PlatformWeb); $i++) {Start-Sleep -Seconds 1}
}
if (!(Test-PlatformWeb)) {throw 'The Super Admin listener is unavailable. Check the local installation.'}
Start-Process -FilePath $address
