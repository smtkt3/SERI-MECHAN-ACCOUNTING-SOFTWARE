[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$Settings,
  [Parameter(Mandatory)][string]$CredentialFile
)
$ErrorActionPreference = 'Stop'
$config = Get-Content -LiteralPath $Settings -Raw | ConvertFrom-Json
$credential = Import-Clixml -LiteralPath $CredentialFile
if ($credential -isnot [System.Management.Automation.PSCredential]) { throw 'Expected a saved ERP relay credential.' }
foreach ($key in @('folder','state','apiOrigin','authOrigin','publishableKey','tenantId','companyId')) {
  if (-not $config.$key) { throw "Missing setting $key" }
}
$env:SABRE_IUR_FOLDER = $config.folder
$env:SABRE_IUR_STATE = $config.state
$env:SABRE_IUR_FROM = $config.from
$env:SABRE_IUR_RELAY = @{
  apiOrigin=$config.apiOrigin; authOrigin=$config.authOrigin; publishableKey=$config.publishableKey
  tenantId=$config.tenantId; companyId=$config.companyId
  email=$credential.UserName; password=$credential.GetNetworkCredential().Password
} | ConvertTo-Json -Compress
try {
  & node (Join-Path $PSScriptRoot 'watch.mjs')
  exit $LASTEXITCODE
} finally {
  Remove-Item Env:SABRE_IUR_RELAY -ErrorAction SilentlyContinue
}
