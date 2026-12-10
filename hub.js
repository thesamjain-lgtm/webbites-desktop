'use strict';
// WebBites Local (1.2.0) – the outlet hub. One computer of an outlet (this app, made the hub on This device) keeps a
// short journal of what the outlet's devices do while the internet is down: bills made offline (what they show) and
// changes to orders (status, station ready, counter payments). The other computers join it once with a 6-digit code
// and then, every few seconds, send it their own entries and fetch everyone else's – so a bill made at one counter
// shows on the kitchen screen and the other counters at once, with no internet.
//
// The hub never talks to WebBites: each device still sends its own work to WebBites itself, signed in as its own
// person, when the internet is back. The hub only keeps the last 3 days, and only for its one store. Every request
// but "who are you" needs the device's own token, given once at joining; a wrong code 5 times locks joining for 10
// minutes. Plain Node only (no Electron), so it is tested with `npm test`.
//
// Phones and tablets (1.2.0, step 2b): waiters' phones and kiosk tablets open the hub's own page on the outlet's
// Wi-Fi (http://<hub>:47100/local/), join with a code like a computer, and take orders from the menu the hub computer
// keeps for them. Their bills go into the journal like any other; the hub computer's WebBites page takes each one as
// its own offline bill (its till number, pay at the counter) and sends it to WebBites when the internet is back, with
// the phone's name on the bill. A phone or kiosk may only add bills; a kiosk sees only its own orders.
const http = require('http');
const dgram = require('dgram');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const os = require('os');

const PORT = 47100;            // the hub's address on the outlet's network: http://<computer>:47100
const FIND_PORT = 47101;       // the hub says "here I am" on this port every few seconds (UDP), for "Find the hub"
const KEEP_MS = 3 * 86400000;  // the journal keeps 3 days
const CODE_MS = 10 * 60000;    // a joining code works for 10 minutes
const MAX_BODY = 512 * 1024;
const MAX_ENTRIES = 5000;
const OP_ID = /^off[-_][A-Za-z0-9_-]{6,64}$/;
const PATHS = ['orders/status', 'orders/station-ready', 'payments/offline'];
const KINDS = ['computer', 'waiter', 'kiosk']; // what joined: a computer with the Windows app, a waiter's phone/tablet, a kiosk
const PAGE_DIR = path.join(__dirname, 'local');
const PAGES = { '/local/': ['index.html', 'text/html; charset=utf-8'], '/local/app.js': ['app.js', 'text/javascript; charset=utf-8'], '/local/manifest.json': ['manifest.json', 'application/manifest+json'] };
const PAGE_CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' https://webbites.co; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const MAX_MENU = 2 * 1024 * 1024;
const STATUS = ['NEW', 'ACCEPTED', 'PREPARING', 'PREPARED', 'READY', 'OUT_FOR_DELIVERY', 'HANDED_OVER', 'COMPLETED', 'DELIVERED', 'CANCELLED', 'REJECTED'];

