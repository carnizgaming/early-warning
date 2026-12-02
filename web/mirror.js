// Copies the public feeds that web pages aren't allowed to read (no Access-Control-Allow-Origin) into <outDir>/mirror,
// for the web version to read instead. Runs on GitHub every 15 minutes (.github/workflows/pages.yml).
// Only fixed feeds that are the same for everyone are copied: never a search built from someone's location.
// A feed that isn't due yet (its everyMinutes), or that fails, keeps the copy already published at <liveBase>.
// usage: node web/mirror.js <outDir> [liveBase, e.g. https://name.github.io/early-warning]
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const { buildFeeds, MET_REGIONS } = require('../src/feeds');
const [out, liveBase] = process.argv.slice(2);
const PER_USER = new Set(['local-news', 'roads-news', 'power-news', 'paper']);   // same list as web/app.js
const UA = 'EarlyWarningDashboard/1.0 (web mirror)', ORIGIN = 'https://example.github.io';
const DIRECT_RECHECK_MIN = 24 * 60;   // a feed browsers can read directly is re-tested once a day
// copied even though browsers may read it: GDELT allows very few requests and answers the rest with an error browsers
// can't read, so one copy every 6 hours beats every visitor asking
const ALWAYS = new Set(['gdelt']);

// every fixed feed any visitor could get: each UK nation and Met Office region (with National Grid power cuts and
// Traffic Wales), and the US. The places are placeholders; only feeds whose address doesn't depend on them are kept.
function allFeeds() {
  const homes = [];
  for (const country of ['England', 'Wales', 'Scotland', 'Northern Ireland']) for (const metRegion of Object.keys(MET_REGIONS))
    homes.push({ nation: 'GB', country, metRegion, dno: 'NGED', roads: ['A1'], lat: 0, lon: 0, name: 'x' });
  homes.push({ nation: 'US', state: 'x', stateAbbr: 'XX', lat: 0, lon: 0, name: 'x' });
  const byUrl = new Map();
  for (const home of homes) for (const f of buildFeeds({ home }))
    if (f.url && !PER_USER.has(f.id) && !f.url.includes('{') && !/[?&](lat|latitude|point|geometry)=/.test(f.url) && !byUrl.has(f.url)) byUrl.set(f.url, f);
  return [...byUrl.values()];
}
const minsSince = t => t ? (Date.now() - new Date(t)) / 60000 : Infinity;
async function get(url, origin) {
  const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: '*/*', ...(origin ? { Origin: ORIGIN } : {}) }, signal: AbortSignal.timeout(30000), redirect: 'follow' });
  if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
  return { text: await r.text(), cors: ['*', ORIGIN].includes(r.headers.get('access-control-allow-origin')) };
}
(async () => {
  const dir = path.join(out, 'mirror'); fs.mkdirSync(dir, { recursive: true });
  let prev = { urls: {}, direct: {} };
  if (liveBase) try { prev = await (await fetch(liveBase.replace(/\/$/, '') + '/mirror/index.json', { signal: AbortSignal.timeout(20000) })).json(); } catch { console.log('no published copy to build on yet'); }
  const index = { generated: new Date().toISOString(), urls: {}, direct: {} };
  const feeds = allFeeds(), counts = { fetched: 0, kept: 0, direct: 0, failed: 0 };
  const keep = async (url, p, why) => {   // reuse the published copy
    try { fs.writeFileSync(path.join(dir, p.file), (await get(liveBase.replace(/\/$/, '') + '/mirror/' + p.file)).text); index.urls[url] = p; counts.kept++; }
    catch (e) { counts.failed++; console.log(`FAIL ${p.feed}: ${why}; no copy to keep (${e.message})`); }
  };
  const work = feeds.map(f => async () => {
    const url = f.url, p = prev.urls[url];
    if (!ALWAYS.has(f.id) && prev.direct && minsSince(prev.direct[url]) < DIRECT_RECHECK_MIN) { index.direct[url] = prev.direct[url]; counts.direct++; return; }
    if (p && liveBase && minsSince(p.fetched) < (f.everyMinutes || 0)) return keep(url, p, 'not due');
    try {
      const { text, cors } = await get(url, true);
      if (cors && !ALWAYS.has(f.id)) { index.direct[url] = new Date().toISOString(); counts.direct++; return; }   // browsers can read it themselves
      const file = crypto.createHash('sha1').update(url).digest('hex').slice(0, 16) + '.txt';
      fs.writeFileSync(path.join(dir, file), text); index.urls[url] = { file, feed: f.id, fetched: new Date().toISOString() }; counts.fetched++;
    } catch (e) {
      if (p && liveBase) { console.log(`${f.id}: ${e.cause && e.cause.code || e.message}; keeping the copy from ${p.fetched}`); return keep(url, p, e.message); }
      counts.failed++; console.log(`FAIL ${f.id}: ${e.cause && e.cause.code || e.message}`);
    }
  });
  for (let i = 0; i < work.length; i += 6) await Promise.all(work.slice(i, i + 6).map(w => w()));
  fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify(index));
  console.log(`${feeds.length} feeds: ${counts.fetched} copied, ${counts.kept} kept from last time, ${counts.direct} readable directly, ${counts.failed} failed`);
})().catch(e => { console.error(e); process.exit(1); });
