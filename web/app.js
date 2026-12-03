// Early Warning in a web browser. The same collector and screens as the desktop app, run in the visitor's browser:
// - settings, history and caches are kept in this browser's storage (web/shims/fs.js) and never sent anywhere;
// - feeds that let web pages read them are fetched straight from the source;
// - feeds that don't are read from mirror/, a copy GitHub refreshes every 15 minutes (web/mirror.js).
//   Only fixed public feeds are copied, never anything built from a visitor's location.
'use strict';
const { collect, pending } = require('../src/collector');
const { buildFeeds, MET_REGIONS } = require('../src/feeds');
const { locate } = require('../src/locate');
const fs = require('fs');   // web/shims/fs.js

const DIR = 'ew', DATA = DIR + '/data', SETTINGS = DIR + '/settings.json', LOG = DATA + '/collector.log', LAST = DATA + '/data.json';
// Searches built from a visitor's own area can't be read by a web page, and copying them would mean sending that area to
// GitHub, so in the browser they become links that open the same search.
const PER_USER = new Set(['local-news', 'roads-news', 'power-news', 'paper']);
const PER_USER_NOTE = 'Searches for your area only run in the desktop app: news sites don\'t let web pages read them. Open the link for the same search.';
const page = /settings\.html$/.test(location.pathname) ? 'settings' : 'dashboard';

// ---------------- fetch: mirror for blocked feeds, plain requests for the rest ----------------
const realFetch = window.fetch.bind(window);
let mirror = null, mirrorAt = 0;
async function mirrorIndex() {
  if (!mirror || Date.now() - mirrorAt > 60000) {
    try { const r = await realFetch('mirror/index.json', { cache: 'no-cache' }); if (r.ok) { mirror = await r.json(); mirrorAt = Date.now(); } } catch {}
  }
  return mirror || { urls: {} };
}
window.fetch = async (input, init = {}) => {
  const url = typeof input === 'string' ? input : input.url;
  // no custom headers: a User-Agent header would make the browser ask permission first, which most of these sites refuse
  const opts = { signal: init.signal, redirect: 'follow' };
  const m = (await mirrorIndex()).urls[url];
  return m ? realFetch('mirror/' + m.file, { ...opts, cache: 'no-cache' }) : realFetch(url, opts);
};

// ---------------- storage ----------------
const readJson = (p, d) => { try { return JSON.parse(fs.readFileSync(p)); } catch { return d; } };
const loadSettings = () => readJson(SETTINGS, null);
function log(m) {
  const line = `${new Date().toISOString().replace('T', ' ').slice(0, 19)} ${m}\n`;
  try { const old = fs.existsSync(LOG) ? fs.readFileSync(LOG) : ''; fs.writeFileSync(LOG, (old.length > 150000 ? old.slice(-100000) : old) + line); } catch {}
}
function webFeeds(s) {
  return buildFeeds(s).map(f => !PER_USER.has(f.id) ? f : {
    ...f, kind: 'link', note: PER_USER_NOTE,
    link: f.url && f.url.includes('news.google.com/rss/search') ? f.url.replace('/rss/search', '/search') : f.link
  });
}

