'use strict';
const test = require('node:test');
const assert = require('node:assert');
const L = require('../lib');

test('only WebBites\' own pages open inside the app', () => {
  for (const u of ['https://webbites.co/', 'https://dashboard.webbites.co/orders', 'https://roles.webbites.co/', 'https://admin.webbites.co/x?y=1']) assert.ok(L.isOurs(u), u);
  for (const u of ['http://dashboard.webbites.co/', 'https://webbites.co.evil.com/', 'https://evilwebbites.co/', 'https://dashboard.webbites.co@evil.com/', 'https://user:pw@webbites.co/', 'file:///C:/x', 'javascript:alert(1)', '', null, 'not a url']) assert.ok(!L.isOurs(u), String(u));
});

test('sign-in and payment pop-ups stay inside; other links go to the computer\'s browser – never files or programs', () => {
  for (const u of ['https://accounts.google.com/o/oauth2', 'https://webbites-prod.firebaseapp.com/__/auth/handler', 'https://api.razorpay.com/v1/checkout', 'https://checkout.razorpay.com/v1']) assert.ok(L.isSignInPopup(u), u);
  for (const u of ['https://evil.com/', 'http://accounts.google.com/', 'https://firebaseapp.com.evil.com/']) assert.ok(!L.isSignInPopup(u), u);
  for (const u of ['https://maps.google.com/', 'mailto:help@webbites.co', 'tel:+919800000000', 'https://wa.me/919800000000']) assert.ok(L.canOpenOutside(u), u);
  for (const u of ['file:///C:/Windows/system32/calc.exe', 'ms-settings:', 'javascript:alert(1)', 'smb://x/y', '']) assert.ok(!L.canOpenOutside(u), u);
});

test('the start page: owner or staff, else the choice page', () => {
  assert.equal(L.startUrl({ start: 'owner' }), 'https://dashboard.webbites.co/');
  assert.equal(L.startUrl({ start: 'staff' }), 'https://roles.webbites.co/');
  assert.equal(L.startUrl({}), null); assert.equal(L.startUrl({ start: 'https://evil.com' }), null); assert.equal(L.startUrl(null), null);
  for (const k of Object.keys(L.START)) assert.ok(L.isOurs(L.START[k].url));
});

test('printing: a printer of this computer by its exact name, else this PC\'s default for bills, else Windows\' default; 1 to 5 copies; never a print box', () => {
  const ps = [{ name: 'EPSON TM-T82' }, { name: 'Kitchen' }];
  assert.deepEqual(L.printOptions({ deviceName: 'Kitchen', copies: 2 }, ps, 'EPSON TM-T82'), { silent: true, printBackground: true, deviceName: 'Kitchen', copies: 2, margins: { marginType: 'none' } });
  assert.equal(L.printOptions({ deviceName: 'Gone' }, ps, 'EPSON TM-T82').deviceName, 'EPSON TM-T82');
  assert.equal(L.printOptions({}, ps, 'Gone too').deviceName, undefined);
  assert.equal(L.printOptions({ copies: 99 }, ps).copies, 5); assert.equal(L.printOptions({ copies: -3 }, ps).copies, 1); assert.equal(L.printOptions(null, ps).copies, 1);
  assert.equal(L.printOptions({ silent: false }, ps).silent, true);
});

test('permissions: USB printers, notifications and the rest for WebBites\' pages only', () => {
  assert.ok(L.mayAllow('serial', 'https://roles.webbites.co/')); assert.ok(L.mayAllow('geolocation', 'https://dashboard.webbites.co/stores'));
  assert.ok(!L.mayAllow('serial', 'https://evil.com/')); assert.ok(!L.mayAllow('usb', 'https://roles.webbites.co/')); assert.ok(!L.mayAllow('openExternal', 'https://roles.webbites.co/'));
});

test('the user agent: without "Electron", with the app\'s name and version', () => {
  const ua = L.userAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) webbites-desktop/1.0.0 Chrome/156.0.0.0 Electron/45.4.1 Safari/537.36', '1.0.0');
  assert.ok(!/Electron/.test(ua) && !/webbites-desktop/.test(ua)); assert.match(ua, /Chrome\/156/); assert.match(ua, / WebBitesDesktop\/1\.0\.0$/);
});

test('the app\'s files: what the installer packs exists, the pages allow no inline script and no outside content', () => {
  const fs = require('fs'); const path = require('path'); const pkg = require('../package.json');
  for (const f of pkg.build.files) assert.ok(fs.existsSync(path.join(__dirname, '..', f.replace(/\/\*\*$/, ''))), f); // 1.2.0: local/** – the phone page's folder
  for (const f of ['start.html', 'offline.html']) {
    const h = fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
    assert.match(h, /Content-Security-Policy" content="default-src 'none'/); assert.ok(!/<script>/.test(h) && !/https?:\/\/[^"]*\.(js|css)/.test(h), f);
  }
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  for (const x of ['contextIsolation: true', 'sandbox: true', 'nodeIntegration: false', 'webviewTag: false', "will-attach-webview", 'setWindowOpenHandler', 'setPermissionRequestHandler', 'requestSingleInstanceLock']) assert.ok(main.includes(x), x);
  assert.equal(pkg.build.win.artifactName, 'WebBites-for-Business-Setup.${ext}', 'the download link stays the same for every version');
});
