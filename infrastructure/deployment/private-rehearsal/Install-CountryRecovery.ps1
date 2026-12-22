#requires -Version 7.4
# Run as the Windows user who owns the deployment. No saved logon password.
[CmdletBinding()]
param()
$ErrorActionPreference='Stop'
$taskName='Seri Mechan - local encrypted country backups'
$vault=Join-Path $env:LOCALAPPDATA 'Seri Mechan Accounting/Country Recovery'
$exe=Join-Path $PSHOME 'pwsh.exe'
if (!$IsWindows -or !(Test-Path -LiteralPath $exe)) { throw 'Use PowerShell 7 on Windows' }
if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) {
  throw 'Existing task preserved. Check it before replacing.'
}
$status=@(& "$PSScriptRoot/CountryRecovery.ps1" -Action Status)
if ($status.Count -ne 4 -or @($status|Where-Object {$_.Stale -or !$_.Restored}).Count) {
  throw 'First capture and verify all four installations with the recovery file'
}
# Keep the scheduled code in a locked versioned folder, outside any moving Git checkout.
$bin=Join-Path $vault ('job-'+[guid]::NewGuid().ToString('N'))
$null=New-Item -ItemType Directory -Path $bin
foreach ($name in 'CountryRecovery.ps1','RecoverySupport.ps1') {
  $file=Join-Path $PSScriptRoot $name
  Copy-Item -LiteralPath $file -Destination $bin
  if ((Get-FileHash $file).Hash -cne (Get-FileHash (Join-Path $bin $name)).Hash) { throw 'Backup script mismatch' }
}
$principal=New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited
$trigger=New-ScheduledTaskTrigger -Daily -At '02:15'
$settings=New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 30) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 30) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$argsText='-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -File "'+(Join-Path $bin 'CountryRecovery.ps1')+'" -Action Daily'
$job=New-ScheduledTaskAction -Execute $exe -Argument $argsText -WorkingDirectory $bin
$null=Register-ScheduledTask -TaskName $taskName -Action $job -Trigger $trigger -Principal $principal -Settings $settings -Description 'Encrypted local BD and MY PostgreSQL backups. Requires Docker Desktop and the signed-in owner. Does not upload or delete files.'
Get-ScheduledTaskInfo -TaskName $taskName|Select-Object TaskName,NextRunTime
