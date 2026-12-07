#!/bin/sh
set -eu

if [ "$#" -ne 1 ]; then
  printf '%s\n' 'Usage: sh tools/install-release-strace.sh BIN_DIRECTORY' >&2
  exit 2
fi
if [ "$(uname -sm)" != 'Linux x86_64' ]; then
  printf '%s\n' 'Release strace requires Linux x64.' >&2
  exit 1
fi

scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
archive=$scratch/strace.deb
curl --fail --silent --show-error --location --proto '=https' \
  --output "$archive" \
  https://snapshot.debian.org/archive/debian/20250210T025228Z/pool/main/s/strace/strace_6.13%2Bds-1_amd64.deb
printf '%s  %s\n' 'cae290b67cf835350a2cde58ca332256fba475784b3e02a9a8677d73eaf47511' "$archive" |
  sha256sum --check --strict
dpkg-deb -x "$archive" "$scratch"
binary=$scratch/usr/bin/strace
version=$(LC_ALL=C "$binary" --version)
if [ "$(printf '%s\n' "$version" | head -n 1)" != 'strace -- version 6.13' ]; then
  printf '%s\n' 'Unexpected release strace version.' >&2
  exit 1
fi
mkdir -p -- "$1"
install -m 755 -- "$binary" "$1/strace"
