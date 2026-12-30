# Drives the specter command the way a person would, in Windows PowerShell and cmd.
# For a throwaway machine: it changes PATH, .env and the git remote.
$ErrorActionPreference = 'Continue'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$failed = 0
$env:BROWSER = 'none' # the scene would swamp a machine without a GPU
function Check([string]$what, [bool]$ok) {
  if ($ok) { Write-Host "PASS $what" -ForegroundColor Green } else { Write-Host "FAIL $what" -ForegroundColor Red; $script:failed++ }
}
function Raw-UserPath { [string][Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment').GetValue('Path', '', 'DoNotExpandEnvironmentNames') }
function Run([string]$line, [int]$seconds = 90) {
  Write-Host "> $line" -ForegroundColor Cyan
  # Through a pipe, as another program would: this waits if what we launch holds on to it.
  $info = New-Object Diagnostics.ProcessStartInfo 'cmd.exe', "/d /c `"$line 2>&1`""
  $info.UseShellExecute = $false; $info.RedirectStandardOutput = $true; $info.RedirectStandardInput = $true
  $info.WorkingDirectory = (Get-Location).Path
  $p = [Diagnostics.Process]::Start($info)
  $p.StandardInput.Close()
  $all = $p.StandardOutput.ReadToEndAsync()
  if ($all.Wait($seconds * 1000)) { $p.WaitForExit(); $script:out = $all.Result; $script:code = $p.ExitCode }
  else {
    $script:out = "(no answer after $seconds seconds; process ended: $($p.HasExited))"; $script:code = -1
    Get-CimInstance Win32_Process | Where-Object { $_.CreationDate -ge $p.StartTime } | ForEach-Object { Write-Host "  $($_.ProcessId) <- $($_.ParentProcessId) $($_.CommandLine)" }
    if (-not $p.HasExited) { taskkill.exe /PID $p.Id /T /F | Out-Null }
  }
  Write-Host $script:out
}
function Tidy([string]$path) { ($path -replace ';+', ';').Trim(';') }
function Answers { try { (Invoke-WebRequest 'http://localhost:3000/' -UseBasicParsing -TimeoutSec 5).StatusCode -eq 200 } catch { $false } }

# Follow a remote on this machine, so that there can be something to update to.
Set-Location $root
$remote = Join-Path $env:TEMP 'remote.git'
git init --quiet --bare --initial-branch=main $remote
git config user.name test; git config user.email test@example.com
git checkout --quiet -B main
git remote set-url origin $remote
git push --quiet origin HEAD:refs/heads/main
git config --unset-all remote.origin.fetch
git config remote.origin.fetch '+refs/heads/*:refs/remotes/origin/*'
git fetch --quiet
git branch --quiet --set-upstream-to=origin/main

# A brain that is set but never reached, so that setup has nothing to ask.
Set-Content .env "SPECTER_DEPLOYMENT_MODE=local`nSPECTER_INFERENCE_PROVIDER=local"

$key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
$key.SetValue('Path', '%USERPROFILE%\some tools;' + (Raw-UserPath), 'ExpandString'); $key.Close()
$before = Raw-UserPath

Run 'Setup.bat' 420
Check 'setup finishes' ($code -eq 0)
# The uv installer adds a folder of its own, so compare entry by entry.
$with = Raw-UserPath
$lost = @((Tidy $before) -split ';' | Where-Object { ($with -split ';') -cnotcontains $_ })
Check 'PATH gains our folder and keeps the rest as written' ($with.EndsWith(";$root\bin") -and $with -match '%USERPROFILE%' -and -not $lost.Count)

# From here on, a new terminal in another folder.
$env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User') + ';' + $env:Path
New-Item -ItemType Directory -Force "$env:TEMP\else where" | Out-Null
Set-Location "$env:TEMP\else where"
Check 'PowerShell finds it' ((Get-Command specter).Source -eq "$root\bin\specter.cmd")

$broken = @(Get-ChildItem "$root\scripts\windows\*.ps1" | ForEach-Object { $errors = $null; [void][Management.Automation.Language.Parser]::ParseFile($_.FullName, [ref]$null, [ref]$errors); $errors })
Check 'every script parses' ($broken.Count -eq 0)
$env:WORKSTATION_ARDY_DISTRO = ''
Run 'specter ardy' 60; Check 'ardy installs nothing without a yes' ($code -eq 1 -and $out -match 'Nothing was changed')
Run 'specter version'; Check 'version' ($out -match 'specter \d+\.\d+')
Run 'specter --help'; Check 'help' ($out -match 'specter update')
Run 'specter status'; Check 'status before launch' ($out -match 'workstation\s+not running')
Run 'specter agent --help'; Check 'agent commands come through' ($out -match 'Usage')
Run 'specter setup --help'; Check 'flags go to the agent command of the same name' ($out -match '--profile')
Run 'specter path nonsense'; Check 'mistakes give an exit code' ($code -eq 1)

Run 'specter'
Check 'launches and returns' ($code -eq 0 -and $out -match 'Running in the background')
Check 'the app answers' (Answers)
$first = @(Get-Content "$root\.runtime\pids.txt")
Run 'specter'; Check 'a second launch only opens it' ($out -match 'Already running')
Run 'specter status'; Check 'status while running' ($out -match 'workstation\s+running for')
Run 'specter live --help'; Check 'live: help' ($code -eq 0 -and $out -match 'shot')
Run 'specter live state'; Check 'live: says when no window is open' ($code -eq 3 -and $out -match '"ok": false')
Run 'specter live pages'; Check 'live: reaches the running app' ($code -eq 0 -and $out -match '"pages"')
Run 'specter live set "terrace chair" --nearest "color=#ff0000"'; Check 'live: quoted words arrive whole' ($code -eq 3)
$env:SPECTER_LOGS_ONCE = '1'
Run 'specter logs workstation'; Check 'logs' ($out -match 'workstation\s+\S')
Run 'specter restart'
Check 'restart brings up new programs' ((Answers) -and (Compare-Object $first @(Get-Content "$root\.runtime\pids.txt")))

# A built file that does not match its source, as after a build that went wrong.
$app = "$root\workstation\packages\surface-webxr\dist\app.js"
function Spoil { Set-Content $app 'stale' }
function Fresh { (Get-Item $app).Length -gt 100000 }
$first = @(Get-Content "$root\.runtime\pids.txt"); Spoil
Run 'specter update' 240
Check 'update with nothing new still builds and restarts' ($code -eq 0 -and $out -match 'up to date' -and $out -match '0 cached' -and (Fresh) -and (Answers) -and (Compare-Object $first @(Get-Content "$root\.runtime\pids.txt")))
Spoil
Run 'specter rebuild' 240
Check 'rebuild builds and restarts' ($code -eq 0 -and $out -match 'Rebuilt' -and $out -match '0 cached' -and (Fresh) -and (Answers))

# Something new upstream, and a local change that must survive.
$other = Join-Path $env:TEMP 'other'
git clone --quiet $remote $other
git -C $other config user.name test; git -C $other config user.email test@example.com
Add-Content "$other\CONTRIBUTING.md" 'x'; Add-Content "$other\bin\specter.cmd" 'rem a longer file than the one that is running'
git -C $other commit --quiet -am 'A new thing'; git -C $other push --quiet origin HEAD:main
Add-Content "$root\README.md" 'mine'
# A copy left on another branch still gets what is on main.
git -C $root checkout --quiet -b side; git -C $root push --quiet origin side
Run 'specter update' 240
Check 'update lists what is new and restarts' ($code -eq 0 -and $out -match 'A new thing' -and (Answers))
Check 'update goes back to main' ((git -C $root rev-parse --abbrev-ref HEAD) -eq 'main' -and (git -C $root rev-parse HEAD) -eq (git -C $other rev-parse HEAD))
Check 'update keeps local changes' ((Get-Content "$root\README.md" -Tail 1) -eq 'mine')

# Back to where it was, and forward again.
$new = git -C $root rev-parse HEAD
Run 'specter rollback' 240
Check 'rollback goes back, keeps local changes and restarts' ($code -eq 0 -and (git -C $root rev-parse HEAD) -ne $new -and (Get-Content "$root\README.md" -Tail 1) -eq 'mine' -and (Answers))
Run 'specter rollback'; Check 'rollback stops where the history does' ($code -eq 1 -and $out -match 'nothing to go back to')
Run 'specter update' 240
Check 'update after a rollback is at the newest again' ($code -eq 0 -and (git -C $root rev-parse HEAD) -eq $new -and (git -C $root rev-parse --abbrev-ref HEAD) -eq 'main')

# Releases: a beta, then a change on main that is not released.
Run 'specter channel'; Check 'a copy that was here before follows main' ($code -eq 0 -and $out -match 'main:')
Run 'specter channel stable'; Check 'channel stable' ($code -eq 0 -and $out -match 'stable:')
Add-Content "$other\CONTRIBUTING.md" 'released'; git -C $other commit --quiet -am 'Released thing'
git -C $other tag v9.9.0-beta.2; git -C $other tag v9.9.0-beta.1 HEAD~1
$release = git -C $other rev-parse HEAD
Add-Content "$other\CONTRIBUTING.md" 'not yet'; git -C $other commit --quiet -am 'Not released'; git -C $other push --quiet --tags origin HEAD:main
Run 'specter update' 240
Check 'stable gets the newest release, not main' ($code -eq 0 -and $out -match '9\.9\.0-beta\.2' -and (git -C $root rev-parse HEAD) -eq $release -and (Get-Content "$root\README.md" -Tail 1) -eq 'mine' -and (Answers))
Run 'specter version'; Check 'version names the release' ($out -match '9\.9\.0-beta\.2')
Run 'specter rollback 1.2.3'; Check 'rollback to an unknown version lists the real ones' ($code -eq 1 -and $out -match 'v9\.9\.0-beta\.1')
Run 'specter channel main'; Run 'specter update' 240
Check 'back on main' ($code -eq 0 -and $out -match 'Not released' -and (git -C $root rev-parse HEAD) -eq (git -C $other rev-parse HEAD))

Add-Content "$root\.env" 'SOME_API_KEY=very-secret-value'
Run 'specter report'
$report = @(Get-ChildItem "$root\.runtime\reports\*.txt")[0]
$text = if ($report) { Get-Content $report.FullName -Raw } else { '' }
Check 'report has the facts and no keys' ($code -eq 0 -and $text -match 'workstation.log' -and $text -match 'SOME_API_KEY=\[set\]' -and $text -notmatch 'very-secret-value')

# Code of your own, and no way to reach GitHub.
git -C $root remote set-url origin "$env:TEMP\nowhere.git"
Run 'specter update'; Check 'update without GitHub says what else to do' ($code -eq 1 -and $out -match 'specter rebuild' -and (Answers))
$css = "$root\workstation\packages\surface-webxr\public\css\workstation.css"
Add-Content $css '/* my own change */'
Run 'specter rebuild' 240
Check 'rebuild uses the code in this folder, offline' ($code -eq 0 -and (Get-Content "$root\workstation\packages\surface-webxr\dist\css\workstation.css" -Tail 1) -match 'my own change')
$main = "$root\workstation\packages\surface-webxr\src\main.ts"; $good = [IO.File]::ReadAllText($main)
Add-Content $main 'const = broken'
Run 'specter rebuild' 240; Check 'a build that fails says so' ($code -eq 1 -and $out -match 'did not finish')
[IO.File]::WriteAllText($main, $good)
Run 'specter rebuild' 240; Check 'rebuild while stopped does not launch' ($code -eq 0 -and -not (Answers))
Run 'specter' 120

$tree = @(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($root) -and $_.Name -match 'node|python|uv' })
Run 'specter stop'; Start-Sleep 2
$left = @($tree | Where-Object { Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue })
Check "stop leaves nothing behind ($($tree.Count) before)" ($tree.Count -gt 0 -and $left.Count -eq 0 -and -not (Answers))
Run 'specter stop'; Check 'stopping twice is fine' ($code -eq 0 -and $out -match 'Nothing is running')

# After a restart of the PC an old id may belong to another program. It must be left alone.
$bystander = Start-Process ping -ArgumentList '-n 60 127.0.0.1' -PassThru -WindowStyle Hidden
Set-Content "$root\.runtime\pids.txt" "workstation $($bystander.Id) 638000000000000000"
Run 'specter stop'; Check 'an unrelated program with an old id survives' (-not $bystander.HasExited)
Stop-Process $bystander

Run 'specter path off'; Check 'PATH is back as it was' ((Raw-UserPath) -eq $with.Substring(0, $with.Length - "$root\bin".Length - 1))

Write-Host "$failed failed"
exit $failed
