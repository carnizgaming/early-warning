// Browser stand-in for the parts of Node's fs the collector uses. Files live in this browser's localStorage
// (keys "ewfs:<path>"), so a visitor's settings, history and caches never leave their browser.
'use strict';
const P = 'ewfs:';
const get = p => { try { const v = localStorage.getItem(P + p); return v === null ? null : JSON.parse(v); } catch { return null; } };
function put(p, rec) {
  const s = JSON.stringify(rec);
  try { localStorage.setItem(P + p, s); }
  catch {   // storage full: drop the feed caches (they refill on the next refresh) and try once more
    for (const k of Object.keys(localStorage)) if (k.startsWith(P) && /\/cache-/.test(k)) localStorage.removeItem(k);
    try { localStorage.setItem(P + p, s); } catch {}
  }
}
const enoent = p => Object.assign(new Error(`ENOENT: no such file, '${p}'`), { code: 'ENOENT' });
const keys = () => { try { return Object.keys(localStorage); } catch { return []; } };
module.exports = {
  readFileSync(p) { const r = get(p); if (!r) throw enoent(p); return r.d; },
  writeFileSync(p, d) { put(p, { m: Date.now(), d: String(d) }); },
  appendFileSync(p, d) { const r = get(p); put(p, { m: Date.now(), d: (r ? r.d : '') + d }); },
  existsSync(p) { return get(p) !== null || keys().some(k => k.startsWith(P + p.replace(/\/$/, '') + '/')); },
  statSync(p) { const r = get(p); if (!r) throw enoent(p); return { mtimeMs: r.m, size: r.d.length, isFile: () => true, isDirectory: () => false }; },
  unlinkSync(p) { try { localStorage.removeItem(P + p); } catch {} },
  renameSync(a, b) { const r = get(a); if (!r) throw enoent(a); put(b, r); try { localStorage.removeItem(P + a); } catch {} },
  mkdirSync() {},
  rmSync(p) { for (const k of keys()) if (k === P + p || k.startsWith(P + p.replace(/\/$/, '') + '/')) localStorage.removeItem(k); },
  readdirSync(d) { const pre = P + d.replace(/\/$/, '') + '/'; return keys().filter(k => k.startsWith(pre)).map(k => k.slice(pre.length)).filter(n => !n.includes('/')); }
};
