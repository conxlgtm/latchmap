#!/bin/sh
set -eu

if [ "$#" -ne 4 ]; then
  printf '%s\n' 'Usage: sh ci-check.sh BASELINE CANDIDATE GATE NEW_OUTPUT_DIRECTORY' >&2
  exit 2
fi

umask 077
mkdir -m 700 -- "$4"
latchmap compare --before "$1" --after "$2" --format json --out "$4/comparison.json"
latchmap check --input "$4/comparison.json" --gate "$3" --format json --out "$4/check.json"
