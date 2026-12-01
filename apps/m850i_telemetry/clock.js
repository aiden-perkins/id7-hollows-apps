'use strict';

// The head unit can adjust its wall clock while a measurement session is active.
module.exports = function milliseconds() {
    const t = process.hrtime();
    return t[0] * 1000 + t[1] / 1e6;
};
