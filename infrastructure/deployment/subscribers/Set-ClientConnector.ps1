#requires -Version 7.2
# Installer-only registration. The browser cannot supply endpoints, headers or access tokens.
[CmdletBinding(SupportsShouldProcess)]
param(
  [Parameter(Mandatory)][guid]$Business,
  [Parameter(Mandatory)][ValidateSet('booking','payment')][string]$Kind,
  [Parameter(Mandatory,ParameterSetName='Set')][uri]$Endpoint,
  [Parameter(Mandatory,ParameterSetName='Disable')][switch]$Disconnect
)
$ErrorActionPreference='Stop'
if (!$IsWindows -or $Business -eq [guid]::Empty) { throw 'Use the subscriber installer account and a valid business ID.' }
$private=Join-Path $env:LOCALAPPDATA 'Seri Mechan Accounting/Subscriber CLI'
if ((Get-Content -LiteralPath (Join-Path $private 'supabase/.temp/project-ref') -Raw).Trim() -cne 'puwoukgphqxbwalfsseq'){
  throw 'Unexpected subscriber project.'
}
$id=$Business.ToString()
$kind=$Kind.ToLowerInvariant()
if (!$Disconnect -and (!$Endpoint.IsAbsoluteUri -or $Endpoint.Scheme -cne 'https' -or !$Endpoint.IsDefaultPort -or $Endpoint.UserInfo -or $Endpoint.Query -or $Endpoint.Fragment -or $Endpoint.Host -notmatch '^[a-z0-9.-]+\.[a-z]{2,}$' -or $Endpoint.Host.EndsWith('.local'))) {
  throw 'Provide the approved public HTTPS adapter endpoint with no credentials, query or fragment.'
}
$op=if ($Disconnect) {'Disconnect'} else {"Register $($Endpoint.Host)"}
if (!$PSCmdlet.ShouldProcess("$id / $kind",$op)) {return}
$path=Join-Path $private 'client-connectors.dpapi'
$gate=[Threading.Mutex]::new($false,'Local\SeriMechanSubscriberConnectorConfig')
if (!$gate.WaitOne(0)) { $gate.Dispose(); throw 'Another installer is editing the connector registry.' }
try {
  $map=@{}
  if(Test-Path -LiteralPath $path -PathType Leaf) {
    $sealed=(Get-Content -LiteralPath $path -Raw).Trim() | ConvertTo-SecureString
    try { $map=[Net.NetworkCredential]::new('',$sealed).Password | ConvertFrom-Json -AsHashtable -Depth 8 }
    catch { throw 'Cannot read the saved connector registry. No changes written.' }
    finally { $sealed.Dispose() }
  }
  if ($Disconnect) {
    if (!$map.Contains($id) -or !$map[$id].Contains($kind)) {throw 'Connector is not registered.'}
    $map[$id].Remove($kind)
    if (!$map[$id].Count) { $map.Remove($id) }
  } else {
    $secret=Read-Host 'Read-only adapter token' -AsSecureString
    try {
      $token=[Net.NetworkCredential]::new('',$secret).Password
      if ($token -cnotmatch '^[!-~]{16,4096}$') { throw 'Invalid token format.' }
      if (!$map.Contains($id)) { $map[$id]=@{} }
      $map[$id][$kind]=@{endpoint=$Endpoint.AbsoluteUri;token=$token}
    } finally { $secret.Dispose();$token=$null }
  }
  $value=ConvertTo-Json -InputObject $map -Depth 8 -Compress
  if ($value.Length -gt 32000) {throw 'This installation exceeds the Windows connector configuration size.'}
  $protected=ConvertTo-SecureString -String $value -AsPlainText -Force
  try {
    $temp=$path+'.'+[guid]::NewGuid().ToString('N')
    $protected | ConvertFrom-SecureString | Set-Content -LiteralPath $temp -Encoding utf8NoBOM
    [IO.File]::Move($temp,$path,$true)
  } finally { $protected.Dispose() }
  Write-Output 'Registry saved for the next subscriber service start. Test the connector before activation.'
} finally { $gate.ReleaseMutex(); $gate.Dispose(); $map=$null; $value=$null }
