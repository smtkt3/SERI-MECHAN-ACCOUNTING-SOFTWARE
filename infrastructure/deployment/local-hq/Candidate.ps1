#requires -Version 7.2
[CmdletBinding()]
param(
  [Parameter(Mandatory)][ValidateSet('Infrastructure','Migrate','Application','InstallerCheck','Installer','Provision','Verify','FinanceOnboard','FinishSetup','CheckExpiry','GrantWorkspace','GrantEntry','PrepareDrafts','Inventory','ShowPassword')][string]$Action,
  [ValidateSet('hq-admin','preparer','checker')][string]$Username='hq-admin'
)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
if (-not $IsWindows) { throw 'This installation uses the current Windows user credential store.' }
$instance = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Seri Mechan Accounting/HQ Credentialed'
$context = 'desktop-linux'
$engine = docker context inspect $context --format '{{.Endpoints.docker.Host}}'
if ($engine -notlike 'npipe:*') { throw 'The candidate requires a local Docker Desktop engine.' }
$repo = (Resolve-Path (Join-Path $PSScriptRoot '../../..')).Path
$vault = Join-Path $instance 'instance.dpapi'
if (!(Test-Path -LiteralPath $vault)) {
  if ($Action -ne 'Infrastructure') { throw 'Run Infrastructure once to initialize the candidate.' }
  if (docker --context $context volume ls --filter label=com.docker.compose.project=seri-hq-private -q) { throw 'Existing candidate volumes require the original credential vault.' }
  [void][IO.Directory]::CreateDirectory($instance)
  $generated = & node (Join-Path $PSScriptRoot 'generate-secrets.cjs')
  $protected = ConvertFrom-SecureString (ConvertTo-SecureString $generated -AsPlainText -Force)
  $file = [IO.File]::Open($vault,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
  try { $bytes = [Text.Encoding]::UTF8.GetBytes($protected); $file.Write($bytes,0,$bytes.Length) } finally { $file.Dispose() }
  Remove-Variable generated,protected
}
$encrypted = ConvertTo-SecureString ([IO.File]::ReadAllText($vault))
$values = ([Net.NetworkCredential]::new('', $encrypted).Password | ConvertFrom-Json -AsHashtable)
# The compose subprocess receives only installation service values; staff passwords stay out of it.
$serviceKeys = @('HQ_DB_BOOTSTRAP','HQ_MIGRATOR','HQ_RUNTIME','HQ_AUTH_DB','HQ_JWT_SECRET','HQ_JWT_KEYS','HQ_PUBLISHABLE','HQ_SERVICE_KEY','HQ_PROFILE_KEY')
$scoped = @($serviceKeys) + @('HQ_CA_FILE','NODE_EXTRA_CA_CERTS','DIRECT_DATABASE_URL','PGPASSWORD','HQ_ADMIN_PASSWORD','HQ_PREPARER_PASSWORD','HQ_CHECKER_PASSWORD')
$original = @{}
foreach ($name in $scoped) { $original[$name] = [Environment]::GetEnvironmentVariable($name,'Process') }
try {
  $neededKeys = switch ($Action) {
    'ShowPassword' { @() }
    'PrepareDrafts' { @('HQ_PUBLISHABLE','HQ_PREPARER_PASSWORD') }
    { $_ -in 'Verify','FinanceOnboard','FinishSetup','CheckExpiry','GrantWorkspace','GrantEntry' } { @('HQ_MIGRATOR','HQ_PUBLISHABLE') }
    'Provision' { @('HQ_MIGRATOR','HQ_PUBLISHABLE','HQ_SERVICE_KEY') }
    default { $serviceKeys }
  }
  foreach ($name in $neededKeys) { [Environment]::SetEnvironmentVariable($name,$values[$name],'Process') }
  $env:HQ_CA_FILE = Join-Path $instance 'candidate-root.crt'
  $compose = @('--context',$context,'compose','-p','seri-hq-private','-f',(Join-Path $PSScriptRoot 'compose.yaml'))
  function Test-Installer {
    $env:PGPASSWORD = $values.HQ_MIGRATOR
    $verified = docker @compose exec -T -e PGPASSWORD -e PGREQUIREAUTH=scram-sha-256 database psql -XAtw -h 127.0.0.1 -U erp_migrator -d seri_hq -c "SELECT session_user || '/' || current_database() FROM pg_roles WHERE rolname=session_user AND NOT rolsuper AND NOT rolbypassrls AND NOT rolcreaterole"
    if ($verified -ne 'erp_migrator/seri_hq') { throw 'Candidate installer identity verification failed.' }
    Write-Output 'Verified password-authenticated erp_migrator on the separate seri_hq database.'
  }
  switch ($Action) {
    'Infrastructure' {
      docker @compose up -d database identity gateway
      Test-Installer
      $gateway = docker @compose ps -q gateway
      if (!$gateway) { throw 'Candidate gateway unavailable.' }
      for ($attempt=0; $attempt -lt 20; $attempt++) {
        $exists = docker --context $context exec $gateway sh -c 'if test -f /data/caddy/pki/authorities/local/root.crt; then echo yes; fi'
        if ($exists -eq 'yes') { break }
        Start-Sleep -Seconds 1
      }
      docker --context $context cp "${gateway}:/data/caddy/pki/authorities/local/root.crt" $env:HQ_CA_FILE
    }
    'InstallerCheck' { Test-Installer }
    'Installer' {
      Test-Installer
      docker @compose exec -e PGPASSWORD -e PGREQUIREAUTH=scram-sha-256 database psql -Xw -h 127.0.0.1 -U erp_migrator -d seri_hq
    }
    'Migrate' {
      Test-Installer
      $env:DIRECT_DATABASE_URL = 'postgresql://erp_migrator:'+$values.HQ_MIGRATOR+'@127.0.0.1:54866/seri_hq'
      Push-Location (Join-Path $repo 'packages/database')
      try { node ./node_modules/prisma/build/index.js migrate deploy --config ./prisma.config.ts } finally { Pop-Location }
    }
    'Application' {
      docker @compose up -d api web
      docker @compose exec -T gateway caddy validate --adapter caddyfile --config /etc/caddy/Caddyfile
      docker @compose restart gateway
    }
    { $_ -in 'Provision','Verify','FinanceOnboard','FinishSetup','CheckExpiry','GrantWorkspace','GrantEntry' } {
      $env:NODE_EXTRA_CA_CERTS=$env:HQ_CA_FILE
      $staffKeys = if ($Action -in 'GrantWorkspace','GrantEntry') { @('HQ_ADMIN_PASSWORD') } else { @('HQ_ADMIN_PASSWORD','HQ_PREPARER_PASSWORD','HQ_CHECKER_PASSWORD') }
      foreach ($name in $staffKeys) { [Environment]::SetEnvironmentVariable($name,$values[$name],'Process') }
      node (Join-Path $PSScriptRoot 'headquarters.cjs') $Action
    }
    'PrepareDrafts' {
      $env:NODE_EXTRA_CA_CERTS=$env:HQ_CA_FILE
      node (Join-Path $PSScriptRoot 'prepare-drafts.cjs')
    }
    'Inventory' {
      $env:PGPASSWORD = $values.HQ_DB_BOOTSTRAP
      Get-Content -Raw (Join-Path $PSScriptRoot 'inventory.sql') | docker @compose exec -T -e PGPASSWORD -e PGREQUIREAUTH=scram-sha-256 database psql -Xw -v ON_ERROR_STOP=1 -h 127.0.0.1 -U postgres -d seri_hq
    }
    'ShowPassword' {
      if (![Environment]::UserInteractive) { throw 'Open this action in your own interactive Windows session.' }
      $key = @{'hq-admin'='HQ_ADMIN_PASSWORD';preparer='HQ_PREPARER_PASSWORD';checker='HQ_CHECKER_PASSWORD'}[$Username]
      Add-Type -AssemblyName System.Windows.Forms
      [void][Windows.Forms.MessageBox]::Show($values[$key],"Local candidate – store the password for $Username",'OK','Information')
    }
  }
} finally {
  foreach ($name in $scoped) { [Environment]::SetEnvironmentVariable($name,$original[$name],'Process') }
}
