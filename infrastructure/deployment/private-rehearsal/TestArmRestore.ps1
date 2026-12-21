#requires -Version 7.4
# Local rehearsal only. Never accept arbitrary targets or export cleartext dumps.
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
if (!$IsWindows -or $env:DOCKER_HOST -or $env:DOCKER_CONTEXT) { throw 'Use local Windows Docker Desktop' }
$context = 'desktop-linux'
$endpoint = docker context inspect $context --format '{{.Endpoints.docker.Host}}'
if ($LASTEXITCODE -or $endpoint -cne 'npipe:////./pipe/dockerDesktopLinuxEngine') { throw 'Local engine required' }
$runId = [guid]::NewGuid().ToString('N')
$directory = Join-Path $env:LOCALAPPDATA "Seri Mechan Accounting/Recovery/$runId"
$null = New-Item -ItemType Directory -Path $directory
$protection = [Security.Cryptography.DataProtectionScope]::CurrentUser
# Arm child manifest of the same pinned Postgres 17.12 index used on the PC.
$index = 'postgres:17.12-alpine@sha256:f9cf3e1f0066f0eb0c48707d864f0ac5941e9ff454a072077d97a4d278d07d73'
$arm = 'postgres@sha256:e5f8ac607c7d44a0da3a42712a3e978b75fb1757e9f3e1488cd0cca4dbec76e9'
$measure = @'
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL TIME ZONE 'UTC';
SELECT format(
  'SELECT %L, count(*), encode(sha256(convert_to(coalesce(string_agg(h, '''' ORDER BY h COLLATE "C"), ''''), ''UTF8'')), ''hex'') FROM (SELECT encode(sha256(convert_to(to_jsonb(t)::text, ''UTF8'')), ''hex'') h FROM %I.%I t) x',
  n.nspname || '.' || c.relname, n.nspname, c.relname)
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE c.relkind='r' AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname !~ '^pg_'
ORDER BY n.nspname COLLATE "C", c.relname COLLATE "C"
\gexec
SELECT nspname,relname,pg_get_userbyid(relowner),relrowsecurity,relforcerowsecurity,
       ARRAY(SELECT permission::text FROM unnest(coalesce(relacl,acldefault('r',relowner))) AS permission
             ORDER BY permission::text COLLATE "C") FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE c.relkind='r' AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname !~ '^pg_'
ORDER BY nspname COLLATE "C",relname COLLATE "C";
ROLLBACK;
'@

function Get-RehearsalWitness([string]$Container, [string]$Database) {
  $result = @($measure | docker --context $context exec -i $Container sh -ec 'export PGPASSWORD="$POSTGRES_PASSWORD"; exec psql -X -w -qAt -v ON_ERROR_STOP=1 -U postgres -d "$1"' sh $Database 2>$null)
  if ($LASTEXITCODE -or !$result.Count) { throw "Cannot measure $Database" }
  $required = if ($Database -eq 'seri_identity') { 'auth.users|' } else { 'accounting.journal_entries|' }
  if (!($result | Where-Object { $_.StartsWith($required) })) { throw "Incomplete database $Database" }
  return $result
}

function Invoke-RehearsalStream([string[]]$Arguments, [byte[]]$Payload) {
  # Keep pg_dump and pg_restore binary data out of the console and command line.
  $process = [Diagnostics.Process]::new()
  $buffer = [IO.MemoryStream]::new()
  try {
    $info = $process.StartInfo
    $info.FileName = 'docker.exe'
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardInput = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    foreach ($item in @('--context', $context, 'exec') + $Arguments) { $info.ArgumentList.Add($item) }
    if (!$process.Start()) { throw 'Cannot start local Docker client' }
    $stderr = $process.StandardError.BaseStream.CopyToAsync([IO.Stream]::Null)
    $stdout = $process.StandardOutput.BaseStream.CopyToAsync($buffer)
    if ($Payload) { $process.StandardInput.BaseStream.Write($Payload,0,$Payload.Length) }
    $process.StandardInput.Close()
    if (!$process.WaitForExit(240000)) { $process.Kill(); throw 'Timed out during data transfer' }
    [Threading.Tasks.Task]::WaitAll([Threading.Tasks.Task[]]@($stdout,$stderr))
    if ($process.ExitCode) { throw 'Local backup or restore rejected. Do not transfer.' }
    return ,$buffer.ToArray()
  } finally {
    $buffer.Dispose()
    $process.Dispose()
  }
}

