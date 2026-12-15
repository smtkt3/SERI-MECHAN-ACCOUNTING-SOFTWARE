@echo off
pwsh.exe -NoProfile -File "%~dp0Subscriber.ps1"
if errorlevel 1 pause
