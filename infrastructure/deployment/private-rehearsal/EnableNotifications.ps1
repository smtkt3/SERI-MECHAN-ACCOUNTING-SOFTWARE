#requires -Version 7.2
# Enrol only currently linked synthetic owners, once. Store no passwords.
param([switch]$Check)
$ErrorActionPreference='Stop'
$root=Join-Path $env:LOCALAPPDATA 'Seri Mechan Accounting\Seritrip Private\e61b04f\connector'
if(!$IsWindows -or !(Test-Path "$root/mail.dpapi")){throw 'Missing private Windows mail profile'}
$profile=([pscredential]::new('mail',(Get-Content "$root/mail.dpapi" -Raw|ConvertTo-SecureString))).GetNetworkCredential().Password|ConvertFrom-Json
if(!$profile.webhook -or !$profile.inbox -or $profile.inbox -ne $env:NOTIFICATION_TEST_INBOX){throw 'Confirm the protected staging recipient and signed events first'}
$dest=Join-Path $root 'notifications.dpapi'
if(!$Check -and (Test-Path $dest)){throw 'Preserve the existing registration. Review before changing owners.'}
$registration=@{inbox=$profile.inbox;since=[DateTimeOffset]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ss.fffZ')}
foreach($site in 'my','bd'){
 $name="seritrip-private-$site-database-1"
 $db=if($site -eq 'my'){'seri_subscriptions'}elseif($site -eq 'bd'){'seri_bd_development'}else{throw 'Unknown country'}
 if((docker inspect $name --format '{{index .Config.Labels "com.docker.compose.project"}}') -ne "seritrip-private-$site"){throw "Wrong staging target $site"}
 $query=@"
BEGIN TRANSACTION READ ONLY;
SELECT coalesce(json_agg(json_build_object('tenant',c.tenant_id,'company',c.id,'actor',u.id,
  'subject',x.subject,'login',split_part(u.primary_email,'@',1),'timezone',c.timezone) ORDER BY c.id),'[]'::json)
FROM platform.companies c
JOIN platform.company_memberships m ON (m.tenant_id,m.company_id)=(c.tenant_id,c.id) AND m.status='active'
JOIN platform.users u ON u.id=m.user_id AND u.status='active'
JOIN platform.external_identities x ON x.user_id=u.id AND x.status='active' AND x.provider='supabase'
LEFT JOIN platform.subscriptions s ON (s.tenant_id,s.company_id)=(c.tenant_id,c.id)
WHERE c.status='active' AND (
 (current_database()='seri_subscriptions' AND c.timezone='Asia/Kuala_Lumpur' AND NOT s.suspended
   AND s.owner_subject::text=x.subject AND u.primary_email=s.login||'@subscriber.serimechan.localhost'
   AND s.login ~ '^[a-z0-9-]{3,40}-admin$')
 OR
 (current_database()='seri_bd_development' AND c.timezone='Asia/Dhaka'
   AND u.primary_email='bd-admin@bd.serimechan.localhost' AND s.tenant_id IS NULL)
);
ROLLBACK;
"@
 $list=$query|docker exec -i $name sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" psql -X -qAt -v ON_ERROR_STOP=1 -U postgres -d "$1"' sh $db
 if($LASTEXITCODE){throw 'Cannot verify private workspace'}
 $owners=@(ConvertFrom-Json -InputObject ($list -join ''))
 if(!$owners.Length -or $owners.Length -gt 25 -or ($site -eq 'bd' -and $owners.Length -ne 1)){throw 'Check private owner scope'}
 $registration[$site.ToUpperInvariant()]=$owners
 "$site private owner bindings verified: $($owners.Length)"
}
if(!$Check){
 $cipher=ConvertTo-SecureString ($registration|ConvertTo-Json -Depth 6 -Compress) -AsPlainText -Force|ConvertFrom-SecureString
 New-Item -ItemType File -Path $dest -Value $cipher|Out-Null
 'Encrypted staging notification bindings ready.'
}
