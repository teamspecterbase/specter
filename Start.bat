@echo off
rem Launch the motion service, the entity and the workstation.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\windows\start.ps1" %*
