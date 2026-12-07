#!/bin/sh
set -eu

if [ "$#" -ne 6 ]; then
  printf '%s\n' 'Usage: sh tools/release-lab-container.sh IMAGE BROWSER_CACHE EVIDENCE_DIR LANE REVISION BATCH' >&2
  exit 2
fi

workspace=$(pwd -P)
browsers=$(cd -- "$2" && pwd -P)
evidence=$(cd -- "$3" && pwd -P)
control=$(mktemp -d)
trap 'rmdir -- "$control"' EXIT

docker run --rm --init --network none --read-only --cap-drop ALL \
  --security-opt no-new-privileges --user "$(id -u):$(id -g)" \
  --tmpfs /tmp:rw,exec,nosuid,nodev,mode=1777 \
  --tmpfs /dev/shm:rw,nosuid,nodev,mode=1777 \
  --mount "type=bind,src=$workspace,dst=/workspace,readonly" \
  --mount "type=bind,src=$browsers,dst=/browsers,readonly" \
  --mount "type=bind,src=$evidence,dst=/evidence" \
  --mount "type=bind,src=$control,dst=/privacy-fence-control" \
  --env LATCHMAP_PACKAGE_SHA256 \
  "$1" run "$4" "$5" "$6" /evidence
