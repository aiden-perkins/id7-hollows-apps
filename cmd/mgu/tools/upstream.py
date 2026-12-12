"""Load upstream tools with local paths; retain no upstream implementation here."""
import argparse
import importlib.util
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

sys.dont_write_bytecode = True

SOL_UPSTREAM_FILES = ('ambient.js', 'lights.js', 'lin.js', 'others.js', 'scenes.js', 'strobe.js')

def app_source(args, app):
    local = args.root / 'apps' / app
    return local if (local / 'app.json').is_file() else args.upstream / 'apps' / app



def load_tool(upstream, name):
    directory = upstream / 'kit' / 'tools'
    sys.path.insert(0, str(directory))
    spec = importlib.util.spec_from_file_location('hollows_' + name, directory / (name + '.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def data_path(base, name):
    target = (base / name).resolve()
    if target == base.resolve() or base.resolve() not in target.parents:
        raise ValueError('App data path escapes its directory: ' + name)
    return target


def copy_app_data(source, target, spec):
    if not source.exists():
        return
    allowed = {'icon.png', 'doom.wasm', 'dtc_texts.js', 'dtc_db', 'dtc_db.pack'}
    allowed.update(item['file'] for item in spec.get('assets', []))
    for item in source.iterdir():
        if item.name not in allowed:
            raise ValueError('Unexpected app source override: ' + str(item))
        destination = target / item.name
        if item.is_dir():
            # The upstream packer reads unpacked data in preference to its .pack file.
            if destination.exists():
                shutil.rmtree(destination)
            shutil.copytree(item, destination)
        else:
            shutil.copy2(item, destination)


def write_readiness_table(app):
    readme = (app / 'README.md').read_text(encoding='utf-8')
    table = readme.partition('\n#### driving readiness\n')[2].lstrip()
    units = {'oilCds': '°F', 'coolantCds': '°F', 'transmission2': '°F', 'tyreTemp': '°F', 'ethanolPct': '%'}
    limits = {}
    for row in table.splitlines()[2:]:
        row = row.strip()
        if not row.startswith('|'):
            break
        try:
            _, key, unit, lower, red_when = (cell.strip() for cell in row.strip('|').split('|'))
            if key in limits or units.get(key) != unit:
                raise ValueError('Expected a unique display key with its documented unit')
            cutoff = re.fullmatch(r'(>=|≥|>)\s*(.+)', red_when)
            if not cutoff:
                raise ValueError('Red when must start with ≥ or >')
            number = float if unit == '%' else int
            low, high = number(lower), number(cutoff[2])
            red_at_limit = cutoff[1] != '>'
            if unit == '%' and not 0 <= low <= high <= 100:
                raise ValueError('Expected percentages between 0 and 100')
            if low > high or (low == high and red_at_limit):
                raise ValueError('Expected a nonempty ready range')
        except ValueError as error:
            raise ValueError(f'Invalid driving readiness row in Live Data Viewer README.md: {row}') from error
        limits[key] = {'readyFrom': low, 'redLimit': high, 'redAtLimit': red_at_limit}
    if limits.keys() != units.keys():
        raise ValueError('Live Data Viewer README.md must list driving readiness for ' + ', '.join(units))
    (app / 'readiness.js').write_text('module.exports = ' + json.dumps(limits, indent=4) + ';\n', encoding='utf-8')


class RuntimeOverlay:
    def __init__(self, root, upstream, enabled):
        self.root = root
        self.runtime = upstream / 'kit' / 'runtime'
        self.enabled = enabled
        self.patches = json.loads((root / 'cmd' / 'mgu' / 'patches' / 'runtime.json').read_text(encoding='utf-8'))

    def __getattr__(self, name):
        return getattr(shutil, name)

    def copy(self, source, destination, *args, **kwargs):
        source = Path(source)
        edits = [item for item in self.patches if source == self.runtime / item['file']] if self.enabled else []
        if not edits:
            return shutil.copy(source, destination, *args, **kwargs)
        text = source.read_text(encoding='utf-8')
        for edit in edits:
            before = edit['old'].replace('\r\n', '\n')
            after = edit['new'].replace('\r\n', '\n')
            if text.count(before) != 1:
                raise RuntimeError('Upstream changed; runtime patch needs review: ' + edit['file'])
            text = text.replace(before, after, 1)
        destination = Path(destination)
        destination.write_bytes(text.encode('utf-8'))
        if source.name == 'mgu.js':
            shutil.copy2(self.root / 'cmd' / 'mgu' / 'extensions' / 'runtime' / 'setting_units.js', destination.parent / 'setting_units.js')
        if source.name == 'display.js':
            shutil.copy2(self.root / 'cmd' / 'mgu' / 'extensions' / 'runtime' / 'swipe.js', destination.parent / 'swipe.js')
        return str(destination)


def build(args):
    module = load_tool(args.upstream, 'build')
    source = app_source(args, args.app)
    local = source == args.root / 'apps' / args.app
    spec = json.loads((source / 'app.json').read_text(encoding='utf-8'))
    spec.setdefault('id', args.app)
    module.ROOT = str(args.root)
    module.DIST = str(args.root / 'dist')
    module.SDK = str(args.root / 'bmw-extracted' / 'oap-sdk')
    module.KIT = str(args.upstream / 'kit')
    # Sol uses the newer stock runtime's background lifecycle and touch handling.
    module.shutil = RuntimeOverlay(args.root, args.upstream, local and args.app != 'sol')
    inspector = local and spec.get('loggingId') == 'OACI'
    if inspector:
        # The app's lists ARE the page. Keep its current tab lit while the kit
        # owns the sheet, including when the user reselects the active tab.
        module.shutil.patches.extend([
            {'file': 'display.js', 'old': 'this.sheet ? -1 : base.sel',
             'new': 'this.sheet ? (this.sheet.activeTab == null ? -1 : this.sheet.activeTab) : base.sel'},
            {'file': 'display.js', 'old': '    _openTab(i) {',
             'new': '    _openTab(i) {\n        if (this.sheet && this.sheet.switchTab) { this.sheet.switchTab(i); return; }'},
            {'file': 'display.js', 'old': "if (tilt === 'S') { this.sheetHead = false; this._focus(null);",
             'new': """if (tilt === 'S') { this.sheetHead = false; this._focus(null);
                    if (this.sheet.returnToList) this.sheet.returnToList();"""},
            # In the standard GPU layout the kit claims the canvas but only
            # routes tab touches. Its HMI controls remain outside this area.
            {'file': 'display.js', 'old': '    _touch(phase, x, y) {',
             'new': """    _touch(phase, x, y) {
        if (this.inspectorTouch && !this.sheet && this.place && !this.place.full && this.active()) {
            this.inspectorTouch(phase, x, y);
            return;
        }"""},
            # A visible rectangle can belong to another row by the time
            # the finger lifts. Let the sheet reject a stale tap before
            # the standard kit handles scrolling, tab presses and release.
            {'file': 'display.js', 'old': '            if (phase === 3 && this.dragging && !this.sheet)',
             'new': """            if (this.sheet && this.sheet.checkTouch) this.sheet.checkTouch(phase, x, y, key);
            if (phase === 3 && this.dragging && !this.sheet)"""},
            # Keep both endpoints of a long change visible when the label
            # leaves room. Preserve the kit's 40 px gap between columns.
            {'file': 'sheet.js',
             'old': 'const vw = row.value != null ? Math.min(560, r.textWidth(String(row.value), 26)) : 0;',
             'new': """const width = row.value != null ? r.textWidth(String(row.value), 26) : 0;
        const limit = width > 560 && String(row.value).includes('→')
            ? Math.max(560, right - x - 68 - r.textWidth(String(row.label), 28, row.color ? { font: 'bold' } : undefined)) : 560;
        const vw = Math.min(limit, width);"""},
            {'file': 'sheet.js', 'old': 'fit(r, row.value, 26, 560)', 'new': 'fit(r, row.value, 26, limit)'},
            # The shipped font atlas has a box at U+2192. Keep the fix local
            # to this app and use the same metrics for fitting and recording.
            {'file': 'record.js', 'old': "const fonts = require('./fonts');",
             'new': "const fonts = require('./fonts');\nconst inspectorText = require('../canvas-text');"},
            {'file': 'record.js', 'old': "const s = opts.literal ? String(str) : t(str), family = opts.font || 'label';",
             'new': """const s = inspectorText.display(opts.literal ? String(str) : t(str)), family = opts.font || 'label';
        if (s.includes('→')) return inspectorText.arrowText(this, s, x, y, size, c, opts);"""},
            {'file': 'record.js', 'old': 'const s = opts && opts.literal ? String(str) : t(str), f = fonts.get(',
             'new': "const s = inspectorText.display(opts && opts.literal ? String(str) : t(str)), f = fonts.get("},
        ])
    (args.root / 'out').mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='mgu-source-', dir=str(args.root / 'out')) as work:
        apps = Path(work) / 'apps'
        app = apps / args.app
        app.parent.mkdir(parents=True)
        shutil.copytree(source, app)
        if inspector:
            shutil.copy2(args.upstream / 'apps' / 'dtc_scanner' / 'dtc_db.pack', app)
            shutil.copy2(args.upstream / 'LICENSE', app / 'LICENSE')
        if local and args.app == 'data_logger':
            # Package the same readers and definitions, not an independently maintained fork.
            viewer = args.root / 'apps' / 'live_data_viewer'
            for name in ('definitions.js', 'bm3_catalog.js', 'trip_computer.js', 'fuel_math.js',
                         'model.js', 'services.js', 'diagnostic.js', 'storage.js'):
                shutil.copy2(viewer / name, app / name)
            trip = args.root / 'apps' / 'trip_data'
            (app / 'trip_data').mkdir()
            for name in ('sources.js', 'fuel.js', 'fuel_intervals.js', 'fuel_accounting.js', 'calculations.js', 'storage.js'):
                shutil.copy2(trip / name, app / 'trip_data' / name)
            viewer_spec = json.loads((viewer / 'app.json').read_text(encoding='utf-8'))
            spec['signals'] = viewer_spec['signals']
            trip_spec = json.loads((trip / 'app.json').read_text(encoding='utf-8'))
            for interface, permissions in trip_spec['signals'].items():
                target = spec['signals'].setdefault(interface, {})
                for member, access in permissions.items():
                    if member.startswith('_'):
                        target.setdefault(member, access)
                    else:
                        target[member] = ''.join(dict.fromkeys(target.get(member, '') + access))
            (app / 'app.json').write_text(json.dumps(spec, indent=2) + '\n', encoding='utf-8')
        # A Store-assigned alternate app ID retains the viewer's logging ID.
        if local and spec.get('loggingId') == 'OA9E':
            shutil.copy2(args.root / 'apps' / 'm850i_telemetry' / 'dme_identity.js', app)
            shutil.copy2(args.upstream / 'apps' / 'car_vitals' / 'demo.js', app / 'vitals_demo.js')
            write_readiness_table(app)
        if local and args.app == 'sol':
            ambient = args.upstream / 'apps' / 'ambient_config'
            for name in SOL_UPSTREAM_FILES:
                shutil.copy2(ambient / name, app / name)
            shutil.copy2(args.upstream / 'LICENSE', app / 'LICENSE')
        if not local:
            copy_app_data(args.root / 'apps' / args.app, app, spec)
        copy_app_data(args.root / 'bmw-extracted' / args.app, app, spec)
        module.APPS = str(apps)
        original_fetch = module.fetch_assets

        def stage_assets(directory, assets):
            # Upstream has written the package manifest here, before building either archive.
            if spec.get('mguInternet') is True:
                manifest = Path(module.DIST) / args.app / 'source' / 'package.json'
                package = json.loads(manifest.read_text(encoding='utf-8'))
                package['mguInternet'] = True
                manifest.write_text(json.dumps(package, indent=2) + '\n', encoding='utf-8')
            original_fetch(directory, assets)
            cache = args.root / 'apps' / args.app
            for asset in assets:
                destination = data_path(cache, asset['file'])
                destination.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(data_path(Path(directory), asset['file']), destination)

        def make_icon(icon_spec, output):
            icon = app / 'icon.png'
            if icon.exists():
                shutil.copy2(icon, output)
            else:
                subprocess.run([args.node, str(args.upstream / 'kit' / 'tools' / 'make_icon.js'),
                                icon_spec.get('iconGlyph', icon_spec['title'][:2]), output], check=True)

        module.fetch_assets = stage_assets
        module.make_icon = make_icon
        module.build(args.app)


def renderer_path(args, mode):
    if mode == 'none':
        return None
    module = load_tool(args.upstream, 'make_kit')
    want = module.source_hash()
    for directory in [args.root / 'out' / 'renderer', args.upstream / 'kit' / 'renderd' / 'prebuilt']:
        binary = directory / 'mgu-renderd'
        gate = directory / 'mgu-inputgate.so'
        if not binary.is_file() or not gate.is_file():
            continue
        checksum = directory / 'SOURCE_SHA256'
        fields = checksum.read_text(encoding='utf-8').split() if checksum.exists() else []
        if mode == 'stale' or (fields and fields[0] == want):
            if mode == 'stale':
                print('Using renderer without requiring a source match: ' + str(binary), file=sys.stderr)
            return str(binary)
    raise RuntimeError('No matching upstream renderer; use renderer build, kit --renderer stale, or kit --renderer none')


def renderer(args):
    module = load_tool(args.upstream, 'make_kit')
    want = module.source_hash()
    if args.operation == 'status':
        print('source:', want)
        print('matching prebuilt:', renderer_path(args, 'matching'))
        return
    output = args.root / 'out'
    output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='mgu-renderer-', dir=str(output)) as work:
        directory = Path(work) / 'renderd'
        shutil.copytree(args.upstream / 'kit' / 'renderd', directory)
        module.RENDERD = str(directory)
        module.BUILT = str(directory / 'build' / 'mgu-renderd')
        ok, log = module.docker_build()
        print(log, end='')
        if not ok:
            raise RuntimeError('Upstream renderer build failed')
        module.RENDERD = str(args.upstream / 'kit' / 'renderd')
        if module.source_hash() != want:
            raise RuntimeError('Upstream renderer source changed during build; output not published')
        prebuilt = output / 'renderer'
        prebuilt.mkdir(parents=True, exist_ok=True)
        for name in ['mgu-renderd', 'mgu-inputgate.so']:
            shutil.copy2(directory / 'build' / name, prebuilt / name)
        (prebuilt / 'SOURCE_SHA256').write_text(want + '\n', encoding='utf-8')
        print('Renderer output:', prebuilt)


