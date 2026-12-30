# The specter command. Setup puts bin\ on PATH, so this works from any folder.
# There is no param() block on purpose: whatever is not ours goes to the agent CLI untouched.
. (Join-Path $PSScriptRoot 'common.ps1')
Refresh-Path

$command = if ($args.Count) { "$($args[0])".ToLower() } else { 'start' }
$rest = @($args | Select-Object -Skip 1)

function Show-Help {
  Say ''
  Say 'specter' 'White'
  Say ''
  foreach ($row in @(
      @('specter', 'launch, and open the app (or just open it, if it is running)'),
      @('specter stop', 'stop everything'),
      @('specter restart', 'stop, then launch again'),
      @('specter status', 'what is running, and which version'),
      @('specter logs', 'follow the logs (add entity or workstation for one of them)'),
      @('specter update', 'get the newest version and rebuild'),
      @('specter rollback', 'go back to the version before the last update (or name one: rollback v0.2.0)'),
      @('specter channel', 'which updates you get: stable (releases) or main (every change)'),
      @('specter rebuild', 'build again from the code in this folder, without downloading'),
      @('specter live', 'let Claude, Codex or a script edit the open app'),
      @('specter ardy', 'install the ARDY body motion (NVIDIA GPU with 16 GB or more)'),
      @('specter report', 'collect logs and system details for a bug report, without your keys'),
      @('specter setup', 'install or repair'),
      @('specter brain', 'choose the brain again: provider, key, model'),
      @('specter path off', 'take this command off PATH (path on puts it back)'),
      @('specter version', 'the version you have')
    )) {
    Write-Host ('  {0,-18}' -f $row[0]) -ForegroundColor Cyan -NoNewline
    Write-Host " $($row[1])"
  }
  Say ''
  Say '  Agents have commands of their own, such as: specter talk rook' 'DarkGray'
  Say '  See them all with: specter agent --help' 'DarkGray'
  Say ''
}

function Get-Version {
  $number = ([regex]::Match((Get-Content -LiteralPath (Join-Path $Root 'specter\__version__.py') -Raw), '=\s*"([^"]+)"')).Groups[1].Value
  $commit = @(Get-Output { git -C $Root log -1 '--format=%h, %cd' --date=short })[0]
  $tag = @(Get-Output { git -C $Root tag --points-at HEAD --list 'v[0-9]*' })[0]
  if ($tag) { return "$($tag.TrimStart('v')) ($commit)" }
  if ($commit) { return "$number ($commit)" }
  return $number
}

function Invoke-Agent([object[]]$arguments) {
  Set-Location $Root
  $ErrorActionPreference = 'Continue'
  uv run specter @arguments
  exit $LASTEXITCODE
}

function Invoke-Start {
  if (@(Get-Running | Where-Object { $_.Name -eq 'workstation' }).Count) {
    $url = Get-DesktopUrl
    Ok "Already running: $url"
    Open-App $url
    return
  }
  & (Join-Path $PSScriptRoot 'start.ps1') -Background
  if ($LASTEXITCODE) { exit $LASTEXITCODE }
}

# The app's tab is probably still open, and connects again by itself.
function Invoke-StartAgain {
  & (Join-Path $PSScriptRoot 'start.ps1') -Background -NoBrowser
  if ($LASTEXITCODE) { exit $LASTEXITCODE }
}

function Show-Status {
  Say ''
  $running = @(Get-Running)
  foreach ($name in 'workstation', 'entity') {
    $p = $running | Where-Object { $_.Name -eq $name } | Select-Object -First 1
    if (-not $p) { Say ('   --  {0,-12} not running' -f $name) 'DarkGray'; continue }
    $up = (Get-Date) - $p.Since
    $for = if ($up.TotalHours -ge 1) { '{0} h {1} min' -f [math]::Floor($up.TotalHours), $up.Minutes } else { '{0} min' -f [math]::Floor($up.TotalMinutes) }
    Ok ('{0,-12} running for {1}' -f $name, $for)
  }
  if (@($running | Where-Object { $_.Name -eq 'workstation' }).Count) { Say "       $(Get-DesktopUrl)" 'Cyan' }
  Say ''
  Say "   Version $(Get-Version)" 'DarkGray'
  Say "   Folder  $Root" 'DarkGray'
  Say ''
}

