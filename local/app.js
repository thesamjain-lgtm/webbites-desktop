'use strict';
// WebBites Local for phones, tablets and kiosks (Windows app 1.2.0). Served by the outlet's hub computer on its own
// network, so waiters and the kiosk keep taking orders while the internet is down. The phone joins once with the
// 6-digit code shown on the hub computer. Orders go to the hub; the hub computer's WebBites page gives each its bill
// number and sends it to WebBites when the internet is back. Everything shown is set with textContent (no HTML from data).
(function () {
  const KEY = 'wbl.v1';
  const OUT = 'wbl.outbox';
  const J = 'wbl.journal';
  const app = document.getElementById('app');
  const load = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k) || 'null'); return v == null ? d : v; } catch { return d; } };
  const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage full or blocked */ } };
  let dev = load(KEY, null); // { token, kind, name, hub, storeName, storeId }
  let outbox = load(OUT, []); // bills made here not yet taken by the hub
  let jr = load(J, { seq: 0, epoch: '', entries: [] }); // what the hub has told this device
  let menu = null; let hubOk = false; let online = false; let view = 'new'; let lastErr = '';
  const cart = new Map(); // key → { productId, name, qty, unitMinor, variantId, variantName, addons: [{id,name}], station, section }
  let table = ''; let takeAway = false; let notes = ''; let custName = ''; let done = null; let cat = 'all'; let q = '';

  // ---- a little DOM helper: every text goes in with textContent ----
  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v; else if (k === 'text') el.textContent = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'value') el.value = v; else if (k === 'checked' || k === 'disabled') el[k] = !!v;
      else el.setAttribute(k, v === true ? '' : String(v));
    }
    for (const c of kids.flat()) if (c != null && c !== false) el.append(c.nodeType ? c : document.createTextNode(String(c)));
    return el;
  }
  const inr = (m) => `₹${(Math.round(Number(m) || 0) / 100).toLocaleString('en-IN', { minimumFractionDigits: (m % 100) ? 2 : 0, maximumFractionDigits: 2 })}`;
  const rnd = (n) => { const a = new Uint8Array(n); crypto.getRandomValues(a); return Array.from(a, (b) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'[b % 62]).join(''); };
  const kiosk = () => dev && dev.kind === 'kiosk';

  async function call(method, path, body) {
    const r = await fetch(path, { method, cache: 'no-store', headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}), ...(dev && dev.token ? { Authorization: `Bearer ${dev.token}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    let j = null; try { j = await r.json(); } catch { /* */ }
    if (r.status === 401 && dev) { dev = null; save(KEY, null); lastErr = 'This device was taken off the hub. Join again with a new code.'; render(); }
    if (!r.ok) throw new Error((j && j.error) || 'The hub did not answer.');
    return j;
  }

  // ---- joining ----
  function joinView() {
    let kind = 'waiter';
    const name = h('input', { id: 'nm', value: 'Waiter phone', autocomplete: 'off', maxlength: 40 });
    const code = h('input', { id: 'cd', inputmode: 'numeric', maxlength: 6, autocomplete: 'one-time-code', placeholder: '6 digits' });
    const err = h('div', { class: 'err', text: lastErr });
    const kinds = h('div', { class: 'row' },
      h('button', { class: 'chip on', 'data-kind': 'waiter', onclick: (e) => pickKind('waiter', e) }, 'Waiter (phone or tablet)'),
      h('button', { class: 'chip', 'data-kind': 'kiosk', onclick: (e) => pickKind('kiosk', e) }, 'Kiosk (customers order)'));
    function pickKind(k) { kind = k; for (const b of kinds.children) b.classList.toggle('on', b.dataset.kind === k); if (name.value === 'Waiter phone' || name.value === 'Kiosk') name.value = k === 'kiosk' ? 'Kiosk' : 'Waiter phone'; }
    const go = h('button', { class: 'pri', style: 'width:100%;margin-top:16px', onclick: async () => {
      err.textContent = ''; go.disabled = true;
      try {
        const r = await call('POST', '/hub/pair', { code: code.value.replace(/\D/g, ''), name: name.value.trim() || 'Waiter phone', kind });
        dev = { token: r.token, kind: r.kind, name: r.deviceName, hub: r.name, storeName: r.storeName, storeId: r.storeId };
        save(KEY, dev); jr = { seq: 0, epoch: r.epoch, entries: [] }; save(J, jr); lastErr = ''; render(); start();
      } catch (e) { err.textContent = e.message; go.disabled = false; }
    } }, 'Join');
    return h('main', {}, h('h1', { text: 'Join WebBites Local' }),
      h('div', { class: 'card' },
        h('p', { class: 'muted small', style: 'margin-top:0', text: 'Take orders on this device while the internet is down. On the hub computer, open Billing → This device → WebBites Local and make a code.' }),
        h('label', { for: 'nm', text: 'This device is' }), kinds,
        h('label', { for: 'nm', text: 'Name of this device' }), name,
        h('label', { for: 'cd', text: 'Code (on the hub computer)' }), code, err, go));
  }

  // ---- prices ----
  const unitOf = (p, variant, addons) => (variant ? variant.priceMinor : p.unitMinor) + addons.reduce((a, x) => a + (x.priceMinor || 0), 0);
  const cartTotal = () => [...cart.values()].reduce((a, l) => a + l.unitMinor * l.qty, 0);
  const cartCount = () => [...cart.values()].reduce((a, l) => a + l.qty, 0);
  function addLine(p, variant, addons) {
    const key = [p.id, variant ? variant.id : '', addons.map((a) => a.id).sort().join(',')].join('|');
    const cur = cart.get(key) || { productId: p.id, name: p.name, qty: 0, unitMinor: unitOf(p, variant, addons), section: p.section || '', station: p.station || '', ...(variant ? { variantId: variant.id, variantName: variant.name } : {}), addons: addons.map((a) => ({ id: a.id, name: a.name })) };
    cur.qty = Math.min(99, cur.qty + 1); cart.set(key, cur); render();
  }
  function setQty(key, d) { const l = cart.get(key); if (!l) return; l.qty += d; if (l.qty <= 0) cart.delete(key); render(); }

  // ---- a size / add-on sheet ----
  function configure(p) {
    let variant = p.variants[0] || null; const picked = new Set();
    const bg = h('div', { class: 'sheet-bg', onclick: (e) => { if (e.target === bg) bg.remove(); } });
    const err = h('div', { class: 'err' });
    const priceEl = h('b');
    const refresh = () => { priceEl.textContent = inr(unitOf(p, variant, p.addonGroups.flatMap((g) => g.options.filter((x) => picked.has(x.id))))); };
    const body = h('div', { class: 'sheet' }, h('h2', { text: p.name }));
    if (p.variants.length) {
      body.append(h('div', { class: 'small muted b', text: 'Size' }));
      for (const v of p.variants) body.append(h('label', { class: 'opt' }, h('span', { text: v.name }), h('span', { class: 'row' }, h('span', { class: 'muted', text: inr(v.priceMinor) }), h('input', { type: 'radio', name: 'v', checked: variant && variant.id === v.id, onchange: () => { variant = v; refresh(); } }))));
    }
    for (const g of p.addonGroups) {
      const rule = g.min && g.max === g.min ? `choose ${g.min}` : g.min ? `at least ${g.min}` : g.max ? `up to ${g.max}` : 'optional';
      body.append(h('div', { class: 'small muted b', style: 'margin-top:12px', text: `${g.name} (${rule})` }));
      for (const x of g.options) body.append(h('label', { class: 'opt' }, h('span', { text: x.name }), h('span', { class: 'row' }, h('span', { class: 'muted', text: x.priceMinor ? `+${inr(x.priceMinor)}` : '' }), h('input', { type: 'checkbox', onchange: (e) => { if (e.target.checked) picked.add(x.id); else picked.delete(x.id); refresh(); } }))));
    }
    body.append(err, h('div', { class: 'row between', style: 'margin-top:14px' }, priceEl, h('div', { class: 'row' },
      h('button', { onclick: () => bg.remove() }, 'Cancel'),
      h('button', { class: 'pri', onclick: () => {
        for (const g of p.addonGroups) { const n = g.options.filter((x) => picked.has(x.id)).length; if (n < (g.min || 0)) { err.textContent = `Choose ${g.min === 1 ? 'one' : `at least ${g.min}`} from ${g.name}.`; return; } if (g.max && n > g.max) { err.textContent = `Choose at most ${g.max} from ${g.name}.`; return; } }
        bg.remove(); addLine(p, variant, p.addonGroups.flatMap((g) => g.options.filter((x) => picked.has(x.id))));
      } }, 'Add'))));
    refresh(); bg.append(body); document.body.append(bg);
  }

  // ---- the menu ----
  function menuView() {
    if (!menu) return h('div', { class: 'note warn', text: 'The menu has not reached the hub yet. On the hub computer, open WebBites (Billing) once while it is online.' });
    const products = menu.products.filter((p) => (cat === 'all' || p.cat === cat) && (!q || p.name.toLowerCase().includes(q.toLowerCase())));
    const cats = menu.cats.filter((c) => menu.products.some((p) => p.cat === c.id));
    const search = h('input', { type: 'search', placeholder: 'Search the menu', value: q, oninput: (e) => { q = e.target.value; const pos = e.target.selectionStart; render(); const s = app.querySelector('input[type=search]'); if (s) { s.focus(); try { s.setSelectionRange(pos, pos); } catch { /* */ } } } });
    const chips = h('div', { class: 'scrollx' }, h('button', { class: `chip${cat === 'all' ? ' on' : ''}`, onclick: () => { cat = 'all'; render(); } }, 'All'), cats.map((c) => h('button', { class: `chip${cat === c.id ? ' on' : ''}`, onclick: () => { cat = c.id; render(); } }, c.name)));
    const qtyOf = (p) => [...cart.values()].filter((l) => l.productId === p.id).reduce((a, l) => a + l.qty, 0);
    const control = (p) => {
      const opts = p.variants.length || p.addonGroups.length; const n = qtyOf(p);
      if (opts) return h('button', { class: n ? 'pri' : '', 'aria-label': `Add ${p.name}`, onclick: () => configure(p) }, n ? `Add more (${n})` : 'Add');
      const key = [p.id, '', ''].join('|');
      return n ? h('span', { class: 'qty' }, h('button', { 'aria-label': `One less ${p.name}`, onclick: () => setQty(key, -1) }, '−'), h('span', { text: String(n) }), h('button', { 'aria-label': `One more ${p.name}`, onclick: () => addLine(p, null, []) }, '+'))
        : h('button', { 'aria-label': `Add ${p.name}`, onclick: () => addLine(p, null, []) }, 'Add');
    };
    const veg = (p) => (p.veg == null ? null : h('span', { class: `vg${p.veg ? '' : ' nv'}`, title: p.veg ? 'Veg' : 'Non-veg' }));
    const price = (p) => (p.variants.length ? `from ${inr(Math.min(...p.variants.map((v) => v.priceMinor)))}` : inr(p.unitMinor));
    const list = kiosk()
      ? h('div', { class: 'tiles' }, products.map((p) => h('div', { class: 'tile' }, h('div', {}, h('div', { class: 'row' }, veg(p), h('b', { text: p.name })), h('div', { class: 'muted', text: price(p) })), control(p))))
      : h('div', { class: 'card' }, products.length ? products.map((p) => h('div', { class: 'item' }, h('div', {}, h('div', { class: 'row' }, veg(p), h('span', { class: 'b', text: p.name })), h('div', { class: 'small muted', text: price(p) })), control(p))) : h('p', { class: 'muted', text: 'Nothing matches.' }));
    return h('div', {}, search, chips, list);
  }

  // ---- where the order is for (waiter) ----
  function tableView() {
    const tables = (menu && menu.tables) || [];
    return h('div', { class: 'card' }, h('div', { class: 'small muted b', text: 'Table' }),
      h('div', { class: 'scrollx' },
        menu && menu.takeAway !== false ? h('button', { class: `chip${takeAway ? ' on' : ''}`, onclick: () => { takeAway = true; table = ''; render(); } }, 'Take away') : null,
        tables.map((t) => h('button', { class: `chip${!takeAway && table === t ? ' on' : ''}`, onclick: () => { table = t; takeAway = false; render(); } }, t))),
      !tables.length ? h('input', { placeholder: 'Table number', value: table, maxlength: 12, oninput: (e) => { table = e.target.value; takeAway = false; } }) : null);
  }

  // ---- the order (review and send) ----
  function review() {
    const bg = h('div', { class: 'sheet-bg', onclick: (e) => { if (e.target === bg) bg.remove(); } });
    const err = h('div', { class: 'err' });
    const box = h('div', { class: 'sheet' });
    const draw = () => {
      box.replaceChildren(h('h2', { text: kiosk() ? 'Your order' : table ? `Table ${table}` : takeAway ? 'Take away' : 'Order' }));
      for (const [k, l] of cart) box.append(h('div', { class: 'item' }, h('div', {}, h('div', { class: 'b', text: l.name }), l.variantName || l.addons.length ? h('div', { class: 'small muted', text: [l.variantName, ...l.addons.map((a) => `+ ${a.name}`)].filter(Boolean).join(' ') }) : null, h('div', { class: 'small muted', text: inr(l.unitMinor * l.qty) })),
        h('span', { class: 'qty' }, h('button', { 'aria-label': 'One less', onclick: () => { setQty(k, -1); if (!cart.size) bg.remove(); else draw(); } }, '−'), h('span', { text: String(l.qty) }), h('button', { 'aria-label': 'One more', onclick: () => { l.qty = Math.min(99, l.qty + 1); render(); draw(); } }, '+'))));
      if (kiosk()) {
        box.append(h('label', { text: 'Your name (we call it when your order is ready)' }), h('input', { value: custName, maxlength: 40, oninput: (e) => { custName = e.target.value; } }));
        box.append(h('div', { class: 'row', style: 'margin-top:10px' }, h('button', { class: `chip${!takeAway ? ' on' : ''}`, onclick: () => { takeAway = false; draw(); } }, 'Eat here'), menu && menu.takeAway !== false ? h('button', { class: `chip${takeAway ? ' on' : ''}`, onclick: () => { takeAway = true; draw(); } }, 'Take away') : null));
      } else box.append(h('label', { text: 'Note for the kitchen (optional)' }), h('input', { value: notes, maxlength: 200, oninput: (e) => { notes = e.target.value; } }));
      box.append(h('p', { class: 'small muted', text: 'Paid at the counter. The total there may add taxes or charges.' }), err,
        h('div', { class: 'row between' }, h('b', { text: inr(cartTotal()) }), h('div', { class: 'row' }, h('button', { onclick: () => bg.remove() }, 'Back'),
          h('button', { class: 'pri', onclick: () => {
            if (!kiosk() && !table.trim() && !takeAway) { err.textContent = 'Choose the table (or Take away).'; return; }
            if (kiosk() && !custName.trim()) { err.textContent = 'Type your name.'; return; }
            bg.remove(); place();
          } }, kiosk() ? 'Place order' : 'Send to kitchen'))));
    };
    draw(); bg.append(box); document.body.append(bg);
  }
  function place() {
    const opId = `off-${rnd(24)}`;
    const lines = [...cart.values()].map((l) => ({ productId: l.productId, name: l.name, qty: l.qty, section: l.section, station: l.station, unitPriceMinor: l.unitMinor, lineTotalMinor: l.unitMinor * l.qty, ...(l.variantId ? { variantId: l.variantId, variantName: l.variantName } : {}), ...(l.addons.length ? { addons: l.addons } : {}) }));
    const entry = { kind: 'bill', opId, at: Date.now(), storeId: dev.storeId, view: { fulfillment: takeAway ? 'PICKUP' : 'DINE_IN', table: takeAway ? '' : (kiosk() ? '' : table.trim()), notes: notes.trim(), customerName: kiosk() ? custName.trim() : '', totalMinor: cartTotal(), pay: 'AFTER_MEAL', paid: false, kitchen: true, lines } };
    outbox.push(entry); save(OUT, outbox);
    jr.entries = jr.entries.filter((e) => e.opId !== opId).concat([{ ...entry, mine: true, local: true, deviceName: dev.name }]); save(J, jr);
    cart.clear(); notes = '';
    if (kiosk()) { done = { opId, name: custName.trim(), total: entry.view.totalMinor, until: Date.now() + 30000 }; custName = ''; takeAway = false; } else view = 'orders';
    render(); flush();
  }

  // ---- what happened to the orders (from the hub) ----
  const STATUS = { NEW: ['Sent to the kitchen', ''], ACCEPTED: ['Accepted', ''], PREPARING: ['Preparing', 'warn'], PREPARED: ['Ready', 'ok'], READY: ['Ready', 'ok'], HANDED_OVER: ['Served', 'ok'], COMPLETED: ['Done', 'ok'], DELIVERED: ['Done', 'ok'], CANCELLED: ['Cancelled', 'bad'], REJECTED: ['Cancelled', 'bad'] };
  function stateOf(b) {
    let st = 'NEW'; let paid = !!(b.view && b.view.paid);
    for (const e of jr.entries) if (e.kind === 'change' && e.body && e.body.orderId === b.opId) { if (e.path === 'orders/status' && e.body.to) st = e.body.to; if (e.path === 'payments/offline') paid = true; }
    return { st, paid };
  }
  function ordersView() {
    const bills = jr.entries.filter((e) => e.kind === 'bill').map((b) => ({ b, ...stateOf(b) })).filter((x) => !['COMPLETED', 'DELIVERED', 'CANCELLED', 'REJECTED'].includes(x.st) || x.b.mine).sort((a, b) => b.b.at - a.b.at).slice(0, 100);
    if (!bills.length) return h('div', { class: 'card muted', text: 'No orders yet.' });
    return h('div', {}, bills.map(({ b, st, paid }) => {
      const v = b.view || {}; const [label, tone] = STATUS[st] || [st, ''];
      const pending = outbox.some((x) => x.opId === b.opId);
      return h('div', { class: 'card' },
        h('div', { class: 'row between' }, h('b', { text: v.table ? `Table ${v.table}` : v.customerName ? v.customerName : v.fulfillment === 'PICKUP' ? 'Take away' : 'Order' }), h('span', { class: `badge ${pending ? 'warn' : tone}`, text: pending ? 'Not sent yet' : label })),
        h('div', { class: 'small muted', text: `${v.billNo ? `Bill ${v.billNo}` : b.adopted ? 'Bill' : pending ? 'Waiting for the hub' : 'Waiting for the hub computer'} · ${b.mine ? 'this device' : b.deviceName || ''} · ${new Date(b.at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}` }),
        h('div', { class: 'small', style: 'margin-top:6px', text: (v.lines || []).map((l) => `${l.qty}× ${l.name}${l.variantName ? ` (${l.variantName})` : ''}`).join(', ') }),
        h('div', { class: 'row between small', style: 'margin-top:6px' }, h('span', { text: paid ? 'Paid' : 'To pay at the counter' }), h('b', { text: `${b.adopted || b.fromKind === 'computer' ? '' : '≈ '}${inr(v.totalMinor)}` })));
    }));
  }

  // ---- kiosk: thank you ----
  function doneView() {
    const b = jr.entries.find((e) => e.opId === done.opId) || {}; const v = b.view || {};
    return h('main', {}, h('div', { class: 'card done' },
      h('div', { text: `Thank you${done.name ? `, ${done.name}` : ''}!` }),
      h('div', { class: 'big', text: v.billNo ? `Order ${v.billNo}` : 'Order sent' }),
      h('p', { text: 'Your order has gone to the kitchen.' }),
      h('p', { class: 'b', text: `Please pay ${b.adopted ? '' : 'about '}${inr(v.totalMinor || done.total)} at the counter.` }),
      h('button', { class: 'pri', style: 'margin-top:14px', onclick: () => { done = null; render(); } }, 'New order')));
  }

  // ---- the page ----
  function render() {
    document.body.classList.toggle('kiosk', !!kiosk());
    if (!dev) { app.replaceChildren(joinView()); return; }
    if (done && Date.now() > done.until) done = null;
    const head = h('header', {}, h('div', {}, h('b', { text: kiosk() ? (dev.storeName || 'Order here') : 'WebBites Local' }), h('small', { text: kiosk() ? 'Order here – pay at the counter' : `${dev.storeName || ''} · ${dev.name}` })),
      h('div', { class: 'small' }, h('span', { class: `dot ${hubOk ? 'ok' : 'bad'}` }), hubOk ? 'Hub connected' : 'Hub not reachable'));
    if (done) { app.replaceChildren(head, doneView()); return; }
    const main = h('main');
    if (!hubOk) main.append(h('div', { class: 'note bad', text: 'The hub computer does not answer. Check that it is on, WebBites is open on it, and this device is on the outlet\'s Wi-Fi. Orders made now are sent once it answers.' }));
    if (online && !kiosk()) main.append(h('div', { class: 'note info' }, 'The internet is back. You can go back to the WebBites app; orders sent here still reach the kitchen. ', h('a', { href: 'https://webbites.co/', rel: 'noopener' }, 'Open WebBites')));
    if (!kiosk()) main.append(h('div', { class: 'tabs' }, h('button', { class: view === 'new' ? 'pri' : '', onclick: () => { view = 'new'; render(); } }, 'New order'), h('button', { class: view === 'orders' ? 'pri' : '', onclick: () => { view = 'orders'; render(); } }, 'Orders')));
    if (kiosk() || view === 'new') { if (!kiosk()) main.append(tableView()); main.append(menuView()); } else main.append(ordersView());
    const parts = [head, main];
    if ((kiosk() || view === 'new') && cart.size) parts.push(h('div', { class: 'bar' }, h('div', { class: 'in' }, h('div', {}, h('b', { text: `${cartCount()} item${cartCount() === 1 ? '' : 's'}` }), h('div', { class: 'small muted', text: inr(cartTotal()) })), h('button', { class: 'pri', onclick: review }, kiosk() ? 'Review order' : 'Review & send'))));
    app.replaceChildren(...parts);
  }

  // ---- talking to the hub ----
  let flushing = false;
  async function flush() {
    if (!dev || flushing || !outbox.length) return; flushing = true;
    try { await call('POST', '/hub/journal', { entries: outbox.slice(0, 20) }); const sent = new Set(outbox.slice(0, 20).map((x) => x.opId)); outbox = outbox.filter((x) => !sent.has(x.opId)); save(OUT, outbox); hubOk = true; render(); } catch { hubOk = false; } finally { flushing = false; }
  }
  async function getMenu() {
    if (!dev) return;
    try { const r = await call('GET', '/hub/menu'); menu = r.menu; if (r.device) { dev.name = r.device.name; dev.kind = r.device.kind; } dev.hub = r.hub; dev.storeName = r.storeName; save(KEY, dev); hubOk = true; } catch { hubOk = false; }
    render();
  }
  let polling = false;
  async function poll() {
    if (polling) return; polling = true;
    while (dev) {
      try {
        const r = await call('GET', `/hub/journal?since=${jr.seq}&epoch=${encodeURIComponent(jr.epoch || '')}&wait=20000`);
        const was = hubOk; hubOk = true;
        if (r.reset) jr.entries = jr.entries.filter((e) => e.local && outbox.some((x) => x.opId === e.opId));
        const by = new Map(jr.entries.map((e) => [e.opId, e]));
        for (const e of r.entries || []) by.set(e.opId, e);
        jr = { seq: r.seq, epoch: r.epoch, entries: [...by.values()].filter((e) => e.at > Date.now() - 86400000).sort((a, b) => a.at - b.at).slice(-1500) };
        save(J, jr);
        if ((r.entries || []).length || !was) { if (!document.querySelector('.sheet-bg') && !(document.activeElement && document.activeElement.tagName === 'INPUT')) render(); }
      } catch { hubOk = false; render(); await new Promise((ok) => setTimeout(ok, 4000)); }
    }
    polling = false;
  }
  async function checkInternet() {
    try { await fetch('https://webbites.co/favicon.ico', { mode: 'no-cors', cache: 'no-store' }); if (!online) { online = true; render(); } } catch { if (online) { online = false; render(); } }
  }
  function start() { getMenu(); poll(); flush(); }
  setInterval(flush, 3000);
  setInterval(() => { if (dev) getMenu(); }, 120000);
  setInterval(checkInternet, 30000); setTimeout(checkInternet, 3000);
  setInterval(() => { if (done && Date.now() > done.until) { done = null; render(); } else if (done) render(); }, 3000);
  render(); if (dev) start();
}());
