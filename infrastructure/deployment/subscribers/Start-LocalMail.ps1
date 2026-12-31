[CmdletBinding()]
param([ValidateSet('MY','BD','Both')][string]$Portal='Both')
$ErrorActionPreference='Stop'
if(!$IsWindows){throw 'Local desktop only'}
$root=(Resolve-Path (Join-Path $PSScriptRoot '../../..')).Path
$dir=Join-Path $env:LOCALAPPDATA 'Seri Mechan Accounting/Mail-26-Keys'
foreach($id in 'MY','BD'){
 if($Portal -ne 'Both' -and $Portal -ne $id){continue}
 if(!(Test-Path "$dir/$id-box.json")){throw "Local mail credentials missing for $id"}
 $pidFile="$dir/$id.pid"
 if(Test-Path $pidFile){
   $old=[int](Get-Content $pidFile)
   $x=Get-CimInstance Win32_Process -Filter "ProcessId=$old"
   if($x -and $x.Name -eq 'node.exe' -and $x.CommandLine.EndsWith("apps/worker/mail/main.mts $id")){Write-Output "$id worker running";continue}
 }
 $job=Start-Process -FilePath node -WorkingDirectory $root -ArgumentList @('apps/worker/mail/main.mts',$id) -WindowStyle Hidden -PassThru -RedirectStandardOutput "$dir/$id.out" -RedirectStandardError "$dir/$id.err"
 Set-Content $pidFile $job.Id
 Start-Sleep -Seconds 3
 if($job.HasExited){throw "Verify mail service log for $id"}
 Get-Content "$dir/$id.out" -Tail 1
}
