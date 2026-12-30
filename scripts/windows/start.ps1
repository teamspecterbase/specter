# Starts the entity and the workstation (which runs the body motion), then opens
# the desktop app in your browser. Close this window (or run Stop.bat) to stop.
#
#   Start.bat               everything
#   Start.bat -NoEntity     scene and body only (no brain)
#   Start.bat -NoBrowser    do not open the browser
#
# The specter command uses -Background: start everything, then hand the prompt back.

param([switch]$NoEntity, [switch]$NoBrowser, [switch]$Background)
. (Join-Path $PSScriptRoot 'common.ps1')
Set-Location $Root
Refresh-Path

if (-not (Test-Path (Join-Path $Workstation 'packages\surface-webxr\dist\index.html'))) {
  Fail 'The workstation is not built yet. Run Setup.bat (or: specter setup) first.'
  if (-not $Background) { Read-Host 'Press Enter to close' }
  exit 1
}

New-Item -ItemType Directory -Force -Path $Runtime | Out-Null
$logs = Join-Path $Runtime 'logs'
New-Item -ItemType Directory -Force -Path $logs | Out-Null
if (Test-Path $PidFile) { & (Join-Path $PSScriptRoot 'stop.ps1') -Quiet }

$rootEnv = Read-DotEnv $RootEnv
$wsEnv = Read-DotEnv $WsEnv
$entity = if ($rootEnv['SPECTER_ENTITY']) { $rootEnv['SPECTER_ENTITY'] } else { 'rook' }
$pids = New-Object System.Collections.Generic.List[string]

# Windows PowerShell joins -ArgumentList items with spaces and no quoting, so quote them here.
function Quote-Arg([string]$a) {
  if ($a -eq '') { return '""' }
  if ($a -notmatch '[\s"]') { return $a }
  return '"' + ($a -replace '(\\*)"', '$1$1\"' -replace '(\\+)$', '$1$1') + '"'
}

function Start-Logged([string]$name, [string]$file, [string[]]$arguments, [string]$dir) {
  $out = Join-Path $logs "$name.log"
  $err = Join-Path $logs "$name.err.log"
  $argLine = ($arguments | ForEach-Object { Quote-Arg $_ }) -join ' '
  # Through cmd, which writes the logs. Letting Start-Process do that would also hand
  # our own output to these programs, and whoever ran us would wait for them to end.
  $line = '/d /s /c "{0} {1} > "{2}" 2> "{3}""' -f (Quote-Arg $file), $argLine, $out, $err
  $p = Start-Process -FilePath $env:ComSpec -ArgumentList $line -WorkingDirectory $dir -WindowStyle Hidden -PassThru
  $pids.Add("$name $($p.Id) $(Get-StartTicks $p)")
  Set-Content -Path $PidFile -Value $pids
  return $p
}

Say ''
Say 'Starting the workstation' 'White'

# ── Shared settings ──────────────────────────────────────────────────────────
# The entity starts on the brain last chosen in Settings, so a local model is not
# loaded only to be switched away from.
$env:SPECTER_BRAIN_FILE = Join-Path $Workstation '.runtime\brain.json'
if ($rootEnv['OLLAMA_HOST'] -and -not $env:OLLAMA_HOST) { $env:OLLAMA_HOST = $rootEnv['OLLAMA_HOST'] }

# ── Entity ───────────────────────────────────────────────────────────────────
if (-not $NoEntity) {
  if ($rootEnv['SPECTER_BRIDGE_TOKEN']) {
    Start-Logged 'entity' 'uv' @('run', 'specter', 'run', $entity) $Root | Out-Null
    Ok "Entity: $entity (logs in .runtime\logs\entity.log)"
  } else {
    Warn 'Entity not paired yet: run Setup.bat (or: specter setup). Starting the scene without a brain.'
  }
}

# ── Workstation ──────────────────────────────────────────────────────────────
$port = if ($wsEnv['WORKSTATION_PORT']) { $wsEnv['WORKSTATION_PORT'] } else { '3000' }
$gateway = Start-Logged 'workstation' 'node' @('packages\cli\dist\index.js', 'dev', 'shells\rook') $Workstation
$answers = Wait-Port ([int]$port) 40
Start-Sleep -Milliseconds 600
# Something answering is not enough: it could be another program on the same port.
if (-not $answers -or $gateway.HasExited) {
  Fail "The workstation did not start. See .runtime\logs\workstation.err.log"
  Get-Content (Join-Path $logs 'workstation.err.log') -Tail 20 -ErrorAction SilentlyContinue | Out-Host
  if (-not $Background) { Read-Host 'Press Enter to close' }
  & (Join-Path $PSScriptRoot 'stop.ps1') -Quiet
  exit 1
}
$logText = (Get-Content (Join-Path $logs 'workstation.log') -Raw -ErrorAction SilentlyContinue) -replace "$([char]27)\[[0-9;]*m", ''
$hsMatch = [regex]::Match([string]$logText, 'Headset:\s*(\S+)')
$desktopUrl = "http://localhost:$port/"
Ok "Desktop: $desktopUrl"
Ok 'Brain, local model and body motion: switch them in Settings (the cog, bottom left)'
if ($hsMatch.Success) {
  $hsUrl = $hsMatch.Groups[1].Value
  Ok "Headset: $hsUrl"
  Say '         On a Quest: open that address in Meta Quest Browser, accept the certificate warning,' 'DarkGray'
  Say '         and enter the code that comes up in the app here. Then pick VR or Passthrough.' 'DarkGray'
  Say '         The PC and headset must share a network.' 'DarkGray'
}
if (-not $NoBrowser) { Open-App $desktopUrl }

if ($Background) {
  Say ''
  Say 'Running in the background. Stop it with: specter stop' 'Green'
  exit 0
}

Say ''
Say 'Running. Leave this window open; close it or press Ctrl+C to stop everything.' 'Green'
Say 'Logs: .runtime\logs' 'DarkGray'
try {
  while (-not $gateway.HasExited) { Start-Sleep -Seconds 1 }
  Warn 'The workstation stopped. See .runtime\logs\workstation.err.log'
} finally {
  # Unless a newer launch has taken over since (specter restart in another window).
  $now = if (Test-Path $PidFile) { @(Get-Content -LiteralPath $PidFile) -join ' ' } else { '' }
  if ($now -eq ($pids -join ' ')) { & (Join-Path $PSScriptRoot 'stop.ps1') -Quiet }
}
