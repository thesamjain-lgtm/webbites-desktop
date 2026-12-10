'use strict';
// WebBites Local (1.1.0): a real hub on a free port of this computer, and real member computers talking to it over
// the network – joining with the code, sharing bills and changes, the 3 days, and what is refused.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const H = require('../hub');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wb-hub-'));
const STORE = { orgId: 'org1', storeId: 'store1', storeName: 'Main Road' };
const bill = (opId, extra = {}) => ({ kind: 'bill', opId, at: Date.now(), storeId: 'store1', view: { billNo: 'A-01', totalMinor: 25000, paid: true, pay: 'CASH', lines: [{ productId: 'p1', name: 'Paneer roll', qty: 2, section: 'KITCHEN', unitPriceMinor: 12500, lineTotalMinor: 25000 }] }, ...extra });
async function hubOn(dir = tmp(), opts = {}) { const h = H.createHub({ dir, store: STORE, name: 'Counter 1', port: 0, announce: false, ...opts }); await h.start(); return h; }
const addr = (h) => `127.0.0.1:${h.port}`;

test('a computer joins with the 6-digit code once; the code works for one computer only', async () => {
  const h = await hubOn();
  try {
    const { code } = h.newCode();
    assert.match(code, /^\d{6}$/);
    const j = await H.joinHub({ address: addr(h), code, name: 'Kitchen PC' });
    assert.ok(j.token && j.token.length >= 20); assert.equal(j.storeId, 'store1'); assert.equal(j.name, 'Counter 1');
    await assert.rejects(H.joinHub({ address: addr(h), code, name: 'Another' }), /wrong or has expired/);
    const s = h.status();
    assert.deepEqual(s.devices.map((d) => d.name).sort(), ['Counter 1', 'Kitchen PC']);
    assert.equal(JSON.stringify(s).includes(j.token), false, 'the token is never shown');
  } finally { await h.stop(); }
});

test('a bill made offline at one counter reaches the kitchen and the other counter; changes follow it', async () => {
  const h = await hubOn();
  try {
    const k = H.member(await H.joinHub({ address: addr(h), code: h.newCode().code, name: 'Kitchen' }));
    const c2 = H.member(await H.joinHub({ address: addr(h), code: h.newCode().code, name: 'Counter 2' }));
    // counter 1 is the hub computer itself
    h.send([bill('off-AAAAAAAAAAAAAAAAAAAAAAAA')]);
    const r = await k.pull({ since: 0 });
    assert.equal(r.entries.length, 1); assert.equal(r.entries[0].deviceName, 'Counter 1'); assert.equal(r.entries[0].view.lines[0].name, 'Paneer roll');
    assert.equal('deviceId' in r.entries[0], false);
    // the kitchen marks it ready (names the bill by counter 1's id for it)
    await k.send([{ kind: 'change', opId: 'off_BBBBBBBBBBBBBBBBBBBBBBBB', at: Date.now(), storeId: 'store1', path: 'orders/status', body: { orderId: 'off-AAAAAAAAAAAAAAAAAAAAAAAA', to: 'PREPARED' } }]);
    const r2 = await c2.pull({ since: 0 });
    assert.deepEqual(r2.entries.map((e) => e.kind), ['bill', 'change']); assert.equal(r2.entries[1].deviceName, 'Kitchen'); assert.equal(r2.entries[1].body.to, 'PREPARED');
    // only what is new since the last time
    const r3 = await c2.pull({ since: r2.seq, epoch: r2.epoch });
    assert.equal(r3.entries.length, 0); assert.equal(r3.reset, false);
  } finally { await h.stop(); }
});

test('a member waiting for news gets it the moment it arrives', async () => {
  const h = await hubOn();
  try {
    const k = H.member(await H.joinHub({ address: addr(h), code: h.newCode().code, name: 'Kitchen' }));
    const first = await k.pull({ since: 0 });
    const t0 = Date.now();
    const p = k.pull({ since: first.seq, epoch: first.epoch, wait: 10000 });
    setTimeout(() => h.send([bill('off-CCCCCCCCCCCCCCCCCCCCCCCC')]), 200);
    const r = await p;
    assert.equal(r.entries.length, 1); assert.ok(Date.now() - t0 < 5000);
  } finally { await h.stop(); }
});

