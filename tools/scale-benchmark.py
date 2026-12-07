#!/usr/bin/env python3
"""Measure the pinned synthetic scale workloads in a fresh private directory."""

import argparse
import hashlib
import json
import os
import platform
import re
import shutil
import statistics
import subprocess
import sys
import tempfile
import time
from datetime import UTC, datetime
from pathlib import Path


GIB = 1024**3
CGROUP = Path('/sys/fs/cgroup')
WORKER = Path(__file__).with_name('scale-run.ts')
MAX_RSS = 2 * GIB
MAX_SCRATCH = 8 * GIB
SAMPLE_SECONDS = 0.05


def timestamp():
    return datetime.now(UTC).isoformat(timespec='milliseconds').replace('+00:00', 'Z')


def pairs(path):
    return {key: int(number) for key, number in
            (line.split() for line in path.read_text().splitlines())}


def file_sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def tree_bytes(root):
    total = 0
    for base, _, files in os.walk(root):
        for name in files:
            try:
                total += (Path(base) / name).stat().st_size
            except FileNotFoundError:
                pass
    return total


def output(*cmd):
    return subprocess.check_output(cmd, text=True).strip()


def mount_for(root):
    matches = []
    for row in Path('/proc/mounts').read_text().splitlines():
        _, target, filesystem, *_ = row.split()
        mount = Path(re.sub(r'\\([0-7]{3})', lambda escape: chr(int(escape[1], 8)), target))
        if root.is_relative_to(mount):
            matches.append((mount, filesystem))
    return max(matches, key=lambda entry: len(entry[0].parts))


def reference(root, required):
    affinity = sorted(os.sched_getaffinity(0))
    mount, filesystem = mount_for(root)
    memory_max = (CGROUP / 'memory.max').read_text().strip()
    swap_max = (CGROUP / 'memory.swap.max').read_text().strip()
    net = Path('/proc/net/dev').read_text().splitlines()[2:]
    reserve = shutil.disk_usage(root).free
    cpuinfo = Path('/proc/cpuinfo').read_text()
    model = re.search(r'^model name\s*:\s*(.+)$', cpuinfo, re.M)
    system = platform.system()
    cpu_max = (CGROUP / 'cpu.max').read_text().strip()
    quota, period = cpu_max.split()
    checkout = Path(__file__).resolve().parent.parent
    separate_volume = (mount != Path('/') and not mount.is_relative_to('/tmp')
                       and not checkout.is_relative_to(mount) and not mount.is_relative_to(checkout))
    interfaces = [row.split(':')[0].strip() for row in net]
    node = output('node', '-v')
    if required:
        assert system == 'Linux' and platform.machine() == 'x86_64'
        assert len(affinity) == 4 and (quota == 'max' or int(quota) >= 4 * int(period))
        assert memory_max == str(8 * GIB) and swap_max == '0'
        assert separate_volume and filesystem in ('ext4', 'xfs', 'btrfs') and reserve >= 20 * GIB
        assert interfaces == ['lo']
        assert node == 'v' + json.loads((checkout / 'package.json').read_text())['engines']['node']
    return {
        'platform': system, 'kernel': platform.release(), 'machine': platform.machine(),
        'model': model.group(1) if model else None, 'cpuAffinity': affinity,
        'cpuMax': cpu_max,
        'cpuGovernor': [governor.read_text().strip() if governor.exists() else None
                        for governor in (Path(f'/sys/devices/system/cpu/cpu{cpu}/cpufreq/scaling_governor')
                                         for cpu in affinity)],
        'memoryMax': memory_max, 'swapMax': swap_max,
        'filesystem': filesystem, 'mountpoint': str(mount), 'initialFreeBytes': reserve,
        'separateVolume': separate_volume,
        'node': node, 'sqlite': output('node', '-p', 'process.versions.sqlite'),
        'python': platform.python_version(), 'sampleSeconds': SAMPLE_SECONDS,
        'interfaces': interfaces,
    }


