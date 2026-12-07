@echo off
setlocal
title Seri Mechan Travel HQ - Finance Preparer
pushd "%~dp0"
set "HQPS=%ProgramFiles%\PowerShell\7\pwsh.exe"
if not exist "%HQPS%" set "HQPS=%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\native\powershell\pwsh.exe"
if not exist "%HQPS%" set "HQPS=pwsh.exe"
echo Seri Mechan Travel HQ - private finance setup
echo Follow the prompts here. Keep this window and your authenticator private.
"%HQPS%" -NoLogo -NoProfile -File "%~dp0Candidate.ps1" -Action PrepareDrafts
set "HQRESULT=%ERRORLEVEL%"
echo.
if "%HQRESULT%"=="0" (echo Draft setup completed.) else (echo The draft setup did not finish. Review the message above.)
pause
popd
exit /b %HQRESULT%
