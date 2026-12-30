# Stops everything the specter command or Start.bat launched.
param([switch]$Quiet)
. (Join-Path $PSScriptRoot 'common.ps1')
$running = @(Get-Running)
foreach ($p in $running) {
  # /T also stops children (uv -> python, wsl -> the Linux process).
  Get-Output { taskkill.exe /PID $p.Id /T /F } | Out-Null
}
Remove-Item $PidFile -ErrorAction SilentlyContinue
if (-not $Quiet) { if ($running.Count) { Say 'Stopped.' 'Green' } else { Say 'Nothing is running.' } }