# Follows the log files at once, each line marked with where it came from.
function Show-Logs([string]$only) {
  $dir = Join-Path $Runtime 'logs'
  $files = @(foreach ($name in 'entity', 'workstation') {
      if ($only -and $only -ne $name) { continue }
      foreach ($end in '.log', '.err.log') { [pscustomobject]@{ Name = $name; Path = (Join-Path $dir "$name$end"); At = -1L; Rest = '' } }
    })
  if (-not @($files | Where-Object { Test-Path $_.Path }).Count) { Say 'No logs yet. They appear after the first launch.'; return }
  Say 'Following the logs. Ctrl+C to leave; Specter keeps running.' 'DarkGray'
  while ($true) {
    foreach ($f in $files) {
      if (-not (Test-Path $f.Path)) { continue }
      $stream = New-Object IO.FileStream($f.Path, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]'ReadWrite, Delete')
      try {
        $first = $f.At -lt 0
        if ($first) { $f.At = [Math]::Max(0L, $stream.Length - 4000) }
        if ($stream.Length -lt $f.At) { $f.At = 0L; $f.Rest = '' } # started again
        if ($stream.Length -eq $f.At) { continue }
        [void]$stream.Seek($f.At, [IO.SeekOrigin]::Begin)
        $bytes = New-Object byte[] ([int][Math]::Min(1048576L, $stream.Length - $f.At))
        $count = $stream.Read($bytes, 0, $bytes.Length)
        $cut = $first -and $f.At -gt 0
        $f.At += $count
      } finally { $stream.Dispose() }
      $lines = @(($f.Rest + [Text.Encoding]::UTF8.GetString($bytes, 0, $count)) -split "`r?`n")
      $f.Rest = $lines[-1]
      $lines = @($lines | Select-Object -SkipLast 1)
      if ($cut) { $lines = @($lines | Select-Object -Skip 1) } # the first one is only half a line
      if ($first) { $lines = @($lines | Select-Object -Last 15) }
      foreach ($line in $lines) {
        if (-not $line.Trim()) { continue }
        Write-Host ('{0,-12}' -f $f.Name) -ForegroundColor $(if ($f.Name -eq 'entity') { 'Magenta' } else { 'Cyan' }) -NoNewline
        Write-Host $line
      }
    }
    if ($env:SPECTER_LOGS_ONCE) { return }
    Start-Sleep -Milliseconds 500
  }
}

# Builds whatever is in this folder, and starts Specter again if it was running.
function Invoke-Build([bool]$wasRunning, [switch]$NoPath) {
  & (Join-Path $PSScriptRoot 'setup.ps1') -Quiet -NoPath:$NoPath
  if ($LASTEXITCODE) {
    Fail 'The build did not finish. Fix the problem above, then run: specter rebuild'
    if (Test-Path $HistoryFile) { Say '   Or go back to the version you had: specter rollback' }
    if ($wasRunning) { Say '   Specter was stopped for this and is not running now.' }
    exit 1
  }
  Say ''
  if ($wasRunning) { Invoke-StartAgain; Say 'An open tab reloads by itself. If one does not, press F5.' }
  else { Say 'Launch with: specter' }
}

function Invoke-Rebuild {
  Set-Location $Root
  $ErrorActionPreference = 'Continue'
  $wasRunning = @(Get-Running).Count -gt 0
  if ($wasRunning) { Say '   Stopping Specter while it builds.'; & (Join-Path $PSScriptRoot 'stop.ps1') -Quiet }
  Invoke-Build $wasRunning -NoPath
  Ok "Rebuilt: $(Get-Version)"
}

