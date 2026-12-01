@echo off
setlocal
powershell.exe -NoProfile -STA -File "%~dp0scripts\launcher-status.ps1"
if errorlevel 1 pause
