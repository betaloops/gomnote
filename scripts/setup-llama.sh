#!/usr/bin/env bash
# Build llama.cpp (MIT) from a pinned tag with Metal, into vendor/llama.cpp.
# Produces vendor/llama.cpp/build/bin/llama-server (local LLM: tầng 4 + summary).
# --if-needed: do nothing when the binary exists and was built from this tag (bin/llama-server.tag); used by `npm run app`.
# --check: only tell, by the exit code, whether it is (0) or not (1); used by release.sh.
set -euo pipefail

LLAMA_TAG="${LLAMA_TAG:-b12699}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEST="$ROOT/vendor/llama.cpp"
BIN="$DEST/build/bin/llama-server"
STAMP="$BIN.tag"

up_to_date() { [[ -x "$BIN" && "$(cat "$STAMP" 2>/dev/null)" == "$LLAMA_TAG" ]]; }
case "${1:-}" in
  --check) up_to_date && exit 0 || exit 1 ;;
  --if-needed)
    up_to_date && exit 0
    echo "Building llama-server $LLAMA_TAG (first run or new version: a few minutes)…"
    ;;
esac

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "v1 chỉ hỗ trợ macOS." >&2; exit 1
fi
command -v cmake >/dev/null || { echo "CMake is missing: brew install cmake (https://brew.sh)" >&2; exit 1; }

if [[ ! -d "$DEST/.git" ]]; then
  git clone --depth 1 --branch "$LLAMA_TAG" https://github.com/ggml-org/llama.cpp "$DEST"
else
  git -C "$DEST" fetch --depth 1 origin "refs/tags/$LLAMA_TAG:refs/tags/$LLAMA_TAG"
  git -C "$DEST" checkout -q "$LLAMA_TAG"
fi

# Oldest macOS the binary runs on (see setup-whisper.sh).
MIN_MACOS="14.0"

# From scratch: caches and generated files hold absolute paths (a moved repo fails to build) and old flags.
# The previous binary in bin/ stays until the new one is linked: the app may be using it.
mkdir -p "$DEST/build"
find "$DEST/build" -mindepth 1 -maxdepth 1 ! -name bin -exec rm -rf {} +

# Static, Metal embedded, no curl (models are downloaded and hash-checked by our own registry).
# No OpenSSL: the server only speaks HTTP on 127.0.0.1, and CMake would link Homebrew's, which users do not have.
cmake -S "$DEST" -B "$DEST/build" \
  -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_OSX_DEPLOYMENT_TARGET="$MIN_MACOS" \
  -DGGML_METAL=ON \
  -DGGML_METAL_EMBED_LIBRARY=ON \
  -DBUILD_SHARED_LIBS=OFF \
  -DLLAMA_CURL=OFF \
  -DLLAMA_OPENSSL=OFF \
  -DLLAMA_BUILD_TESTS=OFF \
  -DLLAMA_BUILD_EXAMPLES=OFF \
  -DLLAMA_BUILD_SERVER=ON
cmake --build "$DEST/build" --config Release -j 8 --target llama-server
echo "$LLAMA_TAG" >"$STAMP"

echo "OK: $DEST/build/bin/llama-server ($LLAMA_TAG)"
