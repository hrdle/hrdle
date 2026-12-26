#!/bin/bash
# Builds Mozc's converter for a page, from Google's source, in a container, and
# puts it where the server embeds it from. Update NOTICE.md there if the commit's
# licenses changed.
# usage: build.sh [work dir]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
work=${1:-$HOME/.cache/pwt/mozc-src}
commit=0f6c4109512c6fec922b5ebbc64b3990c0100647
out=$work/out
dest=$here/../../backend/src/services/keyboard/mozc
mkdir -p "$work/cache" "$out"
[ -d "$work/src" ] || git clone -q https://github.com/google/mozc.git "$work/src"
[ "$(git -C "$work/src" rev-parse HEAD)" = "$commit" ] || git -C "$work/src" checkout -q "$commit"
src=$work/src/src
mkdir -p "$src/web"
cp "$here/BUILD.bazel" "$here/mozc_web.cc" "$src/web/"
grep -q 'name = "emsdk"' "$src/MODULE.bazel" || printf '\nbazel_dep(name = "emsdk", version = "7.0.5")\n' >> "$src/MODULE.bazel"
python3 "$here/patch.py" "$src"
docker build -q -t hrdle-mozc-build - <<'DOCKER'
FROM ubuntu:24.04
RUN apt-get update -qq && apt-get install -y -qq python3 pkg-config git curl unzip g++ gcc libibus-1.0-dev libglib2.0-dev qt6-base-dev libgl-dev >/dev/null
RUN curl -sSL -o /usr/local/bin/bazelisk https://github.com/bazelbuild/bazelisk/releases/download/v1.25.0/bazelisk-linux-amd64 && chmod +x /usr/local/bin/bazelisk
DOCKER
bazel() {
  docker run --rm --cpus 8 --memory 8g --user "$(id -u):$(id -g)" -e HOME=/cache -e USER=b \
    -v "$work/src:/mozc" -v "$work/cache:/cache" -v "$out:/out" -w /mozc/src hrdle-mozc-build bash -c "$1"
}
# The dictionary is the same bytes on every platform, so it is made by the ordinary build.
bazel 'bazelisk --output_user_root=/cache/bazel build data_manager/oss:mozc_dataset_for_oss --config oss_linux --config release_build --jobs 8 &&
  install -m 644 "$(bazelisk --output_user_root=/cache/bazel info bazel-bin --config oss_linux --config release_build 2>/dev/null)/data_manager/oss/mozc.data" /out/mozc.data'
bazel 'bazelisk --output_user_root=/cache/bazel build web:mozc_wasm --noenable_platform_specific_config --config compiler_gcc_like --define TARGET=wasm --config release_build --keep_going --jobs 8 &&
  B=$(readlink -f bazel-bin)/web && install -m 644 $B/mozc_web.js $B/mozc_web.wasm /out/'
for f in mozc_web.js mozc_web.wasm mozc.data; do gzip -9nc "$out/$f" > "$dest/$f.gz"; done
ls -l "$dest"
