@echo off
if exist "%LOCALAPPDATA%\Seri Mechan Accounting\Subscriber CLI\desktop.active" goto open
if not exist "%LOCALAPPDATA%\Seri Mechan Accounting\Subscriptions\password-test.active" goto open
pwsh.exe -NoProfile -File "%~dp0Start.ps1" -Action Pause -PasswordTest
if errorlevel 1 goto failed
pwsh.exe -NoProfile -File "%~dp0Start.ps1" -Action Start
if errorlevel 1 goto failed
:open
call "%~dp0Open Super Admin.cmd"
exit /b
:failed
echo Profile switch stopped. Both profiles have been preserved.
pause
exit /b 1
