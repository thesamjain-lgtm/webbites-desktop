'use strict';
// What the pages may ask of the app – and nothing more. WebBites' own pages get `window.webbitesDesktop`: the app's
// version, this computer's printers, "print this page on that printer, with no print box" and (1.2.0) WebBites Local. The app's own choice and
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
    // 1.2.0: WebBites Local – this computer as the outlet's hub, or joined to one; shares what the outlet does offline
    local: Object.freeze({
      status: () => ipcRenderer.invoke('wb:local', 'status'),
      makeHub: (o) => ipcRenderer.invoke('wb:local', 'makeHub', { orgId: String((o && o.orgId) || ''), storeId: String((o && o.storeId) || ''), storeName: String((o && o.storeName) || ''), name: String((o && o.name) || '') }),
      newCode: () => ipcRenderer.invoke('wb:local', 'newCode'),
      setMenu: (menu) => ipcRenderer.invoke('wb:local', 'setMenu', { menu: menu && typeof menu === 'object' ? menu : null }),
      removeDevice: (id) => ipcRenderer.invoke('wb:local', 'removeDevice', { id: String(id || '') }),
      stopHub: () => ipcRenderer.invoke('wb:local', 'stopHub'),
      find: () => ipcRenderer.invoke('wb:local', 'find'),
      join: (o) => ipcRenderer.invoke('wb:local', 'join', { address: String((o && o.address) || ''), code: String((o && o.code) || ''), name: String((o && o.name) || ''), storeId: String((o && o.storeId) || '') }),
      leave: () => ipcRenderer.invoke('wb:local', 'leave'),
      send: (entries) => ipcRenderer.invoke('wb:local', 'send', { entries: Array.isArray(entries) ? entries : [] }),
      pull: (o) => ipcRenderer.invoke('wb:local', 'pull', { since: Number((o && o.since) || 0), epoch: String((o && o.epoch) || ''), wait: Number((o && o.wait) || 0) }),
    }),
  }));
} else if (local) {
  contextBridge.exposeInMainWorld('webbitesStart', Object.freeze({
    choose: (kind) => ipcRenderer.invoke('wb:choose', String(kind)),
    retry: (url) => ipcRenderer.invoke('wb:retry', String(url || '')),
  }));
}
