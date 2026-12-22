@echo off
rem Sunlight on Windows: runs start.ps1 whatever the PowerShell script policy is. Double-click it,
rem or run .\start.cmd in PowerShell or Command Prompt. The policy is bypassed for this process only.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0start.ps1" %*
set code=%ERRORLEVEL%
rem Keep the window open after a failure so the message can be read.
if not "%code%"=="0" pause
exit /b %code%
