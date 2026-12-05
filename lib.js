'use strict';
// The rules of the Web Bites for Business Windows app that need no Electron – kept here so they can be tested with
// plain Node (npm test). main.js uses them for every window.

// Web Bites' own addresses: webbites.co and its sub-addresses (dashboard., roles., business., admin. …). Only these
// open inside the app; everything else opens in the computer's own browser.
const HOME = 'webbites.co';
const START = {
  owner: { url: 'https://dashboard.webbites.co/', label: 'Owner' },
  staff: { url: 'https://roles.webbites.co/', label: 'Staff – manager, cashier, kitchen' },
};

function parse(url) { try { return new URL(String(url)); } catch { return null; } }

// one of Web Bites' own pages, over https
function isOurs(url) {
  const u = parse(url); if (!u || u.protocol !== 'https:' || u.username || u.password) return false;
  const h = u.hostname.toLowerCase();
  return h === HOME || h.endsWith(`.${HOME}`);
}

// pop-up windows that signing in or paying may open, which must stay inside the app (Google's sign-in and its
// reCAPTCHA check, Firebase's sign-in helper, Razorpay's payment windows) – only as pop-ups, never as the main page
const POPUP_HOSTS = [/^accounts\.google\.com$/, /^www\.google\.com$/, /\.firebaseapp\.com$/, /^api\.razorpay\.com$/, /^checkout\.razorpay\.com$/];
function isSignInPopup(url) {
  const u = parse(url); if (!u || u.protocol !== 'https:') return false;
  return POPUP_HOSTS.some((r) => r.test(u.hostname.toLowerCase()));
}

// what may be handed to the computer: web pages, email, phone and WhatsApp links – never files or programs
function canOpenOutside(url) {
  const u = parse(url); if (!u) return false;
  return ['https:', 'http:', 'mailto:', 'tel:', 'whatsapp:'].includes(u.protocol);
}

// the page to open: the one chosen on this PC (owner or staff), or the choice page
function startUrl(cfg) {
  const k = cfg && cfg.start; return START[k] ? START[k].url : null;
}

// Electron's user agent without its own name (some sign-in pages refuse "Electron"), with the app's
function userAgent(ua, version) {
  return `${String(ua || '').replace(/ Electron\/\S+/, '').replace(/ webbites-desktop\/\S+/i, '').trim()} WebBitesDesktop/${version}`;
}

// what a print request may ask: a Windows printer by its exact name (or the default), 1 to 5 copies
function printOptions(opts, printers, fallback) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const names = (printers || []).map((p) => p.name);
  const want = typeof o.deviceName === 'string' ? o.deviceName.slice(0, 200) : '';
  const deviceName = want && names.includes(want) ? want : fallback && names.includes(fallback) ? fallback : undefined;
  const copies = Math.min(5, Math.max(1, Math.round(Number(o.copies) || 1)));
  return { silent: true, printBackground: true, deviceName, copies, margins: { marginType: 'none' } };
}

// the permissions Web Bites' pages may have (USB printers and cash drawers, notifications, the clipboard, full screen,
// the camera for photos and the location for the store's map); nothing for any other page
const ALLOWED = ['serial', 'notifications', 'clipboard-read', 'clipboard-sanitized-write', 'fullscreen', 'media', 'geolocation'];
function mayAllow(permission, url) { return ALLOWED.includes(permission) && isOurs(url); }

module.exports = { HOME, START, isOurs, isSignInPopup, canOpenOutside, startUrl, userAgent, printOptions, mayAllow, ALLOWED };
