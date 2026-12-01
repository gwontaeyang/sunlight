#!/usr/bin/env bash
# Sunlight — set up and run with a single command (Linux, macOS, WSL).
#
#   ./start.sh
#
# It checks Node, installs dependencies and builds on the first run, then starts
# the app. Open the http://127.0.0.1:… address it prints, and press Ctrl+C to stop.
set -euo pipefail
cd "$(dirname "$0")"

say() { printf '\033[33m%s\033[0m\n' "$*"; }

# Command substitution drops trailing newlines, including those from a CRLF checkout.
required_node="$(tr '\r' '\n' < .nvmrc)"
if [[ ! "$required_node" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]]; then
  say "Expected an exact Node.js version (major.minor.patch) in .nvmrc."
  exit 1
fi
if ! command -v node >/dev/null 2>&1; then
  say "Install Node.js $required_node. With nvm, run 'nvm install && nvm use' from the Sunlight folder."
  exit 1
fi
actual_node="$(node --version)"
if [[ "$actual_node" != "v$required_node" ]]; then
  say "Sunlight requires Node.js $required_node (.nvmrc). Found $actual_node."
  say "With nvm, run 'nvm install && nvm use' from the Sunlight folder."
  exit 1
fi

# A broken distro 'npm' (e.g. apt's npm package) is a common trap.
if ! npm --version >/dev/null 2>&1; then
  say "Your 'npm' looks broken — this usually means the Linux distribution's 'npm' package."
  say "Install Node through nvm or from nodejs.org so a matching npm comes with it, then run ./start.sh again."
  exit 1
fi

if [ ! -d node_modules ]; then
  say "Installing dependencies — first run only, this can take a minute…"
  npm ci
fi

if [ ! -d apps/web/dist ]; then
  say "Building the app — first run only…"
  npm run build
fi

say "Starting Sunlight. Open the http://127.0.0.1:… address printed below. Press Ctrl+C to stop."
exec npm run start:user -- --user-data
