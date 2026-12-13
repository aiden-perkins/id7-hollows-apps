'use strict';

const { row, menu } = require('./menu');
const { groups, categories, describeChoice } = require('./options');
const { when } = require('./session');
const { preview } = require('./lighting');
const Ambient = require('./ambient');
const Directory = require('./discover');
const Profiles = require('./profile-view');

const toggle = item => item.known && item.choices.length === 2 &&
    item.choices.includes('On') && item.choices.includes('Off');
const labels = {
    ASP_BORDSTEINAUTOMATIK: 'Turn on mirror tilt first',
    ASP_EINKLAPPEN_BEI_SICHERN: 'Enable single-press folding first',
    GEFAHRENBREMSLICHT_TYP: 'Choose a brake light pattern',
    AUTO_SEAT_HEATING_2_2: 'Set automatic seat heating first',
    GLOBAL_LAYOUT_VARIANTE: 'Choose the BMW design first',
    SPORT_DISPLAYS_LAYOUT: 'Choose all five gauges first'
};
const short = {
    conflict: 'Value changed', unavailable: 'Unavailable', blocked: 'Check prerequisite',
    matched: 'Matches this read', unconfirmed: 'Check saved value'
};

const parts = {
    AUTO_SEAT_HEATING_2_2: 'Seats', AUTO_SEAT_HEATING_FRONT_1_2: 'Front rules', AUTO_SEAT_HEATING_REAR_1_2: 'Rear rules',
    CKT_DOOR_LOCK_UNLOCK: 'Access menu', KEY_CONF_UNLOCK_VEHICLE: 'Key menu',
    FZD_LOCK_CHIRP: 'Lock', FZD_UNLOCK_CHIRP: 'Unlock',
    SICHT_ABSICHT_ENABLE: 'Display', CB_FZG_UMGEBUNG_FAS: 'Menu',
    CB_PRESELECT_NAVI_ANSICHT_FZG_UMGEBUNG: 'Center view', PIA_FZG_UMGEBUNG_FAS: 'Profile'
};
const controllers = { HU_MGU: 'iDrive', RAM: 'Radio', FZD2: 'Roof', BDC_BODY3: 'Body', SAS2: 'Assistance' };
function mixedHint(item) {
    if (item.profile) return 'These readings differ from the complete profiles. ' + item.condition;
    const values = item.bindings.map((b, i) => {
        const name = item.details && item.details[i] || parts[b.field.owner.id] || controllers[b.module] ||
            (b.module === 'DME_BAC2' ? 'Engine ' + (b.read.addr === 0x12 ? '1' : '2') : b.module);
        return name + ' · ' + b.field.values[b.raw];
    });
    return values.join(' / ') + '. Choose a complete setting or keep the original.';
}

class Customize {
    constructor(nav, session, viewUnits) {
        this.nav = nav;
        this.session = session;
        this.viewUnits = viewUnits;
    }

    get draft() { return this.session.draft; }
    get source() { return this.session.source; }
    profile(id) { Profiles.profile(this, id); }

    header(view) {
        const n = this.draft.edits.length;
        if (n) view.action = { label: 'Review changes (' + n + ')', select: () => this.review() };
        return view;
    }

    retries(category) {
        const session = this.session;
        const list = Array.from(session.failures.values()).filter(r => !category || r.categories && r.categories.has(category));
        return list.map(r => Object.assign(session.state === 'checking' ?
            row('Reading ' + r.title, 'Checking…') : row("Couldn't read " + r.title, 'Retry', () => session.start(r)), {
            id: 'retry/' + r.id, help: 'Other settings stay available while you retry this section.'
        }));
    }

    home() {
        const session = this.session;
        const rows = groups(this.draft.items).map(g => ({
            id: g.id, label: g.title, kind: 'more', modules: g.modules, select: () => this.open(g.id)
        }));
        let info = session.status();
        const retry = session.state === 'saved' || session.state === 'offline';
        const connect = Object.assign(row(session.state === 'saved' ? 'Check vehicle' : 'Retry connection',
            '', () => session.start()), { id: 'connect' });
        rows.push(...this.retries());
        if (session.state !== 'checking') {
            if (retry) rows.push(connect);
            if (!rows.length) {
                info = 'No supported settings found for this car';
                rows.push(row('View control units', '', this.viewUnits));
            } else if (session.state === 'saved' && rows.length === 1 && !session.fault) {
                info = 'No supported settings found in this read';
            }
        }
        const title = this.source ? this.source.title : 'Vehicle settings';
        const find = { label: 'Find a setting', select: () => Directory.discover(this) };
        if (this.draft.edits.length) rows.push(Object.assign({ id: 'find', kind: 'more', value: 'All settings' }, find));
        const view = this.header(menu(title, info, rows));
        if (!view.action) view.action = find;
        return view;
    }

