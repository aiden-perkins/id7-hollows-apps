"""Compile read-only layout metadata and the public Expert name index offline.

Input is a private summary from the BMW file reader, two independent local
identification reports and the CC0 OpenCAFDMap compatibility tables. Never
package a vehicle order, NCD, software payload, VIN, coding rule or identifier
unique to a car. Only public names with a matching group layout are candidates.
"""
import argparse
import base64
from collections import defaultdict
import gzip
import hashlib
import importlib.util
import json
from pathlib import Path
import re
import tempfile

OCM = '76550928254328f60bf3a98bf2a80eb68fe26751'
# The archived pairs include a copy without the signature group. It is
# optional on an explicit out-of-range response only, never on a timeout.
OPTIONAL = {'CAFD_00003E52_008_010_064': '3016', 'CAFD_000040F9_013_005_023': '3115'}

# The new 4224 Broadcast layout prepends five functions (four bytes).
# All 21 old spans then recur at +4. The TV region field moved to byte 10.
# Byte 6 now contains the traffic program and HD switches. Leave their
# coordinates inspectable without attaching the old TV region choices.
REJECTED_NAMES = {
    ('CAFD_00004224_018_002_161', '3002', '170257c167bf8a60', 6, 6, 0x0F, 'TUNER_TV_REGION'),
}


def require(ok, detail):
    if not ok:
        raise ValueError(detail)


def read_json(file):
    return json.loads(file.read_text(encoding='utf-8-sig'))


def fingerprint(group):
    # OpenCAFDMap's layout_hash. Include every field, including unnamed
    # ones. Matching an index or a byte number alone is not sufficient.
    keys = [f"{f['start']}:{f['end']}:{int(f['mask'], 16):08b}b" for f in group['functions']]
    return hashlib.md5(';'.join(keys).encode('ascii')).hexdigest()[:16]


def public_names(folder, family, tree):
    name = 'definitions/untrimmed/' + family + '.tsv.gz'
    path = folder / name
    if not path.exists():
        path = folder / name.replace('/', '-')
    data = path.read_bytes()
    git_blob = b'blob %d\0' % len(data) + data
    require(hashlib.sha1(git_blob).hexdigest() == tree[name], name + ' differs from pinned public data')
    groups, rows = {}, defaultdict(dict)
    for line in gzip.decompress(data).decode('utf-8-sig').splitlines():
        if line.startswith('#') or not line:
            continue
        kind, group, layout, start, end, mask, value, label, *_ = line.split('\t')
        if not label.strip() or len(label) > 96 or not label.isprintable():
            continue
        if kind == 'G':
            groups[group, layout] = label
        if kind in ('F', 'V') and re.fullmatch('[01]{8}b', mask):
            key = group, layout, int(start), int(end), int(mask[:-1], 2)
            rows[key][value] = label
    return groups, rows


def assignment_digest(choice, width):
    # The stock reader already hashes long arrays as uppercase hex text.
    # Preserve exactly that convention even for 00 or leading zero bytes.
    if 'hex' in choice:
        value = choice['hex']
        require(len(value) == width * 2 and re.fullmatch('[0-9A-F]+', value), 'Invalid assignment width')
        raw = hashlib.sha256(value.encode('ascii')).digest()
    else:
        require(choice['bytes'] == width and re.fullmatch('[0-9a-f]{64}', choice['hexSha256']),
                'Invalid assignment digest')
        raw = bytes.fromhex(choice['hexSha256'])
    return base64.b64encode(raw).decode('ascii')


def series_conditions(folder):
    # The layout and both passes through the series conditions must come
    # from the same reader run. The indices are local to those exact files.
    files = {f['file']: f['sha256'] for f in read_json(folder / 'manifest.json')['files']}
    result = {}
    for name in ('layouts.jsonl', 'g015-conditions.jsonl', 'g015-additional-conditions.jsonl'):
        data = (folder / name).read_bytes()
        require(hashlib.sha256(data).hexdigest() == files[name], name + ' differs from reader manifest')
        if name != 'layouts.jsonl':
            for line in data.decode('utf-8-sig').splitlines():
                item = json.loads(line)
                key = item['cafd'], item['group']
                require(key not in result, 'Duplicate series evidence ' + str(key))
                result[key] = item['fields']
    return result


