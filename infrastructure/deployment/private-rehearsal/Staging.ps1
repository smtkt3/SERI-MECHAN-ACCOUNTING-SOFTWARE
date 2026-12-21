#requires -Version 7.2
param(
  [Parameter(Mandatory)][ValidateSet('my','bd')][string] $Country,
  [Parameter(Mandatory)][ValidateSet('Prepare','Start','Check','Pause','CopyPassword','Upgrade','UpgradeConsole')][string] $Action,
  [ValidatePattern('^(?:e61b04f|[0-9a-f]{40})$')][string] $Revision
)
$ErrorActionPreference = 'Stop'
if (!$IsWindows) { throw 'This installation requires Windows DPAPI' }
$root = (Resolve-Path (Join-Path $PSScriptRoot '../../..')).Path
Set-Location $root
$country = $country.ToLowerInvariant()
$bd = $country -eq 'bd'
$release = 'e61b04f4d78c3b0db89e2c61beb86354564c5d45'
$homeStage = Join-Path $env:LOCALAPPDATA 'Seri Mechan Accounting\Seritrip Private\e61b04f'
$source = Join-Path $homeStage 'source'
$private = Join-Path $homeStage $country
$project = "seritrip-private-$country"
$base = if ($bd) {'bangladesh'} else {'local-platform'}
$database = if ($bd) {'seri_bd_development'} else {'seri_subscriptions'}
$env:PRIVATE_DATABASE_PORT = if ($bd) {'58286'} else {'58276'}
$env:PRIVATE_AUTH_PORT = if ($bd) {'58287'} else {'58277'}
$env:PRIVATE_AUTH_INTERNAL = if ($bd) {'54887'} else {'54877'}
$env:HQ_CA_FILE = Join-Path $private 'root.crt'
$secretFile = Join-Path $private 'secrets.dpapi'
$prepared = Join-Path $private 'prepared'
$compose = @('compose','--env-file','NUL','-p',$project,'-f',"$source\infrastructure\deployment\$base\compose.yaml",'-f',"$PSScriptRoot\private.yaml",'-f',"$PSScriptRoot\$country.yaml")
function Assert-PrivateExit {if($LASTEXITCODE -ne 0){throw "Private $country $Action stopped"}}
function Invoke-PrivateCompose { docker @compose @args; Assert-PrivateExit }
function Get-PrivateCredential {
  ([pscredential]::new('local',(Get-Content -LiteralPath $secretFile -Raw | ConvertTo-SecureString))).GetNetworkCredential().Password | ConvertFrom-Json
}
function Confirm-PrivateResource {
  $owned = @(docker volume ls --filter "label=com.docker.compose.project=$project" --format '{{.Name}}')
  Assert-PrivateExit
  foreach ($key in 'books','tls') {
    if ($owned -notcontains "$($project)_$key"){throw "Missing private $key volume"}
  }
}
if ($Action -eq 'CopyPassword') {
  if (!(Test-Path $prepared)) { throw 'No prepared test site' }
  Set-Clipboard -Value (Get-PrivateCredential).HQ_ADMIN_PASSWORD
  if ($bd) {'Private test password copied for bd-admin.'} else {'Private test password copied for super-admin.'}
  return
}
if (!(Test-Path "$source\infrastructure\deployment\$base\compose.yaml")){throw 'Missing isolated source archive'}
if ((git rev-parse "$release^{commit}") -ne $release){throw 'Missing verified revision'}
$env:PLATFORM_DATABASE='seri_subscriptions'
$env:HQ_WEB_ORIGIN='https://my-staging.seritrip.com'
foreach($name in 'PLATFORM_TEST_UNTIL','PLATFORM_TEST_PROFILE','ERP_SUBSCRIPTIONS_HOSTED','ERP_SUBSCRIBER_LOCAL_SUPABASE','SUB_PROJECT_REF','SUPABASE_URL','DATABASE_URL','DIRECT_DATABASE_URL','SHADOW_DATABASE_URL','NODE_OPTIONS','NODE_ENV','NODE_TLS_REJECT_UNAUTHORIZED','COMPOSE_PROFILES'){
  [Environment]::SetEnvironmentVariable($name,$null,'Process')
}
if($Action -eq 'Prepare'){
  if (Test-Path $prepared){throw 'Already prepared. Use Start.'}
  if (!(Test-Path $secretFile)){
    $exists = @(docker volume ls --format '{{.Name}}'|Where-Object {$_ -like "$($project)_*"})
    Assert-PrivateExit
    if ($exists.Count){throw 'Existing private volume has no matching key file'}
    New-Item -ItemType Directory -Force -Path $private | Out-Null
    $new = node "$source\infrastructure\deployment\local-hq\generate-secrets.cjs" | ConvertFrom-Json
    Assert-PrivateExit
    if ($bd){
      foreach($name in 'BD_PAYROLL_TREASURY_PASSWORD','BD_VOUCHER_REVIEWER_1_PASSWORD','BD_VOUCHER_REVIEWER_2_PASSWORD'){
        $new | Add-Member -NotePropertyName $name -NotePropertyValue ([Convert]::ToBase64String([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(32)))
      }
    }
    ConvertTo-SecureString ($new|ConvertTo-Json -Compress) -AsPlainText -Force |ConvertFrom-SecureString |Set-Content -LiteralPath $secretFile -NoNewline
  }
  $compose += @('-f',"$PSScriptRoot\provision.yaml")
} else {
  if (!(Test-Path $prepared) -or (Get-Content $prepared -Raw) -ne $release){throw 'Prepare the isolated installation first'}
  Confirm-PrivateResource
}
# The database, identity service, gateway and connector stay on the installed release.
$versionFile = Join-Path $private 'app.version'
$previous = if(Test-Path $versionFile){(Get-Content -Raw -LiteralPath $versionFile).Trim()}else{'e61b04f'}
if($previous -cnotmatch '^(?:e61b04f|[0-9a-f]{40})$'){throw 'Invalid installed tag'}
$env:PRIVATE_APP_VERSION=$previous
# A console-only rollout must never recreate either country's API, identity or database.
$consoleVersionFile = Join-Path $private 'console.version'
$priorConsole=$previous
if(!$bd -and (Test-Path -LiteralPath $consoleVersionFile)){
  $priorConsole=(Get-Content -Raw -LiteralPath $consoleVersionFile).Trim()
  if($priorConsole -cnotmatch '^(?:e61b04f|[0-9a-f]{40})$'){throw 'Invalid console tag'}
}
$env:PRIVATE_CONSOLE_VERSION=$priorConsole
if($Action -eq 'UpgradeConsole'){
  if($bd -or !$Revision){throw 'Specify the MY console revision'}
  docker image inspect "seritrip-private-super-admin:$Revision-marked" --format '{{.Id}}' |Out-Null
  Assert-PrivateExit
  $env:PRIVATE_CONSOLE_VERSION=$Revision
}
if($Action -eq 'Upgrade'){
  $env:PRIVATE_CONSOLE_VERSION=$Revision
  if(!$Revision){throw 'Use the verified Git commit for the application release'}
  $env:PRIVATE_APP_VERSION=$Revision
  $targets=if($bd){ @('api','web') }else{@('api','web','console')}
  $images=if($bd){@("seritrip-private-bangladesh:$Revision-marked")}else{@("seritrip-private-web:$Revision-marked","seritrip-private-super-admin:$Revision-marked")}
  foreach($image in (@($images) + @("seritrip-private-api:$Revision"))){
    docker image inspect $image --format '{{.Id}}' |Out-Null
    Assert-PrivateExit
  }
}
$mailFile=Join-Path $homeStage 'connector\mail.dpapi'
if ($Action -ne 'Prepare' -and (Test-Path -LiteralPath $mailFile)) {
  $profileData=([pscredential]::new('local',(Get-Content -LiteralPath $mailFile -Raw|ConvertTo-SecureString))).GetNetworkCredential().Password | ConvertFrom-Json
  $env:STAGE_PORTAL=$country.ToUpperInvariant()
  $env:STAGE_AUTH_KEY=$profileData.keys.$country
  $env:STAGE_HOOK_URL=if($bd){'http://127.0.0.1:4868/api/private-mail'}else{'http://127.0.0.1:54880/api/private-mail'}
  $env:STAGE_REDIRECTS=if($bd){'http://localhost:4868/reset-password,http://127.0.0.1:4868/reset-password,https://bd-staging.seritrip.com/reset-password'}else{'https://my-staging.seritrip.com/reset-password,https://admin.seritrip.com/'}
  $env:STAGE_BD_OWNER=if($bd){$profileData.inbox}else{$null}
  if(!$bd){$env:STAGE_OWNER_KEY=$profileData.keys.ADMIN; $env:STAGE_MY_OWNER=$profileData.inbox}
  $compose+=@('-f',"$PSScriptRoot\mail.yaml",'-f',"$PSScriptRoot\mail-$country.yaml")
  if($Action -eq 'Upgrade'){$targets+=@('identity')}
}
$cfg = Get-PrivateCredential
foreach ($item in $cfg.PSObject.Properties){[Environment]::SetEnvironmentVariable($item.Name,$item.Value,'Process')}
if ($bd) { $env:BD_RELAY=$cfg.HQ_PREPARER_PASSWORD }
$env:NODE_EXTRA_CA_CERTS=$env:HQ_CA_FILE
$empty = Join-Path $private 'empty.env'
if(!(Test-Path $empty)){ New-Item -ItemType File -Path $empty |Out-Null }
$compose[2]=$empty
Invoke-PrivateCompose config --quiet
if ($Action -eq 'Pause'){ Invoke-PrivateCompose stop; return }
if ($Action -eq 'Prepare'){
  try{
    Invoke-PrivateCompose up -d --wait --wait-timeout 120 database identity gateway
    Confirm-PrivateResource
    foreach($port in '5432',$env:PRIVATE_AUTH_INTERNAL){
      $mapped = Invoke-PrivateCompose port database $port
      $wanted = if($port -eq '5432'){$env:PRIVATE_DATABASE_PORT}else{$env:PRIVATE_AUTH_PORT}
      if($mapped -ne "127.0.0.1:$wanted"){throw 'Unexpected port for private preparation'}
    }
    for($attempt=0;$attempt -lt 15;$attempt++){
      docker @compose cp gateway:/data/caddy/pki/authorities/local/root.crt $env:HQ_CA_FILE 2>$null
      if(!$LASTEXITCODE){break}
      Start-Sleep -Seconds 1
    }
    Assert-PrivateExit
    $env:DIRECT_DATABASE_URL="postgresql://erp_migrator:$($cfg.HQ_MIGRATOR)@127.0.0.1:$($env:PRIVATE_DATABASE_PORT)/$database"
    try{
      if(git diff --name-only $release -- packages/database/prisma packages/database/prisma.config.ts){throw 'Migration checkout changed'}
      corepack pnpm --filter @erp/database prisma:migrate:deploy *> "$private\migration.log"
      Assert-PrivateExit
    } finally {Remove-Item Env:DIRECT_DATABASE_URL -ErrorAction SilentlyContinue}
    # Reuse the existing guarded local-only installers against just these verified loopback ports.
    $env:NODE_PATH = "$root\node_modules"
    if($bd){
      foreach($file in 'install','payroll-setup','voucher-setup','administrator'){
        $code = Get-Content "$source\infrastructure\deployment\bangladesh\$file.cjs" -Raw
        $copy = $code.Replace('port: 54886,','port: 58286,').Replace('127.0.0.1:54887/','127.0.0.1:58287/')
        if ($copy -match '54886|54887' -or ($file -eq 'install' -and ($copy -notmatch 'port: 58286,' -or $copy -notmatch '127\.0\.0\.1:58287/'))) {throw 'Unexpected BD installer'}
        $copy | Set-Content "$private\$file.cjs" -Encoding utf8NoBOM
      }
      node "$private\install.cjs" Install
      Assert-PrivateExit
      node "$private\install.cjs" AdminSetup
      Assert-PrivateExit
    } else {
      $code=Get-Content "$source\infrastructure\deployment\local-platform\owner.cjs" -Raw
      $copy = $code.Replace("const hosted = process.argv[2] === 'install-subscribers';",'const hosted = false;').Replace('5432 : 54876,','5432 : 58276,').Replace('127.0.0.1:54877','127.0.0.1:58277')
      if (!$copy.Contains('const hosted = false;') -or !$copy.Contains('5432 : 58276,') -or !$copy.Contains('127.0.0.1:58277') -or $copy -match '54876|127\.0\.0\.1:54877'){throw 'Unexpected MY installer'}
      $copy | Set-Content "$private\owner.cjs" -Encoding utf8NoBOM
      node "$private\owner.cjs"
      Assert-PrivateExit
    }
    Set-Content $prepared -Value $release -NoNewline
  } finally {
    # Remove only temporary preparation containers. Named data volumes remain.
    Invoke-PrivateCompose down --timeout 15
  }
  return
}
if($Action -eq 'UpgradeConsole'){
  try{
    Invoke-PrivateCompose up -d --no-deps --pull never --wait --wait-timeout 175 console
    Set-Content -LiteralPath $consoleVersionFile -Value $Revision -NoNewline
  }catch{
    $env:PRIVATE_CONSOLE_VERSION=$priorConsole
    Invoke-PrivateCompose up -d --no-deps --pull never --wait --wait-timeout 175 console
    throw
  }
}
if($Action -eq 'Upgrade'){
  try{
    Invoke-PrivateCompose up -d --no-deps --pull never --wait --wait-timeout 175 @targets
    Invoke-PrivateCompose exec -T api node -e 'fetch("http://127.0.0.1:54879/api/v1/health/ready").then(r=>{if(!r.ok)process.exit(1)})'
    if(!$bd){Set-Content -LiteralPath $consoleVersionFile -Value $Revision -NoNewline}
    Set-Content -LiteralPath $versionFile -Value $Revision -NoNewline
  }catch{
    $env:PRIVATE_APP_VERSION=$previous
    $env:PRIVATE_CONSOLE_VERSION=$priorConsole
    if(!$bd){Set-Content -LiteralPath $consoleVersionFile -Value $priorConsole -NoNewline}
    Invoke-PrivateCompose up -d --no-deps --pull never --wait --wait-timeout 175 @targets
    throw
  }
}
if($Action -eq 'Start'){Invoke-PrivateCompose up -d --wait --wait-timeout 175}
$container=Invoke-PrivateCompose ps -q database
if(!$container){throw 'Private database stopped'}
$network=docker network inspect "$($project)_default" --format '{{.Internal}}'
if ($network -ne 'true'){throw 'Staging applications must use the isolated network'}
$bindings=docker inspect $container --format '{{json .HostConfig.PortBindings}}'
if($bindings -notin '{}','null'){throw 'Unexpected exposed database or application port'}
Invoke-PrivateCompose ps --format '{{.Service}} {{.State}} {{.Health}}'
Invoke-PrivateCompose exec -T database sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" psql -X -v ON_ERROR_STOP=1 -U postgres -d "$POSTGRES_DB" -c "select count(*) as migrations from public._prisma_migrations where finished_at is not null;" -c "select count(*) as companies from platform.companies;" -c "select count(*) as journal_entries from accounting.journal_entries;"'
Invoke-PrivateCompose exec -T api node -e 'fetch("http://127.0.0.1:54879/api/v1/health/ready").then(r=>{process.stdout.write("Private API readiness "+r.status+"\n");if(!r.ok)process.exit(1)})'