def run(root, mode, count, name, limit, source=None, override=None,
        watched_scratch=None, preload=None, trace=None):
    dest = root / name
    dest.mkdir(mode=0o700)
    scratch = watched_scratch or (dest / 'scratch')
    scratch.mkdir(mode=0o700, exist_ok=True)
    argv = ['node', '--max-old-space-size=1024']
    if preload:
        argv += ['--import', preload]
    argv += [str(WORKER), mode, str(count), str(dest)]
    if source:
        argv.append(str(source))
    if override:
        argv.append(override)
    launched = argv if trace is None else [
        'strace', '-Dffyqq', '-s', '0', '-e', 'status=failed',
        '-e', 'trace=write,writev,pwrite64,pwritev,pwritev2,fallocate,ftruncate',
        '-o', str(trace), *argv,
    ]
    before_cpu = pairs(CGROUP / 'cpu.stat')
    high = 0
    peak_cache = 0
    start_cache = pairs(CGROUP / 'memory.stat')['file']
    children = set()
    start = time.monotonic()
    exceeded = False
    with (dest / 'stdout').open('wb') as stdout, (dest / 'stderr').open('wb') as stderr:
        process = subprocess.Popen(launched, env={**os.environ, 'TMPDIR': str(scratch)},
                                   stdin=subprocess.DEVNULL, stdout=stdout, stderr=stderr,
                                   start_new_session=True)
        try:
            while True:
                high = max(high, tree_bytes(scratch) + sum(
                    tree_bytes(path) for path in dest.glob('.pending-*')))
                peak_cache = max(peak_cache, pairs(CGROUP / 'memory.stat')['file'])
                for path in Path(f'/proc/{process.pid}/task').glob('*/children'):
                    try:
                        for child in path.read_text().split():
                            if trace is None or Path(f'/proc/{child}/comm').read_text().strip() != 'strace':
                                children.add(child)
                    except FileNotFoundError:
                        pass
                waited, status, usage = os.wait4(process.pid, os.WNOHANG)
                now = time.monotonic()
                if waited:
                    process.returncode = os.waitstatus_to_exitcode(status)
                    break
                if now - start >= limit:
                    exceeded = True
                    os.killpg(process.pid, 9)
                time.sleep(SAMPLE_SECONDS)
        except BaseException:
            os.killpg(process.pid, 9)
            _, status, _ = os.wait4(process.pid, 0)
            process.returncode = os.waitstatus_to_exitcode(status)
            raise
    elapsed = now - start
    after_cpu = pairs(CGROUP / 'cpu.stat')
    raw_path = dest / ('stdout' if process.returncode == 0 else 'stderr')
    try:
        data = json.loads(raw_path.read_bytes())
    except (ValueError, UnicodeError):
        data = {'status': 'missing', 'diagnosticBytes': raw_path.stat().st_size}
    if data.get('status') == 'complete' and not mode.startswith('prepare'):
        for artifact in data['outputs']:
            path = dest / 'published' / artifact['name']
            assert path.stat().st_size == artifact['bytes']
            assert path.stat().st_mode & 0o077 == 0
            assert file_sha(path) == artifact['sha256']
    result = {
        'run': name, 'workload': mode, 'argv': argv, 'count': count,
        'status': process.returncode, 'exceededTime': exceeded, 'wallSeconds': round(elapsed, 3),
        'userSeconds': round(usage.ru_utime, 3), 'systemSeconds': round(usage.ru_stime, 3),
        'peakRssBytes': usage.ru_maxrss * 1024, 'childProcessesObserved': len(children),
        'scratchHighWaterBytes': high, 'fileCacheStartBytes': start_cache,
        'sampledFileCachePeakBytes': peak_cache,
        'throttledMicros': after_cpu.get('throttled_usec', 0) - before_cpu.get('throttled_usec', 0),
        'published': (dest / 'published').is_dir(), 'scratchResidueBytes': tree_bytes(scratch),
        'data': data,
    }
    if data.get('events') is not None:
        result['eventsPerSecond'] = round(data['events'] / elapsed)
    return result


