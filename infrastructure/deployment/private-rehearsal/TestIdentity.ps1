#requires -Version 7.2
# Disposable, loopback-only, fresh keys and temporary PostgreSQL. No mail provider.
$ErrorActionPreference='Stop'
Set-Location (Resolve-Path (Join-Path $PSScriptRoot '../../..'))
$project='seri-recovery-check-'+[guid]::NewGuid().ToString('N')
$out=Join-Path ([IO.Path]::GetTempPath()) $project
New-Item -Path $out -ItemType Directory|Out-Null
$path=$PSScriptRoot
$file=Join-Path (Get-Location) 'infrastructure/deployment/edition-rehearsal/identity.compose.yaml'
$extra="$out/isolated.yml"
$env:HOOK='v1,whsec_'+[Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
$env:RELAY_FILE=(Resolve-Path "$path/staging-mail.mjs").Path
$env:RELAY_CLIENT_FILE=Join-Path $PSScriptRoot 'mail-client.mjs'
$env:CHECK_FILE=Join-Path $PSScriptRoot "test-staging-identity.mjs"
$secrets=node infrastructure/deployment/local-hq/generate-secrets.cjs|ConvertFrom-Json
foreach ($name in @('HQ_DB_BOOTSTRAP','HQ_MIGRATOR','HQ_RUNTIME','HQ_AUTH_DB','HQ_JWT_SECRET','HQ_JWT_KEYS','HQ_PUBLISHABLE','HQ_SERVICE_KEY')) {
    Set-Item -Path ('Env:' + $name) -Value $secrets.$name
}
$extra=Join-Path $PSScriptRoot "identity-check.yaml"

$compose=@('compose','-p',$project,'-f',$file,'-f',$extra)
if((Get-NetTCPConnection -LocalPort 54897 -State Listen -ErrorAction SilentlyContinue)){throw 'Test port in use'}
try{
 docker @compose up -d --wait --pull never database identity *> "$out/disposable.log"
 if($LASTEXITCODE){throw 'Disposable start failed'}
 Start-Sleep -Seconds 3
 docker @compose run --no-deps --rm check 2>&1|ForEach-Object {($_.ToString() -replace '[A-Za-z0-9_.=-]{26,}','[redacted]')}|Select-Object -First 30
 if($LASTEXITCODE){

   throw 'Recovery check failed'
 }
}finally{
 if($project -match '^seri-recovery-check-[0-9a-f]{32}$'){ docker @compose down *> "$out/cleanup.log" }
}