# ── Versions ─────────────────────────────────────────────────────────────────
# Releases are the tags v1.2.3 and v1.2.3-beta.1. A copy follows them (stable) or every
# change on main. Which one is written in .runtime\channel.txt; without it, main.
$ChannelFile = Join-Path $Runtime 'channel.txt'
$HistoryFile = Join-Path $Runtime 'versions.txt' # where this copy has been, newest last

function Get-Channel {
  $saved = if (Test-Path $ChannelFile) { "$(Get-Content -LiteralPath $ChannelFile -TotalCount 1)".Trim() } else { '' }
  if ($saved -eq 'stable') { return 'stable' }
  return 'main'
}

function Get-NewestRelease {
  # The setting puts v1.2.0-beta.1 before v1.2.0.
  return @(Get-Output { git -c versionsort.suffix=- tag --list 'v[0-9]*' --sort=-v:refname })[0]
}

function Add-History([string]$commit) {
  New-Item -ItemType Directory -Force -Path $Runtime | Out-Null
  $kept = @(if (Test-Path $HistoryFile) { Get-Content -LiteralPath $HistoryFile | Where-Object { $_ -and $_ -ne $commit } }) + $commit
  Set-Content -LiteralPath $HistoryFile -Value @($kept | Select-Object -Last 20)
}

function Test-OwnCommits {
  $own = [int]@(Get-Output { git rev-list --count HEAD --not --remotes --tags })[0]
  if ($own -gt 0) { Fail "This copy has $own commit(s) that are only on this PC, so it stays where it is. Keep them on a branch first: git branch my-work"; exit 1 }
}

# Puts the files at one version, with changes of your own on top. Returns whether it worked.
function Move-To([string]$ref) {
  $changed = @(Get-Output { git status --porcelain --untracked-files=no }).Count -gt 0
  if ($changed) { git stash push --quiet | Out-Null }
  git checkout --quiet --detach $ref | Out-Null
  $moved = $LASTEXITCODE -eq 0
  if ($changed) {
    git stash pop --quiet | Out-Null
    if (@(Get-Output { git ls-files --unmerged }).Count) {
      Fail 'Your own changes clash with this version. They are safe in git stash; sort out the files listed by: git status'
      exit 1
    }
  }
  return $moved
}

function Invoke-Rollback([string]$version) {
  Set-Location $Root
  $ErrorActionPreference = 'Continue'
  $now = @(Get-Output { git rev-parse HEAD })[0]
  if ($version) {
    $to = $null
    foreach ($name in $version, "v$version") { if (-not $to) { $to = @(Get-Output { git rev-parse --verify --quiet "refs/tags/$name^{commit}" })[0] } }
    if (-not $to) {
      Fail "There is no version $version. These exist:"
      foreach ($tag in @(Get-Output { git -c versionsort.suffix=- tag --list 'v[0-9]*' --sort=-v:refname }) | Select-Object -First 10) { Say "       $tag" }
      exit 1
    }
  } else {
    $to = @(if (Test-Path $HistoryFile) { Get-Content -LiteralPath $HistoryFile | Where-Object { $_ -and $_ -ne $now } })[-1]
    if (-not $to) { Fail 'This copy has not been updated yet, so there is nothing to go back to. To choose a version: specter rollback v0.2.0'; exit 1 }
  }
  if ($to -eq $now) { Ok "Already at $(Get-Version)"; return }
  Test-OwnCommits
  $wasRunning = @(Get-Running).Count -gt 0
  if ($wasRunning) { Say '   Stopping Specter first.'; & (Join-Path $PSScriptRoot 'stop.ps1') -Quiet }
  if (-not (Move-To $to)) {
    Fail 'Git could not go to that version (see above). Nothing was changed.'
    if ($wasRunning) { Invoke-StartAgain }
    exit 1
  }
  if (-not $version -and (Test-Path $HistoryFile)) { Set-Content -LiteralPath $HistoryFile -Value @(Get-Content -LiteralPath $HistoryFile | Where-Object { $_ -ne $to }) }
  Invoke-Build $wasRunning
  Ok "Specter is at $(Get-Version)"
  Say '   specter update brings you to the newest version again.' 'DarkGray'
}

