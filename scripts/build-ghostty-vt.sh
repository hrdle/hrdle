#!/usr/bin/env bash
# Builds libghostty-vt to WebAssembly from Ghostty's official source and puts
# it where the backend embeds it. The result is committed, so CI and a release
# never need Zig; run this only to move to another libghostty-vt release.
#
#   VT_TAG   the libghostty-vt release tag (default vt-1.1.0)
#
# Needs the Zig version the tag names in build.zig.zon (0.17.x for vt-1.1.0).
# vt-1.1.0 built with Zig 0.17.1 gives sha256
# cc5ec419c329db9d468c121606a96a416a856529f53107b19a82064884b9ab16.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
tag="${VT_TAG:-vt-1.1.0}"
src="${GHOSTTY_SRC:-$root/.ghostty-src}"
out="$root/backend/src/services/terminal-mirror/ghostty-vt.wasm"

if [ ! -d "$src/.git" ]; then
  git clone --depth 1 --branch "$tag" https://github.com/ghostty-org/ghostty "$src"
else
  git -C "$src" fetch --depth 1 origin tag "$tag"
  git -C "$src" checkout -q "$tag"
fi
need="$(sed -n 's/.*minimum_zig_version = "\(.*\)".*/\1/p' "$src/build.zig.zon")"
echo "libghostty-vt $tag ($(git -C "$src" rev-parse HEAD)), zig $(zig version), needs >= $need"
(cd "$src" && zig build -Demit-lib-vt -Dtarget=wasm32-freestanding -Doptimize=ReleaseSmall)
cp "$src/zig-out/bin/ghostty-vt.wasm" "$out"
ls -l "$out"
sha256sum "$out"
echo "Update NOTICE.md beside it if the tag's dependencies changed."
