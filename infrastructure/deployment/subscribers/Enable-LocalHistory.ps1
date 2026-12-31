# ADR-058. After backup and migration only. No external database options.
[CmdletBinding()]
param([Parameter(Mandatory)][ValidateSet('BD','MY','ADMIN')][string]$Portal)
$ErrorActionPreference='Stop'
if(!$IsWindows -or (docker context show) -cne 'desktop-linux' -or $env:DOCKER_CONTEXT -or $env:DOCKER_HOST){throw 'Local Docker Desktop required'}
$bd=$Portal -ceq 'BD'
$name=if($bd){'seri-bd-development-database-1'}else{'seri-my-prepared-database'}
$port=if($bd){54886}else{54899}
$db=if($bd){'seri_bd_development'}else{'erp_phase07_browser'}
$id=docker inspect $name --format '{{.Id}}'
if($id -cnotmatch '^[0-9a-f]{64}$' -or (docker port $id 5432) -cne "127.0.0.1:$port"){throw 'Unexpected mapping'}
$login='erp_history_'+$Portal.ToLowerInvariant()
$dir=Join-Path $env:LOCALAPPDATA 'Seri Mechan Accounting/History-058'
if(!(Test-Path -LiteralPath $dir)){[IO.Directory]::CreateDirectory($dir)|Out-Null}
if((Get-Item -LiteralPath $dir).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Check key location'}
$me=[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
icacls $dir /inheritance:r /grant:r "*${me}:(OI)(CI)F" '*S-1-5-18:(OI)(CI)F'|Out-Null
if($LASTEXITCODE){throw 'Protect user directory'}
$path=Join-Path $dir "$Portal.json"
$copy=Join-Path $dir "$Portal.dpapi"
$pre="SELECT current_database(),count(*) FILTER(WHERE rolname='$login'),to_regprocedure('business.local_history(text,text,uuid,integer,text,uuid)') IS NOT NULL FROM pg_roles;"
$check=$pre|docker exec -i $id sh -ec 'export PGPASSWORD="$POSTGRES_PASSWORD";exec psql -XqAtw -v ON_ERROR_STOP=1 -U postgres -d "$1"' sh $db
if($LASTEXITCODE -or $check -cne "$db|0|t" -or (Test-Path $path) -or (Test-Path $copy)){throw 'Check migration or existing configuration'}
$cfg=@{portal=$Portal;password=[Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32)).ToLowerInvariant();key=[Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32)).ToLowerInvariant()}
$value=$cfg|ConvertTo-Json -Compress
$backup=$value|ConvertTo-SecureString -AsPlainText -Force|ConvertFrom-SecureString
foreach($target in $copy,$path){
 $stream=[IO.File]::Open($target,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
 try{if($target -ceq $copy){$stream.Write([Text.Encoding]::UTF8.GetBytes($backup))}else{$stream.Write([Text.Encoding]::UTF8.GetBytes($value))}}finally{$stream.Dispose()}
}
$prepare=@'
BEGIN;
CREATE ROLE _LOGIN_ NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS CONNECTION LIMIT 8;
GRANT USAGE ON SCHEMA business TO _LOGIN_;
GRANT EXECUTE ON FUNCTION business.local_history(text,text,uuid,integer,text,uuid) TO _LOGIN_;
ALTER ROLE _LOGIN_ SET search_path TO pg_catalog;
ALTER ROLE _LOGIN_ SET statement_timeout TO '5s';
DO $$ BEGIN
 IF EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
   WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND c.relkind IN ('r','v','p','m')
    AND has_table_privilege('_LOGIN_',c.oid,'SELECT,INSERT,UPDATE,DELETE')) OR
    EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='business'
    AND has_function_privilege('_LOGIN_',p.oid,'EXECUTE') AND p.oid<>'business.local_history(text,text,uuid,integer,text,uuid)'::regprocedure)
    THEN RAISE EXCEPTION 'Unexpected privilege'; END IF;
END $$;
'@
$prepare=$prepare.Replace('_LOGIN_',$login)
try{
 @($cfg.password,$cfg.password)|docker exec -i $id sh -ec 'export PGPASSWORD="$POSTGRES_PASSWORD";tr -d "\r" | psql -XqAtw -v ON_ERROR_STOP=1 -U postgres -d "$1" -c "$2" -c "GRANT CONNECT ON DATABASE $1 TO $3" -c "\password $3" -c "ALTER ROLE $3 LOGIN; COMMIT;"' sh $db $prepare $login
 if($LASTEXITCODE){throw 'Verify local login setup before retrying'}
}finally{$cfg=$null;$value=$null}
"Local encrypted history ready for $Portal"
