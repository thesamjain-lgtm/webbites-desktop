'use strict';
// the app's own choice page and "no internet" page (scripts are kept out of the HTML: its security policy allows no
// inline script)
document.querySelectorAll('[data-kind]').forEach((b) => b.addEventListener('click', () => window.webbitesStart && window.webbitesStart.choose(b.dataset.kind)));
const again = document.getElementById('again');
if (again) {
  const url = new URLSearchParams(location.search).get('url') || '';
  const go = () => window.webbitesStart && window.webbitesStart.retry(url);
  again.addEventListener('click', go);
  window.addEventListener('online', go);
  setInterval(() => { if (navigator.onLine) go(); }, 30000);
}
