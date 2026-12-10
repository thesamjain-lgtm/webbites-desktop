'use strict';
// WebBites for Business – the Windows app. It opens WebBites' own website (dashboard.webbites.co for owners,
// roles.webbites.co for staff) in its own window, so every change to the website reaches it at once, and adds what a
// browser cannot do: printing bills and kitchen tickets straight to the chosen printer with no print box, starting
// with Windows, and updating itself. Only WebBites' own pages open inside it; the website gets no access to the
// computer beyond "print this page on that printer" (preload.js).
const { app, BrowserWindow, Menu, ipcMain, shell, session, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const L = require('./lib');
const H = require('./hub');
const os = require('os');

let autoUpdater = null;
try { ({ autoUpdater } = require('electron-updater')); } catch { /* a build without it */ }

const APP_NAME = 'WebBites for Business';
// 1.0.2: the app is now called "WebBites for Business" – its settings and sign-ins stay in the folder the earlier versions
// used ("Web Bites for Business"), so an updated computer keeps who uses it, its printers and staying signed in
app.setPath('userData', path.join(app.getPath('appData'), 'Web Bites for Business'));
if (!app.requestSingleInstanceLock()) { app.quit(); return; }
app.setAppUserModelId('co.webbites.business');

// ---- this PC's settings (who uses it, the default printer, the window) ----
const cfgFile = () => path.join(app.getPath('userData'), 'settings.json');
let cfg = {};
const loadCfg = () => { try { cfg = JSON.parse(fs.readFileSync(cfgFile(), 'utf8')) || {}; } catch { cfg = {}; } };
const saveCfg = () => { try { fs.writeFileSync(cfgFile(), JSON.stringify(cfg, null, 2)); } catch { /* read-only disk: keep going */ } };

let win = null;
const preload = path.join(__dirname, 'preload.js');
const webPrefs = { preload, contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: false, spellcheck: true,
  // online orders and kitchen tickets print by themselves (the website checks every few seconds): keep the page running
  // at full speed when the window is minimised or behind others
  backgroundThrottling: false };

function openStart() {
  const url = L.startUrl(cfg);
  if (url) win.loadURL(url); else win.loadFile(path.join(__dirname, 'start.html'));
}

function createWindow() {
  win = new BrowserWindow({ width: 1280, height: 820, minWidth: 900, minHeight: 600, show: false, title: APP_NAME, backgroundColor: '#fbfaf7',
    icon: path.join(__dirname, 'build', 'icon.ico'), autoHideMenuBar: false, webPreferences: webPrefs });
  if (cfg.bounds && cfg.bounds.width > 400) win.setBounds(cfg.bounds);
  if (cfg.maximized) win.maximize();
  win.once('ready-to-show', () => { win.show(); if (cfg.fullScreen) win.setFullScreen(true); });
  const keep = () => { if (!win || win.isDestroyed()) return; cfg.maximized = win.isMaximized(); if (!cfg.maximized && !win.isFullScreen()) cfg.bounds = win.getBounds(); saveCfg(); };
  win.on('resize', keep); win.on('move', keep);
  let asking = false;
  win.on('close', (e) => {
    if (cfg.dontAskOnClose || app.quitting) return;
    e.preventDefault(); if (asking) return; asking = true;
    dialog.showMessageBox(win, { type: 'question', title: APP_NAME, buttons: ['Close', 'Keep open'], defaultId: 1, cancelId: 1, noLink: true,
      message: 'Close WebBites for Business?', detail: 'Online orders and kitchen tickets set to print on this computer will not print until you open it again.', checkboxLabel: 'Do not ask again' })
      .then(({ response, checkboxChecked }) => { asking = false; if (response !== 0) return; if (checkboxChecked) { cfg.dontAskOnClose = true; saveCfg(); } app.quitting = true; app.quit(); }, () => { asking = false; });
  });
  win.webContents.on('did-fail-load', (e, code, desc, url, isMain) => {
    // -3: a load replaced by another one – not a failure
    if (isMain && code !== -3 && L.isOurs(url)) win.loadFile(path.join(__dirname, 'offline.html'), { query: { url } });
  });
  win.webContents.on('page-title-updated', (e, t) => { e.preventDefault(); win.setTitle(t && !/^web bites/i.test(t) ? `${t} – ${APP_NAME}` : APP_NAME); });
  openStart();
}

// ---- every window and page: only WebBites' own pages inside; links elsewhere open in the computer's browser ----
const LOCAL = ['start.html', 'offline.html'].map((f) => pathToFileURL(path.join(__dirname, f)).href);
const localPage = (url) => LOCAL.some((f) => String(url || '') === f || String(url || '').startsWith(`${f}?`) || String(url || '').startsWith(`${f}#`));
app.on('web-contents-created', (e, contents) => {
  contents.on('will-attach-webview', (ev) => ev.preventDefault());
  // a pop-up for signing in or paying may move between Google's / Razorpay's pages; the app's own window may not
  const popup = () => !!contents.opener;
  contents.on('will-navigate', (ev, url0) => {
    const url = ev.url || url0;
    if (L.isOurs(url) || localPage(url) || (popup() && L.isSignInPopup(url))) return;
    ev.preventDefault();
    if (L.canOpenOutside(url)) shell.openExternal(url);
  });
  contents.on('will-redirect', (ev, url0, inPlace, main0) => {
    const url = ev.url || url0; const main = ev.isMainFrame ?? main0;
    if (!main || L.isOurs(url) || (popup() && L.isSignInPopup(url))) return;
    ev.preventDefault();
    if (L.canOpenOutside(url)) shell.openExternal(url);
  });
  contents.setWindowOpenHandler(({ url }) => {
    if (L.isOurs(url) || L.isSignInPopup(url)) return { action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true, icon: path.join(__dirname, 'build', 'icon.ico'), webPreferences: webPrefs } };
    if (L.canOpenOutside(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
});

// ---- permissions: USB printers / cash drawers (Web Serial), notifications, clipboard … for WebBites' pages only ----
function setPermissions() {
  const s = session.defaultSession;
  s.setPermissionRequestHandler((wc, permission, cb, details) => cb(L.mayAllow(permission, (details && details.requestingUrl) || wc.getURL())));
  s.setPermissionCheckHandler((wc, permission, origin) => L.mayAllow(permission, origin || (wc && wc.getURL())));
  s.setDevicePermissionHandler((d) => d.deviceType === 'serial' && L.isOurs(d.origin));
  // the website's "Connect" for a printer or cash drawer on a USB cable: Windows lists its ports, the person picks one
  s.on('select-serial-port', (event, ports, wc, callback) => {
    event.preventDefault();
    if (!ports.length) { dialog.showMessageBox(win, { type: 'info', title: APP_NAME, message: 'No USB printer or cash drawer found', detail: 'Check that it is switched on and its USB cable is in, then try again.' }); callback(''); return; }
    const list = ports.slice(0, 8); const buttons = [...list.map((p) => `${p.displayName || p.portName}${p.portName ? ` (${p.portName})` : ''}`), 'Cancel'];
    dialog.showMessageBox(win, { type: 'question', title: APP_NAME, message: 'Which one is the printer (or cash drawer)?', buttons, cancelId: list.length, noLink: true })
      .then(({ response }) => callback(response < list.length ? list[response].portId : ''), () => callback(''));
  });
}

// ---- printing: the website asks to print the page it is showing (a bill or a ticket) on a printer, with no print box ----
const fromOurs = (e) => { try { return L.isOurs(e.senderFrame && e.senderFrame.url) && e.senderFrame === e.sender.mainFrame; } catch { return false; } };
const fromStart = (e) => { try { return localPage(e.senderFrame && e.senderFrame.url); } catch { return false; } };
ipcMain.handle('wb:printers', async (e) => {
  if (!fromOurs(e)) return [];
  return (await e.sender.getPrintersAsync()).map((p) => ({ name: p.name, displayName: p.displayName || p.name, isDefault: !!p.isDefault, thisPcDefault: p.name === cfg.defaultPrinter }));
});
let printing = Promise.resolve();
ipcMain.handle('wb:print', (e, opts) => {
  if (!fromOurs(e)) return { ok: false, error: 'Not a WebBites page' };
  const job = async () => {
    const printers = await e.sender.getPrintersAsync();
    const o = L.printOptions(opts, printers, cfg.defaultPrinter);
    if (!printers.length) return { ok: false, error: 'No printer is installed on this computer.' };
    return new Promise((res) => e.sender.print(o, (ok, why) => res({ ok, error: ok ? null : why || 'Not printed', deviceName: o.deviceName || null })));
  };
  // one print at a time on this PC (a bill and its KOT one after another)
  const p = printing.then(job, job); printing = p.catch(() => {}); return p;
});
ipcMain.handle('wb:choose', (e, kind) => {
  if (!fromStart(e) || !L.START[kind]) return false;
  cfg.start = kind; saveCfg(); buildMenu(); win.loadURL(L.START[kind].url); return true;
});
ipcMain.handle('wb:retry', (e, url) => {
  if (!fromStart(e)) return false;
  if (L.isOurs(url)) win.loadURL(url); else openStart();
  return true;
});

// ---- 1.2.0: WebBites Local – this computer as the outlet's hub, or joined to one (hub.js) ----
// The website's This device → WebBites Local asks for these; only WebBites' own pages may. The hub keeps a short
// journal of what the outlet's devices do offline; it never sends anything to WebBites.
let hub = null; let hubErr = ''; let lastOk = 0;
const pcName = () => { try { return os.hostname(); } catch { return 'This computer'; } };
async function startHub() {
  if (hub) return;
  const h = H.createHub({ dir: app.getPath('userData'), store: cfg.local.store, name: cfg.local.name || pcName() });
  try { await h.start(); hub = h; hubErr = ''; } catch (e) { hubErr = e && e.code === 'EADDRINUSE' ? `Another program is using port ${H.PORT} on this computer.` : 'The hub could not start on this computer.'; }
}
const memberOf = () => (cfg.local && cfg.local.role === 'MEMBER' ? H.member(cfg.local) : null);
const ok = (p) => p.then((r) => { lastOk = Date.now(); return r; });
ipcMain.handle('wb:local', async (e, what, arg) => {
  if (!fromOurs(e)) return null;
  const a = arg && typeof arg === 'object' ? arg : {};
  const lc = cfg.local || null;
  switch (String(what)) {
    case 'status': {
      if (!lc) return { role: null, name: pcName() };
      if (lc.role === 'HUB') return hub ? { ...hub.status(), error: '' } : { role: 'HUB', name: lc.name, orgId: lc.store.orgId, storeId: lc.store.storeId, storeName: lc.store.storeName, devices: [], error: hubErr || 'Starting…' };
      return { role: 'MEMBER', name: lc.name, hubName: lc.hubName, orgId: lc.orgId, storeId: lc.storeId, storeName: lc.storeName, address: lc.base, connected: Date.now() - lastOk < 20000 };
    }
    case 'makeHub': {
      if (lc) throw new Error('This computer is already part of WebBites Local. Leave it first.');
      if (!/^[A-Za-z0-9_-]{1,80}$/.test(String(a.storeId || '')) || !/^[A-Za-z0-9_-]{1,80}$/.test(String(a.orgId || ''))) throw new Error('Choose the store first.');
      cfg.local = { role: 'HUB', name: String(a.name || pcName()).slice(0, 40), store: { orgId: a.orgId, storeId: a.storeId, storeName: String(a.storeName || '').slice(0, 80) } }; saveCfg();
      await startHub(); if (!hub) { const m = hubErr; cfg.local = null; saveCfg(); throw new Error(m); }
      return { ...hub.status(), code: hub.newCode() };
    }
    case 'newCode': if (!hub) throw new Error('This computer is not the hub.'); return hub.newCode();
    case 'setMenu': return hub ? hub.setMenu(a.menu) : false; // 1.2.0: the menu phones and kiosks order from
    case 'removeDevice': return hub ? hub.removeDevice(String(a.id || '')) : false;
    case 'stopHub': if (hub) { await hub.stop(); hub = null; } if (lc && lc.role === 'HUB') { cfg.local = null; saveCfg(); } return true;
    case 'find': return H.findHubs(4000);
    case 'join': {
      if (lc) throw new Error('This computer is already part of WebBites Local. Leave it first.');
      const r = await H.joinHub({ address: a.address, code: a.code, name: String(a.name || pcName()).slice(0, 40) });
      if (a.storeId && r.storeId !== a.storeId) throw new Error(`That hub is for ${r.storeName || 'another store'}. Open this store's hub, or choose that store here.`);
      cfg.local = { role: 'MEMBER', base: r.base, token: r.token, hubId: r.hubId, epoch: r.epoch, hubName: r.name, name: String(a.name || pcName()).slice(0, 40), orgId: r.orgId, storeId: r.storeId, storeName: r.storeName }; saveCfg();
      lastOk = Date.now(); return { role: 'MEMBER', hubName: r.name, storeName: r.storeName };
    }
    case 'leave': if (lc && lc.role === 'MEMBER') { cfg.local = null; saveCfg(); } return true;
    case 'send': {
      const list = Array.isArray(a.entries) ? a.entries.slice(0, 500) : [];
      if (hub) return hub.send(list);
      const m = memberOf(); return m ? ok(m.send(list)) : null;
    }
    case 'pull': {
      if (hub) return hub.pull({ since: a.since, epoch: a.epoch });
      const m = memberOf(); return m ? ok(m.pull({ since: a.since, epoch: a.epoch, wait: Math.min(25000, Number(a.wait) || 0) })) : null;
    }
    default: return null;
  }
});

// ---- a test slip on the default printer (menu) ----
function testPrint(deviceName) {
  const t = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, javascript: false } });
  const html = `<!doctype html><meta charset="utf-8"><style>@page{margin:0}body{font:14px monospace;width:72mm;margin:0;padding:4mm 2mm;text-align:center}h1{font-size:18px;margin:0 0 6px}</style><h1>WebBites</h1><div>Test print</div><div>${new Date().toLocaleString('en-IN')}</div><div>${(deviceName || 'Default printer').replace(/[<>&]/g, '')}</div><div>— — —</div>`;
  t.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`).then(() => t.webContents.print({ silent: true, deviceName: deviceName || undefined, margins: { marginType: 'none' } }, (ok, why) => {
    t.destroy(); if (!ok) dialog.showMessageBox(win, { type: 'error', title: APP_NAME, message: 'The test slip did not print', detail: String(why || '') });
  }));
}

// ---- the menu ----
async function buildMenu() {
  let printers = [];
  try { printers = win && !win.isDestroyed() ? await win.webContents.getPrintersAsync() : []; } catch { /* */ }
  const pick = (name) => { cfg.defaultPrinter = name || null; saveCfg(); buildMenu(); };
  const startOn = app.getLoginItemSettings().openAtLogin;
  const template = [
    { label: 'WebBites', submenu: [
      { label: 'Home', accelerator: 'Alt+Home', click: () => openStart() },
      { label: 'Owner sign-in (dashboard.webbites.co)', type: 'radio', checked: cfg.start === 'owner', click: () => { cfg.start = 'owner'; saveCfg(); openStart(); } },
      { label: 'Staff sign-in (roles.webbites.co)', type: 'radio', checked: cfg.start === 'staff', click: () => { cfg.start = 'staff'; saveCfg(); openStart(); } },
      { type: 'separator' },
      { label: 'Start with Windows', type: 'checkbox', checked: startOn, click: (m) => { app.setLoginItemSettings({ openAtLogin: m.checked }); } },
      { label: 'Ask before closing', type: 'checkbox', checked: !cfg.dontAskOnClose, click: (m) => { cfg.dontAskOnClose = !m.checked; saveCfg(); } },
      { label: 'Open full screen', type: 'checkbox', checked: !!cfg.fullScreen, click: (m) => { cfg.fullScreen = m.checked; saveCfg(); win.setFullScreen(m.checked); } },
      { type: 'separator' },
      { label: 'Check for updates', click: () => checkUpdates(true) },
      { label: `About (version ${app.getVersion()})`, click: () => dialog.showMessageBox(win, { type: 'info', title: APP_NAME, message: `${APP_NAME} ${app.getVersion()}`, detail: 'Web Bites Services Private Limited\nhttps://webbites.co' }) },
      { type: 'separator' },
      { label: 'Quit', accelerator: 'Ctrl+Q', click: () => { app.quitting = true; app.quit(); } },
    ] },
    { label: 'Printing', submenu: [
      { label: 'Default printer for bills', enabled: false },
      { label: "Windows' default printer", type: 'radio', checked: !cfg.defaultPrinter, click: () => pick(null) },
      ...printers.map((p) => ({ label: `${p.displayName || p.name}${p.isDefault ? ' (Windows default)' : ''}`, type: 'radio', checked: cfg.defaultPrinter === p.name, click: () => pick(p.name) })),
      { type: 'separator' },
      { label: 'Print a test slip', click: () => testPrint(cfg.defaultPrinter) },
      { label: 'Look for new printers', click: () => buildMenu() },
    ] },
    { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
    { label: 'View', submenu: [
      { label: 'Reload', accelerator: 'F5', click: () => win.webContents.reload() },
      { role: 'togglefullscreen', accelerator: 'F11' },
      { type: 'separator' }, { role: 'zoomIn', accelerator: 'Ctrl+=' }, { role: 'zoomOut' }, { role: 'resetZoom' },
    ] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---- updates: from the app's GitHub releases; downloaded quietly, installed when the app is closed (or now) ----
function checkUpdates(byHand) {
  if (!autoUpdater || !app.isPackaged) { if (byHand) dialog.showMessageBox(win, { type: 'info', title: APP_NAME, message: 'Updates work in the installed app.' }); return; }
  autoUpdater.autoDownload = true;
  if (byHand) {
    autoUpdater.checkForUpdates().then((r) => {
      const v = r && r.updateInfo && r.updateInfo.version;
      if (!v || v === app.getVersion()) dialog.showMessageBox(win, { type: 'info', title: APP_NAME, message: 'You have the latest version', detail: `Version ${app.getVersion()}` });
      else dialog.showMessageBox(win, { type: 'info', title: APP_NAME, message: `Version ${v} is downloading`, detail: 'You will be asked to restart when it is ready.' });
    }, (err) => dialog.showMessageBox(win, { type: 'error', title: APP_NAME, message: 'Could not check for updates', detail: String((err && err.message) || err) }));
  } else autoUpdater.checkForUpdates().catch(() => {});
}
function watchUpdates() {
  if (!autoUpdater || !app.isPackaged) return;
  autoUpdater.on('update-downloaded', (info) => {
    dialog.showMessageBox(win, { type: 'info', title: APP_NAME, buttons: ['Restart now', 'Later'], defaultId: 1, cancelId: 1, noLink: true, message: `Version ${info.version} is ready`, detail: 'Restart to use it now, or it is installed the next time the app closes.' })
      .then(({ response }) => { if (response === 0) { app.quitting = true; autoUpdater.quitAndInstall(); } });
  });
  checkUpdates(false);
  setInterval(() => checkUpdates(false), 6 * 3600 * 1000);
}

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } });
app.on('before-quit', () => { app.quitting = true; });
app.on('window-all-closed', () => app.quit());
app.whenReady().then(() => {
  loadCfg();
  app.userAgentFallback = L.userAgent(app.userAgentFallback, app.getVersion());
  setPermissions();
  createWindow();
  buildMenu();
  watchUpdates();
  if (cfg.local && cfg.local.role === 'HUB') startHub(); // 1.2.0: the outlet's hub starts with the app
});
app.on('will-quit', () => { if (hub) hub.stop(); });
