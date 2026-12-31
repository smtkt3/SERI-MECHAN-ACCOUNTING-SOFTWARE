#requires -Version 7.2
param([ValidateSet('Start','Check','Stop')][string]$Action='Start')
$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$true
$private=Join-Path $env:LOCALAPPDATA 'Seri Mechan Accounting/Subscriber CLI'
$ref='puwoukgphqxbwalfsseq'
$marker=Join-Path $private 'desktop.active'
$console=Join-Path $PSScriptRoot 'Console.ps1'
$container='seri-subscriber-local'
$image='seri-subscriber-local:settings2-20261216'
# The installer records a verified digest only after the separate workspace migration.
$workspaceImage=Join-Path $private 'client-workspace.image'
if(Test-Path -LiteralPath $workspaceImage -PathType Leaf){
  $digest=(Get-Content -LiteralPath $workspaceImage -Raw).Trim()
  if ($digest -cnotmatch '^sha256:[a-f0-9]{64}$') {throw 'Invalid client workspace image marker.'}
  $image='seri-subscriber-local:client-workspace-20270101'
  if ($Action -eq 'Start' -and (docker --context desktop-linux image inspect $image --format '{{.Id}}') -cne $digest) {
    throw 'Unverified client workspace build.'
  }
}
$site='http://127.0.0.1:54877'
function Read-SubscriberValue([string]$name) {
  $encrypted=(Get-Content -LiteralPath (Join-Path $private "$name.dpapi") -Raw).Trim()
  return [Net.NetworkCredential]::new('',($encrypted | ConvertTo-SecureString)).Password
}
if ((Get-Content -LiteralPath (Join-Path $private 'supabase/.temp/project-ref') -Raw).Trim() -cne $ref) {
  throw 'The local subscriber installation is linked to another project.'
}
if ((docker context inspect desktop-linux --format '{{.Endpoints.docker.Host}}') -notlike 'npipe:*') {
  throw 'Use the local Docker Desktop engine.'
}
function Get-SubscriberRunning {
  $running=docker --context desktop-linux ps --filter "name=^/$container$" --format '{{.Names}}'
  if (!$running) {return $false}
  $label=docker --context desktop-linux inspect --format '{{index .Config.Labels "seri.subscriber.project"}}' $container
  $binding=docker --context desktop-linux port $container 3000/tcp
  if ($label -cne $ref -or $binding -ne '127.0.0.1:54877') {throw 'Unexpected subscriber service.'}
  return $true
}
$running=Get-SubscriberRunning
if ($Action -eq 'Stop') {
  pwsh -NoProfile -File $console -Action StopDesktop
  if ($running) {docker --context desktop-linux stop $container}
  return
}
if (!$running -and $Action -eq 'Start') {
  if (Get-NetTCPConnection -State Listen -LocalPort 54877,4867 -ErrorAction SilentlyContinue) {
    throw 'Stop the other subscriber profile before switching. Its records will remain intact.'
  }
  $password=Read-SubscriberValue runtime
  $certificate=(Resolve-Path (Join-Path $PSScriptRoot '../../../.certs/prod-ca-2021.crt')).Path
  $config=[ordered]@{
    ERP_SUBSCRIBER_LOCAL_SUPABASE='1'
    ERP_SUBSCRIBER_ORIGIN=$site
    SUPABASE_URL="https://$ref.supabase.co"
    SUPABASE_PUBLISHABLE_KEY=(Get-Content -LiteralPath (Join-Path $private 'subscriber.publishable') -Raw).Trim()
    SUPABASE_SERVICE_ROLE_KEY=(Read-SubscriberValue auth-server)
    DATABASE_URL="postgresql://erp_app_runtime.$($ref):$([Uri]::EscapeDataString($password))@aws-1-ap-southeast-1.pooler.supabase.com:5432/postgres"
    ERP_SUPABASE_CA_B64=[Convert]::ToBase64String([IO.File]::ReadAllBytes($certificate))
    MASTER_ENTRY_PROFILE_KEY=(Read-SubscriberValue profile).Substring(0,64)
  }
  if (Test-Path -LiteralPath (Join-Path $private 'client-connectors.dpapi') -PathType Leaf) {
    $config['ERP_CLIENT_CONNECTORS']=Read-SubscriberValue 'client-connectors'
  }
  # Supply secrets only to the local container, never as arguments or console environment.
  $flags=@()
  try {
    foreach($key in $config.Keys) {
      [Environment]::SetEnvironmentVariable($key,$config[$key],'Process')
      $flags+=@('--env',$key)
    }
    docker --context desktop-linux run --detach --rm --pull never --name $container --label "seri.subscriber.project=$ref" --publish '127.0.0.1:54877:3000' @flags $image | Out-Null
  } finally {
    foreach($key in $config.Keys) {[Environment]::SetEnvironmentVariable($key,$null,'Process')}
  }
  if (!(Get-SubscriberRunning)) {throw 'Subscriber container failed to start.'}
} elseif (!$running) {throw 'Local subscriber app is stopped.'}
$ready=$false
for ($attempt=0;$attempt -lt 65;$attempt++) {
  try {
    $page=Invoke-WebRequest -Uri "$site/sign-in" -TimeoutSec 5 -MaximumRedirection 0
    if ($page.StatusCode -eq 200 -and $page.Content.Contains('Seri Mechan')) {$ready=$true;break}
  } catch { Start-Sleep -Seconds 1 }
}
if (!$ready) {throw 'Subscriber service is unavailable. Check Docker and Supabase connectivity.'}
if ($Action -eq 'Start') {pwsh -NoProfile -File $console -Action Desktop}
if ((pwsh -NoProfile -File $console -Action Check) -ne 'Desktop') {throw 'Unexpected console connection.'}
docker --context desktop-linux exec $container node -e "fetch('http://127.0.0.1:3001/api/v1/health/ready',{signal:AbortSignal.timeout(5000)}).then(r=>process.exit(r.ok?0:1))"
if ($Action -eq 'Start') {$ref | Set-Content -LiteralPath $marker}
Write-Output 'Super Admin on http://127.0.0.1:4867 and subscriber sign-in on http://127.0.0.1:54877/sign-in use live Supabase.'
