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
    $plain=[Text.Encoding]::UTF8.GetBytes(([pscredential]::new('private',$protected)).GetNetworkCredential().Password)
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
} finally { $env:STAGING_MAIL_WRAP=$null; $env:STAGING_MAIL_FILE=$null }
