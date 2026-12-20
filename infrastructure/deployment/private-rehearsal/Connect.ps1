#requires -Version 7.2
param([switch]$Check)
$ErrorActionPreference='Stop'
$folder=Join-Path $env:LOCALAPPDATA 'Seri Mechan Accounting\Seritrip Private\e61b04f\connector'
$profile=Join-Path $folder 'mail.dpapi'
$compose=@('compose','--env-file',"$folder\edge.env",'-f',"$PSScriptRoot\edge.yaml",'--profile','connect')
try {
  if(Test-Path $profile){
    $env:STAGING_MAIL_PROFILE=([pscredential]::new('private',(Get-Content $profile -Raw|ConvertTo-SecureString))).GetNetworkCredential().Password
    $compose+=@('-f',"$PSScriptRoot\mail-edge.yaml")
  }
  docker @compose config --quiet
  if($LASTEXITCODE){throw 'Edge settings not valid.'}
  if(!$Check){
    docker @compose up -d --pull never --wait --wait-timeout 120
    if($LASTEXITCODE){throw 'Check the private connectors.'}
  }
} finally { $env:STAGING_MAIL_PROFILE=$null }
