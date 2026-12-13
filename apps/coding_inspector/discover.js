'use strict';

const { menu, row } = require('./menu');
const { categories, availability } = require('./options');
const { browse } = require('./function-index');
const { words, captions, evidenceRow } = require('./guide');
const { gaps } = require('./option-evidence');

// A searchable directory stays available before the first read. The main
// category list continues to describe the active source. A directory entry
// must resolve again against that source before it can open a control.
const featured = [
    'AMBER_SIDE_MARKERS', 'ANTI_DAZZLE', 'COMFORT_PLUS_PACKAGE', 'FES_SPORT_EXPERT',
    'ASSISTED_DRIVING_VIEW', 'STL_BEI_TFL', 'MACRO_TRAILER_COUPLING', 'WCA', 'HUD_DISTANCE_INFO'
];
const units = {
    HU_MGU: 'iDrive', BDC_BODY3: 'Body controller', KAFAS4: 'Front camera', DKOMBI4: 'Instrument cluster',
    FLM2: 'Headlamps', SAS2: 'Driver assistance', RAM: 'Audio module', FZD2: 'Roof controller',
    IHKA4: 'Climate control', HKFM2: 'Tailgate', SM2: 'Seat controller', DME_BAC2: 'Engine controller',
    CFAS_S15: 'Driver’s seat', CBFS_S15: 'Passenger seat', FZD__35: 'Roof controller', ACSM_5: 'Safety controller'
};
const plainName = m => units[m] || (/^DME_/.test(m) ? 'Engine controller' : m);
const title = category => categories.find(c => c[0] === category)[1];
const known = f => f.ready || f.comparison && f.comparison.present;
const byName = (a, b) => a.title.localeCompare(b.title);

function requirements(owner, id) {
    owner.nav.push(() => {
        const f = owner.draft.items.get(id);
        if (!f) return menu('Setting unavailable', 'The selected source changed.', [row('Back', '', () => owner.nav.back())]);
        const rows = [];
        if (known(f)) rows.push(row('Open in ' + title(f.category), '', () => owner.open(f.category, f.id)));
        if (f.original) rows.push(row('Reading', f.original));
        const missing = new Set(f.missing.map(p => plainName(p.module)));
        const modules = new Set(f.modules.map(plainName));
        for (const name of modules) {
            const desc = f.unverified ? 'Mapping incomplete' : missing.has(name) ?
                availability(f) === 'read needed' ? 'Read needed' : 'Check equipment' : 'Read available';
            rows.push(Object.assign(row(name, desc), { help: f.reason || f.condition || f.effect }));
        }
        rows.push(evidenceRow(owner, f));
        if (f.requires) {
            const parent = owner.draft.items.get(f.requires);
            if (parent) rows.push(row('Related setting', parent.title, () => show(owner, parent.id)));
        }
        if (!f.ready && !f.unverified && !f.excluded) rows.push(...owner.retries(f.category));
        if (!owner.source && owner.session.state !== 'checking') rows.push(row('Retry connection', '', () => owner.session.start()));
        const problem = f.unverified && gaps[id] || (availability(f) === 'read needed' && missing.size ?
            'Needs a matching read for ' + Array.from(missing).join(' and ') + '.' : f.reason);
        rows.unshift(Object.assign(row(title(f.category), captions[availability(f)]), { help: f.effect }));
        const note = [f.effect, problem, f.condition].filter(Boolean).join('\n');
        const view = menu(f.title, note, rows);
        // Keep the explanation visible, including with the first row focused.
        for (const r of rows) if (!r.select) r.help = [r.help || f.effect, problem, f.condition]
            .filter((s, i, all) => s && all.indexOf(s) === i).join('\n');
        return owner.header(view);
    });
}

function show(owner, id) {
    const f = owner.draft.items.get(id);
    if (!f) return owner.nav.message('The selected source changed. Search again.');
    if (f.profile) return owner.profile(id);
    if (known(f)) return owner.open(f.category, id);
    requirements(owner, id);
}

function setting(owner, item) {
    const f = owner.draft.items.get(item.id);
    if (!f) return row(item.title, 'Read changed');
    let value = captions[availability(f)];
    if (f.ready) value = owner.draft.proposed(f);
    else if (f.comparison && f.comparison.present && f.original) value = f.original + ' · Details';
    return Object.assign(row(f.title, value, () => show(owner, f.id)), {
        id: f.id, help: title(f.category) + ' · ' + (f.ready ? f.effect : f.reason || f.effect)
    });
}

function list(owner, category, missingOnly) {
    owner.nav.push(() => {
        const all = Array.from(owner.draft.items.values());
        const entries = all.filter(f => f.category === category && (!missingOnly || !known(f)));
        const rows = entries.sort(byName).map(f => setting(owner, f));
        if (!rows.length) rows.push(row('Back to settings', '', () => owner.nav.back()));
        return owner.header(menu(missingOnly ? 'Other settings' : title(category),
            'Choose a setting to see its current value or what is needed.', rows));
    }, { category });
}

function discover(owner) {
    const find = () => {
        const items = Array.from(owner.draft.items.values()).sort(byName);
        browse(owner.nav, 'Search by name', 'English name, alias or BMW function',
            'Choose the first letter of any word.', items, words, f => setting(owner, f));
    };
    owner.nav.push(() => {
        const items = owner.draft.items, all = Array.from(items.values());
        const rows = [Object.assign(row('Search by name', 'Name or function', find), {
            help: 'Browse all settings, including those that need another read. Try amber, anti-dazzle or SPORT.'
        })];
        for (const id of featured) if (items.has(id)) rows.push(setting(owner, items.get(id)));
        for (const [key, label] of categories) {
            const entries = all.filter(f => f.category === key);
            if (!entries.length) continue;
            const count = entries.filter(f => f.ready).length;
            rows.push(Object.assign(row(label, count + ' of ' + entries.length + ' editable',
                () => list(owner, key, false)), { id: 'all/' + key, help: 'Open the full list and check requirements.' }));
        }
        return owner.header(menu('Find a setting', 'Available choices depend on equipment and saved readings.', rows));
    });
}

module.exports = { discover, list, known };