test('refused: no token, a wrong token, another store\'s bill, made-up kinds and paths, a too-old bill; nothing but the bill\'s view is kept', async () => {
  const h = await hubOn();
  try {
    const base = `http://${addr(h)}`;
    const raw = (p, opt = {}) => fetch(base + p, opt).then(async (r) => ({ status: r.status, body: await r.json() }));
    assert.equal((await raw('/hub/journal?since=0')).status, 401);
    assert.equal((await raw('/hub/journal?since=0', { headers: { Authorization: 'Bearer AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' } })).status, 401);
    const info = await raw('/hub/info');
    assert.equal(info.status, 200); assert.equal(info.body.webbitesHub, 1); assert.equal('storeId' in info.body, false); assert.equal('orgId' in info.body, false);
    const m = H.member(await H.joinHub({ address: addr(h), code: h.newCode().code, name: 'K' }));
    const r = await m.send([
      bill('off-DDDDDDDDDDDDDDDDDDDDDDDD', { storeId: 'store2' }),
      bill('off-EEEEEEEEEEEEEEEEEEEEEEEE', { at: Date.now() - 4 * 86400000 }),
      bill('../etc/passwd'),
      { kind: 'script', opId: 'off-FFFFFFFFFFFFFFFFFFFFFFFF', at: Date.now(), storeId: 'store1' },
      { kind: 'change', opId: 'off_GGGGGGGGGGGGGGGGGGGGGGGG', at: Date.now(), storeId: 'store1', path: 'orders/refund', body: { orderId: 'x' } },
      { kind: 'change', opId: 'off_HHHHHHHHHHHHHHHHHHHHHHHH', at: Date.now(), storeId: 'store1', path: 'orders/status', body: { orderId: 'x', to: 'PAID_BY_HUB' } },
      bill('off-IIIIIIIIIIIIIIIIIIIIIIII', { secret: 'x', view: { billNo: 'A-02', totalMinor: 100, token: 'y', lines: [{ name: 'Tea', qty: 1, password: 'z' }] } }),
    ]);
    assert.equal(r.added, 1);
    const got = await m.pull({ since: 0 });
    assert.equal(got.entries.length, 1);
    const s = JSON.stringify(got.entries[0]);
    for (const w of ['secret', 'token', 'password']) assert.equal(s.includes(w), false, w);
  } finally { await h.stop(); }
});

test('5 wrong codes lock joining for 10 minutes', async () => {
  let t = Date.now(); const h = await hubOn(tmp(), { now: () => t });
  try {
    h.newCode();
    for (let i = 0; i < 5; i += 1) await assert.rejects(H.joinHub({ address: addr(h), code: '000000', name: 'x' }));
    const { code } = h.newCode();
    await assert.rejects(H.joinHub({ address: addr(h), code, name: 'x' }), /Too many wrong codes/);
    t += 11 * 60000;
    const c2 = h.newCode().code;
    const j = await H.joinHub({ address: addr(h), code: c2, name: 'x' });
    assert.ok(j.token);
  } finally { await h.stop(); }
});

test('a device taken off the hub can no longer use it; a device never replaces another\'s entry', async () => {
  const h = await hubOn();
  try {
    const j = await H.joinHub({ address: addr(h), code: h.newCode().code, name: 'Old tablet PC' });
    const m = H.member(j);
    await m.send([bill('off-JJJJJJJJJJJJJJJJJJJJJJJJ')]);
    const other = H.member(await H.joinHub({ address: addr(h), code: h.newCode().code, name: 'Other' }));
    const r = await other.send([bill('off-JJJJJJJJJJJJJJJJJJJJJJJJ', { view: { billNo: 'FAKE', totalMinor: 1 } })]);
    assert.equal(r.added, 0);
    assert.equal((await other.pull({ since: 0 })).entries[0].view.billNo, 'A-01');
    const id = h.status().devices.find((d) => d.name === 'Old tablet PC').id;
    assert.ok(h.removeDevice(id));
    await assert.rejects(m.pull({ since: 0 }), /has not joined this hub/);
  } finally { await h.stop(); }
});

test('the journal keeps 3 days, survives the hub restarting, and starts afresh for another store', async () => {
  const dir = tmp(); let t = Date.now();
  let h = await hubOn(dir, { now: () => t });
  h.send([bill('off-KKKKKKKKKKKKKKKKKKKKKKKK', { at: t })]);
  const ep = h.pull({ since: 0 }).epoch;
  await h.stop();
  h = await hubOn(dir, { now: () => t });
  assert.equal(h.pull({ since: 0 }).entries.length, 1); assert.equal(h.pull({ since: 0 }).epoch, ep);
  await h.stop();
  t += 3 * 86400000 + 60000;
  h = await hubOn(dir, { now: () => t });
  assert.equal(h.pull({ since: 0 }).entries.length, 0);
  await h.stop();
  const h2 = H.createHub({ dir, store: { ...STORE, storeId: 'store9' }, name: 'x', port: 0, announce: false });
  await h2.start(); assert.notEqual(h2.pull({ since: 0 }).epoch, ep); await h2.stop();
  // a member behind an old journal (another epoch) is told to start again
  const h3 = await hubOn(tmp());
  try { const r = h3.pull({ since: 50, epoch: 'old' }); assert.equal(r.reset, true); } finally { await h3.stop(); }
});