def kit(args):
    module = load_tool(args.upstream, 'make_kit')
    selected = renderer_path(args, args.renderer)
    output = args.root / 'out'
    output.mkdir(parents=True, exist_ok=True)

    class BuildProcess:
        @staticmethod
        def run(command, **kwargs):
            if len(command) != 5 or Path(command[1]).name != 'build.py' or command[2:4] != ['--language', 'en'] or command[-1] not in args.apps:
                raise RuntimeError('Upstream kit build interface changed; adapter needs review')
            build(argparse.Namespace(root=args.root, upstream=args.upstream, node=args.node, app=command[-1]))
            return subprocess.CompletedProcess(command, 0)

    with tempfile.TemporaryDirectory(prefix='mgu-kit-', dir=str(output)) as work:
        # The kit tool reads manifests here; implementation stays in upstream.
        for app in args.apps:
            source = app_source(args, app) / 'app.json'
            destination = Path(work) / 'apps' / app / 'app.json'
            destination.parent.mkdir(parents=True)
            shutil.copy2(source, destination)
        module.ROOT = work
        module.DIST = str(args.root / 'dist')
        module.DEPLOY = str(args.upstream / 'deploy')
        module.pick_renderer = lambda: selected
        module.subprocess = BuildProcess()
        previous = sys.argv
        try:
            sys.argv = [str(args.upstream / 'kit' / 'tools' / 'make_kit.py')] + args.apps
            module.main()
        finally:
            sys.argv = previous

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, required=True)
    parser.add_argument('--upstream', type=Path, required=True)
    parser.add_argument('--node', default='node')
    commands = parser.add_subparsers(dest='command', required=True)
    build_parser = commands.add_parser('build')
    build_parser.add_argument('app')
    commands.add_parser('fonts')
    kit_parser = commands.add_parser('kit')
    kit_parser.add_argument('--renderer', choices=['matching', 'stale', 'none'], default='matching')
    kit_parser.add_argument('apps', nargs='+')
    renderer_parser = commands.add_parser('renderer')
    renderer_parser.add_argument('operation', choices=['status', 'build'])
    path_parser = commands.add_parser('renderer-path')
    path_parser.add_argument('mode', choices=['matching', 'stale', 'none'])
    args = parser.parse_args()
    args.root = args.root.resolve()
    args.upstream = args.upstream.resolve()
    if args.command == 'build':
        build(args)
    elif args.command == 'kit':
        kit(args)
    elif args.command == 'renderer':
        renderer(args)
    elif args.command == 'renderer-path':
        print(renderer_path(args, args.mode) or '')
    elif args.command == 'fonts':
        module = load_tool(args.upstream, 'bake_fonts')
        module.OUT = str(args.root / 'out' / 'fonts')
        module.main()


if __name__ == '__main__':
    main()
