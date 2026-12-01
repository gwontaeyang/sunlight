#!/usr/bin/env pwsh
# Sunlight - set up and run with a single command on Windows (PowerShell).
#
#   .\start.ps1
#
# It checks Node, installs dependencies and builds on the first run, then starts
# the app. Open the local address it prints, and press Ctrl+C to stop.
#
# If PowerShell says running scripts is disabled, start it once with:
#   powershell -ExecutionPolicy Bypass -File .\start.ps1
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot

function Say($msg) { Write-Host $msg -ForegroundColor Yellow }

$requiredNode = [IO.File]::ReadAllText((Join-Path $PSScriptRoot '.nvmrc')).TrimEnd([char[]]"`r`n")
if ($requiredNode -cnotmatch '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$') {
  Say "Expected an exact Node.js version (major.minor.patch) in .nvmrc."
  exit 1
}
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Say "Node.js is not installed. Install Node.js $requiredNode from https://nodejs.org/ (the Windows Installer .msi),"
  Say "then close and reopen PowerShell and run  .\start.ps1  again."
  exit 1
}

$actualNode = node --version
if ($LASTEXITCODE -ne 0 -or $actualNode -cne "v$requiredNode") {
  Say "Sunlight requires Node.js $requiredNode (.nvmrc). Found $actualNode."
  Say "Install that version and reopen PowerShell."
  exit 1
}

if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
  Say "'npm' was not found next to Node. Reinstall Node.js $requiredNode so a matching npm comes with it,"
  Say "then run  .\start.ps1  again."
  exit 1
}

if (-not (Test-Path node_modules)) {
  Say "Installing dependencies (first run only). This can take a minute..."
  npm ci
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

if (-not (Test-Path apps/web/dist)) {
  Say "Building the app (first run only)..."
  npm run build
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

Say "Starting Sunlight. Open the local address printed below. Press Ctrl+C to stop."
npm run start:user -- --user-data
exit $LASTEXITCODE
