'use strict';

class SampleVisit {
    constructor(page, ids, start) {
        this.page = page; this.start = start; this.nextFrameAt = start; this.draws = 0;
        this.gauges = new Map();
        for (const id of ids) {
            this.gauges.set(id, { count: 0, first: null, last: null, max: 0, late: 0, gaps: new Map() });
        }
    }
    sample(id, at) {
        const gauge = this.gauges.get(id);
        if (!gauge || !Number.isFinite(at) || at < this.start) return;
        gauge.count++;
        if (gauge.last === null) gauge.first = at;
        else if (at < gauge.last) {
            // A delayed source can qualify after a newer fallback. Count its
            // physical delivery and flag the ordering without inventing a gap.
            gauge.first = Math.min(gauge.first, at);
            gauge.late++;
            return;
        } else {
            const gap = at - gauge.last;
            gauge.gaps.set(gap, (gauge.gaps.get(gap) || 0) + 1);
            gauge.max = Math.max(gauge.max, gap);
        }
        gauge.last = at;
    }
    log(logger, end) {
        const seconds = (end - this.start) / 1000;
        if (seconds < 1) return;
        const page = { driving: 'Driving', status: 'Car Status', fuel: 'Fuel' }[this.page];
        const header = page + ' ' + seconds.toFixed(1) + ' s, draws/s=' + (this.draws / seconds).toFixed(2);
        // Keep entries short enough for the head unit's log. Summarize gaps
        // once per visit, with one counter per distinct millisecond interval.
        const ids = Array.from(this.gauges.keys());
        for (let i = 0; i < ids.length; i += 12) {
            const rates = [], gaps = [], late = [];
            for (const id of ids.slice(i, i + 12)) {
                const g = this.gauges.get(id);
                rates.push(id + '=' + (g.count / seconds).toFixed(2));
                let rank = Math.ceil((g.count - g.late - 1) * 0.95), p95 = '-';
                for (const [ms, n] of Array.from(g.gaps).sort((a, b) => a[0] - b[0])) {
                    rank -= n;
                    if (rank <= 0) { p95 = ms; break; }
                }
                const first = g.first === null ? '-' : g.first - this.start;
                const tail = end - (g.last === null ? this.start : g.last);
                gaps.push(id + '=' + [p95, g.gaps.size ? g.max : '-', first, tail].join('/'));
                if (g.late) late.push(id + '=' + g.late);
            }
            logger.info(header + ', valid samples/s ' + rates.join(' '));
            logger.info(page + ' gap ms (p95/max/first/tail) ' + gaps.join(' '));
            if (late.length) logger.info(page + ' out-of-order samples excluded from gaps ' + late.join(' '));
        }
    }
}

module.exports = { SampleVisit };
