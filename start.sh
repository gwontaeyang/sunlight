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

# Strip trailing whitespace (including CRLF in Windows checkouts).
recommended_node="$(sed 's/[[:space:]]*$//' .nvmrc)"
release='^v?(0|[1-9][0-9]*)(\.(0|[1-9][0-9]*)){0,2}$'
if [[ ! "$recommended_node" =~ $release ]]; then
  say "Expected a numeric Node.js release or major in .nvmrc."
  exit 1
fi
required_major="${BASH_REMATCH[1]}"
requirement="Node.js $required_major or later (recommended v${recommended_node#v})"
if ! command -v node >/dev/null 2>&1; then
  say "Install $requirement. With nvm, run 'nvm install && nvm use' from the Sunlight folder."
  exit 1
fi
actual_node="$(node --version)"
if [[ ! "$actual_node" =~ $release ]] || (( BASH_REMATCH[1] < required_major )); then
  say "Sunlight requires $requirement. Found $actual_node."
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
