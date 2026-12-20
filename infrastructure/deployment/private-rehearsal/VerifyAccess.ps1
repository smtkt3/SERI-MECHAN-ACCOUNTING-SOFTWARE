#requires -Version 7.2
# No credentials or cookies. Never follow a redirect or print a login URL.
param([switch]$BeforeConnect,[switch]$OwnerOnly)
$ErrorActionPreference = 'Stop'
$team = 'gentle-recipe-d528.cloudflareaccess.com'
$handler = [System.Net.Http.HttpClientHandler]::new()
$handler.AllowAutoRedirect = $false
$handler.UseCookies = $false
$client = [System.Net.Http.HttpClient]::new($handler)
$client.MaxResponseContentBufferSize = 1MB
$client.Timeout = [TimeSpan]::FromSeconds(15)
function Test-EntryResponse([string]$Site,[string]$Path,[string]$Expected) {
  $response = $client.GetAsync("https://$Site$Path").GetAwaiter().GetResult()
  try {
    $status = [int]$response.StatusCode
    $location = $response.Headers.Location
    $redirect = $status -in 302,303,307,308 -and $null -ne $location
    $noStore = $response.Headers.CacheControl.NoStore -eq $true
    $ok = switch ($Expected) {
      'Access' {
        $redirect -and $location.IsAbsoluteUri -and $location.Scheme -eq 'https' -and
          $location.IsDefaultPort -and $location.Host -eq $team -and
          $location.AbsolutePath -eq "/cdn-cgi/access/login/$Site"
      }
      'SignIn' {
        $dest = if ($redirect) { [uri]::new([uri]"https://$Site/", $location) }
        $redirect -and $noStore -and $dest.Scheme -eq 'https' -and $dest.IsDefaultPort -and
          $dest.Host -eq $Site -and $dest.AbsolutePath -eq '/sign-in'
      }
      'MY' { $status -eq 200 -and $noStore -and (Test-PortalForm $response 'MY') }
      'BD' { $status -eq 200 -and $noStore -and (Test-PortalForm $response 'BD') }
      'SignedOut' { $status -eq 401 -and $noStore }
      'Denied' { $status -eq 403 }
      default { $false }
    }
    if (!$ok) {throw "$Site$Path failed the $Expected check (HTTP $status)"}
    Write-Output "$Site$Path $Expected verified (HTTP $status)"
  } finally { $response.Dispose() }
}
function Test-PortalForm($Response,[string]$Country) {
  $body = $Response.Content.ReadAsStringAsync().GetAwaiter().GetResult()
  return $body.Contains("Private test · $Country · Synthetic data only") -and
    $body.Contains('type="password"') -and $body.Contains('/_next/static/')
}
try {
  foreach ($path in '/','/api/control') { Test-EntryResponse 'admin.seritrip.com' $path 'Access' }
  foreach ($country in 'MY','BD') {
    $site = $country.ToLowerInvariant() + '-staging.seritrip.com'
    if ($OwnerOnly) {
      foreach ($path in '/sign-in','/workspace') { Test-EntryResponse $site $path 'Access' }
    } elseif (!$BeforeConnect) {
      Test-EntryResponse $site '/' 'SignIn'
      Test-EntryResponse $site '/sign-in' $country
      Test-EntryResponse $site '/workspace' 'SignIn'
      Test-EntryResponse $site '/api/control' 'Denied'
      if ($country -eq 'MY') { Test-EntryResponse $site '/api/session' 'SignedOut' }
    }
  }
} finally { $client.Dispose() }
Write-Output 'Signed-out checks passed. Verify Google identity, app login and role checks separately.'
