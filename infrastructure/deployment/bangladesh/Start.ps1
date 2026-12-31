param(
  [ValidateSet('Install','Start','Build','Verify','Measure','Test','TestUI','Infrastructure','Password','StopWeb','Pause','VoucherSetup','TestVouchers','CheckVouchers','AdminSetup','PostingSetup','SecondSourceSetup','PasswordTestSetup')][string]$Action='Start',
  [switch]$Rehearsal,
  [switch]$VoucherRehearsal,
  [ValidateSet('bd-admin','bd-payroll-reviewer','bd-payroll-treasury','bd-voucher-reviewer-1','bd-voucher-reviewer-2')][string]$StaffUsername='bd-admin'
)
$ErrorActionPreference='Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '../../..')).Path
$localDir = Join-Path $env:LOCALAPPDATA 'Seri Mechan Accounting\Bangladesh-Development'
$project='seri-bd-development'
if ($VoucherRehearsal -and $Rehearsal) { throw 'Select one rehearsal environment.' }
if ($Action -in 'AdminSetup','PostingSetup','SecondSourceSetup','PasswordTestSetup' -and ($VoucherRehearsal -or $Rehearsal)) {throw 'Use only the installed local Bangladesh development company.'}
if ($Action -eq 'TestVouchers' -and !$VoucherRehearsal) { throw 'Only the isolated voucher rehearsal can submit test transactions.' }
if ($VoucherRehearsal) { $project += '-voucher-rehearsal'; $localDir += '-Voucher-Rehearsal' }
if ($Rehearsal) { $project += '-rehearsal'; $localDir += '-Rehearsal' }
$keys = Join-Path $localDir 'local.dpapi'
$cert = Join-Path $localDir 'root.crt'
$web = Join-Path $root 'apps/web/bangladesh'
$webPid = Join-Path $localDir 'web.pid'
function Confirm-BangladeshStep { if ($LASTEXITCODE -ne 0) {throw 'Bangladesh setup step failed'} }
function Invoke-BangladeshStack { docker compose -p $project -f (Join-Path $PSScriptRoot compose.yaml) @args; Confirm-BangladeshStep }
Push-Location $root
try {
  if ($Action -eq 'Build') {
    Push-Location $web
    try {node ../node_modules/next/dist/bin/next build --webpack; Confirm-BangladeshStep} finally {Pop-Location}
    return
  }
  if ($Action -in 'StopWeb','Pause') {
    if (Test-Path $webPid) {
      $webId=[int](Get-Content $webPid)
      $proc=Get-CimInstance Win32_Process -Filter "ProcessId=$webId"
      if ($proc -and $proc.CommandLine -match 'next.*start.*4868' -and (Get-NetTCPConnection -State Listen -LocalPort 4868 -ErrorAction SilentlyContinue).OwningProcess -eq $webId) { Stop-Process -Id $webId }
    }
    if ($Action -eq 'StopWeb') {return}
  }
  if (!(Test-Path $keys)) {
    if ($Action -notin 'Install','Infrastructure') {throw 'Run Install first'}
    New-Item -ItemType Directory -Force $localDir | Out-Null
    $initial=node infrastructure/deployment/local-hq/generate-secrets.cjs
    Confirm-BangladeshStep
    ConvertTo-SecureString -String $initial -AsPlainText -Force | ConvertFrom-SecureString | Set-Content $keys -NoNewline
  }
  $config=([pscredential]::new('local',(Get-Content $keys -Raw | ConvertTo-SecureString))).GetNetworkCredential().Password | ConvertFrom-Json
  $newKeys=$false
  if ($Action -in 'Install','VoucherSetup') {
    if ($Action -eq 'VoucherSetup' -and !$config.BD_PAYROLL_TREASURY_PASSWORD) {throw 'Missing existing payroll installation'}
    foreach ($property in 'BD_PAYROLL_TREASURY_PASSWORD','BD_VOUCHER_REVIEWER_1_PASSWORD','BD_VOUCHER_REVIEWER_2_PASSWORD') {
      if ($config.$property) {continue}
      $newKeys=$true
      $random = New-Object byte[] 32
      $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
      try { $rng.GetBytes($random) } finally { $rng.Dispose() }
      $config | Add-Member -NotePropertyName $property -NotePropertyValue ([Convert]::ToBase64String($random))
    }
  }
  if ($newKeys) {
    $pendingKeys = Join-Path $localDir ('local-' + [Guid]::NewGuid() + '.dpapi')
    ConvertTo-SecureString -String ($config | ConvertTo-Json -Compress) -AsPlainText -Force |
      ConvertFrom-SecureString | Set-Content -LiteralPath $pendingKeys -NoNewline
    [IO.File]::Replace($pendingKeys, $keys, ($pendingKeys + '.previous'))
  }
  if ($Action -eq 'Password') {
    $password = switch ($StaffUsername) {
      'bd-admin' { $config.HQ_ADMIN_PASSWORD }
      'bd-payroll-reviewer' { $config.HQ_CHECKER_PASSWORD }
      'bd-payroll-treasury' { $config.BD_PAYROLL_TREASURY_PASSWORD }
      'bd-voucher-reviewer-1' { $config.BD_VOUCHER_REVIEWER_1_PASSWORD }
      'bd-voucher-reviewer-2' { $config.BD_VOUCHER_REVIEWER_2_PASSWORD }
    }
    if (!$password) { throw 'Install the Bangladesh test accounts first.' }
    Add-Type -AssemblyName PresentationFramework
    [System.Windows.Clipboard]::SetText($password)
    [void][System.Windows.MessageBox]::Show("Password copied for $StaffUsername. Paste it into the Bangladesh sign-in page.", 'Bangladesh · Local development')
    return
  }
  $env:BD_RELAY=$config.HQ_PREPARER_PASSWORD
  $env:NODE_EXTRA_CA_CERTS=$cert
  $env:HQ_CA_FILE=$cert
  try {
    foreach ($v in $config.PSObject.Properties) {if ($v.Name -notlike '*_PASSWORD') { Set-Item "Env:$($v.Name)" $v.Value }}
    if ($Action -in 'Infrastructure','Install') {
      Invoke-BangladeshStack up -d --wait database identity gateway
      for ($i=0; $i -lt 20; $i++) {
        docker compose -p $project -f (Join-Path $PSScriptRoot compose.yaml) cp gateway:/data/caddy/pki/authorities/local/root.crt $cert
        if ($LASTEXITCODE -eq 0) {break}
        Start-Sleep -Seconds 1
      }
      Confirm-BangladeshStep
      $env:DIRECT_DATABASE_URL="postgresql://erp_migrator:$($config.HQ_MIGRATOR)@127.0.0.1:54886/seri_bd_development"
      try { corepack pnpm --filter @erp/database prisma:migrate:deploy; Confirm-BangladeshStep } finally {Remove-Item Env:DIRECT_DATABASE_URL}
      if ($Action -eq 'Infrastructure') {return}
    }
    if ($Action -in 'AdminSetup','PostingSetup','SecondSourceSetup','PasswordTestSetup') {
      $port=docker compose -p $project -f (Join-Path $PSScriptRoot compose.yaml) port database 5432
      if ($LASTEXITCODE -ne 0 -or $port -ne '127.0.0.1:54886') {throw 'Unexpected Bangladesh database.'}
      node infrastructure/deployment/bangladesh/install.cjs $Action
      Confirm-BangladeshStep
      return
    }
    if ($Action -in 'Install','VoucherSetup','Verify','CheckVouchers','TestVouchers') {
      $env:BD_VOUCHER_REVIEWER_1_PASSWORD=$config.BD_VOUCHER_REVIEWER_1_PASSWORD
      $env:BD_VOUCHER_REVIEWER_2_PASSWORD=$config.BD_VOUCHER_REVIEWER_2_PASSWORD
    }
    if ($Action -in 'Install','VoucherSetup') {
      $env:HQ_ADMIN_PASSWORD=$config.HQ_ADMIN_PASSWORD
      $env:HQ_CHECKER_PASSWORD=$config.HQ_CHECKER_PASSWORD
      $env:BD_PAYROLL_TREASURY_PASSWORD=$config.BD_PAYROLL_TREASURY_PASSWORD
      node infrastructure/deployment/bangladesh/install.cjs $Action
      Confirm-BangladeshStep
      if ($Action -eq 'VoucherSetup') {return}
    }
    if ($Action -eq 'Pause') { Invoke-BangladeshStack stop; return }
    if ($Action -in 'Start','Install') { Invoke-BangladeshStack up -d --wait }
    if ($Action -in 'Test','TestUI','Verify','Measure','CheckVouchers','TestVouchers') {
      $env:HQ_ADMIN_PASSWORD=$config.HQ_ADMIN_PASSWORD
      $env:BD_TEST_DIR=$localDir
      $env:BD_TEST_PROFILE=if ($VoucherRehearsal) {'voucher-rehearsal'} elseif ($Rehearsal) {'rehearsal'} else {'development'}
      if ($Action -in 'TestVouchers','CheckVouchers') {
        $container=docker compose -p $project -f (Join-Path $PSScriptRoot compose.yaml) port database 5432
        if ($LASTEXITCODE -ne 0 -or $container -ne '127.0.0.1:54886' -or
          (Get-NetTCPConnection -State Listen -LocalPort 4868).OwningProcess -ne [int](Get-Content $webPid)) {throw 'Wrong test environment'}
        node apps/web/bangladesh/tests/vouchers.cjs $Action
        Confirm-BangladeshStep
        return
      }
      node apps/web/bangladesh/tests/check.cjs $Action
      Confirm-BangladeshStep
      return
    }
  } finally {
    foreach ($v in $config.PSObject.Properties) {Remove-Item "Env:$($v.Name)" -ErrorAction SilentlyContinue}
  }
  if ($Action -eq 'Install') {return}
  if (!(Test-Path (Join-Path $web '.next/BUILD_ID'))) {throw 'Build the Bangladesh web app first'}
  if (Get-NetTCPConnection -State Listen -LocalPort 4868 -ErrorAction SilentlyContinue) { throw 'Port 4868 already in use. No existing web server was stopped.' }
  $env:ERP_WEB_ORIGIN='http://127.0.0.1:4868'
  $env:ERP_WEB_AUTH_ORIGIN='https://127.0.0.1:54887'
  $env:ERP_WEB_API_ORIGIN='https://127.0.0.1:54887'
  $env:ERP_WEB_AUTH_PUBLISHABLE_KEY=$config.HQ_PUBLISHABLE
  $env:ERP_WEB_SYNTHETIC='1'
  $p=Start-Process -FilePath node -ArgumentList '../node_modules/next/dist/bin/next','start','--hostname','127.0.0.1','--port','4868' -WorkingDirectory $web -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $localDir 'next.log') -RedirectStandardError (Join-Path $localDir 'error.log')
  $p.Id | Set-Content $webPid
  for ($i=0; $i -lt 25; $i++) {
    if ($p.HasExited) {throw 'The Bangladesh web process stopped. Check the local error log.'}
    try {
      $probe=Invoke-WebRequest -Uri http://127.0.0.1:4868 -UseBasicParsing -TimeoutSec 3
      if ($probe.StatusCode -eq 200 -and $probe.Content.Contains('lang="en-BD"') -and $probe.Content.Contains('Username or email address')) {
        Write-Output 'Bangladesh sign-in ready on http://localhost:4868'
        return
      }
    } catch { Start-Sleep -Milliseconds 400 }
  }
  throw 'Bangladesh sign-in is unavailable.'
} finally {Pop-Location}
