#requires -Version 7.2
[CmdletBinding()]
param()
$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$true

$relay=(Resolve-Path -LiteralPath (Join-Path $PSScriptRoot 'loopback-web.cjs')).Path
$launcher=Join-Path $PSScriptRoot 'Candidate.ps1'
$localData=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Seri Mechan Accounting'
$profileFile=Join-Path $localData 'localhost-preview.json'
$profile=Get-Content -LiteralPath $profileFile -Raw | ConvertFrom-Json -AsHashtable
$certificate=(Resolve-Path -LiteralPath (Join-Path $localData 'HQ Credentialed/candidate-root.crt')).Path
if ($profile.origin -ne 'http://127.0.0.1:4866' -or $profile.port -ne 4866) {
  throw 'Unexpected local preview profile.'
}
$state=Get-Content -LiteralPath $profile.verifiedRelease -Raw | ConvertFrom-Json -AsHashtable
$oldManager=(Resolve-Path -LiteralPath $profile.runtimeManager).Path
$runtime=[IO.File]::ReadAllText($oldManager)
$match=[regex]::Match($runtime,'(?m)^const work = (".*");$')
if (!$match.Success) { throw 'Could not verify the old web runtime path.' }
$oldWork=$match.Groups[1].Value | ConvertFrom-Json
$oldEntry=Join-Path $oldWork 'apps\web\.next\standalone\apps\web\server.js'
$node=(Get-Command node.exe -ErrorAction Stop).Source

function Get-Listener {
  $entries=@(Get-NetTCPConnection -LocalPort 4866 -State Listen -ErrorAction SilentlyContinue)
  if ($entries.Count -gt 1 -or ($entries.Count -eq 1 -and $entries[0].LocalAddress -ne '127.0.0.1')) {
    throw 'Port 4866 has an unexpected listener.'
  }
  if ($entries.Count -eq 1) {
    Get-CimInstance Win32_Process -Filter ('ProcessId='+$entries[0].OwningProcess)
  }
}

function Test-ProcessEntry($process, [string]$entry) {
  if (!$process -or $process.Name -ne 'node.exe') { return $false }
  $command=$process.CommandLine.Replace('/','\')
  return ($command.EndsWith((' "'+$entry+'"'),[StringComparison]::OrdinalIgnoreCase) -or
    $command.EndsWith((' '+$entry),[StringComparison]::OrdinalIgnoreCase))
}

$oldWeb=Get-Listener
$alreadyPublished=Test-ProcessEntry $oldWeb $relay
if (!$alreadyPublished -and $oldWeb -and
    ($oldWeb.ProcessId -ne $state.webPid -or !(Test-ProcessEntry $oldWeb $oldEntry))) {
  throw 'The listener is neither the verified preview nor the HQ relay.'
}
$environment=@{}
foreach ($key in @('HQ_WEB_ORIGIN','HQ_PREVIOUS_WEB_HOST','NODE_EXTRA_CA_CERTS')) {
  $environment[$key]=[Environment]::GetEnvironmentVariable($key,'Process')
}
$newRelay=$null
$displacedPreview=$false
try {
  $env:NODE_EXTRA_CA_CERTS=$certificate
  $env:HQ_WEB_ORIGIN='https://127.0.0.1:4866'
  $env:HQ_PREVIOUS_WEB_HOST='127.0.0.1:54871'
  if (!$alreadyPublished) {
    if ($oldWeb) {
      $check=Get-Listener
      if ($check.ProcessId -ne $oldWeb.ProcessId -or !(Test-ProcessEntry $check $oldEntry)) {
        throw 'The preview listener changed before cutover.'
      }
      Stop-Process -Id $oldWeb.ProcessId -ErrorAction Stop
      $displacedPreview=$true
      for ($attempt=0; $attempt -lt 15 -and (Get-Listener); $attempt++) {
        Start-Sleep -Milliseconds 300
      }
    }
    if (Get-Listener) { throw 'Port 4866 did not become available.' }
    $newRelay=Start-Process -FilePath $node -ArgumentList @('"'+$relay+'"') -WindowStyle Hidden -PassThru
    $listener=$null
    for ($attempt=0; $attempt -lt 15; $attempt++) {
      $listener=Get-Listener
      if ($listener) { break }
      Start-Sleep -Milliseconds 300
    }
    if ($listener.ProcessId -ne $newRelay.Id -or !(Test-ProcessEntry $listener $relay)) {
      throw 'Could not verify the HQ relay on port 4866.'
    }
  }

  & $launcher -Action Application
  & $node $relay --verify
} catch {
  if ($newRelay -or $displacedPreview) {
    $process=Get-Listener
    if ($newRelay -and $process.ProcessId -eq $newRelay.Id -and (Test-ProcessEntry $process $relay)) {
      Stop-Process -Id $newRelay.Id -ErrorAction Stop
    }
    if ($displacedPreview -and !(Get-Listener)) { & $node $oldManager serve }
    $env:HQ_WEB_ORIGIN='https://127.0.0.1:54871'
    $env:HQ_PREVIOUS_WEB_HOST='disabled.invalid'
    & $launcher -Action Application
  }
  throw
} finally {
  foreach ($key in $environment.Keys) {
    [Environment]::SetEnvironmentVariable($key,$environment[$key],'Process')
  }
}
