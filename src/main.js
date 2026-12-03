// Early Warning desktop app: runs the collector every few minutes in the background, shows the dashboard,
// keeps a coloured status icon in the system tray and pops up notifications for new serious alerts.
'use strict';
const { app, BrowserWindow, Tray, Menu, Notification, nativeImage, ipcMain, shell, screen } = require('electron');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { collect, pending } = require('./collector');
const { buildFeeds, MET_REGIONS } = require('./feeds');
const { locate } = require('./locate');
const { trayIcon, appIcon } = require('./icons');

if (!app.requestSingleInstanceLock()) { app.quit(); }
app.setAppUserModelId('uk.prepping.earlywarning');   // Windows notifications need this

if (process.env.EW_USERDATA) app.setPath('userData', process.env.EW_USERDATA);   // used for testing
const userDir = app.getPath('userData');
const dataDir = path.join(userDir, 'data');
const settingsFile = path.join(userDir, 'settings.json');
const logFile = path.join(dataDir, 'collector.log');
fs.mkdirSync(dataDir, { recursive: true });

let settings = null, lastData = null, timer = null;
// when the refresh in progress started (0: none), and which refresh is current. A refresh normally takes under a minute;
// one still going after STUCK_MS is abandoned so a single hang can't stop the app updating (it did for 22 hours on 2 Dec 2026)
let running = 0, runId = 0;
const STUCK_MS = 4 * 60000;
let dashWin = null, setWin = null, tray = null, quitting = false;

function log(m) {
  const line = `${new Date().toISOString().replace('T', ' ').slice(0, 19)} ${m}\n`;
  try { if (fs.existsSync(logFile) && fs.statSync(logFile).size > 1e6) fs.unlinkSync(logFile); fs.appendFileSync(logFile, line); } catch {}
}
function loadSettings() { try { return JSON.parse(fs.readFileSync(settingsFile, 'utf8')); } catch { return null; } }
function saveSettings(s) { fs.writeFileSync(settingsFile, JSON.stringify(s, null, 1)); settings = s; }
function loadLast() { try { return JSON.parse(fs.readFileSync(path.join(dataDir, 'data.json'), 'utf8')); } catch { return null; } }

// ---------------- collection ----------------
async function runCollect(reason = 'timer') {
  if (!settings) return;
  if (running && Date.now() - running < STUCK_MS) return;
  if (running) log(`STUCK the refresh started ${Math.round((Date.now() - running) / 60000)} min ago never finished; starting again. Still waiting on: ${pending().join(', ') || 'no downloads (stuck elsewhere)'}`);
  const id = ++runId; running = Date.now();
  try {
    const { data, fresh } = await collect(settings, buildFeeds(settings), dataDir, log);
    if (id !== runId) return;   // a newer refresh took over from this stuck one
    lastData = data;
    fs.writeFileSync(path.join(dataDir, 'data.json'), JSON.stringify(data));
    if (dashWin && !dashWin.isDestroyed()) dashWin.webContents.send('ew:data', data);
    updateTray();
    if (settings.notifications !== false) notify(fresh);
    // most feeds failing usually means the network isn't up yet (just after start-up or waking): try again in a minute,
    // not at the next 5-minute refresh, so the panels don't sit empty
    const live = data.sources.filter(s => s.ok !== null), ok = live.filter(s => s.ok).length;
    if (live.length && ok < live.length / 2 && reason !== 'retry') { log(`only ${ok}/${live.length} feeds answered; trying again in a minute`); setTimeout(() => runCollect('retry'), 60000); }
  } catch (e) { log('ERROR ' + (e.stack || e.message)); }
  finally { if (id === runId) running = 0; }
}
function schedule() {
  clearInterval(timer);
  timer = setInterval(() => runCollect(), Math.max(2, settings.refreshMinutes || 5) * 60000);
  // catch up after the computer wakes from sleep
  setInterval(() => { if (lastData && (Date.now() - new Date(lastData.generated)) > (settings.refreshMinutes || 5) * 2 * 60000) runCollect('wake'); }, 60000);
}
function notify(fresh) {
  if (!Notification.isSupported()) return;
  for (const i of fresh.slice(0, 3)) {
    const n = new Notification({ title: i.level === 'critical' ? 'EARLY WARNING: CRITICAL' : 'Early warning', body: `${i.title}\n${i.source}`, icon: nativeImage.createFromBuffer(appIcon(128)), urgency: i.level === 'critical' ? 'critical' : 'normal' });
    n.on('click', () => showDashboard());
    n.show();
  }
}

