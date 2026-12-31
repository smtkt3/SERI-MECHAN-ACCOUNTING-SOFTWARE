param([ValidateSet('Hosted','Desktop','StopDesktop','Local','ShowPassword','Check')][string]$Action='Check')
$ErrorActionPreference='Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '../../..')).Path
$private = Join-Path $env:LOCALAPPDATA 'Seri Mechan Accounting\Subscriber CLI'
$site='https://subscriber-web-production-94ea9032.up.railway.app'
$desktop='http://127.0.0.1:54877'
$auth='https://puwoukgphqxbwalfsseq.supabase.co'
$address='http://127.0.0.1:4867'
$pidFile=Join-Path $private 'console.pid'
$local=Join-Path $PSScriptRoot '../local-platform/Start.ps1'
function Get-ConsoleProfile {
  $result=Invoke-RestMethod -Uri "$address/api/control" -Method Post -ContentType 'application/json' -Headers @{Origin=$address;'x-platform-action'='1'} -Body '{"action":"overview"}' -TimeoutSec 10
  if($result.signedOut -ne $true){throw 'Unexpected console response'}
  if($result.hosted -eq $true -and $result.signIn -eq "$desktop/sign-in"){return 'Desktop'}
  if($result.hosted -eq $true -and $result.signIn -eq "$site/sign-in"){return 'Hosted'}
  if($result.hosted -eq $false -and $result.signIn -eq 'https://localhost:54877/sign-in'){return 'Local'}
  throw 'Unknown Super Admin profile'
}
if ($Action -eq 'ShowPassword') {
  if (![Environment]::UserInteractive) {throw 'Open the password viewer from your Windows desktop.'}
  & (Join-Path $PSScriptRoot 'Show-Operator.ps1')
  return
}
$listener=Get-NetTCPConnection -LocalPort 4867 -State Listen -ErrorAction SilentlyContinue
$current=if($listener){Get-ConsoleProfile}else{'Stopped'}
if($Action -eq 'Check' -or $current -eq $Action){Write-Output $current;return}
if($Action -eq 'StopDesktop' -and $current -notin 'Stopped','Desktop'){throw 'Different console is running.'}
if($current -eq 'Desktop' -and $Action -ne 'StopDesktop'){throw 'Stop the desktop profile with Local.ps1 first.'}
if($Action -eq 'Desktop' -and $listener){throw 'Port 4867 is already in use.'}
if($Action -eq 'Desktop'){$site=$desktop}
if($Action -in 'Local','StopDesktop') {
  if ($listener) {
    $oldId=[int](Get-Content -LiteralPath $pidFile)
    $old=Get-CimInstance Win32_Process -Filter "ProcessId=$oldId"
    if($listener.OwningProcess -ne $oldId -or $old.CommandLine -notmatch 'next.*start.*4867'){throw 'Unknown listener'}
    Stop-Process -Id $oldId
    Wait-Process -Id $oldId -Timeout 8 -ErrorAction SilentlyContinue
  }
  if ($Action -eq 'StopDesktop') {return}
  $profileArgs=@()
  if(Test-Path (Join-Path $env:LOCALAPPDATA 'Seri Mechan Accounting\Subscriptions\password-test.active')){$profileArgs=@('-PasswordTest')}
  pwsh -NoProfile -File $local -Action Start @profileArgs
  if($LASTEXITCODE){throw 'Unable to restore the local console'}
  return
}
$publicKey=(Get-Content -LiteralPath (Join-Path $private subscriber.publishable) -Raw).Trim()
if($publicKey -cnotmatch '^sb_publishable_[A-Za-z0-9_-]+$'){throw 'Missing subscriber public key'}
$public=Invoke-WebRequest -Uri "$site/sign-in" -MaximumRedirection 0 -TimeoutSec 25
if($public.StatusCode -ne 200 -or !$public.Content.Contains('Seri Mechan')){throw 'Subscriber site is not ready'}
# A cold desktop route can take longer than one probe to load. Only retry a
# timed-out GET. A redirect or a status other than the required 403 still fails.
try {
  $relay=Invoke-WebRequest -Uri "$site/api/v1/subscriptions" -SkipHttpErrorCheck -MaximumRedirection 0 -TimeoutSec 15
} catch [System.Threading.Tasks.TaskCanceledException] {
  if ($Action -ne 'Desktop') {throw}
  $relay=Invoke-WebRequest -Uri "$site/api/v1/subscriptions" -SkipHttpErrorCheck -MaximumRedirection 0 -TimeoutSec 30
}
if($relay.StatusCode -ne 403){throw 'Subscriber console relay is unavailable'}
if($listener){
  $profileArgs=@()
  if(Test-Path (Join-Path $env:LOCALAPPDATA 'Seri Mechan Accounting\Subscriptions\password-test.active')){$profileArgs=@('-PasswordTest')}
  pwsh -NoProfile -File $local -Action StopWeb @profileArgs
  if($LASTEXITCODE){throw 'Unable to stop the selected console profile'}
  Wait-Process -Id $listener.OwningProcess -Timeout 8 -ErrorAction SilentlyContinue
  if(Get-NetTCPConnection -LocalPort 4867 -State Listen -ErrorAction SilentlyContinue){throw 'Another listener already uses port 4867'}
}
$env:PLATFORM_TEST_PROFILE='0'
$env:PLATFORM_TEST_UNTIL=''
$env:PLATFORM_SUBSCRIBER_SITE=$site
$env:PLATFORM_SUBSCRIBER_AUTH=$auth
$env:PLATFORM_PUBLIC_KEY=$publicKey
$env:NODE_ENV='production'
$env:NEXT_TELEMETRY_DISABLED='1'
if ($Action -eq 'Desktop') {
  $monitor=Join-Path $root 'apps/worker/dist/subscriber-monitor-main.js'
  if (!(Test-Path -LiteralPath $monitor -PathType Leaf)) {throw 'Build @erp/worker before starting the desktop console.'}
  $env:ERP_MONITOR_RUN=[guid]::NewGuid().ToString()
}
Remove-Item Env:SERI_SUPPORT_BD,Env:SERI_SUPPORT_MY -ErrorAction SilentlyContinue
if ($Action -eq 'Desktop'){
foreach($country in 'MY','BD'){
 $tokenPath=Join-Path $private "LocalSupport-$country.dpapi"
 if(Test-Path -LiteralPath $tokenPath){
   $key=([pscredential]::new('desk',(Get-Content -LiteralPath $tokenPath -Raw|ConvertTo-SecureString))).GetNetworkCredential().Password
   if($key -cnotmatch '^[a-f0-9]{64}$'){throw 'Check protected local support configuration'}
   Set-Item -LiteralPath "Env:SERI_SUPPORT_$country" -Value $key
   $key=$null
 }
}
}
$service=Start-Process -FilePath (Get-Command node).Source -WorkingDirectory (Join-Path $root 'apps/web/super-admin') -ArgumentList '../node_modules/next/dist/bin/next','start','--hostname','127.0.0.1','--port','4867' -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $private 'console.log') -RedirectStandardError (Join-Path $private 'error.log')
Remove-Item Env:SERI_SUPPORT_BD,Env:SERI_SUPPORT_MY -ErrorAction SilentlyContinue
$service.Id | Set-Content -LiteralPath $pidFile
if ($Action -eq 'Desktop') {
  $env:ERP_MONITOR_RUN | Set-Content -LiteralPath (Join-Path $private 'monitor-run') -Encoding utf8NoBOM
  # Give the desktop worker only the environment needed for the local CLI profile.
  $startInfo=[Diagnostics.ProcessStartInfo]::new((Get-Command node).Source)
  $startInfo.UseShellExecute=$false
  $startInfo.CreateNoWindow=$true
  $startInfo.WindowStyle=[Diagnostics.ProcessWindowStyle]::Hidden
  $startInfo.WorkingDirectory=$private
  $startInfo.Environment.Clear()
  foreach($key in @('LOCALAPPDATA','APPDATA','USERPROFILE','SystemRoot','WINDIR','TEMP','TMP','ERP_MONITOR_RUN')) {
    $startInfo.Environment[$key]=[Environment]::GetEnvironmentVariable($key)
  }
  $startInfo.ArgumentList.Add($monitor)
  $worker=[Diagnostics.Process]::Start($startInfo)
  $worker.Dispose()
}
for($i=0;$i -lt 20;$i++){
  Start-Sleep -Seconds 1
  if($service.HasExited){break}
  try{if((Get-ConsoleProfile) -eq $Action){Write-Output "$Action subscriber console ready on http://127.0.0.1:4867";return}}catch{continue}
}
throw 'Subscriber console startup failed. Check the local console logs.'
