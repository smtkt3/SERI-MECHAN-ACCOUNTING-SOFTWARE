#requires -Version 7.2
# Narrow settings and capacity update for the local subscriber profile. A full image
# built from HEAD requires a separate review of the other pending migrations.
$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$true
$root=(Resolve-Path (Join-Path $PSScriptRoot '../../..')).Path
if ((docker context inspect desktop-linux --format '{{.Endpoints.docker.Host}}') -notlike 'npipe:*') {
  throw 'Use the local Docker Desktop engine.'
}
$base='seri-subscriber-local:ops-callback-20261215'
$image='seri-subscriber-local:settings2-20261216'
if ((docker --context desktop-linux image inspect $base --format '{{.Id}}') -cne 'sha256:3968cd1fade4f3b081d67eb79ab820913e3df8e5cd021f2ae21f68b79411a0fb') {
  throw 'Unexpected subscriber baseline.'
}
$folder=Join-Path ([IO.Path]::GetTempPath()) ('subscriber-build-'+[guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $folder | Out-Null
try {
  $files=@('packages/contracts/dist/subscriptions.js','packages/contracts/dist/company-edition.js',
    'apps/api/dist/modules/platform/application/subscription.service.js',
    'apps/api/dist/modules/platform/infrastructure/subscription.repository.js',
    'apps/api/dist/modules/platform/presentation/subscription.controller.js',
    'apps/api/dist/modules/integrations/infrastructure/bsp.repository.js',
    'apps/api/dist/config/edition-rehearsal.js')
  $steps=@("FROM $base")
  # Build-Relay.ps1 emits a matching Next.js route. Preserve the pinned runtime
  # and refuse to overwrite a shared chunk with different content.
  $relay=(Resolve-Path -LiteralPath (Join-Path $root 'apps/web/.operator-relay-turbo/.next/server')).Path
  $entry='app/api/v1/subscriptions/route.js'
  $trace=Get-Content -Raw -LiteralPath (Join-Path $relay ($entry+'.nft.json')) | ConvertFrom-Json
  $chunks=@($trace.files | Where-Object { $_ -like '../../../../chunks/*.js' } | ForEach-Object { $_.Substring(12) })
  if ($chunks -notcontains 'chunks/[turbopack]_runtime.js') {throw 'Mismatched relay build.'}
  $index=0
  $found=$false
  foreach ($relative in ($chunks+@($entry))) {
    if ($relative -ne $entry -and $relative -notmatch '^chunks/[A-Za-z0-9_.\[\]-]+\.js$') {throw 'Unexpected relay path'}
    $inputPath=Join-Path $relay $relative
    if ((Get-Content -Raw -LiteralPath $inputPath).Contains('/operator-eligibility')) {$found=$true}
    if ($relative -eq 'chunks/[turbopack]_runtime.js') {continue}
    $destination='/app/web/apps/web/.next/server/'+$relative
    $name="relay-$index.js"
    $index++
    Copy-Item -LiteralPath $inputPath -Destination (Join-Path $folder $name)
    if ($relative -ne $entry) {
      $hash=(Get-FileHash -LiteralPath $inputPath).Hash.ToLowerInvariant()
      $steps+="RUN test ! -e '$destination' || echo '$hash  $destination' | sha256sum -c -"
    }
    $steps+="COPY --chown=erp:erp $name $destination"
  }
  if (!$found) {throw 'Missing dedicated team eligibility relay'}
  foreach($source in $files) {
    $name=Split-Path -Leaf $source
    $destination=if($source.StartsWith('packages/')) {
      '/app/api/node_modules/.pnpm/@erp+contracts@file++++repo+packages+contracts/node_modules/@erp/contracts/dist/'+$name
    } else { '/app/'+$source.Substring(5) }
    Copy-Item -LiteralPath (Join-Path $root $source) -Destination (Join-Path $folder $name)
    $steps+="COPY --chown=erp:erp $name $destination"
  }
  $steps | Set-Content -LiteralPath (Join-Path $folder 'Dockerfile') -Encoding utf8NoBOM
  docker --context desktop-linux build --network none --pull=false -t $image $folder
  docker --context desktop-linux run --rm --network none --pull never $image node -e "const r=require('node:module').createRequire('/app/api/dist/main.js');const c=r('@erp/contracts');if(!c.operatorPanelSchema)throw Error('Missing preferences');c.subscriptionRequestSchema.parse({requestId:crypto.randomUUID(),command:{action:'settings',version:0,preferences:c.platformDefaults,reason:'Offline smoke'}});r('reflect-metadata');r('./modules/platform/infrastructure/subscription.repository')"
  docker --context desktop-linux run --rm --network none --pull never $image node -e "const r=require('node:module').createRequire('/app/api/dist/main.js'); const c=r('@erp/contracts');c.subscriptionRequestSchema.parse({requestId:crypto.randomUUID(),command:{action:'capacity',id:crypto.randomUUID(),version:1,seats:10,branches:2,storageMiB:14305,uploadsPaused:true,staffPaused:false,reason:'Local smoke'}});r('reflect-metadata'); r('./modules/platform/presentation/subscription.controller');r('./modules/integrations/infrastructure/bsp.repository');"
} finally {
  $resolved=(Resolve-Path -LiteralPath $folder).Path
  if ($resolved -eq $folder -and !((Get-Item -LiteralPath $resolved).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    Remove-Item -LiteralPath $resolved -Force -Recurse
  }
}
