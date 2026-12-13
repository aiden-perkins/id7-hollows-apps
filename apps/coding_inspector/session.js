'use strict';

const Vehicle = require('./vehicle');
const Coding = require('./coding-read');
const Options = require('./options');
const Maps = require('./definitions');
const { profilesFor, moduleFor } = require('./coding-profiles');
const { Garage, importFolder } = require('./garage');
const { OwnerDraft } = require('./owner-draft');
const { digest } = require('./library');
const { partsFor } = require('./option-evidence');

const now = () => new Date().toISOString();
const emptyDraft = () => new OwnerDraft(Options.resolveOptions([]), [], () => { throw new Error('No source.'); });
const identity = (cafd, addr) => cafd + '/' + addr;
const fileKey = file => identity(file.cafd, file.addr);
const priority = ['00007083', '00003E52', '000051DD', '00004508', '00002259', '0000225A'];
const zones = new Map();
for (const m of Maps.builtins) {
    const ids = new Set(m.fields.map(f => f.id));
    const categories = Options.definitions.filter(d => ids.has(d.id) || partsFor(d).some(p => ids.has(p.id)) ||
        (d.equipment && d.equipment.cafd === m.cafd))
        .map(d => d.category);
    const existing = zones.get(m.cafd) || new Set();
    for (const c of categories) existing.add(c);
    zones.set(m.cafd, existing);
}
zones.set(require('./ambient').BDC, new Set(['interior']));

function order(profile, category) {
    const rank = priority.indexOf(profile.cafd.slice(5, 13));
    const related = zones.get(profile.cafd);
    return (rank < 0 ? 100 : rank) - (category && related && related.has(category) ? 200 : 0);
}

function component(addr, cafd) {
    if (addr === 0x6d) return 'driver’s seat';
    if (addr === 0x6e) return 'passenger seat';
    if (addr === 0x43) return 'left headlamp';
    if (addr === 0x44) return 'right headlamp';
    if (addr === 0x12 || addr === 0x13) return 'engine controller ' + (addr === 0x12 ? '1' : '2');
    const section = ({ '51DD': 'ambient lighting', '44ED': 'windows', '17BD': 'headlights',
        '1D92': 'alarm', '1D93': 'roof', '1B2D': 'front parking alerts', '1DF8': 'adaptive headlights',
        '40F9': 'high-beam camera' })[cafd && cafd.slice(9, 13)];
    if (section) return section;
    return ({ BDC_BODY3: 'body settings', HU_MGU: 'iDrive settings', FZD2: 'roof and alarm',
        HKFM2: 'trunk', DKOMBI4: 'instrument cluster', IHKA4: 'climate settings', RAM: 'audio settings',
        KAFAS4: 'assistance displays', DME_BAC2: 'engine settings' })[moduleFor(cafd)] || 'settings';
}

function when(at) {
    const date = new Date(at);
    const month = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ')[date.getMonth()];
    const hour = date.getHours();
    return month + ' ' + date.getDate() + (date.getFullYear() === new Date().getFullYear() ? '' : ', ' + date.getFullYear()) +
        ', ' + (hour % 12 || 12) + ':' + String(date.getMinutes()).padStart(2, '0') + (hour >= 12 ? ' PM' : ' AM');
}

// Only the foreground Customize tab owns the connection. The session token
// follows the connection, not the row, so moving into a category can change
// read priority without interrupting the active request.
class Session {
    constructor(ctx, nav, store, invalidate) {
        this.ctx = ctx;
        this.nav = nav;
        this.store = store;
        this.invalidate = invalidate;
        this.sources = () => this.garage().list();
        this.reads = new Map();
        this.decoded = new WeakMap();
        this.failures = new Map();
        this.draft = emptyDraft();
        this.state = 'checking';
        this.resume = true;
        this.fault = '';
        nav.listen((f, visible) => this.route(f, visible));
        Vehicle.onPause(ctx, on => {
            nav.paused = on;
            nav.refresh();
        });
    }

    garage() { if (!this.db) this.db = new Garage(this.store()); return this.db; }

    route(f, visible) {
        if (!visible || this.nav.activeTab !== 0) {
            if (this.job) { this.resume = this.job.retry || true; this.cancel(); }
            if (!visible && !this.pinned && !this.resume) this.resume = true;
            return;
        }
        if (this.resume && !this.job) this.start(this.resume === true ? null : this.resume);
    }

    cancel() {
        const job = this.job;
        this.job = null;
        if (job && job.cancel) job.cancel();
    }

