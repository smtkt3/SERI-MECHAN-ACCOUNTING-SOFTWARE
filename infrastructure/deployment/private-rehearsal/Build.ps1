#requires -Version 7.2
# Build a clean Git archive, never the working tree or the installed environment.
param([ValidatePattern('^[0-9a-f]{40}$')][string] $Revision='e61b04f4d78c3b0db89e2c61beb86354564c5d45')
$ErrorActionPreference = 'Stop'
$release = $Revision
$tag = if ($release -eq 'e61b04f4d78c3b0db89e2c61beb86354564c5d45') {'e61b04f'} else {$release}
$homeStage = Join-Path $env:LOCALAPPDATA ('Seri Mechan Accounting\Seritrip Private\' + $tag)
$snapshot = Join-Path $homeStage 'source'
Set-Location (Resolve-Path (Join-Path $PSScriptRoot '../../..'))
if ((git rev-parse "$release^{commit}") -ne $release) { throw 'Missing approved revision' }
if (!(Test-Path -LiteralPath $snapshot)) {
  New-Item -ItemType Directory -Force -Path $homeStage | Out-Null
  $archive = Join-Path $homeStage 'source.tar'
  git archive --format=tar -o $archive $release
  if ($LASTEXITCODE) { throw 'Could not archive the pinned release' }
  New-Item -ItemType Directory -Path $snapshot | Out-Null
  tar -xf $archive -C $snapshot
  if ($LASTEXITCODE) { throw 'Could not unpack the pinned release' }
}
if (!(Test-Path "$snapshot\infrastructure\docker\api.Dockerfile") -or
    (Test-Path "$snapshot\.env") -or (Test-Path "$snapshot\.git")) { throw 'Invalid clean source archive' }
docker build -f "$snapshot\infrastructure\docker\api.Dockerfile" -t "seritrip-private-api:$tag" $snapshot
if ($LASTEXITCODE) { throw 'Rehearsal API build failed' }
foreach ($portal in 'web','bangladesh','super-admin') {
  $image = 'seritrip-private-' + $portal + ':' + $tag + '-marked'
  docker build -f "$PSScriptRoot\Portals.Dockerfile" --build-context "staging=$PSScriptRoot" --build-arg "PORTAL=$portal" -t $image $snapshot
  if ($LASTEXITCODE) { throw "Rehearsal build failed for $portal" }
}
