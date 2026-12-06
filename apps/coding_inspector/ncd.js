'use strict';

// BMW's published E-Sys readout example uses addressed Motorola S-records.
// A file with a different encoding can still be archived and compared by file offset.
const MAX_FILE = 2 * 1024 * 1024;
const ROW = 16;
const WIDTH = { 0: 2, 1: 2, 2: 3, 3: 4, 5: 2, 6: 3, 7: 4, 8: 3, 9: 2 };
const hex = (n, width) => n.toString(16).toUpperCase().padStart(width || 2, '0');
const address = (n) => '0x' + hex(n, 6);
const rowStart = (n) => n - n % ROW;

function identity(name) {
    // Also accept the .caf. spelling and the dotted patch number in the older manual.
    const pattern = /(?:^|[^a-z0-9])(CAFD[_-][0-9a-f]{8}(?:\.caf\.|[_.-])\d{3}[_.-]\d{3}[_.-]\d{3})(?![0-9a-z])/ig;
    const match = pattern.exec(name);
    if (!match || pattern.exec(name)) return null;
    return match[1].toUpperCase().replace('.CAF.', '_').replace(/[.-]/g, '_');
}

function decode(bytes) {
    if (!bytes.length || bytes.length > MAX_FILE) throw new Error('An NCD must contain 1 byte to 2 MiB.');
    let pos = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
    while (pos < bytes.length && (bytes[pos] === 32 || (bytes[pos] >= 9 && bytes[pos] <= 13))) pos++;
    if (!/^S\d$/i.test(bytes.toString('latin1', pos, pos + 2))) {
        return { format: 'opaque', size: bytes.length, records: null, spans: [{ start: 0, bytes }] };
    }

    const chunks = [];
    let countRecord = false, ended = false;
    let headers = 0, headerCafd = null;
    const text = bytes.toString('utf8'), lines = /([^\r\n]*)(?:\r\n|\r|\n|$)/g;
    let lineNumber = 0;
    while (lines.lastIndex < text.length) {
        const line = lines.exec(text)[1].trim();
        lineNumber++;
        if (!line) continue;
        const invalid = (why) => { throw new Error('S-record line ' + lineNumber + ': ' + why); };
        if (ended) invalid('data after termination');
        if (line.length > 514 || !/^S[012356789](?:[0-9a-f]{2})+$/i.test(line)) invalid('invalid record or hex digit');
        const type = Number(line[1]), width = WIDTH[type];
        const record = Buffer.from(line.slice(2), 'hex');
        if (record[0] !== record.length - 1 || record[0] < width + 1) invalid('byte count mismatch');
        let sum = 0;
        for (const octet of record) sum += octet;
        if ((sum & 255) !== 255) invalid('checksum mismatch');
        const at = record.readUIntBE(1, width);
        const data = record.slice(1 + width, record.length - 1);
        if (type === 0) {
            if (chunks.length || countRecord) invalid('unexpected header');
            // E-Sys stores the four-byte CAFD number and three revision bytes in S0.
            if (++headers === 1 && at === 0 && data.length === 7) {
                const revision = Array.from(data.slice(4), (v) => String(v).padStart(3, '0')).join('_');
                headerCafd = 'CAFD_' + hex(data.readUInt32BE(0), 8) + '_' + revision;
            } else headerCafd = null;
        } else if (type <= 3) {
            if (countRecord) invalid('data after record count');
            if (at + data.length > Math.pow(256, width)) invalid('record crosses address limit');
            if (chunks.length >= 65536) invalid('more than 65,536 data records');
            chunks.push({ start: at, bytes: data });
        } else {
            if (data.length) invalid('unexpected control record payload');
            if (type <= 6) {
                if (countRecord || at !== chunks.length) invalid('data record count mismatch');
                countRecord = true;
            } else ended = true;
        }
    }
    chunks.sort((a, b) => a.start - b.start);
    const spans = [];
    let parts = [], first = 0, end = 0, size = 0;
    function finishSpan() {
        if (parts.length) spans.push({ start: first, bytes: Buffer.concat(parts, end - first) });
        parts = [];
    }
    for (const chunk of chunks) {
        if (!chunk.bytes.length) continue;
        if (parts.length && chunk.start < end) throw new Error('Overlapping S-records at ' + address(chunk.start));
        if (chunk.start !== end) finishSpan();
        if (!parts.length) first = chunk.start;
        parts.push(chunk.bytes);
        end = chunk.start + chunk.bytes.length;
        size += chunk.bytes.length;
    }
    finishSpan();
    if (!size) throw new Error('The S-record file contains no addressed data.');
    return { format: 'srecord', records: chunks.length, size, spans, headerCafd };
}

// Locate the first span ending after the address. Sparse gaps never allocate memory.
function firstSpan(image, at) {
    let low = 0, high = image.spans.length;
    while (low < high) {
        const mid = Math.floor((low + high) / 2), span = image.spans[mid];
        if (span.start + span.bytes.length <= at) low = mid + 1;
        else high = mid;
    }
    return low;
}

function read(image, at, length) {
    const result = Array(length).fill(null);
    for (let i = firstSpan(image, at); i < image.spans.length; i++) {
        const span = image.spans[i];
        if (span.start >= at + length) break;
        const stop = Math.min(at + length, span.start + span.bytes.length);
        for (let a = Math.max(at, span.start); a < stop; a++) result[a - at] = span.bytes[a - span.start];
    }
    return result;
}

function *rowAddresses(image) {
    let last = -ROW;
    for (const span of image.spans) {
        for (let at = Math.max(last + ROW, rowStart(span.start)); at < span.start + span.bytes.length; at += ROW) {
            last = at;
            yield at;
        }
    }
}

function comparisonIssue(a, b) {
    if (a.format !== b.format) return 'Record addresses and file offsets cannot be aligned.';
    if (a.cafd && b.cafd && a.cafd !== b.cafd) return 'The CAFD identifiers or revisions differ.';
    return '';
}

async function compare(a, b, stillCurrent) {
    const issue = comparisonIssue(a, b);
    if (issue) throw new Error(issue);
    const result = { rows: [], changed: 0, added: 0, removed: 0 };
    const left = rowAddresses(a), right = rowAddresses(b);
    let x = left.next(), y = right.next(), scanned = 0;
    while (!x.done || !y.done) {
        const at = Math.min(x.done ? Infinity : x.value, y.done ? Infinity : y.value);
        const before = read(a, at, ROW), after = read(b, at, ROW);
        let differs = false;
        for (let i = 0; i < ROW; i++) {
            if (before[i] === after[i]) continue;
            differs = true;
            if (before[i] === null) result.added++;
            else if (after[i] === null) result.removed++;
            else result.changed++;
        }
        if (differs) result.rows.push(at);
        if (x.value === at) x = left.next();
        if (y.value === at) y = right.next();
        if (++scanned % 512 === 0) {
            await new Promise((resolve) => setImmediate(resolve));
            if (!stillCurrent()) return null;
        }
    }
    return stillCurrent() ? result : null;
}

function byteText(values) {
    return values.map((v) => v === null ? '--' : hex(v)).join(' ');
}

module.exports = { MAX_FILE, ROW, hex, address, identity, decode, read, rowAddresses, compare, comparisonIssue, byteText };
