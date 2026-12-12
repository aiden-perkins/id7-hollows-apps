"""Check the owner catalog against local copies of the G15 page and Android strings.

Offline only. No APK, HTML, resource text or vehicle data is bundled in the
application. A match verifies the source inventory, not a coding recipe.
"""
import argparse
from collections import Counter
import hashlib
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import subprocess
from xml.etree import ElementTree


CATALOG = Path(__file__).resolve().parents[3] / 'apps/coding_inspector/catalog.js'
# December 12, 2026. A changed description or qualification can appear in
# both sources without changing the ID. Recheck the guide before repinning.
REVIEWED = 'cebeed39584922c93c1f716fbd3a06b6e1853a07c8acfe79392e688f9738677a'


def clean(value):
    return ' '.join(value.split())


class VehiclePage(HTMLParser):
    """Track option cards and separate section notices, excluding page navigation."""
    def __init__(self):
        super().__init__()
        self.entries = {}
        self.notices = []
        self.alert_depth = 0
        self.section = self.entry = self.group = self.capture = None

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        classes = attrs.get('class', '').split()
        if 'card-header-sub' in classes:
            self.section = attrs.get('id')
        if tag == 'div' and not self.entry and (self.alert_depth or attrs.get('role') == 'alert'):
            if not self.alert_depth:
                self.notice = []
            self.alert_depth += 1
        if tag == 'li' and 'list-group-item' in classes and attrs.get('id'):
            key = attrs['id']
            if key in self.entries or self.entry:
                raise ValueError('Duplicate or nested option ' + key)
            self.entry = {'section': self.section, 'values': [], 'requirements': [], 'links': []}
            self.entries[key] = self.entry
        elif self.entry:
            if tag == 'ul' and 'values' in classes:
                self.group = 'requirements' if self.entry['values'] else 'values'
            if tag in ('p', 'h5') or (tag == 'li' and self.group):
                self.capture, self.text = tag, []
            if tag == 'a' and self.group == 'requirements':
                self.entry['links'].append(attrs.get('href'))

    def handle_data(self, text):
        if self.capture:
            self.text.append(text)
        if self.alert_depth:
            self.notice.append(text)

    def handle_endtag(self, tag):
        if self.alert_depth and tag == 'div':
            self.alert_depth -= 1
            if not self.alert_depth:
                self.notices.append([self.section, clean(''.join(self.notice))])
        if not self.entry:
            return
        if self.capture == tag:
            value = clean(''.join(self.text))
            if tag == 'li':
                self.entry[self.group].append(value)
            else:
                self.entry[tag] = value
            self.capture = None
        elif tag == 'ul':
            self.group = None
        elif tag == 'li':
            self.entry = None


# Normalize only display differences used by Coding Inspector. A new step,
# unit, label, required module or exception requires an explicit review.
LABELS = {
    'Active': 'On', 'Not active': 'Off', 'Deactivated': 'Off',
    'Display pressure only': 'Pressure only', 'Display temperature and pressure': 'Pressure and temperature',
    'Active (closed)': 'Closed', 'Active (tilted)': 'Tilted',
    'Active in position A': 'A only', 'Active in position A and 0': 'A and 0',
    "Driver's seat": 'Driver only', 'Power, torque': 'Power and torque',
    'G-meter, power, torque, oil temperature, boost pressure': 'All five gauges',
}


def choice(label):
    label = re.sub(r'^Alarm sound ', '', label)
    label = re.sub(r'^(?:Hard|Medium|Weak) braking \((\d+ m/s²)\)$', r'\1', label)
    label = label.replace(' l/100km', ' L/100 km').replace(' times per second', ' Hz').replace(' kilometers', ' km')
    return LABELS.get(label, label)


def check(page, xml):
    parser = VehiclePage()
    parser.feed(page.read_text(encoding='utf-8-sig'))
    parser.close()
    if parser.entry or parser.alert_depth or not parser.entries:
        raise ValueError('Incomplete option cards or notices in the 8 Series HTML')
    resources = {s.get('name'): clean(''.join(s.itertext())) for s in ElementTree.parse(xml).iter('string')}
    # Read the application definitions without launching the app or the kit.
    app = json.loads(subprocess.check_output(
        ['node', '-e', 'process.stdout.write(JSON.stringify(require(process.argv[1])))', str(CATALOG)], text=True))
    expected = {p['id']: (p, f) for f in app for p in f['parts']}
    errors = []
    for key in sorted(parser.entries.keys() ^ expected.keys()):
        errors.append(key + (' missing in app' if key in parser.entries else ' missing on page'))
    if len(expected) != sum(len(f['parts']) for f in app):
        errors.append('Duplicate application source id')
    descriptions = 0
    for key in sorted(parser.entries.keys() & expected.keys()):
        site = parser.entries[key]
        part, feature = expected[key]
        name = part['resource']
        required = ' '.join(site['requirements'])
        modules = set(re.findall(r'“[^”]+” ([A-Z0-9_]+)', required))
        declared = {v['module'] for v in feature['instances']} if feature.get('instances') else {part['module']}
        adapter = part.get('adapter', '').removeprefix('https://bimmercode.app')
        if modules != declared or site['links'] != ([adapter] if adapter else []):
            errors.append(key + ' has different requirements')
        if part['section'] != site['section']:
            errors.append(key + ' moved to a different section')
        if not site.get('h5') or site['h5'] != resources.get(name):
            errors.append(key + ' has a different Android title')
        if site.get('p') != resources.get(name + '_DESCRIPTION'):
            errors.append(key + ' has a different Android description')
        if site.get('p'):
            descriptions += 1
        if Counter(map(choice, site['values'])) != Counter(part['choices']):
            errors.append(key + ' has different choices')
    inventory = {'options': parser.entries, 'notices': parser.notices}
    normalized = json.dumps(inventory, sort_keys=True, ensure_ascii=False, separators=(',', ':')).encode()
    stamp = hashlib.sha256(normalized).hexdigest()
    print(len(parser.entries), 'entries,', len({v['section'] for v in parser.entries.values()}), 'sections,',
          sum(len(v['values']) for v in parser.entries.values()), 'choices,', descriptions, 'descriptions,',
          'software notices', len(parser.notices))
    print('Normalized catalog SHA-256', stamp)
    if stamp != REVIEWED:
        errors.append('The reviewed source text or structure changed. Recheck the affected option evidence.')
    if errors:
        raise SystemExit('\n'.join(errors))


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('page', type=Path, help='Saved English HTML from https://bimmercode.app/vehicles/g15/')
    cli.add_argument('xml', type=Path, help='Local Android base-strings.xml')
    args = cli.parse_args()
    check(args.page, args.xml)
