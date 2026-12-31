#requires -Version 7.4
# Shared by the Windows staging and country recovery drills.
$measure = @'
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '30s';
SET LOCAL lock_timeout = '5s';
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

function Invoke-EmptyRestore([string]$country,[string]$runId,[string]$image,[string]$platform,[scriptblock]$verify) {
  $instance = "seritrip-restore-$country-$runId"
  $options = @('run','--detach','--rm','--platform',$platform,'--name',$instance,
    '--network','none','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges',
    '--user','postgres','--memory','768m','--cpus','1','--label',"seritrip.restore=$runId",
    '--tmpfs','/var/lib/postgresql/data:rw,size=384m,uid=70,gid=70,mode=0700','--tmpfs','/var/run/postgresql:rw,uid=70,gid=70,mode=3775',
    '--tmpfs','/tmp:rw,mode=1777','--entrypoint','sh',$image,'-ec',
    'export POSTGRES_PASSWORD="$(head -c 32 /dev/urandom | base64)"; exec docker-entrypoint.sh postgres -c listen_addresses= -c shared_buffers=32MB')
  $id = docker --context $context @options
  if ($LASTEXITCODE -or $id -cnotmatch '^[0-9a-f]{64}$') { throw 'Could not create isolated target' }
  try {
    $ready = $false
    for ($attempt=0; $attempt -lt 60; $attempt++) {
      Start-Sleep -Seconds 2
      docker --context $context exec $id sh -c 'test "$(head -n1 "$PGDATA/postmaster.pid")" = 1 && pg_isready -q -U postgres' 2>$null
      if (!$LASTEXITCODE) { $ready=$true; break }
      if ((docker --context $context inspect --format '{{.State.Running}}' $id 2>$null) -ne 'true') { break }
    }
    if (!$ready) { throw 'restore server did not start' }
    # NOLOGIN placeholders only. Database passwords and production roles are never exported.
    # Local support grants may be restored, but never the desktop login or password.
    $deskRole=if($country -in 'bd-local','my-local'){'CREATE ROLE erp_mail_box NOLOGIN NOINHERIT NOBYPASSRLS; CREATE ROLE erp_mail_relay NOLOGIN NOINHERIT NOBYPASSRLS; CREATE ROLE erp_local_support NOLOGIN NOINHERIT NOBYPASSRLS; CREATE ROLE erp_local_brief NOLOGIN NOINHERIT NOBYPASSRLS; CREATE ROLE erp_history_bd NOLOGIN NOINHERIT NOBYPASSRLS; CREATE ROLE erp_history_my NOLOGIN NOINHERIT NOBYPASSRLS; CREATE ROLE erp_history_admin NOLOGIN NOINHERIT NOBYPASSRLS;'}else{''}
    ('CREATE ROLE erp_migrator NOLOGIN; CREATE ROLE erp_app_runtime NOLOGIN; CREATE ROLE hq_auth NOLOGIN; CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN;'+$deskRole) |
      docker --context $context exec -i $id psql -X -q -w -U postgres -v ON_ERROR_STOP=1
    if ($LASTEXITCODE) { throw 'Cannot initialize disposable roles' }
    & $verify $id
  } finally {
    $label = docker --context $context inspect $id --format '{{index .Config.Labels "seritrip.restore"}}' 2>$null
    if ($label -ceq $runId) {
      docker --context $context stop --time 10 $id | Out-Null
      if ($LASTEXITCODE) { throw 'Check disposable target cleanup' }
    }
  }
}
