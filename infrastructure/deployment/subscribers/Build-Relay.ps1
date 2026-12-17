#requires -Version 7.2
# Build without touching the accounting app's existing output or reading its local environment.
$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$true

Set-Location -LiteralPath (Resolve-Path (Join-Path $PSScriptRoot '../../..'))
corepack pnpm --filter @erp/contracts build
$source=(Resolve-Path -LiteralPath 'apps/web').Path
$staging=Join-Path $source '.operator-relay-turbo'
if(Test-Path -LiteralPath $staging){throw 'A relay staging directory already exists.'}
New-Item -ItemType Directory -Path $staging | Out-Null
foreach($item in @('src','public','package.json','next.config.mjs','tsconfig.json','postcss.config.mjs')){
 Copy-Item -LiteralPath (Join-Path $source $item) -Destination $staging -Recurse
}
$env:NEXT_TELEMETRY_DISABLED='1'
Push-Location $staging
try {
 (Get-Content tsconfig.json -Raw).Replace('../../tsconfig.base.json','../../../tsconfig.base.json') | Set-Content tsconfig.json -Encoding utf8NoBOM
 (Get-Content next.config.mjs -Raw).Replace("  output: 'standalone',","  experimental: { cpus: 3 },").Replace("'../..'","'../../..'") | Set-Content next.config.mjs -Encoding utf8NoBOM
 node ../node_modules/next/dist/bin/next build
 if (!(Test-Path -LiteralPath '.next/BUILD_ID' -PathType Leaf)) {throw 'No web build was produced.'}
}finally{Pop-Location}
