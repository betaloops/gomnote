#!/usr/bin/env bash
# Run a command with the API keys saved in the app (see src/electron/with-keys.ts).
#   ./scripts/with-keys.sh npm run cli -- run meeting.m4a --llm openai
# Run from the terminal, not through `open`: the command's output comes back here.
set -euo pipefail
cd "$(dirname "$0")/.."
[[ $# -gt 0 ]] || { echo "usage: $0 <command> [args…]" >&2; exit 2; }

bin="node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"
[[ -x "$bin" ]] || { echo "Electron not installed: run npm install" >&2; exit 1; }
npx tsc -p tsconfig.json
exec "$bin" dist/electron/with-keys.js -- "$@"
