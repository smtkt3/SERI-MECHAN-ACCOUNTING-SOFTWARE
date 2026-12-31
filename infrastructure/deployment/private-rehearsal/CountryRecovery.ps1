#requires -Version 7.4
# Local synthetic profiles only. No dump, credential or key goes to a network service.
[CmdletBinding()]
param(
  [Parameter(Mandatory)][ValidateSet('Initialize','Capture','Verify','Daily','Status')][string]$Action,
  [ValidateSet('bd-local','my-local','bd-stage','my-stage')][string]$Profile,
  [string]$Snapshot,
  [string]$RecoveryFile,
  [switch]$RehearseUpgrade,
  [switch]$TestGroups,
  [switch]$TestPricing,
  [switch]$TestSourceLinks,
  [switch]$TestFlown
)
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
if (!$IsWindows -or $env:DOCKER_HOST -or $env:DOCKER_CONTEXT) { throw 'Use local Windows Docker Desktop' }
. "$PSScriptRoot/RecoverySupport.ps1"
$context='desktop-linux'
$image='postgres:17.12-alpine@sha256:f9cf3e1f0066f0eb0c48707d864f0ac5941e9ff454a072077d97a4d278d07d73'
$profiles=[ordered]@{
  'bd-local'=@('seri-bd-development-database-1','seri_bd_development','seri_identity')
  'bd-stage'=@('seritrip-private-bd-database-1','seri_bd_development','seri_identity')
  'my-local'=@('seri-my-prepared-database','erp_phase07_browser')
  'my-stage'=@('seritrip-private-my-database-1','seri_subscriptions','seri_identity')
}
$root=Join-Path $env:LOCALAPPDATA 'Seri Mechan Accounting'
$vault=Join-Path $root 'Country Recovery'
$keyDir=Join-Path $root 'Offline Recovery Kit'
$protected=Join-Path $vault 'keys.dpapi'
$protection=[Security.Cryptography.DataProtectionScope]::CurrentUser
$utf8=[Text.Encoding]::UTF8
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User

function Assert-PrivateFolder([string]$path,[switch]$Create) {
  if (!(Test-Path -LiteralPath $path) -and $Create) {
    $null=New-Item -ItemType Directory -Path $path
    icacls $path /inheritance:r /grant:r ("*"+$sid.Value+':(OI)(CI)F') | Out-Null
    if ($LASTEXITCODE) { throw 'Unable to restrict recovery folder' }
  }
  $item=Get-Item -LiteralPath $path
  $acl=Get-Acl -LiteralPath $path
  $other=@($acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]) |
    Where-Object { $_.IdentityReference.Value -ne $sid.Value -and $_.AccessControlType -eq 'Allow' })
  if (!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
      !$acl.AreAccessRulesProtected -or $other.Count) { throw 'Use a private, non-linked recovery directory' }
}

function Write-NewFile([string]$path,[byte[]]$bytes) {
  $file=[IO.File]::Open($path,'CreateNew','Write','None')
  try { $file.Write($bytes); $file.Flush($true) } finally { $file.Dispose() }
}

function Get-Digest([byte[]]$bytes) {
  [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes))
}

function Get-WitnessDigest([string]$container,[string]$db) {
  $rows=@(Get-RehearsalWitness $container $db)
  Get-Digest ($utf8.GetBytes(($rows -join [char]10)))
}

