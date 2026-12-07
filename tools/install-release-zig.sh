#!/bin/sh
set -eu
umask 077

if [ "$#" -ne 1 ]; then
  printf '%s\n' 'Usage: sh tools/install-release-zig.sh NEW_DIRECTORY' >&2
  exit 2
fi
case "$(uname -sm)" in
  'Linux x86_64') platform=x86_64-linux ;;
  'Darwin arm64') platform=aarch64-macos ;;
  *) printf '%s\n' 'The pinned compiler installer supports Linux x64 and Apple Silicon.' >&2; exit 2 ;;
esac
source_dir=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
pin=$(node -e '
  const { version, sha256 } = require(process.argv[1]);
  process.stdout.write(`${version} ${sha256[process.argv[2]]}`);
' "$source_dir/zig-release.json" "$platform")
version=${pin% *}
digest=${pin#* }

work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
archive=$work/zig.tar.xz
curl --fail --silent --show-error --location --proto '=https' \
  "https://ziglang.org/download/$version/zig-$platform-$version.tar.xz" \
  --output "$archive"
if [ "$platform" = x86_64-linux ]; then
  printf '%s  %s\n' "$digest" "$archive" | sha256sum --check --strict
else
  printf '%s  %s\n' "$digest" "$archive" | shasum -a 256 -c
fi
mkdir -m 700 -- "$1"
tar -xJf "$archive" --strip-components=1 -C "$1"
test "$("$1/zig" version)" = "$version"
