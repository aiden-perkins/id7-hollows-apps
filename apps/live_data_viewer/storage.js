'use strict';
const fs = require('fs');
const path = require('path');
const boostSources = ['boostFes', 'boostDme'];
function normalizeSettings(values) {
    if (values.section !== 'fuel') {
        values.section = ['status', 'temperatures', 'health'].includes(values.section) ? 'status' : 'driving';
    }
    // Both the kit and the model merge this file on upgrade.
    delete values.refreshMs;
    delete values.theme;
    delete values.colorTheme;
    delete values.order;
    delete values.categoryOrder;
    Object.keys(values).filter((key) => key !== 'bm3Engine' && key.startsWith('bm3')).forEach((key) => { delete values[key]; });
}
class Storage {
    constructor(dir) { this.dir = dir; this.error = ''; this.blocked = false; this.serial = 0; }
    loadSettings() {
        const defaults = { schemaVersion: 1, units: 'US', precision: 3, dateFormat: 'US12',
            trendSeconds: 180,
            boostSource: 'auto', boostSeen: [], bm3Engine: 'unset' };
        try {
            const seen = boostSources.filter((id) => fs.existsSync(path.join(this.dir, id + '.seen')));
            defaults.boostSeen = seen;
            const s = JSON.parse(fs.readFileSync(path.join(this.dir, 'settings.json'), 'utf8'));
            if (!s || s.schemaVersion !== 1 || s.units !== 'US' || s.precision !== 3 || s.dateFormat !== 'US12' ||
                ![60, 180, 600].includes(s.trendSeconds))
                throw new Error('Unsupported schema or invalid preferences');
            return Object.assign(defaults, { trendSeconds: Math.max(180, s.trendSeconds),
                boostSource: ['auto', 'fes', 'dme'].includes(s.boostSource) ? s.boostSource : 'auto',
                bm3Engine: typeof s.bm3Engine === 'string' && /^[A-Za-z0-9-]{1,24}$/.test(s.bm3Engine) ? s.bm3Engine : 'unset',
                boostSeen: boostSources.filter((id) => seen.includes(id) || Array.isArray(s.boostSeen) && s.boostSeen.includes(id)) });
        } catch (e) {
            if (e.code !== 'ENOENT') { this.error = 'Settings preserved: ' + e.message; this.blocked = true; }
            return defaults;
        }
    }
    rememberBoost(id) {
        if (this.blocked) return Promise.reject(new Error(this.error));
        if (!boostSources.includes(id)) return Promise.reject(new Error('Unknown boost source'));
        // Confirmation is additive. A marker per source avoids rewriting the kit's
        // shared preferences from a live sample, even when both sources confirm together.
        return new Promise((resolve, reject) => {
            fs.writeFile(path.join(this.dir, id + '.seen'), '', { flag: 'a' }, (error) => error ? reject(error) : resolve());
        });
    }
    settings(value) {
        if (this.blocked) throw new Error(this.error);
        const file = path.join(this.dir, 'settings.json');
        try {
            let saved = {};
            try { saved = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
            const next = Object.assign({}, saved, value);
            normalizeSettings(next);
            fs.writeFileSync(file + '.tmp', JSON.stringify(next, null, 2) + '\n');
            fs.renameSync(file + '.tmp', file); this.error = '';
        } catch (e) { this.error = 'Settings save failed: ' + e.message; throw new Error(this.error); }
    }
    snapshot(value) {
        const directory = path.join(this.dir, 'snapshots');
        if (!fs.existsSync(directory)) fs.mkdirSync(directory);
        const name = 'reading-' + Date.now().toString(36) + '-' + (++this.serial) + '.json';
        fs.writeFileSync(path.join(directory, name), JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
        return 'snapshots/' + name;
    }
}
module.exports = { Storage, normalizeSettings };
