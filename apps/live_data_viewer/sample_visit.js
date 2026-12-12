'use strict';

class SampleVisit {
    constructor(page, ids, start) {
        this.page = page; this.start = start; this.draws = 0;
        this.requests = { accepted: 0, peak: 0, batches: 0, largest: 0, sizeFallbacks: 0, combined: 0, complete: 0,
            busy: 0, timeouts: 0, queueMs: 0, elapsedMs: 0, lastReply: null, gaps: 0, gapMs: 0, longest: 0 };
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
    request(op, error, at) {
        if (op.queuedAt < this.start) return;
        const r = this.requests;
        if (error && error.busy) r.busy++;
        if (error && error.kind === 'timeout') r.timeouts++;
        if (op.refusedGrowth) r.sizeFallbacks++;
        if (!op.accepted) return;
        r.accepted++;
        r.peak = Math.max(r.peak, op.depth);
        r.queueMs += op.startedAt - op.queuedAt;
        r.elapsedMs += at - op.startedAt;
        const complete = !error && op.answer && op.answer.replies && op.answer.replies.size === op.widths.size;
        if (op.batch) {
            r.batches++;
            if (complete) r.largest = Math.max(r.largest, op.widths.size);
        }
        if (op.poll) {
            r.combined++;
            if (complete) r.complete++;
        }
        // Depth one starts with no outstanding ECU reads. A later refused
        // overlap probe cannot erase either gap around an admitted read.
        if (r.lastReply !== null && op.depth === 1 && op.startedAt >= r.lastReply) {
            const gap = op.startedAt - r.lastReply;
            r.gaps++; r.gapMs += gap; r.longest = Math.max(r.longest, gap);
        }
        r.lastReply = op.answer ? op.answer.receivedAt : null;
    }
    log(logger, end) {
        const seconds = (end - this.start) / 1000;
        if (seconds < 1) return;
        const page = { driving: 'Driving', status: 'Car Status', fuel: 'Fuel' }[this.page];
        const header = page + ' ' + seconds.toFixed(1) + ' s, draws/s=' + (this.draws / seconds).toFixed(2);
        const r = this.requests;
        if (r.accepted || r.busy || r.timeouts || r.sizeFallbacks) {
            const mean = (ms, n) => n ? (ms / n).toFixed(1) : '-';
            logger.info(page + ' diagnostic accepted/s=' + (r.accepted / seconds).toFixed(2) +
                ' peak=' + r.peak + ' batches=' + r.batches + ' max complete DIDs=' + r.largest +
                ' size fallbacks=' + r.sizeFallbacks + ' timing complete=' + r.complete + '/' + r.combined +
                ' busy=' + r.busy + ' timeouts=' + r.timeouts + ' mean queue/service ms=' +
                mean(r.queueMs, r.accepted) + '/' + mean(r.elapsedMs, r.accepted) +
                ' serial gap ms (mean/max)=' + mean(r.gapMs, r.gaps) + '/' + (r.gaps ? r.longest : '-'));
        }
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