function Set-Channel([string]$name) {
  if ($name) {
    New-Item -ItemType Directory -Force -Path $Runtime | Out-Null
    Set-Content -LiteralPath $ChannelFile -Value $name
  }
  if ((Get-Channel) -eq 'stable') { Ok 'stable: specter update gets releases' } else { Ok 'main: specter update gets every change as soon as it is made' }
  if ($name) { Say '   It takes effect with the next: specter update' 'DarkGray' }
}

# The newest release, unless this copy already has it or something newer.
function Update-Stable([string]$release) {
  $old = @(Get-Output { git rev-parse HEAD })[0]
  git merge-base --is-ancestor "$release^{commit}" HEAD
  if ($LASTEXITCODE -eq 0) { Ok "$release is the newest release, and this copy has it. Building it again."; return }
  Test-OwnCommits
  if (@(Get-Running).Count) { Say '   Stopping Specter while it updates.'; & (Join-Path $PSScriptRoot 'stop.ps1') -Quiet }
  Add-History $old
  if (-not (Move-To $release)) { Fail 'Git could not go to the new version (see above). To build what is here: specter rebuild'; exit 1 }
  Ok "Now at $(Get-Version)"
  Say "       What is new: https://github.com/teamspecterbase/specter/releases/tag/$release" 'DarkGray'
}

function Invoke-Update {
  if (-not (Has 'git')) { Fail 'Updating needs Git: https://git-scm.com/download/win'; exit 1 }
  Set-Location $Root
  Step 'Looking for updates'
  $ErrorActionPreference = 'Continue'
  # From main and the releases, whatever branch this copy is on.
  git fetch --quiet --tags --force origin '+refs/heads/main:refs/remotes/origin/main'
  if ($LASTEXITCODE -ne 0) { Fail 'Could not reach GitHub (see above). To build what is already here: specter rebuild'; exit 1 }
  if ((Get-Channel) -eq 'stable') {
    $release = Get-NewestRelease
    if ($release) {
      $wasRunning = @(Get-Running).Count -gt 0
      Update-Stable $release
      Invoke-Build $wasRunning
      Ok "Specter is at $(Get-Version)"
      return
    }
    Say '   There are no releases yet, so this follows main for now.'
  }
  $old = @(Get-Output { git rev-parse HEAD })[0]
  $branch = @(Get-Output { git rev-parse --abbrev-ref HEAD })[0]
  $elsewhere = $branch -ne 'main'
  if ($elsewhere) {
    $own = [int]@(Get-Output { git rev-list --count HEAD --not --remotes --tags })[0]
    if ($own -gt 0) { Fail "This copy is on the branch $branch, with $own commit(s) that are only on this PC. To update, run: git checkout main   and then: specter update"; exit 1 }
    if ($branch -eq 'HEAD') { Say '   This copy is at an older version. It goes back to main.' }
    else { Say "   This copy is on the branch $branch. Updates arrive on main, so it goes back there." }
  }

  # Windows cannot replace files that are in use.
  $wasRunning = @(Get-Running).Count -gt 0
  if ($wasRunning) { Say '   Stopping Specter while it updates.'; & (Join-Path $PSScriptRoot 'stop.ps1') -Quiet }

  if ($elsewhere) {
    git checkout --quiet main
    if ($LASTEXITCODE -ne 0) {
      Fail 'Git could not go back to main (see above). Nothing was changed.'
      if ($wasRunning) { Invoke-StartAgain }
      exit 1
    }
  }
  $behind = [int]@(Get-Output { git rev-list --count 'HEAD..refs/remotes/origin/main' })[0]
  if ($behind -gt 0) {
    git pull --ff-only --autostash --quiet origin main
    $pulled = $LASTEXITCODE -eq 0
    if (@(Get-Output { git ls-files --unmerged }).Count) {
      Fail 'Your own changes clash with this update. They are safe in git stash; sort out the files listed by: git status'
      exit 1
    }
    if (-not $pulled) {
      Fail 'Git could not update this copy (see above). Nothing was changed.'
      if ($wasRunning) { Invoke-StartAgain }
      exit 1
    }
    Add-History $old
    Ok "Now at $(Get-Version)"
    foreach ($title in Get-Output { git log --no-merges -n 10 '--format=%s' "$old..HEAD" }) { Say "       $title" 'DarkGray' }
  } else { Ok 'The code is up to date. Building it again.' }

  # Always, so that what runs is what is here: also after a git pull or changes of your own.
  Invoke-Build $wasRunning
  Ok "Specter is at $(Get-Version)"
}