    open(category, focus) {
        this.nav.push(() => {
            const group = groups(this.draft.items).find(g => g.id === category);
            const title = categories.find(c => c[0] === category)[1];
            const features = group ? group.features : [];
            const rows = features.map(item => this.option(item)).concat(this.retries(category));
            const more = Array.from(this.draft.items.values()).filter(f => f.category === category && !Directory.known(f));
            if (more.length) rows.push(Object.assign(row('Other settings', 'Check requirements',
                () => Directory.list(this, category, true)), { id: 'more/' + category,
                help: 'Look up settings that need another read, different equipment or more evidence.' }));
            if (category === 'interior' && features.some(f => f.preset))
                rows.unshift(Object.assign(row('Lighting preview', 'Upper / lower', () => preview(this)), {
                    id: 'preview', help: 'Compare the cabin colors in each preset and inspect speaker lighting when available.'
                }));
            let info = group ? group.modules.join(' · ') : this.session.status();
            if (!rows.length) {
                info = info || 'This section is unavailable in the current reading.';
                rows.push(row('Back to settings', '', () => this.nav.back()));
            }
            return this.header(menu(title, info, rows));
        }, { category });
        if (focus) this.nav.focus(focus);
    }

    savedHint(item, help) {
        const reads = item.bindings.filter(Boolean).map(b => b.read);
        if (item.confirmation) reads.push(item.confirmation);
        const oldest = reads.filter(r => !r.fresh || r.observation !== this.session.observation)
            .map(r => r.at).filter(Boolean).sort()[0];
        if (!oldest) return help;
        return (this.session.state === 'checking' ? 'Checking… · Last read ' : 'Saved · ') +
            when(oldest) + (help ? ' · ' + help : '');
    }

    option(item) {
        const edit = this.draft.get(item.id);
        const status = edit && this.draft.status(edit);
        const other = this.draft.alternative(item);
        const value = this.draft.proposed(item);
        const r = { id: item.id, label: item.title, kind: 'more',
            help: item.condition || item.effect, swatch: item.swatches && item.swatches[value] };
        if (status && status !== 'pending') {
            r.value = short[status];
            r.select = () => this.resolve(edit);
        } else if (other) {
            r.value = item.combined || item.shares ? 'Edited separately' : 'Part of combined choice';
            r.help = other.title + ' · ' + other.choice + '. Restore the original to edit this setting separately.';
            r.select = () => item.profile ? this.profile(item.id) : this.resolve(other);
        } else if (item.profile) {
            r.value = edit ? item.original + ' → ' + edit.choice : Profiles.status(item);
            r.help = item.comparison.scope + ' · ' + (item.ready ? item.effect : item.reason);
            r.select = () => this.profile(item.id);
        } else if (this.draft.blocked(item)) {
            const parent = this.draft.items.get(item.id === 'DZM_VARIANTE' ? 'GLOBAL_LAYOUT_VARIANTE' : item.requires);
            r.value = labels[item.requires] || (item.requiresChoice ? 'Choose ' + item.requiresChoice + ' first' : 'Check related setting');
            r.help = parent ? parent.title + ' · ' + (item.condition || parent.effect) : 'A required setting is unavailable.';
            if (item.id === 'DZM_VARIANTE') r.value = 'Restore the original design first';
            r.select = () => parent && parent.ready ? this.open(parent.category, parent.id) :
                this.nav.message('A required setting is unavailable.');
        } else if (toggle(item) && !item.details && !this.draft.issue(item, value === 'On' ? 'Off' : 'On')) {
            r.kind = 'toggle';
            r.on = value === 'On';
            const next = r.on ? 'Off' : 'On';
            r.value = edit ? 'Was ' + item.original.toLowerCase() : null;
            if (describeChoice(item, edit ? edit.choice : next).basis === 'custom') {
                r.value = edit ? r.value + ' · Custom' : next + ' is custom';
                r.help = 'Custom value outside factory presets. ' + r.help;
            }
            r.select = () => this.choose(item, next, false);
        } else {
            if (item.mixed) r.help = mixedHint(item);
            if (edit && describeChoice(item, edit.choice).basis === 'custom')
                r.help = 'Custom value outside factory presets. ' + r.help;
            r.value = edit ? item.original + ' → ' + edit.choice : value;
            r.select = () => this.picker(item);
        }
        r.help = this.savedHint(item, r.help);
        return r;
    }

