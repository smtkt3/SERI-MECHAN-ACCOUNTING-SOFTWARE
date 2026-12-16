param([ValidateSet('Install','Start','Build','Verify','Measure','Test','TestUI','Infrastructure','Password','StopWeb','Pause')][string]$Action='Start',[switch]$Rehearsal)
$ErrorActionPreference='Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '../../..')).Path
$localDir = Join-Path $env:LOCALAPPDATA 'Seri Mechan Accounting\Bangladesh-Development'
$project='seri-bd-development'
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
  if ($Action -eq 'Password') {
    Add-Type -AssemblyName PresentationFramework
    [System.Windows.Clipboard]::SetText($config.HQ_ADMIN_PASSWORD)
    [void][System.Windows.MessageBox]::Show('Password copied. Paste it into the Bangladesh sign-in page for bd-admin.', 'Bangladesh · Local development')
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
      $env:HQ_ADMIN_PASSWORD=$config.HQ_ADMIN_PASSWORD
      node infrastructure/deployment/bangladesh/install.cjs
      Confirm-BangladeshStep
    }
    if ($Action -eq 'Pause') { Invoke-BangladeshStack stop; return }
    if ($Action -in 'Start','Install') { Invoke-BangladeshStack up -d --wait }
    if ($Action -in 'Test','TestUI','Verify','Measure') {
      $env:HQ_ADMIN_PASSWORD=$config.HQ_ADMIN_PASSWORD
      $env:BD_TEST_DIR=$localDir
      $env:BD_TEST_PROFILE=if ($Rehearsal) {'rehearsal'} else {'development'}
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
