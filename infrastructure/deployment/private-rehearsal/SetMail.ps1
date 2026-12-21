#requires -Version 7.2
# This stores only the connector profile. It never sends mail or changes an account.
param([Security.SecureString]$SendingKey, [Security.SecureString]$WebhookKey, [switch]$AddWebhook)
$ErrorActionPreference='Stop'
if(!$IsWindows){ throw 'Windows DPAPI required.' }
$folder=Join-Path $env:LOCALAPPDATA 'Seri Mechan Accounting\Seritrip Private\e61b04f\connector'
$file=Join-Path $folder 'mail.dpapi'
if(!$AddWebhook -and (Test-Path $file)){throw 'A profile already exists. Preserve it and rotate credentials separately.'}
$owners=@(Get-Content "$folder\edge.env" | Where-Object {$_ -match '^OWNER_EMAIL='})
if($owners.Count -ne 1){throw 'Expected one Access owner.'}
$inbox=($owners[0] -split '=',2)[1].Trim().Trim('"',"'").ToLowerInvariant()
if($inbox -notmatch '^[^\s@,]+@[^\s@,]+\.[^\s@,]+$'){throw 'Invalid owner contact.'}
if($AddWebhook){
  if($SendingKey -or !(Test-Path -LiteralPath $file)){throw 'An existing sender profile is required.'}
  $protected=Get-Content -Raw -LiteralPath $file | ConvertTo-SecureString
  try{
    $config=([pscredential]::new('profile',$protected)).GetNetworkCredential().Password | ConvertFrom-Json -AsHashtable
  }finally{$protected.Dispose()}
  if($config.inbox -cne $inbox -or !$config.provider -or $config.webhook){throw 'Check the existing owner and webhook settings.'}
  if(!$WebhookKey){$WebhookKey=Read-Host -AsSecureString 'Resend webhook signing secret'}
}else{
  if(!$SendingKey){$SendingKey=Read-Host -AsSecureString 'Resend sending-only key for notify.seritrip.com'}
  $provider=([pscredential]::new('private',$SendingKey)).GetNetworkCredential().Password.Trim()
  if($provider -notmatch '^re_[a-zA-Z0-9_-]{25,128}$'){throw 'A valid sending key is required.'}
  $keys=@{}
  foreach($site in 'BD','MY','ADMIN'){$keys[$site]='v1,whsec_'+[Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))}
  $config=@{inbox=$inbox;keys=$keys;provider=$provider}
}
if($WebhookKey){
 $signing=([pscredential]::new('private',$WebhookKey)).GetNetworkCredential().Password.Trim()
 if($signing -notmatch '^whsec_[a-zA-Z0-9+/=]{16,160}$'){throw 'Invalid webhook signing key.'}
 $config.webhook=$signing
}
$encrypted=ConvertTo-SecureString ($config|ConvertTo-Json -Depth 4 -Compress) -AsPlainText -Force|ConvertFrom-SecureString
if($AddWebhook){
  $suffix=[guid]::NewGuid().ToString('N')
  $next=Join-Path $folder "mail-$suffix.dpapi"
  [IO.File]::WriteAllText($next,$encrypted)
  [IO.File]::Replace($next,$file,(Join-Path $folder "before-webhook-$suffix.dpapi"))
  'Protected webhook added. Reconnect just the staging gateway.'
  return
}
New-Item -ItemType File -Path $file -Value $encrypted |Out-Null
'Protected owner-only profile prepared. Reconnect the staging gateway, then upgrade each country.'