// ---------------- tray ----------------
const LABEL = { info: 'All clear', watch: 'Watch', warning: 'Warning', critical: 'CRITICAL' };
function updateTray() {
  if (!tray) return;
  const lvl = lastData ? lastData.overall : 'stale';
  tray.setImage(nativeImage.createFromBuffer(trayIcon(lvl, process.platform === 'darwin' ? 22 : 32)));
  const why = lastData && lastData.reasons.length ? ' - ' + lastData.reasons[0] : '';
  tray.setToolTip(`Early Warning: ${LABEL[lvl] || 'starting'}${why}`.slice(0, 120));
}
function buildTray() {
  try { tray = new Tray(nativeImage.createFromBuffer(trayIcon('stale', 32))); } catch (e) { log('Tray unavailable: ' + e.message); return; }
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open dashboard', click: () => showDashboard() },
    { label: 'Refresh now', click: () => runCollect('manual') },
    { label: 'Settings', click: () => showSettings() },
    { type: 'separator' },
    { label: 'Start with this computer', type: 'checkbox', checked: getAutostart(), click: m => setAutostart(m.checked) },
    { type: 'separator' },
    { label: 'Quit Early Warning', click: () => { quitting = true; app.quit(); } }
  ]));
  tray.on('click', () => showDashboard());
  updateTray();
}

// ---------------- start with the computer ----------------
const linuxAutostart = path.join(os.homedir(), '.config', 'autostart', 'early-warning.desktop');
function getAutostart() {
  if (process.platform === 'linux') return fs.existsSync(linuxAutostart);
  return app.getLoginItemSettings().openAtLogin;
}
function setAutostart(on) {
  if (process.platform === 'linux') {
    if (on) { fs.mkdirSync(path.dirname(linuxAutostart), { recursive: true }); fs.writeFileSync(linuxAutostart, `[Desktop Entry]\nType=Application\nName=Early Warning\nExec="${process.env.APPIMAGE || process.execPath}" --hidden\nX-GNOME-Autostart-enabled=true\n`); }
    else try { fs.unlinkSync(linuxAutostart); } catch {}
  } else app.setLoginItemSettings({ openAtLogin: on, args: ['--hidden'] });
}