foreach ($country in 'my','bd') {
  $project = "seritrip-private-$country"
  $source = "$project-database-1"
  $erp = if ($country -eq 'my') { 'seri_subscriptions' } else { 'seri_bd_development' }
  $check = docker --context $context inspect $source --format '{{index .Config.Labels "com.docker.compose.project"}} {{.Config.Image}} {{.State.Health.Status}}'
  if ($LASTEXITCODE -or $check -cne "$project $index healthy") { throw 'Unexpected staging database' }
  $witness = @{}
  foreach ($db in $erp,'seri_identity') {
    $witness[$db] = @(Get-RehearsalWitness $source $db)
    $dump = Invoke-RehearsalStream @($source,'sh','-ec','export PGPASSWORD="$POSTGRES_PASSWORD" PGOPTIONS="-c default_transaction_read_only=on"; exec pg_dump -U postgres -w -Fc --lock-wait-timeout=5s -d "$1"','sh',$db)
    try {
      if ($dump.Length -lt 6 -or [Text.Encoding]::ASCII.GetString($dump,0,5) -cne 'PGDMP') { throw 'Expected a custom PostgreSQL archive' }
      $entropy = [Text.Encoding]::UTF8.GetBytes("$runId/$country/$db")
      $sealed = [Security.Cryptography.ProtectedData]::Protect($dump,$entropy,$protection)
      [IO.File]::WriteAllBytes((Join-Path $directory "$country-$db.dpapi"),$sealed)
    } finally { [Array]::Clear($dump,0,$dump.Length) }
    Write-Output "$country $db Windows-encrypted local snapshot saved"
  }
  $instance = "seritrip-restore-$country-$runId"
  $options = @('run','--detach','--rm','--platform','linux/arm64','--name',$instance,
    '--network','none','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges',
    '--user','postgres','--memory','768m','--cpus','1','--label',"seritrip.restore=$runId",
    '--tmpfs','/var/lib/postgresql/data:rw,size=384m,uid=70,gid=70,mode=0700','--tmpfs','/var/run/postgresql:rw,uid=70,gid=70,mode=3775',
    '--tmpfs','/tmp:rw,mode=1777','--entrypoint','sh',$arm,'-ec',
    'export POSTGRES_PASSWORD="$(head -c 32 /dev/urandom | base64)"; exec docker-entrypoint.sh postgres -c listen_addresses= -c shared_buffers=32MB')
  $id = docker --context $context @options
  if ($LASTEXITCODE -or $id -cnotmatch '^[0-9a-f]{64}$') { throw 'Could not create isolated Arm target' }
  try {
    $ready = $false
    for ($attempt=0; $attempt -lt 60; $attempt++) {
      Start-Sleep -Seconds 2
      docker --context $context exec $id sh -c 'test "$(head -n1 "$PGDATA/postmaster.pid")" = 1 && pg_isready -q -U postgres' 2>$null
      if (!$LASTEXITCODE) { $ready=$true; break }
      if ((docker --context $context inspect --format '{{.State.Running}}' $id 2>$null) -ne 'true') { break }
    }
    if (!$ready) { throw 'Arm restore server did not start' }
    # NOLOGIN placeholders only. Database passwords and production roles are never exported.
    'CREATE ROLE erp_migrator NOLOGIN; CREATE ROLE erp_app_runtime NOLOGIN; CREATE ROLE hq_auth NOLOGIN; CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN;' |
      docker --context $context exec -i $id psql -X -q -w -U postgres -v ON_ERROR_STOP=1
    if ($LASTEXITCODE) { throw 'Cannot initialize disposable roles' }
    foreach ($db in $erp,'seri_identity') {
      $entropy = [Text.Encoding]::UTF8.GetBytes("$runId/$country/$db")
      $sealed = [IO.File]::ReadAllBytes((Join-Path $directory "$country-$db.dpapi"))
      $dump = [Security.Cryptography.ProtectedData]::Unprotect($sealed,$entropy,$protection)
      try {
        $null = Invoke-RehearsalStream @('-i',$id,'pg_restore','--exit-on-error','-C','-w','-U','postgres','-d','postgres') $dump
      } finally { [Array]::Clear($dump,0,$dump.Length) }
      $restored = @(Get-RehearsalWitness $id $db)
      if (($restored -join "`n") -cne ($witness[$db] -join "`n")) {
        $differences = @(Compare-Object -ReferenceObject $witness[$db] -DifferenceObject $restored -CaseSensitive)
        $summary = @($differences | ForEach-Object {
          $fields = $_.InputObject.Split('|')
          if ($fields.Count -eq 3) { "Rows $($fields[0])" } else { "Policy $($fields[0]).$($fields[1])" }
        } | Sort-Object -Unique | Select-Object -First 6)
        throw "Restore mismatch for $country $db ($summary). Check source activity and ownership."
      }
      Write-Output "$country $db Arm restore matched $($restored.Count/2) tables including rows, owners, grants and RLS flags"
    }
  } finally {
    $label = docker --context $context inspect $id --format '{{index .Config.Labels "seritrip.restore"}}' 2>$null
    if ($label -ceq $runId) {
      docker --context $context stop --time 10 $id | Out-Null
      if ($LASTEXITCODE) { throw 'Check disposable target cleanup' }
    }
  }
}
Write-Output "Completed local rehearsal $runId. Never transfer Windows DPAPI files to a cloud host."
