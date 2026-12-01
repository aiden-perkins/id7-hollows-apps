'use strict';

const { TasuLink, EnetLink } = require('./link');
const { Bank } = require('./bank');
const milliseconds = require('./clock');

class Feed {
    constructor(channels, handlers, ctx) {
        this.channels = new Map(channels.map((c) => [c.id, c]));
        this.handlers = handlers;
        this.ctx = ctx;
        this.waiters = new Set();
        this.failedMemory = [new Set(), new Set()];
        this.running = false;
        this.task = null;
        this.link = null;
        this.message = '';
    }

    status(message) {
        if (this.running && this.message !== message) {
            this.message = message;
            this.handlers.onStatus(message);
        }
    }

    start() {
        if (this.task) return;
        this.running = true;
        this.task = this.connect().catch((e) => this.status(e.message));
    }

    wait(ms) {
        if (!this.running) return Promise.resolve();
        return new Promise((resolve) => {
            const finish = () => {
                clearTimeout(timer);
                this.waiters.delete(finish);
                resolve();
            };
            const timer = setTimeout(finish, ms);
            this.waiters.add(finish);
        });
    }

    wake() { Array.from(this.waiters).forEach((finish) => finish()); }

    async connect() {
        if (this.ctx.preview) { this.status('Live vehicle connection required'); return; }
        while (this.running) {
            let link, session;
            try {
                link = this.ctx.settings.get('transport') === 'tasu' ? new TasuLink(this.ctx) : new EnetLink(this.ctx);
                this.link = link;
                this.status('Connecting · ' + link.name);
                link.onClose = () => {
                    if (session && session.active) {
                        session.active = false;
                        this.status(link.name + ' disconnected');
                    }
                    if (this.handlers.onInvalidated) this.handlers.onInvalidated();
                    this.wake();
                };
                // A late native proxy must be released even after this attempt expired.
                let openError;
                Promise.resolve().then(() => link.open()).catch((e) => { openError = e; link.close(); });
                const until = milliseconds() + 4500;
                while (this.running && !link.ready && !link.closed && milliseconds() < until) await this.wait(40);
                if (!this.running) break;
                if (!link.ready) throw openError || new Error(link.name + ' unavailable');
                if (link.closed) throw new Error(link.name + ' disconnected');
                session = {
                    active: true, link, ambient: null, failedMemory: this.failedMemory,
                    reconnect: () => { session.active = false; this.wake(); },
                    wait: (ms) => this.wait(ms),
                    values: (updates, index, roundTrip) => {
                        if (this.running && session.active) this.handlers.onValues(updates, index, roundTrip);
                    },
                };
                this.session = session;
                const banks = [0, 1].map((index) => new Bank(session, index, this.channels));
                const tell = () => {
                    if (!session.active) return;
                    const connection = link.limit === 1 ? link.name + ' (serial)' : link.name;
                    this.status(connection + ' · DME ' + banks[0].statusText() + ' / DME2 ' + banks[1].statusText());
                };
                session.status = tell;
                tell();
                // Finish each bank independently. Cleanup starts after its own in-flight
                // request has settled, including a block definition accepted during stop().
                await Promise.all(banks.map(async (bank, index) => {
                    while (session.active) {
                        try { await bank.run(); }
                        catch (e) { this.ctx.log.warn('Telemetry DME' + (index + 1) + ': ' + e.message); }
                        finally { await bank.cleanup(); }
                        if (!session.active) break;
                        if (this.handlers.onInvalidated) this.handlers.onInvalidated(index);
                        bank.software = 'unavailable';
                        tell();
                        await this.wait(5000);
                        if (session.active) bank = banks[index] = new Bank(session, index, this.channels);
                    }
                }));
            } catch (e) {
                this.status(e.message);
            } finally {
                if (session) session.active = false;
                if (link) link.close();
                this.link = null;
                this.session = null;
            }
            if (this.running) await this.wait(1500);
        }
    }

    async stop() {
        this.running = false;
        if (this.session) this.session.active = false;
        else if (this.link) this.link.close();
        this.wake();
        if (this.task) await this.task;
        this.task = null;
    }
}

module.exports = { create: (channels, handlers, ctx) => new Feed(channels, handlers, ctx) };