def physical_disk(root, disk, count, source):
    disk = disk.resolve()
    mount, filesystem = mount_for(disk)
    info = disk.stat()
    usage = shutil.disk_usage(disk)
    assert mount == disk and filesystem == 'tmpfs' and disk.is_dir()
    assert info.st_uid == os.geteuid() and info.st_mode & 0o077 == 0
    assert not disk.is_relative_to(root) and not root.is_relative_to(disk)
    assert not any(disk.iterdir()) and usage.total == 2 * 1024**2 and usage.free > 0
    version = output('strace', '--version').splitlines()[0]
    assert version == 'strace -- version 6.13'
    # Keep trace bytes private. Retain only errors on the approved mount.
    with tempfile.TemporaryDirectory(prefix='.disk-trace-', dir=root) as directory:
        result = run(root, 'b3', count, 'physical-enospc', 15, source=source,
                     watched_scratch=disk, trace=Path(directory) / 'calls')
        no_space = 0
        for trace_file in Path(directory).glob('calls.*'):
            with trace_file.open(encoding='utf-8', errors='replace') as trace_log:
                no_space += sum(f'<{disk}/' in line and ' = -1 ENOSPC ' in line
                                for line in trace_log)
    result['physicalDisk'] = {'filesystem': filesystem, 'capacityBytes': usage.total,
                              'initialFreeBytes': usage.free, 'strace': version.rsplit(' ', 1)[1],
                              'enospcCalls': no_space}
    return result


def success(result, limit):
    assert result['status'] == 0 and result['data']['status'] == 'complete', result
    assert result['published'] and not result['exceededTime'], result
    assert result['wallSeconds'] <= limit and result['peakRssBytes'] <= MAX_RSS, result
    assert result['scratchHighWaterBytes'] <= MAX_SCRATCH and result['scratchResidueBytes'] == 0, result
    assert result['childProcessesObserved'] == 0, result


def failure(result, code, status):
    assert not result['published'] and result['scratchResidueBytes'] == 0, result
    assert result['status'] == status and result['data'].get('code') == code, result


def summarize(runs):
    measured = runs[1:]
    return {field: {'median': statistics.median(row[field] for row in measured),
                    'max': max(row[field] for row in measured)}
            for field in ('wallSeconds', 'peakRssBytes', 'scratchHighWaterBytes', 'eventsPerSecond')}