const hash = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
const int = (v, lo, hi) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : lo; };
const cleanName = (v) => str(v, 40).replace(/[^\p{L}\p{N} ._()#&'-]/gu, '').trim() || 'A computer';

// what one entry may hold – anything else is dropped (the hub stores only this)
function cleanEntry(e, storeId, now) {
  if (!e || typeof e !== 'object' || !OP_ID.test(String(e.opId || '')) || e.storeId !== storeId) return null;
  const at = Number(e.at); if (!Number.isFinite(at) || at < now - KEEP_MS || at > now + 3600000) return null;
  if (e.kind === 'bill') {
    const v = e.view && typeof e.view === 'object' ? e.view : {};
    const lines = Array.isArray(v.lines) ? v.lines.slice(0, 60).map((l) => ({ productId: str(l && l.productId, 64), name: str(l && l.name, 80), qty: int(l && l.qty, 0, 9999), note: str(l && l.note, 140), section: str(l && l.section, 20), station: str(l && l.station, 30), unitPriceMinor: int(l && l.unitPriceMinor, 0, 1e9), lineTotalMinor: int(l && l.lineTotalMinor, 0, 1e10),
      ...(l && l.variantId ? { variantId: str(l.variantId, 24), variantName: str(l.variantName, 60) } : {}),
      ...(l && Array.isArray(l.addons) && l.addons.length ? { addons: l.addons.slice(0, 20).map((a) => ({ id: str(a && a.id, 24), name: str(a && a.name, 60) })) } : {}) })).filter((l) => l.productId && l.qty > 0) : [];
    return { kind: 'bill', opId: e.opId, at, storeId, view: { billNo: str(v.billNo, 30) || null, fulfillment: str(v.fulfillment, 20), table: str(v.table, 20), notes: str(v.notes, 200), customerName: str(v.customerName, 60), totalMinor: int(v.totalMinor, 0, 1e10), pay: str(v.pay, 20), paid: !!v.paid, kitchen: v.kitchen !== false, lines } };
  }
  if (e.kind === 'change' && PATHS.includes(e.path)) {
    const b = e.body && typeof e.body === 'object' ? e.body : {};
    const orderId = str(b.orderId, 80); if (!/^[A-Za-z0-9_-]{1,80}$/.test(orderId)) return null;
    const body = { orderId };
    if (e.path === 'orders/status') { if (!STATUS.includes(b.to)) return null; body.to = b.to; }
    if (e.path === 'orders/station-ready') body.station = str(b.station, 30);
    if (e.path === 'payments/offline') { body.method = str(b.method, 20); if (b.amountMinor) body.amountMinor = int(b.amountMinor, 0, 1e10); }
    return { kind: 'change', opId: e.opId, at, storeId, path: e.path, body };
  }
  return null;
}

// what phones and kiosks are shown to order from (sent by the hub computer's WebBites page) – nothing else is kept
function cleanMenu(m) {
  if (!m || typeof m !== 'object' || !Array.isArray(m.products)) return null;
  if (Buffer.byteLength(JSON.stringify(m)) > MAX_MENU) return null;
  const id = (v) => str(v, 64).replace(/[^A-Za-z0-9_-]/g, '');
  const opt = (x) => ({ id: id(x && x.id).slice(0, 24), name: str(x && x.name, 60), priceMinor: int(x && x.priceMinor, 0, 1e9) });
  const products = m.products.slice(0, 3000).map((p) => ({ id: id(p && p.id), name: str(p && p.name, 80), cat: id(p && p.cat), unitMinor: int(p && p.unitMinor, 0, 1e9), veg: p && p.veg === true ? true : p && p.veg === false ? false : null, section: str(p && p.section, 20), station: str(p && p.station, 30),
    variants: Array.isArray(p && p.variants) ? p.variants.slice(0, 12).map(opt).filter((v) => v.id) : [],
    addonGroups: Array.isArray(p && p.addonGroups) ? p.addonGroups.slice(0, 10).map((g) => ({ id: id(g && g.id).slice(0, 24), name: str(g && g.name, 60), min: int(g && g.min, 0, 20), max: int(g && g.max, 0, 20), options: Array.isArray(g && g.options) ? g.options.slice(0, 30).map(opt).filter((x) => x.id) : [] })) : [] })).filter((p) => p.id && p.name);
  const cats = (Array.isArray(m.cats) ? m.cats : []).slice(0, 200).map((c) => ({ id: id(c && c.id), name: str(c && c.name, 60) })).filter((c) => c.id);
  const tables = (Array.isArray(m.tables) ? m.tables : []).slice(0, 200).map((t) => str(t, 12)).filter(Boolean);
  return { products, cats, tables, currency: 'INR', takeAway: m.takeAway !== false, tax: str(m.tax, 120) };
}

// ---------------------------------------------------------------- the hub ----
// dir: where it keeps its journal and devices; store: { orgId, storeId, storeName }; name: this computer's name
function createHub({ dir, store, name, port = PORT, announce = true, now = Date.now }) {
  if (!store || !/^[A-Za-z0-9_-]{1,80}$/.test(String(store.storeId || ''))) throw new Error('Choose the store first.');
  const file = path.join(dir, 'webbites-local.json');
  let st = { hubId: crypto.randomBytes(8).toString('hex'), epoch: crypto.randomBytes(6).toString('hex'), seq: 0, entries: [], devices: [] };
  try { const s = JSON.parse(fs.readFileSync(file, 'utf8')); if (s && s.storeId === store.storeId && Array.isArray(s.entries)) st = { ...st, ...s }; } catch { /* a new hub */ }
  st.storeId = store.storeId; st.orgId = String(store.orgId || ''); st.storeName = str(store.storeName, 80); st.name = cleanName(name);
  let code = null; let codeUntil = 0; let wrong = []; let lockedUntil = 0;
  let saveT = null; const waiters = new Set();
  const save = () => { clearTimeout(saveT); saveT = setTimeout(() => { try { fs.writeFileSync(file, JSON.stringify(st)); } catch { /* */ } }, 300); };
  const saveNow = () => { clearTimeout(saveT); try { fs.writeFileSync(file, JSON.stringify(st)); } catch { /* */ } };
  const prune = () => { const cut = now() - KEEP_MS; st.entries = st.entries.filter((e) => e.at >= cut).slice(-MAX_ENTRIES); };
  prune();

  const newCode = () => { code = String(crypto.randomInt(0, 1000000)).padStart(6, '0'); codeUntil = now() + CODE_MS; return { code, until: codeUntil }; };
  const deviceOf = (req) => {
    const m = /^Bearer ([A-Za-z0-9_-]{20,100})$/.exec(String(req.headers.authorization || ''));
    if (!m) return null;
    const h = hash(m[1]); return st.devices.find((d) => d.tokenHash === h && !d.removed) || null;
  };
  // the hub computer's own device (it uses the journal directly, not over the network)
  let self = st.devices.find((d) => d.self);
  if (!self) { self = { id: crypto.randomBytes(6).toString('hex'), name: st.name, tokenHash: '', self: true, joinedAt: now() }; st.devices.push(self); }
  self.name = st.name;

  const phoneKind = (k) => k === 'waiter' || k === 'kiosk';
  function add(dev, list) {
    const t = now(); let n = 0; const phone = phoneKind(dev.kind);
    for (const raw of Array.isArray(list) ? list.slice(0, phone ? 20 : 500) : []) {
      const e = cleanEntry(raw, st.storeId, t); if (!e) continue;
      // a phone or kiosk only adds bills, paid at the counter later; the bill number comes from the hub computer
      if (phone) { if (e.kind !== 'bill' || !e.view.lines.length) continue; Object.assign(e.view, { pay: 'AFTER_MEAL', paid: false, billNo: null }); }
      const i = st.entries.findIndex((x) => x.opId === e.opId);
      const old = i >= 0 ? st.entries[i] : null;
      let owner = dev;
      if (old && old.deviceId !== dev.id) {
        // another device's entry is never replaced – except a phone's bill, by the hub computer taking it over (its
        // bill number and the total worked out there); it stays that phone's bill
        if (!(dev.self && e.kind === 'bill' && phoneKind(old.fromKind))) continue;
        owner = { id: old.deviceId, name: old.deviceName, kind: old.fromKind }; e.adopted = true;
      } else if (old && old.adopted && phone) continue; // taken over: the phone cannot change it any more
      st.seq += 1; const full = { ...e, seq: st.seq, deviceId: owner.id, deviceName: owner.name, fromKind: owner.kind || 'computer' };
      if (i >= 0) st.entries.splice(i, 1);
      st.entries.push(full); n += 1;
    }
    dev.seenAt = t;
    if (n) { prune(); save(); for (const w of [...waiters]) w(); }
    return { ok: true, added: n, seq: st.seq };
  }
  function since(seq, epoch, dev = null) {
    const s = Number(seq) || 0;
    const reset = (epoch && epoch !== st.epoch) || s > st.seq;
    const from = reset ? 0 : s;
    let list = st.entries;
    if (dev && dev.kind === 'kiosk') { // a kiosk (customers use it) sees only its own orders and what happened to them
      const own = new Set(st.entries.filter((e) => e.deviceId === dev.id).map((e) => e.opId));
      list = list.filter((e) => own.has(e.opId) || (e.kind === 'change' && own.has(e.body.orderId)));
    }
    return { seq: st.seq, epoch: st.epoch, reset: !!reset, entries: list.filter((e) => e.seq > from).slice(0, 1000).map(({ deviceId, ...e }) => ({ ...e, ...(dev && deviceId === dev.id ? { mine: true } : {}) })) };
  }
  // the menu phones and kiosks order from: what the hub computer's WebBites page last saved (its offline copy)
  let menu = null; const menuFile = path.join(dir, 'webbites-local-menu.json');
  try { const m = JSON.parse(fs.readFileSync(menuFile, 'utf8')); if (m && m.storeId === st.storeId) menu = m; } catch { /* none yet */ }
  function setMenu(m0) {
    const m = cleanMenu(m0); if (!m) return false;
    m.storeId = st.storeId; m.savedAt = now(); menu = m;
    try { fs.writeFileSync(menuFile, JSON.stringify(m)); } catch { /* kept in memory */ }
    return true;
  }
  function pair(c, devName, kind0) {
    const t = now();
    wrong = wrong.filter((x) => x > t - CODE_MS);
    if (lockedUntil > t) return { status: 429, body: { error: 'Too many wrong codes. Try again in 10 minutes.' } };
    if (!code || codeUntil < t || String(c || '') !== code) {
      wrong.push(t); if (wrong.length >= 5) { lockedUntil = t + CODE_MS; code = null; }
      return { status: 403, body: { error: 'That code is wrong or has expired. Make a new code on the hub computer.' } };
    }
    code = null; // one code, one computer
    const token = crypto.randomBytes(24).toString('base64url');
    const kind = KINDS.includes(kind0) ? kind0 : 'computer';
    const dev = { id: crypto.randomBytes(6).toString('hex'), name: cleanName(devName), kind, tokenHash: hash(token), joinedAt: t };
    st.devices.push(dev); st.devices = st.devices.slice(-60); saveNow();
    return { status: 200, body: { token, hubId: st.hubId, epoch: st.epoch, name: st.name, kind, deviceName: dev.name, ...(kind === 'computer' ? { orgId: st.orgId } : {}), storeId: st.storeId, storeName: st.storeName } };
  }

  const send = (res, status, body) => {
    const b = JSON.stringify(body);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Length': Buffer.byteLength(b) });
    res.end(b);
  };
  const sendPage = (res, [file, type]) => {
    let b; try { b = fs.readFileSync(path.join(PAGE_DIR, file)); } catch { return send(res, 404, { error: 'Not found' }); }
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': b.length, 'Cache-Control': 'no-cache', 'Content-Security-Policy': PAGE_CSP, 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer' });
    res.end(b); return undefined;
  };
  const readBody = (req) => new Promise((ok, bad) => {
    let n = 0; const parts = [];
    req.on('data', (c) => { n += c.length; if (n > MAX_BODY) { bad(Object.assign(new Error('Too much'), { status: 413 })); req.destroy(); } else parts.push(c); });
    req.on('end', () => { try { ok(JSON.parse(Buffer.concat(parts).toString('utf8') || '{}')); } catch { bad(Object.assign(new Error('Not JSON'), { status: 400 })); } });
    req.on('error', bad);
  });

  const server = http.createServer(async (req, res) => {
    try {
      const u = new URL(req.url, 'http://hub');
      if (req.method === 'GET' && u.pathname === '/hub/info') return send(res, 200, { webbitesHub: 1, hubId: st.hubId, name: st.name, storeName: st.storeName });
      if (req.method === 'GET' && (u.pathname === '/' || u.pathname === '/local')) { res.writeHead(302, { Location: '/local/', 'Cache-Control': 'no-store' }); res.end(); return undefined; }
      if (req.method === 'GET' && PAGES[u.pathname]) return sendPage(res, PAGES[u.pathname]);
      if (req.method === 'POST' && u.pathname === '/hub/pair') {
        const b = await readBody(req); const r = pair(b.code, b.name, b.kind); return send(res, r.status, r.body);
      }
      const dev = deviceOf(req);
      if (!dev) return send(res, 401, { error: 'This computer has not joined this hub. Join it again with a new code.' });
      if (req.method === 'GET' && u.pathname === '/hub/journal') {
        const s = Number(u.searchParams.get('since')) || 0; const ep = u.searchParams.get('epoch') || '';
        const wait = Math.min(25000, Math.max(0, Number(u.searchParams.get('wait')) || 0));
        dev.seenAt = now();
        const r0 = since(s, ep, dev);
        if (r0.entries.length || r0.reset || !wait) return send(res, 200, r0);
        let done = false;
        const fin = () => { if (done) return; done = true; waiters.delete(fin); clearTimeout(t); send(res, 200, since(s, ep, dev)); };
        const t = setTimeout(fin, wait); waiters.add(fin); req.on('close', () => { waiters.delete(fin); clearTimeout(t); done = true; });
        return undefined;
      }
      if (req.method === 'POST' && u.pathname === '/hub/journal') { const b = await readBody(req); return send(res, 200, add(dev, b.entries)); }
      if (req.method === 'GET' && u.pathname === '/hub/menu') { dev.seenAt = now(); return send(res, 200, { hub: st.name, storeName: st.storeName, device: { name: dev.name, kind: dev.kind || 'computer' }, menu }); }
      return send(res, 404, { error: 'Not found' });
    } catch (e) { return send(res, e.status || 500, { error: e.status ? e.message : 'The hub could not do that.' }); }
  });

  let sock = null; let timer = null;
  function start() {
    return new Promise((ok, bad) => {
      server.once('error', bad);
      server.listen(port, '0.0.0.0', () => {
        server.off('error', bad);
        if (announce) {
          try {
            sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
            sock.on('error', () => { /* no network: nothing to say */ });
            sock.bind(() => { try { sock.setBroadcast(true); } catch { /* */ } });
            const say = () => { const m = Buffer.from(JSON.stringify({ webbitesHub: 1, hubId: st.hubId, name: st.name, storeName: st.storeName, port: server.address().port })); try { sock.send(m, FIND_PORT, '255.255.255.255'); } catch { /* */ } };
            timer = setInterval(say, 4000); setTimeout(say, 300);
          } catch { /* finding by address still works */ }
        }
        ok(server.address().port);
      });
    });
  }
  function stop() {
    clearInterval(timer); try { if (sock) sock.close(); } catch { /* */ }
    for (const w of [...waiters]) w();
    saveNow();
    return new Promise((ok) => { server.close(() => ok()); if (server.closeAllConnections) server.closeAllConnections(); });
  }
  return {
    start, stop, newCode, server,
    get port() { const a = server.address(); return a && a.port; },
    // the hub computer's own pages
    send: (list) => add(self, list),
    pull: ({ since: s, epoch } = {}) => since(s, epoch),
    setMenu,
    removeDevice(id) { const d = st.devices.find((x) => x.id === id && !x.self); if (d) { d.removed = true; d.tokenHash = ''; saveNow(); } return !!d; },
    status() {
      const t = now();
      return { role: 'HUB', name: st.name, hubId: st.hubId, orgId: st.orgId, storeId: st.storeId, storeName: st.storeName, port: server.address() ? server.address().port : null, addresses: lanAddresses(),
        code: code && codeUntil > t ? { code, until: codeUntil } : null, locked: lockedUntil > t,
        devices: st.devices.filter((d) => !d.removed).map((d) => ({ id: d.id, name: d.name, kind: d.kind || 'computer', self: !!d.self, joinedAt: d.joinedAt, seenAt: d.seenAt || null })),
        menuAt: menu ? menu.savedAt : null, menuItems: menu ? menu.products.length : 0,
        entries: st.entries.length };
    },
  };
}