# Words both this command and the agent CLI know, such as status, belong to the app
# on their own and to the agent CLI when something follows (specter status rook).
$mine = switch ($command) {
  'logs' { $true }
  'path' { $true }
  'rollback' { $true }
  'channel' { $true }
  'setup' { -not @($rest | Where-Object { $_ -notin '-Reconfigure', '-SkipEntity', '-NoPath' }).Count }
  default { $rest.Count -eq 0 }
}
if ($command -eq 'agent') { Invoke-Agent $rest }
if (-not $mine) { Invoke-Agent $args }

switch ($command) {
  { $_ -in 'start', 'open' } { Invoke-Start }
  'stop' { & (Join-Path $PSScriptRoot 'stop.ps1') }
  'restart' { & (Join-Path $PSScriptRoot 'stop.ps1') -Quiet; Invoke-StartAgain }
  'status' { Show-Status }
  'logs' {
    if ($rest.Count -and $rest[0] -notin 'entity', 'workstation') { Fail 'Choose entity or workstation, or leave it out for both.'; exit 1 }
    Show-Logs "$($rest[0])"
  }
  'update' { Invoke-Update }
  'rebuild' { Invoke-Rebuild }
  'rollback' { Invoke-Rollback "$($rest[0])" }
  'channel' {
    if ($rest.Count -gt 1 -or ($rest.Count -and $rest[0] -notin 'stable', 'main')) { Fail 'Use: specter channel stable, or: specter channel main'; exit 1 }
    Set-Channel "$($rest[0])"
  }
  'ardy' { & (Join-Path $PSScriptRoot 'ardy.ps1'); exit $LASTEXITCODE }
  'report' {
    $file = @(node (Join-Path $Root 'scripts\report.mjs') "--version=$(Get-Version)" "--channel=$(Get-Channel)" "--running=$((@(Get-Running) | ForEach-Object { $_.Name }) -join ' ')")[-1]
    if ($LASTEXITCODE -ne 0 -or -not $file) { Fail 'The report could not be made (see above).'; exit 1 }
    Ok $file
    Say '   Read it before you send it: keys are taken out, but the logs can quote your conversations.'
    Say '   Then attach it here: https://github.com/teamspecterbase/specter/issues/new/choose'
    if ($env:BROWSER -ne 'none') { Start-Process notepad.exe -ArgumentList "`"$file`"" }
  }
  'setup' {
    $switches = @{}
    foreach ($r in $rest) { $switches[$r.TrimStart('-')] = $true }
    & (Join-Path $PSScriptRoot 'setup.ps1') @switches
    exit $LASTEXITCODE
  }
  'brain' { & (Join-Path $PSScriptRoot 'setup.ps1') -Reconfigure; exit $LASTEXITCODE }
  'path' {
    if ($rest.Count -ne 1 -or $rest[0] -notin 'on', 'off') { Fail 'Use: specter path on, or: specter path off'; exit 1 }
    $on = $rest[0] -eq 'on'
    $changed = Set-OnPath $on
    if (-not $changed) { Ok "Already $($rest[0])." }
    elseif ($on) { Ok 'Added to PATH. Open a new terminal to use it.' }
    else { Ok 'Removed from PATH. Start.bat and Setup.bat still work.' }
  }
  { $_ -in 'version', '--version', '-v' } { Say "specter $(Get-Version)" }
  { $_ -in 'help', '--help', '-h', '-?', '/?' } { Show-Help }
  default { Invoke-Agent $args }
}