test('only addresses on the outlet\'s own network are accepted for the hub', () => {
  assert.equal(H.hubBase('192.168.1.20'), 'http://192.168.1.20:47100/');
  assert.equal(H.hubBase('10.0.0.5:5000'), 'http://10.0.0.5:5000/');
  assert.equal(H.hubBase('http://172.16.4.2'), 'http://172.16.4.2:47100/');
  assert.equal(H.hubBase('COUNTER-1'), 'http://counter-1:47100/');
  for (const a of ['8.8.8.8', 'https://192.168.1.20', 'http://evil.com', 'webbites.co', 'http://u:p@192.168.1.2', '', 'file:///c:/x']) assert.equal(H.hubBase(a), null, a);
});

// ---- 1.2.0: phones, tablets and kiosks (step 2b) ----
const MENU = { products: [{ id: 'p1', name: 'Paneer roll', cat: 'c1', unitMinor: 12500, veg: true, section: 'KITCHEN', station: 'GRILL', secret: 'x', variants: [{ id: 'v1', name: 'Large', priceMinor: 15000, cost: 1 }], addonGroups: [{ id: 'g1', name: 'Extra', min: 0, max: 2, options: [{ id: 'o1', name: 'Cheese', priceMinor: 2000 }] }] }], cats: [{ id: 'c1', name: 'Rolls' }], tables: ['1', '2', 'Patio 1'], costPrices: { p1: 9000 } };
const phoneBill = (opId, extra = {}) => ({ kind: 'bill', opId, at: Date.now(), storeId: 'store1', view: { fulfillment: 'DINE_IN', table: '2', totalMinor: 17000, pay: 'CASH', paid: true, billNo: 'FAKE/1', lines: [{ productId: 'p1', name: 'Paneer roll', qty: 1, variantId: 'v1', variantName: 'Large', addons: [{ id: 'o1', name: 'Cheese' }], station: 'GRILL', section: 'KITCHEN' }] }, ...extra });

test('a waiter\'s phone joins with the code, gets the menu the hub computer saved (nothing more), and sends orders paid at the counter', async () => {
  const h = await hubOn();
  try {
    assert.equal(h.setMenu(MENU), true);
    const j = await H.joinHub({ address: addr(h), code: h.newCode().code, name: 'Ravi\'s phone', kind: 'waiter' });
    assert.equal(j.kind, 'waiter'); assert.equal('orgId' in j, false, 'a phone is not told the business id');
    const ph = H.member(j);
    const m = await ph.menu();
    assert.equal(m.device.kind, 'waiter'); assert.equal(m.menu.products[0].variants[0].name, 'Large');
    const s = JSON.stringify(m.menu); for (const w of ['secret', 'cost', 'costPrices']) assert.equal(s.includes(w), false, w);
    const r = await ph.send([phoneBill('off-PHONEAAAAAAAAAAAAAAAAAAA'),
      { kind: 'change', opId: 'off_PHONECHANGEAAAAAAAAAAAA', at: Date.now(), storeId: 'store1', path: 'payments/offline', body: { orderId: 'off-PHONEAAAAAAAAAAAAAAAAAAA', method: 'CASH' } },
      phoneBill('off-PHONEEMPTYAAAAAAAAAAAA', { view: { lines: [] } })]);
    assert.equal(r.added, 1, 'a phone adds bills only, with items');
    const got = h.pull({ since: 0 }).entries[0];
    assert.deepEqual([got.fromKind, got.deviceName, got.view.pay, got.view.paid, got.view.billNo], ['waiter', 'Ravi\'s phone', 'AFTER_MEAL', false, null]);
    assert.deepEqual(got.view.lines[0].addons, [{ id: 'o1', name: 'Cheese' }]); assert.equal(got.view.lines[0].station, 'GRILL');
    assert.equal(h.status().devices.find((d) => d.name === 'Ravi\'s phone').kind, 'waiter');
  } finally { await h.stop(); }
});

