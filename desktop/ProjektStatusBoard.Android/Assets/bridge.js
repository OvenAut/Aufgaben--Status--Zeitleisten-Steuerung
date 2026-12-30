// Verbindung der Web-Oberfläche zur Android-App. Wird nur dort als erstes Script geladen (MainActivity.cs).
// Android lässt Anfragen mit Inhalt nicht abfangen, deshalb laufen /api/-Aufrufe über window.BoardAndroid.
(() => {
  document.documentElement.classList.add('mobile-app'); // blendet reine PC-Funktionen aus (css/board.css)

  const pending = new Map();
  const run = Date.now(); // Antworten an eine frühere Seite nicht verwechseln
  let count = 0;

  const post = message => BoardAndroid.post(JSON.stringify(message));
  const ask = message => new Promise(resolve => {
    const id = `${run}-${++count}`;
    pending.set(id, resolve);
    post({ ...message, id });
  });

  window.__boardReceive = message => {
    if (message.id) {
      const resolve = pending.get(message.id);
      pending.delete(message.id);
      if (resolve) resolve(message);
    } else if (message.type === 'sync') {
      window.dispatchEvent(new CustomEvent('boardsync', { detail: message.changed }));
    } else if (message.type === 'update') {
      window.dispatchEvent(new CustomEvent('boardupdate'));
    } else if (message.type === 'font') {
      window.dispatchEvent(new CustomEvent('boardfont'));
    }
  };

  // dieselbe Schnittstelle wie in der Desktop-App (Farbschema)
  const chrome = window.chrome || {};
  chrome.webview = { postMessage: post, addEventListener: () => {} };
  window.chrome = chrome;

  // Zwischenablage: Lesen verweigert die WebView, deshalb über die App (KI-Rechtschreibprüfung)
  Object.defineProperty(navigator, 'clipboard', {
    value: {
      writeText: async text => { const r = await ask({ type: 'copy', text }); if (r.error) throw new Error(r.error); },
      readText: async () => { const r = await ask({ type: 'paste' }); if (r.error) throw new Error(r.error); return r.text; }
    }
  });

  // Anhänge (js/attachments.js): Auswahl, Kamera und Öffnen übernimmt die App, damit große Dateien nicht durch die WebView müssen
  window.BoardFiles = {
    pick: (project, source) => ask({ type: 'attach', project, source }),
    open: (project, file) => ask({ type: 'openAttachment', project, file })
  };

  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url, location.href);
    if (url.origin !== location.origin || !url.pathname.startsWith('/api/')) return realFetch(input, init);
    const r = await ask({ type: 'api', method: init.method || 'GET', path: url.pathname, query: url.search, body: init.body || '' });
    return new Response(r.body, { status: r.status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
  };

  // Exporte: <a download> kann die Android-WebView nicht – Inhalt an die App geben, sie legt ihn unter "Downloads" ab
  const realClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (!this.hasAttribute('download')) return realClick.call(this);
    const name = this.download;
    realFetch(this.href).then(r => r.blob()).then(blob => new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result.slice(reader.result.indexOf(',') + 1));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    })).then(data => ask({ type: 'save', name, data }))
      .then(r => showToast(r.error ? `Nicht gespeichert: ${r.error}` : `Gespeichert unter Downloads: ${r.file}`, r.error ? 'error' : 'success', { duration: 5000 }))
      .catch(e => showToast(`Nicht gespeichert: ${e.message}`, 'error'));
  };

  // Zurück-Taste: erst das Oberste schließen. false = nichts offen, die App geht in den Hintergrund
  window.__boardBack = () => {
    const modals = [...document.querySelectorAll('[id$="Modal"]:not(.hidden)')];
    if (modals.length) {
      const top = modals.sort((a, b) => (parseInt(getComputedStyle(b).zIndex) || 0) - (parseInt(getComputedStyle(a).zIndex) || 0))[0];
      if (top.id === 'taskModal') { leaveTaskModal(); return true; } // hat am Handy kein sichtbares "Abbrechen"
      const close = top.querySelector('button[onclick^="close"]');
      if (close) close.click();
      return true;
    }
    const menu = document.getElementById('dropdownMenu');
    if (menu && !menu.classList.contains('hidden')) { menu.classList.add('hidden'); return true; }
    if (isQuickAddOpen()) { toggleQuickAdd(false); return true; }
    if (linkingPredecessorId) { cancelDependencyLinking(); return true; }
    return leaveGanttFull() || leaveProjects();
  };
})();
