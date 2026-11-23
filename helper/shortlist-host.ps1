# Shortlist browser-button helper (Windows).
#
# The browser starts this (through shortlist-host.bat) when the Shortlist button is clicked, passes ONE message
# on standard input, and waits for ONE reply on standard output. This script:
#   1. reads the message (4-byte length, then JSON) and keeps only {"type":"clip","text":"..."} - anything else is refused;
#   2. gives the clip to the running Shortlist app through its local named pipe (no network, this computer only);
#   3. if the app is not running, starts it and keeps trying for about 15 seconds;
#   4. answers the browser {"ok":true,"started":<bool>} or {"ok":false}.
#
# It has no network code, reads no files, writes no files and runs nothing it was not given on its command line.
# The pipe's wire format is described in src/shared/handoff.ts: one line of JSON, then read "ok" or "no".
param(
  [Parameter(Mandatory = $true)][string]$Pipe,
  [Parameter(Mandatory = $true)][string]$Exe,
  [string]$ExeArgs = ''
)
$ErrorActionPreference = 'Stop'
$MaxMessageBytes = 1048576   # the browser never sends more than this to a host
$StartWaitMs = 15000

function Read-Exactly($stream, [int]$count) {
  $buf = New-Object byte[] $count
  $got = 0
  while ($got -lt $count) {
    $n = $stream.Read($buf, $got, $count - $got)
    if ($n -le 0) { throw 'input ended' }
    $got += $n
  }
  return ,$buf
}

function Write-Reply([bool]$ok, [bool]$started) {
  $json = '{"ok":' + $ok.ToString().ToLower() + ',"started":' + $started.ToString().ToLower() + '}'
  $bytes = [Text.Encoding]::UTF8.GetBytes($json)
  $out = [Console]::OpenStandardOutput()
  $len = [BitConverter]::GetBytes([int]$bytes.Length)
  $out.Write($len, 0, 4)
  $out.Write($bytes, 0, $bytes.Length)
  $out.Flush()
}

# Returns 'ok' or 'no' when the app answered, 'down' when nothing is listening yet, 'silent' when it
# was reached but did not answer (the job may have been taken, so it is NOT sent again).
function Send-ToApp([string]$line) {
  $client = New-Object IO.Pipes.NamedPipeClientStream('.', $Pipe, [IO.Pipes.PipeDirection]::InOut)
  try {
    try { $client.Connect(250) } catch { return 'down' }
    $data = [Text.Encoding]::UTF8.GetBytes($line + "`n")
    $client.Write($data, 0, $data.Length)
    $client.Flush()
    $answer = New-Object System.Text.StringBuilder
    $buf = New-Object byte[] 64
    $deadline = [DateTime]::UtcNow.AddSeconds(8)
    while ($true) {
      $left = [int]($deadline - [DateTime]::UtcNow).TotalMilliseconds
      if ($left -le 0) { return 'silent' }
      $task = $client.ReadAsync($buf, 0, $buf.Length)
      if (-not $task.Wait($left)) { return 'silent' }
      $n = $task.Result
      if ($n -le 0) { break }
      [void]$answer.Append([Text.Encoding]::UTF8.GetString($buf, 0, $n))
    }
    $text = $answer.ToString().Trim()
    if ($text -eq 'ok') { return 'ok' }
    if ($text -eq 'no') { return 'no' }
    return 'silent'
  } catch {
    return 'silent'
  } finally {
    $client.Dispose()
  }
}

try {
  $in = [Console]::OpenStandardInput()
  $head = Read-Exactly $in 4
  $len = [BitConverter]::ToInt32($head, 0)
  if ($len -le 0 -or $len -gt $MaxMessageBytes) { throw 'bad length' }
  $body = Read-Exactly $in $len
  $msg = [Text.Encoding]::UTF8.GetString($body) | ConvertFrom-Json
  if ($msg.type -ne 'clip' -or $msg.text -isnot [string]) { throw 'not a clip' }
  # Rebuilt from the two fields we accept, so nothing else the page or browser added is passed on.
  $line = (@{ type = 'clip'; text = [string]$msg.text } | ConvertTo-Json -Compress)
} catch {
  Write-Reply $false $false
  exit 0
}

$started = $false
$result = Send-ToApp $line
if ($result -eq 'down') {
  try {
    # ExeArgs: arguments separated by '|' (a character a Windows path cannot contain), each passed quoted.
    $argList = @()
    foreach ($a in ($ExeArgs -split '[|]')) { if ($a -ne '') { $argList += ('"' + $a + '"') } }
    if ($argList.Count -gt 0) { Start-Process -FilePath $Exe -ArgumentList $argList } else { Start-Process -FilePath $Exe }
    $started = $true
  } catch {
    Write-Reply $false $false
    exit 0
  }
  $deadline = [DateTime]::UtcNow.AddMilliseconds($StartWaitMs)
  while ($result -eq 'down' -and [DateTime]::UtcNow -lt $deadline) {
    Start-Sleep -Milliseconds 100
    $result = Send-ToApp $line
  }
}
Write-Reply ($result -eq 'ok') $started