    bind(reconcile, resolved) {
        const source = this.source;
        const items = resolved || Options.resolveOptions(Array.from(this.reads.values()), null, this.decoded);
        const next = new OwnerDraft(items, source.edits, edits => {
            if (this.source.key !== source.key || this.draft !== next) throw new Error('Source changed.');
            this.source = this.garage().save(Object.assign({}, this.source, { edits }));
        });
        this.draft = next;
        if (reconcile && source.key.startsWith('car-')) {
            try { next.reconcile(); } catch (error) { this.fault = error.message; }
        }
    }

    restore(source, requireFiles, select) {
        const stored = this.garage().observations(source, requireFiles);
        const reads = new Map(stored.reads.map(({ file, read }) => [fileKey(file), read]));
        const issue = stored.missing.length ? 'Some saved readings are unavailable.' : '';
        const items = Options.resolveOptions(Array.from(reads.values()), null, this.decoded);
        // Publish the selection only after validating its images and saving
        // it successfully. A failed selection leaves the active draft intact.
        this.source = select ? this.garage().save(source) : source;
        this.reads = reads;
        this.fault = issue;
        this.bind(false, items);
    }

    openFiles(files) { this.selectSource(this.garage().fromFiles(files), true); }

    selectSource(source, newlyChosen) {
        const current = this.garage().load(source.key);
        if (!current && !newlyChosen) throw new Error('This saved source is no longer available.');
        this.restore(current || source, newlyChosen, true);
        this.cancel();
        this.state = 'saved';
        this.failures.clear();
        this.pinned = true;
        this.resume = false;
        this.nav.home(0);
        this.nav.refresh();
    }

    removed(id) {
        if (this.source && this.source.files.some(f => f.id === id)) this.restore(this.source);
    }

    start(retry) {
        if (this.job) return;
        this.resume = this.pinned = false;
        this.state = 'checking';
        this.fault = '';
        const job = { retry };
        this.job = job;
        const active = () => this.job === job && this.nav.activeTab === 0 && this.nav.foreground();
        this.nav.refresh();
        setImmediate(async () => {
            if (!active()) return;
            try {
                if (!this.source) {
                    const saved = this.sources();
                    const last = saved.sources.find(s => s.edits.length || s.files.length);
                    if (last) this.restore(last);
                    if (saved.warnings.length) this.fault = 'A saved draft could not be opened.';
                    this.nav.refresh();
                }
                if (!retry) this.failures.clear();
                // Even a targeted retry starts a new observation. Preserve
                // other controllers, but never use their previous delivery
                // as a fresh match or call it "Car now" in a conflict.
                for (const read of this.reads.values()) read.fresh = false;
                if (this.source) this.bind(false);
                await Vehicle.withReader(this.ctx, active, cancel => { job.cancel = cancel; }, 240000,
                    (link, valid) => this.check(link, valid, retry));
            } catch (error) {
                if (!active()) return;
                this.state = 'offline';
                // A connection can fail before the retry has even identified
                // the car. Keep all previous settings explicitly historical.
                for (const read of this.reads.values()) read.fresh = false;
                if (this.source) this.bind(false);
                if (!this.ctx.preview) this.ctx.log.warn('Vehicle settings check · ' + error.message);
            } finally {
                if (this.job === job) {
                    this.job = null;
                    this.nav.refresh();
                }
            }
        });
    }

    async vehicleKey(link, valid, units) {
        if (!units.some(u => u.addr === 0x12)) return null;
        const reply = await link.read(0x12, 0xf190, 1800);
        if (!valid() || !reply || reply.length !== 20 || reply[0] !== 0x62 || reply[1] !== 0xf1 || reply[2] !== 0x90)
            return null;
        return this.garage().vehicleKey(reply.slice(3));
    }

