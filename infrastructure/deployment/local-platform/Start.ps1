param([ValidateSet('Install','Start','Build','ShowPassword','Verify','Infrastructure','Api','Provision','Services','Pause','Test','StopWeb')][string]$Action='Start',[switch]$Rehearsal,[switch]$PasswordTest)
$ErrorActionPreference='Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '../../..')).Path
$homeDir = Join-Path $env:LOCALAPPDATA 'Seri Mechan Accounting\Subscriptions'
$project='seri-subscriptions'
$testMarker=Join-Path $homeDir 'password-test.active'
if ($Rehearsal) {
  $homeDir = Join-Path $env:LOCALAPPDATA 'Seri Mechan Accounting\Subscriptions-rehearsal'
  $project='seri-subscriptions-rehearsal'
}
$env:PLATFORM_DATABASE='seri_subscriptions'
$env:PLATFORM_TEST_PROFILE='0'
$env:PLATFORM_SUBSCRIBER_SITE=''
$env:PLATFORM_SUBSCRIBER_AUTH=''
$env:PLATFORM_TEST_UNTIL=''
if ($PasswordTest) {
  $homeDir += '-password-test'
  $project += '-password-test'
  $env:PLATFORM_DATABASE='seri_subscriptions_test'
  $env:PLATFORM_TEST_PROFILE='1'
}
$keys = Join-Path $homeDir 'platform.dpapi'
$cert = Join-Path $homeDir 'root.crt'
function Confirm-PlatformStep {if ($LASTEXITCODE -ne 0) {throw 'Platform operation failed'}}
function Invoke-PlatformCompose {docker compose -p $project -f (Join-Path $PSScriptRoot compose.yaml) @args; Confirm-PlatformStep}
Push-Location $root
try {
  if ($Action -eq 'Build') {
    corepack pnpm --filter @erp/contracts build; Confirm-PlatformStep
    corepack pnpm --filter @erp/api build; Confirm-PlatformStep
    Push-Location apps/web/super-admin
    try {node ../node_modules/next/dist/bin/next build --webpack; Confirm-PlatformStep} finally {Pop-Location}
    return
  }
  if (!(Test-Path $keys)) {
    if ($Action -notin 'Install','Infrastructure') {throw 'Run Install first'}
    New-Item -ItemType Directory -Force $homeDir | Out-Null
    $json = node infrastructure/deployment/local-hq/generate-secrets.cjs
    Confirm-PlatformStep
    if ($PasswordTest) {
      $initial = $json | ConvertFrom-Json
      if (!$Rehearsal) {
        $secret = Read-Host -Prompt 'New temporary test password (minimum 16 characters)' -AsSecureString
        if ($secret.Length -lt 16 -or $secret.Length -gt 96) {throw 'Use 16 to 96 characters.'}
        $initial.HQ_ADMIN_PASSWORD = ([pscredential]::new('test',$secret)).GetNetworkCredential().Password
      }
      $initial | Add-Member -NotePropertyName TestUntil -NotePropertyValue ([DateTimeOffset]::UtcNow.AddDays(7).ToUnixTimeSeconds().ToString())
      $json = $initial | ConvertTo-Json -Compress
    }
    ConvertTo-SecureString -String $json -AsPlainText -Force | ConvertFrom-SecureString | Set-Content -Path $keys -NoNewline
  }
  $config = ([pscredential]::new('local',(Get-Content $keys -Raw | ConvertTo-SecureString))).GetNetworkCredential().Password | ConvertFrom-Json
  if ($PasswordTest) {
    $expiry = [DateTimeOffset]::FromUnixTimeSeconds([long]$config.TestUntil)
    if ($Action -notin 'Pause','StopWeb' -and ($expiry -le [DateTimeOffset]::UtcNow -or $expiry -gt [DateTimeOffset]::UtcNow.AddDays(7))) {throw 'The local test has ended. Run Restore Super Admin.cmd.'}
    $env:PLATFORM_TEST_UNTIL = $expiry.ToString('o')
    Write-Output ('Local test ends ' + $expiry.ToLocalTime().ToString('dd MMM yyyy HH:mm:ss zzz'))
  }
  if ($Action -eq 'ShowPassword') {
    Add-Type -AssemblyName PresentationFramework
    $choice = [System.Windows.MessageBox]::Show(
      ("Username   super-admin" + [Environment]::NewLine + "Password   " + $config.HQ_ADMIN_PASSWORD +
       [Environment]::NewLine + [Environment]::NewLine + 'Copy just the password to the Windows clipboard?'),
      'Seri Mechan · Local Super Admin', 'YesNo', 'Question', 'No')
    if ($choice -eq 'Yes') { [System.Windows.Clipboard]::SetText($config.HQ_ADMIN_PASSWORD) }
    return
  }
  foreach ($v in $config.PSObject.Properties){Set-Item "Env:$($v.Name)" $v.Value}
  $env:HQ_CA_FILE=$cert
  $env:HQ_WEB_ORIGIN='https://localhost:54877'
  if ($Action -eq 'Test') {
    if (!$Rehearsal) {throw 'Use the isolated rehearsal only'}
    $env:NODE_EXTRA_CA_CERTS=$cert
    $env:PLATFORM_TEST_HOME=$homeDir
    node infrastructure/deployment/local-platform/verify.cjs; Confirm-PlatformStep
    node apps/web/super-admin/tests/smoke.cjs; Confirm-PlatformStep
    return
  }
  if ($Action -in 'Pause','StopWeb') {
    $pidFile=Join-Path $homeDir web.pid
    if (Test-Path $pidFile) {
      $webId=[int](Get-Content $pidFile)
      $process=Get-CimInstance Win32_Process -Filter "ProcessId=$webId"
      if ($process -and $process.CommandLine -match 'next.*start.*4867' -and (Get-NetTCPConnection -LocalPort 4867 -State Listen -ErrorAction SilentlyContinue).OwningProcess -eq $webId) {Stop-Process -Id $webId}
    }
    if ($Action -eq 'Pause') {Invoke-PlatformCompose stop}
    return
  }
  if ($Action -in 'Install','Infrastructure','Provision') {
    Invoke-PlatformCompose up -d --wait database identity gateway
    for($i=0; $i -lt 20; $i++) {
      docker compose -p $project -f (Join-Path $PSScriptRoot compose.yaml) cp gateway:/data/caddy/pki/authorities/local/root.crt $cert 2>$null
      if ($LASTEXITCODE -eq 0) {break}
      Start-Sleep -Seconds 1
    }
    Confirm-PlatformStep
    if ($Action -eq 'Infrastructure') {return}
    $env:DIRECT_DATABASE_URL="postgresql://erp_migrator:$($config.HQ_MIGRATOR)@127.0.0.1:54876/$($env:PLATFORM_DATABASE)"
    try {corepack pnpm --filter @erp/database prisma:migrate:deploy; Confirm-PlatformStep} finally {Remove-Item Env:DIRECT_DATABASE_URL}
    $env:NODE_EXTRA_CA_CERTS=$cert
    node infrastructure/deployment/local-platform/owner.cjs; Confirm-PlatformStep
    if ($Action -eq 'Provision') {return}
  }
  if ($Action -eq 'Verify') {
    $env:NODE_EXTRA_CA_CERTS=$cert
    node infrastructure/deployment/local-platform/owner.cjs verify; Confirm-PlatformStep
    return
  }
  if ($Action -eq 'Api') {Invoke-PlatformCompose up -d --no-deps --force-recreate api; return}
  Invoke-PlatformCompose up -d --wait
  if ($Action -eq 'Services') {return}
  if (Get-NetTCPConnection -LocalPort 4867 -State Listen -ErrorAction SilentlyContinue) {throw 'Port 4867 is already occupied. No service was stopped.'}
  $env:PLATFORM_PUBLIC_KEY=$config.HQ_PUBLISHABLE
  $env:NODE_EXTRA_CA_CERTS=$cert
  $env:NEXT_TELEMETRY_DISABLED='1'
  $env:NODE_ENV='production'
  foreach($key in $config.PSObject.Properties.Name){Remove-Item "Env:$key" -ErrorAction SilentlyContinue}
  $service=Start-Process -FilePath (Get-Command node).Source -WorkingDirectory (Join-Path $root 'apps/web/super-admin') -ArgumentList '../node_modules/next/dist/bin/next','start','--hostname','127.0.0.1','--port','4867' -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $homeDir 'web.log') -RedirectStandardError (Join-Path $homeDir 'error.log')
  $service.Id | Set-Content (Join-Path $homeDir 'web.pid')
  if (!$Rehearsal) {
    if ($PasswordTest) {
      $expiry.ToString('o') | Set-Content -LiteralPath $testMarker
    } elseif (Test-Path -LiteralPath $testMarker) {
      Remove-Item -LiteralPath $testMarker
    }
  }
  Write-Output 'Super Admin on http://127.0.0.1:4867'
} finally {
  if ($config) {foreach ($key in $config.PSObject.Properties.Name) {Remove-Item "Env:$key" -ErrorAction SilentlyContinue}}
  Pop-Location
}
