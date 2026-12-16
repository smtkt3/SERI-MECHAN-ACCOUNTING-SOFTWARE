# Run in a child process with -NoProfile -File. Never reuse an installed data volume or key.
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../../..')).Path
$file = Join-Path $PSScriptRoot 'identity.compose.yaml'
$project = 'seri-edition-identity-' + [Guid]::NewGuid().ToString('N')
$cert = Join-Path ([System.IO.Path]::GetTempPath()) ($project + '.crt')
$endpoint = docker context inspect --format '{{.Endpoints.docker.Host}}'
if ($LASTEXITCODE -ne 0 -or $endpoint -notlike 'npipe://*' -or $env:DOCKER_HOST) {
  throw 'Use a local Docker Desktop context.'
}
if (Get-NetTCPConnection -LocalPort 54897 -State Listen -ErrorAction SilentlyContinue) {
  throw 'The dedicated disposable Auth port is already occupied.'
}
Push-Location $root
$started = $false
try {
  $secrets = node infrastructure/deployment/local-hq/generate-secrets.cjs | ConvertFrom-Json
  if ($LASTEXITCODE -ne 0 -or !$secrets.HQ_PUBLISHABLE) { throw 'Local key generation failed.' }
  foreach ($name in @('HQ_DB_BOOTSTRAP','HQ_MIGRATOR','HQ_RUNTIME','HQ_AUTH_DB','HQ_JWT_SECRET','HQ_JWT_KEYS','HQ_PUBLISHABLE','HQ_SERVICE_KEY')) {
    Set-Item -Path ('Env:' + $name) -Value $secrets.$name
  }
  $env:PLATFORM_PUBLIC_KEY = $secrets.HQ_PUBLISHABLE
  $env:PLATFORM_LOCAL_EDITIONS = '1'
  $started = $true
  docker compose -p $project -f $file up --pull never -d --wait --wait-timeout 90
  if ($LASTEXITCODE -ne 0) { throw 'Disposable identity services failed to start.' }
  for ($i = 0; $i -lt 30; $i++) {
    docker compose -p $project -f $file exec -T gateway test -s /data/caddy/pki/authorities/local/root.crt
    if ($LASTEXITCODE -eq 0) { break }
    Start-Sleep -Seconds 1
  }
  $ca = docker compose -p $project -f $file exec -T gateway cat /data/caddy/pki/authorities/local/root.crt
  if ($LASTEXITCODE -ne 0 -or $ca[0] -ne '-----BEGIN CERTIFICATE-----') { throw 'Failed to obtain the disposable local certificate.' }
  Set-Content -LiteralPath $cert -Value $ca -Encoding ASCII
  $env:NODE_EXTRA_CA_CERTS = $cert
  for ($i = 0; $i -lt 30; $i++) {
    node -e "fetch('https://127.0.0.1:54897/auth/v1/health',{redirect:'error',headers:{apikey:process.env.PLATFORM_PUBLIC_KEY},signal:AbortSignal.timeout(1500)}).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
    if ($LASTEXITCODE -eq 0) { break }
    Start-Sleep -Seconds 1
  }
  if ($LASTEXITCODE -ne 0) { throw 'Supabase Auth did not become ready.' }
  corepack pnpm exec vitest run --config apps/web/super-admin/tests/vitest.identity.config.mts --reporter=verbose
  if ($LASTEXITCODE -ne 0) { throw 'Identity rehearsal failed.' }
} finally {
  if (Test-Path -LiteralPath $cert -PathType Leaf) { Remove-Item -LiteralPath $cert }
  Pop-Location
  if ($started) {
    docker compose -p $project -f $file down --volumes
    if ($LASTEXITCODE -ne 0) { throw "Check cleanup of disposable project $project" }
  }
}
