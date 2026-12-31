# ADR-057 desktop only. Prerequisites: a verified local backup and the briefing migration.
[CmdletBinding()]
param([Parameter(Mandatory)][ValidateSet('MY','BD')][string]$Country)
$ErrorActionPreference='Stop'
if(!$IsWindows -or (docker context show) -cne 'desktop-linux' -or $env:DOCKER_CONTEXT -or $env:DOCKER_HOST){ throw 'Local Docker Desktop required.' }
$bd=$Country -ceq 'BD'
$name=if($bd){'seri-bd-development-database-1'}else{'seri-my-prepared-database'}
$port=if($bd){54886}else{54899}
$db=if($bd){'seri_bd_development'}else{'erp_phase07_browser'}
$id=docker inspect $name --format '{{.Id}}'
if($id -cnotmatch '^[0-9a-f]{64}$' -or (docker port $id 5432) -cne "127.0.0.1:$port"){throw 'Unexpected local database mapping.'}
$private=Join-Path $env:LOCALAPPDATA 'Seri Mechan Accounting/Subscriber CLI'
if(!(Test-Path -LiteralPath $private -PathType Container) -or ((Get-Item -LiteralPath $private).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Check Desktop configuration.'}
$path=Join-Path $private "LocalBrief-$Country.dpapi"
$pre=@'
SELECT current_database(),count(*) FILTER (WHERE rolname='erp_local_brief'),
  to_regprocedure('reporting.local_brief()') IS NOT NULL FROM pg_roles;
'@
$check=$pre | docker exec -i $id sh -ec 'export PGPASSWORD="$POSTGRES_PASSWORD";exec psql -XqAtw -v ON_ERROR_STOP=1 -U postgres -d "$1"' sh $db
if($LASTEXITCODE -or $check -cne "$db|0|t"){throw 'Expected the migrated database without an existing briefing login.'}
if (!(Test-Path -LiteralPath $path)){
  $secret=[Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32)).ToLowerInvariant()
  $sealed=ConvertTo-SecureString $secret -AsPlainText -Force|ConvertFrom-SecureString
  $s=[IO.File]::Open($path,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
  try{$s.Write([Text.Encoding]::UTF8.GetBytes($sealed))}finally{$s.Dispose()}
}
if((Get-Item -LiteralPath $path).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Invalid credential store.'}
$secret=([pscredential]::new('desk',(Get-Content -LiteralPath $path -Raw|ConvertTo-SecureString))).GetNetworkCredential().Password
if($secret -cnotmatch '^[0-9a-f]{64}$'){throw 'Check protected credential.'}
$prepare=@'
BEGIN;
SET LOCAL lock_timeout='4s';
SET LOCAL password_encryption='scram-sha-256';
CREATE ROLE erp_local_brief NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 2;
GRANT USAGE ON SCHEMA reporting TO erp_local_brief;
GRANT EXECUTE ON FUNCTION reporting.local_brief() TO erp_local_brief;
ALTER ROLE erp_local_brief SET search_path TO pg_catalog;
ALTER ROLE erp_local_brief SET default_transaction_read_only TO on;
ALTER ROLE erp_local_brief SET statement_timeout TO '5s';
ALTER ROLE erp_local_brief SET idle_in_transaction_session_timeout TO '6s';
DO $$ BEGIN
 IF EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
   WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND c.relkind IN ('r','v','p','m')
    AND has_table_privilege('erp_local_brief',c.oid,'SELECT,INSERT,UPDATE,DELETE')) THEN
   RAISE EXCEPTION 'Unexpected table privileges'; END IF;
 IF EXISTS (SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
   WHERE n.nspname='reporting' AND has_function_privilege('erp_local_brief',p.oid,'EXECUTE')
      AND p.oid<>'reporting.local_brief()'::regprocedure) THEN
   RAISE EXCEPTION 'Unexpected function privilege'; END IF;
END $$;
'@
# psql prompts on its private stdin. Passwords are never passed in arguments or SQL text.
try{
 @($secret,$secret) | docker exec -i $id sh -ec 'export PGPASSWORD="$POSTGRES_PASSWORD";tr -d "\r" | psql -XqAtw -v ON_ERROR_STOP=1 -U postgres -d "$1" -c "$2" -c "GRANT CONNECT ON DATABASE $1 TO erp_local_brief" -c "\password erp_local_brief" -c "ALTER ROLE erp_local_brief LOGIN; COMMIT;"' sh $db $prepare
 if($LASTEXITCODE){throw 'Briefing account preparation failed. Check the transaction before retrying.'}
}finally{$secret=$null}
"Restricted local briefing activated for $Country."