// ---------------- collecting ----------------
let settings = loadSettings(), lastData = readJson(LAST, null);
let running = 0, runId = 0;   // as in src/main.js: a refresh still going after STUCK_MS is abandoned
const STUCK_MS = 4 * 60000;
const listeners = [];
const tell = d => { for (const cb of listeners) try { cb(d); } catch {} };
// several open tabs share one storage: only one collects at a time, the others pick its result up
const LOCK = 'ew-collecting';
const lockedByOther = () => { try { return Date.now() - (+localStorage.getItem(LOCK) || 0) < 120000; } catch { return false; } };
async function runCollect(reason = 'timer') {
  if (!settings || (running && Date.now() - running < STUCK_MS) || (reason !== 'manual' && lockedByOther())) return lastData;
  if (running) log(`STUCK the refresh started ${Math.round((Date.now() - running) / 60000)} min ago never finished; starting again. Still waiting on: ${pending().join(', ') || 'nothing'}`);
  const id = ++runId; running = Date.now(); try { localStorage.setItem(LOCK, String(Date.now())); } catch {}
  try {
    const { data, fresh } = await collect(settings, webFeeds(settings), DATA, log);
    if (id !== runId) return lastData;   // a newer refresh took over from this stuck one
    lastData = data; fs.writeFileSync(LAST, JSON.stringify(data)); tell(data);
    if (settings.notifications !== false) notify(fresh);
    const live = data.sources.filter(s => s.ok !== null), ok = live.filter(s => s.ok).length;
    if (live.length && ok < live.length / 2 && reason !== 'retry') { log(`only ${ok}/${live.length} feeds answered; trying again in a minute`); setTimeout(() => runCollect('retry'), 60000); }
  } catch (e) { log('ERROR ' + (e.stack || e.message)); }
  finally { if (id === runId) { running = 0; try { localStorage.removeItem(LOCK); } catch {} } }
  return lastData;
}
function notify(fresh) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  for (const i of fresh.slice(0, 3)) try { new Notification(i.level === 'critical' ? 'EARLY WARNING: CRITICAL' : 'Early warning', { body: `${i.title}\n${i.source}`, tag: i.id }); } catch {}
}
const every = () => Math.max(2, (settings && settings.refreshMinutes) || 5) * 60000;
const stale = () => !lastData || Date.now() - new Date(lastData.generated) > every();
// another tab finished a refresh: show it here too
addEventListener('storage', e => { if (e.key === 'ewfs:' + LAST) { lastData = readJson(LAST, lastData); if (lastData) tell(lastData); } });

// ---------------- the same calls the desktop app's pages use (see src/preload.js) ----------------
window.ew = {
  getData: async () => { if (settings && stale()) runCollect(lastData ? 'wake' : 'startup'); return lastData; },
  refresh: () => runCollect('manual'),
  onData: cb => listeners.push(cb),
  getSettings: async () => ({ settings, metRegions: MET_REGIONS, autostart: false, feeds: settings ? webFeeds({ ...settings, disabledFeeds: [] }).map(f => ({ id: f.id, name: f.name, panel: f.panel })) : [] }),
  feedsFor: async s => webFeeds({ ...s, disabledFeeds: [] }).map(f => ({ id: f.id, name: f.name, panel: f.panel })),
  locate: async pc => { try { return { ok: true, home: await locate(pc) }; } catch (err) { return { ok: false, error: String(err.message || err) }; } },
  saveSettings: async s => {
    if (s.notifications && 'Notification' in window && Notification.permission === 'default') try { await Notification.requestPermission(); } catch {}
    settings = { refreshMinutes: 5, notifications: true, ...(settings || {}), ...s };
    fs.writeFileSync(SETTINGS, JSON.stringify(settings));
    for (const f of fs.readdirSync(DATA)) if (/^(cache|fail)-/.test(f)) fs.unlinkSync(DATA + '/' + f);   // the location may have changed
    fs.unlinkSync(LAST); location.href = './';
    return true;
  },
  openSettings: () => { location.href = 'settings.html'; },
  openLog: () => {
    const text = fs.existsSync(LOG) ? fs.readFileSync(LOG) : 'Nothing logged yet.';
    const w = window.open('', '_blank'); if (w) { w.document.title = 'Early Warning log'; const pre = w.document.createElement('pre'); pre.textContent = text; w.document.body.appendChild(pre); }
  }
};

// ---------------- page set-up ----------------
if (page === 'dashboard') {
  if (!settings) location.replace('settings.html');   // first visit: choose a location
  else setInterval(() => { if (stale()) runCollect(); }, 30000);
}
if (page === 'settings') addEventListener('DOMContentLoaded', () => {
  const auto = document.getElementById('auto'); if (auto) auto.closest('label').style.display = 'none';   // no tray in a browser
  const lead = document.getElementById('lead');
  if (lead) lead.insertAdjacentHTML('beforeend', ' <b>Your postcode and settings are kept in this browser only.</b>');
  // its own paragraph: the page rewrites the first text of the sources line (#srcs) for US/UK
  if (lead) lead.insertAdjacentHTML('afterend', '<p class="small" style="margin-top:-6px">This is the web version: it refreshes while the page is open. The <a href="https://github.com/carnizgaming/early-warning/releases/latest" target="_blank" rel="noopener">desktop app</a> also searches local news, sits in the tray and keeps watching in the background.</p>');
});