// this computer's addresses on the outlet's network (to type on another computer if "Find the hub" sees nothing)
function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) if (a.family === 'IPv4' && !a.internal) out.push(a.address);
  return out;
}

// --------------------------------------------------------- a member computer ----
function request(base, method, p, { token, body, timeout = 8000 } = {}) {
  return new Promise((ok, bad) => {
    let u; try { u = new URL(p, base); } catch { bad(new Error('That address is not right.')); return; }
    if (u.protocol !== 'http:') { bad(new Error('That address is not right.')); return; }
    const data = body ? JSON.stringify(body) : null;
    const req = http.request(u, { method, timeout, headers: { Accept: 'application/json', ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) } }, (res) => {
      let n = 0; const parts = [];
      res.on('data', (c) => { n += c.length; if (n <= MAX_BODY * 4) parts.push(c); });
      res.on('end', () => {
        let j = null; try { j = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch { /* */ }
        if (res.statusCode >= 200 && res.statusCode < 300 && j) ok(j);
        else bad(Object.assign(new Error((j && j.error) || 'The hub did not answer.'), { status: res.statusCode }));
      });
    });
    req.on('timeout', () => req.destroy(new Error('The hub did not answer.')));
    req.on('error', (e) => bad(e && /did not answer|not right/.test(e.message) ? e : new Error('The hub did not answer. Check that the hub computer is on and WebBites is open on it.')));
    if (data) req.write(data); req.end();
  });
}
// "192.168.1.20", "192.168.1.20:47100" or "http://…" → http://192.168.1.20:47100/ (private network addresses and names only)
function hubBase(address) {
  let a = String(address || '').trim(); if (!a) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(a) && !/^https?:\/\//i.test(a)) return null; // file://, ftp:// …
  if (!/^https?:\/\//i.test(a)) a = `http://${a}`;
  let u; try { u = new URL(a); } catch { return null; }
  if (u.protocol !== 'http:' || u.username || u.password) return null;
  const h = u.hostname.toLowerCase();
  const priv = /^10\./.test(h) || /^192\.168\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h) || /^169\.254\./.test(h) || h === '127.0.0.1' || h === 'localhost' || /^[a-z0-9-]{1,63}(\.local)?$/.test(h);
  if (!priv) return null;
  return `http://${h}:${u.port || PORT}/`;
}
async function joinHub({ address, code, name, kind = 'computer' }) {
  const base = hubBase(address); if (!base) throw new Error('Type the hub computer\'s address on this network, like 192.168.1.20.');
  const info = await request(base, 'GET', '/hub/info');
  if (!info || info.webbitesHub !== 1) throw new Error('That is not a WebBites hub.');
  const r = await request(base, 'POST', '/hub/pair', { body: { code: String(code || '').replace(/\D/g, ''), name, kind } });
  return { base, ...r };
}
const member = (m) => ({
  send: (list) => request(m.base, 'POST', '/hub/journal', { token: m.token, body: { entries: list } }),
  menu: () => request(m.base, 'GET', '/hub/menu', { token: m.token }),
  pull: ({ since: s = 0, epoch = m.epoch, wait = 0 } = {}) => request(m.base, 'GET', `/hub/journal?since=${Number(s) || 0}&epoch=${encodeURIComponent(epoch || '')}&wait=${Math.min(25000, Number(wait) || 0)}`, { token: m.token, timeout: (Number(wait) || 0) + 8000 }),
});
// "Find the hub": listens a few seconds for hubs saying where they are
function findHubs(ms = 5000) {
  return new Promise((ok) => {
    const found = new Map(); let s;
    try { s = dgram.createSocket({ type: 'udp4', reuseAddr: true }); } catch { ok([]); return; }
    s.on('message', (buf, rinfo) => { try { const j = JSON.parse(buf.toString('utf8')); if (j && j.webbitesHub === 1 && j.hubId) found.set(j.hubId, { hubId: j.hubId, name: cleanName(j.name), storeName: str(j.storeName, 80), address: `${rinfo.address}:${int(j.port, 1, 65535)}` }); } catch { /* */ } });
    s.on('error', () => { try { s.close(); } catch { /* */ } ok([...found.values()]); });
    s.bind(FIND_PORT, () => setTimeout(() => { try { s.close(); } catch { /* */ } ok([...found.values()]); }, ms));
  });
}

module.exports = { PORT, FIND_PORT, KEEP_MS, KINDS, createHub, cleanMenu, joinHub, member, findHubs, hubBase, cleanEntry, lanAddresses };
