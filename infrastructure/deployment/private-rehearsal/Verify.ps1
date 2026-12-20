#requires -Version 7.2
# No live Cloudflare session, tunnel, external service or active account needed.
$ErrorActionPreference = 'Stop'
$homeStage = Join-Path $env:LOCALAPPDATA 'Seri Mechan Accounting\Seritrip Private\e61b04f'
foreach ($country in 'my','bd') {
  pwsh -NoProfile -File "$PSScriptRoot\Staging.ps1" -Country $country -Action Check
  if ($LASTEXITCODE) { throw "Check failed for $country" }
  $project = "seritrip-private-$country"
  $ids = @(docker ps --filter "label=com.docker.compose.project=$project" --format '{{.ID}}')
  if ($LASTEXITCODE -or $ids.Count -ne $(if ($country -eq 'my') {6} else {5})) {throw "Unexpected $country service count"}
  foreach ($id in $ids) {
    $binding = docker inspect $id --format '{{json .HostConfig.PortBindings}}'
    if ($LASTEXITCODE -or $binding -notin '{}','null') {throw 'Unexpected port publishing'}
  }
}
$env:COMPOSE_PROFILES = $null
docker compose --env-file "$homeStage\my\empty.env" -f "$PSScriptRoot\edge.yaml" run --rm --no-deps -T -e PRIVATE_INTEGRATION=1 -v "$PSScriptRoot/test-gateway.mjs:/app/test-gateway.mjs:ro" gate node /app/test-gateway.mjs
if ($LASTEXITCODE) {throw 'Private gateway checks failed'}
