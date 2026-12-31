param([Parameter(Mandatory)][ValidateSet('MY','BD')][string]$Portal)
$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$true
if(!$IsWindows -or $env:DOCKER_HOST){ throw 'Only Docker Desktop local rehearsals are supported.' }
$env:DOCKER_CONTEXT='desktop-linux'
$bd=$Portal -ceq 'BD'
$container=if($bd){'seri-bd-development-database-1'}else{'seri-my-prepared-database'}
$db=if($bd){'seri_bd_development'}else{'erp_phase07_browser'}
$port=if($bd){54886}else{54899}
if((docker port $container 5432) -cne "127.0.0.1:$port"){throw 'Unexpected installation'}
$dir=Join-Path $env:LOCALAPPDATA 'Seri Mechan Accounting/Mail-26-Keys'
$null=New-Item -ItemType Directory -Force -Path $dir
if((Get-Item $dir).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Check installation path'}
$me=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
icacls $dir /inheritance:r /grant:r "*${me}:(OI)(CI)F" '*S-1-5-18:(OI)(CI)F'|Out-Null
function New-PrivateMailKey { [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32)).ToLowerInvariant() }
$key=New-PrivateMailKey
foreach($type in 'relay','box'){
 $login="erp_mail_$type"
 $file=Join-Path $dir "$Portal-$type.json"
 if((Test-Path $file) -or (Test-Path "$file.dpapi")){throw 'Keep existing keys'}
 $data=@{password=New-PrivateMailKey;key=$key;portal=$Portal}
 $extra=''
 if($type -eq 'box'){$data.storage=New-PrivateMailKey;$extra="GRANT USAGE ON SCHEMA reporting TO $login; GRANT EXECUTE ON FUNCTION reporting.flown_statement(uuid,uuid,text,date,uuid,jsonb) TO $login; GRANT EXECUTE ON FUNCTION integration.mail_report(uuid,uuid,text,text,uuid,date,date) TO $login;"}
 $sql="BEGIN; CREATE ROLE $login NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS CONNECTION LIMIT 12; GRANT CONNECT ON DATABASE $db TO $login;GRANT USAGE ON SCHEMA integration TO $login;GRANT EXECUTE ON FUNCTION integration.mail_bus(text,uuid,text) TO $login; ALTER ROLE $login SET search_path TO pg_catalog; ALTER ROLE $login SET statement_timeout TO '15s';$extra"
 $raw=$data|ConvertTo-Json -Compress
 $raw | ConvertTo-SecureString -AsPlainText -Force|ConvertFrom-SecureString|Set-Content "$file.dpapi" -NoNewline
 [IO.File]::WriteAllText($file,$raw)
 @($data.password,$data.password)|docker exec -i $container sh -ec 'export PGPASSWORD="$POSTGRES_PASSWORD"; tr -d "\r" | psql -XqAtw -v ON_ERROR_STOP=1 -U postgres -d "$1" -c "$2" -c "\password $3" -c "ALTER ROLE $3 LOGIN; COMMIT;"' sh $db $sql $login
 if(!$bd -and $type -eq 'relay'){
   $web='seri-my-prepared-web'
   $uid=docker exec $web id -u
   docker cp $file "$($web):/run/secrets/erp-mail.json"
   docker exec -u 0 $web sh -ec 'chown "$1" /run/secrets/erp-mail.json; chmod 400 /run/secrets/erp-mail.json' sh $uid
 }
}
"Mail installed for $Portal. Only local capture is enabled."