def never_selected(condition):
    # A stored code can have several aliases. Only literal false() for
    # every alias is evidence of exclusion. No evaluation of equipment,
    # fallbacks, variable expressions or other vehicle series is implied.
    if condition.get('calculated'):
        return set()
    excluded = set(condition.get('false', []))
    for name in ('true', 'other', 'empty', 'noBool', 'notTaggedG015', 'defaultTags'):
        excluded.difference_update(condition.get(name, []))
    excluded.difference_update(r['choice'] for r in condition.get('references', []))
    return excluded


def match_group(group, names, rows, conditions):
    gid, layout = group['group'], fingerprint(group)
    fields, positions = [], []
    require(len(group['functions']) == len(conditions), 'Misaligned series evidence on ' + gid)
    for i, (f, condition) in enumerate(zip(group['functions'], conditions)):
        require(f['i'] == i == condition['i'], 'Mismatched function index on ' + gid)
        start, end, mask = f['start'], f['end'], int(f['mask'], 16)
        require(0 <= start <= end < group['units'] and 0 < mask <= 255, gid)
        require(start == end or mask == 255, 'Cannot interpret a masked byte array')
        maximum = mask // (mask & -mask)
        require(not (maximum & (maximum + 1)), 'Non-contiguous mask on ' + gid)
        if start == end:
            require(all(int(c['hex'], 16) <= maximum for c in f['choices']), 'Code exceeds mask on ' + gid)
        # Unordered membership only. No BMW defaults, condition expressions,
        # assignment ordering or raw arrays. Check the entire multi-byte value.
        excluded = never_selected(condition)
        ordered = sorted((assignment_digest(c, end - start + 1), {c['i'], *c.get('also', [])} <= excluded)
                         for c in f['choices'])
        checks = [digest for digest, _ in ordered]
        require(len(checks) == len(set(checks)), 'Duplicate assignment on ' + gid)
        position = [start, end, mask, len(checks), checks]
        flags = ''.join('1' if skip else '0' for _, skip in ordered)
        if '1' in flags:
            position.append(flags)
        positions.append(position)
        labels = rows.get((gid, layout, start, end, mask), {})
        if '' not in labels or (group['cafd'], gid, layout, start, end, mask, labels['']) in REJECTED_NAMES:
            continue
        # Keep vectors inspectable, with no assumed byte order or scalar
        # interpretation. Never export raw private conditional alternatives.
        values = {}
        if start == end:
            for choice in f.get('choices', []):
                code = choice.get('hex', '')
                if code in labels and re.fullmatch('[0-9A-F]{2}', code) and int(code, 16) <= mask // (mask & -mask):
                    values[int(code, 16)] = labels[code]
        fields.append([start, end, mask, labels[''], values])
    return [gid, names.get((gid, layout)) or names.get((gid, '*')), layout, fields, positions]