    // A picker can stay open while another controller answers. Bind its
    // commit to the same car, original reading, meaning and proposed edit.
    guard(item) {
        const key = this.source.key;
        const existing = this.draft.get(item.id);
        return () => {
            const current = this.draft.items.get(item.id);
            const edit = this.draft.get(item.id);
            if (!this.source || this.source.key !== key || !current || current.signature !== item.signature ||
                (edit && edit.choice) !== (existing && existing.choice)) {
                while (this.nav.current().transient) this.nav.pop();
                this.nav.message('Settings changed. Open this choice again.');
                return null;
            }
            return current;
        };
    }

    picker(item) {
        const current = this.draft.proposed(item);
        const values = item.choices.filter(value => !this.draft.issue(item, value));
        if (!values.includes(item.original)) values.unshift(item.original);
        let companion = '';
        if (item.preset) {
            const other = this.draft.items.get(item.id.replace(/(LOWER|UPPER)$/, item.zone === 'Lower' ? 'UPPER' : 'LOWER'));
            if (other && (other.ready || other.known)) companion = other.zone + ' · ' + this.draft.proposed(other) + '. ';
        }
        const options = values.map(value => {
            const note = item.choiceConditions && item.choiceConditions[value];
            const alias = Object.keys(item.choiceAliases || {}).find(k => item.choiceAliases[k] === value);
            const label = item.rgb && item.rgb[value] ? value + ' · ' + item.rgb[value] :
                alias ? value + ' · ' + alias : item.profile && item.profile.labels && item.profile.labels[value] || value;
            const custom = value !== item.original && describeChoice(item, value).basis === 'custom';
            let help = item.mixed && value === item.original ? mixedHint(item) : note;
            if (item.preset) help = companion + (note || 'Only this zone changes. Other presets and speaker lights stay the same.');
            else if (custom)
                help = 'Custom value outside factory presets. ' + (note || item.condition || item.effect);
            return { label, value, original: value === item.original, swatch: item.swatches && item.swatches[value],
                badge: custom && 'Custom', help };
        });
        const check = this.guard(item);
        this.nav.radio(item.title, options, current, value => {
            const latest = check();
            if (latest) this.choose(latest, value, true);
        }, item.condition || item.effect);
    }

    choose(item, value, picker) {
        const deps = this.draft.dependents(item.id, value);
        const run = (current, remove) => {
            const first = this.draft.edits.length === 0;
            this.draft.set(current, value, remove);
            if (remove) this.nav.pop();
            if (picker) this.nav.pop();
            this.afterEdit(first);
        };
        if (!deps.length) { run(item, false); return; }
        const check = this.guard(item);
        const mirror = item.id === 'ASP_BORDSTEINAUTOMATIK';
        this.nav.confirm({
            heading: mirror ? 'Turn off mirror tilt?' : 'Remove related changes?',
            subtitle: mirror ? 'The tilt amount only works with mirror tilt on.' : 'The new choice would leave these changes unavailable.',
            rows: deps.slice(0, 2).map(e => [e.title, e.choice]),
            note: deps.length > 2 ? deps.length + ' related changes will be removed.' : 'Your other changes stay saved.',
            actions: [
                { label: mirror ? 'Keep tilt on' : 'Keep changes', primary: true, run: () => 'close' },
                { label: mirror ? 'Turn off and remove amount change' : 'Change and remove related edits',
                    run: () => { const latest = check(); if (latest) run(latest, true); } }
            ]
        });
    }

    afterEdit(first) {
        if (!this.draft.edits.length && this.nav.current().type === 'review') this.nav.pop();
        if (!this.draft.edits.length) for (const f of this.nav.stack)
            if (f.note === 'Draft saved on this device') f.note = '';
        this.nav.refresh();
        if (first && this.draft.edits.length) this.nav.message('Draft saved on this device', true);
    }

