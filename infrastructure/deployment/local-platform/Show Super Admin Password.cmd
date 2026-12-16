@echo off
if exist "%LOCALAPPDATA%\Seri Mechan Accounting\Subscriber CLI\desktop.active" (
  "%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -STA -File "%~dp0..\subscribers\Console.ps1" -Action ShowPassword
  if errorlevel 1 pause
  exit /b
)
if exist "%LOCALAPPDATA%\Seri Mechan Accounting\Subscriptions\password-test.active" (
  pwsh.exe -NoProfile -STA -File "%~dp0Start.ps1" -Action ShowPassword -PasswordTest
) else (
  pwsh.exe -NoProfile -STA -File "%~dp0Start.ps1" -Action ShowPassword
)
if errorlevel 1 pause
