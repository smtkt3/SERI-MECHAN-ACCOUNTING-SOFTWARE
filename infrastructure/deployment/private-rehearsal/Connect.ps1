#requires -Version 7.2
param([switch]$Check)
$ErrorActionPreference='Stop'
$folder=Join-Path $env:LOCALAPPDATA 'Seri Mechan Accounting\Seritrip Private\e61b04f\connector'
$profile=Join-Path $folder 'mail.dpapi'
$compose=@('compose','--env-file',"$folder\edge.env",'-f',"$PSScriptRoot\edge.yaml",'--profile','connect')
try {
  if(Test-Path $profile){
    # Compose cannot inject environment-backed secrets into a read-only container.
    # Only ciphertext reaches the bind mount. A fresh runtime key lets Docker restart
    # this instance without leaving a plaintext copy of the Resend key on disk.
    $protected=Get-Content -LiteralPath $profile -Raw | ConvertTo-SecureString
    $mail=([pscredential]::new('private',$protected)).GetNetworkCredential().Password|ConvertFrom-Json
    $env:ARCHIVE_DIR=Join-Path $folder 'history'
    $bindingFile=Join-Path $folder 'notifications.dpapi'
    $registration=$null
    if(Test-Path $bindingFile){
      $registration=([pscredential]::new('notification',(Get-Content $bindingFile -Raw|ConvertTo-SecureString))).GetNetworkCredential().Password|ConvertFrom-Json
      if(!$mail.webhook -or !$mail.inbox -or $registration.inbox -cne $mail.inbox -or !$registration.since){throw 'Staging notification scope changed'}
      $mail|Add-Member -NotePropertyName notifications -NotePropertyValue $true
    }
    foreach($site in 'MY','BD'){
      $credentials=Join-Path (Split-Path $folder) "$site/secrets.dpapi"
      $book=([pscredential]::new('db',(Get-Content -LiteralPath $credentials -Raw|ConvertTo-SecureString))).GetNetworkCredential().Password|ConvertFrom-Json
      $keyFile=Join-Path $folder "archive-$site.dpapi"
      if(!(Test-Path $keyFile)){
        if(Test-Path "$env:ARCHIVE_DIR/$site"){throw 'Restore the protected archive key before continuing'}
        if($Check){throw 'Prepare encrypted archive keys first with InitializeHistory.ps1'}
        throw 'Archive key missing'
      }
      $meta=([pscredential]::new('archive',(Get-Content -LiteralPath $keyFile -Raw|ConvertTo-SecureString))).GetNetworkCredential().Password|ConvertFrom-Json
      if(!$book.HQ_RUNTIME -or !$meta.installation -or !$meta.backupKey){throw 'Incomplete archive configuration'}
      $config=@{installation=$meta.installation;backupKey=$meta.backupKey;backupDir='/backup';password=$book.HQ_RUNTIME;inbox=$mail.inbox}
      if($registration){
        if(!$registration.$site){throw 'Missing staging notification owner binding'}
        $config.notifications=@{since=$registration.since;owners=@($registration.$site)}
      }
      $config=$config|ConvertTo-Json -Compress -Depth 6
      [Environment]::SetEnvironmentVariable("ARCHIVE_$site",$config,'Process')
    }
    $prior=Join-Path $folder 'pre-archive.dpapi'
    if(Test-Path $prior){
      $old=([pscredential]::new('history',(Get-Content $prior -Raw|ConvertTo-SecureString))).GetNetworkCredential().Password
      $mail|Add-Member -NotePropertyName prior -NotePropertyValue @(ConvertFrom-Json -InputObject $old)
    }
    $plain=[Text.Encoding]::UTF8.GetBytes(($mail|ConvertTo-Json -Depth 6 -Compress))
    $wrap=[Security.Cryptography.RandomNumberGenerator]::GetBytes(32)
    $nonce=[Security.Cryptography.RandomNumberGenerator]::GetBytes(12)
    $tag=[byte[]]::new(16)
    $encrypted=[byte[]]::new($plain.Length)
    $aes=[Security.Cryptography.AesGcm]::new($wrap)
    try {
      $aes.Encrypt($nonce,$plain,$encrypted,$tag)
      $env:STAGING_MAIL_WRAP=[Convert]::ToBase64String($wrap)
      $env:STAGING_MAIL_FILE=Join-Path $folder ('mail-'+[Guid]::NewGuid().ToString('N')+'.sealed')
      if(!$Check) {
        [IO.File]::WriteAllBytes($env:STAGING_MAIL_FILE, [byte[]]($nonce+$tag+$encrypted))
      }
    } finally {
      $aes.Dispose()
      $protected.Dispose()
      [Array]::Clear($plain,0,$plain.Length)
      [Array]::Clear($wrap,0,$wrap.Length)
    }
    $compose+=@('-f',"$PSScriptRoot\mail-edge.yaml")
  }
  docker @compose config --quiet
  if($LASTEXITCODE){throw 'Edge settings not valid.'}
  if(!$Check){
    docker @compose up -d --pull never --wait --wait-timeout 120
    if($LASTEXITCODE){throw 'Check the private connectors.'}
  }
} finally { $env:ARCHIVE_MY=$null; $env:ARCHIVE_BD=$null; $env:ARCHIVE_DIR=$null; $env:STAGING_MAIL_WRAP=$null; $env:STAGING_MAIL_FILE=$null }
