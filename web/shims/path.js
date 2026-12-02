// Browser stand-in for the parts of Node's path the collector uses (forward slashes only).
'use strict';
const join = (...a) => a.filter(x => x !== '' && x !== undefined).join('/').replace(/\/+/g, '/');
const basename = p => String(p).split('/').pop();
const dirname = p => { const s = String(p).split('/'); s.pop(); return s.join('/') || '.'; };
module.exports = { join, basename, dirname, sep: '/' };
