#!/usr/bin/env bash
# Build whisper.cpp (MIT) from a pinned tag with Metal, into vendor/whisper.cpp.
# Produces vendor/whisper.cpp/build/bin/whisper-server.
# Metal only: Core ML was measured and dropped (CLAUDE.md, additional architecture decision #4).
# --if-needed: do nothing when the binary exists and was built from this tag (bin/whisper-server.tag); used by `npm run app`.
# --check: only tell, by the exit code, whether it is (0) or not (1); used by release.sh.
set -euo pipefail

WHISPER_TAG="${WHISPER_TAG:-v1.9.6}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEST="$ROOT/vendor/whisper.cpp"
BIN="$DEST/build/bin/whisper-server"
STAMP="$BIN.tag"

up_to_date() { [[ -x "$BIN" && "$(cat "$STAMP" 2>/dev/null)" == "$WHISPER_TAG" ]]; }
case "${1:-}" in
  --check) up_to_date && exit 0 || exit 1 ;;
  --if-needed)
    up_to_date && exit 0
    echo "Building whisper-server $WHISPER_TAG (first run or new version: a few minutes)…"
    ;;
esac

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "v1 chỉ hỗ trợ macOS." >&2; exit 1
fi
command -v cmake >/dev/null || { echo "CMake is missing: brew install cmake (https://brew.sh)" >&2; exit 1; }

if [[ ! -d "$DEST/.git" ]]; then
  git clone --depth 1 --branch "$WHISPER_TAG" https://github.com/ggml-org/whisper.cpp "$DEST"
else
  git -C "$DEST" fetch --depth 1 origin "refs/tags/$WHISPER_TAG:refs/tags/$WHISPER_TAG"
  git -C "$DEST" checkout -q "$WHISPER_TAG"
fi

BUILD="$DEST/build"

# Oldest macOS the binary runs on. Unset, it is the macOS of the build machine and the app fails on older ones.
# Same value in setup-llama.sh, tools/mic-watch/build.sh and release.sh (which checks it).
MIN_MACOS="14.0"

# From scratch: caches and generated files hold absolute paths (a moved repo fails to build) and old flags.
# The previous binary in bin/ stays until the new one is linked: the app may be using it.
mkdir -p "$BUILD"
find "$BUILD" -mindepth 1 -maxdepth 1 ! -name bin -exec rm -rf {} +

# Metal is on by default on Apple Silicon. Static libs so the binary is self-contained.
cmake -S "$DEST" -B "$BUILD" \
  -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_OSX_DEPLOYMENT_TARGET="$MIN_MACOS" \
  -DGGML_METAL=ON \
  -DGGML_METAL_EMBED_LIBRARY=ON \
  -DBUILD_SHARED_LIBS=OFF \
  -DWHISPER_BUILD_EXAMPLES=ON \
  -DWHISPER_BUILD_TESTS=OFF \
  -DWHISPER_SDL2=OFF \
  -DWHISPER_FFMPEG=OFF
cmake --build "$BUILD" --config Release -j 8 --target whisper-server
echo "$WHISPER_TAG" >"$STAMP"

echo "OK: $BUILD/bin/whisper-server ($WHISPER_TAG)"
