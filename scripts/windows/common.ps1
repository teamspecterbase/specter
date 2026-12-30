# Shared helpers for the specter command and Setup.bat / Start.bat / Stop.bat.

$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$Workstation = Join-Path $Root 'workstation'
$Motion = Join-Path $Root 'motion'
$RootEnv = Join-Path $Root '.env'
$WsEnv = Join-Path $Workstation '.env'
$Runtime = Join-Path $Root '.runtime'

function Say([string]$text, [string]$color = 'Gray') { Write-Host $text -ForegroundColor $color }
function Step([string]$text) { Write-Host ''; Write-Host "== $text" -ForegroundColor Cyan }
function Ok([string]$text) { Write-Host "   ok  $text" -ForegroundColor Green }
function Warn([string]$text) { Write-Host "   !   $text" -ForegroundColor Yellow }
function Fail([string]$text) { Write-Host "   x   $text" -ForegroundColor Red }

function Has([string]$cmd) { [bool](Get-Command $cmd -ErrorAction SilentlyContinue) }

# Make tools installed during this run visible without reopening the window.
function Refresh-Path {
  $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
  $user = [Environment]::GetEnvironmentVariable('Path', 'User')
  $extra = @("$env:USERPROFILE\.local\bin", "$env:USERPROFILE\.cargo\bin", "$env:ProgramFiles\nodejs")
  $env:Path = (@($machine, $user) + $extra | Where-Object { $_ }) -join ';'
}

function Read-DotEnv([string]$path) {
  $values = @{}
  if (Test-Path $path) {
    foreach ($line in Get-Content -LiteralPath $path -Encoding UTF8) {
      $t = $line.Trim()
      if ($t -eq '' -or $t.StartsWith('#')) { continue }
      $i = $t.IndexOf('=')
      if ($i -lt 1) { continue }
      $k = $t.Substring(0, $i).Trim()
      $v = $t.Substring($i + 1).Trim().Trim('"').Trim("'")
      $values[$k] = $v
    }
  }
  return $values
}

# Set or add KEY=VALUE lines, keeping every other line (and comment) as it was.
function Set-DotEnv([string]$path, [hashtable]$pairs, [string]$header = '') {
  $lines = New-Object System.Collections.Generic.List[string]
  if (Test-Path $path) { foreach ($l in Get-Content -LiteralPath $path -Encoding UTF8) { $lines.Add($l) } }
  elseif ($header) { $lines.Add($header) }
  foreach ($key in $pairs.Keys) {
    $found = $false
    for ($i = 0; $i -lt $lines.Count; $i++) {
      if ($lines[$i] -match "^\s*#?\s*$([regex]::Escape($key))\s*=") { $lines[$i] = "$key=$($pairs[$key])"; $found = $true; break }
    }
    if (-not $found) { $lines.Add("$key=$($pairs[$key])") }
  }
  [IO.File]::WriteAllLines($path, $lines, (New-Object System.Text.UTF8Encoding($false)))
}

function New-Token([int]$bytes = 24) {
  $b = New-Object byte[] $bytes
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
  return ([Convert]::ToBase64String($b)).Replace('+', '-').Replace('/', '_').TrimEnd('=')
}

function Node-Major {
  if (-not (Has 'node')) { return 0 }
  try { return [int]((node -v).TrimStart('v').Split('.')[0]) } catch { return 0 }
}

function Find-OpenSSL {
  if (Has 'openssl') { return 'openssl' }
  foreach ($p in @("$env:ProgramFiles\Git\usr\bin\openssl.exe", "${env:ProgramFiles(x86)}\Git\usr\bin\openssl.exe", "$env:LOCALAPPDATA\Programs\Git\usr\bin\openssl.exe")) {
    if ($p -and (Test-Path $p)) { return $p }
  }
  return $null
}