def stable_outputs(data):
    # The receipt inside assessment.json varies by run.
    return [item for item in data['outputs'] if item['name'] != 'assessment.json']


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory', type=Path, help='New directory on the reference SSD')
    parser.add_argument('--revision')
    parser.add_argument('--smoke', action='store_true')
    parser.add_argument('--require-reference', action='store_true')
    parser.add_argument('--low-disk', type=Path, help='Separate empty private tmpfs of 2 MiB')
    args = parser.parse_args()
    required = args.require_reference or not args.smoke
    assert not required or re.fullmatch(r'[0-9a-f]{40}', args.revision or ''), (
        'Supply the exact tested revision')
    if required:
        assert output('git', 'rev-parse', 'HEAD') == args.revision
        assert not output('git', '--no-optional-locks', 'status', '--porcelain=v1', '--untracked-files=normal')
    root = args.directory.resolve()
    os.umask(0o077)
    root.mkdir(mode=0o700)
    rows = root / 'runs.ndjson'

    def log(value):
        line = json.dumps(value, sort_keys=True, separators=(',', ':'))
        with rows.open('a', encoding='utf-8') as stream:
            stream.write(line + '\n')
            stream.flush()
            os.fsync(stream.fileno())
        print(line, flush=True)

    def sample(*arguments, **keywords):
        result = run(root, *arguments, **keywords)
        log(result)
        return result

    started = timestamp()
    log({'revision': args.revision, 'reference': reference(root, required), 'smoke': args.smoke,
         'requiredReference': required, 'clock': 'monotonic', 'processAccounting': 'wait4',
         'startedAt': started, 'command': ['python3', __file__, *sys.argv[1:]]})
    n = 128 if args.smoke else 1_000_000
    mixed_sizes = [n] if args.smoke else [10_000, 100_000, n]
    fixtures = {}
    for kind, size in [('b2', n)] + [('b3', count) for count in mixed_sizes]:
        name = f'fixture-{kind}-{size}'
        prepared = sample(f'prepare-{kind}', size, name, 1200)
        assert prepared['status'] == 0, prepared
        fixture = root / name
        assert file_sha(fixture / 'inventory.ndjson') == prepared['data']['sha256']
        fixtures[kind, size] = fixture, prepared['data']
    large, _ = fixtures['b3', n]
    failure(sample('b3', n, 'forced-row-limit', 15, source=large, override='rows'), 'MAX_ROWS', 3)
    failure(sample('b3', n, 'forced-scratch-limit', 15, source=large, override='scratch'),
            'INVENTORY_SCRATCH_LIMIT', 3)
    plans = [('b1-planned', n, 600, None), ('b1-emergency', n, 600, None),
             ('b1-constructed', n, 600, None),
             ('b2-cohort', n, 900, None), ('b2-stream', n, 900, fixtures['b2', n])]
    plans += [('b3', size, 1200, fixtures['b3', size]) for size in mixed_sizes]
    verified = {}
    for mode, size, limit, fixture in plans:
        trials = []
        for i in range(1 if args.smoke else 4):
            result = sample(mode, size, f'{mode}-{size}-{i}', limit,
                            source=fixture[0] if fixture else None)
            success(result, limit)
            data = result['data']
            if fixture:
                assert data['inputs']['stream']['sha256'] == fixture[1]['sha256']
                assert data['inputs']['stream']['rows'] == fixture[1]['rows']
            key = (mode, size)
            if key not in verified:
                verified[key] = data
            reference_data = verified[key]
            for field in ('inputs', 'forecast', 'assessment', 'events'):
                assert data.get(field) == reference_data.get(field), result
            assert stable_outputs(data) == stable_outputs(reference_data), result
            trials.append(result)
        if not args.smoke:
            log({'summary': mode, 'count': size, 'timed': 3, 'metrics': summarize(trials)})
    plan = verified['b1-planned', n]['forecast']['decisionDigest']
    assert verified['b2-cohort', n]['forecast']['decisionDigest'] == plan
    assert verified['b2-stream', n]['forecast']['decisionDigest'] == plan
    assert verified['b2-cohort', n]['outputs'] == verified['b2-stream', n]['outputs']
    if not args.smoke:
        small, _ = fixtures['b3', mixed_sizes[0]]
        assert args.low_disk
        physical = physical_disk(root, args.low_disk, mixed_sizes[0], small)
        log(physical)
        failure(physical, 'INVENTORY_SCRATCH_LIMIT', 3)
        assert physical['physicalDisk']['enospcCalls'] > 0
        hook = root / 'interrupt.mjs'
        hook.write_text("import { subscribe } from 'node:diagnostics_channel';\n"
                        "let inserted = 0;\n"
                        "subscribe('sqlite.db.query', ({sql}) => {\n"
                        "  if (sql.trimStart().startsWith('INSERT INTO records') && ++inserted === 330)\n"
                        "    process.kill(process.pid, 'SIGINT');\n"
                        "});\n")
        failure(sample('b3', mixed_sizes[0], 'interrupted', 15, source=small, preload=str(hook)), 'interrupted', 130)
    restarted = sample('b3', mixed_sizes[0], 'restart', 1200, source=fixtures['b3', mixed_sizes[0]][0])
    success(restarted, 1200)
    for field in ('inputs', 'forecast', 'assessment', 'events'):
        assert restarted['data'][field] == verified['b3', mixed_sizes[0]][field]
    assert stable_outputs(restarted['data']) == stable_outputs(verified['b3', mixed_sizes[0]])
    log({'status': 'complete', 'smoke': args.smoke, 'endedAt': timestamp(),
         'cgroupMemoryPeakBytes': int((CGROUP / 'memory.peak').read_text())})


if __name__ == '__main__':
    main()