// ---------------- windows ----------------
function lockDown(win) {
  // links open in the normal browser, never inside the app
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('file:')) { e.preventDefault(); if (/^https?:/.test(url)) shell.openExternal(url); } });
  // if the page's process dies the window goes blank and stays blank until the app restarts: note why, then reload it
  // (at most 3 times in 10 minutes, so a page that crashes on load doesn't loop forever)
  const reloads = [];
  win.webContents.on('render-process-gone', (e, d) => {
    log(`WINDOW page stopped (${d.reason}, exit code ${d.exitCode})`);
    if (win.isDestroyed() || d.reason === 'clean-exit') return;
    const now = Date.now(); while (reloads.length && now - reloads[0] > 600000) reloads.shift();
    if (reloads.length >= 3) { log('WINDOW not reloading again: it stopped 3 times in 10 minutes'); return; }
    reloads.push(now); setTimeout(() => { if (!win.isDestroyed()) win.webContents.reload(); }, 1000);
  });
  win.on('unresponsive', () => log('WINDOW page not responding'));
  win.on('responsive', () => log('WINDOW page responding again'));
}
function showDashboard() {
  if (dashWin && !dashWin.isDestroyed()) { if (dashWin.webContents.isCrashed()) dashWin.webContents.reload(); dashWin.show(); dashWin.focus(); return; }
  const b = settings && settings.window, wa = screen.getPrimaryDisplay().workArea;
  dashWin = new BrowserWindow({
    width: b ? b.width : Math.min(1600, wa.width), height: b ? b.height : Math.min(950, wa.height), x: b ? b.x : undefined, y: b ? b.y : undefined,
    backgroundColor: '#0b0e12', title: 'Early Warning', icon: nativeImage.createFromBuffer(appIcon(256)), autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  lockDown(dashWin);
  dashWin.loadFile(path.join(__dirname, 'ui', 'dashboard.html'));
  if (settings && settings.window && settings.window.maximized) dashWin.maximize();
  const remember = () => { if (!dashWin || dashWin.isDestroyed() || !settings) return; settings.window = { ...dashWin.getNormalBounds(), maximized: dashWin.isMaximized() }; saveSettings(settings); };
  dashWin.on('resized', remember); dashWin.on('moved', remember);
  dashWin.on('close', e => { remember(); if (!quitting && tray) { e.preventDefault(); dashWin.hide(); } });
}
function showSettings() {
  if (setWin && !setWin.isDestroyed()) { setWin.show(); setWin.focus(); return; }
  setWin = new BrowserWindow({
    width: 760, height: 860, backgroundColor: '#0b0e12', title: 'Early Warning - Settings', icon: nativeImage.createFromBuffer(appIcon(256)), autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  lockDown(setWin);
  setWin.loadFile(path.join(__dirname, 'ui', 'settings.html'));
  setWin.on('closed', () => { setWin = null; if (!settings) { quitting = true; app.quit(); } });
}

// ---------------- IPC ----------------
ipcMain.handle('ew:get-data', () => lastData);
ipcMain.handle('ew:refresh', async () => { await runCollect('manual'); return lastData; });
ipcMain.handle('ew:get-settings', () => ({ settings, metRegions: MET_REGIONS, autostart: getAutostart(), feeds: settings ? buildFeeds({ ...settings, disabledFeeds: [] }).map(f => ({ id: f.id, name: f.name, panel: f.panel })) : [] }));
ipcMain.handle('ew:feeds-for', (e, s) => buildFeeds({ ...s, disabledFeeds: [] }).map(f => ({ id: f.id, name: f.name, panel: f.panel })));
ipcMain.handle('ew:locate', async (e, postcode) => { try { return { ok: true, home: await locate(postcode) }; } catch (err) { return { ok: false, error: String(err.message || err) }; } });
ipcMain.handle('ew:save-settings', async (e, s, autostart) => {
  const first = !settings;
  saveSettings({ refreshMinutes: 5, notifications: true, ...(settings || {}), ...s });
  if (autostart !== undefined) setAutostart(!!autostart);
  if (first) { schedule(); }
  for (const f of fs.readdirSync(dataDir)) if (/^(cache|fail)-/.test(f)) try { fs.unlinkSync(path.join(dataDir, f)); } catch {}   // location may have changed
  if (setWin) setWin.close();
  showDashboard();
  runCollect('settings');
  return true;
});
ipcMain.handle('ew:open-settings', () => showSettings());
ipcMain.handle('ew:open-log', () => shell.openPath(logFile));

// ---------------- start up ----------------
app.on('second-instance', () => showDashboard());
// the graphics process restarting can also blank the window for a moment; note it so a blank window can be explained later
app.on('child-process-gone', (e, d) => log(`WINDOW ${d.type} process stopped (${d.reason}, exit code ${d.exitCode})`));
app.whenReady().then(() => {
  settings = loadSettings();
  lastData = loadLast();
  buildTray();
  if (!settings) { showSettings(); return; }   // first run: set up location
  schedule();
  if (!process.argv.includes('--hidden')) showDashboard();
  runCollect('startup');
});
app.on('window-all-closed', () => { if (!tray || quitting) app.quit(); });
app.on('before-quit', () => { quitting = true; });
app.on('activate', () => { if (settings) showDashboard(); });