def compile_catalog(args):
    index = read_json(args.tree)
    require(index['sha'] == OCM and not index.get('truncated'), 'Wrong OpenCAFDMap revision')
    tree = {entry['path']: entry['sha'] for entry in index['tree']}
    conditions = series_conditions(args.layouts)
    groups = defaultdict(list)
    for line in (args.layouts / 'layouts.jsonl').read_text(encoding='utf-8-sig').splitlines():
        item = json.loads(line)
        groups[item['cafd']].append(item)
    summaries = {r['cafd']: r for r in read_json(args.layouts / 'layout-summary.json')['revisions']}
    inventory = sorted(args.reports.glob('vehicle-inventory-*.json'))
    require(len(inventory) >= 2, 'Two identification reports required')
    readings = [{e['addr']: e['sgbd'] for e in read_json(file)['identification']['units']} for file in inventory]
    variants, profiles, total, coordinates = {}, [], 0, 0
    with tempfile.TemporaryDirectory(dir=args.out.parent) as temporary:
        for source in read_json(args.layouts / 'sources.json')['revisions']:
            cafd = source['cafd']
            require(re.fullmatch(r'CAFD_[0-9A-F]{8}_[0-9]{3}_[0-9]{3}_[0-9]{3}', cafd), 'Invalid revision')
            require(summaries[cafd]['headerMatch'] and source['istaByteIdentical'], cafd)
            names, rows = public_names(args.names, cafd[5:13], tree)
            addresses = []
            for unit in source['svt']:
                address, module = int(unit['address'], 16), unit['baseVariant']
                sgbd = readings[0][address]
                require(0 <= address < 0xDF and re.fullmatch('[A-F0-9]{6}', sgbd) and
                        all(r.get(address) == sgbd for r in readings), 'Unconfirmed module address')
                require(re.fullmatch('[A-Za-z0-9_]+', module), 'Invalid variant')
                require(variants.setdefault(address, [sgbd, module]) == [sgbd, module], 'Conflicting module')
                addresses.append(address)
            blocks, entries, identity = [], [], None
            require(len(groups[cafd]) == summaries[cafd]['groups'], 'Incomplete layout')
            for g in groups[cafd]:
                require(g['layout'] == 'BYTE' and 0 < g['units'] <= 252, 'Unsupported group')
                gid = g['group']
                did = int(gid, 16)
                require(0x3000 <= did < 0x4000 and did not in [b[0] for b in blocks], 'Invalid block ' + gid)
                block = [did, g['units']]
                if g['class'] == 'USER':
                    entry = match_group(g, names, rows, conditions.pop((cafd, gid)))
                    entries.append(entry)
                    total += len(entry[3])
                    coordinates += len(entry[4])
                elif g['functions'][0]['name'] == 'CAF_ID':
                    require(g['units'] == 8 and identity is None, 'Invalid identity')
                    identity = did
                elif OPTIONAL.get(cafd) == gid:
                    require(g['functions'][0]['name'] == 'SIGNATURE', 'Unexpected optional block')
                    block.append(True)
                blocks.append(block)
            require(identity and addresses, 'Incomplete profile')
            profiles.append([cafd, sorted(addresses), identity, blocks])
            (Path(temporary) / (cafd + '.json')).write_text(json.dumps(entries, separators=(',', ':')), encoding='utf-8')
        require(not conditions, 'Unmatched series conditions')
        spec = importlib.util.spec_from_file_location('pack_data', args.kit / 'tools' / 'pack_data.py')
        pack = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(pack)
        pack.pack(temporary, str(args.out / 'expert-names.pack'))
    header = ("'use strict';\n// Generated by cmd/mgu/tools/inspector_catalog.py. Address + SGBD select\n"
              "// candidates only. Require an exact CAF_ID before reading coding groups.\n")
    lines = [header, 'const variants = {']
    for addr, (sgbd, name) in sorted(variants.items()):
        lines.append(f"    0x{addr:02X}: ['{sgbd}', '{name}'],")
    lines += ['};', '', 'const profiles = [']
    for cafd, addresses, identity, blocks in sorted(profiles):
        locations = ', '.join('0x%02X' % a for a in addresses)
        lines.append(f"    {{ cafd: '{cafd}', addresses: [{locations}], identityDid: 0x{identity:04X}, blocks: [")
        data = ['[0x%04X, %d%s]' % (b[0], b[1], ', true' if len(b) == 3 else '') for b in blocks]
        for i in range(0, len(data), 6):
            lines.append('        ' + ', '.join(data[i:i+6]) + ',')
        lines.append('    ] },')
    lines.extend(['];', '', 'module.exports = { variants, profiles };', ''])
    (args.out / 'revisions.js').write_text('\n'.join(lines), encoding='utf-8')
    print(f'{len(profiles)} revisions, {len(variants)} addresses, {coordinates} field locations, '
          f'{total} layout-matched public field names')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for argument in ('layouts', 'reports', 'tree', 'names', 'kit', 'out'):
        parser.add_argument('--' + argument, required=True, type=Path)
    compile_catalog(parser.parse_args())
