#!/bin/sh
set -eu

if [ "$#" -ne 1 ]; then
  printf '%s\n' 'Usage: sh tools/install-release-scanner.sh BIN_DIRECTORY' >&2
  exit 2
fi

scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
archive=$scratch/gitleaks.tar.gz
curl --fail --silent --show-error --location --proto '=https' \
  --output "$archive" \
  https://github.com/gitleaks/gitleaks/releases/download/v8.30.1/gitleaks_8.30.1_linux_x64.tar.gz
printf '%s  %s\n' '551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb' "$archive" |
  sha256sum --check --strict
tar -xzf "$archive" -C "$scratch" gitleaks
mkdir -p -- "$1"
install -m 755 -- "$scratch/gitleaks" "$1/gitleaks"
