param([Parameter(Mandatory)][string]$CliPath)
$ErrorActionPreference='Stop'
$private=Join-Path $env:LOCALAPPDATA 'Seri Mechan Accounting\Subscriber CLI'
$target=Join-Path $private 'backup-status.exe'
$sha='14814AFA6FE59081EB9F24709FC077226BF89BC25CF77EE3BCB19565F3EF8899'
if ((Get-FileHash -LiteralPath $CliPath -Algorithm SHA256).Hash -ne $sha) {throw 'The backup reader requires the verified Supabase CLI 2.110.0 for Windows x64.'}
if (!(Test-Path -LiteralPath $target)) {
  [IO.File]::Copy((Resolve-Path -LiteralPath $CliPath).Path,$target,$false)
}
if ((Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash -ne $sha) {throw 'Unexpected backup reader. Review the installed executable before continuing.'}
Write-Output 'Desktop backup status reader verified.'
