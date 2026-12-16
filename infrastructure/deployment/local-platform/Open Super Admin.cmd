@echo off
pwsh.exe -NoProfile -File "%~dp0Open.ps1"
if errorlevel 1 pause