    review() {
        let checked, hint;
        this.nav.push(() => {
            const draft = this.draft, edits = draft.edits;
            if (!checked || checked.edits !== edits || checked.items !== draft.items) {
                checked = { edits, items: draft.items };
                hint = '';
                if (edits.some(e => (draft.items.get(e.id) || {}).preset && draft.status(e) === 'pending')) {
                    try {
                        const p = draft.projections(edits, true).find(p => p.projectionMap.cafd === Ambient.BDC);
                        if (p) hint = Ambient.tableHint(p.assignmentChecks);
                    } catch (error) {
                        // A conflicting imported definition must not prevent undo.
                        hint = 'Color combination unavailable';
                    }
                }
            }
            const rows = edits.map(e => {
                const status = this.draft.status(e), item = this.draft.items.get(e.id);
                const custom = status === 'pending' && describeChoice(item, e.choice).basis === 'custom';
                const value = short[status] || e.original + ' → ' + e.choice + (custom ? ' · Custom' : '');
                const colors = status === 'pending' && item.swatches;
                return Object.assign(row(e.title, value,
                    () => this.resolve(e)), { id: e.id, help: short[status] ? 'Your choice · ' + e.choice :
                        colors && hint ? hint + ' · All cabin zones are checked together.' : undefined,
                    bands: colors && [colors[e.original], colors[e.choice]] });
            });
            if (edits.length) rows.push(row('Discard changes', '', () => this.discard()));
            else rows.push(row('Back to settings', '', () => this.nav.pop()));
            const v = menu('Review changes', edits.length ?
                this.source.title + ' · Saved on this device' + (hint ? ' · ' + hint : '') : 'No pending changes remain.', rows);
            v.limitFocus = Math.max(0, edits.length - 1);
            return v;
        }, { type: 'review' });
    }

    resolve(edit) {
        const item = this.draft.items.get(edit.id);
        const status = this.draft.status(edit);
        if (status === 'pending') { this.picker(item); return; }
        const conflict = status === 'conflict';
        const source = this.source;
        const current = () => {
            const ok = this.source.key === source.key && this.draft.get(edit.id) === edit && this.draft.status(edit) === status &&
                (this.draft.items.get(edit.id) || {}).signature === (item || {}).signature;
            if (!ok) { this.nav.pop(); this.nav.message('This reading changed. Review the latest value.'); }
            return ok;
        };
        const remove = () => {
            if (!current()) return;
            this.draft.remove(edit.id);
            this.nav.pop();
            this.afterEdit();
        };
        const keep = () => {
            if (!current()) return;
            const latest = this.draft.items.get(edit.id);
            this.draft.set(latest, edit.choice);
            this.nav.pop();
            this.afterEdit();
        };
        this.nav.confirm({ heading: edit.title, subtitle: short[status],
            rows: [[item && item.fresh ? 'Car now' : 'Saved reading', item && item.original || 'Unavailable'],
                ['Your choice', edit.choice]],
            note: conflict ? 'Keeping your choice updates the original value in your draft.' :
                status === 'blocked' ? 'Another setting is required. Review its current value first.' :
                    'The latest reading cannot confirm this change. You can keep it for later or remove it.',
            actions: conflict ? [
                { label: item.fresh ? 'Keep car value' : 'Keep saved value', primary: true, run: remove },
                { label: 'Keep my choice', run: keep }
            ] : [
                { label: 'Keep change', primary: true, run: () => 'close' },
                { label: 'Remove change', run: remove }
            ] });
    }

    discard() {
        const key = this.source.key, count = this.draft.edits.length;
        this.nav.confirm({ heading: 'Discard changes?', subtitle: this.source.title + ' · ' + when(this.source.saved),
            rows: [['Pending changes', String(count)]], note: 'Original readings and saved reports stay on this device.',
            actions: [
                { label: 'Keep changes', primary: true, run: () => 'close' },
                { label: 'Discard changes', run: () => {
                    if (this.source.key !== key || this.draft.edits.length !== count) {
                        this.nav.pop();
                        this.nav.message('The draft changed. Review it again.');
                        return;
                    }
                    this.draft.discard();
                    this.nav.pop();
                    this.afterEdit();
                } }
            ] });
    }
}

module.exports = { Customize };
