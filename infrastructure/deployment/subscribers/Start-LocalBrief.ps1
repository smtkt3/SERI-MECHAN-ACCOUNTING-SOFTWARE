[CmdletBinding()]
param([Parameter(Mandatory)][string]$Profile,[switch]$TestOnly)
$ErrorActionPreference='Stop'
if(!$IsWindows -or $env:NODE_OPTIONS -or $env:NODE_TLS_REJECT_UNAUTHORIZED -or $env:NODE_USE_ENV_PROXY){throw 'Check Windows Node configuration.'}
$root=Join-Path $env:LOCALAPPDATA 'Seri Mechan Accounting'
$private=Join-Path $root 'Briefings'
if(!(Test-Path -LiteralPath $private)){New-Item -ItemType Directory -Path $private|Out-Null}
if((Get-Item -LiteralPath $private).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Verify path.'}
function Read-LocalCipher([string]$File){
 $secure=Get-Content -LiteralPath $File -Raw|ConvertTo-SecureString
 try{return ([pscredential]::new('protected',$secure)).GetNetworkCredential().Password}finally{$secure.Dispose()}
}
$mail=Read-LocalCipher $Profile|ConvertFrom-Json
if([Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($mail.inbox))) -cne 'A5FA06FB5BC88C4A0A8CF86B7A62F04CD7A9B3DF1968554578EFDAEDD4298E04' -or $mail.provider -cnotmatch '^re_[a-zA-Z0-9_-]+$'){throw 'Unapproved test profile.'}
$runner=Join-Path $PSScriptRoot 'local-brief.mts'
$mutex=[Threading.Mutex]::new($false,'Local\SeriTrialBrief')
if(!$mutex.WaitOne(0)){throw 'Worker already running.'}
try{
 $env:BRIEF_DEST=$mail.inbox;$env:BRIEF_KEY=$mail.provider
 $env:BRIEF_BD=Read-LocalCipher (Join-Path $root 'Subscriber CLI/LocalBrief-BD.dpapi')
 $env:BRIEF_MY=Read-LocalCipher (Join-Path $root 'Subscriber CLI/LocalBrief-MY.dpapi')
 if($TestOnly){node $runner --test}else{node $runner}
 if($LASTEXITCODE){throw 'Local worker stopped.'}
}finally{
 $mail=$null
 Remove-Item Env:BRIEF_DEST,Env:BRIEF_KEY,Env:BRIEF_MY,Env:BRIEF_BD -ErrorAction SilentlyContinue
 $mutex.ReleaseMutex();$mutex.Dispose()
}