function Wait-Port([int]$port, [int]$seconds = 30) {
  $deadline = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $deadline) {
    try {
      $c = New-Object Net.Sockets.TcpClient
      $c.Connect('127.0.0.1', $port); $c.Close(); return $true
    } catch { Start-Sleep -Milliseconds 400 }
  }
  return $false
}

# Run a program for its output only. Windows PowerShell turns anything a program
# prints to stderr into a fatal error under 'Stop', so that is relaxed here.
function Get-Output([scriptblock]$command) {
  $ErrorActionPreference = 'Continue'
  try { return @(& $command 2>$null | ForEach-Object { "$_" }) } catch { return @() }
}

# ── What is running ──────────────────────────────────────────────────────────
# One line per program: name, process id, start time. The start time tells our
# process from an unrelated one that got the same id after a restart of the PC.
$PidFile = Join-Path $Runtime 'pids.txt'

function Get-StartTicks($process) {
  try { return "$($process.StartTime.ToUniversalTime().Ticks)" } catch { return '' }
}

# Within two seconds: not every system reports the time to the tick.
function Test-SameStart([string]$a, [string]$b) {
  return ($a -and $b -and [Math]::Abs([long]$a - [long]$b) -lt 20000000)
}

function Get-Running {
  if (-not (Test-Path $PidFile)) { return }
  foreach ($line in Get-Content -LiteralPath $PidFile) {
    $parts = @("$line".Trim() -split '\s+')
    if ($parts.Count -eq 1 -and $parts[0] -match '^\d+$') {
      # Written by an older version, which kept only the id.
      $p = Get-Process -Id ([int]$parts[0]) -ErrorAction SilentlyContinue
      if ($p -and $p.ProcessName -in 'uv', 'node' -and $p.StartTime -le (Get-Item -LiteralPath $PidFile).LastWriteTime) {
        [pscustomobject]@{ Name = $(if ($p.ProcessName -eq 'node') { 'workstation' } else { 'entity' }); Id = $p.Id; Since = $p.StartTime }
      }
      continue
    }
    if ($parts.Count -lt 3) { continue }
    $p = Get-Process -Id ([int]$parts[1]) -ErrorAction SilentlyContinue
    if ($p -and (Test-SameStart (Get-StartTicks $p) $parts[2])) { [pscustomobject]@{ Name = $parts[0]; Id = $p.Id; Since = $p.StartTime } }
  }
}

function Get-DesktopUrl {
  $port = (Read-DotEnv $WsEnv)['WORKSTATION_PORT']
  if (-not $port) { $port = '3000' }
  return "http://localhost:$port/"
}

# Opens the app in the default browser. BROWSER=none turns that off.
function Open-App([string]$url) { if ($env:BROWSER -ne 'none') { Start-Process $url } }

# ── The specter command on PATH ──────────────────────────────────────────────
$Bin = Join-Path $Root 'bin'

# The PATH text with our folder added or taken out, everything else as it was.
function Edit-PathText([string]$path, [string]$folder, [bool]$on) {
  $kept = @($path -split ';' | Where-Object { $_ -and $_.TrimEnd('\') -ne $folder.TrimEnd('\') })
  if ($on) { $kept += $folder }
  return ($kept -join ';')
}

# Changes the PATH of this Windows user (no administrator needed). Returns whether it changed.
function Set-OnPath([bool]$on) {
  # Straight from the registry: the usual call would expand entries like %USERPROFILE%.
  $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
  try {
    $before = [string]$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
    $listed = @($before -split ';' | Where-Object { $_.TrimEnd('\') -eq $Bin.TrimEnd('\') }).Count -gt 0
    if ($listed -eq $on) { return $false }
    $key.SetValue('Path', (Edit-PathText $before $Bin $on), [Microsoft.Win32.RegistryValueKind]::ExpandString)
  } finally { $key.Close() }
  # Clearing a variable that does not exist changes nothing, but tells Windows to reread them all.
  [Environment]::SetEnvironmentVariable('SPECTER_PATH_CHANGED', $null, 'User')
  return $true
}
