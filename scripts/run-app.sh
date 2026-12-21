#!/usr/bin/env bash
# Launch the Electron app through LaunchServices (`open`), not as a child of
# this terminal. macOS attributes the Microphone and "System Audio Recording"
# permissions to the *responsible* process: launched from VS Code/Terminal, it
# would be the terminal that needs them, and without them the system-audio track
# is silently empty. With `open`, the app bundle asks for (and holds) its own.
# The bundle is vendor/<Name>.app (scripts/make-bundle.sh: Electron.app renamed, our icon).
set -euo pipefail
cd "$(dirname "$0")/.."

bundle="$(./scripts/make-bundle.sh)"

# `open` does not inherit the environment: pass the API keys and our own
# <PREFIX>_* variables (prefix = package name, see src/core/app.ts) explicitly.
prefix="$(node -p 'require("./package.json").name.toUpperCase()')"
args=(-n -W)
while IFS='=' read -r name _; do
  [[ "$name" == ANTHROPIC_API_KEY || "$name" == OPENAI_API_KEY || "$name" == SONIOX_API_KEY || "$name" == "${prefix}_"* ]] && args+=(--env "$name=${!name}")
done < <(env)

if tty -s; then
  t="$(tty)"
  args+=(--stdout "$t" --stderr "$t")
fi

# <PREFIX>_SCREENSHOT_SCALE=2: render at that device scale factor (Retina 2x screenshots on any display).
switches=()
scale_var="${prefix}_SCREENSHOT_SCALE"
[[ -n "${!scale_var:-}" ]] && switches+=("--force-device-scale-factor=${!scale_var}")

exec open "${args[@]}" "$bundle" --args ${switches[@]+"${switches[@]}"} "$PWD"