if ($Action -eq 'Initialize') {
  Assert-PrivateFolder $vault -Create
  Assert-PrivateFolder $keyDir -Create
  $kit=Join-Path $keyDir 'Seri-Mechan-Recovery-v1.json'
  if ((Test-Path -LiteralPath $protected) -or (Test-Path -LiteralPath $kit) -or
      @(Get-ChildItem $vault -Directory -Filter '*-*-*').Count) { throw 'Do not overwrite a recovery key or orphan prior backups' }
  $values=@{}
  foreach($p in $profiles.Keys) {
    $values[$p]=[Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
  }
  $clear=$utf8.GetBytes((@{format='Seri-Mechan-Recovery-v1';keys=$values}|ConvertTo-Json -Compress))
  try {
    $sealed=[Security.Cryptography.ProtectedData]::Protect($clear,$null,$protection)
    Write-NewFile $kit $clear
    Write-NewFile $protected $sealed
  } finally { [Array]::Clear($clear) }
  Write-Output 'Created a portable private recovery file and a separate Windows-protected copy.'
  return
}
Assert-PrivateFolder $vault
if ($Action -eq 'Status') {
  foreach($p in $profiles.Keys){
    $item=Get-ChildItem $vault -Directory -Filter "$p-*" | Where-Object {
      Test-Path -LiteralPath (Join-Path $_.FullName 'complete.json')
    } | Sort-Object Name -Descending | Select-Object -First 1
    if (!$item) { throw "Missing $p backup" }
    $info=Get-Content (Join-Path $item.FullName 'complete.json') -Raw|ConvertFrom-Json
    $age=([DateTimeOffset]::UtcNow-[DateTimeOffset]$info.utc).TotalHours
    [pscustomobject]@{Profile=$p;Snapshot=$item.Name;AgeHours=[math]::Round($age,1);Stale=$age -gt 30;Restored=Test-Path (Join-Path $item.FullName 'verified.json')}
  }
  return
}
if ((docker context inspect $context --format '{{.Endpoints.docker.Host}}') -cne 'npipe:////./pipe/dockerDesktopLinuxEngine' -or $LASTEXITCODE) { throw 'Use local Docker Desktop' }
if ($RecoveryFile -and $Action -ne 'Verify') { throw 'Portable key allowed only for isolated restoration' }
if ($RehearseUpgrade -and $Action -ne 'Verify') { throw 'Upgrade test requires an isolated restore' }
if ($Action -eq 'Daily') {
  $failures=@()
  $report=Join-Path $vault 'last-job.json'
  $results=@{}
  foreach ($p in $profiles.Keys) {
    try {
      $results[$p]=& "$PSScriptRoot/CountryRecovery.ps1" -Action Capture -Profile $p
    } catch {
      $results[$p]='failed'
      $failures+=$p
    }
  }
  $tmp=Join-Path $vault ([guid]::NewGuid().ToString('N')+'.tmp')
  Write-NewFile $tmp ($utf8.GetBytes((@{utc=[DateTimeOffset]::UtcNow.ToString('o');results=$results}|ConvertTo-Json)))
  [IO.File]::Move($tmp,$report,$true)
  if ($failures.Count) { throw ('Check backups for '+($failures -join ', ')) }
  return
}
if (!$Profile) { throw 'Choose a country installation' }
$source=$profiles[$Profile][0]
$dbs=@($profiles[$Profile] | Select-Object -Skip 1)
$material=if ($RecoveryFile) {
  [IO.File]::ReadAllText($RecoveryFile)
} else {
  $bytes=[Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($protected),$null,$protection)
  try { $utf8.GetString($bytes) } finally { [Array]::Clear($bytes) }
}
$config=ConvertFrom-Json -InputObject $material -AsHashtable
if ($config.format -cne 'Seri-Mechan-Recovery-v1') { throw 'Unknown recovery key format' }
$key=[Convert]::FromBase64String($config.keys[$Profile])
if ($key.Length -ne 32) { throw 'A separate 32-byte key is required per installation' }
$material=$null
$config=$null
$cipher=[Security.Cryptography.AesGcm]::new($key,16)
[Array]::Clear($key)

# The authenticated data binds each archive to its exact installation, recovery set and witness.
function Read-SealedDump([string]$db,[string]$digest) {
  $path=Join-Path $directory "$db.enc"
  $payload=[IO.File]::ReadAllBytes($path)
  if ($payload.Length -lt 34) { throw 'Invalid snapshot' }
  $plain=[byte[]]::new($payload.Length-28)
  $data=[byte[]]::new($plain.Length)
  [Array]::Copy($payload,28,$data,0,$plain.Length)
  $cipher.Decrypt([byte[]]$payload[0..11],$data,[byte[]]$payload[12..27],$plain,$utf8.GetBytes("v1/$Snapshot/$db/$digest"))
  if ([Text.Encoding]::ASCII.GetString($plain,0,5) -cne 'PGDMP') { throw 'Invalid PostgreSQL custom dump' }
  return ,$plain
}

try {
  if ($Action -eq 'Capture') {
    if ($Snapshot) { throw 'Capture names are generated automatically' }
    $check=docker --context $context inspect $source --format '{{.State.Running}} {{.Config.Image}}'
    if ($LASTEXITCODE -or $check -cnotin @("true $image","true $($image.Split('@')[1])")) { throw 'Unexpected country database' }
    if ([IO.DriveInfo]::new([IO.Path]::GetPathRoot($vault)).AvailableFreeSpace -lt 2GB) { throw 'Free disk space before backup' }
    $Snapshot=$Profile+'-'+[DateTime]::UtcNow.ToString('yyyyMMddTHHmmssZ')+'-'+[guid]::NewGuid().ToString('N')
    $directory=Join-Path $vault $Snapshot
    $null=New-Item -ItemType Directory -Path $directory
    $digests=@{}
    foreach ($db in $dbs) {
      $digest=Get-WitnessDigest $source $db
      $digests[$db]=$digest
      $dump=Invoke-RehearsalStream @($source,'sh','-ec','export PGPASSWORD="$POSTGRES_PASSWORD" PGOPTIONS="-c default_transaction_read_only=on";exec pg_dump -U postgres -w -Fc --lock-wait-timeout=5s -d "$1"','sh',$db)
      try {
        $nonce=[Security.Cryptography.RandomNumberGenerator]::GetBytes(12)
        $tag=[byte[]]::new(16)
        $data=[byte[]]::new($dump.Length)
        $cipher.Encrypt($nonce,$dump,$data,$tag,$utf8.GetBytes("v1/$Snapshot/$db/$digest"))
        $payload=[byte[]]::new(28+$data.Length)
        $nonce.CopyTo($payload,0)
        $tag.CopyTo($payload,12)
        $data.CopyTo($payload,28)
        Write-NewFile (Join-Path $directory "$db.enc") $payload
        $readback=Read-SealedDump $db $digest
        try {
          if ((Get-Digest $readback) -cne (Get-Digest $dump)) { throw 'Encrypted readback failed' }
        } finally { [Array]::Clear($readback) }
      } finally { [Array]::Clear($dump) }
    }
    foreach ($db in $dbs) {
      if ((Get-WitnessDigest $source $db) -cne $digests[$db]) { throw 'Source changed during snapshot. Retry in a quiet window.' }
    }
    $manifest=@{format=1;snapshot=$Snapshot;utc=[DateTimeOffset]::UtcNow.ToString('o');digests=$digests}
    Write-NewFile (Join-Path $directory 'complete.json') ($utf8.GetBytes(($manifest|ConvertTo-Json)))
    Write-Output $Snapshot
    return
  }

  if ($Snapshot -cnotmatch ('^'+$Profile+'-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{32}$')) { throw 'Select an exact snapshot for this installation' }
  $directory=Join-Path $vault $Snapshot
  $manifest=Get-Content -LiteralPath (Join-Path $directory 'complete.json') -Raw|ConvertFrom-Json -AsHashtable
  if ($manifest.format -ne 1 -or $manifest.snapshot -cne $Snapshot -or $manifest.digests.Count -ne $dbs.Count) { throw 'Incorrect recovery set' }
  # There is deliberately no option to restore into the source container.
  Invoke-EmptyRestore $Profile ([guid]::NewGuid().ToString('N')) $image 'linux/amd64' {
    param($id)
    foreach($db in $dbs) {
      $digest=$manifest.digests[$db]
      $dump=Read-SealedDump $db $digest
      try {
        $null=Invoke-RehearsalStream @('-i',$id,'pg_restore','--exit-on-error','-C','-w','-U','postgres','-d','postgres') $dump
      } finally { [Array]::Clear($dump) }
      if ((Get-WitnessDigest $id $db) -cne $digest) { throw "Restore mismatch for $Profile $db" }
      Write-Output "$Profile $db data, ownership, grants and RLS verified"
    }
    if ($RehearseUpgrade) {
      $db=$dbs[0]
      $command=@('--context',$context,'exec','-i',$id,'psql','-XqAtw','-U','postgres','-v','ON_ERROR_STOP=1','-d',$db)
      $history=@('SELECT migration_name FROM public._prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name;'|docker @command)
      if ($LASTEXITCODE -or $history.Count -notin 111,113,114,129,131,132,133,134,135,136,137,138,139,140,141,142,143,144,145,146,147,148,193) { throw 'Unexpected baseline' }
      $migrations=Get-ChildItem "$PSScriptRoot/../../../packages/database/prisma/migrations" -Directory |Sort-Object Name
      # The two local profiles already ran the ancillary migration in a separate
      # session before the shared-session cleanup was added to fresh installs.
      $fixes=@('20261223120000_release_receipt_booking_helper','20261223180000_receipt_phone_scope')
      $expected=if ($history.Count -eq 129) {
        $migrations.Name | Select-Object -First 131 | Where-Object { $_ -notin $fixes }
      } else {
        $migrations.Name | Select-Object -First $history.Count
      }
      if ($migrations.Count -ne 193 -or (Compare-Object $history $expected)) { throw 'Check migration sequence' }
      foreach($entry in ($migrations|Where-Object { $_.Name -notin $history })){
        $sql=Get-Content -LiteralPath (Join-Path $entry.FullName 'migration.sql') -Raw
        ("SET ROLE erp_migrator;"+[char]10+$sql)|docker @command
        if ($LASTEXITCODE) { throw "Rehearsal failed $Profile" }
      }
      $check="SET ROLE erp_app_runtime; SELECT platform.staff_branch_ids()='{}'::uuid[] AND NOT platform.record_in_branch('missing',NULL,NULL,false);"|docker @command
      if ($LASTEXITCODE -or $check -cne 't') { throw 'Missing scope must fail closed' }
      Write-Output "$Profile candidate migration rehearsal passed"
      if ($TestSourceLinks -and $Profile -in 'bd-local','my-local') {
        $fixture=Get-Content -LiteralPath "$PSScriptRoot/LocalTicketSources.sql" -Raw
        $verify=Get-Content -LiteralPath "$PSScriptRoot/../../../tests/integration/source-readiness.sql" -Raw
        ("SET ROLE erp_migrator;"+[char]10+$fixture+[char]10+$fixture+[char]10+"RESET ROLE;"+[char]10+$verify) | docker @command
        if ($LASTEXITCODE) { throw 'Source binding rehearsal failed' }
      }
      if ($TestGroups -and $Profile -in 'bd-local','my-local') {
        $env:RECEIPT_TEST_CONTAINER="seritrip-restore-$Profile-"+(docker --context $context inspect --format '{{index .Config.Labels "seritrip.restore"}}' $id)
        try {
          $market=if ($Profile -eq 'my-local') {'--my-only'} else {'--bd-only'}
          if($TestSourceLinks) {
            node "$PSScriptRoot/../../../tests/browser/receipt-booking.mjs" --ancillaries --multi --source-links $market
          } else {
            node "$PSScriptRoot/../../../tests/browser/receipt-booking.mjs" --ancillaries $market
          }
          if ($LASTEXITCODE) { throw 'Group browser rehearsal failed' }
        } finally { Remove-Item Env:RECEIPT_TEST_CONTAINER -ErrorAction SilentlyContinue }
      }
      if ($TestFlown -and $Profile -in 'bd-local','my-local') {
        $root=Join-Path $PSScriptRoot '../../../tests/integration'
        $test=Get-Content -Raw "$root/receipt-multi-source-settlement.sql"
        # The first passenger departs today, the second booking remains in the future.
        $test=$test.Replace("(:'today'::date+1),","(:'today'::date),")
        # Exercise the existing branch lookup, then restore the company-wide report scope.
        $test=$test.Replace('-- Bind the disposable',"SAVEPOINT branch_check;"+[char]10+'-- Bind the disposable')
        $setup=$test.Substring($test.IndexOf('SET LOCAL ROLE erp_app_runtime;'), $test.IndexOf('SELECT travel.ticketing_read')-$test.IndexOf('SET LOCAL ROLE erp_app_runtime;'))
        $test=$test.Replace("select travel.ticketing_write(:'sub','aal2','create-check'", "ROLLBACK TO branch_check;"+[char]10+$setup+"select travel.ticketing_write(:'sub','aal2','create-check'")
        $test=[regex]::Replace($test,'SELECT pg_temp.verify_balances\([^\n]+?,:(?:''num''),(\d+),[^\n]+;',{
           param($m)
           $due=$m.Groups[1].Value
           $obs=if ($due -eq '250') {'true'} else {'false'}
           return $m.Value+[char]10+"\set observe $obs"+[char]10+"\set expect $due"+[char]10+'\ir flown-check.psql'
        })
        foreach($file in 'party-controls-setup.psql','receipt-settlement-approval.psql','flown-check.psql','route-fees.psql') {
          $test=$test.Replace("\ir $file",(Get-Content "$root/$file" -Raw))
        }
        if ($test -notmatch 'reporting.flown_statement' -or $test.Contains('\ir ')){throw 'Check flight test dependencies'}
        if($TestPricing){$test='\set check_route_fees true'+[char]10+'\set check_pricing true'+[char]10+$test}
        $test='\set check_group true'+[char]10+$test
        $out=@($test|docker @command)
        if ($LASTEXITCODE -or @($out|Where-Object {$_ -match '^Flight outstanding'}).Count -ne 8) {throw 'Flight rehearsal failed'}
        $out|Where-Object {$_ -match '^Pricing |^Group |^Flight |^All tickets'}
        $out|Where-Object {$_ -match '^SAMPLE '}|ForEach-Object {$_.Substring(7)}|node "$root/flown-projection.mjs"
        if($LASTEXITCODE){throw 'Flight projection did not match the SQL checkpoints'}
        $out|Where-Object {$_ -like 'MAILGROUP *'}|ForEach-Object {$_.Substring(10)}|node "$root/group-mail.mjs"
        if($LASTEXITCODE){throw 'Group mailbox verification failed'}
      }
    }
  }
  if (!(Test-Path -LiteralPath "$directory/verified.json")) {
    Write-NewFile "$directory/verified.json" ($utf8.GetBytes((@{utc=[DateTimeOffset]::UtcNow.ToString('o');verified=$true}|ConvertTo-Json)))
  }
} finally { $cipher.Dispose() }
