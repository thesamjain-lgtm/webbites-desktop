'use strict';
// What the pages may ask of the app – and nothing more. Web Bites' own pages get `window.webbitesDesktop`: the app's
// version, this computer's printers and "print this page on that printer, with no print box". The app's own choice and
// offline pages get only "open the owner's / staff's sign-in" and "try again". No other page gets anything.
const { contextBridge, ipcRenderer } = require('electron');

const host = String(location.hostname || '').toLowerCase();
const ours = location.protocol === 'https:' && (host === 'webbites.co' || host.endsWith('.webbites.co'));
const local = location.protocol === 'file:';

if (ours) {
  contextBridge.exposeInMainWorld('webbitesDesktop', Object.freeze({
    isDesktop: true,
    platform: 'windows',
    // [{ name, displayName, isDefault, thisPcDefault }]
    printers: () => ipcRenderer.invoke('wb:printers'),
    // prints the page as it is on screen (its print styles: the bill or ticket), straight to the printer –
    // { deviceName: a name from printers() (empty: this PC's default printer for bills), copies } → { ok, error }
    print: (opts) => ipcRenderer.invoke('wb:print', { deviceName: opts && opts.deviceName ? String(opts.deviceName) : '', copies: opts && opts.copies ? Number(opts.copies) : 1 }),
  }));
} else if (local) {
  contextBridge.exposeInMainWorld('webbitesStart', Object.freeze({
    choose: (kind) => ipcRenderer.invoke('wb:choose', String(kind)),
    retry: (url) => ipcRenderer.invoke('wb:retry', String(url || '')),
  }));
}
