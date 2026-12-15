@echo off
if exist "%LOCALAPPDATA%\Seri Mechan Accounting\Subscriptions\password-test.active" (
  pwsh.exe -NoProfile -STA -File "%~dp0Start.ps1" -Action ShowPassword -PasswordTest
) else (
  pwsh.exe -NoProfile -STA -File "%~dp0Start.ps1" -Action ShowPassword
)
if errorlevel 1 pause
