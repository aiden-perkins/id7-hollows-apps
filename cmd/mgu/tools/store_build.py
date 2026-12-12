#!/usr/bin/env python3
"""Build a Store package using the head unit's SDK and pinned upstream tooling."""
import argparse
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import shutil
import sys
import tarfile
import tempfile
from urllib.request import Request, urlopen

sys.dont_write_bytecode = True
import upstream

UPSTREAM_COMMIT = '9b5e9cf8a49399939d51d3458fb29b6a3cec8346'
UPSTREAM_SHA256 = '153634148de77dfa88b21a3c7d9c1afd6d27ad528f932f79f98666e02dfeb150'
AUTOSTART_COMMIT = '71253d0424609c8fb1a47503fdaef4cd88ae403a'
AUTOSTART_SHA256 = 'f205bc309b24f4cb1eeb65bb1c063ea051b2e469687101c63d4c6dff72cd9e56'
INSPECTOR_COMMIT = '3fed1429b8f77b0b46d3aec0aec455f03296d4e8'
INSPECTOR_SHA256 = '030beb171513dde2f7329a5dfa2b7840dd298c5be8c14c1c9c634ca520f22e12'
VIEWER_SIGNALS_COMMIT = '71253d0424609c8fb1a47503fdaef4cd88ae403a'
VIEWER_SIGNALS_SHA256 = '952b0e2c5854dcf7bf4c9b3ab4f86a5a98328daff6c631abc6b60e62f3b67d98'
UPSTREAM_URL = 'https://codeload.github.com/cauliflowermossgrape/idrive7-apps/tar.gz/'


def fetch_upstream(work, app, viewer=False):
    newer_runtime = app in ('sol', 'trip_data')
    commit, checksum = (AUTOSTART_COMMIT, AUTOSTART_SHA256) if newer_runtime else (UPSTREAM_COMMIT, UPSTREAM_SHA256)
    if app == 'coding_inspector':
        commit, checksum = INSPECTOR_COMMIT, INSPECTOR_SHA256
    archive = work / 'upstream.tar.gz'
    digest = hashlib.sha256()
    request = Request(UPSTREAM_URL + commit, headers={'User-Agent': 'id7-hollows-apps-store-build'})
    print('Downloading upstream build tools at ' + commit, flush=True)
    with urlopen(request, timeout=60) as response, archive.open('wb') as target:
        while True:
            block = response.read(1024 * 1024)
            if not block:
                break
            digest.update(block)
            target.write(block)
    if digest.hexdigest() != checksum:
        raise RuntimeError('Upstream source archive checksum does not match the pinned revision')

    destination = work / 'upstream'
    prefix = 'idrive7-apps-' + commit + '/'
    directories = (('kit', 'tools'), ('kit', 'runtime'), ('kit', 'platform'))
    extra = {'apps/car_vitals/demo.js'}
    if app == 'coding_inspector':
        extra = {'LICENSE', 'apps/dtc_scanner/dtc_db.pack'}
    if app == 'sol':
        extra = {'LICENSE'} | {'apps/ambient_config/' + name for name in upstream.SOL_UPSTREAM_FILES}
    with tarfile.open(archive, 'r:gz') as source:
        for member in source:
            if member.name == prefix[:-1] and member.isdir():
                continue
            if not member.name.startswith(prefix):
                raise RuntimeError('Unexpected upstream archive root: ' + member.name)
            relative = PurePosixPath(member.name[len(prefix):])
            if relative.is_absolute() or '..' in relative.parts:
                raise RuntimeError('Unsafe upstream archive path: ' + member.name)
            if relative.parts[:2] not in directories and str(relative) not in extra:
                continue
            if member.isdir():
                continue
            if not member.isfile():
                raise RuntimeError('Unsupported upstream archive entry: ' + member.name)
            target = destination.joinpath(*relative.parts)
            target.parent.mkdir(parents=True, exist_ok=True)
            with source.extractfile(member) as content, target.open('wb') as output:
                shutil.copyfileobj(content, output)
    archive.unlink()
    if viewer:
        # Import just the fair native-call queue. The viewer's rendering and
        # diagnostic protocol modules keep their existing Store versions.
        url = 'https://raw.githubusercontent.com/cauliflowermossgrape/idrive7-apps/' + VIEWER_SIGNALS_COMMIT + '/kit/runtime/signals.js'
        request = Request(url, headers={'User-Agent': 'id7-hollows-apps-store-build'})
        with urlopen(request, timeout=60) as response:
            signals = response.read()
        if hashlib.sha256(signals).hexdigest() != VIEWER_SIGNALS_SHA256:
            raise RuntimeError('Viewer signals.js checksum does not match the pinned revision')
        (destination / 'kit' / 'runtime' / 'signals.js').write_bytes(signals)
    return destination


def main():
    root = Path(__file__).resolve().parents[3]
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('app', choices=sorted(
        path.name for path in (root / 'apps').iterdir() if (path / 'app.json').is_file()))
    args = parser.parse_args()
    if not os.environ.get('MGU_OUT'):
        parser.error('MGU_OUT must be set by the MGU Store build environment')
    output = Path(os.environ['MGU_OUT']).resolve()
    node = shutil.which('node')
    if not node:
        parser.error('The MGU Store build environment must provide Node.js')
    sdk = root / 'bmw-extracted' / 'oap-sdk'
    if not all((sdk / name).is_file() for name in ('index.js', 'package.json')):
        parser.error('The MGU Store must inject the head unit SDK at bmw-extracted/oap-sdk')
    spec = json.loads((root / 'apps' / args.app / 'app.json').read_text(encoding='utf-8'))
    if spec.get('id', args.app) != args.app:
        parser.error('App ID must match its directory name')

    with tempfile.TemporaryDirectory(prefix='mgu-store-upstream-') as temporary:
        tooling_app = 'coding_inspector' if spec.get('loggingId') == 'OACI' else args.app
        tooling = fetch_upstream(Path(temporary), tooling_app, viewer=spec.get('loggingId') == 'OA9E')
        upstream.build(argparse.Namespace(root=root, upstream=tooling, node=node, app=args.app))
        package = root / 'dist' / (args.app + '@' + spec['version'] + '.tgz')
        shutil.copyfile(package, output / package.name)
        print('Store package: ' + str(output / package.name), flush=True)


if __name__ == '__main__':
    main()
