#requires -Version 7.4
# Local rehearsal only. Never accept arbitrary targets or export cleartext dumps.
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
if (!$IsWindows -or $env:DOCKER_HOST -or $env:DOCKER_CONTEXT) { throw 'Use local Windows Docker Desktop' }
$context = 'desktop-linux'
$endpoint = docker context inspect $context --format '{{.Endpoints.docker.Host}}'
if ($LASTEXITCODE -or $endpoint -cne 'npipe:////./pipe/dockerDesktopLinuxEngine') { throw 'Local engine required' }
$runId = [guid]::NewGuid().ToString('N')
$directory = Join-Path $env:LOCALAPPDATA "Seri Mechan Accounting/Recovery/$runId"
$null = New-Item -ItemType Directory -Path $directory
$protection = [Security.Cryptography.DataProtectionScope]::CurrentUser
# Arm child manifest of the same pinned Postgres 17.12 index used on the PC.
$index = 'postgres:17.12-alpine@sha256:f9cf3e1f0066f0eb0c48707d864f0ac5941e9ff454a072077d97a4d278d07d73'
$arm = 'postgres@sha256:e5f8ac607c7d44a0da3a42712a3e978b75fb1757e9f3e1488cd0cca4dbec76e9'
. "$PSScriptRoot/RecoverySupport.ps1"
foreach ($country in 'my','bd') {
  $project = "seritrip-private-$country"
  $source = "$project-database-1"
  $erp = if ($country -eq 'my') { 'seri_subscriptions' } else { 'seri_bd_development' }
  $check = docker --context $context inspect $source --format '{{index .Config.Labels "com.docker.compose.project"}} {{.Config.Image}} {{.State.Health.Status}}'
  if ($LASTEXITCODE -or $check -cne "$project $index healthy") { throw 'Unexpected staging database' }
  $witness = @{}
  foreach ($db in $erp,'seri_identity') {
    $witness[$db] = @(Get-RehearsalWitness $source $db)
    $dump = Invoke-RehearsalStream @($source,'sh','-ec','export PGPASSWORD="$POSTGRES_PASSWORD" PGOPTIONS="-c default_transaction_read_only=on"; exec pg_dump -U postgres -w -Fc --lock-wait-timeout=5s -d "$1"','sh',$db)
    try {
      if ($dump.Length -lt 6 -or [Text.Encoding]::ASCII.GetString($dump,0,5) -cne 'PGDMP') { throw 'Expected a custom PostgreSQL archive' }
      $entropy = [Text.Encoding]::UTF8.GetBytes("$runId/$country/$db")
      $sealed = [Security.Cryptography.ProtectedData]::Protect($dump,$entropy,$protection)
      [IO.File]::WriteAllBytes((Join-Path $directory "$country-$db.dpapi"),$sealed)
    } finally { [Array]::Clear($dump,0,$dump.Length) }
    Write-Output "$country $db Windows-encrypted local snapshot saved"
  }
  Invoke-EmptyRestore $country $runId $arm 'linux/arm64' {
    param($id)
    foreach ($db in $erp,'seri_identity') {
      $entropy = [Text.Encoding]::UTF8.GetBytes("$runId/$country/$db")
      $sealed = [IO.File]::ReadAllBytes((Join-Path $directory "$country-$db.dpapi"))
      $dump = [Security.Cryptography.ProtectedData]::Unprotect($sealed,$entropy,$protection)
      try {
        $null = Invoke-RehearsalStream @('-i',$id,'pg_restore','--exit-on-error','-C','-w','-U','postgres','-d','postgres') $dump
      } finally { [Array]::Clear($dump,0,$dump.Length) }
      $restored = @(Get-RehearsalWitness $id $db)
      if (($restored -join "`n") -cne ($witness[$db] -join "`n")) {
        $differences = @(Compare-Object -ReferenceObject $witness[$db] -DifferenceObject $restored -CaseSensitive)
        $summary = @($differences | ForEach-Object {
          $fields = $_.InputObject.Split('|')
          if ($fields.Count -eq 3) { "Rows $($fields[0])" } else { "Policy $($fields[0]).$($fields[1])" }
        } | Sort-Object -Unique | Select-Object -First 6)
        throw "Restore mismatch for $country $db ($summary). Check source activity and ownership."
      }
      Write-Output "$country $db Arm restore matched $($restored.Count/2) tables including rows, owners, grants and RLS flags"
    }
  }
}
Write-Output "Completed local rehearsal $runId. Never transfer Windows DPAPI files to a cloud host."
