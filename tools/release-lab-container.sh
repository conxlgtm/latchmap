#!/bin/sh
set -eu

usage() {
  printf '%s\n' \
    'Usage: sh tools/release-lab-container.sh IMAGE BROWSER_CACHE EVIDENCE_DIR LANE REVISION BATCH' \
    'For performance-smoke only, append the absolute path of the approved local SSD scratch directory.' >&2
  exit 2
}
case "$#:${4-}" in
  7:performance-smoke) ;;
  6:performance-smoke) usage ;;
  6:*) ;;
  *) usage ;;
esac

fail() {
  printf '%s\n' "$1" >&2
  exit 1
}

check_bind_path() {
  case "$1" in
    *','* | *'"'*) fail 'A lab bind path cannot contain commas or double quotes.' ;;
  esac
}

scratch=''
control=''
cleanup() {
  if [ -n "$scratch" ]; then rm -rf --one-file-system -- "$scratch"; fi
  if [ -n "$control" ]; then rmdir -- "$control"; fi
}
trap cleanup EXIT

workspace=$(pwd -P)
browsers=$(CDPATH='' cd -- "$2" && pwd -P)
evidence=$(CDPATH='' cd -- "$3" && pwd -P)
for path in "$workspace" "$browsers" "$evidence"; do
  check_bind_path "$path"
done

run_container() {
  docker run --rm --pull never --init --network none --read-only --cap-drop ALL \
    --security-opt no-new-privileges --user "$(id -u):$(id -g)" \
    --tmpfs /tmp:rw,exec,nosuid,nodev,mode=1777 \
    --tmpfs /dev/shm:rw,nosuid,nodev,mode=1777 \
    --tmpfs /var/lib/postgresql/data:rw,noexec,nosuid,nodev,mode=0700 \
    --mount "type=bind,src=$workspace,dst=/workspace,readonly,bind-propagation=rprivate,bind-recursive=readonly" \
    --mount "type=bind,src=$browsers,dst=/browsers,readonly,bind-propagation=rprivate,bind-recursive=readonly" \
    --mount "type=bind,src=$evidence,dst=/evidence" \
    --env LATCHMAP_PACKAGE_SHA256 \
    "$@"
}

if [ "$4" != performance-smoke ]; then
  control=$(mktemp -d)
  check_bind_path "$control"
  run_container --mount "type=bind,src=$control,dst=/privacy-fence-control" \
    "$1" run "$4" "$5" "$6" /evidence
  exit
fi