    async check(link, valid, retry) {
        this.observation = {};
        const units = await Vehicle.identify(link);
        if (!valid()) return;
        try { this.store().rememberUnits({ at: now(), units }); }
        catch (error) { this.fault = 'Couldn’t save the list of control units.'; }
        const key = await this.vehicleKey(link, valid, units);
        if (!valid()) return;
        const same = key && this.source && key === this.source.key;
        if (!same) {
            const previous = this.source;
            retry = null;
            if (this.job) this.job.retry = null;
            this.failures.clear();
            if (previous) {
                // Even an empty draft may have a picker or a switch under
                // the controller. The same text can belong to another car.
                if (this.nav.stack.length > 1) this.nav.home(0);
                this.nav.current().awaitFrame = true;
            }
            try { this.restore(this.garage().vehicle(key)); }
            catch (error) {
                // A confirmed change of vehicle invalidates the previous
                // source, even when the new car's saved draft cannot open.
                // Neither file may be overwritten by a substitute draft.
                this.source = null;
                this.reads = new Map();
                this.draft = emptyDraft();
                this.fault = "Couldn't open this vehicle's saved settings. Try again.";
                throw error;
            }
            if (previous && previous.edits.length) this.fault = 'Previous changes are saved separately in Expert.';
        }
        const queue = [], eligible = new Set();
        for (const unit of units) for (const profile of profilesFor(unit)) {
            const id = identity(profile.cafd, unit.addr);
            if (!Maps.revisions.has(profile.cafd)) continue;
            eligible.add(id);
            if (!retry || retry.id === id) queue.push({ unit, profile, id });
        }
        // A retry only reads one section. A positive identity change in
        // that inventory still invalidates other saved parts of a preset.
        // A silent, unrequested controller stays historical.
        const known = new Map(this.source.files.map(f => [fileKey(f), f]));
        for (const [id, file] of this.failures) known.set(id, file);
        if (retry) known.set(retry.id, retry);
        for (const [id, file] of known) {
            if (eligible.has(id)) continue;
            const unit = units.find(u => u.addr === file.addr);
            if (unit && unit.sgbd) this.retire(id);
            else if (!retry || retry.id === id) this.failed(file.addr, file.cafd);
        }
        this.nav.refresh();
        while (valid() && queue.length) {
            const category = this.nav.stack.map(f => f.category).filter(Boolean).pop();
            queue.sort((a, b) => order(a.profile, category) - order(b.profile, category));
            const { unit, profile, id } = queue.shift();
            try {
                const bytes = await Coding.readNcd(link, unit, profile, valid, true);
                if (!valid()) return;
                if (bytes) this.accept(unit, profile, bytes);
                else this.retire(id);
            } catch (error) {
                if (!valid()) return;
                this.failed(unit.addr, profile.cafd);
                this.ctx.log.warn('Settings · ' + profile.cafd + ' · ' + error.message);
            }
            if (valid()) this.nav.refresh();
        }
        if (!valid()) return;
        this.state = 'ready';
    }

    failed(addr, cafd) {
        const id = identity(cafd, addr);
        this.failures.set(id, { id, addr, cafd, title: component(addr, cafd), categories: zones.get(cafd) });
    }

    retire(id) {
        this.failures.delete(id);
        if (!this.source.files.some(f => fileKey(f) === id)) return;
        this.source = Object.assign({}, this.source, {
            files: this.source.files.filter(f => fileKey(f) !== id)
        });
        this.reads.delete(id);
        this.bind(false);
        // The old controller cannot be used again merely because the
        // disk is full. Carry the filtered list into later successful saves.
        try { this.source = this.garage().save(this.source); }
        catch (error) { this.fault = "Couldn't save the updated list of control units."; }
    }

    accept(unit, profile, bytes) {
        const id = identity(profile.cafd, unit.addr);
        const previous = this.reads.get(id);
        const old = previous && previous.image.info;
        // Unchanged bytes get a fresh observation time, without duplicating
        // the archived original or changing its own capture time.
        const file = { id: old && old.id, cafd: profile.cafd, addr: unit.addr, at: now() };
        let read;
        if (old && old.sha256 === digest(bytes)) {
            try { read = this.garage().open(file, true, true); }
            catch (error) { this.ctx.log.warn('Saved read could not be reused · ' + error.message); }
        }
        if (!read) {
            file.id = this.store().capture(unit, profile.cafd, bytes).id;
            this.invalidate();
            read = this.garage().open(file, true, true);
        }
        read.observation = this.observation;
        const files = this.source.files.filter(f => fileKey(f) !== id).concat(file);
        this.source = this.garage().save(Object.assign({}, this.source, { at: file.at, files }));
        this.reads.set(id, read);
        this.failures.delete(id);
        this.bind(true);
    }

    status() {
        if (this.nav.paused) return this.ctx.kitFirstRows ?
            'Stop all paused vehicle reads. Resume in Settings, then retry.' :
            'Stop all paused vehicle reads. Resume from the red banner in another app, then retry.';
        if (this.fault) return this.fault;
        if (this.source && this.reads.size) {
            const warning = Array.from(this.reads.values()).find(r => r.warning);
            const saved = Array.from(this.reads.values())
                .filter(r => !r.fresh || r.observation !== this.observation).map(r => r.at).sort();
            if (saved.length) {
                const folder = this.reads.size === 1 && importFolder(this.reads.values().next().value.image.info);
                return (this.state === 'checking' ? 'Last read ' : 'Saved settings · ') + when(saved[0]) +
                    (folder ? ' · ' + folder : '') + (warning ? ' · ' + warning.warning : '');
            }
            if (this.source.key.startsWith('session-')) return 'Vehicle unconfirmed · This draft is saved separately';
            if (warning) return warning.warning;
        }
        if (this.state === 'checking') return 'Checking vehicle…';
        if (this.state === 'offline') return "Couldn't connect to the car";
        return '';
    }
}

module.exports = { Session, when, order };
