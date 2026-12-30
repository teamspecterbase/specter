@if /i not "%~1"=="live" goto app
@node "%~dp0..\workstation\live\cli.mjs" %*
@exit /b %errorlevel%
:app
@powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\scripts\windows\specter.ps1" %* && exit /b 0 || exit /b 1