case "$7" in
  /*) ;;
  *) fail 'The approved scratch path must be absolute.' ;;
esac
approved=$(CDPATH='' cd -- "$7" && pwd -P)
check_bind_path "$approved"
[ "$(uname -sm)" = 'Linux x86_64' ] && [ "$(id -u)" -ne 0 ] ||
  fail 'Performance smoke requires a non-root Linux x64 runner.'

if [ -n "${DOCKER_HOST:-}" ] && [ -z "${DOCKER_CONTEXT:-}" ]; then
  endpoint=$DOCKER_HOST
else
  endpoint=$(docker context inspect --format '{{.Endpoints.docker.Host}}' "$(docker context show)")
fi
case "$endpoint" in
  unix:///*) ;;
  *) fail 'Performance smoke requires a local Docker daemon.' ;;
esac
resources=$(docker info --format '{{.OSType}} {{.Architecture}} {{.CgroupVersion}} {{.MemTotal}}')

profile=$(python3 - "$approved" "$workspace" "$browsers" "$evidence" "$resources" <<'PY'
import json
import os
import shutil
import sys
from pathlib import Path
from subprocess import check_output

def overlaps(left, right):
    return left == right or left in right.parents or right in left.parents


def find_mount(path):
    return json.loads(check_output([
        "findmnt", "--json", "--nofsroot", "--target", str(path),
        "--output", "SOURCE,FSTYPE,UUID,MAJ:MIN,FSROOT,TARGET",
    ]))["filesystems"][0]


def volume_path(path, mount):
    return Path(mount["fsroot"]) / path.relative_to(mount["target"])


root = Path(sys.argv[1])
mount = find_mount(root)
location = volume_path(root, mount)
for item in map(Path, sys.argv[2:5]):
    other = find_mount(item)
    if overlaps(root, item) or (
        mount["maj:min"] == other["maj:min"] and overlaps(location, volume_path(item, other))
    ):
        sys.exit("Scratch must be separate from the workspace, browser cache, and evidence.")

os_type, arch, cgroup, memory = sys.argv[5].split()
if (os_type, arch, cgroup) != ("linux", "x86_64", "2") or int(memory) < 8 * 1024**3:
    sys.exit("Performance smoke requires local x64 Docker, cgroup v2, and 8 GiB of RAM.")
cpus = sorted(os.sched_getaffinity(0))[:4]
if len(cpus) != 4:
    sys.exit("Performance smoke requires four permitted CPUs.")

filesystem = mount["fstype"]
if filesystem not in ("ext4", "xfs", "btrfs"):
    sys.exit("Scratch must use ext4, XFS, or Btrfs on a local SSD.")


def local_ssd(device):
    if device.get("children"):
        return all(map(local_ssd, device["children"]))
    if device["type"] != "disk" or device["rota"] is not False:
        return False
    transport = device["tran"]
    if transport == "nvme":
        return Path("/sys/class/block", device["kname"], "device", "transport").read_text().strip() == "pcie"
    return transport in ("ata", "sata", "sas")


devices = [Path(mount["source"])]
if filesystem == "btrfs":
    uuid = mount["uuid"]
    if not uuid:
        sys.exit("Cannot identify the Btrfs scratch devices.")
    devices = [Path("/dev", item.name) for item in Path("/sys/fs/btrfs", uuid, "devices").iterdir()]
if not devices or not all(
    device.is_block_device() and all(map(local_ssd, json.loads(check_output([
        "lsblk", "--json", "--inverse", "--tree", "--output", "KNAME,TYPE,ROTA,TRAN", "--", str(device),
    ]))["blockdevices"]))
    for device in devices
):
    sys.exit("Scratch must use a local SSD.")
if shutil.disk_usage(root).free < 20 * 1024**3:
    sys.exit("Scratch must have at least 20 GiB free.")
print(",".join(map(str, cpus)), filesystem)
PY
)
cpus=${profile%% *}
filesystem=${profile#* }
scratch=$(mktemp -d "$approved/latchmap-performance.XXXXXXXX")
identity=$(stat -Lc '%d:%i' -- "$scratch")

run_container --cgroupns private --cpuset-cpus "$cpus" \
  --memory 8g --memory-swap 8g \
  --mount "type=bind,src=$scratch,dst=/benchmark-scratch,bind-recursive=disabled" \
  --entrypoint /bin/sh "$1" -ceu '
    /usr/bin/python3 - "$1" "$2" "$3" << "PY"
import os
import shutil
import sys
from pathlib import Path

cpus = set(map(int, sys.argv[1].split(",")))
if len(cpus) != 4 or os.sched_getaffinity(0) != cpus:
    sys.exit("The container does not have the required CPU set.")
cgroup = Path("/sys/fs/cgroup")
if Path("/proc/self/cgroup").read_text().strip() != "0::/":
    sys.exit("Performance smoke requires a private cgroup v2 root.")
if (cgroup / "memory.max").read_text().strip() != str(8 * 1024**3) or (
    cgroup / "memory.swap.max"
).read_text().strip() != "0":
    sys.exit("The container does not have an 8 GiB memory limit with no swap.")
interfaces = Path("/proc/net/dev").read_text().splitlines()[2:]
if [row.split(":")[0].strip() for row in interfaces] != ["lo"]:
    sys.exit("Performance smoke requires a loopback-only network.")
scratch = Path("/benchmark-scratch")
mounts = {row[1]: row[2:4] for line in Path("/proc/mounts").read_text().splitlines()
          if (row := line.split())}
if any(not os.statvfs(path).f_flag & os.ST_RDONLY for path in ("/", "/workspace", "/browsers")):
    sys.exit("The container root, workspace, and browser cache must be read-only.")
if any(mounts.get(path, [""])[0] != "tmpfs" for path in ("/tmp", "/dev/shm", "/var/lib/postgresql/data")):
    sys.exit("The container must use tmpfs for private temporary files.")
filesystem, flags = mounts.get(str(scratch), ("", ""))
meta = scratch.stat()
if (filesystem != sys.argv[3] or "rw" not in flags.split(",")
    or f"{meta.st_dev}:{meta.st_ino}" != sys.argv[2]
    or meta.st_uid != os.getuid() or meta.st_mode & 0o777 != 0o700
    or shutil.disk_usage(scratch).free < 20 * 1024**3):
    sys.exit("The container does not have the approved private SSD scratch mount.")
PY
    shift 3
    exec /usr/local/bin/node tools/release-run.ts "$@"
  ' sh "$cpus" "$identity" "$filesystem" run "$4" "$5" "$6" /evidence
