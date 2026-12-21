#requires -Version 7.2
# One-time setup for the private, owner-only mail archive after the additive migration.
$ErrorActionPreference='Stop'
$folder=Join-Path $env:LOCALAPPDATA 'Seri Mechan Accounting\Seritrip Private\e61b04f\connector'
if(!$IsWindows -or !(Test-Path "$folder/mail.dpapi")){throw 'Existing private mail profile required'}
foreach($site in 'MY','BD'){
 $keyFile=Join-Path $folder "archive-$site.dpapi"
 if(!(Test-Path $keyFile)){
  if(Test-Path "$folder/history/$site"){throw 'Stop and recover the original encrypted archive keys'}
  $meta=@{installation=[guid]::NewGuid().ToString();backupKey=[Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))}
  $cipher=ConvertTo-SecureString ($meta|ConvertTo-Json -Compress) -AsPlainText -Force|ConvertFrom-SecureString
  New-Item -ItemType File -Path $keyFile -Value $cipher |Out-Null
 }
 New-Item -ItemType Directory -Path "$folder/history/$site" -Force|Out-Null
}
$prior=Join-Path $folder 'pre-archive.dpapi'
if(!(Test-Path $prior)){
 $script=@"
const r=await fetch('http://seritrip-private-edge-gate-1:8108/ADMIN/status',{method:'POST',headers:{authorization:'Bearer '+process.env.ERP_MAIL_AUTH,'content-type':'application/json'},body:'{}',signal:AbortSignal.timeout(8000),redirect:'error'});
if(!r.ok)throw Error('Snapshot unavailable');
const d=await r.json();
if(!Array.isArray(d.events)||d.storage||d.events.some(e=>e.state==='Pending'))throw Error('Review before migration');
process.stdout.write(JSON.stringify(d.events.map(({id,site,kind,at,state,action})=>({id,site,kind,at,state,action}))));
"@
 $data=$script|docker exec -i seritrip-private-my-console-1 node --input-type=module
 if($LASTEXITCODE -or !$data){throw 'History not captured'}
 $encrypted=ConvertTo-SecureString $data -AsPlainText -Force|ConvertFrom-SecureString
 New-Item -ItemType File -Path $prior -Value $encrypted |Out-Null
 if(([pscredential]::new('history',(Get-Content $prior -Raw |ConvertTo-SecureString))).GetNetworkCredential().Password -cne $data){throw 'Snapshot readback failed'}
}
'Encrypted archive keys and protected pre-upgrade history are ready.'
