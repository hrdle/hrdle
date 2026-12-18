#!/usr/bin/env bash
# Builds libghostty-vt to WebAssembly from Ghostty's official source, at a
# libghostty-vt release tag, into wasm/ghostty-vt.wasm.
#
#   VT_TAG       release tag to build (default vt-1.1.0)
#   VT_FEATURES  value for -Dvt-features (default: everything)
#   VT_OPTIMIZE  ReleaseSmall (default) or ReleaseFast
#
# Needs the Zig version the tag names in build.zig.zon (0.17.x for vt-1.1.0).
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
tag="${VT_TAG:-vt-1.1.0}"
src="$here/.libghostty-src"
if [ ! -d "$src/.git" ]; then
  git clone --depth 1 --branch "$tag" https://github.com/ghostty-org/ghostty "$src"
else
  git -C "$src" fetch --depth 1 origin tag "$tag"
  git -C "$src" checkout -q "$tag"
fi
need="$(sed -n 's/.*minimum_zig_version = "\(.*\)".*/\1/p' "$src/build.zig.zon")"
echo "libghostty-vt $tag, zig $(zig version) (needs >= $need)"
args=(-Demit-lib-vt -Dtarget=wasm32-freestanding "-Doptimize=${VT_OPTIMIZE:-ReleaseSmall}")
if [ -n "${VT_FEATURES:-}" ]; then args+=("-Dvt-features=$VT_FEATURES"); fi
(cd "$src" && zig build "${args[@]}")
mkdir -p "$here/wasm"
cp "$src/zig-out/bin/ghostty-vt.wasm" "$here/wasm/ghostty-vt.wasm"
ls -l "$here/wasm/ghostty-vt.wasm"
