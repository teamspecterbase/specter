# One-time setup: installs dependencies, builds the workstation, configures the
# entity's brain and pairs the entity with the workstation. Safe to run again.
#
#   Setup.bat                 normal setup
#   Setup.bat -Reconfigure    choose the brain (provider, key, model) again
#   Setup.bat -SkipEntity     build only; set up the entity later
#   Setup.bat -NoPath         do not add the specter command to PATH
#   (-Quiet leaves out the last words, for specter update and specter rebuild)

param([switch]$Reconfigure, [switch]$SkipEntity, [switch]$NoPath, [switch]$Quiet)
. (Join-Path $PSScriptRoot 'common.ps1')
Set-Location $Root

# A first install follows the releases; a copy that was here before keeps following main.
if (-not (Test-Path $RootEnv) -and -not (Test-Path (Join-Path $Runtime 'channel.txt'))) {
  New-Item -ItemType Directory -Force -Path $Runtime | Out-Null
  Set-Content -LiteralPath (Join-Path $Runtime 'channel.txt') -Value 'stable'
}

Say ''
Say 'Workstation setup' 'White'
Say "Repository: $Root" 'DarkGray'

# Windows cannot replace files that are in use.
if (@(Get-Running).Count) { Say 'Stopping the running copy first.' 'DarkGray'; & (Join-Path $PSScriptRoot 'stop.ps1') -Quiet }

# ── 1. Tools ─────────────────────────────────────────────────────────────────
Step 'Checking tools'
Refresh-Path
$missing = $false

if (Has 'git') { Ok 'Git' } else { Warn 'Git not found. Install it from https://git-scm.com/download/win (it also provides OpenSSL for headset HTTPS).' }

$node = Node-Major
if ($node -ge 22) { Ok "Node.js $(node -v)" }
else {
  if (Has 'winget') {
    Warn "Node.js 22 or newer is needed (found: $(if ($node) { "v$node" } else { 'none' })). Installing with winget..."
    winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements | Out-Host
    Refresh-Path
    $node = Node-Major
  }
  if ($node -ge 22) { Ok "Node.js $(node -v)" } else { Fail 'Install Node.js 22 LTS from https://nodejs.org, then run Setup.bat again.'; $missing = $true }
}

if (Has 'uv') { Ok "uv $((uv --version) -replace '^uv\s+','')" }
else {
  Warn 'uv (Python manager) not found. Installing...'
  try {
    powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://astral.sh/uv/install.ps1 | iex" | Out-Host
    Refresh-Path
  } catch { }
  if (Has 'uv') { Ok 'uv installed' } else { Fail 'Install uv from https://docs.astral.sh/uv/ then run Setup.bat again.'; $missing = $true }
}

$openssl = Find-OpenSSL
if ($openssl) { Ok 'OpenSSL (for the headset HTTPS address)' } else { Warn 'OpenSSL not found: the desktop works, but headsets need it. Installing Git for Windows provides it.' }

if ($missing) { Fail 'Setup stopped: install the missing tools above.'; exit 1 }

# ── 2. Entity runtime (Python) ───────────────────────────────────────────────
Step 'Installing the entity runtime (Python, via uv)'
uv sync
if ($LASTEXITCODE -ne 0) { Fail 'uv sync failed (see above).'; exit 1 }
Ok 'Entity runtime ready'

Step 'Installing the motion service'
uv sync --project $Motion
if ($LASTEXITCODE -ne 0) { Fail 'Motion service install failed (see above).'; exit 1 }
Ok 'Motion service ready'

# ── 3. Workstation (Node) ────────────────────────────────────────────────────
Step 'Building the workstation'
Push-Location $Workstation
try {
  npm install --no-audit --no-fund
  if ($LASTEXITCODE -ne 0) { throw 'npm install failed' }
  # From the source every time: the build tool would otherwise hand back an earlier result.
  $env:TURBO_FORCE = 'true'
  npm run build
  if ($LASTEXITCODE -ne 0) { throw 'npm run build failed' }
} catch { Pop-Location; Fail "$_"; exit 1 }
Pop-Location
Ok 'Workstation built'

# ── 4. Brain + entity ────────────────────────────────────────────────────────
$envValues = Read-DotEnv $RootEnv
$hasBrain = $envValues.ContainsKey('SPECTER_INFERENCE_PROVIDER') -or $envValues.ContainsKey('SPECTER_DEPLOYMENT_MODE')
if (-not $SkipEntity) {
  if ($Reconfigure) {
    Step 'Choose the brain'
    Say '   "hosted" (recommended) uses an API key, such as Claude or OpenAI, and leaves the GPU to the body.' 'DarkGray'
    Say '   "local" uses Ollama on this PC and shares the GPU with the body. Your key is written to .env in this folder, which git ignores.' 'DarkGray'
    uv run specter setup
    if ($LASTEXITCODE -ne 0) { Warn 'The brain setup did not finish. Run Setup.bat -Reconfigure to try again.' }
  } elseif ($hasBrain) { Ok 'Brain already chosen (change it in Settings)' }
  else { Ok 'You choose the model, and add its key, in the app the first time it opens.' }
}

# ── 5. Pair the entity with the workstation ──────────────────────────────────
Step 'Pairing the entity with the workstation'
$envValues = Read-DotEnv $RootEnv
$token = $envValues['SPECTER_BRIDGE_TOKEN']
if (-not $token) { $token = New-Token }
$port = if ($envValues['SPECTER_BRIDGE_PORT']) { $envValues['SPECTER_BRIDGE_PORT'] } else { '7878' }
$entity = if ($envValues['SPECTER_ENTITY']) { $envValues['SPECTER_ENTITY'] } else { 'rook' }
Set-DotEnv $RootEnv @{
  'SPECTER_BRIDGE_HOST' = '127.0.0.1'
  'SPECTER_BRIDGE_PORT' = $port
  'SPECTER_BRIDGE_TOKEN' = $token
  'SPECTER_ENTITY' = $entity
} '# Local settings. Never commit this file.'
Set-DotEnv $WsEnv @{
  'WORKSTATION_ENTITY_BRIDGE_URL' = "ws://127.0.0.1:$port/"
  'WORKSTATION_ENTITY_BRIDGE_TOKEN' = $token
  'WORKSTATION_MOTION_ENGINE' = 'auto'
} '# Workstation settings. Never commit this file.'
Ok "Entity '$entity' paired on port $port"

# ── 6. Body motion ───────────────────────────────────────────────────────────
Step 'Body motion'
Ok 'ARDY loads by itself when it is installed in WSL and the brain is an API; otherwise the built-in motion runs.'
Say '   Turn it on or off in Settings. To install ARDY: specter ardy' 'DarkGray'

# ── 7. The specter command ───────────────────────────────────────────────────
if (-not $NoPath) {
  Step 'The specter command'
  try {
    if (Set-OnPath $true) { Ok 'Added to PATH. Open a new terminal, then type: specter' } else { Ok 'Already on PATH' }
  } catch { Warn "Could not add it to PATH ($($_.Exception.Message)). Start.bat works without it." }
}

if (-not $Quiet) {
  Say ''
  Say 'Setup complete. Launch with: specter   (or Start.bat)' 'Green'
  Say ''
}
exit 0
