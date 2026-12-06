'use strict';
const fs = require('fs');
const path = require('path');

function directory(dir, create) {
    if (create) {
        try { fs.mkdirSync(dir, 0o700); } catch (error) { if (error.code !== 'EEXIST') throw error; }
    }
    if (!fs.lstatSync(dir).isDirectory()) throw new Error('Expected a regular folder: ' + path.basename(dir));
    return dir;
}

function readFile(file, limit) {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
        const stat = fs.fstatSync(fd);
        if (!stat.isFile() || stat.size > limit) throw new Error('Expected a regular file of at most ' + limit + ' bytes.');
        const data = Buffer.alloc(stat.size);
        let offset = 0;
        while (offset < data.length) {
            const count = fs.readSync(fd, data, offset, data.length - offset, null);
            if (!count) throw new Error('File changed while reading. Refresh and try again.');
            offset += count;
        }
        const after = fs.fstatSync(fd);
        if (after.size !== stat.size || after.mtime.getTime() !== stat.mtime.getTime())
            throw new Error('File changed while reading. Refresh and try again.');
        return data;
    } finally { fs.closeSync(fd); }
}

module.exports = { directory, readFile };
