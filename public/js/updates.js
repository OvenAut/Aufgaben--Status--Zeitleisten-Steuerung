// Neue Versionen: Hinweis unter der Kopfzeile, Installieren per Knopf (PC und Android-App, /api/update)
// Teil des Projekt-Status-Boards – klassisches Script (kein ES-Modul).

const LAST_VERSION_KEY = 'project_board_version';
let updateDismissed = ''; // Version, für die „Später“ gewählt wurde (bis zum Neustart)
let updatePoll = null;

async function initUpdates() {
  const status = await refreshUpdate();
  if (!status || !status.available) return;
  document.getElementById('updateMenuButton').classList.remove('hidden');
  try {
    const last = localStorage.getItem(LAST_VERSION_KEY);
    localStorage.setItem(LAST_VERSION_KEY, status.current);
    if (last && last !== status.current) showToast(`Das Board ist jetzt auf Version ${status.current}`, 'success', { duration: 6000 });
  } catch (e) {}
  // die App meldet eine gefundene Version selbst; am Handy über bridge.js
  window.addEventListener('boardupdate', refreshUpdate);
  if (window.chrome && window.chrome.webview) window.chrome.webview.addEventListener('message', e => { if (e.data && e.data.type === 'update') refreshUpdate(); });
}

async function refreshUpdate() {
  try {
    const status = await (await fetch('/api/update', { cache: 'no-store' })).json();
    renderUpdate(status);
    return status;
  } catch (e) { return null; }
}

function renderUpdate(s) {
  const banner = document.getElementById('updateBanner');
  clearTimeout(updatePoll);
  if (s.state !== 'idle') updatePoll = setTimeout(refreshUpdate, 500);
  if (s.state === 'checking') return;
  const visible = !!s.version && (s.state !== 'idle' || s.version !== updateDismissed);
  banner.classList.toggle('hidden', !visible);
  if (!visible) return;
  const busy = s.state !== 'idle';
  document.getElementById('updateTitle').innerText = s.state === 'loading' ? `Version ${s.version} wird geladen … ${s.progress} %`
    : s.state === 'installing' ? `Version ${s.version} wird installiert …`
    : `Version ${s.version} ist da`;
  const detail = document.getElementById('updateDetail');
  detail.innerText = s.error || (busy ? '' : s.notes || '');
  detail.classList.toggle('font-semibold', !!s.error);
  ['btnUpdateInstall', 'btnUpdateLater'].forEach(id => document.getElementById(id).classList.toggle('hidden', busy));
}

async function installUpdate() {
  try { renderUpdate(await postJson('/api/update/install')); } catch (e) { showToast(`Update nicht gestartet: ${e.message}`, 'error'); }
}

async function dismissUpdate() {
  const status = await refreshUpdate();
  updateDismissed = status ? status.version : '';
  document.getElementById('updateBanner').classList.add('hidden');
}

// Menü ⋮ → Nach Updates suchen
async function checkForUpdate() {
  updateDismissed = '';
  try {
    let s = await postJson('/api/update/check');
    while (s.state === 'checking') {
      await new Promise(resolve => setTimeout(resolve, 300));
      s = await (await fetch('/api/update', { cache: 'no-store' })).json();
    }
    renderUpdate(s);
    if (s.error) showToast(s.error, 'error', { duration: 6000 });
    else if (!s.version) showToast(`Version ${s.current} ist die neueste`);
  } catch (e) { showToast(`Suche fehlgeschlagen: ${e.message}`, 'error'); }
}