test('the hub computer takes over a phone\'s bill (its bill number and total) – it stays the phone\'s, and the phone can no longer change it; computers cannot take it over', async () => {
  const h = await hubOn();
  try {
    const ph = H.member(await H.joinHub({ address: addr(h), code: h.newCode().code, name: 'Tablet 1', kind: 'waiter' }));
    const pc = H.member(await H.joinHub({ address: addr(h), code: h.newCode().code, name: 'Counter 2' }));
    await ph.send([phoneBill('off-PHONEBBBBBBBBBBBBBBBBBBB')]);
    assert.equal((await pc.send([bill('off-PHONEBBBBBBBBBBBBBBBBBBB', { view: { billNo: 'X', totalMinor: 1 } })])).added, 0);
    assert.equal(h.send([bill('off-PHONEBBBBBBBBBBBBBBBBBBB', { view: { billNo: 'AS1/1012/007', totalMinor: 17850, pay: 'AFTER_MEAL', lines: [{ productId: 'p1', name: 'Paneer roll', qty: 1 }] } })]).added, 1);
    const e = (await ph.pull({ since: 0 })).entries.find((x) => x.opId === 'off-PHONEBBBBBBBBBBBBBBBBBBB');
    assert.deepEqual([e.adopted, e.deviceName, e.fromKind, e.view.billNo, e.view.totalMinor, e.mine], [true, 'Tablet 1', 'waiter', 'AS1/1012/007', 17850, true]);
    assert.equal((await ph.send([phoneBill('off-PHONEBBBBBBBBBBBBBBBBBBB')])).added, 0);
  } finally { await h.stop(); }
});

test('a kiosk (customers use it) sees only its own orders and what happened to them', async () => {
  const h = await hubOn();
  try {
    const k = H.member(await H.joinHub({ address: addr(h), code: h.newCode().code, name: 'Kiosk 1', kind: 'kiosk' }));
    h.send([bill('off-COUNTERCCCCCCCCCCCCCCCCC', { view: { billNo: 'A-9', totalMinor: 100, customerName: 'Someone else', lines: [{ productId: 'p1', name: 'x', qty: 1 }] } })]);
    await k.send([phoneBill('off-KIOSKCCCCCCCCCCCCCCCCCCC', { view: { fulfillment: 'PICKUP', customerName: 'Asha', totalMinor: 100, lines: [{ productId: 'p1', name: 'Paneer roll', qty: 1 }] } })]);
    h.send([{ kind: 'change', opId: 'off_KCHANGECCCCCCCCCCCCCCCCC', at: Date.now(), storeId: 'store1', path: 'orders/status', body: { orderId: 'off-KIOSKCCCCCCCCCCCCCCCCCCC', to: 'PREPARED' } },
      { kind: 'change', opId: 'off_OCHANGECCCCCCCCCCCCCCCCC', at: Date.now(), storeId: 'store1', path: 'orders/status', body: { orderId: 'off-COUNTERCCCCCCCCCCCCCCCCC', to: 'PREPARED' } }]);
    const r = await k.pull({ since: 0 });
    assert.deepEqual(r.entries.map((e) => e.opId).sort(), ['off-KIOSKCCCCCCCCCCCCCCCCCCC', 'off_KCHANGECCCCCCCCCCCCCCCCC']);
    assert.equal(JSON.stringify(r).includes('Someone else'), false);
  } finally { await h.stop(); }
});

test('the phone page is served by the hub with a strict content policy; the menu needs a joined device', async () => {
  const h = await hubOn();
  try {
    const base = `http://${addr(h)}`;
    const root = await fetch(`${base}/`, { redirect: 'manual' });
    assert.equal(root.status, 302); assert.equal(root.headers.get('location'), '/local/');
    const page = await fetch(`${base}/local/`);
    assert.equal(page.status, 200); assert.match(page.headers.get('content-type'), /text\/html/);
    const csp = page.headers.get('content-security-policy');
    assert.match(csp, /script-src 'self'/); assert.doesNotMatch(csp, /unsafe-eval|script-src[^;]*unsafe-inline/); assert.match(csp, /frame-ancestors 'none'/);
    assert.match(await page.text(), /<script src="\/local\/app.js"><\/script>/);
    const js = await fetch(`${base}/local/app.js`); assert.equal(js.status, 200); assert.match(js.headers.get('content-type'), /javascript/);
    for (const p of ['/local/../hub.js', '/local/%2e%2e/hub.js', '/hub.js', '/local/index.html/../../main.js']) assert.notEqual((await fetch(base + p)).status, 200, p);
    assert.equal((await fetch(`${base}/hub/menu`)).status, 401);
    assert.equal(h.setMenu({ products: 'nope' }), false);
  } finally { await h.stop(); }
});

test('no innerHTML in the phone page: everything shown is set as text', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'local', 'app.js'), 'utf8');
  assert.equal(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/.test(src), false);
});
