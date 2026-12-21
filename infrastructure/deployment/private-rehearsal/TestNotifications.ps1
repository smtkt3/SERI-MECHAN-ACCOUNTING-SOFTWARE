#requires -Version 7.2
# Only an empty disposable mail_qa container created with the local-test label.
param([Parameter(Mandatory)][ValidatePattern('^seritrip-mail-local-[a-f0-9]{8}$')][string]$Instance)
$ErrorActionPreference='Stop'
if((docker inspect $instance --format '{{index .Config.Labels "seritrip.mail"}}') -ne 'local-test' -or
  (docker exec $instance printenv POSTGRES_DB) -ne 'mail_qa'){throw 'Disposable local test database required'}
$basePath=$PSScriptRoot
$initialized='SELECT count(*) FROM platform.tenants;'|docker exec -i $instance sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" psql -X -qAt -v ON_ERROR_STOP=1 -U postgres -d mail_qa'
if($LASTEXITCODE -or $initialized -ne '0'){throw 'Use a fresh migrated test database'}
Get-Content "$basePath/test-notification-fixture.sql" -Raw|docker exec -i $instance sh -c 'PGPASSWORD="$HQ_MIGRATOR" psql -X -qAt -v ON_ERROR_STOP=1 -U erp_migrator -d mail_qa'
if($LASTEXITCODE){throw 'Test owners unavailable'}
Get-Content "$basePath/test-notification-entries.sql" -Raw|docker exec -i $instance sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" psql -X -qAt -v ON_ERROR_STOP=1 -U postgres -d mail_qa'
if($LASTEXITCODE){throw 'Test events unavailable'}
try {
$env:PGPASSWORD=docker exec $instance printenv HQ_RUNTIME
$q=@"
SELECT coalesce(json_agg(json_build_object('tenant',c.tenant_id,'company',c.id,'actor',u.id,
 'subject',x.subject,'login',split_part(u.primary_email,'@',1),'timezone',c.timezone) ORDER BY c.id),'[]'::json)
 FROM platform.companies c JOIN platform.company_memberships m ON (m.tenant_id,m.company_id)=(c.tenant_id,c.id)
 JOIN platform.users u ON u.id=m.user_id JOIN platform.external_identities x ON x.user_id=u.id;
"@
$env:SYNTHETIC_SCOPES=($q|docker exec -i $instance sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" psql -X -qAt -v ON_ERROR_STOP=1 -U postgres -d mail_qa') -join ''
if($LASTEXITCODE){throw 'Missing synthetic roles'}
docker run --rm --pull never --network "container:$instance" --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges --entrypoint node --mount "type=bind,source=$basePath,target=/app/phase1,readonly" -e SYNTHETIC_SCOPES -e PGPASSWORD -e PGDATABASE=mail_qa "seritrip-private-api:7459b98490b50bc39db8aadbaa5fb08cd69972bf" /app/phase1/test-notifications.mjs
if($LASTEXITCODE){throw 'Archive rehearsal failed'}
}finally{
 $env:PGPASSWORD=$null
 $env:SYNTHETIC_SCOPES=$null
}
