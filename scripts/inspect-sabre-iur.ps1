[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$Folder,
  [ValidateRange(1, 100)][int]$Newest = 20,
  [switch]$ShowCustomerCodes
)

$ErrorActionPreference = 'Stop'
$root = Get-Item -LiteralPath $Folder
if (-not $root.PSIsContainer -or $root.PSProvider.Name -ne 'FileSystem') {
  throw 'Choose the folder where Sabre Print Module writes its interface records.'
}

$maxBytes = 1048576
$allowedExtensions = @('.txt', '.iur')
$files = @(Get-ChildItem -LiteralPath $root.FullName -File |
  Where-Object { $allowedExtensions -contains $_.Extension -and -not ($_.Attributes -band [System.IO.FileAttributes]::ReparsePoint) } |
  Sort-Object LastWriteTimeUtc -Descending | Select-Object -First $Newest)

function Inspect-IurFile([System.IO.FileInfo]$Item) {
  $observedAt = $Item.LastWriteTimeUtc
  $size = $Item.Length
  if ($size -eq 0 -or $size -gt $maxBytes) { return @{ Status = 'Unsupported size' } }

  $stream = $null
  try {
    $sharing = [System.IO.FileShare]::ReadWrite -bor [System.IO.FileShare]::Delete
    $stream = [System.IO.FileStream]::new($Item.FullName, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, $sharing)
    $bytes = [byte[]]::new([int]$size)
    $total = 0
    while ($total -lt $bytes.Length) {
      $read = $stream.Read($bytes, $total, $bytes.Length - $total)
      if (!$read) { break }
      $total += $read
    }
    $Item.Refresh()
    if ($total -ne $size -or $Item.Length -ne $size -or $Item.LastWriteTimeUtc -ne $observedAt) {
      return @{ Status = 'File changed during reading' }
    }
  } catch [System.IO.IOException] {
    return @{ Status = 'Temporarily unavailable' }
  } finally {
    if ($stream) { $stream.Dispose() }
  }

  # The Latin-1 decoder preserves byte offsets in fixed-width Sabre records.
  $content = [System.Text.Encoding]::GetEncoding(28591).GetString($bytes)
  if ($content.Contains([string][char]0)) { return @{ Status = 'Unsupported encoding' } }
  $lines = $content -split '\r\n|\r|\n'
  $headers = @($lines | Where-Object { $_.Length -ge 61 -and $_.Substring(11, 2) -ceq 'M0' })
  $codes = @(
    foreach ($line in $lines) {
      if ($line -cmatch '^[ \t]*AGENTSID[ \t]+([A-Z0-9][A-Z0-9._-]{0,39})(?=[ \t]|$)') { $Matches[1] }
    }
  )
  $distinctCodes = @($codes | Sort-Object -Unique)
  $customerNumbers = @(
    foreach ($header in $headers) {
      $number = $header.Substring(16, 10).Trim()
      if ($number -cmatch '^[A-Z0-9*]{6,10}$' -and $number -notmatch '^0+$') { $number }
    }
  )
  $report = [ordered]@{
    Status = 'Read'
    ControlRecords = $headers.Count
    TicketRecords = @($lines | Where-Object { $_ -cmatch '^M2[0-9]{2}' }).Count
    EmdRecords = @($lines | Where-Object { $_ -cmatch '^MG[0-9]{2}' }).Count
    CustomerNumbers = @($customerNumbers | Sort-Object -Unique).Count
    AgentSidCodes = $distinctCodes.Count
    ConflictingAgentSidCodes = $distinctCodes.Count -gt 1
    SabreTransactionTypes = @($headers | ForEach-Object { $_.Substring(13, 1) } | Where-Object { $_ -cmatch '^[A-Z0-9]$' } | Sort-Object -Unique)
  }
  if ($ShowCustomerCodes) {
    $report.ObservedAgentSidCodes = $distinctCodes
    $report.ObservedCustomerNumbers = @($customerNumbers | Sort-Object -Unique)
  }
  return $report
}

[ordered]@{
  FilesExamined = $files.Count
  Files = @($files | ForEach-Object { Inspect-IurFile $_ })
} | ConvertTo-Json -Depth 5
