# specter ardy: installs NVIDIA ARDY, which moves the body live on the GPU, inside WSL.
# The work itself is in scripts/wsl/install-ardy.sh; this finds a Linux to run it in.
. (Join-Path $PSScriptRoot 'common.ps1')
$ErrorActionPreference = 'Continue'
$env:WSL_UTF8 = '1'

Step 'ARDY body motion'
Say '   Needs an NVIDIA GPU with 16 GB or more, about 45 GB of disk space, and a free Hugging Face account.' 'DarkGray'
Say '   Without it the built-in body keeps working.' 'DarkGray'

if (-not (Has 'wsl.exe')) { Fail 'This Windows has no WSL. It needs Windows 11, or Windows 10 version 2004 or newer.'; exit 1 }
$distros = @(Get-Output { wsl.exe -l -q } | ForEach-Object { ($_ -replace "`0", '').Trim() } | Where-Object { $_ -and $_ -notmatch '^docker-' })
$wanted = if ($env:WORKSTATION_ARDY_DISTRO) { $env:WORKSTATION_ARDY_DISTRO } else { 'Ubuntu-22.04' }
if (-not $distros.Count) {
  Warn 'No Linux is installed in WSL yet.'
  $answer = Read-Host "   Install Ubuntu 22.04 now? Windows asks for administrator rights. (y/n)"
  # Quoted: no answer at all is an empty list, which would slip through the comparison.
  if ("$answer" -notmatch '^\s*y') { Say '   Nothing was changed.'; exit 1 }
  Start-Process -FilePath 'wsl.exe' -ArgumentList '--install -d Ubuntu-22.04' -Verb RunAs -Wait
  Say ''
  Say 'Restart the PC if Windows asks for it. Then open Ubuntu 22.04 from the Start menu once,' 'White'
  Say 'choose a user name and password, and run this again: specter ardy' 'White'
  exit 0
}
$distro = if ($distros -contains $wanted) { $wanted } else { $distros[0] }
Ok "Using $distro"

$script = (Join-Path $Root 'scripts\wsl\install-ardy.sh') -replace '\\', '/'
$inside = @(Get-Output { wsl.exe -d $distro -e wslpath -a $script })[0]
if (-not $inside) { Fail "Could not start $distro. Open it once from the Start menu to finish setting it up, then run: specter ardy"; exit 1 }
# Git on Windows may have given the script Windows line ends, which bash does not take.
wsl.exe -d $distro -e bash -lc "tr -d '\r' < '$inside' > /tmp/specter-install-ardy.sh && bash /tmp/specter-install-ardy.sh"
if ($LASTEXITCODE -ne 0) { Fail 'ARDY is not ready yet: see above. Run specter ardy again to carry on from there.'; exit 1 }
if (@(Get-Running).Count) { Say 'Specter is running. To switch the body over now: specter restart' }
exit 0
